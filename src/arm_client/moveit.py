"""MoveIt / R8 client helpers: dedicated REST + named function combinations.

Wraps arm-planner ``/api/r8/*`` and related model endpoints so recipes and
unit tests do not hand-roll action bodies.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Iterable, Optional

from arm_client.http_client import ArmHttp, CallResult


# Mirror server RECIPE_DEFS ids
RECIPE_SMOKE = "smoke"
RECIPE_HEADLESS_PLAN = "headless_plan"
RECIPE_SYNC_PLAN_PULL = "sync_plan_pull"
RECIPE_RVIZ_PULL = "rviz_pull"

DEDICATED_OPS: dict[str, str] = {
    "sync": "POST /api/r8/sync",
    "plan": "POST /api/r8/plan",
    "compare": "POST /api/r8/compare",
    "pull_path": "POST /api/r8/pull-path",
    "launch": "POST /api/r8/launch",
    "stop": "POST /api/r8/stop",
}

SAFE_SMOKE_OPS = (
    "GET /api/r8/actions",
    "GET /api/r8/status",
    "GET /api/r8/recipes",
    "POST /api/r8/recipes/smoke/run",
)


def default_r8_params(
    *,
    start: Optional[list[float]] = None,
    goal: Optional[list[float]] = None,
    planning_time: float = 5.0,
    use_rviz: bool = False,
    force_relaunch: bool = False,
    sync_scene: bool = False,
    **extra: Any,
) -> dict[str, Any]:
    """Body for dedicated R8 endpoints / recipes (no ``action`` field)."""
    body: dict[str, Any] = {
        "planning_time": float(planning_time),
        "use_rviz": bool(use_rviz),
        "force_relaunch": bool(force_relaunch),
        "sync_scene": bool(sync_scene),
    }
    if start is not None:
        body["start"] = list(start)
    if goal is not None:
        body["goal"] = list(goal)
    body.update(extra)
    return body


def r8_run_body(action: str, **params: Any) -> dict[str, Any]:
    """Legacy ``POST /api/r8/run|preview`` body with ``action``."""
    body = default_r8_params(**params)
    body["action"] = action
    return body


@dataclass
class ComboResult:
    """Result of a client-side MoveIt function combination."""

    ok: bool
    combo_id: str
    steps: list[dict[str, Any]] = field(default_factory=list)
    viz: Any = None
    error: str | None = None

    def to_dict(self) -> dict[str, Any]:
        return {
            "ok": self.ok,
            "combo_id": self.combo_id,
            "steps": self.steps,
            "viz": self.viz,
            "error": self.error,
            "n_ok": sum(1 for s in self.steps if s.get("ok")),
            "n_steps": len(self.steps),
        }


@dataclass
class MoveItClient:
    """Thin typed facade over Planner MoveIt/R8 HTTP APIs."""

    http: ArmHttp
    expect_ok: set[int] = field(default_factory=lambda: {200})

    def _call(
        self,
        method: str,
        path: str,
        *,
        json_body: Any = None,
        expect: set[int] | None = None,
    ) -> CallResult:
        return self.http.call(
            method,
            path,
            json_body=json_body,
            expect=expect or self.expect_ok,
            openapi_op=f"{method.upper()} {path}",
        )

    def actions(self) -> CallResult:
        return self._call("GET", "/api/r8/actions")

    def status(self) -> CallResult:
        return self._call("GET", "/api/r8/status")

    def list_recipes(self) -> CallResult:
        return self._call("GET", "/api/r8/recipes")

    def get_recipe(self, recipe_id: str) -> CallResult:
        return self._call("GET", f"/api/r8/recipes/{recipe_id}", expect={200, 404})

    def preview(self, action: str = "status", **params: Any) -> CallResult:
        return self._call(
            "POST",
            "/api/r8/preview",
            json_body=r8_run_body(action, **params),
        )

    def run(self, action: str, **params: Any) -> CallResult:
        return self._call(
            "POST",
            "/api/r8/run",
            json_body=r8_run_body(action, **params),
            expect={200, 400, 422},
        )

    def sync(self, **params: Any) -> CallResult:
        return self._call(
            "POST",
            "/api/r8/sync",
            json_body=default_r8_params(**params),
            expect={200, 400, 422},
        )

    def plan(self, **params: Any) -> CallResult:
        return self._call(
            "POST",
            "/api/r8/plan",
            json_body=default_r8_params(**params),
            expect={200, 400, 422},
        )

    def compare(self, **params: Any) -> CallResult:
        return self._call(
            "POST",
            "/api/r8/compare",
            json_body=default_r8_params(**params),
            expect={200, 400, 422},
        )

    def pull_path(self, **params: Any) -> CallResult:
        return self._call(
            "POST",
            "/api/r8/pull-path",
            json_body=default_r8_params(**params),
            expect={200, 400, 422},
        )

    def launch(self, **params: Any) -> CallResult:
        return self._call(
            "POST",
            "/api/r8/launch",
            json_body=default_r8_params(**params),
            expect={200, 400, 422},
        )

    def stop(self, **params: Any) -> CallResult:
        return self._call(
            "POST",
            "/api/r8/stop",
            json_body=default_r8_params(**params),
            expect={200, 400, 422},
        )

    def run_server_recipe(
        self,
        recipe_id: str,
        **params: Any,
    ) -> CallResult:
        stop_on_fail = bool(params.pop("stop_on_fail", True))
        body = default_r8_params(**params)
        body["stop_on_fail"] = stop_on_fail
        return self._call(
            "POST",
            f"/api/r8/recipes/{recipe_id}/run",
            json_body=body,
            expect={200, 400, 404, 422},
        )

    def joint_convert(
        self,
        *,
        direction: str = "machine_to_urdf",
        q: Optional[list[float]] = None,
        path: Optional[list[list[float]]] = None,
    ) -> CallResult:
        body: dict[str, Any] = {"direction": direction}
        if path is not None:
            body["path"] = path
        elif q is not None:
            body["q"] = q
        else:
            raise ValueError("joint_convert requires q or path")
        return self._call("POST", "/api/model/joint_convert", json_body=body)

    def path_fk(self, path: list[list[float]]) -> CallResult:
        return self._call("POST", "/api/model/path_fk", json_body={"path": path})

    # ---- client-side function combinations ----

    def combo_smoke(self) -> ComboResult:
        """Safe: actions → status → recipes → server recipe smoke."""
        steps: list[dict[str, Any]] = []
        for name, fn in (
            ("actions", self.actions),
            ("status", self.status),
            ("list_recipes", self.list_recipes),
        ):
            r = fn()
            steps.append(_step(name, r))
            if not r.ok:
                return ComboResult(False, "smoke", steps, error=r.error)
        r = self.run_server_recipe(RECIPE_SMOKE)
        steps.append(_step("recipe.smoke", r))
        data = r.response_json if isinstance(r.response_json, dict) else {}
        ok = bool(r.ok and data.get("ok", True))
        return ComboResult(ok, "smoke", steps, error=None if ok else "smoke failed")

    def combo_joint_space_check(
        self,
        *,
        start: list[float],
        goal: Optional[list[float]] = None,
    ) -> ComboResult:
        """machine→URDF→machine round-trip + path_fk on two waypoints."""
        steps: list[dict[str, Any]] = []
        conv = self.joint_convert(direction="machine_to_urdf", q=start)
        steps.append(_step("joint_convert.m2u", conv))
        if not conv.ok:
            return ComboResult(False, "joint_space_check", steps, error=conv.error)
        data = conv.response_json or {}
        q_u = data.get("q")
        if not isinstance(q_u, list):
            return ComboResult(
                False, "joint_space_check", steps, error="missing urdf q"
            )
        back = self.joint_convert(direction="urdf_to_machine", q=q_u)
        steps.append(_step("joint_convert.u2m", back))
        if not back.ok:
            return ComboResult(False, "joint_space_check", steps, error=back.error)
        q_back = (back.response_json or {}).get("q") or []
        if len(q_back) != len(start) or any(
            abs(float(a) - float(b)) > 1e-6 for a, b in zip(start, q_back)
        ):
            return ComboResult(
                False,
                "joint_space_check",
                steps,
                error="roundtrip mismatch",
            )
        path = [list(start)]
        if goal is not None:
            path.append(list(goal))
        fk = self.path_fk(path)
        steps.append(_step("path_fk", fk))
        ok = bool(fk.ok)
        return ComboResult(
            ok, "joint_space_check", steps, error=None if ok else fk.error
        )

    def combo_headless_plan(
        self,
        *,
        start: Optional[list[float]] = None,
        goal: Optional[list[float]] = None,
        prefer_server_recipe: bool = True,
        **params: Any,
    ) -> ComboResult:
        """sync → plan → pull_path (server recipe or local sequence)."""
        if prefer_server_recipe:
            r = self.run_server_recipe(
                RECIPE_HEADLESS_PLAN,
                start=start,
                goal=goal,
                **params,
            )
            data = r.response_json if isinstance(r.response_json, dict) else {}
            steps = [
                {
                    "name": "server.recipe.headless_plan",
                    "ok": bool(r.ok and data.get("ok")),
                    "status": r.status,
                    "response": data,
                    "error": r.error,
                }
            ]
            return ComboResult(
                bool(r.ok and data.get("ok")),
                "headless_plan",
                steps,
                viz=data.get("viz"),
                error=None if (r.ok and data.get("ok")) else (r.error or "recipe failed"),
            )
        steps: list[dict[str, Any]] = []
        last_viz = None
        for name, meth in (
            ("sync", self.sync),
            ("plan", self.plan),
            ("pull_path", self.pull_path),
        ):
            r = meth(start=start, goal=goal, **params)
            steps.append(_step(name, r))
            data = r.response_json if isinstance(r.response_json, dict) else {}
            if data.get("viz") is not None:
                last_viz = data.get("viz")
            if not r.ok or data.get("ok") is False:
                return ComboResult(
                    False,
                    "headless_plan",
                    steps,
                    viz=last_viz,
                    error=r.error or f"{name} failed",
                )
        return ComboResult(True, "headless_plan", steps, viz=last_viz)

    def combo_rviz_pull(self, **params: Any) -> ComboResult:
        """pull_path only (expects RViz already planned)."""
        r = self.pull_path(**params)
        data = r.response_json if isinstance(r.response_json, dict) else {}
        ok = bool(r.ok and data.get("ok"))
        return ComboResult(
            ok,
            "rviz_pull",
            [_step("pull_path", r)],
            viz=data.get("viz"),
            error=None if ok else (r.error or "pull_path failed"),
        )


def _step(name: str, r: CallResult) -> dict[str, Any]:
    data = r.response_json if isinstance(r.response_json, dict) else r.response_json
    ok = bool(r.ok)
    if isinstance(data, dict) and "ok" in data:
        ok = ok and bool(data.get("ok"))
    return {
        "name": name,
        "ok": ok,
        "status": r.status,
        "openapi_op": r.openapi_op,
        "response": data,
        "error": r.error,
    }


def list_client_combos() -> list[dict[str, Any]]:
    """Catalog of client-side MoveIt combinations (for UI / tests)."""
    return [
        {
            "id": "smoke",
            "title": "MoveIt API 冒烟",
            "needs_ros": False,
            "summary": "actions/status/recipes + server recipe smoke",
        },
        {
            "id": "joint_space_check",
            "title": "关节空间 round-trip + path_fk",
            "needs_ros": False,
            "summary": "machine↔URDF 与两路点 FK（叠画前置）",
        },
        {
            "id": "headless_plan",
            "title": "无头规划组合",
            "needs_ros": True,
            "summary": "sync → plan → pull_path（优先服务端 recipe）",
        },
        {
            "id": "rviz_pull",
            "title": "拉回 RViz 路径",
            "needs_ros": True,
            "summary": "pull_path → MoveIt 图层数据",
        },
    ]


def assert_actions_catalog(payload: dict[str, Any]) -> list[str]:
    """Return list of contract problems (empty = ok)."""
    errs: list[str] = []
    if not isinstance(payload, dict):
        return ["actions payload not a dict"]
    actions = payload.get("actions")
    if not isinstance(actions, list) or "pull_path" not in actions:
        errs.append("actions missing pull_path")
    endpoints = payload.get("endpoints") or {}
    for key in ("sync", "plan", "pull_path", "recipes", "recipe_run"):
        if key not in endpoints:
            errs.append(f"endpoints missing {key}")
    return errs
