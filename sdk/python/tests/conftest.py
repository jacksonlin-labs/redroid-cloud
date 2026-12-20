from __future__ import annotations

import json
from typing import Any

import httpx
import pytest

from redroid import Client, McpError, RedroidError

BASE = "https://platform.test"
API_TOKEN = "rdp_" + "a" * 40
SESSION = "s" * 32
INSTANCE = "instance-1"
JOB_ID = "00000000-0000-4000-8000-0000000000b1"
ARTIFACT_ID = "00000000-0000-4000-8000-0000000000c1"


def _json(request: httpx.Request) -> Any:
    if not request.content:
        return None
    return json.loads(request.content.decode("utf-8"))


def _ok(data: object, status: int = 200) -> httpx.Response:
    return httpx.Response(status, json={"data": data, "meta": {"requestId": "req", "correlationId": "cor"}})


def _rpc(result: object | None = None, error: object | None = None, is_error: bool = False) -> httpx.Response:
    body: dict[str, object] = {"jsonrpc": "2.0", "id": 1}
    if error is not None:
        body["error"] = error
    else:
        payload: dict[str, object] = {
            "content": [{"type": "text", "text": result if isinstance(result, str) else json.dumps(result)}],
        }
        if is_error:
            payload["isError"] = True
        body["result"] = payload
    return httpx.Response(200, json=body)


class FakePlatform:
    def __init__(self) -> None:
        self.calls: list[tuple[str, str, Any]] = []
        self.job_reads = 0
        self.job_status = "queued"
        self.fail_click_once = False
        # As on the real platform: automation yields to a human holding the
        # device, so a job's task on a device you still lease ends DEVICE_BUSY.
        self.leased: set[str] = set()
        self.job_busy = False

    def __call__(self, request: httpx.Request) -> httpx.Response:
        path = request.url.path
        method = request.method
        body = _json(request)
        self.calls.append((method, path, body))
        auth = request.headers.get("authorization", "")

        if path == "/api/v1/auth/api-token-session" and method == "POST":
            if auth != f"Bearer {API_TOKEN}":
                return httpx.Response(
                    401,
                    json={"error": {"code": "AUTH_REQUIRED", "message": "缺少 API token", "retryable": False}},
                )
            return _ok(
                {
                    "sessionToken": SESSION,
                    "expiresAt": "2026-09-20T16:00:00.000Z",
                    "profile": {"username": "ci-bot", "permissions": []},
                },
                201,
            )

        if auth != f"Bearer {SESSION}":
            return httpx.Response(
                401,
                json={"error": {"code": "AUTH_REQUIRED", "message": "未登录", "retryable": False}},
            )

        if path == "/mcp" and method == "POST":
            return self._mcp(body)

        if path == "/api/v1/automation/jobs" and method == "POST":
            if request.headers.get("idempotency-key") is None:
                return httpx.Response(400, json={"error": {"code": "VALIDATION_FAILED", "message": "缺少幂等键"}})
            requested = body.get("instanceIds", []) if isinstance(body, dict) else []
            self.job_busy = any(instance in self.leased for instance in requested)
            return _ok(
                {
                    "id": JOB_ID,
                    "status": "queued",
                    "actorUserId": "00000000-0000-4000-8000-0000000000a1",
                    "ownerUserId": "00000000-0000-4000-8000-0000000000a1",
                    "action": body.get("action") if isinstance(body, dict) else None,
                    "taskRuns": [],
                    "queue": {
                        "depth": 1,
                        "globalRunning": 0,
                        "hostRunning": {},
                    },
                },
                201,
            )

        if path == f"/api/v1/automation/jobs/{JOB_ID}" and method == "GET":
            self.job_reads += 1
            status = "succeeded" if self.job_reads >= 2 else self.job_status
            if self.job_busy and self.job_reads >= 2:
                status = "failed"
            return _ok(
                {
                    "id": JOB_ID,
                    "status": status,
                    "actorUserId": "00000000-0000-4000-8000-0000000000a1",
                    "ownerUserId": "00000000-0000-4000-8000-0000000000a1",
                    "action": {"type": "screenshot.capture"},
                    "taskRuns": [],
                    "queue": {"depth": 0, "globalRunning": 0, "hostRunning": {}},
                }
            )

        if path == f"/api/v1/automation/jobs/{JOB_ID}/artifacts" and method == "GET":
            return _ok(
                {
                    "artifacts": [
                        {
                            "id": ARTIFACT_ID,
                            "kind": "screenshot",
                            "fileName": "screen.png",
                            "status": "available",
                        }
                    ]
                }
            )

        if path == f"/api/v1/automation/artifacts/{ARTIFACT_ID}/content" and method == "GET":
            return httpx.Response(200, content=b"png-bytes")

        return httpx.Response(404, json={"error": {"code": "VALIDATION_FAILED", "message": path}})

    def _mcp(self, body: Any) -> httpx.Response:
        if not isinstance(body, dict):
            return httpx.Response(400, json={"error": {"code": "VALIDATION_FAILED", "message": "不是 JSON-RPC"}})
        params = body.get("params") if isinstance(body.get("params"), dict) else {}
        name = params.get("name")
        arguments = params.get("arguments") if isinstance(params.get("arguments"), dict) else {}
        if name == "lease_device":
            self.leased.add(str(arguments.get("instance")))
            return _rpc(f"已取得 {arguments.get('instance')}\nADB 地址：127.0.0.1:7401")
        if name == "release_device":
            self.leased.discard(str(arguments.get("instance")))
            return _rpc("已释放")
        if name == "click_element":
            if self.fail_click_once:
                self.fail_click_once = False
                return _rpc("未找到 text=登录", is_error=True)
            return _rpc(f"已点击 text={arguments.get('text')}")
        if name == "set_text_element":
            return _rpc(f"已向 text={arguments.get('text')} 输入")
        if name == "find_element":
            if arguments.get("text") == "missing":
                return _rpc("未找到 text=missing")
            return _rpc(json.dumps({"text": arguments.get("text"), "centerX": 12, "centerY": 40}))
        if name == "wait_for_element":
            return _rpc("已等到")
        return httpx.Response(
            200,
            json={
                "jsonrpc": "2.0",
                "id": 1,
                "error": {"code": -32602, "message": f"未知工具 {name}"},
            },
        )


@pytest.fixture
def platform() -> FakePlatform:
    return FakePlatform()


@pytest.fixture
def client(platform: FakePlatform) -> Client:
    http = httpx.Client(transport=httpx.MockTransport(platform))
    return Client.from_token(BASE, API_TOKEN, http=http)
