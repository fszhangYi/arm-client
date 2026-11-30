"""R4 smoke: run EC616 HIL default matrix (dry_run).

Requires arm-planner on --base (default http://127.0.0.1:7050).
"""
from __future__ import annotations

import argparse
import sys

from arm_client.hil import run_ec616_hil


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--base", default="http://127.0.0.1:7050")
    ap.add_argument("--cs66", action="store_true", help="also run optional cs66_contrast")
    ap.add_argument("--scenario", default=None, help="run one scenario id only")
    args = ap.parse_args()

    report = run_ec616_hil(
        base_url=args.base,
        scenario=args.scenario,
        all_scenarios=not args.scenario,
        include_optional=bool(args.cs66),
        dry_run=True,
    )
    for r in report.get("results") or []:
        mark = "OK" if r.get("ok") else "FAIL"
        print(
            f"{mark} {r.get('scenario')}: stop={((r.get('execution') or {}).get('stop_reason'))}"
            f" err={r.get('error')}"
        )
    print(
        f"summary passed={report.get('n_passed')}/{report.get('n_scenarios')} "
        f"ok={report.get('ok')}"
    )
    if not report.get("ok"):
        return 1
    print("R4 HIL smoke PASS")
    return 0


if __name__ == "__main__":
    sys.exit(main())
