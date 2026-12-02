"""EC616 dynamics sampling: monitor snapshot stream + dry_run sinusoidal excitation."""

from __future__ import annotations

import math
import random
import time
from typing import Any, Optional

from arm_client.ec616_executor import Ec616ExecutorError, Ec616TtExecutor
from arm_client.elite_monitor import read_monitor_snapshot


def _sign_vel(qd: float) -> float:
    if qd > 1e-6:
        return 1.0
    if qd < -1e-6:
        return -1.0
    return 0.0


# Ground truth for dry_run demo (matches industrial-lite identify design matrix).
_DEMO_JOINTS: list[dict[str, float]] = [
    {"joint": 0, "I": 0.85, "b": 0.06, "f": 0.22, "g_sin": 2.1, "g_cos": 0.55},
    {"joint": 1, "I": 0.95, "b": 0.07, "f": 0.25, "g_sin": 2.4, "g_cos": 0.62},
    {"joint": 2, "I": 1.05, "b": 0.08, "f": 0.28, "g_sin": 2.7, "g_cos": 0.68},
    {"joint": 3, "I": 0.75, "b": 0.05, "f": 0.18, "g_sin": 1.8, "g_cos": 0.45},
    {"joint": 4, "I": 0.70, "b": 0.05, "f": 0.16, "g_sin": 1.6, "g_cos": 0.40},
    {"joint": 5, "I": 0.65, "b": 0.04, "f": 0.14, "g_sin": 1.4, "g_cos": 0.35},
]

_SIN_AMP = [0.55, 0.45, 0.50, 0.60, 0.40, 0.35]
_SIN_OMEGA = [1.1, 1.4, 0.9, 1.6, 1.2, 1.8]
_SIN_PHASE = [0.0, 0.7, 1.2, 0.3, 1.5, 0.9]


def _tau_nm(
    q: float,
    qd: float,
    qdd: float,
    p: dict[str, float],
    *,
    include_gravity: bool,
    noise: float = 0.0,
) -> float:
    val = p["I"] * qdd + p["b"] * qd + p["f"] * _sign_vel(qd)
    if include_gravity:
        val += p["g_sin"] * math.sin(q) + p["g_cos"] * math.cos(q)
    val += noise
    return val


def synthesize_sinusoidal_samples(
    *,
    duration_s: float = 1.0,
    dt: float = 0.008,
    n_samples: Optional[int] = None,
    n_joints: int = 6,
    include_gravity: bool = True,
    noise_nm: float = 0.03,
    seed: int = 616,
) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    """Sinusoidal excitation with known I,b,f for Client-side identification demo."""
    dt = min(0.1, max(0.002, float(dt)))
    duration_s = max(dt, float(duration_s))
    n = int(n_samples) if n_samples is not None else max(12, int(math.ceil(duration_s / dt)))
    n = min(20000, max(12, n))
    joints = _DEMO_JOINTS[:n_joints]
    truth = {
        "joints": joints,
        "n_joints": n_joints,
        "synthetic": True,
        "excitation": "sinusoidal",
    }
    rng = random.Random(seed)
    samples: list[dict[str, Any]] = []
    t = 0.0
    for _ in range(n):
        q: list[float] = []
        qd: list[float] = []
        qdd: list[float] = []
        tau: list[float] = []
        for j in range(n_joints):
            w = _SIN_OMEGA[j % len(_SIN_OMEGA)]
            a = _SIN_AMP[j % len(_SIN_AMP)]
            ph = _SIN_PHASE[j % len(_SIN_PHASE)]
            qj = a * math.sin(w * t + ph)
            qdj = a * w * math.cos(w * t + ph)
            qddj = -a * (w**2) * math.sin(w * t + ph)
            q.append(qj)
            qd.append(qdj)
            qdd.append(qddj)
            tau.append(
                _tau_nm(
                    qj,
                    qdj,
                    qddj,
                    joints[j],
                    include_gravity=include_gravity,
                    noise=rng.uniform(-noise_nm, noise_nm),
                )
            )
        samples.append({"t": t, "q": q, "qd": qd, "qdd": qdd, "tau": tau})
        t += dt
    return truth, samples


def _finalize_qdd(samples: list[dict[str, Any]], dt: float) -> None:
    n = len(samples)
    if n < 2:
        return
    for i in range(n):
        qd = samples[i].get("qd") or []
        if i == 0:
            qd1 = samples[1].get("qd") or qd
            qdd = [(float(qd1[j]) - float(qd[j])) / dt for j in range(len(qd))]
        elif i == n - 1:
            qd0 = samples[i - 1].get("qd") or qd
            qdd = [(float(qd[j]) - float(qd0[j])) / dt for j in range(len(qd))]
        else:
            qd0 = samples[i - 1].get("qd") or qd
            qd1 = samples[i + 1].get("qd") or qd
            qdd = [
                (float(qd1[j]) - float(qd0[j])) / (2.0 * dt) for j in range(len(qd))
            ]
        samples[i]["qdd"] = qdd


def _record_live(
    *,
    duration_s: float,
    dt: float,
    n_samples: Optional[int],
    robot_ip: Optional[str],
    num_joints: int,
) -> dict[str, Any]:
    from arm_client.robot_monitor import RobotMonitorError, get_robot_monitor

    ex: Ec616TtExecutor | None = None
    borrowed = False
    warnings: list[str] = []
    mon = get_robot_monitor()
    try:
        if mon.estop_latched():
            raise Ec616ExecutorError("estop", "软件急停已锁存")
        st = mon.status()
        if st.get("connected"):
            try:
                ex = mon.borrow_executor()
                borrowed = True
            except RobotMonitorError as exc:
                raise Ec616ExecutorError(exc.code, exc.message) from exc
        else:
            ip = str(robot_ip or "").strip()
            if not ip:
                raise Ec616ExecutorError(
                    "not_connected",
                    "真机采数请先侧栏连接机械臂，或填写 robot_ip",
                )
            ex = Ec616TtExecutor(robot_ip=ip, dry_run=False)
            ex.open()
    except Ec616ExecutorError:
        raise

    assert ex is not None
    dt = min(0.1, max(0.002, float(dt)))
    duration_s = max(dt, float(duration_s))
    n = int(n_samples) if n_samples is not None else max(12, int(math.ceil(duration_s / dt)))
    n = min(20000, max(12, n))

    raw_rows: list[dict[str, Any]] = []
    tau_unit = "nm"
    t0 = time.perf_counter()
    try:
        for i in range(n):
            target = t0 + i * dt
            delay = target - time.perf_counter()
            if delay > 0:
                time.sleep(delay)
            robot = ex._robot  # noqa: SLF001
            if robot is None:
                raise Ec616ExecutorError("not_connected", "monitor 未打开")
            snap = read_monitor_snapshot(robot, num_joints=num_joints)
            tau_unit = str(snap.get("tau_unit") or tau_unit)
            q = [x if x is not None else 0.0 for x in (snap.get("q_rad") or [])[:num_joints]]
            while len(q) < num_joints:
                q.append(0.0)
            qd_raw = snap.get("qd_rad_s") or []
            if any(x is not None for x in qd_raw):
                qd = [float(x) if x is not None else 0.0 for x in qd_raw[:num_joints]]
            elif i > 0:
                prev_q = raw_rows[-1]["q"]
                qd = [(q[j] - prev_q[j]) / dt for j in range(num_joints)]
            else:
                qd = [0.0] * num_joints
            while len(qd) < num_joints:
                qd.append(0.0)

            tau_raw = snap.get("tau") or []
            if any(x is not None for x in tau_raw):
                tau = [float(x) if x is not None else 0.0 for x in tau_raw[:num_joints]]
            else:
                tau = []
            while len(tau) < num_joints:
                tau.append(0.0)

            raw_rows.append(
                {
                    "t": time.perf_counter() - t0,
                    "q": q,
                    "qd": qd,
                    "tau": tau,
                }
            )
    finally:
        if ex is not None and not borrowed:
            try:
                ex.close()
            except Exception:  # noqa: BLE001
                pass

    if raw_rows and not any(any(t != 0 for t in row["tau"]) for row in raw_rows):
        warnings.append(
            "monitor 未提供 jointTorque/torque；力矩全零，请用 dry_run 演示或确认固件暴露力矩"
        )

    _finalize_qdd(raw_rows, dt)
    samples = [
        {
            "t": row["t"],
            "q": row["q"],
            "qd": row["qd"],
            "qdd": row["qdd"],
            "tau": row["tau"],
        }
        for row in raw_rows
    ]
    return {
        "ok": True,
        "samples": samples,
        "source": "live",
        "tau_unit": tau_unit,
        "n_samples": len(samples),
        "dt": dt,
        "duration_s": duration_s,
        "warnings": warnings,
    }


def record_dynamics_samples(
    *,
    dry_run: bool = True,
    duration_s: float = 1.0,
    dt: float = 0.008,
    n_samples: Optional[int] = None,
    robot_ip: Optional[str] = None,
    include_gravity: bool = True,
    num_joints: int = 6,
) -> dict[str, Any]:
    if dry_run:
        truth, samples = synthesize_sinusoidal_samples(
            duration_s=duration_s,
            dt=dt,
            n_samples=n_samples,
            n_joints=num_joints,
            include_gravity=include_gravity,
        )
        return {
            "ok": True,
            "samples": samples,
            "source": "dry_run",
            "tau_unit": "nm",
            "n_samples": len(samples),
            "dt": dt,
            "duration_s": duration_s,
            "synthetic_truth": truth,
            "warnings": [],
        }
    return _record_live(
        duration_s=duration_s,
        dt=dt,
        n_samples=n_samples,
        robot_ip=robot_ip,
        num_joints=num_joints,
    )