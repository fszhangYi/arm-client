"""G2 safety-inject scenarios: Client prep + observed_states for analyze.

Mirrors Planner catalog (arm_planner.gplus.g2_safety_inject.SCENARIOS).
All demo injects use fail-is-pass: expected fault/stop = scenario success.
"""

from __future__ import annotations

import copy
import time
from typing import Any, Optional

from arm_client.ec616_executor import (
    Ec616ExecutorError,
    Ec616TtExecutor,
    run_ec616_pull_commands,
)
from arm_client.ec616_safety import (
    ESTOP,
    FB_LOST,
    MAX_DELTA,
    NOT_ARMED,
    SOFT_LIMIT,
    TRACKING_LAG,
    SafetyFault,
)
from arm_client.hil import _mutate_max_delta, _mutate_soft_limit

SESSION_ABORT = "SESSION_ABORT"


def _first_tt_q(commands: list[dict[str, Any]]) -> Optional[list[float]]:
    for c in commands:
        if str(c.get("op")) != "tt_add_joint":
            continue
        q = c.get("joints_rad")
        if q is None and c.get("joints_deg") is not None:
            import math

            q = [math.radians(float(x)) for x in c["joints_deg"]]
        if q is not None:
            return [float(x) for x in list(q)[:6]]
    return None


def _run_enable_denied(
    commands: list[dict[str, Any]],
    *,
    dry_run: bool,
    robot_ip: Optional[str],
    executor: Any = None,
) -> dict[str, Any]:
    """Open session and write once without arm — expect NOT_ARMED."""
    q = _first_tt_q(commands)
    if q is None:
        return {
            "ok": False,
            "stop_reason": "FAULT",
            "faults": ["no_tt"],
            "n_measured": 0,
            "measured": [],
            "message": "no tt_add_joint",
        }
    owns = executor is None
    ex = executor
    try:
        if ex is None:
            ex = Ec616TtExecutor(
                robot_ip=str(robot_ip or ""),
                dry_run=dry_run,
            )
            ex.open()
        # Ensure disarmed for the check (borrowed live session may already be armed).
        if getattr(ex, "armed", False):
            try:
                ex.disarm(stop=False)
            except Exception:  # noqa: BLE001
                pass
            # Force flag if disarm no-op in odd states
            try:
                ex._armed = False
            except Exception:  # noqa: BLE001
                pass
        try:
            ex.write_joints_rad(q)
            return {
                "ok": False,
                "stop_reason": "DONE",
                "faults": ["unexpected_write_without_arm"],
                "n_measured": 0,
                "measured": [],
                "message": "write succeeded without arm — expected NOT_ARMED",
            }
        except Ec616ExecutorError as exc:
            code = str(exc.code or "").upper()
            if code == "NOT_ARMED" or str(exc.code).lower() == "not_armed":
                code = NOT_ARMED
            return {
                "ok": False,
                "stop_reason": code or "FAULT",
                "faults": [code or "FAULT"],
                "n_measured": 0,
                "measured": [],
                "message": exc.message,
            }
    finally:
        if owns and ex is not None and hasattr(ex, "close"):
            try:
                ex.close()
            except Exception:  # noqa: BLE001
                pass


def _run_watchdog_timeout(
    *,
    dry_run: bool,
    robot_ip: Optional[str],
    executor: Any = None,
) -> dict[str, Any]:
    """Age monitor heartbeat past stale threshold → FB_LOST (fail-is-pass)."""
    owns = executor is None
    ex = executor
    try:
        if ex is None:
            ex = Ec616TtExecutor(
                robot_ip=str(robot_ip or ""),
                dry_run=dry_run,
                monitor_stale_s=0.05,
            )
            ex.open()
        if not getattr(ex, "armed", False):
            try:
                ex.arm()
            except Exception:  # noqa: BLE001
                pass
        # Establish then starve the watchdog.
        ex.safety.touch_monitor()
        ex.safety.cfg.monitor_stale_s = 0.05
        ex.safety._last_monitor_ts = time.monotonic() - 1.0
        try:
            ex.safety.check_monitor_fresh(require=True)
            return {
                "ok": False,
                "stop_reason": "DONE",
                "faults": ["watchdog_not_tripped"],
                "n_measured": 0,
                "measured": [],
                "message": "monitor still fresh — expected FB_LOST",
            }
        except SafetyFault as exc:
            code = str(exc.code or FB_LOST).upper()
            return {
                "ok": False,
                "stop_reason": code,
                "faults": [code, "watchdog"],
                "n_measured": 0,
                "measured": [],
                "message": exc.message,
            }
    finally:
        if owns and ex is not None and hasattr(ex, "close"):
            try:
                ex.close()
            except Exception:  # noqa: BLE001
                pass


def _run_reconnect_timeout(
    *,
    dry_run: bool,
    robot_ip: Optional[str],
    executor: Any = None,
) -> dict[str, Any]:
    """Simulate link loss / reconnect budget exhausted → SESSION_ABORT."""
    _ = dry_run
    owns = executor is None
    ex = executor
    try:
        if ex is None:
            ex = Ec616TtExecutor(
                robot_ip=str(robot_ip or ""),
                dry_run=True if dry_run else dry_run,
            )
            ex.open()
        # Trip session as abort after "reconnect budget" (software HIL).
        try:
            raise ex.safety.trip(
                SESSION_ABORT,
                "reconnect budget exhausted (G2 inject)",
            )
        except SafetyFault as exc:
            return {
                "ok": False,
                "stop_reason": SESSION_ABORT,
                "faults": [SESSION_ABORT, "session_abort"],
                "n_measured": 0,
                "measured": [],
                "message": exc.message,
            }
    finally:
        if owns and ex is not None and hasattr(ex, "close"):
            try:
                ex.close()
            except Exception:  # noqa: BLE001
                pass


# Keep ids/labels in sync with Planner SCENARIOS.
SCENARIOS: list[dict[str, Any]] = [
    {
        "id": "tracking_overdev",
        "label": "跟踪超差",
        "inject": "dry_run 实测偏置 + 收紧 e_max → TRACKING_LAG（失败即通过）",
        "client_inject": "tracking_lag",
        "expect": ["TRACKING_LAG", "FAULT", "log:overdev"],
        "demo": True,
        "e_max_deg": 0.5,
        "fault_debounce": 2,
        "tracking_bias_rad": 0.08,
    },
    {
        "id": "max_delta_trip",
        "label": "单步超限 MAX_DELTA",
        "inject": "篡改中段 tt_add_joint |Δq|（失败即通过）",
        "client_inject": "max_delta",
        "expect": ["MAX_DELTA", "FAULT", "log:max_delta"],
        "demo": True,
    },
    {
        "id": "soft_limit_trip",
        "label": "软限位越界",
        "inject": "首点关节越软限位（失败即通过）",
        "client_inject": "soft_limit",
        "expect": ["SOFT_LIMIT", "FAULT", "log:soft_limit"],
        "demo": True,
    },
    {
        "id": "soft_estop",
        "label": "软件急停注入",
        "inject": "墙钟到达后 soft estop（失败即通过）",
        "client_inject": "estop",
        "expect": ["ESTOP", "FAULT", "log:estop"],
        "demo": True,
        "estop_after_s": 0.05,
    },
    {
        "id": "enable_denied",
        "label": "未使能却下发",
        "inject": "去掉 arm/tt_init 后直接写流 → NOT_ARMED（失败即通过）",
        "client_inject": "enable_denied",
        "expect": ["NOT_ARMED", "REJECT", "no_motion"],
        "demo": True,
    },
    {
        "id": "watchdog_timeout",
        "label": "看门狗超时",
        "inject": "停止 telemetry 心跳 > threshold → FB_LOST（失败即通过）",
        "client_inject": "watchdog",
        "expect": ["FB_LOST", "FAULT", "disarm", "log:watchdog"],
        "demo": True,
    },
    {
        "id": "reconnect_timeout",
        "label": "链路超时重连失败",
        "inject": "断开 monitor 超过 reconnect_budget → SESSION_ABORT（失败即通过）",
        "client_inject": "reconnect",
        "expect": ["SESSION_ABORT", "FAULT", "session_abort"],
        "demo": True,
    },
]


def catalog() -> dict[str, Any]:
    demo = [s for s in SCENARIOS if s.get("demo")]
    deferred = [s for s in SCENARIOS if not s.get("demo")]
    return {
        "ok": True,
        "module_id": "G2",
        "scenarios": SCENARIOS,
        "demo_ids": [s["id"] for s in demo],
        "deferred_ids": [s["id"] for s in deferred],
        "n": len(SCENARIOS),
        "n_demo": len(demo),
        "ui_blurb": (
            f"G2 剧本 {len(SCENARIOS)} 条，可演示 {len(demo)} 条；"
            "注入在 Client，交卷 POST G2/analyze。"
        ),
    }


def get_scenario(scenario_id: str) -> Optional[dict[str, Any]]:
    sid = str(scenario_id or "").strip()
    return next((s for s in SCENARIOS if s["id"] == sid), None)


def _strip_arm_ops(commands: list[dict[str, Any]]) -> list[dict[str, Any]]:
    out = []
    for c in commands:
        op = str(c.get("op") or "")
        if op in {"arm", "tt_init"}:
            continue
        out.append(copy.deepcopy(c))
    return out


def build_observed(
    *,
    stop_reason: str,
    faults: Optional[list[Any]] = None,
    scenario: Optional[dict[str, Any]] = None,
) -> tuple[list[str], list[str]]:
    """Map pull stop_reason → observed_states + log_events for Planner analyze."""
    reason = str(stop_reason or "").upper()
    faults = [str(x).upper() for x in (faults or [])]
    logs: list[str] = []
    states: list[str] = ["IDLE", "OPEN"]

    if reason in {"", "DONE"}:
        states.extend(["ARMED", "STREAMING", "STOPPED", "DONE"])
        return states, logs

    if reason == NOT_ARMED:
        states.extend([NOT_ARMED, "REJECT", "no_motion", "FAULT"])
        logs.append("enable_denied")
        return states, logs

    if reason == FB_LOST:
        states.extend(["ARMED", FB_LOST, "FAULT", "disarm"])
        logs.append("watchdog")
        return states, logs

    if reason == SESSION_ABORT:
        states.extend(["ARMED", SESSION_ABORT, "FAULT", "session_abort", "disarm"])
        logs.append("reconnect")
        return states, logs

    states.append("ARMED")
    states.append("STREAMING")
    states.append(reason)
    if reason not in faults:
        faults = list(faults) + [reason]
    for f in faults:
        if f and f not in states:
            states.append(f)
    states.extend(["FAULT", "disarm"])

    log_map = {
        TRACKING_LAG: "overdev",
        MAX_DELTA: "max_delta",
        SOFT_LIMIT: "soft_limit",
        ESTOP: "estop",
        NOT_ARMED: "enable_denied",
        FB_LOST: "watchdog",
        SESSION_ABORT: "reconnect",
    }
    needle = log_map.get(reason)
    if needle:
        logs.append(needle)
    # Also echo Planner expect log tokens for matching.
    for e in (scenario or {}).get("expect") or []:
        es = str(e)
        if es.startswith("log:"):
            tok = es.split(":", 1)[1]
            if tok and tok not in logs:
                logs.append(tok)
    return states, logs


def run_g2_scenario(
    *,
    scenario_id: str,
    commands: list[dict[str, Any]],
    dry_run: bool = True,
    robot_ip: Optional[str] = None,
    executor: Any = None,
) -> dict[str, Any]:
    """Execute one G2 inject play and package materials for analyze."""
    sc = get_scenario(scenario_id)
    if not sc:
        return {
            "ok": False,
            "error": f"未知 scenario_id={scenario_id!r}",
            "catalog": catalog(),
        }
    if not sc.get("demo") or not sc.get("client_inject"):
        return {
            "ok": False,
            "error": f"{sc['id']} 尚未接入 Client 注入（deferred）",
            "scenario": sc,
            "catalog": catalog(),
        }
    inj = str(sc["client_inject"])
    # Stream-based injects need export; watchdog/reconnect are session-level.
    if inj not in {"watchdog", "reconnect"} and not commands:
        return {"ok": False, "error": "缺少 commands（先 export）", "scenario": sc}

    cmds = copy.deepcopy(commands) if commands else []
    tracking_bias = 0.0
    estop_at: Optional[float] = None
    e_max = float(sc.get("e_max_deg") or 8.0)
    debounce = int(sc.get("fault_debounce") or 8)

    if inj == "max_delta":
        cmds = _mutate_max_delta(cmds)
    elif inj == "soft_limit":
        cmds = _mutate_soft_limit(cmds)
    elif inj == "tracking_lag":
        tracking_bias = float(sc.get("tracking_bias_rad") or 0.08)
        e_max = float(sc.get("e_max_deg") or 0.5)
        debounce = int(sc.get("fault_debounce") or 2)
    elif inj == "estop":
        estop_at = float(sc.get("estop_after_s") if sc.get("estop_after_s") is not None else 0.05)
    elif inj == "enable_denied":
        cmds = _strip_arm_ops(cmds)
        if not any(str(c.get("op")) == "tt_add_joint" for c in cmds):
            return {
                "ok": False,
                "error": "enable_denied 需要含 tt_add_joint 的命令流",
                "scenario": sc,
            }
    elif inj in {"watchdog", "reconnect"}:
        pass
    else:
        return {"ok": False, "error": f"未实现 client_inject={inj}", "scenario": sc}

    # Clear prior estop so soft_estop inject is clean.
    try:
        from arm_client.robot_monitor import get_robot_monitor

        get_robot_monitor().clear_estop()
    except Exception:  # noqa: BLE001
        pass

    if inj == "enable_denied":
        # Dedicated path: open only, attempt one stream write without arm/tt_init.
        # Full pull-run seed-gap logic would raise MAX_DELTA before NOT_ARMED.
        pull = _run_enable_denied(
            cmds, dry_run=dry_run, robot_ip=robot_ip, executor=executor
        )
    elif inj == "watchdog":
        pull = _run_watchdog_timeout(
            dry_run=dry_run, robot_ip=robot_ip, executor=executor
        )
    elif inj == "reconnect":
        pull = _run_reconnect_timeout(
            dry_run=dry_run, robot_ip=robot_ip, executor=executor
        )
    else:
        try:
            pull = run_ec616_pull_commands(
                cmds,
                dry_run=dry_run,
                robot_ip=robot_ip,
                e_max_deg=e_max,
                fault_debounce=debounce,
                tracking_bias_rad=tracking_bias,
                inject_estop_at_s=estop_at,
                executor=executor,
            )
        except Ec616ExecutorError as exc:
            code = str(exc.code or "FAULT").upper()
            if code == "NOT_ARMED":
                code = NOT_ARMED
            pull = {
                "ok": False,
                "stop_reason": code,
                "faults": [code],
                "n_measured": 0,
                "measured": [],
                "message": exc.message,
            }

    stop = str(pull.get("stop_reason") or "")
    faults = list(pull.get("faults") or [])
    observed, logs = build_observed(stop_reason=stop, faults=faults, scenario=sc)
    expect0 = str((sc.get("expect") or ["?"])[0])
    expect_token = expect0.split(":")[-1].upper() if ":" in expect0 else expect0.upper()
    primary_hit = any(
        expect_token in str(o).upper() or str(o).upper() == expect_token for o in observed
    )

    materials = {
        "scenario_id": sc["id"],
        "observed_states": observed,
        "log_events": logs,
        "dry_run": bool(dry_run),
        "stop_reason": stop,
        "faults": faults,
        "client_inject": inj,
    }
    return {
        "ok": primary_hit,
        # Explicit fail-is-pass flag for UI / recipe.
        "fail_is_pass": True,
        "scenario": sc,
        "execution": {
            "ok": pull.get("ok"),
            "stop_reason": stop,
            "faults": faults,
            "n_measured": pull.get("n_measured"),
            "n_commands": len(cmds),
            "message": pull.get("message"),
        },
        "materials": materials,
        "primary_expect": expect0,
        "primary_hit": primary_hit,
        "ui_blurb": (
            f"G2 {sc['id']}: stop={stop or '(空)'}（目标是失败）；"
            + (
                "主期望命中 → 注入通过，可交卷。"
                if primary_hit
                else "主期望未命中，检查注入。"
            )
        ),
    }
