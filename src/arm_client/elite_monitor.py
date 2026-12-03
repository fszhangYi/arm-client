"""Elite EC monitor open/close — aligned with hik-sensors ``_elite_monitor``.

Reference: ``sensors/drivers/arm/_elite_monitor.py`` (sensors-dcs / rs-calibration).

EC616 stack (NOT CS66):
  - probe / docs: TCP **54321** + monitor **8056**
  - SDK: ``from elite import EC`` → ``EC(ip=..., auto_connect=True)`` then
    ``monitor_thread_run()`` until ``monitor_info.machinePos`` ready
"""

from __future__ import annotations

import math
import time
from typing import Any, Callable, Optional, Sequence


def machine_pos_ready(robot: Any, *, num_joints: int = 6) -> bool:
    pos = getattr(getattr(robot, "monitor_info", None), "machinePos", None)
    return bool(pos is not None and len(pos) >= num_joints and pos[0] is not None)


def monitor_thread_alive(robot: Any) -> bool:
    th = getattr(robot, "monitor_thread", None)
    if th is None:
        return False
    try:
        return bool(th.is_alive())
    except Exception:  # noqa: BLE001
        return False


def stop_monitor(robot: Any, *, join_timeout_s: float = 2.0) -> None:
    if robot is None:
        return
    try:
        robot.monitor_run_state = False
    except Exception:  # noqa: BLE001
        pass
    try:
        sock = getattr(robot, "sock_monitor", None)
        if sock is not None:
            try:
                sock.close()
            except Exception:  # noqa: BLE001
                pass
    except Exception:  # noqa: BLE001
        pass
    try:
        th = getattr(robot, "monitor_thread", None)
        if th is not None and getattr(th, "is_alive", lambda: False)():
            th.join(timeout=max(0.05, float(join_timeout_s)))
    except Exception:  # noqa: BLE001
        pass


def _floatn(values: Sequence[Any] | None, n: int) -> list[float | None]:
    out: list[float | None] = []
    if not values:
        return [None] * n
    for i in range(n):
        if i >= len(values):
            out.append(None)
            continue
        try:
            x = float(values[i])
            out.append(x if math.isfinite(x) else None)
        except (TypeError, ValueError):
            out.append(None)
    return out


def _first_attr(info: Any, *names: str) -> Any:
    for name in names:
        if info is None:
            return None
        val = getattr(info, name, None)
        if val is not None:
            return val
    return None


_TORQUE_FIELD_NAMES = (
    "joint_torque",
    "jointTorque",
    "motorTorque",
    "torque",
    "jointTorques",
)


def probe_torque_fields(robot: Any, *, num_joints: int = 6) -> dict[str, Any]:
    """Inspect ``monitor_info`` for torque-related attributes (G11 preflight)."""
    info = getattr(robot, "monitor_info", None)
    fields: dict[str, Any] = {}
    present: list[str] = []
    if info is not None:
        for name in _TORQUE_FIELD_NAMES:
            if hasattr(info, name):
                raw = getattr(info, name, None)
                preview = _floatn(raw, num_joints)
                fields[name] = {
                    "present": True,
                    "is_none": raw is None,
                    "preview": preview,
                }
                if raw is not None:
                    present.append(name)
            else:
                fields[name] = {"present": False, "is_none": True, "preview": None}

    snap = read_monitor_snapshot(robot, num_joints=num_joints)
    tau = snap.get("tau") or []
    tau_vals = [float(x) for x in tau if x is not None]
    non_zero = any(abs(x) > 1e-9 for x in tau_vals)
    usable = bool(present) and bool(tau_vals) and non_zero
    return {
        "ok": True,
        "monitor_info": info is not None,
        "fields": fields,
        "present_fields": present,
        "tau": tau,
        "tau_unit": snap.get("tau_unit"),
        "q_rad": snap.get("q_rad"),
        "usable": usable,
        "all_zero": bool(tau_vals) and not non_zero,
        "message": (
            "力矩可用：已读到非零 τ（" + ",".join(present) + "）"
            if usable
            else (
                "已找到力矩字段但当前全为 0（静止时也可能为 0；可轻推/运动后再测）"
                if present and (not tau_vals or not non_zero)
                else (
                    "monitor_info 无 jointTorque/torque 等字段，G11 真机辨识不可用"
                    if info is not None
                    else "monitor_info 不可用，请先连接并确认 8056 监视线程"
                )
            )
        ),
    }


def infer_tau_unit(
    tau: Sequence[Any] | None,
    *,
    declared: str = "nm",
) -> str:
    """Confirm nm vs permille from sample magnitudes.

    Elite ``torque`` is typically integer permille (~±30…±1000). True Nm for
    a 6‑axis lab arm rarely sits as large near-integers across all joints.
    """
    decl = str(declared or "nm").lower().strip()
    if decl in ("permille", "milli", "mnm"):
        return "permille"
    vals: list[float] = []
    for x in tau or []:
        try:
            if x is None:
                continue
            v = float(x)
        except (TypeError, ValueError):
            continue
        if math.isfinite(v):
            vals.append(v)
    if len(vals) < 2:
        return "nm" if decl not in ("permille", "milli", "mnm") else "permille"
    abs_vals = [abs(v) for v in vals]
    peak = max(abs_vals)
    # Near-integer staircase + large magnitude → permille (matches G11 live logs).
    near_int = sum(1 for v in vals if abs(v - round(v)) < 1e-6) / len(vals)
    if peak >= 20.0 and near_int >= 0.7:
        return "permille"
    if peak >= 80.0:
        return "permille"
    return "nm" if decl not in ("permille", "milli", "mnm") else decl


def read_monitor_snapshot(robot: Any, *, num_joints: int = 6) -> dict[str, Any]:
    """Read q, qd, tau from ``elite.EC`` monitor_info (degrees / permille where noted)."""
    info = getattr(robot, "monitor_info", None)
    pos = _first_attr(info, "machinePos", "machine_pos", "joint_pos")
    q_deg = _floatn(pos, num_joints)
    q_rad = [
        math.radians(x) if x is not None else None for x in q_deg  # type: ignore[arg-type]
    ]

    speed_raw = _first_attr(
        info,
        "joint_speed",
        "jointSpeed",
        "actual_joint_speeds",
        "joint_speeds",
        "motorSpeed",
    )
    qd_deg_s = _floatn(speed_raw, num_joints)
    qd_rad_s: list[float | None] = [
        math.radians(x) if x is not None else None for x in qd_deg_s  # type: ignore[arg-type]
    ]

    tau_raw = _first_attr(info, *_TORQUE_FIELD_NAMES)
    if tau_raw is None and info is not None:
        tau_raw = getattr(info, "torque", None)

    tau: list[float | None] = _floatn(tau_raw, num_joints)
    # Field-name hint first, then override by magnitude (Elite often mislabels).
    tau_unit = "nm"
    if tau_raw is not None and info is not None:
        if getattr(info, "torque", None) is not None and getattr(
            info, "jointTorque", None
        ) is None and getattr(info, "joint_torque", None) is None:
            tau_unit = "permille"
        elif getattr(info, "jointTorque", None) is not None or getattr(
            info, "joint_torque", None
        ) is not None:
            tau_unit = "nm"
    tau_unit = infer_tau_unit(tau, declared=tau_unit)

    return {
        "q_rad": q_rad,
        "qd_rad_s": qd_rad_s,
        "tau": tau,
        "tau_unit": tau_unit,
        "q_deg": q_deg,
        "qd_deg_s": qd_deg_s,
        "ts": time.time(),
    }


def open_ec_with_monitor(
    *,
    robot_ip: str,
    num_joints: int = 6,
    monitor_wait_s: float = 10.0,
    monitor_retries: int = 3,
    monitor_retry_backoff_s: float = 1.0,
    post_close_cooldown_s: float = 0.3,
    sensor_id: str = "ec616",
    log: Optional[Callable[[str], None]] = None,
) -> Any:
    """Create ``EC``, start monitor, wait for ``machinePos``; retry on handshake death.

    ``elite.EC.connect_ETController`` may call ``quit()`` on TCP refusal — callers
    should catch ``SystemExit`` (same as rs-calibration EliteArmAdapter).
    """
    from elite import EC  # type: ignore

    retries = max(1, int(monitor_retries))
    wait_s = max(0.5, float(monitor_wait_s))
    backoff = max(0.0, float(monitor_retry_backoff_s))
    _log = log or (lambda _m: None)

    last_err: str | None = None
    for attempt in range(1, retries + 1):
        robot: Any = None
        try:
            _log(
                f"[elite-monitor] {sensor_id} connect attempt {attempt}/{retries} "
                f"ip={robot_ip}"
            )
            robot = EC(ip=robot_ip, auto_connect=True)
            if not getattr(robot, "connect_state", True):
                raise RuntimeError(f"elite.EC connect_state=False (ip={robot_ip})")
            if not hasattr(robot, "monitor_thread_run"):
                raise RuntimeError("elite.EC missing monitor_thread_run")
            robot.monitor_thread_run()

            deadline = time.perf_counter() + wait_s
            while time.perf_counter() < deadline:
                if machine_pos_ready(robot, num_joints=num_joints):
                    _log(
                        f"[elite-monitor] {sensor_id} machinePos ready "
                        f"(attempt {attempt})"
                    )
                    return robot
                if not monitor_thread_alive(robot):
                    raise RuntimeError(
                        "8056 monitor thread died during handshake "
                        "(short/empty MessageSize recv after reconnect/idle)"
                    )
                time.sleep(0.05)

            raise TimeoutError(
                f"monitor_info.machinePos not ready within {wait_s}s (ip={robot_ip})"
            )
        except SystemExit as e:
            # elirobots BaseEC.connect_ETController calls quit() on refuse
            last_err = f"SystemExit from elite connect (controller refused TCP): {e}"
            _log(f"[elite-monitor] {sensor_id} attempt {attempt} failed: {last_err}")
            stop_monitor(robot)
            if attempt >= retries:
                break
            if backoff > 0:
                time.sleep(backoff)
        except Exception as e:  # noqa: BLE001
            last_err = str(e)
            _log(f"[elite-monitor] {sensor_id} attempt {attempt} failed: {last_err}")
            stop_monitor(robot)
            if attempt >= retries:
                break
            if backoff > 0:
                time.sleep(backoff)

    raise TimeoutError(
        f"{sensor_id}: Elite monitor handshake failed after {retries} attempt(s) "
        f"(ip={robot_ip}): {last_err or 'unknown'}. "
        f"Check IP; EC616 expects TCP 54321 + monitor 8056; avoid dual clients."
    )


def close_ec_monitor(
    robot: Any,
    *,
    join_timeout_s: float = 2.0,
    post_close_cooldown_s: float = 0.3,
) -> None:
    stop_monitor(robot, join_timeout_s=join_timeout_s)
    cool = max(0.0, float(post_close_cooldown_s))
    if cool > 0:
        time.sleep(cool)