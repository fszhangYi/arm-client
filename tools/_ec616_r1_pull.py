"""R1 smoke: load elite_ec616, plan, export ec616_tt, dry_run pull + analyze.

Requires arm-planner on :7050. Live robot needs --live and elirobots.
"""
from __future__ import annotations

import argparse
import json
import urllib.error
import urllib.request

BASE = "http://127.0.0.1:7050"
CLIENT = "http://127.0.0.1:7051"


def call(base: str, method: str, path: str, body: dict | None = None) -> dict:
    data = None if body is None else json.dumps(body).encode("utf-8")
    req = urllib.request.Request(
        base + path,
        data=data,
        method=method,
        headers={"Content-Type": "application/json", "Accept": "application/json"},
    )
    try:
        with urllib.request.urlopen(req, timeout=300) as resp:
            raw = resp.read().decode("utf-8")
            return json.loads(raw) if raw else {}
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", errors="replace")
        raise SystemExit(f"{method} {path} -> HTTP {exc.code}\n{detail}") from exc


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--live", action="store_true", help="dry_run=false (needs elirobots + arm)")
    ap.add_argument("--via-client", action="store_true", help="POST arm-client /api/ec616/pull-run")
    args = ap.parse_args()

    health = call(BASE, "GET", "/api/health")
    if not health.get("ok"):
        raise SystemExit(f"planner down: {health}")

    loaded = call(BASE, "POST", "/api/runtime/load-profile", {"id": "elite_ec616"})
    profile = (loaded.get("profile") or {}).get("id")
    if profile != "elite_ec616":
        raise SystemExit(f"load-profile failed: {loaded}")

    adapters = call(BASE, "GET", "/api/execution/adapters")
    ids = [a.get("id") for a in (adapters.get("adapters") or [])]
    if "ec616_tt" not in ids:
        raise SystemExit(f"ec616_tt missing from catalog: {ids}")
    binding = adapters.get("profile_adapter") or {}
    if binding.get("adapter_id") != "ec616_tt":
        print("WARN profile_adapter:", binding)

    start = (loaded.get("profile") or {}).get("start_q")
    goal = (loaded.get("profile") or {}).get("goal_q")
    planned = call(
        BASE,
        "POST",
        "/api/plan/run",
        {
            "start": start,
            "goal": goal,
            "params": {
                "algorithm": "bi_rrt",
                "seed": 7,
                "max_iterations": 8000,
                "timeout_s": 45,
            },
        },
    )
    if planned.get("ok") is False:
        raise SystemExit(f"plan failed: {planned}")

    exported = call(
        BASE,
        "POST",
        "/api/execution/export",
        {"adapter_id": "ec616_tt", "max_commands": 20000},
    )
    commands = exported.get("commands") or []
    ops = [c.get("op") for c in commands[:8]]
    if "tt_add_joint" not in [c.get("op") for c in commands]:
        raise SystemExit(f"export missing tt_add_joint; head ops={ops}")
    if any(c.get("op") == "writeServoj" for c in commands):
        raise SystemExit("export incorrectly contains writeServoj for ec616_tt")
    print(
        f"OK export ec616_tt  n_commands={len(commands)}  "
        f"n_nominal={exported.get('n_nominal')}  head={ops}"
    )

    dry = not args.live
    if args.via_client:
        out = call(
            CLIENT,
            "POST",
            "/api/ec616/pull-run",
            {
                "base_url": BASE,
                "dry_run": dry,
                "analyze": True,
                "adapter_id": "ec616_tt",
                "commands": commands,
            },
        )
    else:
        from arm_client.ec616_executor import run_ec616_pull_commands

        exec_out = run_ec616_pull_commands(commands, dry_run=dry)
        analyzed = call(
            BASE,
            "POST",
            "/api/execution/sessions/analyze",
            {
                "adapter_id": "ec616_tt",
                "measured": exec_out.get("measured") or [],
                "nominal": exported.get("nominal") or [],
                "stop_reason": exec_out.get("stop_reason"),
            },
        )
        out = {"execution": exec_out, "report": analyzed}

    exe = out.get("execution") or {}
    report = out.get("report") or {}
    print(
        f"OK pull dry_run={dry}  measured={exe.get('n_measured')}  "
        f"stop={exe.get('stop_reason')}  report_ok={report.get('ok')}  "
        f"peak_e={((report.get('report') or report).get('peak_e_q_max_deg'))}"
    )


if __name__ == "__main__":
    main()
