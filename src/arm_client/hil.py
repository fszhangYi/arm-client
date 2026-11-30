"""EC616 R4 HIL / regression runner (default dry_run).

Loads fixed manifest + scene, plans on Planner, runs inject matrix on client.
"""
from __future__ import annotations

import copy
import math
from pathlib import Path
from typing import Any, Optional

import yaml

from arm_client.ec616_executor import run_ec616_pull_commands
from arm_client.ec616_safety import ESTOP, MAX_DELTA, SOFT_LIMIT, TRACKING_LAG
from arm_client.http_client import ArmHttp
from arm_client.paths import project_root


DEFAULT_MANIFEST = project_root() / "config" / "hil" / "ec616_r4" / "manifest.yaml"


def hil_pack_dir(manifest_path: Path | None = None) -> Path:
    p = Path(manifest_path) if manifest_path else DEFAULT_MANIFEST
    return p.resolve().parent


def load_manifest(path: Path | None = None) -> dict[str, Any]:
    p = Path(path) if path else DEFAULT_MANIFEST
    data = yaml.safe_load(p.read_text(encoding="utf-8")) or {}
    data["_path"] = str(p.resolve())
    data["_dir"] = str(p.resolve().parent)
    return data


def load_scene(manifest: dict[str, Any]) -> dict[str, Any]:
    name = str(manifest.get("scene") or "scene.yaml")
    path = Path(manifest["_dir"]) / name
    return yaml.safe_load(path.read_text(encoding="utf-8")) or {}


def list_scenarios(
    manifest: dict[str, Any], *, include_optional: bool = False
) -> list[dict[str, Any]]:
    out = list(manifest.get("scenarios") or [])
    if include_optional:
        out.extend(list(manifest.get("optional") or []))
    return out


def _mutate_max_delta(commands: list[dict[str, Any]]) -> list[dict[str, Any]]:
    cmds = copy.deepcopy(commands)
    tt = [c for c in cmds if str(c.get("op")) == "tt_add_joint"]
    if len(tt) < 3:
        # force a jump on the last stream point vs previous
        for c in cmds:
            if str(c.get("op")) == "tt_add_joint":
                q = list(c.get("joints_rad") or [0.0] * 6)
                q[0] = float(q[0]) + math.radians(30.0)
                c["joints_rad"] = q
                c["joints_deg"] = [round(math.degrees(x), 4) for x in q]
                break
        return cmds
    # Mid-stream: keep previous small, next jumps hard.
    mid = tt[len(tt) // 2]
    q = list(mid.get("joints_rad") or [0.0] * 6)
    q[0] = float(q[0]) + math.radians(25.0)
    mid["joints_rad"] = q
    mid["joints_deg"] = [round(math.degrees(x), 4) for x in q]
    mid["max_delta_deg"] = float(mid.get("max_delta_deg") or 2.0)
    return cmds


def _mutate_soft_limit(commands: list[dict[str, Any]]) -> list[dict[str, Any]]:
    cmds = copy.deepcopy(commands)
    for c in cmds:
        if str(c.get("op")) != "tt_add_joint":
            continue
        # Joint3 soft limit ≈ ±2.72 rad on EC616
        q = list(c.get("joints_rad") or [0.0] * 6)
        while len(q) < 6:
            q.append(0.0)
        q[2] = 3.5
        c["joints_rad"] = q
        c["joints_deg"] = [round(math.degrees(x), 4) for x in q]
        # Also loosen max_delta so soft_limit trips first after first frame.
        c["max_delta_deg"] = 180.0
        break
    return cmds


def _prepare_plan(
    http: ArmHttp,
    manifest: dict[str, Any],
    *,
    profile_id: Optional[str] = None,
) -> dict[str, Any]:
    pid = str(profile_id or manifest.get("profile_id") or "elite_ec616")
    scene = load_scene(manifest)
    loaded = http.call(
        "POST", "/api/runtime/load-profile", json_body={"id": pid}, expect={200}
    )
    if not loaded.ok:
        return {"ok": False, "stage": "load-profile", "detail": loaded.to_dict()}

    put_scene = http.call("PUT", "/api/scene", json_body=scene, expect={200})
    if not put_scene.ok:
        return {"ok": False, "stage": "scene", "detail": put_scene.to_dict()}

    start = list(manifest.get("start_q") or [])
    goal = list(manifest.get("goal_q") or [])
    profile = (loaded.response_json or {}).get("profile") or {}
    if not start:
        start = list(profile.get("start_q") or [])
    if not goal:
        goal = list(profile.get("goal_q") or [])

    plan = http.call(
        "POST",
        "/api/plan/run",
        json_body={
            "start": start,
            "goal": goal,
            "params": {
                "algorithm": str(manifest.get("algorithm") or "bi_rrt"),
                "seed": int(manifest.get("seed") or 7),
                "max_iterations": int(manifest.get("max_iterations") or 8000),
                "timeout_s": float(manifest.get("timeout_s") or 60),
            },
        },
        expect={200},
    )
    if not plan.ok:
        return {"ok": False, "stage": "plan", "detail": plan.to_dict()}
    body = plan.response_json if isinstance(plan.response_json, dict) else {}
    success = bool(body.get("success", True))
    if body.get("ok") is False:
        success = False
    if not success and not (body.get("path") or body.get("job_id")):
        return {"ok": False, "stage": "plan", "detail": body}

    n_obs = len((scene.get("obstacles") or []))
    return {
        "ok": True,
        "profile_id": pid,
        "job_id": body.get("job_id"),
        "n_obstacles": n_obs,
        "seed": int(manifest.get("seed") or 7),
        "start_q": start,
        "goal_q": goal,
        "plan": {
            "success": True,
            "job_id": body.get("job_id"),
            "n_waypoints": len(body.get("path") or []),
        },
    }


def run_scenario(
    scenario: dict[str, Any],
    *,
    base_url: str = "http://127.0.0.1:7050",
    dry_run: bool = True,
    robot_ip: Optional[str] = None,
    manifest: Optional[dict[str, Any]] = None,
    timeout_s: float = 180.0,
) -> dict[str, Any]:
    """Run one R4 scenario; returns ok + evidence."""
    man = manifest or load_manifest()
    sid = str(scenario.get("id") or "unknown")
    inject = str(scenario.get("inject") or "none").lower()
    thr = dict(man.get("thresholds") or {})
    e_max = float(scenario.get("e_max_deg", thr.get("e_max_deg", 3.0)))
    debounce = int(scenario.get("fault_debounce", thr.get("fault_debounce", 3)))
    lag_max = float(scenario.get("lag_max_s", thr.get("lag_max_s", 0.2)))
    adapter = str(
        scenario.get("adapter_id") or man.get("adapter_id") or "ec616_tt"
    )
    profile = str(scenario.get("profile_id") or man.get("profile_id") or "elite_ec616")

    out: dict[str, Any] = {
        "ok": False,
        "scenario": sid,
        "inject": inject,
        "dry_run": dry_run,
        "adapter_id": adapter,
        "profile_id": profile,
    }

    with ArmHttp(base_url, timeout_s=timeout_s) as http:
        # Optional CS66 contrast: only check dialect, no EC inject matrix.
        if inject == "none" and scenario.get("expect_dialect"):
            loaded = http.call(
                "POST",
                "/api/runtime/load-profile",
                json_body={"id": profile},
                expect={200},
            )
            if not loaded.ok:
                out["error"] = "load-profile failed"
                out["detail"] = loaded.to_dict()
                return out
            # Need a trajectory — use profile start/goal short plan
            prof = (loaded.response_json or {}).get("profile") or {}
            plan = http.call(
                "POST",
                "/api/plan/run",
                json_body={
                    "start": prof.get("start_q"),
                    "goal": prof.get("goal_q"),
                    "params": {
                        "algorithm": "bi_rrt",
                        "seed": 7,
                        "max_iterations": 5000,
                        "timeout_s": 45,
                    },
                },
                expect={200},
            )
            if not plan.ok:
                out["error"] = "cs66 plan failed"
                out["detail"] = plan.to_dict()
                return out
            preview = http.call(
                "POST",
                "/api/execution/export",
                json_body={"adapter_id": adapter, "max_commands": 40},
                expect={200},
            )
            cmds = list(((preview.response_json or {}) if preview.ok else {}).get("commands") or [])
            ops = [str(c.get("op")) for c in cmds]
            expect_op = str(scenario.get("expect_dialect"))
            hit = any(expect_op in op for op in ops)
            out["ops_head"] = ops[:8]
            out["ok"] = bool(hit)
            if not hit:
                out["error"] = f"expected dialect op containing {expect_op}"
            return out

        prep = _prepare_plan(http, man, profile_id=profile)
        out["prep"] = {
            k: prep.get(k)
            for k in ("job_id", "n_obstacles", "seed", "profile_id", "plan")
            if k in prep
        }
        if not prep.get("ok"):
            out["error"] = f"prep failed at {prep.get('stage')}"
            out["detail"] = prep.get("detail")
            return out

        # R3 check (L1+L2) before export for most scenarios.
        execu = http.call(
            "POST",
            "/api/execution/executability",
            json_body={"adapter_id": adapter, "include_tt": True},
            expect={200},
        )
        exec_body = execu.response_json if isinstance(execu.response_json, dict) else {}
        out["executability"] = {
            "ok": bool(exec_body.get("ok")),
            "n_faults": exec_body.get("n_faults"),
            "peaks": exec_body.get("peaks"),
        }

        if inject == "exec_gate":
            gated = http.call(
                "POST",
                "/api/execution/export",
                json_body={
                    "adapter_id": adapter,
                    "max_commands": 200,
                    "require_executable": True,
                    "stream_max_rad_s": 1e-9,
                    "max_delta_deg": 0.0001,
                },
                expect={409, 200},
            )
            out["export_status"] = gated.status
            out["export"] = gated.response_json
            expect_http = int(scenario.get("expect_http") or 409)
            expect_err = str(scenario.get("expect_error") or "not_executable")
            body = gated.response_json if isinstance(gated.response_json, dict) else {}
            out["ok"] = gated.status == expect_http and str(body.get("error")) == expect_err
            if not out["ok"]:
                out["error"] = (
                    f"expected HTTP {expect_http} error={expect_err}, "
                    f"got {gated.status} {body.get('error')}"
                )
            return out

        require_exec = bool(scenario.get("require_executable", False))
        exported = http.call(
            "POST",
            "/api/execution/export",
            json_body={
                "adapter_id": adapter,
                "max_commands": 20000,
                "require_executable": require_exec,
            },
            expect={200},
        )
        if not exported.ok:
            out["error"] = "export failed"
            out["detail"] = exported.to_dict()
            return out
        exp_body = exported.response_json if isinstance(exported.response_json, dict) else {}
        commands = list(exp_body.get("commands") or [])
        if any(str(c.get("op")) == "writeServoj" for c in commands):
            out["error"] = "EC export contains writeServoj"
            return out
        if not any(str(c.get("op")) == "tt_add_joint" for c in commands):
            out["error"] = "export missing tt_add_joint"
            out["ops_head"] = [c.get("op") for c in commands[:8]]
            return out

        if inject == "max_delta":
            commands = _mutate_max_delta(commands)
        elif inject == "soft_limit":
            commands = _mutate_soft_limit(commands)

        bias = float(scenario.get("tracking_bias_rad") or 0.0)
        estop_at = scenario.get("estop_after_s")
        if inject == "tracking_lag" and bias <= 0:
            bias = 0.08
        if inject == "estop" and estop_at is None:
            estop_at = 0.05

        # Clear prior estop latch so inject is clean.
        try:
            from arm_client.robot_monitor import get_robot_monitor

            get_robot_monitor().clear_estop()
        except Exception:  # noqa: BLE001
            pass

        pull = run_ec616_pull_commands(
            commands,
            dry_run=dry_run,
            robot_ip=robot_ip,
            e_max_deg=e_max,
            fault_debounce=debounce,
            tracking_bias_rad=bias if inject == "tracking_lag" else 0.0,
            inject_estop_at_s=float(estop_at) if estop_at is not None else None,
        )
        out["execution"] = {
            "ok": pull.get("ok"),
            "stop_reason": pull.get("stop_reason"),
            "faults": pull.get("faults"),
            "n_measured": pull.get("n_measured"),
            "n_commands": pull.get("n_commands"),
        }

        report = None
        if pull.get("measured"):
            nominal = list(exp_body.get("nominal") or [])
            an = http.call(
                "POST",
                "/api/execution/sessions/analyze",
                json_body={
                    "adapter_id": adapter,
                    "measured": pull["measured"],
                    "nominal": nominal,
                    "stop_reason": pull.get("stop_reason"),
                    "e_max_deg": e_max,
                    "lag_max_s": lag_max,
                    "fault_debounce": debounce,
                },
                expect={200},
            )
            report = an.response_json if an.ok else {"ok": False, "detail": an.response_json}
            # Keep report small for UI
            if isinstance(report, dict) and isinstance(report.get("report"), dict):
                r = report["report"]
                out["analyze"] = {
                    "ok": report.get("ok"),
                    "stop_reason": r.get("stop_reason"),
                    "peak_e_q_max_deg": r.get("peak_e_q_max_deg"),
                    "fault": r.get("fault"),
                }
            else:
                out["analyze"] = report

        expect_stop = str(scenario.get("expect_stop") or "DONE")
        got = str(pull.get("stop_reason") or "")
        out["ok"] = got == expect_stop
        if not out["ok"]:
            out["error"] = f"expected stop_reason={expect_stop}, got={got}"
        # Happy path also wants executability ok
        if inject == "none" and expect_stop == "DONE":
            if not (out.get("executability") or {}).get("ok"):
                out["ok"] = False
                out["error"] = "executability L1+L2 not ok"
        return out


def run_ec616_hil(
    *,
    base_url: str = "http://127.0.0.1:7050",
    scenario: Optional[str] = None,
    all_scenarios: bool = False,
    include_optional: bool = False,
    dry_run: bool = True,
    robot_ip: Optional[str] = None,
    manifest_path: Optional[str | Path] = None,
    timeout_s: float = 180.0,
) -> dict[str, Any]:
    """Run one scenario or the default matrix."""
    man = load_manifest(Path(manifest_path) if manifest_path else None)
    scenarios = list_scenarios(man, include_optional=include_optional)
    if scenario:
        scenarios = [s for s in scenarios if str(s.get("id")) == scenario]
        if not scenarios:
            # also search optional
            scenarios = [
                s
                for s in list_scenarios(man, include_optional=True)
                if str(s.get("id")) == scenario
            ]
        if not scenarios:
            return {
                "ok": False,
                "error": f"unknown scenario: {scenario}",
                "known": [s.get("id") for s in list_scenarios(man, include_optional=True)],
            }
    elif not all_scenarios and scenarios:
        # default: full default matrix (not optional)
        pass

    results: list[dict[str, Any]] = []
    for sc in scenarios:
        results.append(
            run_scenario(
                sc,
                base_url=base_url,
                dry_run=dry_run,
                robot_ip=robot_ip,
                manifest=man,
                timeout_s=timeout_s,
            )
        )

    n_ok = sum(1 for r in results if r.get("ok"))
    return {
        "ok": n_ok == len(results) and len(results) > 0,
        "manifest_id": man.get("id"),
        "manifest_path": man.get("_path"),
        "n_scenarios": len(results),
        "n_passed": n_ok,
        "n_failed": len(results) - n_ok,
        "dry_run": dry_run,
        "results": results,
    }
