"""G5 — prepare flange/TCP calibration materials for Planner analyze."""

from __future__ import annotations

from typing import Any, Optional, Sequence

from arm_client.http_client import ArmHttp


def catalog() -> dict[str, Any]:
    return {
        "ok": True,
        "modes": [
            {
                "id": "fk_self",
                "label": "FK 自洽（流水线）",
                "desc": "模型法兰/TCP 当作实测；残差≈0，验交卷链路",
            },
            {
                "id": "fk_offset",
                "label": "FK + 故意偏移",
                "desc": "在法兰/TCP 上叠加 offset，期望超差 FAIL",
            },
            {
                "id": "manual",
                "label": "手填实测",
                "desc": "points 含 measured_flange / measured_tcp + 顶层 tcp",
            },
        ],
        "fields": {
            "tcp": "{enabled?, pose:{xyz,rpy}} 法兰系工具；省略则用构型 tool",
            "measured_flange": "{xyz,rpy?} 或 xyz[]",
            "measured_tcp": "{xyz,rpy?} 或 xyz[]",
        },
        "note": "无工具可只交 measured_flange；有工具建议法兰+TCP 都交",
    }


def _fk_model(
    http: ArmHttp,
    q: Sequence[float],
    *,
    tcp: Optional[dict[str, Any]] = None,
) -> dict[str, Any]:
    body: dict[str, Any] = {"q": [float(x) for x in q]}
    if tcp is not None:
        body["tcp"] = tcp
    r = http.call(
        "POST",
        "/api/model/calibration/fk-check",
        json_body=body,
        expect={200},
    )
    payload = r.response_json if isinstance(r.response_json, dict) else {}
    if r.status != 200:
        raise RuntimeError(
            f"fk-check HTTP {r.status}: {payload.get('message') or payload}"
        )
    return payload


def _get_calibration(http: ArmHttp) -> dict[str, Any]:
    r = http.call("GET", "/api/model/calibration", expect={200})
    return r.response_json if isinstance(r.response_json, dict) else {}


def _tcp_from_calib(calib: dict[str, Any], override: Any) -> dict[str, Any]:
    if isinstance(override, dict) and (
        override.get("pose") is not None or override.get("xyz") is not None
    ):
        pose = override.get("pose") if isinstance(override.get("pose"), dict) else override
        xyz = list(pose.get("xyz") or [0.0, 0.0, 0.0])
        rpy = list(pose.get("rpy") or [0.0, 0.0, 0.0])
        return {
            "enabled": bool(override.get("enabled", True)),
            "pose": {"xyz": [float(x) for x in xyz[:3]], "rpy": [float(x) for x in rpy[:3]]},
            "source": "materials",
        }
    tool = calib.get("tool") if isinstance(calib.get("tool"), dict) else {}
    if tool.get("enabled"):
        pose = tool.get("pose") if isinstance(tool.get("pose"), dict) else {}
        xyz = list(pose.get("xyz") or [0.0, 0.0, 0.09])
        rpy = list(pose.get("rpy") or [0.0, 0.0, 0.0])
        return {
            "enabled": True,
            "name": tool.get("name") or "tool",
            "pose": {"xyz": [float(x) for x in xyz[:3]], "rpy": [float(x) for x in rpy[:3]]},
            "source": "robot.tool",
        }
    return {
        "enabled": False,
        "pose": {"xyz": [0.0, 0.0, 0.0], "rpy": [0.0, 0.0, 0.0]},
        "source": "identity",
    }


def _apply_tcp(flange_xyz: list[float], flange_rpy: list[float], tcp: dict[str, Any]) -> dict[str, Any]:
    """flange × tcp → tcp pose (xyz/rpy). Uses same convention as planner."""
    import math

    import numpy as np

    def rpy_to_R(rpy: Sequence[float]) -> np.ndarray:
        r, p, y = [float(v) for v in rpy]
        cr, sr = math.cos(r), math.sin(r)
        cp, sp = math.cos(p), math.sin(p)
        cy, sy = math.cos(y), math.sin(y)
        return np.array(
            [
                [cy * cp, cy * sp * sr - sy * cr, cy * sp * cr + sy * sr],
                [sy * cp, sy * sp * sr + cy * cr, sy * sp * cr - cy * sr],
                [-sp, cp * sr, cp * cr],
            ],
            dtype=float,
        )

    def R_to_rpy(R: np.ndarray) -> list[float]:
        sp = float(np.clip(-R[2, 0], -1.0, 1.0))
        pitch = math.asin(sp)
        if abs(math.cos(pitch)) < 1e-8:
            roll = 0.0
            yaw = math.atan2(-R[0, 1], R[1, 1])
        else:
            roll = math.atan2(R[2, 1], R[2, 2])
            yaw = math.atan2(R[1, 0], R[0, 0])
        return [roll, pitch, yaw]

    Rf = rpy_to_R(flange_rpy)
    tf = np.asarray(flange_xyz, dtype=float).reshape(3)
    pose = (tcp or {}).get("pose") or {}
    Rt = rpy_to_R(pose.get("rpy") or [0, 0, 0])
    tt = np.asarray(pose.get("xyz") or [0, 0, 0], dtype=float).reshape(3)
    Rw = Rf @ Rt
    tw = Rf @ tt + tf
    return {"xyz": [float(x) for x in tw], "rpy": R_to_rpy(Rw)}


def _offset_pose(pose: dict[str, Any], off: list[float]) -> dict[str, Any]:
    xyz = list(pose.get("xyz") or [0, 0, 0])
    return {
        "xyz": [xyz[0] + off[0], xyz[1] + off[1], xyz[2] + off[2]],
        "rpy": list(pose["rpy"]) if pose.get("rpy") is not None else None,
    }


def _normalize_manual_pose(raw: Any) -> Optional[dict[str, Any]]:
    if raw is None:
        return None
    if isinstance(raw, (list, tuple)) and len(raw) >= 3:
        return {"xyz": [float(raw[0]), float(raw[1]), float(raw[2])], "rpy": None}
    if isinstance(raw, dict):
        xyz = raw.get("xyz")
        if xyz is None:
            return None
        out: dict[str, Any] = {
            "xyz": [float(xyz[0]), float(xyz[1]), float(xyz[2])],
            "rpy": None,
        }
        if raw.get("rpy") is not None:
            rpy = raw["rpy"]
            out["rpy"] = [float(rpy[0]), float(rpy[1]), float(rpy[2])]
        return out
    return None


def prepare_materials(
    *,
    base_url: str = "http://127.0.0.1:7050",
    timeout_s: float = 60.0,
    mode: str = "fk_self",
    qs: Optional[list[dict[str, Any]]] = None,
    points: Optional[list[dict[str, Any]]] = None,
    tcp: Optional[dict[str, Any]] = None,
    offset_xyz: Optional[list[float]] = None,
    pos_err_m_max: float = 0.005,
    rot_err_rad_max: float = 0.02,
    include_snapshot: bool = True,
    label: Optional[str] = None,
    compare_before: Optional[list[dict[str, Any]]] = None,
) -> dict[str, Any]:
    """Build G5 materials with tcp + measured_flange / measured_tcp."""
    mode = str(mode or "fk_self").strip().lower()
    off = [float(x) for x in (offset_xyz or [0.02, 0.0, 0.0])]
    if len(off) < 3:
        off = (off + [0.0, 0.0, 0.0])[:3]

    built: list[dict[str, Any]] = []
    warnings: list[str] = []
    tcp_out: dict[str, Any]

    if mode == "manual":
        src = points or []
        if not src:
            return {
                "ok": False,
                "error": "manual 需要 points[{id,q,measured_flange? ,measured_tcp?}]",
                "materials": None,
            }
        with ArmHttp(base_url, timeout_s=timeout_s) as http:
            calib = _get_calibration(http)
        tcp_out = _tcp_from_calib(calib, tcp)
        for i, p in enumerate(src):
            if not isinstance(p, dict) or p.get("q") is None:
                warnings.append(f"跳过无效点[{i}]")
                continue
            mf = _normalize_manual_pose(p.get("measured_flange"))
            mt = _normalize_manual_pose(p.get("measured_tcp"))
            # legacy
            if mf is None and p.get("measured_xyz") is not None:
                mf = _normalize_manual_pose(
                    {
                        "xyz": p["measured_xyz"],
                        "rpy": p.get("measured_rpy"),
                    }
                )
            if mf is None and mt is None:
                warnings.append(f"跳过点[{i}]：缺 measured_flange/tcp")
                continue
            built.append(
                {
                    "id": str(p.get("id") or f"p{i}"),
                    "label": p.get("label") or p.get("id") or f"p{i}",
                    "q": [float(x) for x in p["q"]],
                    "measured_flange": mf,
                    "measured_tcp": mt,
                }
            )
    else:
        samples = qs or []
        if not samples:
            return {
                "ok": False,
                "error": "需要 qs[{id,q}]",
                "materials": None,
            }
        with ArmHttp(base_url, timeout_s=timeout_s) as http:
            calib = _get_calibration(http)
            tcp_out = _tcp_from_calib(calib, tcp)
            for i, sample in enumerate(samples):
                if not isinstance(sample, dict) or sample.get("q") is None:
                    warnings.append(f"跳过无效 qs[{i}]")
                    continue
                q = [float(x) for x in sample["q"]]
                sid = str(sample.get("id") or f"p{i}")
                try:
                    fk = _fk_model(http, q, tcp=tcp_out)
                except Exception as exc:  # noqa: BLE001
                    return {
                        "ok": False,
                        "error": f"{sid}: {exc}",
                        "materials": None,
                        "warnings": warnings,
                    }
                fl = fk.get("flange") if isinstance(fk.get("flange"), dict) else {}
                tip = fk.get("tcp_pose") if isinstance(fk.get("tcp_pose"), dict) else {}
                fl_model = fl.get("model") if isinstance(fl.get("model"), dict) else {}
                tip_model = tip.get("model") if isinstance(tip.get("model"), dict) else {}
                # 兼容旧 fk-check：仅 model_ee / model_pose
                legacy = (
                    fk.get("model_pose")
                    if isinstance(fk.get("model_pose"), dict)
                    else {}
                )
                flange_xyz = list(
                    fl_model.get("xyz")
                    or fk.get("model_ee")
                    or legacy.get("xyz")
                    or []
                )
                flange_rpy = list(
                    fl_model.get("rpy") or legacy.get("rpy") or [0.0, 0.0, 0.0]
                )
                if len(flange_xyz) < 3:
                    return {
                        "ok": False,
                        "error": f"{sid}: fk-check 无 flange 模型位姿",
                        "materials": None,
                    }
                flange_pose = {
                    "xyz": [float(x) for x in flange_xyz[:3]],
                    "rpy": [float(x) for x in flange_rpy[:3]],
                }
                if tip_model.get("xyz") is not None:
                    tip_pose = {
                        "xyz": [float(x) for x in tip_model["xyz"][:3]],
                        "rpy": [
                            float(x)
                            for x in (tip_model.get("rpy") or [0.0, 0.0, 0.0])[:3]
                        ],
                    }
                else:
                    tip_pose = _apply_tcp(
                        flange_pose["xyz"], flange_pose["rpy"], tcp_out
                    )
                if mode == "fk_offset":
                    flange_pose = _offset_pose(flange_pose, off)
                    tip_pose = _offset_pose(tip_pose, off)
                built.append(
                    {
                        "id": sid,
                        "label": sample.get("label") or sid,
                        "q": q,
                        "measured_flange": flange_pose,
                        "measured_tcp": tip_pose
                        if tcp_out.get("enabled")
                        else None,
                    }
                )

    if not built:
        return {
            "ok": False,
            "error": "未生成任何有效点",
            "materials": None,
            "warnings": warnings,
        }

    materials: dict[str, Any] = {
        "tcp": tcp_out,
        "points": built,
        "pos_err_m_max": float(pos_err_m_max),
        "rot_err_rad_max": float(rot_err_rad_max),
        "include_snapshot": bool(include_snapshot),
        "measured_source": mode,
        "label": label or mode,
    }
    if compare_before:
        materials["compare_before"] = compare_before

    return {
        "ok": True,
        "mode": mode,
        "n_points": len(built),
        "tcp": tcp_out,
        "offset_xyz": off if mode == "fk_offset" else None,
        "points_preview": built,
        "materials": materials,
        "warnings": warnings,
        "note": (
            "已写入 tcp + measured_flange"
            + (
                " + measured_tcp"
                if tcp_out.get("enabled")
                else "（无工具：不交 measured_tcp）"
            )
        ),
    }
