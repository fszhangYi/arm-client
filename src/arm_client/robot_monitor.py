"""Persistent robot monitor session for Client 3D live joint sync (R1+R2).

Connect opens elite.EC monitor only (no arm / no TT stream).
R2: watchdog, soft estop, limited reconnect on OPEN path.
"""

from __future__ import annotations

import math
import threading
import time
from typing import Any, Optional

from arm_client.ec616_executor import Ec616ExecutorError, Ec616TtExecutor, probe_tcp
from arm_client.ec616_safety import ESTOP, FB_LOST, UNREACHABLE, Ec616SafetyGate, SafetyConfig


class RobotMonitorError(RuntimeError):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


class RobotMonitor:
    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._executor: Optional[Ec616TtExecutor] = None
        self._robot_ip = ""
        self._tcp_port = 54321
        self._monitor_port = 8056
        self._dialect = "ec616"
        self._connected = False
        self._last_q: list[float] = [0.0] * 6
        self._last_ts = 0.0
        self._last_error: Optional[str] = None
        self._estop = False
        self._reconnect_max = 2
        self._reconnect_backoff_s = 0.3
        self._safety = Ec616SafetyGate(
            SafetyConfig(monitor_stale_s=0.5, reconnect_max=2)
        )

    def status(self) -> dict[str, Any]:
        with self._lock:
            armed = bool(self._executor.armed) if self._executor else False
            return {
                "ok": True,
                "connected": self._connected,
                "armed": armed,
                "robot_ip": self._robot_ip or None,
                "dialect": self._dialect,
                "q_rad": list(self._last_q) if self._connected else None,
                "ts": self._last_ts or None,
                "error": self._last_error,
                "soft_estop": self._estop,
                "phase": self._executor.phase if self._executor else self._safety.phase,
                "safety": self._safety.snapshot(),
                "reconnect_max": self._reconnect_max,
                "reconnect_backoff_s": self._reconnect_backoff_s,
            }

    def configure(
        self,
        *,
        reconnect_max: Optional[int] = None,
        reconnect_backoff_s: Optional[float] = None,
        monitor_stale_s: Optional[float] = None,
        q_min: Optional[list[float]] = None,
        q_max: Optional[list[float]] = None,
    ) -> dict[str, Any]:
        with self._lock:
            if reconnect_max is not None:
                self._reconnect_max = max(0, int(reconnect_max))
                self._safety.cfg.reconnect_max = self._reconnect_max
            if reconnect_backoff_s is not None:
                self._reconnect_backoff_s = max(0.05, float(reconnect_backoff_s))
                self._safety.cfg.reconnect_backoff_s = self._reconnect_backoff_s
            if monitor_stale_s is not None:
                self._safety.cfg.monitor_stale_s = max(0.05, float(monitor_stale_s))
            if q_min is not None:
                self._safety.cfg.q_min = [float(x) for x in list(q_min)[:6]]
            if q_max is not None:
                self._safety.cfg.q_max = [float(x) for x in list(q_max)[:6]]
            if self._executor is not None:
                self._executor.safety = self._safety
                self._executor.max_delta_deg = self._safety.cfg.max_delta_deg
            return self.status()

    def arm(self) -> dict[str, Any]:
        with self._lock:
            if self._estop:
                raise RobotMonitorError("estop", "软件急停已锁存，请先清急停")
            if not self._connected or self._executor is None:
                raise RobotMonitorError("not_connected", "请先连接机械臂")
            try:
                out = self._executor.arm()
            except Ec616ExecutorError as exc:
                raise RobotMonitorError(exc.code, exc.message) from exc
            return {
                "ok": True,
                "armed": True,
                "phase": self._executor.phase,
                "result": out,
                "safety": self._safety.snapshot(),
            }

    def disarm(self, *, stop: bool = True) -> dict[str, Any]:
        with self._lock:
            if not self._connected or self._executor is None:
                raise RobotMonitorError("not_connected", "请先连接机械臂")
            try:
                out = self._executor.disarm(stop=stop)
            except Ec616ExecutorError as exc:
                raise RobotMonitorError(exc.code, exc.message) from exc
            return {
                "ok": True,
                "armed": False,
                "phase": self._executor.phase,
                "result": out,
                "safety": self._safety.snapshot(),
            }

    def soft_estop(self, message: str = "software estop") -> dict[str, Any]:
        with self._lock:
            self._estop = True
            self._safety.request_estop(message)
            if self._executor is not None:
                try:
                    self._executor.soft_estop(message)
                except Exception as exc:  # noqa: BLE001
                    self._last_error = str(exc)
            self.disconnect_unlocked()
            return {
                "ok": True,
                "stop_reason": ESTOP,
                "connected": False,
                "safety": self._safety.snapshot(),
            }

    def clear_estop(self) -> dict[str, Any]:
        with self._lock:
            self._estop = False
            self._safety.soft_estop = False
            if self._safety.phase == "FAULT" and self._safety.last_fault == ESTOP:
                self._safety.phase = "STOPPED"
                self._safety.last_fault = None
                self._safety.last_fault_message = None
            return {"ok": True, "soft_estop": False}

    def estop_latched(self) -> bool:
        with self._lock:
            return bool(self._estop)

    def connect(
        self,
        *,
        robot_ip: str,
        dialect: str = "ec616",
        robot_tcp_port: int = 54321,
        monitor_port: int = 8056,
    ) -> dict[str, Any]:
        ip = str(robot_ip or "").strip()
        if not ip:
            raise RobotMonitorError("config", "请填写机械臂 IP")
        if self._estop:
            raise RobotMonitorError(ESTOP.lower(), "软件急停已锁存，请先清除急停再连接")
        dia = str(dialect or "ec616").strip().lower()
        if dia not in {"ec616", "ec616_tt", "elite_ec"}:
            raise RobotMonitorError(
                "unsupported",
                f"当前仅支持 EC616 监视连接，收到 dialect={dialect}",
            )
        if not probe_tcp(ip, int(robot_tcp_port)):
            raise RobotMonitorError(
                UNREACHABLE.lower(),
                f"TCP {ip}:{robot_tcp_port} 不可达（控箱未开或网段不对）",
            )

        with self._lock:
            self.disconnect_unlocked()
            self._robot_ip = ip
            self._tcp_port = int(robot_tcp_port)
            self._monitor_port = int(monitor_port)
            self._dialect = "ec616"
            self._reconnect_max = self._safety.cfg.reconnect_max
            last_err: Optional[Exception] = None
            for attempt in range(self._reconnect_max + 1):
                try:
                    return self._open_once()
                except (Ec616ExecutorError, RobotMonitorError) as exc:
                    last_err = exc
                    self.disconnect_unlocked()
                    if attempt >= self._reconnect_max:
                        break
                    time.sleep(self._reconnect_backoff_s)
            if isinstance(last_err, Ec616ExecutorError):
                raise RobotMonitorError(last_err.code, last_err.message) from last_err
            if isinstance(last_err, RobotMonitorError):
                raise last_err
            raise RobotMonitorError("connect_failed", str(last_err or "connect failed"))

    def _open_once(self) -> dict[str, Any]:
        ex = Ec616TtExecutor(
            robot_ip=self._robot_ip,
            robot_tcp_port=self._tcp_port,
            monitor_port=self._monitor_port,
            dry_run=False,
            safety=self._safety,
        )
        try:
            ex.open()
            q = ex.read_joints_rad()
        except Ec616ExecutorError as exc:
            try:
                ex.close()
            except Exception:  # noqa: BLE001
                pass
            raise RobotMonitorError(exc.code, exc.message) from exc
        except Exception as exc:  # noqa: BLE001
            try:
                ex.close()
            except Exception:  # noqa: BLE001
                pass
            raise RobotMonitorError("connect_failed", str(exc)) from exc

        self._executor = ex
        self._connected = True
        self._last_q = list(q)
        self._last_ts = time.time()
        self._last_error = None
        return {
            "ok": True,
            "connected": True,
            "robot_ip": self._robot_ip,
            "dialect": "ec616",
            "q_rad": list(q),
            "q_deg": [math.degrees(x) for x in q],
            "ts": self._last_ts,
            "phase": ex.phase,
            "safety": self._safety.snapshot(),
        }

    def disconnect(self) -> dict[str, Any]:
        with self._lock:
            return self.disconnect_unlocked()

    def disconnect_unlocked(self) -> dict[str, Any]:
        if self._executor is not None:
            try:
                self._executor.close()
            except Exception as exc:  # noqa: BLE001
                self._last_error = str(exc)
            self._executor = None
        was = self._connected
        self._connected = False
        return {"ok": True, "connected": False, "was_connected": was}

    def joints(self) -> dict[str, Any]:
        with self._lock:
            if self._estop:
                raise RobotMonitorError(ESTOP.lower(), "软件急停已锁存")
            if not self._connected or self._executor is None:
                raise RobotMonitorError("not_connected", "机械臂未连接")
            try:
                q = self._executor.read_joints_rad()
                self._last_q = list(q)
                self._last_ts = time.time()
                self._last_error = None
            except Ec616ExecutorError as exc:
                self._last_error = exc.message
                # OPEN-path reconnect (not while streaming TT).
                if exc.code.lower() in {FB_LOST.lower(), "monitor"} and not self._executor.armed:
                    recovered = self._try_reconnect_unlocked()
                    if recovered:
                        q = self._last_q
                    else:
                        raise RobotMonitorError(exc.code, exc.message) from exc
                else:
                    raise RobotMonitorError(exc.code, exc.message) from exc
            except Exception as exc:  # noqa: BLE001
                self._last_error = str(exc)
                raise RobotMonitorError("read_failed", str(exc)) from exc
            return {
                "ok": True,
                "connected": True,
                "robot_ip": self._robot_ip,
                "q_rad": list(self._last_q),
                "q_deg": [math.degrees(x) for x in self._last_q],
                "ts": self._last_ts,
                "phase": self._executor.phase if self._executor else None,
                "safety": self._safety.snapshot(),
            }

    def _try_reconnect_unlocked(self) -> bool:
        for _ in range(self._reconnect_max):
            time.sleep(self._reconnect_backoff_s)
            try:
                self.disconnect_unlocked()
                self._open_once()
                return True
            except Exception as exc:  # noqa: BLE001
                self._last_error = str(exc)
        return False


_MONITOR = RobotMonitor()


def get_robot_monitor() -> RobotMonitor:
    return _MONITOR
