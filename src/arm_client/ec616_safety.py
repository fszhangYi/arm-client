"""R2 software safety gate for EC616 pull-mode execution.

State machine + fault codes + soft limits + online tracking debounce + monitor watchdog.
Does not replace hardware safety PLC (R11).
"""

from __future__ import annotations

import math
import time
from dataclasses import dataclass, field
from typing import Any, Optional, Sequence


# Stable fault codes (align with planner tracking / session semantics).
NOT_ARMED = "NOT_ARMED"
MAX_DELTA = "MAX_DELTA"
SOFT_LIMIT = "SOFT_LIMIT"
TRACKING_LAG = "TRACKING_LAG"
FB_LOST = "FB_LOST"
CMD_TIMEOUT = "CMD_TIMEOUT"
ESTOP = "ESTOP"
PROTECTIVE_STOP = "PROTECTIVE_STOP"
UNREACHABLE = "UNREACHABLE"
SDK_MISSING = "SDK_MISSING"
FAULT = "FAULT"

PHASE_IDLE = "IDLE"
PHASE_OPEN = "OPEN"
PHASE_ARMED = "ARMED"
PHASE_STREAMING = "STREAMING"
PHASE_FAULT = "FAULT"
PHASE_STOPPED = "STOPPED"

# Elite EC616 default soft limits (rad) — config/examples/ec616/robot_ec616.yaml
DEFAULT_Q_MIN = [
    -6.28318530718,
    -6.28318530718,
    -2.722713633111,
    -6.28318530718,
    -6.28318530718,
    -6.28318530718,
]
DEFAULT_Q_MAX = [
    6.28318530718,
    6.28318530718,
    2.722713633111,
    6.28318530718,
    6.28318530718,
    6.28318530718,
]


@dataclass
class SafetyConfig:
    max_delta_deg: float = 2.0
    e_max_deg: float = 3.0
    fault_debounce: int = 3
    monitor_stale_s: float = 0.5
    session_timeout_s: float = 0.0  # 0 → derive from duration
    reconnect_max: int = 2
    reconnect_backoff_s: float = 0.3
    q_min: list[float] = field(default_factory=lambda: list(DEFAULT_Q_MIN))
    q_max: list[float] = field(default_factory=lambda: list(DEFAULT_Q_MAX))


class SafetyFault(RuntimeError):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = str(code).upper()
        self.message = message


class Ec616SafetyGate:
    """Process-side gate: phase transitions and abort decisions."""

    def __init__(self, cfg: Optional[SafetyConfig] = None) -> None:
        self.cfg = cfg or SafetyConfig()
        self.phase = PHASE_IDLE
        self.last_fault: Optional[str] = None
        self.last_fault_message: Optional[str] = None
        self.soft_estop = False
        self._lag_strikes = 0
        self._last_monitor_ts = 0.0
        self._session_t0 = 0.0
        self._session_limit_s = 0.0
        self._tracking_grace_until = 0.0
        self.events: list[dict[str, Any]] = []

    def snapshot(self) -> dict[str, Any]:
        return {
            "phase": self.phase,
            "soft_estop": self.soft_estop,
            "last_fault": self.last_fault,
            "last_fault_message": self.last_fault_message,
            "lag_strikes": self._lag_strikes,
            "monitor_age_s": (
                round(time.monotonic() - self._last_monitor_ts, 4)
                if self._last_monitor_ts
                else None
            ),
            "config": {
                "max_delta_deg": self.cfg.max_delta_deg,
                "e_max_deg": self.cfg.e_max_deg,
                "fault_debounce": self.cfg.fault_debounce,
                "monitor_stale_s": self.cfg.monitor_stale_s,
                "reconnect_max": self.cfg.reconnect_max,
                "reconnect_backoff_s": self.cfg.reconnect_backoff_s,
                "q_min": list(self.cfg.q_min),
                "q_max": list(self.cfg.q_max),
            },
            "events": list(self.events[-16:]),
        }

    def _emit(self, code: str, message: str) -> None:
        self.events.append(
            {
                "t": round(time.time(), 3),
                "code": code,
                "message": message,
                "phase": self.phase,
            }
        )

    def reset_session(self, *, duration_s: float = 0.0) -> None:
        self._lag_strikes = 0
        self.soft_estop = False
        self.last_fault = None
        self.last_fault_message = None
        self._session_t0 = time.monotonic()
        if self.cfg.session_timeout_s > 0:
            self._session_limit_s = float(self.cfg.session_timeout_s)
        elif duration_s > 0:
            self._session_limit_s = (
                float(duration_s) + max(1.0, 0.25 * float(duration_s)) + 1.0
            )
        else:
            self._session_limit_s = 120.0
        self.phase = PHASE_IDLE

    def on_open(self) -> None:
        if self.phase in {PHASE_FAULT, PHASE_STOPPED}:
            self.last_fault = None
            self.last_fault_message = None
            self.soft_estop = False
        self.phase = PHASE_OPEN
        self.touch_monitor()

    def on_arm(self) -> None:
        self._assert_not_estop()
        # Monitor session stays open across disarm/pull-run; STOPPED/IDLE still
        # mean "connected, not streaming" and must be able to re-arm.
        # Non-estop FAULT (e.g. TRACKING_LAG) is also recoverable without reconnect.
        if self.phase == PHASE_FAULT and self.last_fault != ESTOP and not self.soft_estop:
            self.phase = PHASE_OPEN
            self.last_fault = None
            self.last_fault_message = None
        if self.phase in {PHASE_IDLE, PHASE_STOPPED}:
            self.phase = PHASE_OPEN
            self.last_fault = None
            self.last_fault_message = None
        if self.phase not in {PHASE_OPEN, PHASE_ARMED, PHASE_STREAMING}:
            raise SafetyFault(FAULT, f"cannot arm from phase={self.phase}")
        self.phase = PHASE_ARMED
        self._lag_strikes = 0
        self.begin_tracking_grace(0.2)

    def begin_tracking_grace(self, seconds: float = 0.2) -> None:
        """Ignore command/measure lag briefly after TT_init / first stream."""
        self._lag_strikes = 0
        self._tracking_grace_until = time.monotonic() + max(0.0, float(seconds))

    def on_stream_write(self) -> None:
        self._assert_not_estop()
        if self.phase == PHASE_ARMED:
            self.phase = PHASE_STREAMING
        if self.phase not in {PHASE_ARMED, PHASE_STREAMING}:
            raise SafetyFault(NOT_ARMED, f"write forbidden in phase={self.phase}")

    def on_disarm_or_stop(self) -> None:
        if self.phase != PHASE_FAULT:
            self.phase = PHASE_STOPPED

    def on_close(self) -> None:
        if self.phase != PHASE_FAULT:
            self.phase = PHASE_STOPPED

    def trip(self, code: str, message: str) -> SafetyFault:
        code_u = str(code).upper()
        self.last_fault = code_u
        self.last_fault_message = message
        self.phase = PHASE_FAULT
        self._emit(code_u, message)
        return SafetyFault(code_u, message)

    def request_estop(self, message: str = "software estop") -> None:
        self.soft_estop = True
        self.trip(ESTOP, message)

    def _assert_not_estop(self) -> None:
        if self.soft_estop or self.phase == PHASE_FAULT and self.last_fault == ESTOP:
            raise self.trip(ESTOP, self.last_fault_message or "software estop latched")

    def touch_monitor(self) -> None:
        self._last_monitor_ts = time.monotonic()

    def check_session_timeout(self) -> None:
        if not self._session_t0:
            return
        if time.monotonic() - self._session_t0 > self._session_limit_s:
            raise self.trip(CMD_TIMEOUT, f"session exceeded {self._session_limit_s:.1f}s")

    def check_monitor_fresh(self, *, require: bool = True) -> None:
        if not require:
            return
        if self._last_monitor_ts <= 0:
            return
        age = time.monotonic() - self._last_monitor_ts
        if age > self.cfg.monitor_stale_s:
            raise self.trip(
                FB_LOST,
                f"monitor stale {age:.3f}s > {self.cfg.monitor_stale_s}s",
            )

    def check_soft_limits(self, q_rad: Sequence[float]) -> None:
        q_min = self.cfg.q_min
        q_max = self.cfg.q_max
        for i in range(min(6, len(q_rad), len(q_min), len(q_max))):
            q = float(q_rad[i])
            if q < float(q_min[i]) - 1e-9 or q > float(q_max[i]) + 1e-9:
                raise self.trip(
                    SOFT_LIMIT,
                    f"q[{i}]={q:.4f} outside [{q_min[i]:.4f},{q_max[i]:.4f}]",
                )

    def check_max_delta(
        self, q_rad: Sequence[float], prev_rad: Optional[Sequence[float]]
    ) -> None:
        if prev_rad is None:
            return
        max_delta = math.radians(self.cfg.max_delta_deg)
        peak = max(abs(float(q_rad[i]) - float(prev_rad[i])) for i in range(6))
        if peak > max_delta + 1e-9:
            raise self.trip(
                MAX_DELTA,
                f"|Δq|={math.degrees(peak):.2f}° > max_delta_deg={self.cfg.max_delta_deg}",
            )

    def observe_tracking(
        self, q_meas: Sequence[float], q_cmd: Sequence[float]
    ) -> None:
        """Online tracking abort (debounce). Raises SafetyFault when tripped."""
        if time.monotonic() < float(self._tracking_grace_until or 0.0):
            return
        e_max = math.radians(self.cfg.e_max_deg)
        e_now = max(abs(float(q_meas[i]) - float(q_cmd[i])) for i in range(6))
        if e_now > e_max:
            self._lag_strikes += 1
            if self._lag_strikes >= max(1, int(self.cfg.fault_debounce)):
                raise self.trip(
                    TRACKING_LAG,
                    f"e_max={math.degrees(e_now):.2f}° over {self.cfg.e_max_deg}° "
                    f"x{self._lag_strikes}",
                )
        else:
            self._lag_strikes = 0
