"""Field choice catalogs: OpenAPI enum + description parse + live arm lists."""

from __future__ import annotations

import re
from typing import Any

from arm_client.http_client import ArmHttp

# Fallback / documented choices when OpenAPI has no enum
STATIC_CHOICES: dict[str, list[str]] = {
    "algorithm": ["bi_rrt", "rrt", "rrt_star", "apf_rrt"],
    "algorithms": ["bi_rrt", "rrt", "rrt_star", "apf_rrt"],
    "space": ["joint"],
    "collision_mode": ["sphere_approx", "aabb", "mesh"],
    "type": ["aabb", "sphere", "mesh"],  # tool / obstacle
    "mesh_unit": ["m", "mm"],
    "adapter_id": ["cs66_servoj", "cs66_trajectory", "ec616_tt"],
    "continuity": ["coast", "stop"],
    "method": ["trapezoid", "scurve"],
    "source": ["timed", "densified", "path"],
    "frame": ["world", "base"],
    "backend": ["python", "native"],  # planner-backend
    "views": ["workspace", "joints", "tree"],
    "reason": ["USER_ABORT", "E_STOP", "PROTECTIVE_STOP", "COMPLETED", "FAULT"],
    "stop_reason": [
        "client_validate",
        "USER_ABORT",
        "E_STOP",
        "PROTECTIVE_STOP",
        "COMPLETED",
        "FAULT",
    ],
    "action": [
        "launch",
        "stop",
        "plan",
        "compare",
        "sync",
        "status",
        "pull_path",
    ],
    "direction": ["machine_to_urdf", "urdf_to_machine"],
}

# Joint / cartesian vector field names → fixed-length number arrays in the form
_JOINT_VECTOR_FIELDS = frozenset(
    {"q", "start", "goal", "seed_q", "seed_joints_rad"}
)
_CART3_FIELDS = frozenset({"xyz", "rpy", "size"})
_UNIT_TOKENS = frozenset(
    {
        "rad",
        "s",
        "m",
        "mm",
        "deg",
        "hz",
        "stl",
        "fcl",
        "gjk",
        "obb",
        "n",
        "tick",
        "l",
        "inf",
    }
)

# Profile id choices — only when the field is clearly a profile selector
_PROFILE_IDS = ["elite_ec616", "demo_6r", "elite_cs66"]

_POSE_SCHEMA: dict[str, Any] = {
    "type": "object",
    "title": "Pose",
    "description": "位姿：xyz (m) + rpy (rad)",
    "properties": {
        "xyz": {
            "type": "array",
            "title": "xyz",
            "description": "[x, y, z] m",
            "items": {"type": "number"},
            "minItems": 3,
            "maxItems": 3,
            "default": [0.0, 0.0, 0.0],
        },
        "rpy": {
            "type": "array",
            "title": "rpy",
            "description": "[roll, pitch, yaw] rad",
            "items": {"type": "number"},
            "minItems": 3,
            "maxItems": 3,
            "default": [0.0, 0.0, 0.0],
        },
    },
}

_SIZE_SCHEMA: dict[str, Any] = {
    "type": "array",
    "title": "Size",
    "description": "aabb 尺寸 [sx, sy, sz] m",
    "items": {"type": "number"},
    "minItems": 3,
    "maxItems": 3,
    "default": [0.1, 0.1, 0.1],
}

# OpenAPI sometimes exposes free-form `object` bodies; fill structured schemas here.
KNOWN_REQUEST_SCHEMAS: dict[str, dict[str, Any]] = {
    "PUT /api/runtime/planner-backend": {
        "type": "object",
        "title": "PlannerBackendBody",
        "required": ["backend"],
        "properties": {
            "backend": {
                "type": "string",
                "title": "Backend",
                "description": "规划后端：python=纯 Python；native=C++ 扩展（需 arm_planner_native.pyd）",
                "enum": ["python", "native"],
                "default": "python",
                "x-choices": ["python", "native"],
            }
        },
    },
    "POST /api/r8/preview": {
        "type": "object",
        "title": "R8Body",
        "required": ["action"],
        "properties": {
            "action": {
                "type": "string",
                "enum": [
                    "launch",
                    "stop",
                    "plan",
                    "compare",
                    "sync",
                    "status",
                    "pull_path",
                ],
                "default": "status",
                "description": "R8 枚举动作",
            },
            "planning_time": {"type": "number", "default": 10.0},
            "use_rviz": {"type": "boolean", "default": False},
            "force_relaunch": {"type": "boolean", "default": False},
            "sync_scene": {"type": "boolean", "default": True},
            "start": {
                "type": "array",
                "items": {"type": "number"},
                "description": "machine 关节角 rad",
            },
            "goal": {
                "type": "array",
                "items": {"type": "number"},
                "description": "machine 关节角 rad",
            },
        },
    },
    "POST /api/r8/run": {
        "type": "object",
        "title": "R8Body",
        "required": ["action"],
        "properties": {
            "action": {
                "type": "string",
                "enum": [
                    "launch",
                    "stop",
                    "plan",
                    "compare",
                    "sync",
                    "status",
                    "pull_path",
                ],
                "default": "status",
            },
            "planning_time": {"type": "number", "default": 10.0},
            "use_rviz": {"type": "boolean", "default": False},
            "force_relaunch": {"type": "boolean", "default": False},
            "sync_scene": {"type": "boolean", "default": True},
            "start": {"type": "array", "items": {"type": "number"}},
            "goal": {"type": "array", "items": {"type": "number"}},
        },
    },
}

_R8_PARAMS_SCHEMA: dict[str, Any] = {
    "type": "object",
    "title": "R8ParamsBody",
    "properties": {
        "planning_time": {"type": "number", "default": 10.0},
        "use_rviz": {"type": "boolean", "default": False},
        "force_relaunch": {"type": "boolean", "default": False},
        "sync_scene": {"type": "boolean", "default": True},
        "start": {"type": "array", "items": {"type": "number"}},
        "goal": {"type": "array", "items": {"type": "number"}},
        "planner_id": {"type": "string", "default": "RRTConnectkConfigDefault"},
        "stop_on_fail": {"type": "boolean", "default": True},
    },
}

# Dedicated MoveIt REST + recipe run share R8ParamsBody-shaped payloads.
KNOWN_REQUEST_SCHEMAS.update(
    {
        "POST /api/r8/sync": dict(_R8_PARAMS_SCHEMA),
        "POST /api/r8/plan": dict(_R8_PARAMS_SCHEMA),
        "POST /api/r8/compare": dict(_R8_PARAMS_SCHEMA),
        "POST /api/r8/pull-path": dict(_R8_PARAMS_SCHEMA),
        "POST /api/r8/launch": dict(_R8_PARAMS_SCHEMA),
        "POST /api/r8/stop": dict(_R8_PARAMS_SCHEMA),
        "POST /api/r8/recipes/{recipe_id}/run": dict(_R8_PARAMS_SCHEMA),
    }
)

KNOWN_REQUEST_SCHEMAS.update(
    {
        "POST /api/model/joint_convert": {
            "type": "object",
            "title": "JointConvertBody",
            "required": ["direction"],
            "properties": {
                "direction": {
                    "type": "string",
                    "enum": ["machine_to_urdf", "urdf_to_machine"],
                    "default": "machine_to_urdf",
                },
                "q": {"type": "array", "items": {"type": "number"}},
                "path": {
                    "type": "array",
                    "items": {"type": "array", "items": {"type": "number"}},
                },
                "joint_offset_rad": {"type": "array", "items": {"type": "number"}},
                "joint_signs": {"type": "array", "items": {"type": "number"}},
            },
        },
        "POST /api/model/path_fk": {
            "type": "object",
            "title": "PathFkBody",
            "required": ["path"],
            "properties": {
                "path": {
                    "type": "array",
                    "minItems": 1,
                    "items": {"type": "array", "items": {"type": "number"}},
                }
            },
        },
    }
)

_PIPE_SPLIT = re.compile(
    r"(?<![=\w])([a-zA-Z_][\w-]*)(?:\s*\|\s*([a-zA-Z_][\w-]*))+|"
    r"([a-zA-Z_][\w-]*)(?:\s*/\s*([a-zA-Z_][\w-]*)){1,}"
)
_EQ_TOKEN = re.compile(r"\b([a-zA-Z_][\w-]*)\s*=")


def choices_from_description(desc: str | None) -> list[str]:
    if not desc:
        return []
    found: list[str] = []

    # a | b | c
    for m in re.finditer(
        r"\b([a-zA-Z_][\w-]*(?:\s*\|\s*[a-zA-Z_][\w-]*)+)\b", desc
    ):
        for part in re.split(r"\s*\|\s*", m.group(1)):
            if part and part not in found:
                found.append(part)

    # a / b / c  (algorithm style) — only short tokens; skip unit paths like rad/s
    for m in re.finditer(
        r"\b([a-zA-Z_][\w-]*(?:\s*/\s*[a-zA-Z_][\w-]*){1,5})\b", desc
    ):
        chunk = m.group(1)
        if "|" in chunk:
            continue
        parts = re.split(r"\s*/\s*", chunk)
        if any(p.lower() in _UNIT_TOKENS for p in parts):
            continue
        if all(len(p) <= 24 for p in parts) and len(parts) >= 2:
            for part in parts:
                if part and part not in found:
                    found.append(part)

    # timed=... densified=... path=... or coast= stop=
    for m in _EQ_TOKEN.finditer(desc):
        tok = m.group(1)
        if tok in {"true", "false", "null"}:
            continue
        if tok and tok not in found and len(tok) <= 24:
            # only keep if appears as option-like in known contexts
            if tok in {
                "timed",
                "densified",
                "path",
                "coast",
                "stop",
                "trapezoid",
                "scurve",
                "aabb",
                "sphere",
                "mesh",
                "joint",
                "python",
                "native",
            }:
                found.append(tok)

    return found


def _schema_type(schema: dict[str, Any]) -> str | None:
    t = schema.get("type")
    if isinstance(t, str):
        return t
    if "properties" in schema:
        return "object"
    if "items" in schema:
        return "array"
    for key in ("anyOf", "oneOf"):
        opts = schema.get(key)
        if isinstance(opts, list):
            for opt in opts:
                if isinstance(opt, dict) and opt.get("type") != "null":
                    return _schema_type(opt)
    return None


def schema_field_choices(schema: Any, field_name: str | None = None) -> list[str]:
    """Resolve selectable values for one schema node."""
    if not isinstance(schema, dict):
        return list(STATIC_CHOICES.get(field_name or "", []))

    t = _schema_type(schema)
    # booleans / free objects / free arrays: no string-choice dropdown
    if t in {"boolean", "object", "array"}:
        if field_name and field_name in STATIC_CHOICES and t != "boolean":
            # still allow static for known array-of-enum-ish fields later
            pass
        if t == "boolean" or t == "object":
            return []

    choices: list[str] = []
    if isinstance(schema.get("enum"), list):
        for x in schema["enum"]:
            if x is None:
                continue
            s = str(x)
            if s not in choices:
                choices.append(s)

    for key in ("anyOf", "oneOf"):
        opts = schema.get(key)
        if isinstance(opts, list):
            for opt in opts:
                if isinstance(opt, dict) and isinstance(opt.get("enum"), list):
                    for x in opt["enum"]:
                        if x is None:
                            continue
                        s = str(x)
                        if s not in choices:
                            choices.append(s)

    if t in {"string", "integer", "number", None}:
        for x in choices_from_description(schema.get("description")):
            # drop obvious non-option / unit tokens
            if x.lower() in _UNIT_TOKENS or x in {
                "FCL",
                "GJK",
                "true",
                "false",
                "null",
                "OBB",
                "STL",
                "L∞",
            }:
                continue
            if x not in choices:
                choices.append(x)

    if field_name and field_name in STATIC_CHOICES and t != "boolean":
        for x in STATIC_CHOICES[field_name]:
            if x not in choices:
                choices.append(x)

    # profile id only — never attach to obstacle/tool free-text ids
    if field_name == "id" and t != "boolean" and _is_profile_id_field(schema):
        for x in _PROFILE_IDS:
            if x not in choices:
                choices.append(x)

    return choices


def _is_profile_id_field(schema: dict[str, Any]) -> bool:
    blob = " ".join(
        str(schema.get(k) or "") for k in ("description", "title", "examples")
    ).lower()
    return "构型" in blob or "profile" in blob or "demo_6r" in blob


def _looks_like_pose(schema: dict[str, Any]) -> bool:
    if schema.get("properties"):
        return False
    if schema.get("type") not in {None, "object"}:
        return False
    # additionalProperties-only pose dict from OpenAPI
    return True


def _as_number_vector(schema: dict[str, Any], n: int, *, title: str, desc: str) -> dict[str, Any]:
    out = {
        "type": "array",
        "title": schema.get("title") or title,
        "description": schema.get("description") or desc,
        "items": {"type": "number"},
        "minItems": n,
        "maxItems": n,
        "x-vector": True,
    }
    if schema.get("default") is not None:
        out["default"] = schema["default"]
    return out


def enrich_object_shapes(schema: Any, field_name: str | None = None) -> Any:
    """Inject structured pose/size/vector shapes OpenAPI leaves as free-form object/anyOf."""
    if not isinstance(schema, dict):
        return schema
    out = dict(schema)

    if field_name == "pose" and _looks_like_pose(out):
        out = dict(_POSE_SCHEMA)
        if schema.get("title"):
            out["title"] = schema["title"]
        if schema.get("description"):
            out["description"] = schema["description"]

    if field_name == "size":
        out = dict(_SIZE_SCHEMA)
        if schema.get("description"):
            out["description"] = schema["description"]
        if schema.get("title"):
            out["title"] = schema["title"]

    if field_name in _CART3_FIELDS and field_name != "size":
        # top-level xyz/rpy (IK) or under pose
        n = int(schema.get("minLength") or schema.get("minItems") or 3)
        n = 3 if n <= 0 else n
        labels = {
            "xyz": ("xyz", "[x, y, z] m"),
            "rpy": ("rpy", "[roll, pitch, yaw] rad"),
        }
        title, desc = labels.get(field_name, (field_name or "vec", ""))
        # only coerce when array-like / anyOf / missing type
        t = _schema_type(out)
        if t in {None, "array"} or out.get("anyOf") or out.get("oneOf"):
            out = _as_number_vector(out, n, title=title, desc=desc)

    if field_name in _JOINT_VECTOR_FIELDS:
        t = _schema_type(out)
        if t in {None, "array"} or out.get("anyOf") or out.get("oneOf"):
            out = {
                "type": "array",
                "title": out.get("title") or field_name,
                "description": out.get("description") or "关节角 (rad)，长度=DOF",
                "items": {"type": "number"},
                "x-joint-vector": True,
            }

    # prefer scalar number for v_max/a_max (anyOf number|array) — form uses one number
    if field_name in {"v_max", "a_max", "j_max", "radius"} and (
        out.get("anyOf") or out.get("oneOf")
    ):
        opts = out.get("anyOf") or out.get("oneOf") or []
        num = next(
            (
                o
                for o in opts
                if isinstance(o, dict) and o.get("type") in {"number", "integer"}
            ),
            None,
        )
        if isinstance(num, dict):
            merged = dict(num)
            for k in ("title", "description", "default"):
                if out.get(k) is not None:
                    merged[k] = out[k]
            out = merged

    # enum-ish string arrays
    if field_name in {"algorithms", "views"} and _schema_type(out) == "array":
        items = dict(out.get("items") or {"type": "string"})
        items.setdefault("type", "string")
        ch = list(STATIC_CHOICES.get(field_name) or [])
        if ch:
            items["x-choices"] = ch
        out = dict(out)
        out["items"] = items
        out["type"] = "array"

    props = out.get("properties")
    if isinstance(props, dict):
        out["properties"] = {
            name: enrich_object_shapes(ps, name) for name, ps in props.items()
        }
    if isinstance(out.get("items"), dict):
        out["items"] = enrich_object_shapes(out["items"], None)
    for key in ("anyOf", "oneOf", "allOf"):
        if isinstance(out.get(key), list):
            out[key] = [enrich_object_shapes(x, field_name) for x in out[key]]
    return out


def apply_dof_to_schema(schema: Any, dof: int) -> Any:
    """Stamp minItems/maxItems=dof onto joint vectors for compact form inputs."""
    if not isinstance(schema, dict) or dof <= 0:
        return schema
    out = dict(schema)
    if out.get("x-joint-vector"):
        out["minItems"] = dof
        out["maxItems"] = dof
        out["x-vector"] = True
        if out.get("default") is None:
            out["default"] = [0.0] * dof
    props = out.get("properties")
    if isinstance(props, dict):
        out["properties"] = {
            k: apply_dof_to_schema(v, dof) for k, v in props.items()
        }
    if isinstance(out.get("items"), dict):
        out["items"] = apply_dof_to_schema(out["items"], dof)
    for key in ("anyOf", "oneOf", "allOf"):
        if isinstance(out.get(key), list):
            out[key] = [apply_dof_to_schema(x, dof) for x in out[key]]
    return out


def overlay_live_choices(schema: Any, field_choices: dict[str, list[str]]) -> None:
    """Mutate annotated schema: merge live option lists onto matching field names."""
    if not isinstance(schema, dict) or not isinstance(field_choices, dict):
        return
    props = schema.get("properties")
    if isinstance(props, dict):
        for pname, ps in props.items():
            if not isinstance(ps, dict):
                continue
            live_ch = field_choices.get(pname)
            if pname == "id":
                # profile selector vs free-text obstacle/tool id
                live_ch = (
                    field_choices.get("profile_id")
                    if _is_profile_id_field(ps)
                    else None
                )
            if live_ch and _schema_type(ps) not in {"boolean", "object", "array"}:
                merged = list(dict.fromkeys([*(ps.get("x-choices") or []), *live_ch]))
                ps["x-choices"] = merged
            overlay_live_choices(ps, field_choices)
            items = ps.get("items")
            if isinstance(items, dict):
                overlay_live_choices(items, field_choices)
    items = schema.get("items")
    if isinstance(items, dict):
        overlay_live_choices(items, field_choices)
    for key in ("anyOf", "oneOf", "allOf"):
        opts = schema.get(key)
        if isinstance(opts, list):
            for opt in opts:
                overlay_live_choices(opt, field_choices)


def annotate_schema_choices(schema: Any) -> Any:
    """Deep-copy schema tree and attach x-choices on properties."""
    if not isinstance(schema, dict):
        return schema
    schema = enrich_object_shapes(schema)
    out = dict(schema)
    props = schema.get("properties")
    if isinstance(props, dict):
        new_props = {}
        for name, ps in props.items():
            annotated = annotate_schema_choices(ps)
            if isinstance(annotated, dict):
                annotated = dict(annotated)
                ch = schema_field_choices(annotated, name)
                if ch:
                    annotated["x-choices"] = ch
            new_props[name] = annotated
        out["properties"] = new_props
    if isinstance(schema.get("items"), dict):
        out["items"] = annotate_schema_choices(schema["items"])
    for key in ("anyOf", "oneOf", "allOf"):
        if isinstance(schema.get(key), list):
            out[key] = [annotate_schema_choices(x) for x in schema[key]]
            # bubble property choices from first non-null object branch
            if key in {"anyOf", "oneOf"} and "properties" not in out:
                for branch in out[key]:
                    if isinstance(branch, dict) and branch.get("properties"):
                        # keep anyOf, but also expose a resolved properties view for the form
                        out["x-form-properties"] = branch["properties"]
                        if branch.get("required"):
                            out["x-form-required"] = branch["required"]
                        break
    return out


def fetch_live_options(http: ArmHttp) -> dict[str, Any]:
    """Pull dynamic lists from a running arm instance."""
    out: dict[str, Any] = {
        "algorithms": [],
        "adapters": [],
        "profiles": [],
        "profile_meta": [],
        "dof": None,
        "job_id": None,
        "field_choices": {k: list(v) for k, v in STATIC_CHOICES.items()},
    }

    r = http.call("GET", "/api/model")
    if r.ok and isinstance(r.response_json, dict):
        dof = r.response_json.get("dof")
        if isinstance(dof, int) and dof > 0:
            out["dof"] = dof
            out["field_choices"]["_dof"] = [str(dof)]

    r = http.call("GET", "/api/plan/last")
    if r.ok and isinstance(r.response_json, dict):
        jid = r.response_json.get("job_id")
        if jid:
            out["job_id"] = str(jid)
            out["last_algorithm"] = r.response_json.get("algorithm")
            out["field_choices"]["job_id"] = [str(jid)]

    r = http.call("GET", "/api/plan/algorithms")
    if r.ok and isinstance(r.response_json, dict):
        raw = r.response_json.get("algorithms") or r.response_json.get("items") or []
        names: list[str] = []
        for item in raw if isinstance(raw, list) else []:
            if isinstance(item, str):
                names.append(item)
            elif isinstance(item, dict) and item.get("id"):
                names.append(str(item["id"]))
            elif isinstance(item, dict) and item.get("name"):
                names.append(str(item["name"]))
        out["algorithms"] = names
        if names:
            out["field_choices"]["algorithm"] = names

    r = http.call("GET", "/api/execution/adapters")
    if r.ok and isinstance(r.response_json, dict):
        raw = r.response_json.get("adapters") or []
        ids: list[str] = []
        for item in raw if isinstance(raw, list) else []:
            if isinstance(item, dict) and item.get("id"):
                ids.append(str(item["id"]))
        out["adapters"] = ids
        if ids:
            out["field_choices"]["adapter_id"] = ids

    r = http.call("GET", "/api/runtime/profiles")
    if r.ok and isinstance(r.response_json, dict):
        raw = r.response_json.get("profiles") or []
        ids: list[str] = []
        meta: list[dict[str, Any]] = []
        for item in raw if isinstance(raw, list) else []:
            if not isinstance(item, dict) or not item.get("id"):
                continue
            pid = str(item["id"])
            ids.append(pid)
            adapter = item.get("adapter") if isinstance(item.get("adapter"), dict) else None
            meta.append(
                {
                    "id": pid,
                    "label": str(item.get("label") or pid),
                    "builtin": bool(item.get("builtin")),
                    "adapter_id": (
                        str(adapter.get("adapter_id"))
                        if adapter and adapter.get("adapter_id")
                        else None
                    ),
                    "robot_ip": (
                        str(adapter.get("robot_ip")).strip()
                        if adapter and adapter.get("robot_ip")
                        else None
                    ),
                    "primary_port": (
                        (adapter.get("primary_port") or adapter.get("robot_tcp_port"))
                        if adapter
                        else None
                    ),
                }
            )
        out["profiles"] = ids
        out["profile_meta"] = meta
        if ids:
            # keep under profile_id — not generic "id" (collides with obstacles)
            out["field_choices"]["profile_id"] = ids

    r = http.call("GET", "/api/runtime/planner-backend")
    if r.ok and isinstance(r.response_json, dict):
        opts = r.response_json.get("options") or []
        backends = [str(x) for x in opts if x is not None]
        out["planner_backends"] = backends
        if backends:
            out["field_choices"]["backend"] = backends
        cur = r.response_json.get("backend")
        if cur:
            out["planner_backend"] = str(cur)

    return out


def resolve_request_schema(op_key: str, schema: Any) -> Any:
    """Prefer structured known schema when OpenAPI only gives empty object."""
    known = KNOWN_REQUEST_SCHEMAS.get(op_key)
    if known is None:
        return schema
    if not isinstance(schema, dict):
        return dict(known)
    props = schema.get("properties")
    if props:
        return schema
    # bare object / additionalProperties-only
    return dict(known)
