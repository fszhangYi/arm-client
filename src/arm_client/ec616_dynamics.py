"""EC616 dynamics sampling: white-box start→goal TT motion + monitor τ samples."""

from __future__ import annotations

import math
import random
import time
from typing import Any, Optional

from arm_client.ec616_executor import Ec616ExecutorError, Ec616TtExecutor
from arm_client.elite_monitor import infer_tau_unit, read_monitor_snapshot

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


def _as_joint_vec(
    raw: Any,
    *,
    n_joints: int,
    name: str,
) -> list[float]:
    if not isinstance(raw, (list, tuple)) or len(raw) < n_joints:
        raise Ec616ExecutorError(
            "config",
            f"{name} 需要长度 ≥ {n_joints} 的关节向量 (rad)",
        )
    out: list[float] = []
    for i in range(n_joints):
        try:
            v = float(raw[i])
        except (TypeError, ValueError) as exc:
            raise Ec616ExecutorError("config", f"{name}[{i}] 非法") from exc
        if not math.isfinite(v):
            raise Ec616ExecutorError("config", f"{name}[{i}] 非有限数")
        out.append(v)
    return out


def _lerp_path(
    q0: list[float],
    q1: list[float],
    *,
    duration_s: float,
    dt: float,
    max_delta_deg: float = 2.0,
) -> list[dict[str, Any]]:
    """Joint-space linear interpolation with step size capped by max_delta_deg."""
    n_joints = len(q0)
    duration_s = max(dt, float(duration_s))
    dt = min(0.1, max(0.002, float(dt)))
    peak = max(abs(q1[j] - q0[j]) for j in range(n_joints))
    max_step = math.radians(max(0.05, float(max_delta_deg))) * 0.95
    n_by_delta = int(math.ceil(peak / max_step)) if peak > 1e-9 else 1
    n_by_time = max(2, int(math.ceil(duration_s / dt)))
    n = min(20000, max(n_by_delta + 1, n_by_time))
    path: list[dict[str, Any]] = []
    for i in range(n):
        alpha = i / (n - 1) if n > 1 else 1.0
        t = alpha * duration_s
        q = [q0[j] + (q1[j] - q0[j]) * alpha for j in range(n_joints)]
        path.append({"t": t, "q_cmd": q, "alpha": alpha})
    return path


def _snap_row(
    robot: Any,
    *,
    num_joints: int,
    t: float,
    prev_q: Optional[list[float]],
    dt: float,
) -> tuple[dict[str, Any], str]:
    snap = read_monitor_snapshot(robot, num_joints=num_joints)
    tau_unit = str(snap.get("tau_unit") or "nm")
    q = [x if x is not None else 0.0 for x in (snap.get("q_rad") or [])[:num_joints]]
    while len(q) < num_joints:
        q.append(0.0)
    qd_raw = snap.get("qd_rad_s") or []
    if any(x is not None for x in qd_raw):
        qd = [float(x) if x is not None else 0.0 for x in qd_raw[:num_joints]]
    elif prev_q is not None:
        qd = [(q[j] - prev_q[j]) / max(dt, 1e-6) for j in range(num_joints)]
    else:
        qd = [0.0] * num_joints
    while len(qd) < num_joints:
        qd.append(0.0)
    tau_raw = snap.get("tau") or []
    if any(x is not None for x in tau_raw):
        tau = [float(x) if x is not None else 0.0 for x in tau_raw[:num_joints]]
    else:
        tau = [0.0] * num_joints
    while len(tau) < num_joints:
        tau.append(0.0)
    return {"t": t, "q": q, "qd": qd, "tau": tau}, tau_unit


def _stream_path_and_sample(
    ex: Any,
    path: list[dict[str, Any]],
    *,
    num_joints: int,
    dt: float,
    phase: str,
) -> tuple[list[dict[str, Any]], str, list[dict[str, Any]]]:
    """Write each commanded q and sample monitor. Returns rows, tau_unit, cmd log."""
    raw_rows: list[dict[str, Any]] = []
    cmd_log: list[dict[str, Any]] = []
    tau_unit = "nm"
    t0 = time.perf_counter()
    prev_q: Optional[list[float]] = None
    for i, pt in enumerate(path):
        target = t0 + float(pt["t"])
        delay = target - time.perf_counter()
        if delay > 0:
            time.sleep(delay)
        q_cmd = list(pt["q_cmd"])
        ex.write_joints_rad(q_cmd)
        robot = ex._robot  # noqa: SLF001
        if robot is None and not getattr(ex, "dry_run", False):
            raise Ec616ExecutorError("not_connected", "monitor 未打开")
        if getattr(ex, "dry_run", False) or robot is None:
            # dry_run executor: synthesize measured ≈ command
            t = time.perf_counter() - t0
            qd = (
                [(q_cmd[j] - prev_q[j]) / max(dt, 1e-6) for j in range(num_joints)]
                if prev_q is not None
                else [0.0] * num_joints
            )
            row = {"t": t, "q": list(q_cmd), "qd": qd, "tau": [0.0] * num_joints}
            tau_unit = "nm"
        else:
            row, tau_unit = _snap_row(
                robot,
                num_joints=num_joints,
                t=time.perf_counter() - t0,
                prev_q=prev_q,
                dt=dt,
            )
        raw_rows.append(row)
        cmd_log.append(
            {
                "i": i,
                "t": row["t"],
                "phase": phase,
                "q_cmd": q_cmd,
                "alpha": pt.get("alpha"),
            }
        )
        prev_q = list(row["q"])
    return raw_rows, tau_unit, cmd_log


def synthesize_path_samples(
    q_start: list[float],
    q_goal: list[float],
    *,
    duration_s: float = 1.0,
    dt: float = 0.008,
    include_gravity: bool = True,
    noise_nm: float = 0.03,
    seed: int = 616,
) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    """Dry-run samples along a white-box start→goal joint lerp (known I,b,f)."""
    path = _lerp_path(q_start, q_goal, duration_s=duration_s, dt=dt)
    n_joints = len(q_start)
    joints = _DEMO_JOINTS[:n_joints]
    truth = {
        "joints": joints,
        "n_joints": n_joints,
        "synthetic": True,
        "excitation": "joint_lerp_start_goal",
        "q_start": list(q_start),
        "q_goal": list(q_goal),
    }
    rng = random.Random(seed)
    samples: list[dict[str, Any]] = []
    prev_q: Optional[list[float]] = None
    prev_qd: Optional[list[float]] = None
    for pt in path:
        q = list(pt["q_cmd"])
        t = float(pt["t"])
        if prev_q is None:
            qd = [0.0] * n_joints
        else:
            qd = [(q[j] - prev_q[j]) / max(dt, 1e-6) for j in range(n_joints)]
        if prev_qd is None:
            qdd = [0.0] * n_joints
        else:
            qdd = [(qd[j] - prev_qd[j]) / max(dt, 1e-6) for j in range(n_joints)]
        tau = [
            _tau_nm(
                q[j],
                qd[j],
                qdd[j],
                joints[j],
                include_gravity=include_gravity,
                noise=rng.uniform(-noise_nm, noise_nm),
            )
            for j in range(n_joints)
        ]
        samples.append({"t": t, "q": q, "qd": qd, "qdd": qdd, "tau": tau})
        prev_q = q
        prev_qd = qd
    return truth, samples


def _sample_dt(samples: list[dict[str, Any]], i: int, j: int, fallback: float) -> float:
    """Positive Δt between samples i and j; falls back when stamps missing/equal."""
    try:
        dt = abs(float(samples[j].get("t") or 0.0) - float(samples[i].get("t") or 0.0))
    except (TypeError, ValueError, IndexError):
        dt = 0.0
    if dt < 1e-6:
        return max(1e-6, float(fallback))
    return dt


def _median_positive(vals: list[float], fallback: float) -> float:
    xs = sorted(v for v in vals if v > 1e-6)
    if not xs:
        return max(1e-6, float(fallback))
    mid = len(xs) // 2
    if len(xs) % 2:
        return float(xs[mid])
    return 0.5 * (float(xs[mid - 1]) + float(xs[mid]))


def _smooth_q_inplace(samples: list[dict[str, Any]]) -> None:
    """Light 3-point average on q to reduce encoder staircases before FD."""
    n = len(samples)
    if n < 3:
        return
    raw = [list(s.get("q") or []) for s in samples]
    for i in range(1, n - 1):
        q0, q1, q2 = raw[i - 1], raw[i], raw[i + 1]
        m = min(len(q0), len(q1), len(q2))
        samples[i]["q"] = [
            (float(q0[j]) + float(q1[j]) + float(q2[j])) / 3.0 for j in range(m)
        ]


def _recompute_qd_qdd_from_q(
    samples: list[dict[str, Any]],
    *,
    dt_fallback: float,
    smooth_q: bool = True,
) -> float:
    """Central-difference qd/qdd from q using **actual** timestamps.

    Live pull often lands at ~25 ms while pack used fixed 20 ms, which scales
    derivatives wrong and, with lagged monitor qd, drives negative b/I.
    Returns median Δt for diagnostics.
    """
    n = len(samples)
    fb = max(1e-6, float(dt_fallback))
    if n < 1:
        return fb
    if smooth_q and n >= 3:
        _smooth_q_inplace(samples)
    dts: list[float] = []
    for i in range(1, n):
        dts.append(_sample_dt(samples, i - 1, i, fb))
    dt_med = _median_positive(dts, fb)

    for i in range(n):
        q = samples[i].get("q") or []
        nj = len(q)
        if n == 1 or nj < 1:
            samples[i]["qd"] = [0.0] * nj
            samples[i]["qdd"] = [0.0] * nj
            continue
        if i == 0:
            dt = _sample_dt(samples, 0, 1, dt_med)
            q1 = samples[1].get("q") or q
            m = min(nj, len(q1))
            samples[i]["qd"] = [
                (float(q1[j]) - float(q[j])) / dt for j in range(m)
            ]
            samples[i]["qdd"] = [0.0] * m
        elif i == n - 1:
            dt = _sample_dt(samples, n - 2, n - 1, dt_med)
            q0 = samples[n - 2].get("q") or q
            m = min(nj, len(q0))
            samples[i]["qd"] = [
                (float(q[j]) - float(q0[j])) / dt for j in range(m)
            ]
            samples[i]["qdd"] = [0.0] * m
        else:
            # Variable-dt central qd + direct 2nd difference qdd from q.
            # Cascading FD(qd) uses a wider stencil and kills OLS I on ~25ms live.
            dt_b = _sample_dt(samples, i - 1, i, dt_med)
            dt_f = _sample_dt(samples, i, i + 1, dt_med)
            q0 = samples[i - 1].get("q") or q
            q1 = samples[i + 1].get("q") or q
            m = min(nj, len(q0), len(q1))
            qd = [0.0] * m
            qdd = [0.0] * m
            for j in range(m):
                v_b = (float(q[j]) - float(q0[j])) / dt_b
                v_f = (float(q1[j]) - float(q[j])) / dt_f
                qd[j] = 0.5 * (v_b + v_f)
                qdd[j] = 2.0 * (v_f - v_b) / (dt_b + dt_f)
            samples[i]["qd"] = qd
            samples[i]["qdd"] = qdd
    # Endpoints: copy neighboring qdd so OLS still sees motion there.
    if n >= 3:
        samples[0]["qdd"] = list(samples[1].get("qdd") or [])
        samples[n - 1]["qdd"] = list(samples[n - 2].get("qdd") or [])
        samples[0]["qd"] = list(samples[1].get("qd") or samples[0].get("qd") or [])
        samples[n - 1]["qd"] = list(
            samples[n - 2].get("qd") or samples[n - 1].get("qd") or []
        )
    return dt_med


def pack_dynamics_from_pull_rows(
    rows: list[dict[str, Any]],
    *,
    dry_run: bool,
    dt: float,
    include_gravity: bool = True,
    tau_unit: str = "nm",
    excitation: str = "ec616_tt_pull",
) -> dict[str, Any]:
    """Turn pull-loop monitor rows into identify samples {t,q,qd,qdd,tau}.

    dry_run: fill τ from demo I,b,f along measured q (algorithm demo).
    live: keep monitor τ; always FD qd/qdd from q+timestamps (ignore monitor qd).
    No lead/trail/spike trim — excitation is excite-only (no approach/return).
    """
    warnings: list[str] = []
    if not rows:
        return {
            "ok": False,
            "samples": [],
            "source": "dry_run" if dry_run else "live",
            "excitation": excitation,
            "tau_unit": tau_unit,
            "n_samples": 0,
            "dt": dt,
            "warnings": ["pull 无采样帧，无法构造动力学 samples"],
        }

    samples: list[dict[str, Any]] = []
    n_cmd = 0
    for row in rows:
        q = [float(x) for x in (row.get("q") or [])]
        q_cmd_raw = row.get("q_cmd")
        q_cmd = (
            [float(x) for x in q_cmd_raw]
            if isinstance(q_cmd_raw, (list, tuple)) and q_cmd_raw
            else None
        )
        if q_cmd is not None:
            n_cmd += 1
        tau_raw = row.get("tau")
        tau = (
            [float(x) if x is not None else 0.0 for x in tau_raw]
            if isinstance(tau_raw, (list, tuple))
            else None
        )
        # Drop monitor qd (lags q → OLS b<0). Prefer commanded q for derivatives.
        samples.append(
            {
                "t": float(row.get("t") or 0.0),
                "q": q,
                "q_cmd": q_cmd,
                "qd": None,
                "tau": tau,
            }
        )

    use_cmd = n_cmd >= max(12, int(0.6 * max(1, len(rows))))
    if use_cmd:
        # FD from TT command for q/qd/qdd so gravity regressors match τ timing.
        # Measured q kept as q_meas for diagnostics; identify uses command pose.
        deriv_src = [
            {
                "t": s["t"],
                "q": list(s["q_cmd"] or s["q"]),
                "qd": None,
                "tau": s.get("tau"),
            }
            for s in samples
        ]
        dt_med = _recompute_qd_qdd_from_q(
            deriv_src, dt_fallback=dt, smooth_q=False
        )
        for s, d in zip(samples, deriv_src):
            s["q_meas"] = list(s["q"])
            s["q"] = list(d.get("q") or s["q"])
            s["qd"] = d.get("qd")
            s["qdd"] = d.get("qdd")
        warnings.append(
            "q/qd/qdd 来自 TT 指令轨迹差分（测得 q 存为 q_meas；避免测速滞后与共线）"
        )
    else:
        dt_med = _recompute_qd_qdd_from_q(
            samples, dt_fallback=dt, smooth_q=False
        )
        warnings.append("qd/qdd 来自测得 q 时间戳差分（无可用 q_cmd）")

    if abs(dt_med - float(dt)) / max(float(dt), 1e-6) > 0.08:
        warnings.append(
            f"采样间隔中位 {dt_med:.4f}s（配置 dt={float(dt):.4f}s）；"
            "已按时间戳差分 qd/qdd"
        )
    dt_out = float(dt_med)

    # Confirm τ unit from values (Elite integer stairs → permille).
    declared = str(tau_unit or "nm")
    flat_tau: list[float] = []
    for s in samples:
        for x in s.get("tau") or []:
            try:
                flat_tau.append(float(x))
            except (TypeError, ValueError):
                pass
    confirmed = "nm" if dry_run else infer_tau_unit(flat_tau, declared=declared)
    if not dry_run and confirmed != declared:
        warnings.append(
            f"tau_unit 由声明 {declared} 校正为 {confirmed}（按幅值/整数台阶推断）"
        )
    tau_unit_out = confirmed if not dry_run else "nm"

    synthetic_truth: Optional[dict[str, Any]] = None
    if dry_run:
        n_joints = len(samples[0]["q"]) if samples else 6
        joints = _DEMO_JOINTS[:n_joints]
        synthetic_truth = {
            "joints": joints,
            "n_joints": n_joints,
            "synthetic": True,
            "excitation": excitation,
        }
        rng = random.Random(616)
        for s in samples:
            q = s["q"]
            qd = s["qd"] or [0.0] * len(q)
            qdd = s.get("qdd") or [0.0] * len(q)
            s["tau"] = [
                _tau_nm(
                    q[j],
                    qd[j],
                    qdd[j],
                    joints[j],
                    include_gravity=include_gravity,
                    noise=rng.uniform(-0.03, 0.03),
                )
                for j in range(len(q))
            ]
        warnings.append("dry_run：τ 由演示动力学模型沿 pull 轨迹合成")
    else:
        if samples and not any(
            any(abs(float(t)) > 1e-9 for t in (s.get("tau") or [])) for s in samples
        ):
            warnings.append(
                "monitor 力矩全零；辨识无意义，请确认固件暴露 jointTorque 或改用 dry_run"
            )

    # Drop helper fields; ensure qdd present
    out_samples = []
    for s in samples:
        item = {
            "t": s["t"],
            "q": s["q"],
            "qd": s.get("qd") or [0.0] * len(s["q"]),
            "qdd": s.get("qdd") or [0.0] * len(s["q"]),
            "tau": s.get("tau") or [0.0] * len(s["q"]),
        }
        if s.get("q_meas") is not None:
            item["q_meas"] = s["q_meas"]
        out_samples.append(item)
    return {
        "ok": True,
        "samples": out_samples,
        "source": "dry_run" if dry_run else "live",
        "excitation": excitation,
        "tau_unit": tau_unit_out,
        "tau_unit_declared": declared,
        "n_samples": len(out_samples),
        "dt": dt_out,
        "dt_configured": float(dt),
        "synthetic_truth": synthetic_truth,
        "warnings": warnings,
    }


def _record_live_motion(
    *,
    q_start: list[float],
    q_goal: list[float],
    duration_s: float,
    dt: float,
    robot_ip: Optional[str],
    num_joints: int,
    goto_start_first: bool = True,
    near_start_deg: float = 3.0,
) -> dict[str, Any]:
    """White-box joint lerp q_start→q_goal via TT, sampling monitor during motion."""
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
    max_delta = float(getattr(ex, "max_delta_deg", 2.0) or 2.0)

    cmd_log: list[dict[str, Any]] = []
    approach_rows: list[dict[str, Any]] = []
    motion_rows: list[dict[str, Any]] = []
    tau_unit = "nm"

    try:
        if not ex.armed:
            raise Ec616ExecutorError(
                "not_armed",
                "请先侧栏点 Arm（使能+TT_init），再跑起点→终点采数",
            )

        q_now = list(ex.read_joints_rad())[:num_joints]
        while len(q_now) < num_joints:
            q_now.append(0.0)

        peak_to_start = max(
            abs(q_now[j] - q_start[j]) for j in range(num_joints)
        )
        near = math.radians(max(0.1, float(near_start_deg)))
        if peak_to_start > near:
            if not goto_start_first:
                raise Ec616ExecutorError(
                    "not_at_start",
                    (
                        f"当前位姿距起点最大 {math.degrees(peak_to_start):.2f}° "
                        f"> {near_start_deg}°。请勾选 goto_start_first，"
                        "或先手动/示教到起点再采数。"
                    ),
                )
            # Explicit approach segment (also white-box, logged separately).
            approach_dur = max(
                dt * 2,
                min(duration_s, math.degrees(peak_to_start) / 15.0),
            )
            approach_path = _lerp_path(
                q_now,
                q_start,
                duration_s=approach_dur,
                dt=dt,
                max_delta_deg=max_delta,
            )
            approach_rows, tau_unit, approach_log = _stream_path_and_sample(
                ex,
                approach_path,
                num_joints=num_joints,
                dt=dt,
                phase="approach_to_start",
            )
            cmd_log.extend(approach_log)
            warnings.append(
                f"已先从当前位姿走到起点（{len(approach_path)} 点，"
                f"{approach_dur:.2f}s），再跑辨识段 start→goal"
            )
        else:
            # Seed TT buffer at start pose.
            ex.write_joints_rad(q_start)
            time.sleep(max(dt, 0.008))

        motion_path = _lerp_path(
            q_start,
            q_goal,
            duration_s=duration_s,
            dt=dt,
            max_delta_deg=max_delta,
        )
        motion_rows, tau_unit, motion_log = _stream_path_and_sample(
            ex,
            motion_path,
            num_joints=num_joints,
            dt=dt,
            phase="start_to_goal",
        )
        cmd_log.extend(motion_log)
    finally:
        if ex is not None and not borrowed:
            try:
                ex.close()
            except Exception:  # noqa: BLE001
                pass

    # Identification uses the start→goal segment only (approach excluded).
    raw_rows = motion_rows
    if raw_rows and not any(any(t != 0 for t in row["tau"]) for row in raw_rows):
        warnings.append(
            "monitor 未提供 jointTorque/torque；力矩全零，请用 dry_run 演示或确认固件暴露力矩"
        )

    _recompute_qd_qdd_from_q(raw_rows, dt_fallback=dt, smooth_q=False)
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
        "excitation": "joint_lerp_start_goal",
        "tau_unit": tau_unit,
        "n_samples": len(samples),
        "dt": dt,
        "duration_s": duration_s,
        "q_start": list(q_start),
        "q_goal": list(q_goal),
        "goto_start_first": bool(goto_start_first),
        "n_approach_samples": len(approach_rows),
        "n_motion_commands": len(motion_rows),
        "command_log_preview": cmd_log[:8] + ([{"…": len(cmd_log)}] if len(cmd_log) > 8 else []),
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
    q_start: Optional[list[float]] = None,
    q_goal: Optional[list[float]] = None,
    goto_start_first: bool = True,
    near_start_deg: float = 3.0,
) -> dict[str, Any]:
    """Collect dynamics samples.

    Live / dry_run with q_start+q_goal: white-box joint lerp while sampling.
    dry_run without poses: legacy sinusoidal synthetic (demo only).
    """
    has_poses = q_start is not None and q_goal is not None
    if has_poses:
        qs = _as_joint_vec(q_start, n_joints=num_joints, name="q_start")
        qg = _as_joint_vec(q_goal, n_joints=num_joints, name="q_goal")
        if dry_run:
            truth, samples = synthesize_path_samples(
                qs,
                qg,
                duration_s=duration_s,
                dt=dt,
                include_gravity=include_gravity,
            )
            return {
                "ok": True,
                "samples": samples,
                "source": "dry_run",
                "excitation": "joint_lerp_start_goal",
                "tau_unit": "nm",
                "n_samples": len(samples),
                "dt": dt,
                "duration_s": duration_s,
                "q_start": qs,
                "q_goal": qg,
                "synthetic_truth": truth,
                "warnings": [],
            }
        return _record_live_motion(
            q_start=qs,
            q_goal=qg,
            duration_s=duration_s,
            dt=dt,
            robot_ip=robot_ip,
            num_joints=num_joints,
            goto_start_first=goto_start_first,
            near_start_deg=near_start_deg,
        )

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
            "excitation": "sinusoidal",
            "tau_unit": "nm",
            "n_samples": len(samples),
            "dt": dt,
            "duration_s": duration_s,
            "synthetic_truth": truth,
            "warnings": [
                "未提供 q_start/q_goal，使用正弦合成演示；真机请填写起终点"
            ],
        }

    raise Ec616ExecutorError(
        "config",
        "真机采数必须提供 q_start 与 q_goal（白盒关节插值运动）",
    )