"""Optional live MoveIt API checks against a running arm-planner."""

from __future__ import annotations

import os
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "src"))

from arm_client.http_client import ArmHttp  # noqa: E402
from arm_client.moveit import MoveItClient, assert_actions_catalog  # noqa: E402


pytestmark = pytest.mark.skipif(
    os.environ.get("ARM_PLANNER_URL", "").strip() == ""
    and not os.environ.get("ARM_CLIENT_LIVE", "").strip(),
    reason="set ARM_CLIENT_LIVE=1 or ARM_PLANNER_URL to run live MoveIt checks",
)


def test_live_moveit_smoke_combo():
    base = (os.environ.get("ARM_PLANNER_URL") or "http://127.0.0.1:7050").rstrip("/")
    with ArmHttp(base) as http:
        client = MoveItClient(http)
        actions = client.actions()
        assert actions.ok, actions.error
        errs = assert_actions_catalog(actions.response_json or {})
        assert not errs, errs

        recipes = client.list_recipes()
        assert recipes.ok, recipes.error
        ids = {
            (r or {}).get("id")
            for r in ((recipes.response_json or {}).get("recipes") or [])
            if isinstance(r, dict)
        }
        assert "smoke" in ids

        out = client.combo_smoke()
        assert out.ok, out.to_dict()
