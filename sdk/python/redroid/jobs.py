from __future__ import annotations

import json
import time
from typing import Any, Callable

from .errors import RedroidError
from ._http import Transport, envelope_error, is_terminal

Sleep = Callable[[float], None]


class Job:
    def __init__(self, transport: Transport, view: dict[str, Any]):
        self._transport = transport
        self._view = view

    @property
    def id(self) -> str:
        job_id = self._view.get("id")
        if not isinstance(job_id, str):
            raise RedroidError("作业响应缺少 id", code="VALIDATION_FAILED")
        return job_id

    @property
    def status(self) -> str:
        status = self._view.get("status")
        if not isinstance(status, str):
            raise RedroidError("作业响应缺少 status", code="VALIDATION_FAILED")
        return status

    @property
    def data(self) -> dict[str, Any]:
        return self._view

    def refresh(self) -> Job:
        data = self._transport.request("GET", f"/api/v1/automation/jobs/{self.id}")
        if not isinstance(data, dict):
            raise RedroidError("作业详情不是对象", code="VALIDATION_FAILED")
        self._view = data
        return self

    def wait(
        self,
        *,
        timeout: float = 60,
        interval: float = 0.5,
        sleep: Sleep = time.sleep,
    ) -> Job:
        deadline = time.monotonic() + timeout
        self.refresh()
        while not is_terminal(self.status):
            if time.monotonic() >= deadline:
                raise RedroidError(
                    f"等待作业 {self.id} 超时，当前状态 {self.status}",
                    code="TIMEOUT",
                )
            sleep(interval)
            self.refresh()
        return self

    def cancel(self) -> None:
        self._transport.request(
            "POST",
            f"/api/v1/automation/jobs/{self.id}/cancel",
            json_body={},
            idempotency=True,
        )
        self.refresh()

    def artifacts(self) -> list[dict[str, Any]]:
        data = self._transport.request(
            "GET",
            f"/api/v1/automation/jobs/{self.id}/artifacts",
        )
        if not isinstance(data, dict):
            raise RedroidError("产物列表不是对象", code="VALIDATION_FAILED")
        items = data.get("artifacts")
        if not isinstance(items, list):
            return []
        return [item for item in items if isinstance(item, dict)]

    def download_artifact(self, artifact_id: str) -> bytes:
        response = self._transport.http.get(
            f"{self._transport.base_url}/api/v1/automation/artifacts/{artifact_id}/content",
            headers={"authorization": f"Bearer {self._transport.session_token}"},
        )
        if response.status_code >= 400:
            try:
                body: object = response.json()
            except json.JSONDecodeError:
                body = {}
            raise envelope_error(response.status_code, body)
        return response.content
