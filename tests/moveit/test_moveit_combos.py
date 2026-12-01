"""Unit tests for client-side MoveIt function combinations (mocked HTTP)."""

from __future__ import annotations

import sys
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "src"))

from arm_client.http_client import CallResult  # noqa: E402
from arm_client.moveit import MoveItClient, RECIPE_SMOKE  # noqa: E402


class _FakeHttp:
    def __init__(self, routes: dict[tuple[str, str], dict[str, Any]]):
        self.routes = routes
        self.calls: list[tuple[str, str, Any]] = []

    def call(
        self,
        method: str,
        path: str,
        *,
        json_body: Any = None,
        params: Any = None,
        expect: set[int] | None = None,
        openapi_op: str = "",
        stream: bool = False,
        stream_bytes: int = 256,
    ) -> CallResult:
        self.calls.append((method.upper(), path, json_body))
        key = (method.upper(), path)
        payload = self.routes.get(key)
        if payload is None:
            return CallResult(
                method=method.upper(),
                path=path,
                status=404,
                ok=False,
                elapsed_ms=1.0,
                request_json=json_body,
                response_json={"ok": False, "error": "missing route"},
                openapi_op=openapi_op or f"{method.upper()} {path}",
                error="missing route",
            )
        status = int(payload.get("_status", 200))
        body = {k: v for k, v in payload.items() if k != "_status"}
        expect = expect or {200}
        ok = status in expect and body.get("ok", True) is not False
        return CallResult(
            method=method.upper(),
            path=path,
            status=status,
            ok=ok,
            elapsed_ms=1.0,
            request_json=json_body,
            response_json=body,
            openapi_op=openapi_op or f"{method.upper()} {path}",
            error=None if ok else "unexpected",
        )


def test_combo_smoke_happy_path():
    http = _FakeHttp(
        {
            ("GET", "/api/r8/actions"): {
                "ok": True,
                "actions": ["pull_path", "plan"],
                "endpoints": {"plan": "POST /api/r8/plan"},
            },
            ("GET", "/api/r8/status"): {"ok": True, "workspace_ok": True},
            ("GET", "/api/r8/recipes"): {
                "ok": True,
                "recipes": [{"id": RECIPE_SMOKE}],
            },
            ("POST", f"/api/r8/recipes/{RECIPE_SMOKE}/run"): {
                "ok": True,
                "recipe_id": RECIPE_SMOKE,
                "steps": [{"action": "status", "ok": True}],
            },
        }
    )
    client = MoveItClient(http)  # type: ignore[arg-type]
    out = client.combo_smoke()
    assert out.ok
    assert out.combo_id == "smoke"
    assert out.n_steps == 4 if hasattr(out, "n_steps") else len(out.steps) == 4
    assert len(out.steps) == 4


def test_combo_joint_space_roundtrip():
    start = [1.0, 2.0, 3.0, 4.0, 5.0, 6.0]
    # Fake convert: machine_to_urdf subtracts 1; urdf_to_machine adds 1
    http = _FakeHttp({})

    def _dynamic(method, path, **kw):
        body = kw.get("json_body") or {}
        if path == "/api/model/joint_convert":
            direction = body.get("direction")
            q = list(body.get("q") or [])
            if direction == "machine_to_urdf":
                out_q = [x - 1.0 for x in q]
            else:
                out_q = [x + 1.0 for x in q]
            return CallResult(
                method=method,
                path=path,
                status=200,
                ok=True,
                elapsed_ms=1,
                request_json=body,
                response_json={"ok": True, "q": out_q},
                openapi_op=f"{method} {path}",
            )
        if path == "/api/model/path_fk":
            return CallResult(
                method=method,
                path=path,
                status=200,
                ok=True,
                elapsed_ms=1,
                request_json=body,
                response_json={"ok": True, "poses": [[0, 0, 0]]},
                openapi_op=f"{method} {path}",
            )
        return CallResult(
            method=method,
            path=path,
            status=404,
            ok=False,
            elapsed_ms=1,
            error="no",
            openapi_op=f"{method} {path}",
        )

    http.call = _dynamic  # type: ignore[method-assign]
    client = MoveItClient(http)  # type: ignore[arg-type]
    out = client.combo_joint_space_check(start=start, goal=[0.0] * 6)
    assert out.ok, out.error
    assert out.combo_id == "joint_space_check"


def test_combo_headless_plan_server_recipe():
    http = _FakeHttp(
        {
            ("POST", "/api/r8/recipes/headless_plan/run"): {
                "ok": True,
                "recipe_id": "headless_plan",
                "viz": {"path": [[0.0] * 6], "n_waypoints": 1},
                "steps": [
                    {"action": "sync", "ok": True},
                    {"action": "plan", "ok": True},
                    {"action": "pull_path", "ok": True},
                ],
            }
        }
    )
    client = MoveItClient(http)  # type: ignore[arg-type]
    out = client.combo_headless_plan(start=[0.0] * 6, goal=[0.1] * 6)
    assert out.ok
    assert out.viz and out.viz.get("n_waypoints") == 1


def test_combo_headless_plan_local_sequence():
    http = _FakeHttp(
        {
            ("POST", "/api/r8/sync"): {"ok": True, "action": "sync"},
            ("POST", "/api/r8/plan"): {"ok": True, "action": "plan"},
            ("POST", "/api/r8/pull-path"): {
                "ok": True,
                "action": "pull_path",
                "viz": {"path": [[1.0] * 6], "n_waypoints": 1},
            },
        }
    )
    client = MoveItClient(http)  # type: ignore[arg-type]
    out = client.combo_headless_plan(
        start=[0.0] * 6,
        goal=[0.1] * 6,
        prefer_server_recipe=False,
    )
    assert out.ok, out.error
    assert len(out.steps) == 3
    assert [c[1] for c in http.calls] == [
        "/api/r8/sync",
        "/api/r8/plan",
        "/api/r8/pull-path",
    ]
