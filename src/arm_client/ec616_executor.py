"""Elite EC616 pull-mode executor (elirobots → elite.EC).

R1: open = connect + monitor; arm() enables TT; writes require armed.
R2: SafetyGate — phase, soft limits, max_delta, online tracking, watchdog, estop.
Server never connects — this module runs in arm-client.
"""

from __future__ import annotations

import math
import socket
import threading
import time
from typing import Any, Optional, Sequence

from arm_client.ec616_safety import (
    CMD_TIMEOUT,
    ESTOP,
    FB_LOST,
    MAX_DELTA,
    NOT_ARMED,
    SDK_MISSING,
    SOFT_LIMIT,
    TRACKING_LAG,
    UNREACHABLE,
    Ec616SafetyGate,
    SafetyConfig,
    SafetyFault,
)


class Ec616ExecutorError(RuntimeError):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code
        self.message = message


def _finite6(values: Sequence[Any]) -> list[float]:
    out: list[float] = []
    for i in range(6):
        try:
            x = float(values[i]) if i < len(values) else 0.0
        except (TypeError, ValueError, IndexError):
            x = 0.0
        if not math.isfinite(x):
            raise Ec616ExecutorError("invalid_joint", f"joint[{i}] not finite")
        out.append(x)
    return out


def probe_tcp(host: str, port: int, timeout: float = 0.4) -> bool:
    try:
        with socket.create_connection((host, int(port)), timeout=timeout):
            return True
    except OSError:
        return False


# Elite EC: SDK command = 8055; some labs/docs also mention 54321.
EC616_CMD_PORTS = (8055, 54321)
EC616_MONITOR_PORT = 8056


def probe_ec616_command(
    host: str, preferred_port: Optional[int] = None, timeout: float = 1.0
) -> Optional[int]:
    """Return an open EC command TCP port, or None."""
    order: list[int] = []
    if preferred_port:
        order.append(int(preferred_port))
    for p in EC616_CMD_PORTS:
        if p not in order:
            order.append(p)
    for p in order:
        if probe_tcp(host, p, timeout=timeout):
            return p
    return None


def _map_safety(exc: SafetyFault) -> Ec616ExecutorError:
    return Ec616ExecutorError(exc.code.lower(), exc.message)


def _normalize_tt_t_s(tt_t: Any) -> float:
    """Normalize cycle time to seconds in [0.002, 0.100].

    Accepts seconds (0.008) or legacy/export milliseconds (8).
    """
    try:
        v = float(tt_t)
    except (TypeError, ValueError):
        v = 0.008
    if not math.isfinite(v) or v <= 0:
        v = 0.008
    # Heuristic: values >= 1 are almost certainly milliseconds.
    if v >= 1.0:
        v = v / 1000.0
    return min(0.100, max(0.002, v))


def _tt_t_ms(tt_t_s: float) -> int:
    """Elite TT_init ``t`` is sampling period in milliseconds (2~100)."""
    ms = int(round(float(tt_t_s) * 1000.0))
    return min(100, max(2, ms))


def _call_robot(fn: Any, *args: Any, what: str = "robot_cmd", **kwargs: Any) -> Any:
    """Call elite SDK; map SystemExit(quit) from broken send_CMD into executor error."""
    try:
        return fn(*args, **kwargs)
    except SystemExit as exc:
        raise Ec616ExecutorError(
            "sdk_quit",
            f"elite SDK 在 {what} 时调用了 quit()（常见于 stop/TT 回报非 JSON）: {exc}",
        ) from exc
    except Ec616ExecutorError:
        raise
    except Exception as exc:  # noqa: BLE001
        raise Ec616ExecutorError("sdk_error", f"{what}: {exc}") from exc


class Ec616TtExecutor:
    """Execute ec616_tt command dialect; dry_run needs no SDK."""

    def __init__(
        self,
        *,
        robot_ip: str = "",
        # Elite EC SDK command socket is 8055 (elite._baseec.connect_ETController).
        # sensors YAML historically listed 54321 for probe; accept either.
        robot_tcp_port: int = 8055,
        monitor_port: int = 8056,
        tt_t: float = 0.008,
        max_delta_deg: float = 2.0,
        response_enable: int = 0,
        dry_run: bool = True,
        e_max_deg: float = 3.0,
        fault_debounce: int = 3,
        monitor_stale_s: float = 0.5,
        q_min: Optional[Sequence[float]] = None,
        q_max: Optional[Sequence[float]] = None,
        safety: Optional[Ec616SafetyGate] = None,
    ) -> None:
        self.robot_ip = str(robot_ip)
        self.robot_tcp_port = int(robot_tcp_port)
        self.monitor_port = int(monitor_port)
        # Internally store cycle time in seconds; Elite TT_init wants milliseconds.
        self.tt_t = _normalize_tt_t_s(tt_t)
        self.max_delta_deg = max(0.05, float(max_delta_deg))
        self.response_enable = int(response_enable)
        self.dry_run = bool(dry_run)
        self._robot: Any = None
        self._opened = False
        self._armed = False
        self._lock = threading.RLock()
        self._last_cmd_rad: Optional[list[float]] = None
        cfg = SafetyConfig(
            max_delta_deg=self.max_delta_deg,
            e_max_deg=float(e_max_deg),
            fault_debounce=int(fault_debounce),
            monitor_stale_s=float(monitor_stale_s),
        )
        if q_min is not None:
            cfg.q_min = [float(x) for x in list(q_min)[:6]]
        if q_max is not None:
            cfg.q_max = [float(x) for x in list(q_max)[:6]]
        self.safety = safety or Ec616SafetyGate(cfg)

    @property
    def armed(self) -> bool:
        return self._armed

    @property
    def phase(self) -> str:
        return self.safety.phase

    def soft_estop(self, message: str = "software estop") -> dict[str, Any]:
        with self._lock:
            self.safety.request_estop(message)
            try:
                self.disarm(stop=True)
            except Exception:  # noqa: BLE001
                pass
            return {
                "ok": True,
                "stop_reason": ESTOP,
                "phase": self.safety.phase,
                "safety": self.safety.snapshot(),
            }

    def probe(self) -> dict[str, Any]:
        tcp_ok = (
            bool(self.robot_ip)
            and probe_tcp(self.robot_ip, self.robot_tcp_port)
        )
        sdk = False
        sdk_err = None
        try:
            from elite import EC  # noqa: F401

            sdk = True
        except Exception as exc:  # noqa: BLE001
            sdk_err = str(exc)
        return {
            "ok": bool(self.dry_run or (tcp_ok and sdk)),
            "dry_run": self.dry_run,
            "robot_ip": self.robot_ip,
            "robot_tcp_port": self.robot_tcp_port,
            "monitor_port": self.monitor_port,
            "tcp_open": tcp_ok,
            "elirobots": sdk,
            "elirobots_error": sdk_err,
            "phase": self.safety.phase,
        }

    def open(self) -> dict[str, Any]:
        with self._lock:
            if self._opened:
                return {"ok": True, "opened": True, "dry_run": self.dry_run, "phase": self.phase}
            if self.dry_run:
                self._opened = True
                self._last_cmd_rad = None
                self.safety.on_open()
                return {"ok": True, "opened": True, "dry_run": True, "phase": self.phase}
            # sensors/rs-calibration path: EC(auto_connect) + monitor until machinePos.
            # Command TCP is Elite SDK 8055 (also accept 54321 if lab uses that).
            cmd_port = probe_ec616_command(
                self.robot_ip, preferred_port=self.robot_tcp_port, timeout=1.0
            )
            if cmd_port is None:
                raise Ec616ExecutorError(
                    UNREACHABLE.lower(),
                    f"TCP {self.robot_ip} 命令口不可达（试过 8055/54321；监视应为 8056）",
                )
            self.robot_tcp_port = int(cmd_port)
            try:
                from arm_client.elite_monitor import open_ec_with_monitor

                robot = open_ec_with_monitor(
                    robot_ip=self.robot_ip,
                    num_joints=6,
                    sensor_id="ec616",
                )
            except ImportError as exc:
                raise Ec616ExecutorError(
                    SDK_MISSING.lower(),
                    f"elirobots/elite.EC unavailable: {exc}",
                ) from exc
            except SystemExit as exc:
                raise Ec616ExecutorError(
                    UNREACHABLE.lower(),
                    f"控制器拒绝连接 {self.robot_ip}:{self.robot_tcp_port} "
                    f"(elite connect 调用了 quit；检查 IP/电源/网线)",
                ) from exc
            except Exception as exc:  # noqa: BLE001
                raise Ec616ExecutorError("connect_failed", str(exc)) from exc
            self._robot = robot
            self._opened = True
            self.safety.on_open()
            try:
                self._last_cmd_rad = self._read_joints_rad_unlocked()
            except Exception:  # noqa: BLE001
                self._last_cmd_rad = [0.0] * 6
            return {"ok": True, "opened": True, "dry_run": False, "phase": self.phase}

    def arm(self) -> dict[str, Any]:
        with self._lock:
            if not self._opened:
                raise Ec616ExecutorError("not_open", "call open() before arm()")
            try:
                self.safety.on_arm()
            except SafetyFault as exc:
                raise _map_safety(exc) from exc
            if self.dry_run:
                self._armed = True
                return {
                    "ok": True,
                    "armed": True,
                    "dry_run": True,
                    "tt_t": self.tt_t,
                    "phase": self.phase,
                }
            robot = self._robot
            if robot is None:
                raise Ec616ExecutorError("not_connected", "robot missing")
            try:
                state = getattr(getattr(robot, "state", None), "name", None) or str(
                    getattr(robot, "state", "")
                )
                if "PLAY" in str(state).upper() and hasattr(robot, "stop"):
                    _call_robot(robot.stop, what="stop")
                if hasattr(robot, "robot_servo_on"):
                    _call_robot(robot.robot_servo_on, what="robot_servo_on")
                if hasattr(robot, "set_servo_status"):
                    _call_robot(robot.set_servo_status, 1, what="set_servo_status")
                if hasattr(robot, "TT_init"):
                    t_ms = _tt_t_ms(self.tt_t)
                    ok = _call_robot(
                        robot.TT_init,
                        t=t_ms,
                        response_enable=self.response_enable,
                        what="TT_init",
                    )
                    if ok is False:
                        raise Ec616ExecutorError(
                            "tt_init",
                            f"TT_init 失败（t={t_ms}ms，Elite 要求 2~100ms）",
                        )
                self._armed = True
                try:
                    self._last_cmd_rad = self._read_joints_rad_unlocked()
                except Exception:  # noqa: BLE001
                    pass
                return {
                    "ok": True,
                    "armed": True,
                    "dry_run": False,
                    "tt_t": self.tt_t,
                    "tt_t_ms": _tt_t_ms(self.tt_t),
                    "phase": self.phase,
                }
            except Ec616ExecutorError:
                self._armed = False
                raise
            except SystemExit as exc:
                self._armed = False
                raise Ec616ExecutorError(
                    "sdk_quit", f"elite SDK quit during arm: {exc}"
                ) from exc
            except Exception as exc:  # noqa: BLE001
                self._armed = False
                raise Ec616ExecutorError("arm_failed", str(exc)) from exc

    def disarm(self, *, stop: bool = True) -> dict[str, Any]:
        with self._lock:
            err = None
            if not self.dry_run and self._robot is not None and stop:
                try:
                    if hasattr(self._robot, "stop"):
                        _call_robot(self._robot.stop, what="stop")
                except (Ec616ExecutorError, SystemExit, Exception) as exc:  # noqa: BLE001
                    err = str(exc)
            self._armed = False
            self.safety.on_disarm_or_stop()
            out = {
                "ok": err is None,
                "armed": False,
                "stopped": bool(stop),
                "phase": self.phase,
            }
            if err:
                out["error"] = err
            return out

    def close(self) -> None:
        with self._lock:
            try:
                self.disarm(stop=True)
            except (Ec616ExecutorError, SystemExit, Exception):  # noqa: BLE001
                pass
            if not self.dry_run and self._robot is not None:
                try:
                    from arm_client.elite_monitor import close_ec_monitor

                    close_ec_monitor(self._robot)
                except (SystemExit, Exception):  # noqa: BLE001
                    pass
                try:
                    if hasattr(self._robot, "disconnect_ETController"):
                        _call_robot(
                            self._robot.disconnect_ETController,
                            what="disconnect_ETController",
                        )
                    elif hasattr(self._robot, "disconnect_from_robot"):
                        _call_robot(
                            self._robot.disconnect_from_robot,
                            what="disconnect_from_robot",
                        )
                except (Ec616ExecutorError, SystemExit, Exception):  # noqa: BLE001
                    pass
            self._robot = None
            self._opened = False
            self._armed = False
            self.safety.on_close()

    def _read_joints_rad_unlocked(self) -> list[float]:
        if self.dry_run or self._robot is None:
            self.safety.touch_monitor()
            return list(self._last_cmd_rad or [0.0] * 6)
        pos = getattr(getattr(self._robot, "monitor_info", None), "machinePos", None)
        if pos is None or len(pos) < 6:
            raise Ec616ExecutorError(FB_LOST.lower(), "monitor_info.machinePos unavailable")
        deg = _finite6(pos)
        self.safety.touch_monitor()
        return [math.radians(x) for x in deg]

    def read_joints_rad(self) -> list[float]:
        with self._lock:
            # Read machinePos first (also touch_monitor). Do NOT pre-check stale:
            # joint poll / Arm / pull-run share the same lock — a pre-check trips
            # false "monitor stale" while the 8056 thread is still healthy.
            try:
                return self._read_joints_rad_unlocked()
            except Ec616ExecutorError:
                if self._opened and not self.dry_run:
                    try:
                        self.safety.check_monitor_fresh(require=True)
                    except SafetyFault as exc:
                        raise _map_safety(exc) from None
                raise
            except Exception as exc:  # noqa: BLE001
                raise Ec616ExecutorError(FB_LOST.lower(), str(exc)) from exc

    def write_joints_rad(self, q_rad: Sequence[float]) -> dict[str, Any]:
        q = _finite6(q_rad)
        with self._lock:
            try:
                self.safety.check_session_timeout()
                self.safety.on_stream_write()
                self.safety.check_soft_limits(q)
            except SafetyFault as exc:
                self._armed = False
                try:
                    self.disarm(stop=True)
                except Exception:  # noqa: BLE001
                    pass
                raise _map_safety(exc) from exc
            if not self._armed:
                raise Ec616ExecutorError(NOT_ARMED.lower(), "arm not armed; call arm() first")
            # First stream point: seed from *measured* pose so max_delta protects
            # against a blind jump to a remote trajectory head.
            if self._last_cmd_rad is None and not self.dry_run and self._robot is not None:
                try:
                    self._last_cmd_rad = self._read_joints_rad_unlocked()
                except Exception:  # noqa: BLE001
                    self._last_cmd_rad = list(q)
            if self._last_cmd_rad is None:
                self._last_cmd_rad = list(q)
                if self.dry_run:
                    return {
                        "ok": True,
                        "dry_run": True,
                        "joints_rad": q,
                        "seeded": True,
                        "phase": self.phase,
                    }
            try:
                self.safety.check_max_delta(q, self._last_cmd_rad)
            except SafetyFault as exc:
                self._armed = False
                try:
                    self.disarm(stop=True)
                except Exception:  # noqa: BLE001
                    pass
                raise _map_safety(exc) from exc
            if self.dry_run:
                self._last_cmd_rad = q
                return {"ok": True, "dry_run": True, "joints_rad": q, "phase": self.phase}
            if self._robot is None or not hasattr(self._robot, "TT_add_joint"):
                raise Ec616ExecutorError("no_tt", "elite.EC missing TT_add_joint")
            deg = [math.degrees(x) for x in q]
            ok = _call_robot(self._robot.TT_add_joint, deg, what="TT_add_joint")
            if ok is False:
                raise Ec616ExecutorError(
                    "tt_add",
                    "TT_add_joint 失败（透传未就绪：请确认 Arm/TT_init 已成功）",
                )
            self._last_cmd_rad = q
            return {"ok": True, "dry_run": False, "joints_deg": deg, "phase": self.phase}


def run_ec616_pull_commands(
    commands: Sequence[dict[str, Any]],
    *,
    dry_run: bool = True,
    sample_hz: float = 50.0,
    robot_ip: Optional[str] = None,
    robot_tcp_port: Optional[int] = None,
    monitor_port: Optional[int] = None,
    tt_t: Optional[float] = None,
    max_delta_deg: Optional[float] = None,
    e_max_deg: float = 3.0,
    fault_debounce: int = 3,
    monitor_stale_s: float = 0.5,
    soft_estop_check: Optional[Any] = None,
    tracking_bias_rad: float = 0.0,
    inject_estop_at_s: Optional[float] = None,
    tt_overrun_s: Optional[float] = None,
    tt_lead_samples: float = 6.0,
    executor: Optional[Ec616TtExecutor] = None,
    sample_dynamics: bool = False,
    dynamics_include_gravity: bool = True,
) -> dict[str, Any]:
    """Execute exported EC dialect commands; return measured frames for analyze.

    R4 inject hooks (dry_run / software HIL):
      tracking_bias_rad — add to measured q before tracking check (→ TRACKING_LAG)
      inject_estop_at_s — wall-clock soft estop after N seconds of the pull loop

    TT pacing:
      tt_overrun_s — abort if wall clock lags planned t by more than this
        (default max(2.0, 250·tt_t)); prevents burst-dump to goal
      tt_lead_samples — keep this many TT cycles ahead in the servo buffer

    G11:
      sample_dynamics — while streaming, also collect {q,qd,τ} for identify
        (passive monitor read; does not change TT commands)
      dynamics_include_gravity — dry_run 合成 τ 时是否含 g_sin/g_cos

    Pass ``executor`` to reuse an already-open RobotMonitor session (Elite often
    rejects a second EC connection). Borrowed executors are not closed.
    """
    borrowed = executor is not None
    ip = ""
    # Elite SDK command 8055; optional override. Monitor 8056.
    tcp = 8055 if robot_tcp_port is None else int(robot_tcp_port)
    mon = 8056 if monitor_port is None else int(monitor_port)
    period = 0.008 if tt_t is None else _normalize_tt_t_s(tt_t)
    max_d = 2.0 if max_delta_deg is None else float(max_delta_deg)
    lead_n = max(0.0, float(tt_lead_samples))
    if tt_overrun_s is None:
        overrun_lim = max(2.0, 250.0 * period)
    else:
        overrun_lim = max(float(period), float(tt_overrun_s))
    resp = 0
    duration_hint = 0.0
    for c in commands:
        op = str(c.get("op") or "")
        if op == "connect_ec":
            if c.get("robot_ip"):
                ip = str(c["robot_ip"]).strip()
            if c.get("robot_tcp_port") is not None:
                tcp = int(c["robot_tcp_port"])
            if c.get("monitor_port") is not None:
                mon = int(c["monitor_port"])
        if op == "tt_init":
            if c.get("tt_t") is not None:
                period = _normalize_tt_t_s(c["tt_t"])
            if c.get("response_enable") is not None:
                resp = int(c["response_enable"])
        if op == "tt_add_joint":
            if c.get("max_delta_deg") is not None:
                max_d = float(c["max_delta_deg"])
            if c.get("tt_t") is not None:
                period = _normalize_tt_t_s(c["tt_t"])
            if c.get("t") is not None:
                try:
                    duration_hint = max(duration_hint, float(c["t"]))
                except (TypeError, ValueError):
                    pass
    if robot_ip is not None and str(robot_ip).strip():
        ip = str(robot_ip).strip()

    if borrowed:
        assert executor is not None
        ex = executor
        dry_run = bool(ex.dry_run)
        ip = ip or str(ex.robot_ip or "")
        tcp = int(ex.robot_tcp_port)
        mon = int(ex.monitor_port)
        # Keep export/default cycle time on the reused session (seconds).
        ex.tt_t = period
        max_d = float(ex.max_delta_deg)
        safety = ex.safety
        safety.cfg.max_delta_deg = max_d
        safety.cfg.e_max_deg = float(e_max_deg)
        safety.cfg.fault_debounce = int(fault_debounce)
        safety.cfg.monitor_stale_s = float(monitor_stale_s)
        safety.reset_session(duration_s=duration_hint)
        # reset_session → IDLE; connection already open so re-enter OPEN
        # (otherwise arm() fails with "cannot arm from phase=IDLE").
        if ex._opened:
            safety.on_open()
        # UI Arm sets ex._armed but reset_session wiped phase→OPEN. If we skip
        # re-TT_init later, writes hit on_stream_write → NOT_ARMED. Restore phase.
        if ex._opened and bool(ex.armed):
            try:
                safety.on_arm()
                safety.begin_tracking_grace(0.15)
            except SafetyFault:
                # Leave phase OPEN; command-stream arm()/tt_init will retry.
                pass
        # Reseed delta gate from live pose each pull (avoids stale last_cmd).
        if ex._opened and not dry_run:
            try:
                ex._last_cmd_rad = list(ex.read_joints_rad())
            except Exception:  # noqa: BLE001
                pass
        if not dry_run and not ip:
            raise Ec616ExecutorError(
                "config",
                "真机执行需要已连接的机械臂会话（或填写 robot_ip）",
            )
    else:
        if not dry_run and not ip:
            raise Ec616ExecutorError(
                "config",
                "真机执行需要 robot_ip（功能组合填写，或 export connect_ec 写入）",
            )

        safety = Ec616SafetyGate(
            SafetyConfig(
                max_delta_deg=max_d,
                e_max_deg=float(e_max_deg),
                fault_debounce=int(fault_debounce),
                monitor_stale_s=float(monitor_stale_s),
            )
        )
        safety.reset_session(duration_s=duration_hint)

        ex = Ec616TtExecutor(
            robot_ip=ip,
            robot_tcp_port=tcp,
            monitor_port=mon,
            tt_t=period,
            max_delta_deg=max_d,
            response_enable=resp,
            dry_run=dry_run,
            e_max_deg=e_max_deg,
            fault_debounce=fault_debounce,
            monitor_stale_s=monitor_stale_s,
            safety=safety,
        )
    measured: list[dict[str, Any]] = []
    dynamics_rows: list[dict[str, Any]] = []
    dynamics_tau_unit = "nm"
    want_dyn = bool(sample_dynamics)
    faults: list[str] = []
    t0 = time.perf_counter()
    sample_dt = 1.0 / max(1.0, float(sample_hz))
    next_sample = 0.0
    stop_reason = "DONE"

    bias = float(tracking_bias_rad or 0.0)
    estop_at = (
        float(inject_estop_at_s)
        if inject_estop_at_s is not None and float(inject_estop_at_s) >= 0
        else None
    )

    def _poll_external_estop() -> None:
        now = time.perf_counter() - t0
        if estop_at is not None and now >= estop_at:
            raise safety.trip(ESTOP, f"injected soft estop at t>={estop_at:g}s")
        if soft_estop_check is None:
            return
        try:
            if soft_estop_check():
                raise safety.trip(ESTOP, "external soft estop")
        except SafetyFault:
            raise
        except Exception:  # noqa: BLE001
            return

    def _sample(t_nom: float, q_cmd: Optional[Sequence[float]] = None) -> None:
        nonlocal next_sample, stop_reason, dynamics_tau_unit
        now = time.perf_counter() - t0
        if now + 1e-9 < next_sample:
            return
        try:
            safety.check_session_timeout()
            _poll_external_estop()
            q = list(ex.read_joints_rad())
            if bias:
                q = [float(x) + bias for x in q]
        except SafetyFault as exc:
            faults.append(exc.code)
            stop_reason = exc.code
            raise
        except Ec616ExecutorError as exc:
            faults.append(exc.code.upper())
            stop_reason = exc.code.upper() if exc.code else FB_LOST
            raise
        except Exception as exc:  # noqa: BLE001
            faults.append(f"sample:{exc}")
            return
        frame = {
            "t": round(now, 4),
            "t_nom_followed": round(float(t_nom), 4),
            "q_rad": [round(x, 6) for x in q],
        }
        measured.append(frame)
        if want_dyn:
            dyn: dict[str, Any] = {
                "t": float(frame["t"]),
                "q": [float(x) for x in q],
                "q_cmd": (
                    [float(x) for x in q_cmd] if q_cmd is not None else None
                ),
                "qd": None,
                "tau": None,
            }
            if not dry_run and getattr(ex, "_robot", None) is not None:
                try:
                    from arm_client.elite_monitor import read_monitor_snapshot

                    snap = read_monitor_snapshot(ex._robot, num_joints=len(q))  # noqa: SLF001
                    dynamics_tau_unit = str(snap.get("tau_unit") or dynamics_tau_unit)
                    qd_raw = snap.get("qd_rad_s") or []
                    if any(x is not None for x in qd_raw):
                        dyn["qd"] = [
                            float(x) if x is not None else 0.0
                            for x in qd_raw[: len(q)]
                        ]
                    tau_raw = snap.get("tau") or []
                    if any(x is not None for x in tau_raw):
                        dyn["tau"] = [
                            float(x) if x is not None else 0.0
                            for x in tau_raw[: len(q)]
                        ]
                except Exception:  # noqa: BLE001
                    pass
            dynamics_rows.append(dyn)
        next_sample = now + sample_dt
        if q_cmd is not None:
            try:
                safety.observe_tracking(q, q_cmd)
            except SafetyFault as exc:
                faults.append(exc.code)
                stop_reason = exc.code
                raise

    try:
        probe = ex.probe()
        if not dry_run and not probe.get("elirobots"):
            raise Ec616ExecutorError(
                SDK_MISSING.lower(),
                probe.get("elirobots_error") or "elirobots missing",
            )
        ex.open()
        _sample(0.0)
        # Absolute TT schedule: sleep-to-deadline prevents flooding the servo
        # buffer (overflow → robot often jumps straight to the latest / goal).
        stream_wall0: Optional[float] = None
        stream_t0_nom: Optional[float] = None
        last_write_wall: Optional[float] = None
        tt_index = 0
        for c in commands:
            _poll_external_estop()
            safety.check_session_timeout()
            op = str(c.get("op") or "")
            if op in {"connect_ec"}:
                continue
            if op == "arm":
                # Already armed from UI: skip re-TT_init (clearing buff causes lag),
                # but keep safety phase ARMED after reset_session.
                if not ex.armed:
                    ex.arm()
                else:
                    try:
                        if safety.phase not in {"ARMED", "STREAMING"}:
                            safety.on_arm()
                    except SafetyFault as exc:
                        faults.append(exc.code)
                        stop_reason = exc.code
                        break
                    safety.begin_tracking_grace(0.15)
                _sample(float(c.get("t") or 0.0))
                continue
            if op == "tt_init":
                if not ex.armed:
                    ex.arm()
                else:
                    try:
                        if safety.phase not in {"ARMED", "STREAMING"}:
                            safety.on_arm()
                    except SafetyFault as exc:
                        faults.append(exc.code)
                        stop_reason = exc.code
                        break
                    safety.begin_tracking_grace(0.15)
                continue
            if op == "tt_add_joint":
                q = c.get("joints_rad")
                if q is None and c.get("joints_deg") is not None:
                    q = [math.radians(float(x)) for x in c["joints_deg"]]
                if q is None:
                    continue
                t_nom = float(c.get("t") or 0.0)
                if stream_wall0 is None:
                    # Hold current pose one cycle so TT buffer is not empty→goal.
                    try:
                        q_now = ex.read_joints_rad()
                        # Refuse a blind jump from live pose → traj head (common
                        # after first run left the arm at goal; same export reused).
                        seed_peak = max(
                            abs(float(q[i]) - float(q_now[i])) for i in range(6)
                        )
                        if seed_peak > math.radians(max_d) + 1e-9:
                            if dry_run:
                                # Software HIL has no live pose — snap virtual
                                # arm to traj head so inject demos are usable.
                                with ex._lock:
                                    ex._last_cmd_rad = list(q)
                                    q_now = list(q)
                            else:
                                raise Ec616ExecutorError(
                                    MAX_DELTA.lower(),
                                    (
                                        f"轨迹起点与当前位姿差 "
                                        f"{math.degrees(seed_peak):.2f}° > "
                                        f"max_delta={max_d}°。"
                                        "上次执行后臂多在终点；请用侧栏「同步起点」"
                                        "后重新规划并导出，或先回到规划起点再执行。"
                                    ),
                                )
                        ex.write_joints_rad(q_now)
                        last_write_wall = time.perf_counter()
                        # Accel ramp + monitor lag need longer grace than one TT tick.
                        safety.begin_tracking_grace(0.5)
                        time.sleep(max(period, 0.008))
                    except (Ec616ExecutorError, SafetyFault) as exc:
                        faults.append(getattr(exc, "code", type(exc).__name__))
                        stop_reason = str(
                            getattr(exc, "code", "FAULT")
                        ).upper()
                        break
                    # Clock starts after hold — avoid false TT_OVERRUN on point 0.
                    stream_wall0 = time.perf_counter()
                    stream_t0_nom = t_nom
                # Keep ~LEAD samples ahead of wall-clock so Elite TT buffer
                # never underruns (underrun → jerk/bang + TRACKING_LAG).
                # Still enforce ≥0.95·tt_t between writes to avoid overflow dump.
                lead = lead_n * period
                if stream_t0_nom is not None and t_nom >= stream_t0_nom:
                    elapsed_nom = t_nom - stream_t0_nom
                else:
                    elapsed_nom = tt_index * period
                deadline = stream_wall0 + max(0.0, elapsed_nom - lead)
                now = time.perf_counter()
                min_gap = 0.95 * period
                gap_wait = 0.0
                if last_write_wall is not None:
                    gap_wait = min_gap - (now - last_write_wall)
                wait = max(deadline - now, gap_wait, 0.0)
                if wait > 0:
                    time.sleep(wait)
                # Behind the *consumer* schedule (not the lead schedule).
                # Windows TT_add + joint read often > tt_t (8ms); mild lag is
                # normal. Abort only past tt_overrun_s (burst-dump risk).
                behind = time.perf_counter() - (stream_wall0 + elapsed_nom)
                if behind > overrun_lim:
                    stop_reason = "TT_OVERRUN"
                    faults.append(
                        f"tt_overrun behind={behind:.3f}s > limit={overrun_lim:.3f}s "
                        f"(risk of buffer dump→goal)"
                    )
                    break
                # Mild lag: never catch up faster than one point / period.
                try:
                    ex.write_joints_rad(q)
                    last_write_wall = time.perf_counter()
                except Ec616ExecutorError as exc:
                    faults.append(exc.code.upper())
                    if exc.code.lower() == "max_delta":
                        stop_reason = MAX_DELTA
                    elif exc.code.lower() == "soft_limit":
                        stop_reason = SOFT_LIMIT
                    elif exc.code.lower() == "estop":
                        stop_reason = ESTOP
                    elif exc.code.lower() == "not_armed":
                        stop_reason = NOT_ARMED
                    else:
                        stop_reason = (
                            TRACKING_LAG
                            if exc.code == "max_delta"
                            else exc.code.upper()
                        )
                    break
                tt_index += 1
                try:
                    _sample(t_nom, q_cmd=q)
                except (SafetyFault, Ec616ExecutorError):
                    try:
                        ex.disarm(stop=True)
                    except Exception:  # noqa: BLE001
                        pass
                    break
                continue
            if op == "stop":
                # Borrowed UI session: keep Arm so the next pull need not
                # re-click. Export still ends with stop — treat as no-op here.
                if not borrowed:
                    ex.disarm(stop=True)
                _sample(float(c.get("t") or 0.0))
                continue
        else:
            # Completed all commands without break.
            if ex.armed and not borrowed:
                ex.disarm(stop=True)
    except SafetyFault as exc:
        stop_reason = exc.code
        faults.append(exc.code)
        try:
            ex.disarm(stop=True)
        except Exception:  # noqa: BLE001
            pass
    except Ec616ExecutorError as exc:
        stop_reason = exc.code.upper()
        faults.append(exc.code.upper())
        if borrowed:
            try:
                if ex.armed:
                    ex.disarm(stop=True)
            except Exception:  # noqa: BLE001
                pass
    except SystemExit as exc:
        stop_reason = "SDK_QUIT"
        faults.append(f"sdk_quit:{exc}")
    except Exception as exc:  # noqa: BLE001
        stop_reason = "FAULT"
        faults.append(str(exc))
    finally:
        if not borrowed:
            try:
                ex.close()
            except (Ec616ExecutorError, SystemExit, Exception):  # noqa: BLE001
                pass
        else:
            # Success → keep armed for next pull. Faults → disarm.
            try:
                if ex.armed and stop_reason != "DONE":
                    ex.disarm(stop=True)
            except (Ec616ExecutorError, SystemExit, Exception):  # noqa: BLE001
                pass

    ok = stop_reason == "DONE" and not faults
    dynamics: Optional[dict[str, Any]] = None
    if want_dyn:
        try:
            from arm_client.ec616_dynamics import pack_dynamics_from_pull_rows

            dynamics = pack_dynamics_from_pull_rows(
                dynamics_rows,
                dry_run=dry_run,
                dt=sample_dt,
                include_gravity=bool(dynamics_include_gravity),
                tau_unit=dynamics_tau_unit,
                excitation="ec616_tt_pull",
            )
        except Exception as exc:  # noqa: BLE001
            dynamics = {
                "ok": False,
                "samples": [],
                "n_samples": 0,
                "error": str(exc),
                "warnings": [f"dynamics pack failed: {exc}"],
            }
    return {
        "ok": ok,
        "dry_run": dry_run,
        "reused_monitor": borrowed,
        "kept_armed": bool(borrowed and ok and ex.armed),
        "stop_reason": stop_reason,
        "faults": faults,
        "n_commands": len(commands),
        "n_measured": len(measured),
        "measured": measured,
        "dynamics": dynamics,
        "probe": probe if "probe" in locals() else None,
        "safety": safety.snapshot(),
        "config": {
            "robot_ip": ip,
            "robot_tcp_port": tcp,
            "monitor_port": mon,
            "tt_t": period,
            "tt_overrun_s": overrun_lim,
            "tt_lead_samples": lead_n,
            "max_delta_deg": max_d,
            "e_max_deg": e_max_deg,
            "fault_debounce": fault_debounce,
            "monitor_stale_s": monitor_stale_s,
            "tracking_bias_rad": bias,
            "inject_estop_at_s": estop_at,
            "sample_dynamics": want_dyn,
        },
    }
