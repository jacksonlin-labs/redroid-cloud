from __future__ import annotations

import json
import uuid
from typing import Any

import httpx

from .errors import ApiError, McpError

_TERMINAL = frozenset({"succeeded", "failed", "partial", "cancelled"})


def new_id() -> str:
    return str(uuid.uuid4())


def envelope_error(status: int, body: object) -> ApiError:
    code = "REQUEST_FAILED"
    message = f"HTTP {status}"
    if isinstance(body, dict):
        error = body.get("error")
        if isinstance(error, dict):
            raw_code = error.get("code")
            raw_message = error.get("message")
            if isinstance(raw_code, str):
                code = raw_code
            if isinstance(raw_message, str):
                message = raw_message
    return ApiError(message, code=code, status=status)


class Transport:
    def __init__(self, base_url: str, session_token: str, http: httpx.Client):
        self.base_url = base_url.rstrip("/")
        self.session_token = session_token
        self.http = http
        self._rpc_id = 0

    def close(self) -> None:
        self.http.close()

    def request(
        self,
        method: str,
        path: str,
        *,
        json_body: object | None = None,
        idempotency: bool | str = False,
    ) -> Any:
        headers = {
            "authorization": f"Bearer {self.session_token}",
            "x-correlation-id": f"sdk-{new_id()}",
        }
        if json_body is not None:
            headers["content-type"] = "application/json"
        if idempotency:
            headers["idempotency-key"] = (
                idempotency if isinstance(idempotency, str) else new_id()
            )
        response = self.http.request(
            method,
            f"{self.base_url}{path}",
            headers=headers,
            json=json_body,
        )
        if response.status_code == 204 or response.content == b"":
            parsed: object = {}
        else:
            try:
                parsed = response.json()
            except json.JSONDecodeError:
                parsed = {"raw": response.text}
        if response.status_code >= 400:
            raise envelope_error(response.status_code, parsed)
        if isinstance(parsed, dict) and "data" in parsed:
            return parsed["data"]
        return parsed

    def mcp(self, name: str, arguments: dict[str, object] | None = None) -> str:
        self._rpc_id += 1
        payload = {
            "jsonrpc": "2.0",
            "id": self._rpc_id,
            "method": "tools/call",
            "params": {"name": name, "arguments": arguments or {}},
        }
        headers = {
            "authorization": f"Bearer {self.session_token}",
            "content-type": "application/json",
            "x-correlation-id": f"sdk-{new_id()}",
        }
        response = self.http.post(
            f"{self.base_url}/mcp",
            headers=headers,
            json=payload,
        )
        try:
            body = response.json()
        except json.JSONDecodeError as error:
            raise McpError(
                f"MCP 响应不是 JSON（HTTP {response.status_code}）",
                code="REQUEST_FAILED",
                status=response.status_code,
            ) from error
        if response.status_code >= 400:
            raise envelope_error(response.status_code, body)
        if not isinstance(body, dict):
            raise McpError("MCP 响应不是对象", code="REQUEST_FAILED")
        rpc_error = body.get("error")
        if isinstance(rpc_error, dict):
            message = rpc_error.get("message")
            raise McpError(
                str(message) if isinstance(message, str) else "MCP 调用失败",
                code="MCP_ERROR",
                status=response.status_code,
            )
        result = body.get("result")
        if not isinstance(result, dict):
            raise McpError("MCP 结果缺失", code="MCP_ERROR")
        if result.get("isError"):
            raise McpError(_mcp_text(result), code="TOOL_FAILED")
        return _mcp_text(result)


def _mcp_text(result: dict[str, object]) -> str:
    content = result.get("content")
    if not isinstance(content, list):
        return ""
    chunks: list[str] = []
    for item in content:
        if isinstance(item, dict) and item.get("type") == "text":
            text = item.get("text")
            if isinstance(text, str):
                chunks.append(text)
    return "\n".join(chunks)


def is_terminal(status: str) -> bool:
    return status in _TERMINAL
