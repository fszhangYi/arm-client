"""Per-OpenAPI-operation unit cases — one clickable test per API."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Callable

from arm_client.http_client import ArmHttp
from arm_client.runner import StepResult, run_suite
from arm_client.suite import Step, build_suite, _resolve


# Ops that need a writable (phase=open) push session — not a completed one.
_NEEDS_OPEN_SESSION = {
    "POST /api/execution/sessions/{session_id}/telemetry",
    "POST /api/execution/sessions/{session_id}/complete",
}

_SESSION_OPEN_OP = "POST /api/execution/sessions"

# Soft dependency chains: before running `op`, ensure these ops succeeded in ctx
# (or run them first). Keys are openapi_op strings.
PREREQS: dict[str, list[str]] = {
    "DELETE /api/runtime/profiles/{profile_id}": ["POST /api/runtime/profiles"],
    "PUT /api/runtime/planner-backend": ["GET /api/runtime/planner-backend"],
    "PUT /api/model/tool": ["GET /api/model/tool"],
    "POST /api/model/preview_fk": ["GET /api/model"],
    "POST /api/model/fk": ["GET /api/model"],
    "POST /api/model/ik": ["POST /api/model/fk"],
    "POST /api/model/path_fk": ["GET /api/model"],
    "POST /api/model/joint_convert": ["GET /api/model"],
    "PUT /api/scene": ["GET /api/scene"],
    "PUT /api/plan/defaults": ["GET /api/plan/defaults"],
    "PUT /api/plan/trajectory/defaults": ["GET /api/plan/trajectory/defaults"],
    "POST /api/runtime/profiles": ["GET /api/runtime/profiles"],
    "POST /api/plan/run": [
        "POST /api/runtime/load-profile",
        "GET /api/model",
        "GET /api/plan/algorithms",
        "GET /api/runtime/profiles",
    ],
    "GET /api/plan/last": ["POST /api/plan/run"],
    "GET /api/plan/last/trajectory_fk": ["POST /api/plan/run"],
    "GET /api/plan/last/timed_trajectory_fk": ["POST /api/plan/run"],
    "GET /api/plan/last/workspace_viz": ["POST /api/plan/run"],
    "POST /api/plan/trajectory": ["POST /api/plan/run", "GET /api/plan/trajectory/defaults"],
    "GET /api/plan/last/trajectory": ["POST /api/plan/run"],
    "GET /api/plan/last/trajectory/verify": ["POST /api/plan/run"],
    "POST /api/plan/last/trajectory/verify": ["POST /api/plan/run"],
    "GET /api/plan/last/trajectory/executability": ["POST /api/plan/run"],
    "POST /api/plan/last/trajectory/executability": ["POST /api/plan/run"],
    "POST /api/plan/export/json": ["POST /api/plan/run"],
    "POST /api/plan/export/png": ["POST /api/plan/run"],
    "POST /api/plan/optimize-compare": [
        "POST /api/runtime/load-profile",
        "GET /api/model",
        "GET /api/plan/algorithms",
    ],
    "GET /api/plan/last/optimize-compare": ["POST /api/plan/optimize-compare"],
    "POST /api/plan/compare": [
        "POST /api/runtime/load-profile",
        "GET /api/model",
        "GET /api/plan/algorithms",
        "GET /api/runtime/profiles",
    ],
    "GET /api/plan/compare/last": ["POST /api/plan/compare"],
    "POST /api/plan/compare/select": ["POST /api/plan/compare"],
    "POST /api/execution/preview": ["POST /api/plan/run", "GET /api/execution/adapters"],
    "POST /api/execution/export": ["POST /api/plan/run", "GET /api/execution/adapters"],
    "POST /api/execution/executability": [
        "POST /api/plan/run",
        "GET /api/execution/adapters",
    ],
    "POST /api/execution/sessions/analyze": [
        "POST /api/plan/run",
        "GET /api/execution/adapters",
        "POST /api/execution/export",
    ],
    "POST /api/execution/sessions": ["POST /api/plan/run", "GET /api/execution/adapters"],
    "POST /api/execution/sessions/{session_id}/telemetry": ["POST /api/execution/sessions"],
    "GET /api/execution/sessions/{session_id}": ["POST /api/execution/sessions"],
    "POST /api/execution/sessions/{session_id}/complete": [
        "POST /api/execution/sessions",
        "POST /api/execution/sessions/{session_id}/telemetry",
    ],
    "POST /api/execution/play": ["POST /api/plan/run", "GET /api/execution/adapters"],
    "GET /api/execution/stream": ["POST /api/execution/play"],
    "POST /api/execution/stop": ["POST /api/execution/play"],
    "GET /api/r8/actions": [],
    "GET /api/r8/status": [],
    "GET /api/r8/recipes": [],
    "GET /api/r8/recipes/{recipe_id}": ["GET /api/r8/recipes"],
    "POST /api/r8/preview": ["GET /api/r8/actions"],
    "POST /api/r8/run": ["GET /api/r8/status"],
    "POST /api/r8/sync": ["GET /api/r8/status"],
    "POST /api/r8/plan": ["GET /api/r8/status"],
    "POST /api/r8/compare": ["GET /api/r8/status"],
    "POST /api/r8/pull-path": ["GET /api/r8/status"],
    "POST /api/r8/launch": ["GET /api/r8/status"],
    "POST /api/r8/stop": ["GET /api/r8/status"],
    "POST /api/r8/recipes/{recipe_id}/run": ["GET /api/r8/recipes"],
    "GET /api/gplus/modules/{module_id}": ["GET /api/gplus/modules"],
    "POST /api/gplus/modules/{module_id}/run": ["GET /api/gplus/modules"],
    "POST /api/gplus/modules/{module_id}/analyze": ["GET /api/gplus/modules"],
    "POST /api/gplus/modules/{module_id}/run-offline": ["GET /api/gplus/modules"],
    "POST /api/gplus/batch-offline": ["GET /api/gplus/modules"],
    "POST /api/gplus/run-g17": ["GET /api/gplus/modules"],
}


@dataclass
class CaseDef:
    key: str  # METHOD path template
    step: Step
    destructive: bool = False

    def to_meta(self) -> dict[str, Any]:
        return {
            "key": self.key,
            "id": self.step.id,
            "title": self.step.title,
            "group": self.step.group,
            "method": self.step.method,
            "path_template": self.key.split(" ", 1)[-1],
            "destructive": self.destructive,
            "optional": self.step.optional,
            "prereqs": list(PREREQS.get(self.key, [])),
            "stream": self.step.stream,
        }


def _index_steps(
    *,
    profile_id: str = "demo_6r",
    include_shutdown: bool = True,
    include_compare: bool = True,
) -> dict[str, Step]:
    """One Step per openapi_op (first occurrence wins; reload-profile skipped)."""
    steps = build_suite(
        profile_id=profile_id,
        include_shutdown=include_shutdown,
        include_compare=include_compare,
    )
    out: dict[str, Step] = {}
    for step in steps:
        # Prefer the primary load-profile step over reload
        if step.id == "rt.reload_profile":
            continue
        if step.openapi_op not in out:
            out[step.openapi_op] = step
    # Explicit shutdown case even if include_shutdown was false in suite default
    if include_shutdown and "POST /api/shutdown" not in out:
        for step in build_suite(
            profile_id=profile_id, include_shutdown=True, include_compare=False
        ):
            if step.openapi_op == "POST /api/shutdown":
                out[step.openapi_op] = step
                break
    return out


def list_cases(
    *,
    profile_id: str = "demo_6r",
    include_shutdown: bool = True,
) -> list[CaseDef]:
    indexed = _index_steps(
        profile_id=profile_id,
        include_shutdown=include_shutdown,
        include_compare=True,
    )
    cases = [
        CaseDef(
            key=k,
            step=s,
            destructive=(k == "POST /api/shutdown"),
        )
        for k, s in indexed.items()
    ]
    # stable group order
    group_order = {
        "system": 0,
        "auth": 1,
        "runtime": 2,
        "model": 3,
        "scene": 4,
        "plan": 5,
        "execution": 6,
        "gplus": 7,
        "r8": 8,
    }
    cases.sort(key=lambda c: (group_order.get(c.step.group, 99), c.key))
    return cases


def cases_meta(**kwargs: Any) -> list[dict[str, Any]]:
    return [c.to_meta() for c in list_cases(**kwargs)]


def _apply_path_params(template: str, path_params: dict[str, Any] | None, ctx: dict[str, Any]) -> str:
    path = template
    params = dict(path_params or {})
    # defaults from ctx for common ids
    if "session_id" not in params and ctx.get("session_id"):
        params["session_id"] = ctx["session_id"]
    for name, value in params.items():
        path = path.replace("{" + str(name) + "}", str(value))
    return path


def draft_request(
    op_key: str,
    *,
    ctx: dict[str, Any] | None = None,
    profile_id: str = "demo_6r",
) -> dict[str, Any]:
    """Resolve default method/path/body/params for the editor without calling arm."""
    ctx = ctx if ctx is not None else {"profile_id": profile_id}
    ctx.setdefault("profile_id", profile_id)
    indexed = _index_steps(
        profile_id=profile_id, include_shutdown=True, include_compare=True
    )
    if op_key not in indexed:
        return {"ok": False, "error": f"unknown op: {op_key}"}
    step = indexed[op_key]
    template = op_key.split(" ", 1)[-1]
    path = str(_resolve(step.path, ctx))
    body = _resolve(step.body, ctx)
    params = _resolve(step.params, ctx)
    path_params: dict[str, Any] = {}
    if ctx.get("session_id") and "{session_id}" in template:
        path_params["session_id"] = ctx["session_id"]
    if "{recipe_id}" in template:
        path_params["recipe_id"] = ctx.get("recipe_id") or "smoke"
        # Prefer concrete suite path when already resolved (e.g. .../smoke/run)
        if "{" not in path and "/recipes/" in path:
            pass
        else:
            path = template.replace("{recipe_id}", str(path_params["recipe_id"]))
    return {
        "ok": True,
        "op": op_key,
        "method": step.method,
        "path_template": template,
        "path": path,
        "body": body,
        "params": params,
        "path_params": path_params,
        "expects_body": step.method.upper() in {"POST", "PUT", "PATCH"},
        "stream": step.stream,
        "context": _ctx_public(ctx),
    }


HistoryStepHook = Callable[[StepResult], None]


def _run_step(
    http: ArmHttp,
    step: Step,
    ctx: dict[str, Any],
    *,
    body_override: Any = None,
    params_override: dict[str, Any] | None = None,
    path_params: dict[str, Any] | None = None,
    use_body_override: bool = False,
    use_params_override: bool = False,
    on_step: HistoryStepHook | None = None,
) -> StepResult:
    if step.skip_if is not None and not (
        use_body_override or use_params_override or path_params
    ):
        # manual runs still honor skip only when no explicit overrides? prefer always try when manual
        reason = step.skip_if(ctx)
        if reason:
            skipped = StepResult(
                id=step.id,
                title=step.title,
                group=step.group,
                openapi_op=step.openapi_op,
                status="skipped",
                optional=step.optional,
                skip_reason=reason,
            )
            if on_step:
                on_step(skipped)
            return skipped

    template = step.openapi_op.split(" ", 1)[-1]
    if path_params is not None or "{" in template:
        path = _apply_path_params(template, path_params, ctx)
        # if template still unresolved, fall back to step.path callable
        if "{" in path:
            path = str(_resolve(step.path, ctx))
    else:
        path = str(_resolve(step.path, ctx))

    if use_body_override:
        body = body_override
    else:
        body = _resolve(step.body, ctx)
    if use_params_override:
        params = params_override
    else:
        params = _resolve(step.params, ctx)

    call = http.call(
        step.method,
        path,
        json_body=body,
        params=params,
        expect=step.expect,
        openapi_op=step.openapi_op,
        stream=step.stream,
    )
    check_error = None
    if call.ok and step.check is not None:
        check_error = step.check(call, ctx)

    status = "passed"
    if not call.ok or check_error:
        status = "skipped" if step.optional else "failed"

    if call.ok and step.after is not None and not check_error:
        try:
            step.after(call, ctx)
        except Exception as exc:
            check_error = f"after-hook: {exc}"
            status = "skipped" if step.optional else "failed"

    result = StepResult(
        id=step.id,
        title=step.title,
        group=step.group,
        openapi_op=step.openapi_op,
        status=status,
        optional=step.optional,
        check_error=check_error,
        call=call,
    )
    if on_step:
        on_step(result)
    return result


def _ensure_prereqs(
    http: ArmHttp,
    op_key: str,
    ctx: dict[str, Any],
    indexed: dict[str, Step],
    *,
    auto_prereq: bool,
    stack: list[str] | None = None,
    on_step: HistoryStepHook | None = None,
) -> list[StepResult]:
    if not auto_prereq:
        return []
    stack = stack or []
    if op_key in stack:
        return []
    stack.append(op_key)
    results: list[StepResult] = []
    done: set[str] = set(ctx.get("_passed_ops") or [])
    # stale completed session cannot accept telemetry — force reopen
    if (
        op_key in _NEEDS_OPEN_SESSION
        and (
            not ctx.get("session_id")
            or ctx.get("session_phase") == "done"
        )
    ):
        done.discard(_SESSION_OPEN_OP)
        ctx["_passed_ops"] = sorted(done)

    for pre in PREREQS.get(op_key, []):
        if pre in done and not (
            pre == _SESSION_OPEN_OP and op_key in _NEEDS_OPEN_SESSION
            and ctx.get("session_phase") == "done"
        ):
            continue
        if pre not in indexed:
            continue
        results.extend(
            _ensure_prereqs(
                http,
                pre,
                ctx,
                indexed,
                auto_prereq=True,
                stack=stack,
                on_step=on_step,
            )
        )
        if pre in set(ctx.get("_passed_ops") or []) and not (
            pre == _SESSION_OPEN_OP
            and op_key in _NEEDS_OPEN_SESSION
            and ctx.get("session_phase") == "done"
        ):
            continue
        r = _run_step(http, indexed[pre], ctx, on_step=on_step)
        results.append(r)
        if r.status == "passed":
            done = set(ctx.get("_passed_ops") or [])
            done.add(pre)
            ctx["_passed_ops"] = sorted(done)
        else:
            # stop chain on hard fail
            if r.status == "failed":
                break
    return results


def run_case(
    http: ArmHttp,
    op_key: str,
    *,
    ctx: dict[str, Any] | None = None,
    profile_id: str = "demo_6r",
    auto_prereq: bool = True,
    allow_destructive: bool = False,
    body: Any = None,
    params: dict[str, Any] | None = None,
    path_params: dict[str, Any] | None = None,
    body_provided: bool = False,
    params_provided: bool = False,
    on_step: HistoryStepHook | None = None,
) -> dict[str, Any]:
    ctx = ctx if ctx is not None else {"profile_id": profile_id}
    ctx.setdefault("profile_id", profile_id)
    indexed = _index_steps(
        profile_id=profile_id, include_shutdown=True, include_compare=True
    )
    if op_key not in indexed:
        # Recipe / ad-hoc: allow METHOD /path when caller supplies a body
        # (path params still applied). Avoids "unknown op" for new Planner APIs
        # before they are mirrored into build_suite.
        parts = str(op_key).split(" ", 1)
        if body_provided and len(parts) == 2 and parts[1].startswith("/"):
            method, path_tmpl = parts[0].upper(), parts[1]
            indexed = dict(indexed)
            indexed[op_key] = Step(
                id=f"adhoc.{method}.{path_tmpl}",
                title=op_key,
                method=method,
                path=path_tmpl,
                openapi_op=op_key,
                group="adhoc",
                body=body if isinstance(body, dict) else {},
                expect={200, 201, 204, 400, 404, 409, 422},
                optional=False,
            )
        else:
            return {
                "ok": False,
                "error": f"unknown op: {op_key}",
                "op": op_key,
                "prereq_results": [],
                "result": None,
                "context": _ctx_public(ctx),
            }

    if op_key == "POST /api/shutdown" and not allow_destructive:
        return {
            "ok": False,
            "error": "destructive op blocked (enable allow_destructive)",
            "op": op_key,
            "prereq_results": [],
            "result": None,
            "context": _ctx_public(ctx),
        }

    manual = body_provided or params_provided or bool(path_params)
    prereq_results = _ensure_prereqs(
        http, op_key, ctx, indexed, auto_prereq=auto_prereq, on_step=on_step
    )
    # if a required prereq failed, still attempt? better abort
    hard_fail = next((r for r in prereq_results if r.status == "failed"), None)
    if hard_fail is not None:
        return {
            "ok": False,
            "error": f"prereq failed: {hard_fail.openapi_op}",
            "op": op_key,
            "prereq_results": [r.to_dict() for r in prereq_results],
            "result": None,
            "context": _ctx_public(ctx),
        }

    step = indexed[op_key]
    # manual editor runs should not be blocked by skip_if (user explicitly clicked)
    if manual:
        step_for_run = Step(
            id=step.id,
            title=step.title,
            method=step.method,
            path=step.path,
            openapi_op=step.openapi_op,
            group=step.group,
            body=step.body,
            params=step.params,
            expect=step.expect,
            stream=step.stream,
            optional=step.optional,
            skip_if=None,
            after=step.after,
            check=step.check,
        )
    else:
        step_for_run = step

    result = _run_step(
        http,
        step_for_run,
        ctx,
        body_override=body,
        params_override=params,
        path_params=path_params,
        use_body_override=body_provided,
        use_params_override=params_provided,
        on_step=on_step,
    )
    if result.status == "passed":
        done = set(ctx.get("_passed_ops") or [])
        done.add(op_key)
        ctx["_passed_ops"] = sorted(done)

    return {
        "ok": result.status == "passed",
        "op": op_key,
        "prereq_results": [r.to_dict() for r in prereq_results],
        "result": result.to_dict(),
        "request": {
            "body": body if body_provided else None,
            "params": params if params_provided else None,
            "path_params": path_params,
            "manual": manual,
        },
        "context": _ctx_public(ctx),
    }


def run_all_cases(
    http: ArmHttp,
    *,
    profile_id: str = "demo_6r",
    include_shutdown: bool = False,
    include_compare: bool = True,
    should_cancel=None,
    on_progress=None,
) -> dict[str, Any]:
    """Full suite (ordered) — same as validate, plus per-op map for UI buttons."""
    report = run_suite(
        http,
        profile_id=profile_id,
        include_shutdown=include_shutdown,
        include_compare=include_compare,
        should_cancel=should_cancel,
        on_progress=on_progress,
    )
    by_op: dict[str, Any] = {}
    for step in report.steps:
        # last write wins; skip reload duplicate for UI key
        if step.id == "rt.reload_profile":
            continue
        by_op[step.openapi_op] = step.to_dict()
    payload = report.to_dict()
    payload["by_op"] = by_op
    return payload


def prepare_workspace(
    http: ArmHttp,
    *,
    ctx: dict[str, Any] | None = None,
    profile_id: str = "demo_6r",
) -> dict[str, Any]:
    """Load profile + plan once so individual execution APIs can be clicked."""
    ctx = ctx if ctx is not None else {"profile_id": profile_id}
    chain = [
        "GET /api/health",
        "GET /api/runtime/profiles",
        "POST /api/runtime/load-profile",
        "GET /api/model",
        "GET /api/plan/algorithms",
        "GET /api/plan/defaults",
        "GET /api/plan/trajectory/defaults",
        "GET /api/execution/adapters",
        "POST /api/plan/run",
        "GET /api/plan/last/trajectory",
        "POST /api/model/joint_convert",
        "GET /api/r8/actions",
        "GET /api/r8/status",
        "GET /api/r8/recipes",
    ]
    results = []
    for op in chain:
        out = run_case(
            http,
            op,
            ctx=ctx,
            profile_id=profile_id,
            auto_prereq=False,
            allow_destructive=False,
        )
        results.append(out)
        if not out.get("ok"):
            return {
                "ok": False,
                "failed_op": op,
                "results": results,
                "context": _ctx_public(ctx),
            }
    return {"ok": True, "results": results, "context": _ctx_public(ctx)}


def _ctx_public(ctx: dict[str, Any]) -> dict[str, Any]:
    return {
        "profile_id": ctx.get("profile_id"),
        "dof": ctx.get("dof"),
        "adapter_id": ctx.get("adapter_id"),
        "session_id": ctx.get("session_id"),
        "session_phase": ctx.get("session_phase"),
        "plan_ok": bool(ctx.get("plan_ok")),
        "passed_ops": list(ctx.get("_passed_ops") or []),
    }
