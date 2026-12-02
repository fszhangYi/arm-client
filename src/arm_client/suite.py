from __future__ import annotations

import math
import time
from dataclasses import dataclass, field
from typing import Any, Callable

from arm_client.http_client import ArmHttp, CallResult


Ctx = dict[str, Any]
CheckFn = Callable[[CallResult, Ctx], str | None]


@dataclass
class Step:
    id: str
    title: str
    method: str
    path: str | Callable[[Ctx], str]
    openapi_op: str
    group: str = "general"
    body: Any | Callable[[Ctx], Any] = None
    params: dict[str, Any] | Callable[[Ctx], dict[str, Any] | None] | None = None
    expect: set[int] = field(default_factory=lambda: {200})
    stream: bool = False
    optional: bool = False
    skip_if: Callable[[Ctx], str | None] | None = None
    after: Callable[[CallResult, Ctx], None] | None = None
    check: CheckFn | None = None


def _resolve(value: Any, ctx: Ctx) -> Any:
    return value(ctx) if callable(value) else value


def _q_zero(dof: int) -> list[float]:
    return [0.0] * dof


def _q_goal_demo(dof: int) -> list[float]:
    base = [-0.6, 0.3, 0.2, -0.2, 0.4, 0.1]
    if dof <= len(base):
        return base[:dof]
    return base + [0.0] * (dof - len(base))


def _create_robot_body() -> dict[str, Any]:
    """Minimal DH 6R used by arm-client create-profile smoke (overwrite+no activate)."""
    return {
        "id": "arm_client_tmp_6r",
        "label": "arm-client 临时六轴",
        "description": "由 arm-client 单测创建，可安全删除",
        "name": "arm_client_tmp_6r",
        "source": "dh",
        "joint_names": ["j1", "j2", "j3", "j4", "j5", "j6"],
        "q_min": [-3.14, -1.57, -1.57, -3.14, -1.57, -3.14],
        "q_max": [3.14, 1.57, 1.57, 3.14, 1.57, 3.14],
        "dh": [
            {"alpha": 0.0, "a": 0.0, "d": 0.15, "theta_offset": 0.0},
            {"alpha": -1.57079632679, "a": 0.0, "d": 0.0, "theta_offset": 0.0},
            {"alpha": 0.0, "a": 0.35, "d": 0.0, "theta_offset": 0.0},
            {"alpha": -1.57079632679, "a": 0.0, "d": 0.30, "theta_offset": 0.0},
            {"alpha": 1.57079632679, "a": 0.0, "d": 0.0, "theta_offset": 0.0},
            {"alpha": -1.57079632679, "a": 0.0, "d": 0.08, "theta_offset": 0.0},
        ],
        "activate": False,
        "overwrite": True,
    }


def _require_json(r: CallResult, *_a: Any) -> str | None:
    if r.response_json is None and "application/json" in (r.content_type or ""):
        return "expected JSON body"
    return None


def _ok_true(r: CallResult, *_a: Any) -> str | None:
    data = r.response_json
    if isinstance(data, dict) and data.get("ok") is False:
        return f"ok=false: {data}"
    return None


def build_suite(
    *,
    profile_id: str = "demo_6r",
    include_shutdown: bool = False,
    include_compare: bool = True,
) -> list[Step]:
    steps: list[Step] = [
        # --- system ---
        Step(
            id="sys.catalog",
            title="GET /api 服务目录",
            method="GET",
            path="/api",
            openapi_op="GET /api",
            group="system",
            check=_require_json,
        ),
        Step(
            id="sys.health",
            title="GET /api/health",
            method="GET",
            path="/api/health",
            openapi_op="GET /api/health",
            group="system",
            check=lambda r, c: None
            if isinstance(r.response_json, dict) and r.response_json.get("ok")
            else "health.ok != true",
            after=lambda r, c: c.update(health=r.response_json),
        ),
        # --- auth ---
        Step(
            id="auth.status",
            title="GET /api/auth/status",
            method="GET",
            path="/api/auth/status",
            openapi_op="GET /api/auth/status",
            group="auth",
            after=lambda r, c: c.update(auth=r.response_json or {}),
        ),
        Step(
            id="auth.me",
            title="GET /api/auth/me",
            method="GET",
            path="/api/auth/me",
            openapi_op="GET /api/auth/me",
            group="auth",
            expect={200, 401},
        ),
        Step(
            id="auth.login",
            title="POST /api/auth/login（auth 关闭时允许 4xx）",
            method="POST",
            path="/api/auth/login",
            openapi_op="POST /api/auth/login",
            group="auth",
            body={"username": "demo", "password": "demo"},
            expect={200, 400, 401, 403, 404, 501},
        ),
        Step(
            id="auth.logout",
            title="POST /api/auth/logout",
            method="POST",
            path="/api/auth/logout",
            openapi_op="POST /api/auth/logout",
            group="auth",
            expect={200, 204, 401},
        ),
        # --- runtime ---
        Step(
            id="rt.profiles",
            title="GET /api/runtime/profiles",
            method="GET",
            path="/api/runtime/profiles",
            openapi_op="GET /api/runtime/profiles",
            group="runtime",
            after=lambda r, c: c.update(profiles=r.response_json),
        ),
        Step(
            id="rt.create_profile",
            title="POST /api/runtime/profiles（创建机械臂）",
            method="POST",
            path="/api/runtime/profiles",
            openapi_op="POST /api/runtime/profiles",
            group="runtime",
            body=lambda _c: _create_robot_body(),
            after=lambda r, c: c.update(
                created_profile=((r.response_json or {}).get("created") or {})
            ),
            expect={200, 400, 409, 422},
        ),
        Step(
            id="rt.delete_profile",
            title="DELETE /api/runtime/profiles/{id}",
            method="DELETE",
            path=lambda c: (
                f"/api/runtime/profiles/"
                f"{((c.get('created_profile') or {}).get('id') or 'arm_client_tmp_6r')}"
            ),
            openapi_op="DELETE /api/runtime/profiles/{profile_id}",
            group="runtime",
            expect={200, 403, 404},
            optional=True,
        ),
        Step(
            id="rt.load_profile",
            title=f"POST /api/runtime/load-profile ({profile_id})",
            method="POST",
            path="/api/runtime/load-profile",
            openapi_op="POST /api/runtime/load-profile",
            group="runtime",
            body={"id": profile_id},
            after=lambda r, c: c.update(profile=r.response_json),
        ),
        Step(
            id="rt.models_status",
            title="GET /api/runtime/models-status",
            method="GET",
            path="/api/runtime/models-status",
            openapi_op="GET /api/runtime/models-status",
            group="runtime",
        ),
        Step(
            id="rt.planner_backend_get",
            title="GET /api/runtime/planner-backend",
            method="GET",
            path="/api/runtime/planner-backend",
            openapi_op="GET /api/runtime/planner-backend",
            group="runtime",
            after=lambda r, c: c.update(planner_backend=r.response_json),
        ),
        Step(
            id="rt.planner_backend_put",
            title="PUT /api/runtime/planner-backend（回写当前值）",
            method="PUT",
            path="/api/runtime/planner-backend",
            openapi_op="PUT /api/runtime/planner-backend",
            group="runtime",
            body=lambda c: _planner_backend_body(c),
            expect={200, 400, 422},
        ),
        Step(
            id="rt.apply_config",
            title="POST /api/runtime/apply-config",
            method="POST",
            path="/api/runtime/apply-config",
            openapi_op="POST /api/runtime/apply-config",
            group="runtime",
            body={"path": "__arm_client_missing__.yaml"},
            expect={200, 400, 404, 422},
            optional=True,
        ),
        Step(
            id="rt.load_examples",
            title="POST /api/runtime/load-examples",
            method="POST",
            path="/api/runtime/load-examples",
            openapi_op="POST /api/runtime/load-examples",
            group="runtime",
            body=None,
            expect={200, 400, 404, 422},
        ),
        Step(
            id="rt.load_cs66",
            title="POST /api/runtime/load-cs66",
            method="POST",
            path="/api/runtime/load-cs66",
            openapi_op="POST /api/runtime/load-cs66",
            group="runtime",
            body=None,
            expect={200, 400, 404, 422},
            optional=True,
        ),
        Step(
            id="rt.load_case",
            title="POST /api/runtime/load-case",
            method="POST",
            path="/api/runtime/load-case",
            openapi_op="POST /api/runtime/load-case",
            group="runtime",
            body={"path": "__arm_client_missing_case__"},
            expect={200, 400, 404, 422},
            optional=True,
        ),
        Step(
            id="rt.reload_profile",
            title=f"恢复 profile={profile_id}",
            method="POST",
            path="/api/runtime/load-profile",
            openapi_op="POST /api/runtime/load-profile",
            group="runtime",
            body={"id": profile_id},
        ),
        # --- model ---
        Step(
            id="model.get",
            title="GET /api/model",
            method="GET",
            path="/api/model",
            openapi_op="GET /api/model",
            group="model",
            after=lambda r, c: c.update(
                model=r.response_json,
                dof=int((r.response_json or {}).get("dof") or 6),
            ),
            check=lambda r, c: None
            if isinstance(r.response_json, dict) and r.response_json.get("dof")
            else "model.dof missing",
        ),
        Step(
            id="model.load",
            title="POST /api/model/load",
            method="POST",
            path="/api/model/load",
            openapi_op="POST /api/model/load",
            group="model",
            body={"path": "__arm_client_missing_robot__.yaml"},
            expect={200, 400, 404, 422, 500},
            optional=True,
        ),
        Step(
            id="model.tool_get",
            title="GET /api/model/tool",
            method="GET",
            path="/api/model/tool",
            openapi_op="GET /api/model/tool",
            group="model",
            after=lambda r, c: c.update(tool=r.response_json),
        ),
        Step(
            id="model.tool_put",
            title="PUT /api/model/tool（回写）",
            method="PUT",
            path="/api/model/tool",
            openapi_op="PUT /api/model/tool",
            group="model",
            body=lambda c: _tool_body(c),
            expect={200, 400, 422},
        ),
        Step(
            id="model.preview_fk",
            title="POST /api/model/preview_fk",
            method="POST",
            path="/api/model/preview_fk",
            openapi_op="POST /api/model/preview_fk",
            group="model",
            body=lambda c: {"q": _q_zero(int(c.get("dof") or 6))},
        ),
        Step(
            id="model.fk",
            title="POST /api/model/fk",
            method="POST",
            path="/api/model/fk",
            openapi_op="POST /api/model/fk",
            group="model",
            body=lambda c: {"q": _q_zero(int(c.get("dof") or 6))},
            after=lambda r, c: c.update(fk=r.response_json),
        ),
        Step(
            id="model.ik",
            title="POST /api/model/ik",
            method="POST",
            path="/api/model/ik",
            openapi_op="POST /api/model/ik",
            group="model",
            body=lambda c: _ik_body(c),
            expect={200, 400, 422},
            optional=True,
        ),
        # --- scene ---
        Step(
            id="scene.get",
            title="GET /api/scene",
            method="GET",
            path="/api/scene",
            openapi_op="GET /api/scene",
            group="scene",
            after=lambda r, c: c.update(scene=r.response_json),
        ),
        Step(
            id="scene.put",
            title="PUT /api/scene?persist=false",
            method="PUT",
            path="/api/scene",
            openapi_op="PUT /api/scene",
            group="scene",
            params={"persist": "false"},
            body=lambda c: _scene_body(c),
            expect={200, 400, 422},
        ),
        Step(
            id="scene.load",
            title="POST /api/scene/load",
            method="POST",
            path="/api/scene/load",
            openapi_op="POST /api/scene/load",
            group="scene",
            body={"path": "__arm_client_missing_scene__.yaml"},
            expect={200, 400, 404, 422, 500},
            optional=True,
        ),
        Step(
            id="scene.reset",
            title="POST /api/scene/reset",
            method="POST",
            path="/api/scene/reset",
            openapi_op="POST /api/scene/reset",
            group="scene",
            body=None,
            expect={200, 400, 422},
        ),
        # --- plan ---
        Step(
            id="plan.algorithms",
            title="GET /api/plan/algorithms",
            method="GET",
            path="/api/plan/algorithms",
            openapi_op="GET /api/plan/algorithms",
            group="plan",
            after=lambda r, c: c.update(algorithms=r.response_json),
        ),
        Step(
            id="plan.defaults_get",
            title="GET /api/plan/defaults",
            method="GET",
            path="/api/plan/defaults",
            openapi_op="GET /api/plan/defaults",
            group="plan",
            after=lambda r, c: c.update(plan_defaults=r.response_json),
        ),
        Step(
            id="plan.defaults_put",
            title="PUT /api/plan/defaults（回写）",
            method="PUT",
            path="/api/plan/defaults",
            openapi_op="PUT /api/plan/defaults",
            group="plan",
            body=lambda c: c.get("plan_defaults") or {"algorithm": "bi_rrt"},
            expect={200, 400, 422},
        ),
        Step(
            id="plan.traj_defaults_get",
            title="GET /api/plan/trajectory/defaults",
            method="GET",
            path="/api/plan/trajectory/defaults",
            openapi_op="GET /api/plan/trajectory/defaults",
            group="plan",
            after=lambda r, c: c.update(traj_defaults=r.response_json),
        ),
        Step(
            id="plan.traj_defaults_put",
            title="PUT /api/plan/trajectory/defaults（回写）",
            method="PUT",
            path="/api/plan/trajectory/defaults",
            openapi_op="PUT /api/plan/trajectory/defaults",
            group="plan",
            body=lambda c: c.get("traj_defaults") or {},
            expect={200, 400, 422},
        ),
        Step(
            id="plan.run",
            title="POST /api/plan/run",
            method="POST",
            path="/api/plan/run",
            openapi_op="POST /api/plan/run",
            group="plan",
            body=lambda c: {
                "start": _start_q(c),
                "goal": _goal_q(c),
                "store": True,
                "params": {
                    "algorithm": _pick_algo(c),
                    "seed": 42,
                    "timeout_s": 45,
                    "max_iterations": 8000,
                },
            },
            check=lambda r, c: None
            if isinstance(r.response_json, dict)
            and (
                r.response_json.get("ok")
                or r.response_json.get("success")
                or r.response_json.get("path")
                or r.response_json.get("result")
            )
            else (
                None
                if isinstance(r.response_json, dict)
                else "plan/run non-json"
            ),
            after=lambda r, c: c.update(plan=r.response_json, plan_ok=_plan_succeeded(r)),
        ),
        Step(
            id="model.path_fk",
            title="POST /api/model/path_fk",
            method="POST",
            path="/api/model/path_fk",
            openapi_op="POST /api/model/path_fk",
            group="model",
            body=lambda c: {
                "path": [
                    _start_q(c),
                    _goal_q(c),
                ]
            },
            check=lambda r, c: None
            if isinstance(r.response_json, dict)
            and r.response_json.get("ok")
            and isinstance(r.response_json.get("ee"), list)
            else "path_fk missing ee",
            after=lambda r, c: c.update(path_fk=r.response_json),
        ),
        Step(
            id="model.joint_convert",
            title="POST /api/model/joint_convert",
            method="POST",
            path="/api/model/joint_convert",
            openapi_op="POST /api/model/joint_convert",
            group="model",
            body=lambda c: {
                "direction": "machine_to_urdf",
                "q": _start_q(c),
            },
            check=lambda r, c: _check_joint_convert(r, c),
            after=lambda r, c: c.update(joint_convert=r.response_json),
        ),
        Step(
            id="plan.last",
            title="GET /api/plan/last",
            method="GET",
            path="/api/plan/last",
            openapi_op="GET /api/plan/last",
            group="plan",
            expect={200, 404},
        ),
        Step(
            id="plan.last_traj_fk",
            title="GET /api/plan/last/trajectory_fk",
            method="GET",
            path="/api/plan/last/trajectory_fk",
            openapi_op="GET /api/plan/last/trajectory_fk",
            group="plan",
            expect={200, 404},
        ),
        Step(
            id="plan.last_timed_fk",
            title="GET /api/plan/last/timed_trajectory_fk",
            method="GET",
            path="/api/plan/last/timed_trajectory_fk",
            openapi_op="GET /api/plan/last/timed_trajectory_fk",
            group="plan",
            expect={200, 404},
        ),
        Step(
            id="plan.workspace_viz",
            title="GET /api/plan/last/workspace_viz",
            method="GET",
            path="/api/plan/last/workspace_viz",
            openapi_op="GET /api/plan/last/workspace_viz",
            group="plan",
            expect={200, 404},
        ),
        Step(
            id="plan.trajectory_post",
            title="POST /api/plan/trajectory",
            method="POST",
            path="/api/plan/trajectory",
            openapi_op="POST /api/plan/trajectory",
            group="plan",
            body=lambda c: {
                "params": c.get("traj_defaults") or None,
                "include_samples": False,
            },
            expect={200, 400, 404, 422},
            skip_if=lambda c: None if c.get("plan_ok") else "no successful plan",
        ),
        Step(
            id="plan.last_trajectory",
            title="GET /api/plan/last/trajectory",
            method="GET",
            path="/api/plan/last/trajectory",
            openapi_op="GET /api/plan/last/trajectory",
            group="plan",
            expect={200, 404},
            after=lambda r, c: c.update(trajectory=r.response_json),
        ),
        Step(
            id="plan.verify_get",
            title="GET /api/plan/last/trajectory/verify",
            method="GET",
            path="/api/plan/last/trajectory/verify",
            openapi_op="GET /api/plan/last/trajectory/verify",
            group="plan",
            expect={200, 404},
        ),
        Step(
            id="plan.verify_post",
            title="POST /api/plan/last/trajectory/verify",
            method="POST",
            path="/api/plan/last/trajectory/verify",
            openapi_op="POST /api/plan/last/trajectory/verify",
            group="plan",
            body={"source": "timed", "check_segments": True, "stride": 1},
            expect={200, 400, 404, 422},
        ),
        Step(
            id="plan.executability_get",
            title="GET /api/plan/last/trajectory/executability",
            method="GET",
            path="/api/plan/last/trajectory/executability",
            openapi_op="GET /api/plan/last/trajectory/executability",
            group="plan",
            expect={200, 404},
        ),
        Step(
            id="plan.executability_post",
            title="POST /api/plan/last/trajectory/executability",
            method="POST",
            path="/api/plan/last/trajectory/executability",
            openapi_op="POST /api/plan/last/trajectory/executability",
            group="plan",
            body={},
            expect={200, 400, 404, 422},
        ),
        Step(
            id="plan.export_json",
            title="POST /api/plan/export/json",
            method="POST",
            path="/api/plan/export/json",
            openapi_op="POST /api/plan/export/json",
            group="plan",
            body={"include_trajectory": True, "include_samples": False},
            expect={200, 400, 404, 422},
        ),
        Step(
            id="plan.export_png",
            title="POST /api/plan/export/png",
            method="POST",
            path="/api/plan/export/png",
            openapi_op="POST /api/plan/export/png",
            group="plan",
            body={"views": ["workspace"]},
            expect={200, 400, 404, 422},
        ),
        Step(
            id="plan.cancel",
            title="POST /api/plan/cancel",
            method="POST",
            path="/api/plan/cancel",
            openapi_op="POST /api/plan/cancel",
            group="plan",
            body=None,
            expect={200, 204, 400, 404, 409},
        ),
    ]

    if include_compare:
        steps.extend(
            [
                Step(
                    id="plan.compare",
                    title="POST /api/plan/compare",
                    method="POST",
                    path="/api/plan/compare",
                    openapi_op="POST /api/plan/compare",
                    group="plan",
                    body=lambda c: {
                        "algorithms": _compare_algos(c),
                        "start": _start_q(c),
                        "goal": _goal_q(c),
                        "params": {"seed": 7, "timeout_s": 20, "max_iterations": 3000},
                    },
                    expect={200, 400, 422},
                    optional=True,
                    after=lambda r, c: c.update(compare=r.response_json),
                ),
                Step(
                    id="plan.compare_last",
                    title="GET /api/plan/compare/last",
                    method="GET",
                    path="/api/plan/compare/last",
                    openapi_op="GET /api/plan/compare/last",
                    group="plan",
                    expect={200, 404},
                ),
                Step(
                    id="plan.compare_select",
                    title="POST /api/plan/compare/select",
                    method="POST",
                    path="/api/plan/compare/select",
                    openapi_op="POST /api/plan/compare/select",
                    group="plan",
                    body=lambda c: _compare_select_body(c),
                    expect={200, 400, 404, 422},
                    optional=True,
                ),
            ]
        )

    steps.extend(
        [
            # --- execution ---
            Step(
                id="exec.adapters",
                title="GET /api/execution/adapters",
                method="GET",
                path="/api/execution/adapters",
                openapi_op="GET /api/execution/adapters",
                group="execution",
                after=lambda r, c: c.update(
                    adapter_id=((r.response_json or {}).get("default") or "cs66_servoj")
                ),
            ),
            Step(
                id="exec.preview",
                title="POST /api/execution/preview",
                method="POST",
                path="/api/execution/preview",
                openapi_op="POST /api/execution/preview",
                group="execution",
            body=lambda c: {
                "adapter_id": c.get("adapter_id") or "cs66_servoj",
                "include_commands": True,
                "max_commands": 40,
            },
            expect={200, 400, 404, 422},
            skip_if=lambda c: None if c.get("plan_ok") else "no successful plan",
        ),
            Step(
                id="exec.export",
                title="POST /api/execution/export",
                method="POST",
                path="/api/execution/export",
                openapi_op="POST /api/execution/export",
                group="execution",
            body=lambda c: {
                "adapter_id": c.get("adapter_id") or "cs66_servoj",
                "max_commands": 200,
            },
            expect={200, 400, 404, 422},
            skip_if=lambda c: None if c.get("plan_ok") else "no successful plan",
            after=lambda r, c: c.update(export=r.response_json),
        ),
            Step(
                id="exec.executability",
                title="POST /api/execution/executability（R3）",
                method="POST",
                path="/api/execution/executability",
                openapi_op="POST /api/execution/executability",
                group="execution",
                body=lambda c: {
                    "adapter_id": c.get("adapter_id") or "ec616_tt",
                    "include_tt": True,
                },
                expect={200, 400, 404, 422},
                skip_if=lambda c: None if c.get("plan_ok") else "no successful plan",
            ),
            Step(
                id="exec.analyze",
                title="POST /api/execution/sessions/analyze（拉模式）",
                method="POST",
                path="/api/execution/sessions/analyze",
                openapi_op="POST /api/execution/sessions/analyze",
                group="execution",
                body=lambda c: _analyze_body(c),
                expect={200, 400, 404, 422},
                skip_if=lambda c: None if c.get("plan_ok") else "no successful plan",
            ),
            Step(
                id="exec.session_open",
                title="POST /api/execution/sessions（推模式开会话）",
                method="POST",
                path="/api/execution/sessions",
                openapi_op="POST /api/execution/sessions",
                group="execution",
                body=lambda c: {
                    "adapter_id": c.get("adapter_id") or "cs66_servoj",
                    "include_commands": False,
                },
                expect={200, 400, 404, 422},
                skip_if=lambda c: None if c.get("plan_ok") else "no successful plan",
                after=_after_session_open,
            ),
            Step(
                id="exec.telemetry",
                title="POST /api/execution/sessions/{id}/telemetry",
                method="POST",
                path=lambda c: f"/api/execution/sessions/{c.get('session_id')}/telemetry",
                openapi_op="POST /api/execution/sessions/{session_id}/telemetry",
                group="execution",
                body=lambda c: _telemetry_body(c),
                expect={200, 400, 404, 422},
                skip_if=lambda c: None
                if c.get("session_id")
                else "no session_id",
            ),
            Step(
                id="exec.session_get",
                title="GET /api/execution/sessions/{id}",
                method="GET",
                path=lambda c: f"/api/execution/sessions/{c.get('session_id')}",
                openapi_op="GET /api/execution/sessions/{session_id}",
                group="execution",
                expect={200, 404},
                skip_if=lambda c: None
                if c.get("session_id")
                else "no session_id",
            ),
            Step(
                id="exec.session_complete",
                title="POST /api/execution/sessions/{id}/complete",
                method="POST",
                path=lambda c: f"/api/execution/sessions/{c.get('session_id')}/complete",
                openapi_op="POST /api/execution/sessions/{session_id}/complete",
                group="execution",
                body={"stop_reason": "client_validate", "measured": None},
                expect={200, 400, 404, 409, 422},
                skip_if=lambda c: None
                if c.get("session_id")
                else "no session_id",
                after=_after_session_complete,
            ),
            Step(
                id="exec.play",
                title="POST /api/execution/play（Mock dry_run）",
                method="POST",
                path="/api/execution/play",
                openapi_op="POST /api/execution/play",
                group="execution",
                body=lambda c: {
                    "adapter_id": c.get("adapter_id") or "cs66_servoj",
                    "dry_run": True,
                    "tick_hz": 50,
                },
                expect={200, 400, 404, 409, 422},
                skip_if=lambda c: None if c.get("plan_ok") else "no successful plan",
                after=_after_play,
            ),
            Step(
                id="exec.status",
                title="GET /api/execution/status",
                method="GET",
                path="/api/execution/status",
                openapi_op="GET /api/execution/status",
                group="execution",
            ),
            Step(
                id="exec.stream",
                title="GET /api/execution/stream（SSE 首包）",
                method="GET",
                path="/api/execution/stream",
                openapi_op="GET /api/execution/stream",
                group="execution",
                stream=True,
                expect={200},
            ),
            Step(
                id="exec.stop",
                title="POST /api/execution/stop",
                method="POST",
                path="/api/execution/stop",
                openapi_op="POST /api/execution/stop",
                group="execution",
                body={"reason": "USER_ABORT"},
                expect={200, 204, 404, 409, 422},
            ),
        ]
    )

    # --- R8 MoveIt (safe smoke; ROS-heavy actions optional) ---
    steps.extend(
        [
            Step(
                id="r8.actions",
                title="GET /api/r8/actions",
                method="GET",
                path="/api/r8/actions",
                openapi_op="GET /api/r8/actions",
                group="r8",
                check=lambda r, c: None
                if isinstance(r.response_json, dict)
                and isinstance(r.response_json.get("actions"), list)
                and "pull_path" in (r.response_json.get("actions") or [])
                and isinstance((r.response_json.get("endpoints") or {}), dict)
                and (r.response_json.get("endpoints") or {}).get("plan")
                else "r8/actions missing pull_path or dedicated endpoints",
                after=lambda r, c: c.update(r8_actions=r.response_json),
            ),
            Step(
                id="r8.status",
                title="GET /api/r8/status",
                method="GET",
                path="/api/r8/status",
                openapi_op="GET /api/r8/status",
                group="r8",
                check=lambda r, c: None
                if isinstance(r.response_json, dict) and r.response_json.get("ok")
                else "r8/status.ok != true",
                after=lambda r, c: c.update(r8_status=r.response_json),
            ),
            Step(
                id="r8.recipes",
                title="GET /api/r8/recipes",
                method="GET",
                path="/api/r8/recipes",
                openapi_op="GET /api/r8/recipes",
                group="r8",
                check=lambda r, c: None
                if isinstance(r.response_json, dict)
                and isinstance(r.response_json.get("recipes"), list)
                and any(
                    (x or {}).get("id") == "smoke"
                    for x in (r.response_json.get("recipes") or [])
                    if isinstance(x, dict)
                )
                else "r8/recipes missing smoke",
                after=lambda r, c: c.update(r8_recipes=r.response_json),
            ),
            Step(
                id="r8.preview_status",
                title="POST /api/r8/preview (action=status)",
                method="POST",
                path="/api/r8/preview",
                openapi_op="POST /api/r8/preview",
                group="r8",
                body=lambda c: _r8_body(c, action="status"),
                check=lambda r, c: None
                if isinstance(r.response_json, dict)
                and (r.response_json.get("command") or r.response_json.get("ok"))
                else "r8/preview missing command",
            ),
            Step(
                id="r8.run_status",
                title="POST /api/r8/run (action=status，无 ROS 也可)",
                method="POST",
                path="/api/r8/run",
                openapi_op="POST /api/r8/run",
                group="r8",
                body=lambda c: _r8_body(c, action="status"),
                check=lambda r, c: None
                if isinstance(r.response_json, dict)
                and r.response_json.get("action") == "status"
                else "r8/run status action mismatch",
                after=lambda r, c: c.update(r8_run=r.response_json),
            ),
            Step(
                id="r8.recipe_smoke",
                title="POST /api/r8/recipes/smoke/run",
                method="POST",
                path="/api/r8/recipes/smoke/run",
                openapi_op="POST /api/r8/recipes/{recipe_id}/run",
                group="r8",
                body=lambda c: _r8_params(c),
                check=lambda r, c: None
                if isinstance(r.response_json, dict)
                and r.response_json.get("ok")
                and r.response_json.get("recipe_id") == "smoke"
                else "r8 recipe smoke failed",
                after=lambda r, c: c.update(r8_recipe_smoke=r.response_json),
            ),
            # Dedicated REST (optional — ROS-heavy may fail without move_group)
            Step(
                id="r8.sync",
                title="POST /api/r8/sync",
                method="POST",
                path="/api/r8/sync",
                openapi_op="POST /api/r8/sync",
                group="r8",
                body=lambda c: _r8_params(c),
                expect={200, 400, 422},
                optional=True,
            ),
            Step(
                id="r8.plan",
                title="POST /api/r8/plan",
                method="POST",
                path="/api/r8/plan",
                openapi_op="POST /api/r8/plan",
                group="r8",
                body=lambda c: _r8_params(c),
                expect={200, 400, 422},
                optional=True,
            ),
            Step(
                id="r8.pull_path",
                title="POST /api/r8/pull-path",
                method="POST",
                path="/api/r8/pull-path",
                openapi_op="POST /api/r8/pull-path",
                group="r8",
                body=lambda c: _r8_params(c),
                expect={200, 400, 422},
                optional=True,
            ),
            Step(
                id="r8.compare",
                title="POST /api/r8/compare",
                method="POST",
                path="/api/r8/compare",
                openapi_op="POST /api/r8/compare",
                group="r8",
                body=lambda c: _r8_params(c),
                expect={200, 400, 422},
                optional=True,
            ),
            Step(
                id="r8.launch",
                title="POST /api/r8/launch",
                method="POST",
                path="/api/r8/launch",
                openapi_op="POST /api/r8/launch",
                group="r8",
                body=lambda c: _r8_params(c, use_rviz=False, force_relaunch=False),
                expect={200, 400, 422},
                optional=True,
            ),
            Step(
                id="r8.stop",
                title="POST /api/r8/stop",
                method="POST",
                path="/api/r8/stop",
                openapi_op="POST /api/r8/stop",
                group="r8",
                body=lambda c: _r8_params(c),
                expect={200, 400, 422},
                optional=True,
            ),
            # --- G+ (client_submit / server_service) ---
            Step(
                id="gplus.modules",
                title="GET /api/gplus/modules",
                method="GET",
                path="/api/gplus/modules",
                openapi_op="GET /api/gplus/modules",
                group="gplus",
                expect={200},
                optional=True,
            ),
            Step(
                id="gplus.dashboard",
                title="GET /api/gplus/dashboard",
                method="GET",
                path="/api/gplus/dashboard",
                openapi_op="GET /api/gplus/dashboard",
                group="gplus",
                expect={200},
                optional=True,
            ),
            Step(
                id="gplus.module",
                title="GET /api/gplus/modules/{module_id}",
                method="GET",
                path="/api/gplus/modules/G1",
                openapi_op="GET /api/gplus/modules/{module_id}",
                group="gplus",
                expect={200, 404},
                optional=True,
            ),
            Step(
                id="gplus.run",
                title="POST /api/gplus/modules/{module_id}/run",
                method="POST",
                path="/api/gplus/modules/G3/run",
                openapi_op="POST /api/gplus/modules/{module_id}/run",
                group="gplus",
                body=lambda _c: {"params": {}},
                expect={200, 400, 404, 422},
                optional=True,
            ),
            Step(
                id="gplus.analyze",
                title="POST /api/gplus/modules/{module_id}/analyze",
                method="POST",
                path="/api/gplus/modules/G1/analyze",
                openapi_op="POST /api/gplus/modules/{module_id}/analyze",
                group="gplus",
                body=lambda _c: {"materials": {}},
                expect={200, 400, 404, 422},
                optional=True,
                check=lambda r, _c: (
                    None
                    if isinstance(r.response_json, dict)
                    else "gplus analyze non-json"
                ),
            ),
            Step(
                id="gplus.run_offline",
                title="POST /api/gplus/modules/{module_id}/run-offline",
                method="POST",
                path="/api/gplus/modules/G3/run-offline",
                openapi_op="POST /api/gplus/modules/{module_id}/run-offline",
                group="gplus",
                body=lambda _c: {"params": {}},
                expect={200, 400, 404, 422},
                optional=True,
            ),
            Step(
                id="gplus.batch_offline",
                title="POST /api/gplus/batch-offline",
                method="POST",
                path="/api/gplus/batch-offline",
                openapi_op="POST /api/gplus/batch-offline",
                group="gplus",
                body=lambda _c: {"only_offline_ready": True},
                expect={200, 400, 422},
                optional=True,
            ),
            Step(
                id="gplus.run_g17",
                title="POST /api/gplus/run-g17",
                method="POST",
                path="/api/gplus/run-g17",
                openapi_op="POST /api/gplus/run-g17",
                group="gplus",
                body=lambda _c: {"only_offline_ready": True},
                expect={200, 400, 422},
                optional=True,
            ),
            Step(
                id="plan.optimize_compare",
                title="POST /api/plan/optimize-compare",
                method="POST",
                path="/api/plan/optimize-compare",
                openapi_op="POST /api/plan/optimize-compare",
                group="plan",
                body=lambda c: {
                    "start": _start_q(c),
                    "goal": _goal_q(c),
                    "seed": 7,
                    "algorithm": "bi_rrt",
                    "max_iterations": 8000,
                    "timeout_s": 45,
                    "activate": "baseline",
                },
                expect={200, 400, 422},
                optional=True,
            ),
            Step(
                id="plan.last_optimize_compare",
                title="GET /api/plan/last/optimize-compare",
                method="GET",
                path="/api/plan/last/optimize-compare",
                openapi_op="GET /api/plan/last/optimize-compare",
                group="plan",
                expect={200, 404},
                optional=True,
            ),
        ]
    )

    if include_shutdown:
        steps.append(
            Step(
                id="sys.shutdown",
                title="POST /api/shutdown（破坏性）",
                method="POST",
                path="/api/shutdown",
                openapi_op="POST /api/shutdown",
                group="system",
                body={},
                expect={200, 204},
                optional=True,
            )
        )
    else:
        # still mark openapi op as intentionally uncovered unless enabled
        pass

    return steps


def _planner_backend_body(ctx: Ctx) -> dict[str, Any]:
    pb = ctx.get("planner_backend")
    if isinstance(pb, dict):
        # common shapes: {backend: ...} or {id: ...} or full echo
        for key in ("backend", "id", "name", "planner_backend"):
            if key in pb:
                return {key: pb[key]}
        return dict(pb)
    return {"backend": "python"}


def _r8_params(
    ctx: Ctx,
    *,
    use_rviz: bool = False,
    force_relaunch: bool = False,
    sync_scene: bool = False,
    planning_time: float = 5.0,
) -> dict[str, Any]:
    """Body for dedicated R8 REST / recipes (no action)."""
    return {
        "planning_time": float(planning_time),
        "use_rviz": bool(use_rviz),
        "force_relaunch": bool(force_relaunch),
        "sync_scene": bool(sync_scene),
        "start": _start_q(ctx),
        "goal": _goal_q(ctx),
    }


def _r8_body(ctx: Ctx, *, action: str = "status") -> dict[str, Any]:
    """Safe default R8 request body for OpenAPI case drafts / smoke."""
    body = _r8_params(ctx)
    body["action"] = action
    return body


def _check_joint_convert(r: CallResult, ctx: Ctx) -> str | None:
    data = r.response_json
    if not isinstance(data, dict) or not data.get("ok"):
        return "joint_convert.ok != true"
    q_out = data.get("q")
    path_out = data.get("path")
    if not isinstance(q_out, list) and not (
        isinstance(path_out, list) and path_out
    ):
        return "joint_convert missing q/path"
    # Round-trip when we still have the machine seed in ctx
    seed = _start_q(ctx)
    if isinstance(q_out, list) and len(q_out) == len(seed):
        # machine → urdf → machine should be close with default signs ±1
        signs = data.get("joint_signs") or [1.0] * len(q_out)
        offs = data.get("joint_offset_rad") or [0.0] * len(q_out)
        back = []
        for i, qu in enumerate(q_out):
            sign = float(signs[i]) if i < len(signs) else 1.0
            off = float(offs[i]) if i < len(offs) else 0.0
            back.append(sign * float(qu) + off)
        if any(abs(a - b) > 1e-6 for a, b in zip(seed, back)):
            return "joint_convert roundtrip mismatch"
    return None


def _tool_body(ctx: Ctx) -> dict[str, Any]:
    tool = ctx.get("tool")
    if isinstance(tool, dict) and tool:
        # strip response-only fields if present
        out = {k: v for k, v in tool.items() if k not in {"ok", "error"}}
        return out
    return {"enabled": False, "name": "tool", "type": "aabb", "radius": 0.05}


def _scene_body(ctx: Ctx) -> dict[str, Any]:
    scene = ctx.get("scene")
    if isinstance(scene, dict) and scene:
        out = {k: v for k, v in scene.items() if k not in {"ok", "error", "source"}}
        if "obstacles" not in out:
            out["obstacles"] = []
        return out
    return {
        "frame": "world",
        "collision_mode": "sphere_approx",
        "check_self_collision": False,
        "obstacles": [],
    }


def _start_q(ctx: Ctx) -> list[float]:
    profiles = ctx.get("profiles") or {}
    pid = (ctx.get("profile") or {}).get("id") if isinstance(ctx.get("profile"), dict) else None
    for p in (profiles.get("profiles") or []) if isinstance(profiles, dict) else []:
        if isinstance(p, dict) and (not pid or p.get("id") == pid or p.get("default")):
            sq = p.get("start_q")
            if isinstance(sq, str):
                return [float(x) for x in sq.split()]
            if isinstance(sq, list):
                return [float(x) for x in sq]
    return _q_zero(int(ctx.get("dof") or 6))


def _goal_q(ctx: Ctx) -> list[float]:
    profiles = ctx.get("profiles") or {}
    pid = None
    if isinstance(ctx.get("profile"), dict):
        pid = ctx["profile"].get("id")
    for p in (profiles.get("profiles") or []) if isinstance(profiles, dict) else []:
        if isinstance(p, dict) and (p.get("id") == pid or (not pid and p.get("default"))):
            gq = p.get("goal_q")
            if isinstance(gq, str):
                return [float(x) for x in gq.split()]
            if isinstance(gq, list):
                return [float(x) for x in gq]
    return _q_goal_demo(int(ctx.get("dof") or 6))


def _pick_algo(ctx: Ctx) -> str:
    al = ctx.get("algorithms")
    names: list[str] = []
    if isinstance(al, dict):
        raw = al.get("algorithms") or al.get("items") or al.get("names") or []
        if isinstance(raw, list):
            for item in raw:
                if isinstance(item, str):
                    names.append(item)
                elif isinstance(item, dict) and item.get("id"):
                    names.append(str(item["id"]))
    elif isinstance(al, list):
        names = [str(x) for x in al]
    for pref in ("bi_rrt", "rrt", "apf_rrt"):
        if pref in names:
            return pref
    return names[0] if names else "bi_rrt"


def _compare_algos(ctx: Ctx) -> list[str]:
    primary = _pick_algo(ctx)
    al = ctx.get("algorithms")
    names: list[str] = []
    if isinstance(al, dict):
        raw = al.get("algorithms") or al.get("items") or []
        for item in raw if isinstance(raw, list) else []:
            if isinstance(item, str):
                names.append(item)
            elif isinstance(item, dict) and item.get("id"):
                names.append(str(item["id"]))
    out = [primary]
    for n in names:
        if n not in out:
            out.append(n)
        if len(out) >= 2:
            break
    if len(out) < 2:
        out.append("rrt" if primary != "rrt" else "bi_rrt")
    return out[:2]


def _compare_select_body(ctx: Ctx) -> dict[str, Any]:
    cmp_ = ctx.get("compare")
    if isinstance(cmp_, dict):
        for key in ("selected", "winner", "best", "algorithm"):
            if cmp_.get(key):
                return {"algorithm": cmp_[key]} if key != "selected" else (
                    cmp_[key] if isinstance(cmp_[key], dict) else {"algorithm": cmp_[key]}
                )
        results = cmp_.get("results") or cmp_.get("items") or []
        if isinstance(results, list) and results:
            first = results[0]
            if isinstance(first, dict):
                algo = first.get("algorithm") or first.get("id") or first.get("name")
                if algo:
                    return {"algorithm": algo}
    return {"algorithm": _pick_algo(ctx)}


def _plan_succeeded(r: CallResult) -> bool:
    data = r.response_json
    if not isinstance(data, dict):
        return False
    if data.get("ok") is False or data.get("success") is False:
        return False
    if data.get("ok") or data.get("success"):
        return True
    # path / waypoints present
    for key in ("path", "waypoints", "q_path", "result"):
        v = data.get(key)
        if isinstance(v, list) and v:
            return True
        if isinstance(v, dict) and (v.get("path") or v.get("waypoints")):
            return True
    return r.ok and r.status == 200


def _ik_body(ctx: Ctx) -> dict[str, Any]:
    fk = ctx.get("fk") or {}
    pose = fk.get("pose") if isinstance(fk, dict) else None
    xyz = [0.4, 0.0, 0.3]
    rpy = [0.0, 0.0, 0.0]
    if isinstance(pose, dict):
        if isinstance(pose.get("xyz"), list) and len(pose["xyz"]) == 3:
            xyz = [float(x) for x in pose["xyz"]]
        if isinstance(pose.get("rpy"), list) and len(pose["rpy"]) == 3:
            rpy = [float(x) for x in pose["rpy"]]
    return {
        "xyz": xyz,
        "rpy": rpy,
        "seed_q": _q_zero(int(ctx.get("dof") or 6)),
    }


def _extract_session_id(data: Any) -> str | None:
    if not isinstance(data, dict):
        return None
    for key in ("session_id", "id"):
        if data.get(key):
            return str(data[key])
    sess = data.get("session")
    if isinstance(sess, dict):
        for key in ("session_id", "id"):
            if sess.get(key):
                return str(sess[key])
    return None


def _nominal_from_export(export: Any) -> list[dict[str, Any]]:
    if not isinstance(export, dict):
        return []
    for key in ("nominal", "frames", "samples", "commands"):
        raw = export.get(key)
        if isinstance(raw, list) and raw:
            out: list[dict[str, Any]] = []
            for i, item in enumerate(raw):
                if not isinstance(item, dict):
                    continue
                t = item.get("t", item.get("time", i * 0.008))
                q = item.get("q_rad") or item.get("q") or item.get("positions")
                if q is None and isinstance(item.get("args"), dict):
                    q = item["args"].get("q") or item["args"].get("positions")
                if q is None:
                    continue
                out.append({"t": float(t), "q_rad": list(q)})
            if out:
                return out
    # contract may nest under payload
    payload = export.get("payload") or export.get("contract")
    if isinstance(payload, dict):
        return _nominal_from_export(payload)
    return []


def _analyze_body(ctx: Ctx) -> dict[str, Any]:
    export = ctx.get("export")
    nominal = _nominal_from_export(export)
    if not nominal:
        # synthesize tiny measured from start/goal
        s, g = _start_q(ctx), _goal_q(ctx)
        nominal = [
            {"t": 0.0, "q_rad": s},
            {"t": 0.1, "q_rad": [(a + b) / 2 for a, b in zip(s, g)]},
            {"t": 0.2, "q_rad": g},
        ]
    measured = [
        {
            "t": f["t"],
            "q_rad": [x + 1e-4 * math.sin(i + 1) for i, x in enumerate(f["q_rad"])],
        }
        for f in nominal
    ]
    return {
        "adapter_id": ctx.get("adapter_id") or "cs66_servoj",
        "measured": measured,
        "nominal": nominal,
        "stop_reason": "client_validate",
        "e_max_deg": 3.0,
        "lag_max_s": 0.2,
    }


def _telemetry_body(ctx: Ctx) -> dict[str, Any]:
    s = _start_q(ctx)
    frames = [
        {"t": 0.0, "q_rad": s},
        {"t": 0.05, "q_rad": [x + 0.001 for x in s]},
        {"t": 0.1, "q_rad": [x + 0.002 for x in s]},
    ]
    return {"frames": frames}


def _after_play(r: CallResult, c: Ctx) -> None:
    c.update(play=r.response_json)
    if r.ok:
        time.sleep(0.35)


def _after_session_open(r: CallResult, c: Ctx) -> None:
    sid = _extract_session_id(r.response_json)
    c.update(session_id=sid, session_phase="open")
    # opening a fresh session invalidates prior complete/telemetry markers
    done = set(c.get("_passed_ops") or [])
    done.discard("POST /api/execution/sessions/{session_id}/telemetry")
    done.discard("POST /api/execution/sessions/{session_id}/complete")
    done.discard("GET /api/execution/sessions/{session_id}")
    done.add("POST /api/execution/sessions")
    c["_passed_ops"] = sorted(done)


def _after_session_complete(r: CallResult, c: Ctx) -> None:
    c["session_phase"] = "done"
    # force next telemetry/open to create a new session
    done = set(c.get("_passed_ops") or [])
    done.discard("POST /api/execution/sessions")
    done.discard("POST /api/execution/sessions/{session_id}/telemetry")
    c["_passed_ops"] = sorted(done)
