"""SQLite-backed operation history for recipe and unit-test runs."""

from __future__ import annotations

import json
import os
import sqlite3
import threading
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from arm_client.runner import StepResult

MAX_JSON_BYTES = 64 * 1024

_STORE: HistoryStore | None = None
_STORE_LOCK = threading.Lock()


def history_db_path() -> Path:
    appdata = os.environ.get("APPDATA")
    if appdata:
        base = Path(appdata) / "arm-client"
    else:
        base = Path.home() / ".arm-client"
    base.mkdir(parents=True, exist_ok=True)
    return base / "history.db"


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"


def _json_dumps(val: Any) -> str:
    return json.dumps(val, ensure_ascii=False, default=str)


def truncate_json_value(val: Any) -> tuple[str | None, bool]:
    """Serialize JSON for storage; truncate if over MAX_JSON_BYTES."""
    if val is None:
        return None, False
    try:
        raw = _json_dumps(val)
    except Exception:
        raw = _json_dumps(str(val))
    enc = raw.encode("utf-8")
    if len(enc) <= MAX_JSON_BYTES:
        return raw, False
    preview = enc[: min(8000, MAX_JSON_BYTES)].decode("utf-8", errors="ignore")
    wrapped = _json_dumps({"__truncated__": True, "preview": preview})
    return wrapped, True


def get_history_store() -> HistoryStore:
    global _STORE
    with _STORE_LOCK:
        if _STORE is None:
            _STORE = HistoryStore(history_db_path())
        return _STORE


class HistoryStore:
    def __init__(self, db_path: Path) -> None:
        self._path = db_path
        self._lock = threading.Lock()
        self._init_db()

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(str(self._path), check_same_thread=False)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON")
        return conn

    def _init_db(self) -> None:
        with self._lock:
            conn = self._connect()
            try:
                conn.executescript(
                    """
                    CREATE TABLE IF NOT EXISTS runs (
                        run_id TEXT PRIMARY KEY,
                        kind TEXT NOT NULL,
                        recipe_id TEXT,
                        started_at TEXT NOT NULL,
                        finished_at TEXT,
                        ok INTEGER,
                        meta_json TEXT
                    );
                    CREATE TABLE IF NOT EXISTS steps (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        run_id TEXT NOT NULL,
                        seq INTEGER NOT NULL,
                        op TEXT,
                        method TEXT,
                        path TEXT,
                        request_json TEXT,
                        response_status INTEGER,
                        response_ok INTEGER,
                        elapsed_ms REAL,
                        error TEXT,
                        truncated INTEGER NOT NULL DEFAULT 0,
                        FOREIGN KEY (run_id) REFERENCES runs(run_id) ON DELETE CASCADE
                    );
                    CREATE INDEX IF NOT EXISTS idx_steps_run ON steps(run_id, seq);
                    """
                )
                conn.commit()
            finally:
                conn.close()

    def start_run(
        self,
        *,
        kind: str,
        recipe_id: str | None = None,
        meta: dict[str, Any] | None = None,
    ) -> str:
        run_id = str(uuid.uuid4())
        started = _utc_now_iso()
        meta_json, _ = truncate_json_value(meta or {})
        with self._lock:
            conn = self._connect()
            try:
                conn.execute(
                    """
                    INSERT INTO runs (run_id, kind, recipe_id, started_at, ok, meta_json)
                    VALUES (?, ?, ?, ?, NULL, ?)
                    """,
                    (run_id, kind, recipe_id, started, meta_json),
                )
                conn.commit()
            finally:
                conn.close()
        return run_id

    def append_step(
        self,
        run_id: str,
        seq: int,
        *,
        op: str = "",
        method: str = "",
        path: str = "",
        request_json: Any = None,
        response_status: int | None = None,
        response_ok: bool | None = None,
        elapsed_ms: float | None = None,
        error: str | None = None,
    ) -> None:
        req_s, trunc_req = truncate_json_value(request_json)
        truncated = 1 if trunc_req else 0
        with self._lock:
            conn = self._connect()
            try:
                conn.execute(
                    """
                    INSERT INTO steps (
                        run_id, seq, op, method, path, request_json,
                        response_status, response_ok, elapsed_ms, error, truncated
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        run_id,
                        seq,
                        op,
                        method,
                        path,
                        req_s,
                        response_status,
                        None if response_ok is None else int(bool(response_ok)),
                        elapsed_ms,
                        error,
                        truncated,
                    ),
                )
                conn.commit()
            finally:
                conn.close()

    def append_from_step_result(
        self, run_id: str, seq: int, result: StepResult
    ) -> None:
        call = result.call
        if result.status == "skipped" and call is None:
            self.append_step(
                run_id,
                seq,
                op=result.openapi_op,
                method="",
                path="",
                response_ok=False,
                error=result.skip_reason or "skipped",
            )
            return
        if call is None:
            self.append_step(
                run_id,
                seq,
                op=result.openapi_op,
                method="",
                path="",
                response_ok=result.status == "passed",
                error=result.check_error or result.skip_reason,
            )
            return
        parts = (result.openapi_op or "").split(" ", 1)
        method = call.method or (parts[0] if parts else "")
        err = call.error or result.check_error
        if result.status == "failed" and not err:
            err = "failed"
        self.append_step(
            run_id,
            seq,
            op=result.openapi_op or call.openapi_op,
            method=method,
            path=call.path,
            request_json=call.request_json,
            response_status=call.status,
            response_ok=call.ok and result.status == "passed",
            elapsed_ms=call.elapsed_ms,
            error=err,
        )

    def finish_run(self, run_id: str, *, ok: bool) -> None:
        finished = _utc_now_iso()
        with self._lock:
            conn = self._connect()
            try:
                conn.execute(
                    """
                    UPDATE runs SET finished_at = ?, ok = ? WHERE run_id = ?
                    """,
                    (finished, int(bool(ok)), run_id),
                )
                conn.commit()
            finally:
                conn.close()

    def list_runs(self, *, limit: int = 50) -> list[dict[str, Any]]:
        limit = max(1, min(int(limit), 200))
        with self._lock:
            conn = self._connect()
            try:
                rows = conn.execute(
                    """
                    SELECT r.run_id, r.kind, r.recipe_id, r.started_at, r.finished_at, r.ok,
                           r.meta_json,
                           (SELECT COUNT(*) FROM steps s WHERE s.run_id = r.run_id) AS step_count,
                           (SELECT COUNT(*) FROM steps s WHERE s.run_id = r.run_id
                            AND s.response_ok = 1) AS steps_ok
                    FROM runs r
                    ORDER BY r.started_at DESC
                    LIMIT ?
                    """,
                    (limit,),
                ).fetchall()
            finally:
                conn.close()
        out: list[dict[str, Any]] = []
        for row in rows:
            meta = {}
            if row["meta_json"]:
                try:
                    meta = json.loads(row["meta_json"])
                except Exception:
                    meta = {}
            out.append(
                {
                    "run_id": row["run_id"],
                    "kind": row["kind"],
                    "recipe_id": row["recipe_id"],
                    "started_at": row["started_at"],
                    "finished_at": row["finished_at"],
                    "ok": None if row["ok"] is None else bool(row["ok"]),
                    "meta": meta,
                    "step_count": int(row["step_count"] or 0),
                    "steps_ok": int(row["steps_ok"] or 0),
                }
            )
        return out

    def get_run(self, run_id: str) -> dict[str, Any] | None:
        with self._lock:
            conn = self._connect()
            try:
                row = conn.execute(
                    "SELECT * FROM runs WHERE run_id = ?", (run_id,)
                ).fetchone()
                if row is None:
                    return None
                steps = conn.execute(
                    "SELECT * FROM steps WHERE run_id = ? ORDER BY seq",
                    (run_id,),
                ).fetchall()
            finally:
                conn.close()
        meta = {}
        if row["meta_json"]:
            try:
                meta = json.loads(row["meta_json"])
            except Exception:
                meta = {}
        step_list = []
        for s in steps:
            req = None
            if s["request_json"]:
                try:
                    req = json.loads(s["request_json"])
                except Exception:
                    req = s["request_json"]
            step_list.append(
                {
                    "id": s["id"],
                    "seq": s["seq"],
                    "op": s["op"],
                    "method": s["method"],
                    "path": s["path"],
                    "request_json": req,
                    "response_status": s["response_status"],
                    "response_ok": None
                    if s["response_ok"] is None
                    else bool(s["response_ok"]),
                    "elapsed_ms": s["elapsed_ms"],
                    "error": s["error"],
                    "truncated": bool(s["truncated"]),
                }
            )
        return {
            "run_id": row["run_id"],
            "kind": row["kind"],
            "recipe_id": row["recipe_id"],
            "started_at": row["started_at"],
            "finished_at": row["finished_at"],
            "ok": None if row["ok"] is None else bool(row["ok"]),
            "meta": meta,
            "steps": step_list,
        }

    def delete_run(self, run_id: str) -> bool:
        with self._lock:
            conn = self._connect()
            try:
                cur = conn.execute("DELETE FROM runs WHERE run_id = ?", (run_id,))
                conn.commit()
                return cur.rowcount > 0
            finally:
                conn.close()