from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import yaml

from arm_client.http_client import ArmHttp
from arm_client.paths import default_config_path
from arm_client.runner import run_suite


def _load_config(path: Path | None) -> dict:
    p = path or default_config_path()
    if not p.is_file():
        return {}
    data = yaml.safe_load(p.read_text(encoding="utf-8")) or {}
    return data if isinstance(data, dict) else {}


def _build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(
        prog="arm_client",
        description="Validate arm-planner HTTP APIs",
    )
    sub = p.add_subparsers(dest="cmd", required=True)

    val = sub.add_parser("validate", help="Run API validation suite against arm")
    val.add_argument("--base", default=None, help="arm base URL (default from config)")
    val.add_argument("--config", "-c", type=Path, default=None)
    val.add_argument("--profile", default=None, help="runtime profile id")
    val.add_argument("--compare", action="store_true", help="include plan/compare")
    val.add_argument("--no-compare", action="store_true")
    val.add_argument("--shutdown", action="store_true", help="also call /api/shutdown")
    val.add_argument("--json", action="store_true", help="print full JSON report")
    val.add_argument("--out", type=Path, default=None, help="write report JSON")

    web = sub.add_parser("web", help="Start arm-client validation console")
    web.add_argument("--host", default=None)
    web.add_argument("--port", type=int, default=None)
    web.add_argument("--config", "-c", type=Path, default=None)
    web.add_argument("--base", default=None, help="default arm base URL shown in UI")

    cat = sub.add_parser("catalog", help="Fetch and list arm OpenAPI operations")
    cat.add_argument("--base", default=None)
    cat.add_argument("--config", "-c", type=Path, default=None)
    cat.add_argument("--json", action="store_true")
    return p


def main(argv: list[str] | None = None) -> int:
    args = _build_parser().parse_args(argv)
    cfg = _load_config(getattr(args, "config", None))
    target = (cfg.get("target") or {}) if isinstance(cfg.get("target"), dict) else {}
    suite_cfg = (cfg.get("suite") or {}) if isinstance(cfg.get("suite"), dict) else {}
    server_cfg = (cfg.get("server") or {}) if isinstance(cfg.get("server"), dict) else {}

    if args.cmd == "catalog":
        base = args.base or target.get("base_url") or "http://127.0.0.1:7050"
        timeout = float(target.get("timeout_s") or 120)
        from arm_client.catalog import fetch_catalog

        with ArmHttp(base, timeout_s=timeout) as http:
            cat_obj = fetch_catalog(http)
        if args.json:
            print(json.dumps(cat_obj.to_dict(), ensure_ascii=False, indent=2))
        else:
            print(f"{cat_obj.title} v{cat_obj.version} — {len(cat_obj.operations)} ops @ {base}")
            for op in cat_obj.operations:
                print(f"  {op.key}")
        return 0

    if args.cmd == "validate":
        base = args.base or target.get("base_url") or "http://127.0.0.1:7050"
        timeout = float(target.get("timeout_s") or 120)
        profile = args.profile or suite_cfg.get("profile_id") or "demo_6r"
        include_compare = bool(suite_cfg.get("include_compare", True))
        if args.compare:
            include_compare = True
        if args.no_compare:
            include_compare = False
        include_shutdown = bool(args.shutdown or suite_cfg.get("include_shutdown"))

        with ArmHttp(base, timeout_s=timeout) as http:
            report = run_suite(
                http,
                profile_id=profile,
                include_shutdown=include_shutdown,
                include_compare=include_compare,
            )
        payload = report.to_dict()
        if args.out:
            args.out.write_text(
                json.dumps(payload, ensure_ascii=False, indent=2),
                encoding="utf-8",
            )
        if args.json:
            print(json.dumps(payload, ensure_ascii=False, indent=2))
        else:
            s = payload["summary"]
            cov = payload.get("coverage") or {}
            print(f"target: {report.target}")
            print(
                f"result: {'PASS' if report.ok else 'FAIL'}  "
                f"passed={s['passed']} failed={s['failed']} skipped={s['skipped']}  "
                f"elapsed={payload['elapsed_s']}s"
            )
            if cov:
                print(
                    f"openapi coverage: {cov.get('covered')}/{cov.get('total')} "
                    f"({cov.get('coverage_pct')}%)"
                )
                missing = cov.get("missing") or []
                if missing:
                    print("missing ops:")
                    for m in missing:
                        print(f"  - {m}")
                skipped = cov.get("intentionally_skipped") or []
                if skipped:
                    print("intentionally skipped:")
                    for m in skipped:
                        print(f"  - {m}")
            for step in report.steps:
                mark = {"passed": "OK", "failed": "FAIL", "skipped": "SKIP"}[step.status]
                extra = ""
                if step.check_error:
                    extra = f"  ({step.check_error})"
                elif step.skip_reason:
                    extra = f"  ({step.skip_reason})"
                elif step.call and step.call.error:
                    extra = f"  ({step.call.error[:120]})"
                print(f"  [{mark}] {step.id}: {step.title}{extra}")
        return 0 if report.ok else 1

    if args.cmd == "web":
        import uvicorn

        from arm_client.web.server import create_app

        host = args.host or server_cfg.get("host") or "127.0.0.1"
        port = int(args.port or server_cfg.get("port") or 7051)
        base = args.base or target.get("base_url") or "http://127.0.0.1:7050"
        app = create_app(default_base_url=base, config=cfg)
        app.state.bind_host = host
        app.state.port = port
        app.state.listen = f"{host}:{port}"
        print(f"[arm-client] web http://{host}:{port}/  → target {base}")
        uvicorn.run(app, host=host, port=port, log_level="info")
        return 0

    return 2
