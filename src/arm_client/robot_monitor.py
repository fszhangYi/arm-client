"""Persistent robot monitor session for Client 3D live joint sync.

Connect opens elite.EC monitor only (no arm / no TT stream).
"""

from __future__ import annotations

import math
import threading
import time
from typing import Any, Optional

from arm_client.ec616_executor import Ec616ExecutorError, Ec616TtExecutor, probe_tcp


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
        self._dialect = "ec616"
        self._connected = False
        self._last_q: list[float] = [0.0] * 6
        self._last_ts = 0.0
        self._last_error: Optional[str] = None

    def status(self) -> dict[str, Any]:
        with self._lock:
            return {
                "ok": True,
                "connected": self._connected,
                "robot_ip": self._robot_ip or None,
                "dialect": self._dialect,
                "q_rad": list(self._last_q) if self._connected else None,
                "ts": self._last_ts or None,
                "error": self._last_error,
            }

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
        dia = str(dialect or "ec616").strip().lower()
        if dia not in {"ec616", "ec616_tt", "elite_ec"}:
            raise RobotMonitorError(
                "unsupported",
                f"当前仅支持 EC616 监视连接，收到 dialect={dialect}",
            )
        if not probe_tcp(ip, int(robot_tcp_port)):
            raise RobotMonitorError(
                "unreachable",
                f"TCP {ip}:{robot_tcp_port} 不可达（控箱未开或网段不对）",
            )

        with self._lock:
            self.disconnect_unlocked()
            ex = Ec616TtExecutor(
                robot_ip=ip,
                robot_tcp_port=int(robot_tcp_port),
                monitor_port=int(monitor_port),
                dry_run=False,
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
            self._robot_ip = ip
            self._dialect = "ec616"
            self._connected = True
            self._last_q = list(q)
            self._last_ts = time.time()
            self._last_error = None
            return {
                "ok": True,
                "connected": True,
                "robot_ip": ip,
                "dialect": "ec616",
                "q_rad": list(q),
                "q_deg": [math.degrees(x) for x in q],
                "ts": self._last_ts,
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
        self._robot_ip = ""
        return {"ok": True, "connected": False, "was_connected": was}

    def joints(self) -> dict[str, Any]:
        with self._lock:
            if not self._connected or self._executor is None:
                raise RobotMonitorError("not_connected", "机械臂未连接")
            try:
                q = self._executor.read_joints_rad()
                self._last_q = list(q)
                self._last_ts = time.time()
                self._last_error = None
            except Ec616ExecutorError as exc:
                self._last_error = exc.message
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
            }


_MONITOR = RobotMonitor()


def get_robot_monitor() -> RobotMonitor:
    return _MONITOR
