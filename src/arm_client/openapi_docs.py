"""Pull per-operation docs + resolved request schemas from arm OpenAPI."""

from __future__ import annotations

from typing import Any

from arm_client.catalog import fetch_openapi
from arm_client.http_client import ArmHttp


def _resolve_ref(doc: dict[str, Any], node: Any, stack: set[str] | None = None) -> Any:
    if not isinstance(node, dict):
        return node
    stack = stack or set()
    ref = node.get("$ref")
    if isinstance(ref, str) and ref.startswith("#/"):
        if ref in stack:
            return {"$ref": ref, "circular": True}
        stack = set(stack)
        stack.add(ref)
        cur: Any = doc
        for part in ref.lstrip("#/").split("/"):
            if not isinstance(cur, dict) or part not in cur:
                return node
            cur = cur[part]
        resolved = _resolve_ref(doc, cur, stack)
        # merge sibling keywords onto resolved copy
        if isinstance(resolved, dict):
            out = dict(resolved)
            for k, v in node.items():
                if k != "$ref":
                    out[k] = v
            return out
        return resolved

    out: dict[str, Any] = {}
    for k, v in node.items():
        if k == "properties" and isinstance(v, dict):
            out[k] = {pk: _resolve_ref(doc, pv, stack) for pk, pv in v.items()}
        elif k in {"items", "additionalProperties"} and isinstance(v, dict):
            out[k] = _resolve_ref(doc, v, stack)
        elif k in {"anyOf", "oneOf", "allOf"} and isinstance(v, list):
            out[k] = [_resolve_ref(doc, x, stack) for x in v]
        else:
            out[k] = v
    return out


def _path_params(path: str) -> list[str]:
    names: list[str] = []
    buf = ""
    in_b = False
    for ch in path:
        if ch == "{":
            in_b = True
            buf = ""
        elif ch == "}" and in_b:
            in_b = False
            if buf:
                names.append(buf)
        elif in_b:
            buf += ch
    return names


def operation_docs(doc: dict[str, Any], method: str, path: str) -> dict[str, Any]:
    item = (doc.get("paths") or {}).get(path) or {}
    spec = item.get(method.lower()) if isinstance(item, dict) else None
    if not isinstance(spec, dict):
        return {
            "found": False,
            "method": method.upper(),
            "path": path,
            "summary": "",
            "description": "",
            "tags": [],
            "path_params": _path_params(path),
            "query_params": [],
            "request_schema": None,
            "request_required": False,
            "response_schema": None,
        }

    params_in = spec.get("parameters") or []
    query_params: list[dict[str, Any]] = []
    path_params_docs: list[dict[str, Any]] = []
    for p in params_in if isinstance(params_in, list) else []:
        if not isinstance(p, dict):
            continue
        where = p.get("in")
        entry = {
            "name": p.get("name"),
            "required": bool(p.get("required")),
            "description": p.get("description") or "",
            "schema": _resolve_ref(doc, p.get("schema") or {}),
        }
        if where == "query":
            query_params.append(entry)
        elif where == "path":
            path_params_docs.append(entry)

    body_schema = None
    body_required = False
    rb = spec.get("requestBody")
    if isinstance(rb, dict):
        body_required = bool(rb.get("required"))
        content = rb.get("content") or {}
        app_json = content.get("application/json") if isinstance(content, dict) else None
        if isinstance(app_json, dict) and app_json.get("schema") is not None:
            body_schema = _resolve_ref(doc, app_json["schema"])

    resp_schema = None
    responses = spec.get("responses") or {}
    for code in ("200", "201", "default"):
        r = responses.get(code) if isinstance(responses, dict) else None
        if not isinstance(r, dict):
            continue
        content = r.get("content") or {}
        app_json = content.get("application/json") if isinstance(content, dict) else None
        if isinstance(app_json, dict) and app_json.get("schema") is not None:
            resp_schema = _resolve_ref(doc, app_json["schema"])
            break

    return {
        "found": True,
        "method": method.upper(),
        "path": path,
        "operation_id": spec.get("operationId") or "",
        "summary": spec.get("summary") or "",
        "description": spec.get("description") or "",
        "tags": list(spec.get("tags") or []),
        "path_params": _path_params(path),
        "path_params_docs": path_params_docs,
        "query_params": query_params,
        "request_schema": body_schema,
        "request_required": body_required,
        "response_schema": resp_schema,
        "deprecated": bool(spec.get("deprecated")),
    }


def all_operation_docs(doc: dict[str, Any]) -> dict[str, dict[str, Any]]:
    out: dict[str, dict[str, Any]] = {}
    for path, item in (doc.get("paths") or {}).items():
        if not isinstance(item, dict):
            continue
        for method, spec in item.items():
            if method.lower() not in {"get", "post", "put", "delete", "patch"}:
                continue
            if not isinstance(spec, dict):
                continue
            key = f"{method.upper()} {path}"
            out[key] = operation_docs(doc, method.upper(), path)
    return out


def fetch_all_docs(http: ArmHttp) -> dict[str, dict[str, Any]]:
    return all_operation_docs(fetch_openapi(http))


def schema_example(schema: Any) -> Any:
    """Build a shallow example object from a JSON Schema."""
    if not isinstance(schema, dict):
        return None
    if "example" in schema:
        return schema["example"]
    if "examples" in schema and isinstance(schema["examples"], list) and schema["examples"]:
        return schema["examples"][0]
    if "default" in schema:
        return schema["default"]
    for key in ("anyOf", "oneOf"):
        opts = schema.get(key)
        if isinstance(opts, list):
            for opt in opts:
                if isinstance(opt, dict) and opt.get("type") == "null":
                    continue
                ex = schema_example(opt)
                if ex is not None:
                    return ex
    t = schema.get("type")
    if t == "object" or "properties" in schema:
        props = schema.get("properties") or {}
        required = set(schema.get("required") or [])
        obj: dict[str, Any] = {}
        for name, ps in props.items():
            if name in required or True:
                # include all props for editable draft; mark optional visually in UI via schema
                obj[name] = schema_example(ps)
        return obj
    if t == "array":
        item = schema_example(schema.get("items") or {})
        min_items = schema.get("minItems")
        if isinstance(min_items, int) and min_items > 0:
            fill = 0.0 if item is None else item
            return [fill for _ in range(min_items)]
        return [item] if item is not None else []
    if t == "string":
        return ""
    if t == "integer":
        return 0
    if t == "number":
        return 0.0
    if t == "boolean":
        return False
    if t == "null":
        return None
    return None
