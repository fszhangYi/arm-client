"""Client helpers for Planner G+ APIs (client prepares, server analyzes)."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Optional

from arm_client.http_client import ArmHttp, CallResult


@dataclass
class GplusClient:
    http: ArmHttp
    expect_ok: set[int] = field(default_factory=lambda: {200})

    def _call(self, method: str, path: str, **kwargs: Any) -> CallResult:
        return self.http.request(method, path, expect_ok=self.expect_ok, **kwargs)

    def modules(self) -> CallResult:
        return self._call("GET", "/api/gplus/modules")

    def dashboard(self) -> CallResult:
        return self._call("GET", "/api/gplus/dashboard")

    def module(self, module_id: str) -> CallResult:
        return self._call("GET", f"/api/gplus/modules/{module_id}")

    def run(
        self, module_id: str, *, params: Optional[dict[str, Any]] = None
    ) -> CallResult:
        """server_service modules (G3/G4/G6/G7/G8…)."""
        return self._call(
            "POST",
            f"/api/gplus/modules/{module_id}/run",
            json={"params": params or {}},
        )

    def analyze(
        self, module_id: str, *, materials: Optional[dict[str, Any]] = None
    ) -> CallResult:
        """client_submit modules (G1/G2/G5): submit prepared materials."""
        return self._call(
            "POST",
            f"/api/gplus/modules/{module_id}/analyze",
            json={"materials": materials or {}},
        )

    def run_offline(
        self, module_id: str, *, params: Optional[dict[str, Any]] = None
    ) -> CallResult:
        """Back-compat → /run (client_submit will return guidance error)."""
        return self._call(
            "POST",
            f"/api/gplus/modules/{module_id}/run-offline",
            json={"params": params or {}},
        )

    def batch_offline(
        self,
        *,
        only_offline_ready: bool = True,
        params_by_id: Optional[dict[str, dict[str, Any]]] = None,
    ) -> CallResult:
        return self._call(
            "POST",
            "/api/gplus/batch-offline",
            json={
                "only_offline_ready": only_offline_ready,
                "params_by_id": params_by_id or {},
            },
        )

    def run_g17(
        self, *, params_by_id: Optional[dict[str, dict[str, Any]]] = None
    ) -> CallResult:
        return self._call(
            "POST",
            "/api/gplus/run-g17",
            json={"params_by_id": params_by_id or {}},
        )
