"""Upload adapter bindings for EC616 and cs66_client user profiles, then read them back.

Requires arm-planner on http://127.0.0.1:7050.
Does not upload executable adapter code — only a registered adapter_id plus IP/port.
"""
from __future__ import annotations

import json
import urllib.error
import urllib.request
from pathlib import Path

BASE = "http://127.0.0.1:7050"
CASES = Path(r"c:\Users\user\Desktop\arm-client\config\cases")

SPECS = [
    {
        "id": "ec616_adapter_test",
        "robot": CASES / "elite_ec616" / "robot.yaml",
        "adapter": {
            "adapter_id": "cs66_servoj",
            "robot_ip": "10.20.16.10",
            "primary_port": 31016,
            "servoj_time": 0.008,
            "notes": "elite_ec616 client pack",
        },
    },
    {
        "id": "cs66_client_adapter_test",
        "robot": CASES / "cs66_client" / "robot.yaml",
        "adapter": {
            "adapter_id": "cs66_trajectory",
            "robot_ip": "10.20.66.10",
            "primary_port": 31066,
            "blend_radius": 0.04,
            "waypoint_stride": 2,
            "notes": "cs66_client pack",
        },
    },
]


def call(method: str, path: str, body: dict | None = None) -> dict:
    data = None if body is None else json.dumps(body).encode("utf-8")
    req = urllib.request.Request(
        BASE + path,
        data=data,
        method=method,
        headers={"Content-Type": "application/json", "Accept": "application/json"},
    )
    try:
        with urllib.request.urlopen(req, timeout=180) as resp:
            raw = resp.read().decode("utf-8")
            return json.loads(raw) if raw else {}
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", errors="replace")
        raise SystemExit(f"{method} {path} -> HTTP {exc.code}\n{detail}") from exc


def ensure_profile(spec: dict) -> None:
    robot = Path(spec["robot"])
    if not robot.is_file():
        raise SystemExit(f"missing robot yaml: {robot}")
    # EC616: create with adapter in the same POST. CS66: create then PUT.
    embed = spec["id"].startswith("ec616")
    body = {
        "id": spec["id"],
        "label": spec["id"],
        "from_path": str(robot),
        "activate": False,
        "overwrite": True,
    }
    if embed:
        body["adapter"] = spec["adapter"]
    created = call("POST", "/api/runtime/profiles", body)
    if not created.get("ok"):
        raise SystemExit(f"create failed: {created}")
    if embed:
        got = (created.get("created") or {}).get("adapter") or {}
        if got.get("adapter_id") != spec["adapter"]["adapter_id"]:
            raise SystemExit(f"create did not persist adapter: {got}")
    else:
        uploaded = call(
            "PUT",
            f"/api/runtime/profiles/{spec['id']}/adapter",
            spec["adapter"],
        )
        if uploaded.get("adapter", {}).get("robot_ip") != spec["adapter"]["robot_ip"]:
            raise SystemExit(f"PUT adapter mismatch: {uploaded}")


def assert_binding(spec: dict) -> None:
    view = call("GET", f"/api/runtime/profiles/{spec['id']}/adapter")
    adapter = view.get("adapter") or {}
    resolved = view.get("resolved") or {}
    ports = (resolved.get("ports") or {})
    expect = spec["adapter"]
    if adapter.get("adapter_id") != expect["adapter_id"]:
        raise SystemExit(f"{spec['id']} adapter_id {adapter}")
    if adapter.get("robot_ip") != expect["robot_ip"]:
        raise SystemExit(f"{spec['id']} robot_ip {adapter}")
    if int(adapter.get("primary_port")) != int(expect["primary_port"]):
        raise SystemExit(f"{spec['id']} port {adapter}")
    if resolved.get("robot_ip") != expect["robot_ip"]:
        raise SystemExit(f"{spec['id']} resolved ip {resolved}")
    if int(ports.get("primary") or 0) != int(expect["primary_port"]):
        raise SystemExit(f"{spec['id']} resolved port {ports}")
    if resolved.get("id") != expect["adapter_id"]:
        raise SystemExit(f"{spec['id']} resolved id {resolved.get('id')}")
    loaded = call("POST", "/api/runtime/load-profile", {"id": spec["id"]})
    if not loaded.get("ok", True) and "robot" not in loaded and "profile" not in loaded:
        # load-profile returns bundle dict, not always {ok}
        if "error" in loaded:
            raise SystemExit(f"load-profile failed: {loaded}")
    active = call("GET", "/api/runtime/adapter")
    if (active.get("adapter") or {}).get("robot_ip") != expect["robot_ip"]:
        raise SystemExit(f"active adapter mismatch for {spec['id']}: {active}")
    if (active.get("profile_id")) != spec["id"]:
        raise SystemExit(f"active profile {active.get('profile_id')} != {spec['id']}")
    print(
        f"OK {spec['id']}  {expect['adapter_id']}  "
        f"{expect['robot_ip']}:{expect['primary_port']}"
    )


def main() -> None:
    health = call("GET", "/api/health")
    if not health.get("ok"):
        raise SystemExit(f"arm health not ok: {health}")
    for spec in SPECS:
        ensure_profile(spec)
    # Bindings stay distinct after both uploads.
    for spec in SPECS:
        assert_binding(spec)
    # Cross-check: loading the second must not rewrite the first.
    call("POST", "/api/runtime/load-profile", {"id": SPECS[1]["id"]})
    first = call("GET", f"/api/runtime/profiles/{SPECS[0]['id']}/adapter")
    if first["adapter"]["robot_ip"] != SPECS[0]["adapter"]["robot_ip"]:
        raise SystemExit(f"ec616 binding was overwritten: {first}")
    print("OK isolated bindings (ec616 vs cs66_client)")


if __name__ == "__main__":
    main()
