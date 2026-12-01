"""MoveIt / R8 API contract unit tests (no live Planner required)."""

from __future__ import annotations

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "src"))

from arm_client.cases import PREREQS, draft_request, list_cases  # noqa: E402
from arm_client.catalog import catalog_from_openapi  # noqa: E402
from arm_client.field_choices import KNOWN_REQUEST_SCHEMAS  # noqa: E402
from arm_client.moveit import (  # noqa: E402
    DEDICATED_OPS,
    SAFE_SMOKE_OPS,
    assert_actions_catalog,
    default_r8_params,
    list_client_combos,
    r8_run_body,
)
from arm_client.suite import build_suite, _r8_body, _r8_params  # noqa: E402


MOVEIT_DEDICATED = {
    "POST /api/r8/sync",
    "POST /api/r8/plan",
    "POST /api/r8/compare",
    "POST /api/r8/pull-path",
    "POST /api/r8/launch",
    "POST /api/r8/stop",
}
MOVEIT_META = {
    "GET /api/r8/actions",
    "GET /api/r8/status",
    "GET /api/r8/recipes",
    "POST /api/r8/recipes/{recipe_id}/run",
}
LEGACY = {
    "POST /api/r8/preview",
    "POST /api/r8/run",
}


def _fake_openapi() -> dict:
    paths: dict = {}
    for key in sorted(MOVEIT_DEDICATED | MOVEIT_META | LEGACY | {"GET /api/health"}):
        method, path = key.split(" ", 1)
        paths.setdefault(path, {})[method.lower()] = {
            "operationId": path.strip("/").replace("/", "_").replace("{", "").replace("}", ""),
            "summary": key,
            "tags": ["r8"],
        }
    return {"info": {"title": "arm-planner", "version": "0.1.0"}, "paths": paths}


def test_suite_registers_moveit_ops():
    keys = {s.openapi_op for s in build_suite(profile_id="elite_ec616")}
    for op in MOVEIT_DEDICATED | MOVEIT_META | LEGACY:
        assert op in keys, f"missing suite step for {op}"


def test_suite_r8_group_has_recipe_smoke():
    steps = [s for s in build_suite(profile_id="elite_ec616") if s.group == "r8"]
    ids = {s.id for s in steps}
    assert "r8.recipe_smoke" in ids
    assert "r8.recipes" in ids
    assert "r8.plan" in ids


def test_cases_meta_lists_moveit_ops():
    meta = {c.key for c in list_cases(profile_id="elite_ec616")}
    for op in MOVEIT_DEDICATED | MOVEIT_META | LEGACY:
        assert op in meta


def test_prereqs_for_moveit_ops():
    assert PREREQS["POST /api/r8/plan"] == ["GET /api/r8/status"]
    assert PREREQS["POST /api/r8/recipes/{recipe_id}/run"] == ["GET /api/r8/recipes"]
    assert "GET /api/r8/recipes" in PREREQS or PREREQS.get("GET /api/r8/recipes") == []


def test_known_schemas_cover_dedicated_and_recipe():
    for op in MOVEIT_DEDICATED | {"POST /api/r8/recipes/{recipe_id}/run"}:
        assert op in KNOWN_REQUEST_SCHEMAS
    assert "action" not in (
        KNOWN_REQUEST_SCHEMAS["POST /api/r8/plan"].get("properties") or {}
    )


def test_catalog_from_openapi_includes_dedicated():
    cat = catalog_from_openapi(_fake_openapi())
    keys = cat.keys()
    assert "POST /api/r8/plan" in keys
    assert "GET /api/r8/recipes" in keys
    assert "POST /api/r8/recipes/{recipe_id}/run" in keys


def test_r8_params_helper_has_no_action():
    body = _r8_params({"dof": 6})
    assert "action" not in body
    assert isinstance(body.get("start"), list) and len(body["start"]) == 6
    assert isinstance(body.get("goal"), list) and len(body["goal"]) == 6


def test_r8_body_still_has_action():
    body = _r8_body({}, action="plan")
    assert body["action"] == "plan"


def test_moveit_helpers_bodies():
    p = default_r8_params(start=[0.0] * 6, goal=[0.1] * 6)
    assert "action" not in p
    b = r8_run_body("sync", start=[0.0] * 6)
    assert b["action"] == "sync"
    assert set(DEDICATED_OPS) >= {"sync", "plan", "pull_path"}


def test_client_combos_catalog():
    combos = list_client_combos()
    ids = {c["id"] for c in combos}
    assert {"smoke", "joint_space_check", "headless_plan", "rviz_pull"} <= ids


def test_assert_actions_catalog_helper():
    bad = assert_actions_catalog({"ok": True, "actions": ["status"]})
    assert any("pull_path" in e for e in bad)
    good = assert_actions_catalog(
        {
            "actions": ["pull_path", "plan"],
            "endpoints": {
                "sync": "POST /api/r8/sync",
                "plan": "POST /api/r8/plan",
                "pull_path": "POST /api/r8/pull-path",
                "recipes": "GET /api/r8/recipes",
                "recipe_run": "POST /api/r8/recipes/{recipe_id}/run",
            },
        }
    )
    assert good == []


def test_draft_request_dedicated_plan():
    draft = draft_request("POST /api/r8/plan", profile_id="elite_ec616")
    assert draft["ok"] is True
    assert draft["path"] == "/api/r8/plan"
    body = draft["body"]
    assert isinstance(body, dict)
    assert "action" not in body
    assert isinstance(body.get("start"), list)


def test_safe_smoke_ops_constant():
    assert "GET /api/r8/recipes" in SAFE_SMOKE_OPS
    assert "POST /api/r8/recipes/smoke/run" in SAFE_SMOKE_OPS
