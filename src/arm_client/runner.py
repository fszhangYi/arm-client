from __future__ import annotations

import time
from dataclasses import dataclass, field
from typing import Any

from arm_client.catalog import Catalog, coverage_report, fetch_catalog
from arm_client.http_client import ArmHttp, CallResult
from arm_client.suite import Step, build_suite, _resolve


@dataclass
class StepResult:
    id: str
    title: str
    group: str
    openapi_op: str
    status: str  # passed | failed | skipped
    optional: bool = False
    skip_reason: str | None = None
    check_error: str | None = None
    call: CallResult | None = None

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "title": self.title,
            "group": self.group,
            "openapi_op": self.openapi_op,
            "status": self.status,
            "optional": self.optional,
            "skip_reason": self.skip_reason,
            "check_error": self.check_error,
            "call": self.call.to_dict() if self.call else None,
        }


@dataclass
class RunReport:
    target: str
    started_at: float
    finished_at: float
    steps: list[StepResult] = field(default_factory=list)
    catalog: dict[str, Any] | None = None
    coverage: dict[str, Any] | None = None
    context_summary: dict[str, Any] = field(default_factory=dict)

    @property
    def passed(self) -> int:
        return sum(1 for s in self.steps if s.status == "passed")

    @property
    def failed(self) -> int:
        return sum(1 for s in self.steps if s.status == "failed")

    @property
    def skipped(self) -> int:
        return sum(1 for s in self.steps if s.status == "skipped")

    @property
    def ok(self) -> bool:
        return self.failed == 0

    def to_dict(self) -> dict[str, Any]:
        return {
            "ok": self.ok,
            "target": self.target,
            "started_at": self.started_at,
            "finished_at": self.finished_at,
            "elapsed_s": round(self.finished_at - self.started_at, 3),
            "summary": {
                "passed": self.passed,
                "failed": self.failed,
                "skipped": self.skipped,
                "total_steps": len(self.steps),
            },
            "coverage": self.coverage,
            "catalog": self.catalog,
            "context": self.context_summary,
            "steps": [s.to_dict() for s in self.steps],
        }


def run_suite(
    http: ArmHttp,
    *,
    profile_id: str = "demo_6r",
    include_shutdown: bool = False,
    include_compare: bool = True,
    steps: list[Step] | None = None,
    should_cancel: Any | None = None,
    on_progress: Any | None = None,
) -> RunReport:
    started = time.time()
    catalog: Catalog | None = None
    catalog_err: str | None = None
    cancelled = False
    try:
        catalog = fetch_catalog(http)
    except Exception as exc:
        catalog_err = str(exc)

    suite = steps or build_suite(
        profile_id=profile_id,
        include_shutdown=include_shutdown,
        include_compare=include_compare,
    )
    ctx: dict[str, Any] = {"profile_id": profile_id}
    results: list[StepResult] = []
    hit_ops: set[str] = set()
    total_steps = len(suite)

    # Always count openapi fetch if we got it
    if catalog is not None:
        hit_ops.add("GET /openapi.json")

    for index, step in enumerate(suite):
        if should_cancel is not None and should_cancel():
            cancelled = True
            results.append(
                StepResult(
                    id="suite.cancelled",
                    title="用户取消全部单测",
                    group="system",
                    openapi_op="",
                    status="skipped",
                    optional=True,
                    skip_reason="cancelled",
                )
            )
            break
        if on_progress is not None:
            try:
                on_progress(index + 1, total_steps, step)
            except Exception:
                pass
        if step.skip_if is not None:
            reason = step.skip_if(ctx)
            if reason:
                results.append(
                    StepResult(
                        id=step.id,
                        title=step.title,
                        group=step.group,
                        openapi_op=step.openapi_op,
                        status="skipped",
                        optional=step.optional,
                        skip_reason=reason,
                    )
                )
                continue

        path = str(_resolve(step.path, ctx))
        body = _resolve(step.body, ctx)
        params = _resolve(step.params, ctx)
        call = http.call(
            step.method,
            path,
            json_body=body,
            params=params,
            expect=step.expect,
            openapi_op=step.openapi_op,
            stream=step.stream,
        )
        hit_ops.add(step.openapi_op)

        check_error = None
        if call.ok and step.check is not None:
            check_error = step.check(call, ctx)

        status = "passed"
        if not call.ok or check_error:
            status = "skipped" if step.optional else "failed"

        if call.ok and step.after is not None and not check_error:
            try:
                step.after(call, ctx)
            except Exception as exc:
                check_error = f"after-hook: {exc}"
                status = "skipped" if step.optional else "failed"

        results.append(
            StepResult(
                id=step.id,
                title=step.title,
                group=step.group,
                openapi_op=step.openapi_op,
                status=status,
                optional=step.optional,
                check_error=check_error,
                call=call,
            )
        )

    finished = time.time()
    cov = None
    cat_dict = None
    if catalog is not None:
        # OpenAPI may not list /openapi.json — only compare /api* ops from catalog
        api_hits = {k for k in hit_ops if k.split(" ", 1)[-1].startswith("/api")}
        # also include template forms already used
        cov = coverage_report(catalog, api_hits | hit_ops)
        # If shutdown intentionally excluded, note it
        if not include_shutdown and "POST /api/shutdown" in (cov.get("missing") or []):
            cov = dict(cov)
            cov["intentionally_skipped"] = ["POST /api/shutdown"]
            missing = [m for m in cov["missing"] if m != "POST /api/shutdown"]
            cov["missing"] = missing
            cov["covered"] = cov["total"] - len(missing)
            cov["coverage_pct"] = round(100.0 * cov["covered"] / max(1, cov["total"]), 1)
        cat_dict = catalog.to_dict()
    elif catalog_err:
        cat_dict = {"error": catalog_err}

    summary_ctx = {
        "dof": ctx.get("dof"),
        "adapter_id": ctx.get("adapter_id"),
        "session_id": ctx.get("session_id"),
        "plan_ok": bool(ctx.get("plan_ok")),
        "profile_id": profile_id,
        "cancelled": cancelled,
    }
    return RunReport(
        target=http.base_url,
        started_at=started,
        finished_at=finished,
        steps=results,
        catalog=cat_dict,
        coverage=cov,
        context_summary=summary_ctx,
    )
