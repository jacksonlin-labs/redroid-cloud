from __future__ import annotations

import json
from typing import Any

import httpx

from ._http import Transport, envelope_error
from .device import Device
from .errors import ApiError, RedroidError
from .jobs import Job


class Client:
    """Redroid Cloud Python client. Built on platform REST (Bearer + /mcp)."""

    def __init__(self, transport: Transport):
        self._transport = transport

    @classmethod
    def from_token(
        cls,
        base_url: str,
        api_token: str,
        *,
        http: httpx.Client | None = None,
        timeout: float = 30,
    ) -> Client:
        if not api_token:
            raise RedroidError("缺少 API token", code="AUTH_REQUIRED")
        owns_http = http is None
        client = http or httpx.Client(timeout=timeout)
        try:
            response = client.post(
                f"{base_url.rstrip('/')}/api/v1/auth/api-token-session",
                headers={"authorization": f"Bearer {api_token}"},
            )
            try:
                parsed: object = response.json()
            except json.JSONDecodeError:
                parsed = {}
            if response.status_code >= 400:
                raise envelope_error(response.status_code, parsed)
            data = parsed.get("data") if isinstance(parsed, dict) else None
            token = data.get("sessionToken") if isinstance(data, dict) else None
            if not isinstance(token, str) or len(token) < 32:
                raise ApiError("API token 交换没有返回 sessionToken", code="AUTH_REQUIRED")
            return cls(Transport(base_url, token, client))
        except Exception:
            if owns_http:
                client.close()
            raise

    def close(self) -> None:
        self._transport.close()

    def __enter__(self) -> Client:
        return self

    def __exit__(self, *exc: object) -> None:
        self.close()

    def lease(self, instance: str) -> Device:
        if not instance:
            raise RedroidError("缺少实例 ID", code="VALIDATION_FAILED")
        text = self._transport.mcp("lease_device", {"instance": instance})
        return Device(self._transport, instance, text)

    def submit_job(
        self,
        instance_ids: list[str],
        action: dict[str, Any],
        *,
        include_unknown: bool = False,
        idempotency_key: str | None = None,
    ) -> Job:
        if not instance_ids:
            raise RedroidError("instance_ids 不能为空", code="VALIDATION_FAILED")
        if not isinstance(action, dict) or "type" not in action:
            raise RedroidError("action 必须带 type", code="VALIDATION_FAILED")
        body: dict[str, Any] = {
            "instanceIds": instance_ids,
            "action": action,
        }
        if include_unknown:
            body["includeUnknown"] = True
        data = self._transport.request(
            "POST",
            "/api/v1/automation/jobs",
            json_body=body,
            idempotency=idempotency_key or True,
        )
        if not isinstance(data, dict):
            raise RedroidError("作业创建响应缺少 data", code="VALIDATION_FAILED")
        return Job(self._transport, data)

    def get_job(self, job_id: str) -> Job:
        data = self._transport.request("GET", f"/api/v1/automation/jobs/{job_id}")
        if not isinstance(data, dict):
            raise RedroidError("作业详情不是对象", code="VALIDATION_FAILED")
        return Job(self._transport, data)
