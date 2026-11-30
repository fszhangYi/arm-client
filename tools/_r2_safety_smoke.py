"""R2 dry-run smoke: MAX_DELTA / SOFT_LIMIT / tracking debounce / ESTOP latch."""
from __future__ import annotations

from arm_client.ec616_executor import run_ec616_pull_commands
from arm_client.ec616_safety import (
    ESTOP,
    MAX_DELTA,
    SOFT_LIMIT,
    TRACKING_LAG,
    Ec616SafetyGate,
    SafetyConfig,
    SafetyFault,
)
from arm_client.robot_monitor import get_robot_monitor


def main() -> None:
    cmds = [
        {"op": "connect_ec", "robot_ip": ""},
        {"op": "arm"},
        {"op": "tt_init", "tt_t": 0.008},
        {
            "op": "tt_add_joint",
            "t": 0.0,
            "joints_rad": [0, 0, 0, 0, 0, 0],
            "max_delta_deg": 2.0,
        },
        {
            "op": "tt_add_joint",
            "t": 0.008,
            "joints_rad": [1.0, 0, 0, 0, 0, 0],
            "max_delta_deg": 2.0,
        },
        {
            "op": "tt_add_joint",
            "t": 0.016,
            "joints_rad": [1.1, 0, 0, 0, 0, 0],
            "max_delta_deg": 2.0,
        },
        {"op": "stop"},
    ]
    r = run_ec616_pull_commands(cmds, dry_run=True, max_delta_deg=2.0)
    assert r["stop_reason"] == MAX_DELTA, r
    assert r["ok"] is False
    assert r["n_measured"] >= 1
    print("OK max_delta", r["stop_reason"], r["faults"], r["safety"]["phase"])

    cmds2 = [
        {"op": "arm"},
        {"op": "tt_add_joint", "t": 0.0, "joints_rad": [0, 0, 0, 0, 0, 0]},
        {"op": "tt_add_joint", "t": 0.008, "joints_rad": [0, 0, 3.5, 0, 0, 0]},
    ]
    r2 = run_ec616_pull_commands(cmds2, dry_run=True, max_delta_deg=180.0)
    assert r2["stop_reason"] == SOFT_LIMIT, r2
    print("OK soft_limit", r2["stop_reason"])

    g = Ec616SafetyGate(SafetyConfig(e_max_deg=1.0, fault_debounce=2))
    g.on_open()
    g.on_arm()
    g.on_stream_write()
    try:
        g.observe_tracking([0, 0, 0, 0, 0, 0], [0.1, 0, 0, 0, 0, 0])
        g.observe_tracking([0, 0, 0, 0, 0, 0], [0.1, 0, 0, 0, 0, 0])
        raise AssertionError("expected tracking trip")
    except SafetyFault as e:
        assert e.code == TRACKING_LAG, e.code
        print("OK tracking_debounce", e.code)

    mon = get_robot_monitor()
    mon.clear_estop()
    out = mon.soft_estop("test")
    assert out["stop_reason"] == ESTOP
    try:
        mon.connect(robot_ip="127.0.0.1")
        raise AssertionError("estop should block connect")
    except Exception as e:
        msg = str(e).lower()
        assert "estop" in msg or "急停" in str(e) or getattr(e, "code", "") == "estop"
        print("OK estop blocks connect", type(e).__name__, getattr(e, "code", None))
    mon.clear_estop()
    print("R2 smoke passed")


if __name__ == "__main__":
    main()
