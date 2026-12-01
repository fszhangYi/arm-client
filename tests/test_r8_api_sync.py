"""Unit tests: client stays in sync with Planner R8 / joint_convert APIs."""

from __future__ import annotations

import math
import os
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))

from arm_client.cases import PREREQS, draft_request, list_cases  # noqa: E402
from arm_client.catalog import catalog_from_openapi  # noqa: E402
from arm_client.field_choices import KNOWN_REQUEST_SCHEMAS, STATIC_CHOICES  # noqa: E402
from arm_client.suite import build_suite, _r8_body  # noqa: E402


R8_OPS = {
    "GET /api/r8/actions",
    "GET /api/r8/status",
    "POST /api/r8/preview",
    "POST /api/r8/run",
}
NEW_MODEL_OPS = {
    "POST /api/model/path_fk",
    "POST /api/model/joint_convert",
}


def _fake_openapi() -> dict:
    paths = {}
    for key in sorted(R8_OPS | NEW_MODEL_OPS | {"GET /api/health", "POST /api/plan/run"}):
        method, path = key.split(" ", 1)
        paths.setdefault(path, {})[method.lower()] = {
            "operationId": path.strip("/").replace("/", "_"),
            "summary": key,
            "tags": ["r8"] if "/r8/" in path else ["model"],
        }
    return {
        "info": {"title": "arm-planner", "version": "0.1.0"},
        "paths": paths,
        "components": {
            "schemas": {
                "R8Body": {
                    "type": "object",
                    "required": ["action"],
                    "properties": {
                        "action": {
                            "type": "string",
                            "enum": list(STATIC_CHOICES["action"]),
                        }
                    },
                }
            }
        },
    }


def test_suite_registers_r8_and_joint_convert_ops():
    keys = {s.openapi_op for s in build_suite(profile_id="elite_ec616")}
    for op in R8_OPS | NEW_MODEL_OPS:
        assert op in keys, f"missing suite step for {op}"


def test_cases_meta_lists_r8_ops():
    meta = {c.key for c in list_cases(profile_id="elite_ec616")}
    for op in R8_OPS | NEW_MODEL_OPS:
        assert op in meta


def test_prereqs_for_new_ops():
    assert "GET /api/model" in PREREQS["POST /api/model/path_fk"]
    assert "GET /api/model" in PREREQS["POST /api/model/joint_convert"]
    assert "GET /api/r8/status" in PREREQS["POST /api/r8/run"]


def test_draft_request_r8_preview_defaults_to_status_body():
    draft = draft_request("POST /api/r8/preview", profile_id="elite_ec616")
    assert draft["ok"] is True
    assert draft["method"] == "POST"
    assert draft["path"] == "/api/r8/preview"
    body = draft["body"]
    assert isinstance(body, dict)
    assert body.get("action") == "status"
    assert isinstance(body.get("start"), list) and len(body["start"]) >= 6


def test_draft_request_joint_convert():
    draft = draft_request("POST /api/model/joint_convert", profile_id="elite_ec616")
    assert draft["ok"] is True
    body = draft["body"]
    assert body["direction"] == "machine_to_urdf"
    assert isinstance(body.get("q"), list)


def test_r8_body_helper():
    body = _r8_body({"start_q": [1.0] * 6, "goal_q": [2.0] * 6}, action="pull_path")
    assert body["action"] == "pull_path"
    assert body["use_rviz"] is False


def test_known_schemas_cover_r8_and_convert():
    assert "POST /api/r8/run" in KNOWN_REQUEST_SCHEMAS
    assert "POST /api/model/joint_convert" in KNOWN_REQUEST_SCHEMAS
    actions = KNOWN_REQUEST_SCHEMAS["POST /api/r8/run"]["properties"]["action"]["enum"]
    assert "pull_path" in actions
    assert "sync" in actions


def test_catalog_from_openapi_includes_r8():
    cat = catalog_from_openapi(_fake_openapi())
    keys = cat.keys()
    assert "GET /api/r8/actions" in keys
    assert "POST /api/model/joint_convert" in keys


def test_machine_urdf_roundtrip_formula():
    """Mirror server joint_convert formula used by R8 sync/pull_path."""
    offset = [0.0, -math.pi / 2, 0.0, -math.pi / 2, math.pi, 0.0]
    signs = [1.0] * 6
    q_m = [2.28624, -2.12658, 1.66393, -1.65629, 1.30951, -0.11071]
    q_u = [s * (q - o) for q, o, s in zip(q_m, offset, signs)]
    q_back = [s * q + o for q, o, s in zip(q_u, offset, signs)]
    assert all(abs(a - b) < 1e-12 for a, b in zip(q_m, q_back))


@pytest.mark.skipif(
    os.environ.get("ARM_PLANNER_URL", "").strip() == ""
    and not os.environ.get("ARM_CLIENT_LIVE", "").strip(),
    reason="set ARM_CLIENT_LIVE=1 or ARM_PLANNER_URL to run live API checks",
)
def test_live_r8_status_and_joint_convert():
    from arm_client.http_client import ArmHttp

    base = (os.environ.get("ARM_PLANNER_URL") or "http://127.0.0.1:7050").rstrip("/")
    with ArmHttp(base) as http:
        st = http.call("GET", "/api/r8/actions")
        assert st.ok, st.error
        assert "pull_path" in (st.response_json or {}).get("actions", [])

        http.call(
            "POST",
            "/api/runtime/load-profile",
            json_body={"id": "elite_ec616"},
            expect={200, 400, 404, 422},
        )
        conv = http.call(
            "POST",
            "/api/model/joint_convert",
            json_body={
                "direction": "machine_to_urdf",
                "q": [0.0, -1.0, 0.0, -1.0, 1.0, 0.0],
            },
        )
        assert conv.ok, conv.error or conv.response_text
        assert (conv.response_json or {}).get("ok") is True
        assert isinstance((conv.response_json or {}).get("q"), list)
