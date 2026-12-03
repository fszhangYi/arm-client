from __future__ import annotations

import threading
from typing import Any
from urllib.request import Request, urlopen

from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse, HTMLResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from arm_client import __version__
from arm_client.cases import (
    cases_meta,
    draft_request,
    prepare_workspace,
    run_all_cases,
    run_case,
)
from arm_client.catalog import fetch_catalog, fetch_openapi
from arm_client.http_client import ArmHttp
from arm_client.field_choices import (
    annotate_schema_choices,
    apply_dof_to_schema,
    fetch_live_options,
    overlay_live_choices,
    resolve_request_schema,
)
from arm_client.history_store import get_history_store
from arm_client.openapi_docs import all_operation_docs, schema_example
from arm_client.paths import static_dir
from arm_client.runner import StepResult


class TargetBody(BaseModel):
    base_url: str = Field(default="http://127.0.0.1:7050")
    profile_id: str = Field(default="demo_6r")
    timeout_s: float = Field(default=120.0, gt=1.0, le=600.0)


class CatalogBody(TargetBody):
    pass


class ValidateBody(TargetBody):
    include_compare: bool = True
    include_shutdown: bool = False


class RunCaseBody(TargetBody):
    op: str = Field(..., description="OpenAPI op key, e.g. 'GET /api/health'")
    auto_prereq: bool = True
    allow_destructive: bool = False
    reset_context: bool = False
    body: Any = None
    params: dict[str, Any] | None = None
    path_params: dict[str, Any] | None = None
    body_provided: bool = False
    params_provided: bool = False
    history_kind: str | None = Field(
        None, description="recipe | unit — start or continue history run"
    )
    history_run_id: str | None = Field(
        None, description="Existing history run to append steps into"
    )
    recipe_id: str | None = Field(
        None, description="Feature recipe id when history_kind=recipe"
    )
    history_finish: bool = Field(
        False, description="Finish history run after this request"
    )


class HistoryReplayBody(BaseModel):
    base_url: str = Field(default="http://127.0.0.1:7050")
    timeout_s: float = Field(default=120.0, gt=1.0, le=600.0)


class HistoryFinishBody(BaseModel):
    ok: bool = True


class PrepareBody(TargetBody):
    reset_context: bool = True


class DraftBody(TargetBody):
    op: str


class BundleBody(TargetBody):
    pass


class Ec616PullBody(BaseModel):
    """Run exported EC616 TT commands locally, then optionally analyze on planner."""

    base_url: str = Field(default="http://127.0.0.1:7050")
    timeout_s: float = Field(default=180.0, gt=1.0, le=600.0)
    dry_run: bool = Field(True, description="true=不连真机；false=需要 elirobots")
    analyze: bool = Field(True, description="执行后 POST /api/execution/sessions/analyze")
    commands: list[dict[str, Any]] | None = Field(
        None, description="省略则先向目标 POST /api/execution/export（需已有轨迹）"
    )
    adapter_id: str = Field(default="ec616_tt")
    robot_ip: str | None = Field(
        None, description="控箱 IP；真机必填。不写死实验室地址"
    )
    e_max_deg: float = Field(
        8.0, gt=0, description="实测 vs 指令最大关节误差（度）；真机默认 8°"
    )
    lag_max_s: float = Field(0.2, ge=0)
    fault_debounce: int = Field(8, ge=1, description="连续超差次数才报 TRACKING_LAG")
    monitor_stale_s: float = Field(0.5, gt=0.05, le=5.0)
    tracking_bias_rad: float = Field(
        0.0, ge=0, description="R4：dry_run 实测偏置（rad），用于 TRACKING_LAG"
    )
    inject_estop_at_s: float | None = Field(
        None, ge=0, description="R4：墙钟秒后软件急停"
    )
    tt_overrun_s: float | None = Field(
        None,
        gt=0,
        description=(
            "TT 墙钟落后规划超过该秒数则 TT_OVERRUN；"
            "默认 max(2.0, 250·tt_t)。Windows 真机建议 ≥1"
        ),
    )
    tt_lead_samples: float = Field(
        6.0,
        ge=0,
        le=50,
        description="透传缓冲超前点数（×tt_t）；过小易欠载抖动，过大易塞满缓冲",
    )
    sample_dynamics: bool = Field(
        False,
        description="G11：执行中旁路采 q/qd/τ，构造 dynamics.samples（不改 TT 指令）",
    )
    dynamics_include_gravity: bool = Field(
        True,
        description="sample_dynamics 且 dry_run 时，合成 τ 是否含重力项",
    )


class Ec616HilMutateBody(BaseModel):
    """R4 white-box: return mutated commands (client-side inject prep)."""

    inject: str = Field(
        ...,
        description="max_delta | soft_limit（其它注入走 pull-run 参数）",
    )
    commands: list[dict[str, Any]] = Field(..., min_length=1)


class Ec616G2ScenarioBody(BaseModel):
    """G2: run one safety-inject scenario; return materials for analyze."""

    scenario_id: str = Field(..., min_length=1, description="见 GET /api/ec616/g2/catalog")
    commands: list[dict[str, Any]] = Field(
        ..., min_length=1, description="export 后的 EC 命令流"
    )
    dry_run: bool = Field(True, description="默认软件注入；真机须 false + 已连接/robot_ip")
    robot_ip: str | None = Field(None, description="真机控箱 IP；可空=用侧栏会话")


class Ec616G5PrepareBody(BaseModel):
    """G5: build analyze materials (FK self-check / offset / manual teach)."""

    base_url: str = Field(default="http://127.0.0.1:7050")
    timeout_s: float = Field(default=60.0, gt=1.0, le=600.0)
    mode: str = Field(
        default="fk_self",
        description="fk_self | fk_offset | manual",
    )
    qs: list[dict[str, Any]] | None = Field(
        None, description="[{id,q}]；fk_self/fk_offset 用 Planner FK 生成 measured"
    )
    points: list[dict[str, Any]] | None = Field(
        None,
        description="manual：[{id,q,measured_flange?,measured_tcp?}]；旧 measured_xyz→法兰",
    )
    tcp: dict[str, Any] | None = Field(
        None,
        description="法兰系 TCP {enabled?,pose:{xyz,rpy}}；省略则用构型 tool",
    )
    offset_xyz: list[float] | None = Field(
        default=None, description="fk_offset 叠加 m；默认 [0.02,0,0]"
    )
    pos_err_m_max: float = Field(0.005, gt=0)
    rot_err_rad_max: float = Field(0.02, gt=0)
    include_snapshot: bool = True
    label: str | None = None
    compare_before: list[dict[str, Any]] | None = Field(
        None, description="可选前次 points，供 G5 前后对比"
    )


class Ec616DynamicsRecordBody(BaseModel):
    """G11: white-box start→goal joint motion while sampling τ (or dry_run)."""

    dry_run: bool = Field(True, description="true=合成激励样本，无需真机")
    duration_s: float = Field(2.0, gt=0.05, le=120.0, description="start→goal 运动时长")
    dt: float = Field(0.008, gt=0.002, le=0.1, description="命令/采样周期 s")
    n_samples: int | None = Field(
        None,
        ge=12,
        le=20000,
        description="仅无起终点的正弦 dry_run 使用；有起终点时由 duration/dt 决定",
    )
    q_start: list[float] | None = Field(
        None, description="起点关节角 rad（真机必填；白盒插值起点）"
    )
    q_goal: list[float] | None = Field(
        None, description="终点关节角 rad（真机必填；白盒插值终点）"
    )
    goto_start_first: bool = Field(
        True,
        description="当前位姿离起点较远时，先显式走到起点再跑 start→goal",
    )
    near_start_deg: float = Field(
        3.0, gt=0.05, le=45.0, description="判定「已在起点」的最大关节偏差 (°)"
    )
    robot_ip: str | None = Field(None, description="live 且侧栏未连接时填写")
    include_gravity: bool = Field(True)
    num_joints: int = Field(6, ge=1, le=12)
    base_url: str = Field(default="http://127.0.0.1:7050")
    timeout_s: float = Field(default=60.0, gt=1.0, le=600.0)
    proxy_identify: bool = Field(
        False,
        description="true 时采数后 POST Planner /api/model/dynamics/identify",
    )
    identify_persist: bool = Field(False)


class Ec616HilExportGateBody(BaseModel):
    """R4 white-box: call Planner export with tightened TT limits; expect 409."""

    base_url: str = Field(default="http://127.0.0.1:7050")
    timeout_s: float = Field(default=60.0, gt=1.0, le=600.0)
    adapter_id: str = Field(default="ec616_tt")
    stream_max_rad_s: float = Field(1e-9, gt=0)
    max_delta_deg: float = Field(0.0001, gt=0)


class Ec616HilBody(BaseModel):
    """R4 batch (CI only): run scenario matrix. UI/recipe should use open steps."""

    base_url: str = Field(default="http://127.0.0.1:7050")
    timeout_s: float = Field(default=180.0, gt=1.0, le=600.0)
    dry_run: bool = Field(True, description="默认软件 HIL；真机需 false + robot_ip")
    robot_ip: str | None = Field(None, description="仅 dry_run=false 时需要")
    scenario: str | None = Field(
        None, description="单场景 id（happy/exec_gate/max_delta/…）；与 all 二选一"
    )
    all: bool = Field(
        True, description="true=跑默认矩阵（不含 cs66_contrast）"
    )
    include_optional: bool = Field(
        False, description="true 时附带 optional（如 cs66_contrast）"
    )
    manifest_path: str | None = Field(
        None, description="省略则用 config/hil/ec616_r4/manifest.yaml"
    )


class RobotConnectBody(BaseModel):
    robot_ip: str = Field(..., min_length=1, description="控箱 IP")
    dialect: str = Field(default="ec616")
    robot_tcp_port: int = Field(
        default=8055,
        ge=1,
        le=65535,
        description="EC616 命令口（Elite SDK 默认 8055；若仅开 54321 也可）",
    )
    monitor_port: int = Field(
        default=8056, ge=1, le=65535, description="EC616 监视口（默认 8056）"
    )


class RobotDisarmBody(BaseModel):
    stop: bool = Field(True, description="disarm 时是否调用 stop()")


class RobotSafetyConfigBody(BaseModel):
    reconnect_max: int | None = Field(None, ge=0, le=10)
    reconnect_backoff_s: float | None = Field(None, gt=0.05, le=5.0)
    monitor_stale_s: float | None = Field(None, gt=0.05, le=5.0)
    q_min: list[float] | None = Field(None, description="软限位下限 rad×6")
    q_max: list[float] | None = Field(None, description="软限位上限 rad×6")


class VizPreviewBody(TargetBody):
    q: list[float] | None = Field(None, description="关节角 rad；缺省用构型 start_q")
    load_profile: bool = Field(True, description="预览前确保已 load-profile")


_proxy_target_base = "http://127.0.0.1:7050"


def _rewrite_viz_assets(payload: dict[str, Any]) -> dict[str, Any]:
    """Point planner-relative URDF/mesh URLs at same-origin /target-models proxy."""

    def fix(url: Any) -> Any:
        if not isinstance(url, str) or not url:
            return url
        if url.startswith("/models/"):
            return "/target-models/" + url[len("/models/") :]
        if url.startswith("models/"):
            return "/target-models/" + url[len("models/") :]
        return url

    out = dict(payload)
    if "urdf" in out:
        out["urdf"] = fix(out.get("urdf"))
    tool = out.get("tool")
    if isinstance(tool, dict):
        t2 = dict(tool)
        urls = t2.get("urls") or t2.get("mesh_urls")
        if isinstance(urls, list):
            t2["urls"] = [fix(u) for u in urls]
        out["tool"] = t2
    summary = out.get("mesh_summary")
    if isinstance(summary, dict):
        s2 = dict(summary)
        if isinstance(s2.get("urls"), list):
            s2["urls"] = [fix(u) for u in s2["urls"]]
        out["mesh_summary"] = s2
    return out


_run_lock = threading.Lock()
_ctx_lock = threading.Lock()
_last_report: dict[str, Any] | None = None
_workspaces: dict[str, dict[str, Any]] = {}
_last_case: dict[str, Any] | None = None
_docs_cache: dict[str, dict[str, Any]] = {}
_validate_cancel = threading.Event()
_validate_progress: dict[str, Any] = {
    "running": False,
    "current": 0,
    "total": 0,
    "op": "",
    "title": "",
    "cancelled": False,
}


def _ws_key(base_url: str, profile_id: str) -> str:
    return f"{base_url.rstrip('/')}|{profile_id}"


def _get_ctx(base_url: str, profile_id: str, *, reset: bool = False) -> dict[str, Any]:
    key = _ws_key(base_url, profile_id)
    with _ctx_lock:
        if reset or key not in _workspaces:
            _workspaces[key] = {"profile_id": profile_id}
        return _workspaces[key]


_META_KEYS = frozenset({"ok", "error", "source", "persisted_to", "mesh_ready", "mesh_summary"})


def _strip_meta(data: dict[str, Any]) -> dict[str, Any]:
    return {k: v for k, v in data.items() if k not in _META_KEYS}


def _history_begin(
    body: RunCaseBody,
) -> tuple[str | None, list[int]]:
    """Return (run_id, seq_counter) when history is active."""
    kind = (body.history_kind or "").strip().lower() or None
    if not kind and not body.history_run_id:
        return None, [0]
    store = get_history_store()
    run_id = body.history_run_id
    if not run_id:
        if not kind:
            return None, [0]
        run_id = store.start_run(
            kind=kind,
            recipe_id=body.recipe_id,
            meta={
                "base_url": body.base_url,
                "profile_id": body.profile_id,
            },
        )
    return run_id, [0]


def _history_step_hook(run_id: str | None, seq: list[int]):
    if not run_id:
        return None
    store = get_history_store()

    def hook(result: StepResult) -> None:
        seq[0] += 1
        store.append_from_step_result(run_id, seq[0], result)

    return hook


def _history_finish_run(run_id: str | None, ok: bool, finish: bool) -> None:
    if run_id and finish:
        get_history_store().finish_run(run_id, ok=ok)


def _step_dict_to_history(store, run_id: str, seq: int, step: dict[str, Any]) -> None:
    call = step.get("call") if isinstance(step.get("call"), dict) else None
    sr = StepResult(
        id=str(step.get("id") or ""),
        title=str(step.get("title") or ""),
        group=str(step.get("group") or ""),
        openapi_op=str(step.get("openapi_op") or ""),
        status=str(step.get("status") or "failed"),
        optional=bool(step.get("optional")),
        skip_reason=step.get("skip_reason"),
        check_error=step.get("check_error"),
        call=None,
    )
    if call:
        from arm_client.http_client import CallResult

        sr.call = CallResult(
            method=str(call.get("method") or ""),
            path=str(call.get("path") or ""),
            status=int(call.get("status") or 0),
            ok=bool(call.get("ok")),
            elapsed_ms=float(call.get("elapsed_ms") or 0),
            request_json=call.get("request_json"),
            response_json=call.get("response_json"),
            response_text=str(call.get("response_text") or ""),
            content_type=str(call.get("content_type") or ""),
            error=call.get("error"),
            openapi_op=str(call.get("openapi_op") or step.get("openapi_op") or ""),
        )
    store.append_from_step_result(run_id, seq, sr)


def _enrich_draft_live(
    http: ArmHttp,
    op: str,
    draft: dict[str, Any],
    ctx: dict[str, Any],
    op_docs: dict[str, Any],
    live: dict[str, Any],
) -> None:
    """Prefill draft body/params from live arm state for write-back / export APIs."""
    if not draft.get("ok"):
        return

    def _get(path: str) -> dict[str, Any] | None:
        r = http.call("GET", path)
        if r.ok and isinstance(r.response_json, dict):
            return r.response_json
        return None

    if live.get("dof") and not ctx.get("dof"):
        ctx["dof"] = live["dof"]

    if op == "PUT /api/runtime/planner-backend":
        body = draft.get("body") if isinstance(draft.get("body"), dict) else {}
        if live.get("planner_backend"):
            body = {**body, "backend": live["planner_backend"]}
        draft["body"] = body or {"backend": "python"}
        return

    if op == "PUT /api/scene":
        scene = _get("/api/scene")
        if scene:
            ctx["scene"] = scene
            draft["body"] = _strip_meta(scene)
            draft["body"].setdefault("obstacles", [])
            draft["body_from_live"] = True
        params = dict(draft.get("params") or {})
        params.setdefault("persist", False)
        draft["params"] = params
        return

    if op == "PUT /api/model/tool":
        tool = _get("/api/model/tool")
        if tool:
            draft["body"] = _strip_meta(tool)
            draft["body_from_live"] = True
        return

    if op == "PUT /api/plan/defaults":
        defaults = _get("/api/plan/defaults")
        if defaults:
            draft["body"] = _strip_meta(defaults)
            draft["body_from_live"] = True
        return

    if op == "PUT /api/plan/trajectory/defaults":
        defaults = _get("/api/plan/trajectory/defaults")
        if defaults:
            draft["body"] = _strip_meta(defaults)
            draft["body_from_live"] = True
        return

    if op in {"POST /api/plan/export/json", "POST /api/plan/export/png"}:
        body = dict(draft.get("body") or {})
        if live.get("job_id"):
            body.setdefault("job_id", live["job_id"])
        if op.endswith("png"):
            body.setdefault("views", ["workspace", "joints", "tree"])
        draft["body"] = body
        return

    if op == "POST /api/plan/compare/select":
        body = dict(draft.get("body") or {})
        if live.get("last_algorithm"):
            body.setdefault("algorithm", live["last_algorithm"])
        if live.get("job_id"):
            body.setdefault("job_id", live["job_id"])
        draft["body"] = body
        return

    if op == "POST /api/runtime/load-profile":
        body = dict(draft.get("body") or {})
        body.setdefault("id", ctx.get("profile_id") or "demo_6r")
        draft["body"] = body
        return

    if op == "POST /api/runtime/profiles":
        from arm_client.suite import _create_robot_body

        draft["body"] = _create_robot_body()
        draft["body_from_example"] = True
        return

    if op.startswith("DELETE /api/runtime/profiles"):
        pid = None
        created = ctx.get("created_profile")
        if isinstance(created, dict) and created.get("id"):
            pid = str(created["id"])
        if not pid:
            users = [
                str(x)
                for x in (live.get("profiles") or [])
                if str(x) not in {"demo_6r", "elite_cs66"}
            ]
            pid = users[0] if users else "arm_client_tmp_6r"
        draft.setdefault("path_params", {})
        draft["path_params"]["profile_id"] = pid
        return


def create_app(
    *,
    default_base_url: str = "http://127.0.0.1:7050",
    config: dict[str, Any] | None = None,
) -> FastAPI:
    cfg = config or {}
    suite_cfg = cfg.get("suite") if isinstance(cfg.get("suite"), dict) else {}
    target_cfg = cfg.get("target") if isinstance(cfg.get("target"), dict) else {}

    app = FastAPI(
        title="arm-client",
        version=__version__,
        description="Per-API unit test console for arm-planner (:7051).",
    )
    global _proxy_target_base
    static = static_dir()
    app.mount("/static", StaticFiles(directory=str(static)), name="static")
    _proxy_target_base = (
        default_base_url or target_cfg.get("base_url") or "http://127.0.0.1:7050"
    ).rstrip("/")

    @app.get("/", response_class=HTMLResponse, include_in_schema=False)
    def index() -> HTMLResponse:
        return HTMLResponse((static / "index.html").read_text(encoding="utf-8"))

    @app.post("/api/proxy-target")
    def set_proxy_target(body: TargetBody) -> dict[str, Any]:
        global _proxy_target_base
        _proxy_target_base = body.base_url.rstrip("/")
        return {"ok": True, "base_url": _proxy_target_base}

    @app.get("/target-models/{path:path}", include_in_schema=False)
    def proxy_target_models(path: str) -> Response:
        """Same-origin proxy so Three.js can load Planner /models without CORS."""
        base = _proxy_target_base.rstrip("/")
        url = f"{base}/models/{path}"
        try:
            req = Request(url, headers={"User-Agent": "arm-client-proxy"})
            with urlopen(req, timeout=30) as resp:  # noqa: S310
                data = resp.read()
                ctype = resp.headers.get("Content-Type") or "application/octet-stream"
                return Response(content=data, media_type=ctype)
        except Exception as exc:  # noqa: BLE001
            raise HTTPException(status_code=502, detail=f"proxy {url}: {exc}") from exc

    @app.get("/api/health")
    def health() -> dict[str, Any]:
        # listen/port filled by CLI when known; UI also shows window.location
        return {
            "ok": True,
            "app": "arm-client",
            "version": __version__,
            "default_target": default_base_url,
            "listen": getattr(app.state, "listen", None) or "127.0.0.1:7051",
            "bind_host": getattr(app.state, "bind_host", None) or "127.0.0.1",
            "port": getattr(app.state, "port", None) or 7051,
        }

    @app.get("/api/defaults")
    def defaults() -> dict[str, Any]:
        return {
            "base_url": default_base_url
            or target_cfg.get("base_url")
            or "http://127.0.0.1:7050",
            "profile_id": suite_cfg.get("profile_id") or "demo_6r",
            "include_compare": bool(suite_cfg.get("include_compare", True)),
            "include_shutdown": bool(suite_cfg.get("include_shutdown", False)),
            "timeout_s": float(target_cfg.get("timeout_s") or 120),
        }

    @app.get("/api/cases")
    def get_cases(profile_id: str = "demo_6r") -> dict[str, Any]:
        cases = cases_meta(profile_id=profile_id, include_shutdown=True)
        return {"ok": True, "count": len(cases), "cases": cases}

    @app.post("/api/cases/bundle")
    def cases_bundle(body: BundleBody) -> dict[str, Any]:
        """Cases + OpenAPI docs/schemas from target arm (for UI descriptions)."""
        cases = cases_meta(profile_id=body.profile_id, include_shutdown=True)
        live: dict[str, Any] = {}
        try:
            with ArmHttp(body.base_url, timeout_s=body.timeout_s) as http:
                doc = fetch_openapi(http)
                try:
                    live = fetch_live_options(http)
                except Exception:
                    live = {}
            docs = all_operation_docs(doc)
            _docs_cache[body.base_url.rstrip("/")] = docs
        except Exception as exc:
            raise HTTPException(status_code=502, detail=str(exc)) from exc

        field_choices = (live.get("field_choices") or {}) if isinstance(live, dict) else {}
        dof = 6
        try:
            dof = int(live.get("dof") or 6)
        except (TypeError, ValueError):
            dof = 6
        enriched = []
        for c in cases:
            d = dict(docs.get(c["key"]) or {})
            raw_schema = d.get("request_schema")
            resolved = resolve_request_schema(c["key"], raw_schema)
            if resolved:
                sch = annotate_schema_choices(resolved)
                sch = apply_dof_to_schema(sch, dof)
                overlay_live_choices(sch, field_choices)
                d["request_schema"] = sch
            example = (
                schema_example(d.get("request_schema")) if d.get("request_schema") else None
            )
            enriched.append(
                {
                    **c,
                    "summary": d.get("summary") or c.get("title") or "",
                    "description": d.get("description") or "",
                    "tags": d.get("tags") or [c.get("group")],
                    "docs": d,
                    "schema_example": example,
                }
            )
        return {
            "ok": True,
            "count": len(enriched),
            "cases": enriched,
            "live_options": live,
            "openapi_title": (doc.get("info") or {}).get("title"),
            "openapi_version": (doc.get("info") or {}).get("version"),
        }

    @app.post("/api/live-options")
    def live_options(body: TargetBody) -> dict[str, Any]:
        try:
            with ArmHttp(body.base_url, timeout_s=min(body.timeout_s, 30)) as http:
                return {"ok": True, **fetch_live_options(http)}
        except Exception as exc:
            raise HTTPException(status_code=502, detail=str(exc)) from exc

    @app.post("/api/cases/draft")
    def cases_draft(body: DraftBody) -> dict[str, Any]:
        ctx = _get_ctx(body.base_url, body.profile_id)
        draft = draft_request(body.op, ctx=ctx, profile_id=body.profile_id)
        docs = _docs_cache.get(body.base_url.rstrip("/"))
        if docs is None:
            try:
                with ArmHttp(body.base_url, timeout_s=min(body.timeout_s, 30)) as http:
                    docs = all_operation_docs(fetch_openapi(http))
                _docs_cache[body.base_url.rstrip("/")] = docs
            except Exception:
                docs = {}
        op_docs = dict((docs or {}).get(body.op) or {})
        live: dict[str, Any] = {}
        try:
            with ArmHttp(body.base_url, timeout_s=min(body.timeout_s, 20)) as http:
                live = fetch_live_options(http)
                try:
                    _enrich_draft_live(http, body.op, draft, ctx, op_docs, live)
                except Exception:
                    pass
        except Exception:
            live = {}

        if op_docs:
            op_docs["request_schema"] = resolve_request_schema(
                body.op, op_docs.get("request_schema")
            )
            if op_docs.get("request_schema"):
                sch = annotate_schema_choices(op_docs["request_schema"])
                dof = live.get("dof") or ctx.get("dof") or 6
                try:
                    dof_i = int(dof)
                except (TypeError, ValueError):
                    dof_i = 6
                sch = apply_dof_to_schema(sch, dof_i)
                overlay_live_choices(sch, live.get("field_choices") or {})
                op_docs["request_schema"] = sch

        # OpenAPI 无 requestBody → 不展示/不发送 body
        has_body_schema = bool(op_docs.get("request_schema"))
        draft["expects_body"] = has_body_schema or bool(op_docs.get("request_required"))
        if not draft["expects_body"]:
            draft["body"] = None
        elif draft.get("ok") and draft.get("body") is None and has_body_schema:
            draft["body"] = schema_example(op_docs["request_schema"])
            draft["body_from_schema"] = True

        if ctx.get("session_id") and "{session_id}" in body.op:
            draft.setdefault("path_params", {})
            draft["path_params"].setdefault("session_id", ctx["session_id"])

        draft["docs"] = op_docs
        draft["live_options"] = {
            k: live.get(k)
            for k in ("dof", "job_id", "last_algorithm", "planner_backend", "profiles")
            if live.get(k) is not None
        }
        return draft

    @app.get("/api/last-report")
    def last_report() -> dict[str, Any]:
        return {"ok": True, "report": _last_report, "last_case": _last_case}

    @app.get("/api/workspace")
    def workspace(
        base_url: str = "http://127.0.0.1:7050", profile_id: str = "demo_6r"
    ) -> dict[str, Any]:
        ctx = _get_ctx(base_url, profile_id)
        from arm_client.cases import _ctx_public

        return {"ok": True, "context": _ctx_public(ctx)}

    @app.post("/api/catalog")
    def catalog(body: CatalogBody) -> dict[str, Any]:
        try:
            with ArmHttp(body.base_url, timeout_s=body.timeout_s) as http:
                cat = fetch_catalog(http)
            return {"ok": True, "catalog": cat.to_dict()}
        except Exception as exc:
            raise HTTPException(status_code=502, detail=str(exc)) from exc

    @app.post("/api/prepare")
    def prepare(body: PrepareBody) -> dict[str, Any]:
        if not _run_lock.acquire(blocking=False):
            raise HTTPException(status_code=409, detail="another run in progress")
        try:
            ctx = _get_ctx(
                body.base_url, body.profile_id, reset=body.reset_context
            )
            with ArmHttp(body.base_url, timeout_s=body.timeout_s) as http:
                out = prepare_workspace(
                    http, ctx=ctx, profile_id=body.profile_id
                )
            return out
        except Exception as exc:
            raise HTTPException(status_code=502, detail=str(exc)) from exc
        finally:
            _run_lock.release()

    @app.post("/api/cases/run")
    def cases_run(body: RunCaseBody) -> dict[str, Any]:
        global _last_case
        if not _run_lock.acquire(blocking=False):
            raise HTTPException(status_code=409, detail="another run in progress")
        history_run_id, seq = _history_begin(body)
        try:
            ctx = _get_ctx(
                body.base_url, body.profile_id, reset=body.reset_context
            )
            with ArmHttp(body.base_url, timeout_s=body.timeout_s) as http:
                out = run_case(
                    http,
                    body.op,
                    ctx=ctx,
                    profile_id=body.profile_id,
                    auto_prereq=body.auto_prereq,
                    allow_destructive=body.allow_destructive,
                    body=body.body,
                    params=body.params,
                    path_params=body.path_params,
                    body_provided=body.body_provided,
                    params_provided=body.params_provided,
                    on_step=_history_step_hook(history_run_id, seq),
                )
            _last_case = out
            if history_run_id:
                out["history_run_id"] = history_run_id
            # Auto-finish single-shot unit runs; recipe runs finish via history_finish/UI.
            kind = (body.history_kind or "").strip().lower()
            finish = bool(body.history_finish) or (
                kind == "unit" and not body.history_run_id
            )
            _history_finish_run(history_run_id, bool(out.get("ok")), finish)
            return out
        except Exception as exc:
            kind = (body.history_kind or "").strip().lower()
            finish = bool(body.history_finish) or (
                kind == "unit" and not body.history_run_id
            )
            _history_finish_run(history_run_id, False, finish)
            raise HTTPException(status_code=502, detail=str(exc)) from exc
        finally:
            _run_lock.release()

    @app.post("/api/validate")
    def validate(body: ValidateBody) -> dict[str, Any]:
        global _last_report, _validate_progress
        if not _run_lock.acquire(blocking=False):
            raise HTTPException(status_code=409, detail="validation already running")
        _validate_cancel.clear()
        _validate_progress = {
            "running": True,
            "current": 0,
            "total": 0,
            "op": "",
            "title": "",
            "cancelled": False,
        }

        def _on_progress(cur: int, total: int, step: Any) -> None:
            global _validate_progress
            _validate_progress = {
                "running": True,
                "current": int(cur),
                "total": int(total),
                "op": getattr(step, "openapi_op", "") or "",
                "title": getattr(step, "title", "") or "",
                "cancelled": False,
            }

        try:
            ctx = _get_ctx(body.base_url, body.profile_id, reset=True)
            with ArmHttp(body.base_url, timeout_s=body.timeout_s) as http:
                payload = run_all_cases(
                    http,
                    profile_id=body.profile_id,
                    include_shutdown=body.include_shutdown,
                    include_compare=body.include_compare,
                    should_cancel=_validate_cancel.is_set,
                    on_progress=_on_progress,
                )
            cancelled = bool((payload.get("context") or {}).get("cancelled"))
            ctx.update(
                {
                    "plan_ok": bool((payload.get("context") or {}).get("plan_ok")),
                    "dof": (payload.get("context") or {}).get("dof"),
                    "adapter_id": (payload.get("context") or {}).get("adapter_id"),
                    "session_id": (payload.get("context") or {}).get("session_id"),
                    "_passed_ops": sorted((payload.get("by_op") or {}).keys()),
                }
            )
            _last_report = payload
            store = get_history_store()
            unit_run_id = store.start_run(
                kind="unit",
                recipe_id=None,
                meta={
                    "base_url": body.base_url,
                    "profile_id": body.profile_id,
                    "include_compare": body.include_compare,
                    "include_shutdown": body.include_shutdown,
                },
            )
            for i, step in enumerate(payload.get("steps") or [], start=1):
                if isinstance(step, dict):
                    _step_dict_to_history(store, unit_run_id, i, step)
            unit_ok = bool(payload.get("ok")) and not cancelled
            store.finish_run(unit_run_id, ok=unit_ok)
            return {
                "ok": unit_ok,
                "cancelled": cancelled,
                "report": payload,
                "history_run_id": unit_run_id,
            }
        except Exception as exc:
            raise HTTPException(status_code=502, detail=str(exc)) from exc
        finally:
            _validate_progress = {
                **_validate_progress,
                "running": False,
                "cancelled": _validate_cancel.is_set(),
            }
            _run_lock.release()

    @app.get("/api/history/runs")
    def history_list_runs(limit: int = 50) -> dict[str, Any]:
        runs = get_history_store().list_runs(limit=limit)
        return {"ok": True, "runs": runs}

    @app.get("/api/history/runs/{run_id}")
    def history_get_run(run_id: str) -> dict[str, Any]:
        run = get_history_store().get_run(run_id)
        if run is None:
            raise HTTPException(status_code=404, detail="run not found")
        return {"ok": True, "run": run}

    @app.post("/api/history/runs/{run_id}/finish")
    def history_finish_run(run_id: str, body: HistoryFinishBody) -> dict[str, Any]:
        store = get_history_store()
        if store.get_run(run_id) is None:
            raise HTTPException(status_code=404, detail="run not found")
        store.finish_run(run_id, ok=body.ok)
        return {"ok": True, "run_id": run_id, "finished_ok": body.ok}

    @app.delete("/api/history/runs/{run_id}")
    def history_delete_run(run_id: str) -> dict[str, Any]:
        deleted = get_history_store().delete_run(run_id)
        if not deleted:
            raise HTTPException(status_code=404, detail="run not found")
        return {"ok": True, "deleted": run_id}

    @app.post("/api/history/runs/{run_id}/replay")
    def history_replay(run_id: str, body: HistoryReplayBody) -> dict[str, Any]:
        store = get_history_store()
        source = store.get_run(run_id)
        if source is None:
            raise HTTPException(status_code=404, detail="run not found")
        new_run_id = store.start_run(
            kind="replay",
            recipe_id=source.get("recipe_id"),
            meta={
                "replayed_from": run_id,
                "base_url": body.base_url,
            },
        )
        results: list[dict[str, Any]] = []
        seq = 0
        all_ok = True
        http_methods = {"GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"}
        try:
            with ArmHttp(body.base_url, timeout_s=body.timeout_s) as http:
                for step in source.get("steps") or []:
                    seq += 1
                    method = (step.get("method") or "").upper()
                    op = str(step.get("op") or "")
                    path = step.get("path") or ""
                    if (
                        method == "LOCAL"
                        or op.startswith("local:")
                        or method not in http_methods
                        or not path
                    ):
                        store.append_step(
                            new_run_id,
                            seq,
                            op=op,
                            method=method or "LOCAL",
                            path=path,
                            response_ok=False,
                            error="local-only: skipped on replay",
                        )
                        results.append(
                            {
                                "seq": seq,
                                "op": op,
                                "skipped": True,
                                "reason": "local-only",
                            }
                        )
                        continue
                    req = step.get("request_json")
                    if isinstance(req, dict) and req.get("__truncated__"):
                        store.append_step(
                            new_run_id,
                            seq,
                            op=op,
                            method=method,
                            path=path,
                            response_ok=False,
                            error="truncated request — cannot replay",
                        )
                        results.append(
                            {
                                "seq": seq,
                                "op": op,
                                "skipped": True,
                                "reason": "truncated",
                            }
                        )
                        all_ok = False
                        continue
                    call = http.call(
                        method,
                        path,
                        json_body=req if isinstance(req, (dict, list)) else req,
                        openapi_op=op,
                    )
                    store.append_step(
                        new_run_id,
                        seq,
                        op=op,
                        method=method,
                        path=path,
                        request_json=req,
                        response_status=call.status,
                        response_ok=call.ok,
                        elapsed_ms=call.elapsed_ms,
                        error=call.error,
                    )
                    if not call.ok:
                        all_ok = False
                    results.append(
                        {
                            "seq": seq,
                            "op": op,
                            "ok": call.ok,
                            "status": call.status,
                            "elapsed_ms": call.elapsed_ms,
                            "error": call.error,
                        }
                    )
        except Exception as exc:
            store.finish_run(new_run_id, ok=False)
            raise HTTPException(status_code=502, detail=str(exc)) from exc
        store.finish_run(new_run_id, ok=all_ok)
        return {
            "ok": all_ok,
            "source_run_id": run_id,
            "run_id": new_run_id,
            "results": results,
        }

    @app.post("/api/validate/cancel")
    def validate_cancel() -> dict[str, Any]:
        _validate_cancel.set()
        return {"ok": True, "cancelling": True}

    @app.get("/api/validate/progress")
    def validate_progress() -> dict[str, Any]:
        return {"ok": True, **_validate_progress}

    @app.post("/api/ec616/pull-run")
    def ec616_pull_run(body: Ec616PullBody) -> dict[str, Any]:
        """R1: execute ec616_tt dialect on this host; planner only scores."""
        from arm_client.ec616_executor import Ec616ExecutorError, run_ec616_pull_commands

        commands = list(body.commands or [])
        export_payload: dict[str, Any] | None = None
        try:
            with ArmHttp(body.base_url, timeout_s=body.timeout_s) as http:
                if not commands:
                    exp = http.call(
                        "POST",
                        "/api/execution/export",
                        json_body={"adapter_id": body.adapter_id, "max_commands": 20000},
                    )
                    if not exp.ok:
                        raise HTTPException(
                            status_code=502,
                            detail=exp.response_json or exp.error or "export failed",
                        )
                    export_payload = exp.response_json if isinstance(exp.response_json, dict) else {}
                    commands = list((export_payload or {}).get("commands") or [])
                if not commands:
                    raise HTTPException(status_code=400, detail="no EC commands to run")
                try:
                    from arm_client.robot_monitor import (
                        RobotMonitorError,
                        get_robot_monitor,
                    )

                    mon = get_robot_monitor()

                    def _estop_check() -> bool:
                        return bool(mon.estop_latched())

                    reuse = None
                    robot_ip = body.robot_ip or None
                    if not body.dry_run:
                        st = mon.status()
                        if st.get("connected"):
                            try:
                                reuse = mon.borrow_executor()
                            except RobotMonitorError as exc:
                                raise HTTPException(
                                    status_code=400,
                                    detail={"code": exc.code, "message": exc.message},
                                ) from exc
                            if not robot_ip:
                                robot_ip = st.get("robot_ip")
                            if not st.get("armed"):
                                # Export stream usually contains arm/tt_init; still warn early
                                # if session cannot arm (estop). Soft check only.
                                pass
                        elif not robot_ip:
                            raise HTTPException(
                                status_code=400,
                                detail={
                                    "code": "not_connected",
                                    "message": "真机执行请先侧栏连接机械臂，或填写 robot_ip",
                                },
                            )

                    result = run_ec616_pull_commands(
                        commands,
                        dry_run=body.dry_run,
                        robot_ip=robot_ip,
                        e_max_deg=body.e_max_deg,
                        fault_debounce=body.fault_debounce,
                        monitor_stale_s=body.monitor_stale_s,
                        soft_estop_check=_estop_check,
                        tracking_bias_rad=float(body.tracking_bias_rad or 0.0),
                        inject_estop_at_s=body.inject_estop_at_s,
                        tt_overrun_s=body.tt_overrun_s,
                        tt_lead_samples=float(body.tt_lead_samples),
                        executor=reuse,
                        sample_dynamics=bool(body.sample_dynamics),
                        dynamics_include_gravity=bool(body.dynamics_include_gravity),
                    )
                except Ec616ExecutorError as exc:
                    raise HTTPException(
                        status_code=400,
                        detail={"code": exc.code, "message": exc.message},
                    ) from exc
                report = None
                if body.analyze and result.get("measured"):
                    nominal = list((export_payload or {}).get("nominal") or [])
                    if not nominal:
                        # rebuild minimal nominal from tt_add_joint
                        for c in commands:
                            if str(c.get("op")) != "tt_add_joint":
                                continue
                            q = c.get("joints_rad")
                            if q is None:
                                continue
                            nominal.append(
                                {
                                    "t": c.get("t") or 0.0,
                                    "q_rad": q,
                                    "op": "tt_add_joint",
                                    "i": c.get("i"),
                                }
                            )
                    an = http.call(
                        "POST",
                        "/api/execution/sessions/analyze",
                        json_body={
                            "adapter_id": body.adapter_id,
                            "measured": result["measured"],
                            "nominal": nominal,
                            "stop_reason": result.get("stop_reason"),
                            "e_max_deg": body.e_max_deg,
                            "lag_max_s": body.lag_max_s,
                            "fault_debounce": body.fault_debounce,
                        },
                    )
                    report = an.response_json if an.ok else {"ok": False, "detail": an.response_json}
                dynamics = result.get("dynamics") if isinstance(result, dict) else None
                return {
                    "ok": bool(result.get("ok")),
                    "execution": result,
                    "dynamics": dynamics,
                    "export": {
                        "adapter_id": (export_payload or {}).get("adapter_id") or body.adapter_id,
                        "n_commands": len(commands),
                        "n_nominal": len((export_payload or {}).get("nominal") or []),
                    }
                    if export_payload is not None
                    else {"n_commands": len(commands)},
                    "report": report,
                }
        except HTTPException:
            raise
        except Exception as exc:
            raise HTTPException(status_code=502, detail=str(exc)) from exc

    @app.get("/api/ec616/hil/scene")
    def ec616_hil_scene() -> dict[str, Any]:
        """R4 white-box: fixed obstacle scene JSON (PUT to Planner /api/scene)."""
        from arm_client.hil import load_manifest, load_scene

        man = load_manifest()
        scene = load_scene(man)
        return {
            "ok": True,
            "manifest_id": man.get("id"),
            "n_obstacles": len(scene.get("obstacles") or []),
            "scene": scene,
            "start_q": man.get("start_q"),
            "goal_q": man.get("goal_q"),
            "seed": man.get("seed"),
            "algorithm": man.get("algorithm"),
        }

    @app.post("/api/ec616/hil/mutate")
    def ec616_hil_mutate(body: Ec616HilMutateBody) -> dict[str, Any]:
        """R4 white-box: mutate exported commands; does not execute."""
        from arm_client.hil import _mutate_max_delta, _mutate_soft_limit

        inj = str(body.inject or "").lower().strip()
        if inj == "max_delta":
            cmds = _mutate_max_delta(list(body.commands))
            note = "中段 tt_add_joint 加大 |Δq|，期望客户端 MAX_DELTA"
        elif inj == "soft_limit":
            cmds = _mutate_soft_limit(list(body.commands))
            note = "首点关节越软限位，期望客户端 SOFT_LIMIT"
        else:
            raise HTTPException(
                status_code=400,
                detail="inject 仅支持 max_delta|soft_limit；tracking_lag/estop 用 pull-run 参数",
            )
        return {
            "ok": True,
            "inject": inj,
            "n_commands": len(cmds),
            "commands": cmds,
            "note": note,
        }

    @app.get("/api/ec616/g2/catalog")
    def ec616_g2_catalog() -> dict[str, Any]:
        """G2 Client-side scenario catalog (mirrors Planner G2)."""
        from arm_client.g2_scenarios import catalog

        return catalog()

    @app.get("/api/ec616/g5/catalog")
    def ec616_g5_catalog() -> dict[str, Any]:
        """G5 prepare modes for Client materials."""
        from arm_client.g5_materials import catalog

        return catalog()

    @app.post("/api/ec616/g5/prepare-materials")
    def ec616_g5_prepare_materials(body: Ec616G5PrepareBody) -> dict[str, Any]:
        """G5: build points materials for Planner /analyze."""
        from arm_client.g5_materials import prepare_materials

        out = prepare_materials(
            base_url=body.base_url,
            timeout_s=body.timeout_s,
            mode=body.mode,
            qs=body.qs,
            points=body.points,
            tcp=body.tcp,
            offset_xyz=body.offset_xyz,
            pos_err_m_max=body.pos_err_m_max,
            rot_err_rad_max=body.rot_err_rad_max,
            include_snapshot=body.include_snapshot,
            label=body.label,
            compare_before=body.compare_before,
        )
        if not out.get("ok"):
            raise HTTPException(status_code=400, detail=out.get("error") or out)
        return out

    @app.post("/api/ec616/dynamics/record")
    def ec616_dynamics_record(body: Ec616DynamicsRecordBody) -> dict[str, Any]:
        """G11: dynamics samples from dry_run excitation or live EC monitor."""
        from arm_client.ec616_dynamics import record_dynamics_samples
        from arm_client.ec616_executor import Ec616ExecutorError

        try:
            out = record_dynamics_samples(
                dry_run=bool(body.dry_run),
                duration_s=body.duration_s,
                dt=body.dt,
                n_samples=body.n_samples,
                robot_ip=body.robot_ip,
                include_gravity=body.include_gravity,
                num_joints=body.num_joints,
                q_start=body.q_start,
                q_goal=body.q_goal,
                goto_start_first=bool(body.goto_start_first),
                near_start_deg=float(body.near_start_deg),
            )
        except Ec616ExecutorError as exc:
            raise HTTPException(
                status_code=400, detail={"code": exc.code, "message": exc.message}
            ) from exc

        if body.proxy_identify and out.get("samples"):
            with ArmHttp(body.base_url, timeout_s=body.timeout_s) as http:
                r = http.call(
                    "POST",
                    "/api/model/dynamics/identify",
                    json_body={
                        "samples": out["samples"],
                        "method": "ols",
                        "tau_unit": out.get("tau_unit") or "nm",
                        "include_gravity": body.include_gravity,
                        "persist": body.identify_persist,
                        "dry_run": False,
                    },
                    expect={200, 404, 422, 502},
                )
                ident = r.response_json if isinstance(r.response_json, dict) else {}
                out["identify"] = {
                    "ok": r.ok,
                    "status": r.status,
                    "body": ident,
                }
        return out

    @app.post("/api/ec616/g2/run-scenario")
    def ec616_g2_run_scenario(body: Ec616G2ScenarioBody) -> dict[str, Any]:
        """G2: inject + capture observed_states for Planner analyze."""
        from arm_client.g2_scenarios import run_g2_scenario

        reuse = None
        robot_ip = body.robot_ip or None
        if not body.dry_run:
            try:
                from arm_client.robot_monitor import RobotMonitorError, get_robot_monitor

                mon = get_robot_monitor()
                st = mon.status()
                if st.get("connected"):
                    try:
                        reuse = mon.borrow_executor()
                    except RobotMonitorError as exc:
                        raise HTTPException(
                            status_code=400,
                            detail={"code": exc.code, "message": exc.message},
                        ) from exc
                    if not robot_ip:
                        robot_ip = st.get("robot_ip")
                elif not robot_ip:
                    raise HTTPException(
                        status_code=400,
                        detail={
                            "code": "not_connected",
                            "message": "真机 G2 注入请先侧栏连接，或填写 robot_ip",
                        },
                    )
            except HTTPException:
                raise
            except Exception as exc:  # noqa: BLE001
                raise HTTPException(status_code=400, detail=str(exc)) from exc

        out = run_g2_scenario(
            scenario_id=body.scenario_id,
            commands=list(body.commands),
            dry_run=body.dry_run,
            robot_ip=robot_ip,
            executor=reuse,
        )
        if out.get("error") and not out.get("materials"):
            raise HTTPException(status_code=400, detail=out.get("error"))
        return out

    @app.post("/api/ec616/hil/export-gate")
    def ec616_hil_export_gate(body: Ec616HilExportGateBody) -> dict[str, Any]:
        """R4 white-box: Planner export require_executable with absurd TT limits."""
        with ArmHttp(body.base_url, timeout_s=body.timeout_s) as http:
            r = http.call(
                "POST",
                "/api/execution/export",
                json_body={
                    "adapter_id": body.adapter_id,
                    "max_commands": 200,
                    "require_executable": True,
                    "stream_max_rad_s": body.stream_max_rad_s,
                    "max_delta_deg": body.max_delta_deg,
                },
                expect={409, 200},
            )
            payload = r.response_json if isinstance(r.response_json, dict) else {}
            ok = r.status == 409 and str(payload.get("error")) == "not_executable"
            return {
                "ok": ok,
                "export_status": r.status,
                "error": payload.get("error"),
                "message": payload.get("message"),
                "detail": payload.get("detail"),
                "expect": {"http": 409, "error": "not_executable"},
            }

    @app.post("/api/ec616/hil-run")
    def ec616_hil_run(body: Ec616HilBody) -> dict[str, Any]:
        """R4 batch wrapper for CI smoke only — UI must use open recipe steps."""
        from arm_client.hil import run_ec616_hil

        all_scenarios = bool(body.all) and not body.scenario
        try:
            return run_ec616_hil(
                base_url=body.base_url,
                scenario=body.scenario,
                all_scenarios=all_scenarios or (not body.scenario),
                include_optional=bool(body.include_optional),
                dry_run=bool(body.dry_run),
                robot_ip=(body.robot_ip or None),
                manifest_path=body.manifest_path,
                timeout_s=body.timeout_s,
            )
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except Exception as exc:  # noqa: BLE001
            raise HTTPException(status_code=500, detail=str(exc)) from exc

    @app.post("/api/robot/connect")
    def robot_connect(body: RobotConnectBody) -> dict[str, Any]:
        from arm_client.robot_monitor import RobotMonitorError, get_robot_monitor

        try:
            return get_robot_monitor().connect(
                robot_ip=body.robot_ip,
                dialect=body.dialect,
                robot_tcp_port=body.robot_tcp_port,
                monitor_port=body.monitor_port,
            )
        except RobotMonitorError as exc:
            raise HTTPException(
                status_code=400, detail={"code": exc.code, "message": exc.message}
            ) from exc

    @app.post("/api/robot/disconnect")
    def robot_disconnect() -> dict[str, Any]:
        from arm_client.robot_monitor import get_robot_monitor

        return get_robot_monitor().disconnect()

    @app.post("/api/robot/estop")
    def robot_estop() -> dict[str, Any]:
        """R2 software estop: latch + disconnect monitor; interrupts pull-run via flag."""
        from arm_client.robot_monitor import get_robot_monitor

        return get_robot_monitor().soft_estop("ui/api software estop")

    @app.post("/api/robot/estop/clear")
    def robot_estop_clear() -> dict[str, Any]:
        from arm_client.robot_monitor import get_robot_monitor

        return get_robot_monitor().clear_estop()

    @app.post("/api/robot/arm")
    def robot_arm() -> dict[str, Any]:
        from arm_client.robot_monitor import RobotMonitorError, get_robot_monitor

        try:
            return get_robot_monitor().arm()
        except RobotMonitorError as exc:
            raise HTTPException(
                status_code=400, detail={"code": exc.code, "message": exc.message}
            ) from exc

    @app.post("/api/robot/disarm")
    def robot_disarm(body: RobotDisarmBody | None = None) -> dict[str, Any]:
        from arm_client.robot_monitor import RobotMonitorError, get_robot_monitor

        stop = True if body is None else bool(body.stop)
        try:
            return get_robot_monitor().disarm(stop=stop)
        except RobotMonitorError as exc:
            raise HTTPException(
                status_code=400, detail={"code": exc.code, "message": exc.message}
            ) from exc

    @app.post("/api/robot/safety-config")
    def robot_safety_config(body: RobotSafetyConfigBody) -> dict[str, Any]:
        from arm_client.robot_monitor import get_robot_monitor

        return get_robot_monitor().configure(
            reconnect_max=body.reconnect_max,
            reconnect_backoff_s=body.reconnect_backoff_s,
            monitor_stale_s=body.monitor_stale_s,
            q_min=body.q_min,
            q_max=body.q_max,
        )

    @app.get("/api/robot/status")
    def robot_status() -> dict[str, Any]:
        from arm_client.robot_monitor import get_robot_monitor

        return get_robot_monitor().status()

    @app.get("/api/robot/joints")
    def robot_joints() -> dict[str, Any]:
        from arm_client.robot_monitor import RobotMonitorError, get_robot_monitor

        try:
            return get_robot_monitor().joints()
        except RobotMonitorError as exc:
            raise HTTPException(
                status_code=400, detail={"code": exc.code, "message": exc.message}
            ) from exc

    @app.get("/api/robot/torque-probe")
    def robot_torque_probe() -> dict[str, Any]:
        """Probe monitor_info for jointTorque/torque (G11 preflight)."""
        from arm_client.robot_monitor import RobotMonitorError, get_robot_monitor

        try:
            return get_robot_monitor().probe_torque()
        except RobotMonitorError as exc:
            raise HTTPException(
                status_code=400, detail={"code": exc.code, "message": exc.message}
            ) from exc

    @app.post("/api/viz/preview")
    def viz_preview(body: VizPreviewBody) -> dict[str, Any]:
        """Load profile if needed, preview_fk on planner, rewrite asset URLs for canvas."""
        global _proxy_target_base
        _proxy_target_base = body.base_url.rstrip("/")
        q = list(body.q) if body.q is not None else None
        try:
            with ArmHttp(body.base_url, timeout_s=body.timeout_s) as http:
                if body.load_profile:
                    lp = http.call(
                        "POST",
                        "/api/runtime/load-profile",
                        json_body={"id": body.profile_id},
                    )
                    if not lp.ok:
                        raise HTTPException(
                            status_code=502,
                            detail=lp.response_json or lp.error or "load-profile failed",
                        )
                    if q is None:
                        meta = (
                            (lp.response_json or {}).get("profile")
                            if isinstance(lp.response_json, dict)
                            else {}
                        ) or {}
                        sq = meta.get("start_q")
                        if isinstance(sq, list) and sq:
                            q = [float(x) for x in sq]
                if q is None:
                    q = [0.0] * 6
                prev = http.call(
                    "POST", "/api/model/preview_fk", json_body={"q": q}
                )
                if not prev.ok:
                    raise HTTPException(
                        status_code=502,
                        detail=prev.response_json or prev.error or "preview_fk failed",
                    )
                data = prev.response_json if isinstance(prev.response_json, dict) else {}
                out = _rewrite_viz_assets(dict(data))
                out["ok"] = True
                out["q"] = q
                out["profile_id"] = body.profile_id
                return out
        except HTTPException:
            raise
        except Exception as exc:
            raise HTTPException(status_code=502, detail=str(exc)) from exc

    @app.post("/api/viz/workspace")
    def viz_workspace(body: TargetBody) -> dict[str, Any]:
        """Fetch planner last plan workspace_viz (path+traj frames) for Client canvas."""
        global _proxy_target_base
        _proxy_target_base = body.base_url.rstrip("/")
        try:
            with ArmHttp(body.base_url, timeout_s=body.timeout_s) as http:
                viz = http.call("GET", "/api/plan/last/workspace_viz")
                if not viz.ok:
                    raise HTTPException(
                        status_code=502,
                        detail=viz.response_json or viz.error or "workspace_viz failed",
                    )
                data = viz.response_json if isinstance(viz.response_json, dict) else {}
                out = _rewrite_viz_assets(dict(data))
                out["ok"] = True
                out["profile_id"] = body.profile_id
                return out
        except HTTPException:
            raise
        except Exception as exc:
            raise HTTPException(status_code=502, detail=str(exc)) from exc

    @app.get("/favicon.ico", include_in_schema=False)
    def favicon() -> FileResponse:
        return FileResponse(static / "icons" / "favicon.png")

    return app
