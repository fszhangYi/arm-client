from __future__ import annotations

import json
from dataclasses import dataclass, field
from typing import Any

import httpx


@dataclass
class CallResult:
    method: str
    path: str
    status: int
    ok: bool
    elapsed_ms: float
    request_json: Any = None
    response_json: Any = None
    response_text: str = ""
    content_type: str = ""
    error: str | None = None
    openapi_op: str = ""  # METHOD path template

    def to_dict(self) -> dict[str, Any]:
        return {
            "method": self.method,
            "path": self.path,
            "status": self.status,
            "ok": self.ok,
            "elapsed_ms": round(self.elapsed_ms, 2),
            "openapi_op": self.openapi_op or f"{self.method} {self.path}",
            "request_json": self.request_json,
            "response_json": self.response_json,
            "response_text": self.response_text[:2000] if self.response_text else "",
            "content_type": self.content_type,
            "error": self.error,
        }


@dataclass
class ArmHttp:
    base_url: str
    timeout_s: float = 120.0
    _client: httpx.Client = field(init=False, repr=False)

    def __post_init__(self) -> None:
        self.base_url = self.base_url.rstrip("/")
        self._client = httpx.Client(
            base_url=self.base_url,
            timeout=httpx.Timeout(self.timeout_s, connect=10.0),
            follow_redirects=True,
        )

    def close(self) -> None:
        self._client.close()

    def __enter__(self) -> ArmHttp:
        return self

    def __exit__(self, *args: object) -> None:
        self.close()

    def call(
        self,
        method: str,
        path: str,
        *,
        json_body: Any = None,
        params: dict[str, Any] | None = None,
        expect: set[int] | None = None,
        openapi_op: str = "",
        stream: bool = False,
        stream_bytes: int = 256,
    ) -> CallResult:
        method_u = method.upper()
        expect = expect or {200, 201, 204}
        t0 = __import__("time").perf_counter()
        try:
            if stream:
                with self._client.stream(
                    method_u, path, json=json_body, params=params
                ) as resp:
                    elapsed = (__import__("time").perf_counter() - t0) * 1000
                    chunk = b""
                    for part in resp.iter_bytes():
                        chunk += part
                        if len(chunk) >= stream_bytes:
                            break
                    text = chunk.decode("utf-8", errors="replace")
                    ct = resp.headers.get("content-type", "")
                    ok = resp.status_code in expect
                    return CallResult(
                        method=method_u,
                        path=path,
                        status=resp.status_code,
                        ok=ok,
                        elapsed_ms=elapsed,
                        request_json=json_body,
                        response_text=text,
                        content_type=ct,
                        openapi_op=openapi_op or f"{method_u} {path}",
                        error=None if ok else f"unexpected status {resp.status_code}",
                    )

            resp = self._client.request(
                method_u, path, json=json_body, params=params
            )
            elapsed = (__import__("time").perf_counter() - t0) * 1000
            ct = resp.headers.get("content-type", "")
            body_json: Any = None
            text = ""
            if "application/json" in ct:
                try:
                    body_json = resp.json()
                except Exception:
                    text = resp.text
            else:
                text = resp.text[:4000]
            ok = resp.status_code in expect
            return CallResult(
                method=method_u,
                path=path,
                status=resp.status_code,
                ok=ok,
                elapsed_ms=elapsed,
                request_json=json_body,
                response_json=body_json,
                response_text=text,
                content_type=ct,
                openapi_op=openapi_op or f"{method_u} {path}",
                error=None if ok else (
                    f"unexpected status {resp.status_code}: "
                    + (json.dumps(body_json, ensure_ascii=False)[:400] if body_json is not None else text[:400])
                ),
            )
        except Exception as exc:
            elapsed = (__import__("time").perf_counter() - t0) * 1000
            return CallResult(
                method=method_u,
                path=path,
                status=0,
                ok=False,
                elapsed_ms=elapsed,
                request_json=json_body,
                openapi_op=openapi_op or f"{method_u} {path}",
                error=f"{type(exc).__name__}: {exc}",
            )
