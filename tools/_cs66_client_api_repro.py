"""Upload client-owned CS66 pack (local URDF/STL), plan, download multi-cam MP4."""
from __future__ import annotations

import json
import math
import urllib.error
import urllib.request
from pathlib import Path

BASE = "http://127.0.0.1:7050"
CASE = Path(r"c:\Users\user\Desktop\arm-client\config\cases\cs66_client")
ROBOT = CASE / "robot.yaml"
URDF = CASE / "models" / "cs66" / "cs66.urdf"
MESH = CASE / "models" / "cs66" / "meshes"
VIDEO_OUT = CASE / "cs66_client_playback.mp4"
PROFILE_ID = "cs66_client"

TOOL_MESHES = [
    MESH / "efg_c65_base.STL",
    MESH / "efg_c65_left_finger_base.STL",
    MESH / "efg_c65_right_finger_base.STL",
    MESH / "efg_c65_left_fingertip.STL",
    MESH / "efg_c65_right_fingertip.STL",
    MESH / "efg_c65_camera_bracket.STL",
    MESH / "efg_c65_camera_clamp.STL",
]

START = [3.0423, -1.8483, 1.8505, -2.771, 4.6625, 0.006]
GOAL = [3.034, -2.0041, 1.9962, -1.5091, 4.7527, 0.0061]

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
            CALLS.append({"method": method, "path": path, "status": resp.status, "body": body})
            print(f"OK {method} {path} -> {resp.status}")
            return out if isinstance(out, dict) else {"_raw": out}
    except urllib.error.HTTPError as e:
        raw = e.read().decode("utf-8", errors="replace")
        CALLS.append(
            {"method": method, "path": path, "status": e.code, "body": body, "error": raw[:800]}
        )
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
        with urllib.request.urlopen(req, timeout=600) as resp:
            blob = resp.read()
            out_file.write_bytes(blob)
            meta = {
                "method": "POST",
                "path": path,
                "status": resp.status,
                "body": body,
                "saved_to": str(out_file),
                "size_bytes": len(blob),
                "x_video_renderer": resp.headers.get("X-Video-Renderer"),
                "x_video_duration_s": resp.headers.get("X-Video-Duration-S"),
            }
            CALLS.append(
                {
                    k: meta[k]
                    for k in (
                        "method",
                        "path",
                        "status",
                        "body",
                        "saved_to",
                        "size_bytes",
                        "x_video_renderer",
                    )
                }
            )
            print(
                f"OK POST {path} -> {resp.status} saved {out_file} "
                f"({len(blob)} bytes, renderer={meta['x_video_renderer']})"
            )
            return meta
    except urllib.error.HTTPError as e:
        raw = e.read().decode("utf-8", errors="replace")
        CALLS.append({"method": "POST", "path": path, "status": e.code, "body": body, "error": raw[:800]})
        print(f"FAIL POST {path} -> {e.code}\n{raw[:800]}")
        raise SystemExit(1) from e


def main() -> None:
    assert ROBOT.is_file(), ROBOT
    assert URDF.is_file(), URDF
    for p in TOOL_MESHES:
        assert p.is_file(), p

    # 1) User profile from local robot.yaml (explicit paths; no server models)
    created = call(
        "POST",
        "/api/runtime/profiles",
        {
            "id": PROFILE_ID,
            "label": "CS66 (client pack)",
            "description": "Client-owned CS66+EFG meshes; id aliases away from elite_cs66",
            "from_path": str(ROBOT),
            "scene": {
                "frame": "world",
                "collision_mode": "mesh",
                "check_self_collision": True,
                "obstacles": [
                    {
                        "id": "table",
                        "type": "aabb",
                        "enabled": True,
                        "xyz": [0.45, 0.10, 0.05],
                        "rpy": [0.0, 0.0, 0.0],
                        "size": [0.35, 0.40, 0.08],
                    },
                    {
                        "id": "pillar",
                        "type": "aabb",
                        "enabled": True,
                        "xyz": [0.28, -0.15, 0.35],
                        "rpy": [0.0, 0.0, 0.0],
                        "size": [0.10, 0.10, 0.40],
                    },
                ],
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
    print("profile=", created.get("id") or PROFILE_ID)

    loaded = call("POST", "/api/runtime/load-case", {"path": str(CASE)})
    print("load-case ok=", loaded.get("ok"))

    mesh_paths = [str(p) for p in TOOL_MESHES]
    tool = call(
        "PUT",
        "/api/model/tool",
        {
            "enabled": True,
            "name": "efg_c65_client",
            "type": "aabb",
            "use_mesh": True,
            "pose": {"xyz": [0.0157, -0.0080, 0.1838], "rpy": [0.0, 0.0, 0.0]},
            "radius": 0.2034,
            "size": [0.1215, 0.1060, 0.3735],
            "mesh_unit": "m",
            "mesh_paths": mesh_paths,
        },
    )
    urls = (tool.get("mesh_summary") or {}).get("urls") or []
    print("tool ready=", tool.get("mesh_ready"), "n=", (tool.get("mesh_summary") or {}).get("n_meshes"))
    for u in urls:
        print("  tool url=", u)
        # Server builtin mount is exactly "/models/cs66/..."; session assets are "/api/runtime/assets/..."
        if str(u).startswith("/models/cs66"):
            raise SystemExit("UNEXPECTED: tool still using server /models/cs66")
        if "/api/runtime/assets/" not in str(u):
            raise SystemExit(f"UNEXPECTED: tool url not session asset: {u}")

    scene = call(
        "PUT",
        "/api/scene?persist=false",
        {
            "frame": "world",
            "collision_mode": "mesh",
            "check_self_collision": True,
            "obstacles": [
                {
                    "id": "table",
                    "type": "aabb",
                    "enabled": True,
                    "xyz": [0.45, 0.10, 0.05],
                    "rpy": [0.0, 0.0, 0.0],
                    "size": [0.35, 0.40, 0.08],
                },
                {
                    "id": "pillar",
                    "type": "aabb",
                    "enabled": True,
                    "xyz": [0.28, -0.15, 0.35],
                    "rpy": [0.0, 0.0, 0.0],
                    "size": [0.10, 0.10, 0.40],
                },
            ],
        },
    )
    print("scene n_obs=", len(scene.get("obstacles") or []))

    fk = call("POST", "/api/model/fk", {"q": START})
    preview = call("POST", "/api/model/preview_fk", {"q": START})
    urdf = preview.get("urdf") or (preview.get("viz") or {}).get("urdf")
    print("fk ee=", fk.get("ee") or (fk.get("pose") or {}).get("xyz"), "urdf=", urdf)
    if urdf and str(urdf).startswith("/models/cs66"):
        raise SystemExit("UNEXPECTED: preview still using server /models/cs66 urdf")
    if not urdf or "/api/runtime/assets/" not in str(urdf):
        raise SystemExit(f"UNEXPECTED: expected session asset urdf, got {urdf}")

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
        "n_wp=",
        (plan.get("metrics") or {}).get("n_waypoints"),
        "msg=",
        (plan.get("metrics") or {}).get("message"),
    )
    if not plan.get("success"):
        raise SystemExit(2)

    traj = call("GET", "/api/plan/last/trajectory?include_samples=false")
    print("traj duration=", traj.get("duration"), "n_samples=", traj.get("n_samples"))

    video_body = {
        "source": "trajectory",
        "speed": 0.5,
        "fps": 20,
        "width": 1600,
        "height": 900,
        "cameras": ["iso", "front", "side", "top"],
        "layout": "grid",
        "show_path": True,
        "show_traj": True,
        "max_duration_s": 120,
        "job_id": plan.get("job_id"),
    }
    vmeta = download_video("/api/plan/last/video", video_body, VIDEO_OUT)
    if (vmeta.get("x_video_renderer") or "").lower() != "canvas":
        print("retry video (want canvas, got", vmeta.get("x_video_renderer"), ")")
        vmeta = download_video("/api/plan/last/video", video_body, VIDEO_OUT)
    print("video renderer=", vmeta.get("x_video_renderer"), "bytes=", vmeta.get("size_bytes"))

    out = CASE / "_api_repro_calls.json"
    out.write_text(json.dumps(CALLS, ensure_ascii=False, indent=2), encoding="utf-8")
    print("wrote", out)
    print("REPRO_OK", PROFILE_ID, "local_meshes", len(TOOL_MESHES))


if __name__ == "__main__":
    main()
