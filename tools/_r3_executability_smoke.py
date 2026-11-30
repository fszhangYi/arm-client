"""R3 smoke: call Planner executability APIs (no hardware).

Requires arm-planner listening on --base (default http://127.0.0.1:7050).
"""
from __future__ import annotations

import argparse
import json
import sys
import urllib.error
import urllib.request


def _call(base: str, method: str, path: str, body: dict | None = None, timeout: float = 120.0):
    url = base.rstrip("/") + path
    data = None
    headers = {"Accept": "application/json"}
    if body is not None:
        data = json.dumps(body).encode("utf-8")
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8")
            return resp.status, json.loads(raw) if raw else {}
    except urllib.error.HTTPError as e:
        raw = e.read().decode("utf-8", errors="replace")
        try:
            payload = json.loads(raw) if raw else {}
        except json.JSONDecodeError:
            payload = {"raw": raw}
        return int(e.code), payload


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--base", default="http://127.0.0.1:7050")
    args = ap.parse_args()
    base = args.base

    st, health = _call(base, "GET", "/api/health")
    if st != 200:
        print("FAIL health", st, health)
        return 1
    print("OK health")

    st, _ = _call(base, "POST", "/api/runtime/load-profile", {"id": "elite_ec616"})
    if st != 200:
        print("FAIL load-profile", st)
        return 1
    print("OK load elite_ec616")

    start = [
        3.11804816198,
        -2.044827751637,
        2.061949431599,
        -1.47262155637,
        1.569749129244,
        -0.047088983219,
    ]
    goal = [
        3.178000221786,
        -2.180509647687,
        1.852195762094,
        -1.517022732541,
        1.453126228625,
        -0.209177710852,
    ]
    st, plan = _call(
        base,
        "POST",
        "/api/plan/run",
        {
            "start": start,
            "goal": goal,
            "params": {
                "algorithm": "bi_rrt",
                "seed": 7,
                "max_iterations": 8000,
                "timeout_s": 60,
            },
        },
        timeout=180,
    )
    if st != 200 or not (plan or {}).get("success", True):
        # some responses nest result
        ok = False
        if st == 200:
            r = plan.get("result") if isinstance(plan.get("result"), dict) else plan
            ok = bool((r or {}).get("success") or (r or {}).get("ok"))
            if (r or {}).get("path") or (plan or {}).get("path"):
                ok = True
        if not ok and st == 200 and plan.get("job_id"):
            ok = True
        if not ok:
            print("FAIL plan", st, json.dumps(plan, ensure_ascii=False)[:400])
            return 1
    print("OK plan")

    st, l1 = _call(base, "POST", "/api/plan/last/trajectory/executability", {})
    if st != 200 or not l1.get("ok"):
        print("FAIL L1", st, l1)
        return 1
    print("OK L1", "peaks", (l1.get("peaks") or {}).get("qd_max_rad_s"))

    st, cached = _call(base, "GET", "/api/plan/last/trajectory/executability")
    if st != 200 or not cached.get("ok"):
        print("FAIL GET cache", st, cached)
        return 1
    print("OK GET executability cache")

    st, l2 = _call(
        base,
        "POST",
        "/api/execution/executability",
        {"adapter_id": "ec616_tt", "include_tt": True},
    )
    if st != 200 or not l2.get("ok"):
        print("FAIL L2", st, l2)
        return 1
    if "tt" not in l2 and "L2" not in (l2.get("layers") or {}):
        print("FAIL L2 missing tt layer", l2.keys())
        return 1
    print("OK L1+L2", "tt", l2.get("tt"))

    st, tight = _call(
        base,
        "POST",
        "/api/plan/last/trajectory/executability",
        {"v_lim": 1e-6, "tol_frac": 0},
    )
    if st != 200:
        print("FAIL tight status", st, tight)
        return 1
    if tight.get("ok"):
        print("FAIL expected VEL_LIMIT", tight)
        return 1
    codes = {f.get("code") for f in (tight.get("faults") or [])}
    if "VEL_LIMIT" not in codes:
        print("FAIL expected VEL_LIMIT in", codes)
        return 1
    print("OK tight v_lim → VEL_LIMIT")

    st, gated = _call(
        base,
        "POST",
        "/api/execution/export",
        {
            "adapter_id": "ec616_tt",
            "max_commands": 200,
            "require_executable": True,
            # absurdly tight stream so L2 fails at gate
            "stream_max_rad_s": 1e-9,
            "max_delta_deg": 0.0001,
        },
    )
    if st != 409:
        print("FAIL expected export 409", st, gated)
        return 1
    if gated.get("error") != "not_executable":
        print("FAIL error code", gated)
        return 1
    print("OK export require_executable → 409")

    st, ok_export = _call(
        base,
        "POST",
        "/api/execution/export",
        {"adapter_id": "ec616_tt", "max_commands": 200, "require_executable": True},
    )
    if st != 200 or not ok_export.get("ok"):
        print("FAIL normal gated export", st, ok_export)
        return 1
    print("OK export require_executable with defaults")

    print("R3 smoke PASS")
    return 0


if __name__ == "__main__":
    sys.exit(main())
