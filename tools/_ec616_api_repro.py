"""Upload EC616 via API, plan, fetch trajectory, download multi-cam MP4."""
from __future__ import annotations

import json
import math
import urllib.error
import urllib.request
from pathlib import Path

BASE = "http://127.0.0.1:7050"
CASE = Path(r"c:\Users\user\Desktop\arm-client\config\cases\elite_ec616")
ROBOT = CASE / "robot.yaml"
AG95 = CASE / "models" / "ec616" / "meshes" / "AG95.STL"
URDF = CASE / "models" / "ec616" / "ec616.urdf"
VIDEO_OUT = CASE / "ec616_playback.mp4"

START = [
    round(x * math.pi / 180, 12)
    for x in [178.651, -117.16, 118.141, -84.375, 89.94, -2.698]
]
GOAL = [
    round(x * math.pi / 180, 12)
    for x in [182.086, -124.934, 106.123, -86.919, 83.258, -11.985]
]

CALLS: list[dict] = []


def call(method: str, path: str, body: dict | None = None) -> dict:
    data = None if body is None else json.dumps(body).encode("utf-8")
    req = urllib.request.Request(
        BASE + path,
        data=data,
        method=method,
        headers={"Content-Type": "application/json", "Accept": "application/json"},
    )
    try:
        with urllib.request.urlopen(req, timeout=180) as resp:
            raw = resp.read().decode("utf-8")
            out = json.loads(raw) if raw else {}
            entry = {
                "method": method,
                "path": path,
                "status": resp.status,
                "body": body,
            }
            CALLS.append(entry)
            print(f"OK {method} {path} -> {resp.status}")
            return out if isinstance(out, dict) else {"_raw": out}
    except urllib.error.HTTPError as e:
        raw = e.read().decode("utf-8", errors="replace")
        CALLS.append({"method": method, "path": path, "status": e.code, "body": body, "error": raw[:800]})
        print(f"FAIL {method} {path} -> {e.code}\n{raw[:800]}")
        raise SystemExit(1) from e


def download_video(path: str, body: dict, out_file: Path) -> dict:
    data = json.dumps(body).encode("utf-8")
    req = urllib.request.Request(
        BASE + path,
        data=data,
        method="POST",
        headers={"Content-Type": "application/json", "Accept": "video/mp4,application/json"},
    )
    try:
        with urllib.request.urlopen(req, timeout=300) as resp:
            blob = resp.read()
            out_file.write_bytes(blob)
            meta = {
                "method": "POST",
                "path": path,
                "status": resp.status,
                "body": body,
                "saved_to": str(out_file),
                "size_bytes": len(blob),
                "content_type": resp.headers.get("Content-Type"),
                "x_video_job_id": resp.headers.get("X-Video-Job-Id"),
                "x_video_duration_s": resp.headers.get("X-Video-Duration-S"),
                "x_video_cameras": resp.headers.get("X-Video-Cameras"),
            }
            CALLS.append({k: meta[k] for k in ("method", "path", "status", "body", "saved_to", "size_bytes")})
            print(
                f"OK POST {path} -> {resp.status} saved {out_file} "
                f"({len(blob)} bytes, dur={meta['x_video_duration_s']}s cams={meta['x_video_cameras']})"
            )
            return meta
    except urllib.error.HTTPError as e:
        raw = e.read().decode("utf-8", errors="replace")
        CALLS.append({"method": "POST", "path": path, "status": e.code, "body": body, "error": raw[:800]})
        print(f"FAIL POST {path} -> {e.code}\n{raw[:800]}")
        raise SystemExit(1) from e


def main() -> None:
    assert ROBOT.is_file(), ROBOT
    assert AG95.is_file(), AG95
    assert URDF.is_file(), URDF

    # 1) Upload as user profile (from_path preserves viz/urdf_link_names/tool)
    created = call(
        "POST",
        "/api/runtime/profiles",
        {
            "id": "tmp_ec616_client",
            "label": "tmp EC616 (client repro)",
            "description": "temporary — delete after repro",
            "from_path": str(ROBOT),
            "scene": {
                "frame": "world",
                "collision_mode": "mesh",
                "check_self_collision": False,
                "obstacles": [],
            },
            "plan_defaults": {
                "space": "joint",
                "seed": 7,
                "max_iterations": 10000,
                "goal_tolerance": 0.12,
                "step_size": 0.18,
                "collision_resolution": 0.08,
                "timeout_s": 60,
                "return_tree": False,
                "tree_max_nodes": 2000,
                "strict_params": False,
                "default_algorithm": "bi_rrt",
                "extra": {"goal_bias": 0.25},
            },
            "start_q": START,
            "goal_q": GOAL,
            "activate": True,
            "overwrite": True,
        },
    )
    print("created id=", (created.get("id") or (created.get("activated") or {}).get("profile", {}).get("id")))

    # 2) Ensure tool AG95 mesh (explicit upload of mesh_paths)
    tool = call(
        "PUT",
        "/api/model/tool",
        {
            "enabled": True,
            "name": "dahuan_ag95",
            "type": "aabb",
            "use_mesh": True,
            "pose": {"xyz": [0.0, 0.0, 0.09], "rpy": [0.0, 0.0, 0.0]},
            "radius": 0.12,
            "size": [0.10, 0.10, 0.18],
            "mesh_unit": "m",
            "mesh_paths": [str(AG95)],
        },
    )
    print(
        "tool ready=",
        tool.get("mesh_ready"),
        "files=",
        (tool.get("mesh_summary") or {}).get("files"),
        "urls=",
        (tool.get("mesh_summary") or {}).get("urls"),
    )

    # 3) Scene (empty, mesh collision)
    scene = call(
        "PUT",
        "/api/scene?persist=false",
        {
            "frame": "world",
            "collision_mode": "mesh",
            "check_self_collision": False,
            "obstacles": [],
        },
    )
    print("scene mode=", scene.get("collision_mode"), "n_obs=", len(scene.get("obstacles") or []))

    # 4) FK smoke
    fk = call("POST", "/api/model/fk", {"q": START})
    print("fk ee=", fk.get("ee") or (fk.get("pose") or {}).get("xyz"))

    # 5) Plan
    plan = call(
        "POST",
        "/api/plan/run",
        {
            "start": START,
            "goal": GOAL,
            "params": {
                "algorithm": "bi_rrt",
                "seed": 7,
                "timeout_s": 60,
                "max_iterations": 10000,
                "goal_tolerance": 0.12,
                "step_size": 0.18,
                "collision_resolution": 0.08,
            },
        },
    )
    print(
        "plan success=",
        plan.get("success"),
        "job_id=",
        plan.get("job_id"),
        "algo=",
        plan.get("algorithm"),
        "n_wp=",
        len(plan.get("path") or []),
        "msg=",
        (plan.get("metrics") or {}).get("message"),
    )
    if not plan.get("success"):
        raise SystemExit(2)

    # 6) Results
    last = call("GET", "/api/plan/last")
    traj = call("GET", "/api/plan/last/trajectory?include_samples=false")
    print(
        "traj duration=",
        traj.get("duration"),
        "n_samples=",
        traj.get("n_samples"),
        "collision_ok=",
        (traj.get("collision_verify") or {}).get("ok"),
    )

    # 6c) Multi-camera video download (POST /api/plan/last/video → MP4)
    video_body = {
        "source": "trajectory",
        "speed": 1.0,
        "fps": 24,
        "width": 1280,
        "height": 720,
        "cameras": ["iso", "front", "side", "top"],
        "layout": "grid",
        "show_path": True,
        "show_traj": True,
        "max_duration_s": 60,
        "job_id": plan.get("job_id"),
    }
    vmeta = download_video("/api/plan/last/video", video_body, VIDEO_OUT)
    print("video file=", VIDEO_OUT, "bytes=", vmeta.get("size_bytes"))

    # 7) Cleanup temp profile (optional for manual repro — keep listed then delete)
    deleted = call("DELETE", "/api/runtime/profiles/tmp_ec616_client")
    print("cleanup", deleted.get("ok"), deleted.get("id"))

    # Write call log next to case pack
    out = CASE / "_api_repro_calls.json"
    out.write_text(json.dumps(CALLS, ensure_ascii=False, indent=2), encoding="utf-8")
    print("wrote", out)
    print("REPRO_OK")


if __name__ == "__main__":
    main()
