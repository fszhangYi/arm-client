from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

from arm_client.http_client import ArmHttp


@dataclass
class Operation:
    method: str
    path: str
    operation_id: str = ""
    summary: str = ""
    tags: list[str] = field(default_factory=list)

    @property
    def key(self) -> str:
        return f"{self.method.upper()} {self.path}"


@dataclass
class Catalog:
    title: str
    version: str
    operations: list[Operation]

    def keys(self) -> set[str]:
        return {op.key for op in self.operations}

    def to_dict(self) -> dict[str, Any]:
        return {
            "title": self.title,
            "version": self.version,
            "count": len(self.operations),
            "operations": [
                {
                    "key": op.key,
                    "method": op.method,
                    "path": op.path,
                    "operation_id": op.operation_id,
                    "summary": op.summary,
                    "tags": op.tags,
                }
                for op in self.operations
            ],
        }


def fetch_openapi(http: ArmHttp) -> dict[str, Any]:
    r = http.call("GET", "/openapi.json", openapi_op="GET /openapi.json")
    if not r.ok or not isinstance(r.response_json, dict):
        raise RuntimeError(r.error or "failed to fetch /openapi.json")
    return r.response_json


def catalog_from_openapi(doc: dict[str, Any]) -> Catalog:
    info = doc.get("info") or {}
    ops: list[Operation] = []
    for path, item in (doc.get("paths") or {}).items():
        if not isinstance(item, dict):
            continue
        for method, spec in item.items():
            if method.lower() not in {"get", "post", "put", "delete", "patch", "head", "options"}:
                continue
            if not isinstance(spec, dict):
                continue
            ops.append(
                Operation(
                    method=method.upper(),
                    path=path,
                    operation_id=str(spec.get("operationId") or ""),
                    summary=str(spec.get("summary") or ""),
                    tags=list(spec.get("tags") or []),
                )
            )
    ops.sort(key=lambda o: (o.path, o.method))
    return Catalog(
        title=str(info.get("title") or "API"),
        version=str(info.get("version") or ""),
        operations=ops,
    )


def fetch_catalog(http: ArmHttp) -> Catalog:
    return catalog_from_openapi(fetch_openapi(http))


def coverage_report(
    catalog: Catalog, hit_ops: set[str]
) -> dict[str, Any]:
    all_keys = catalog.keys()
    covered = sorted(all_keys & hit_ops)
    missing = sorted(all_keys - hit_ops)
    extra = sorted(hit_ops - all_keys)
    return {
        "total": len(all_keys),
        "covered": len(covered),
        "missing": missing,
        "extra": extra,
        "coverage_pct": round(100.0 * len(covered) / max(1, len(all_keys)), 1),
        "covered_ops": covered,
    }
