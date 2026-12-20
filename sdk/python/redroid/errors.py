from __future__ import annotations


class RedroidError(Exception):
    def __init__(self, message: str, *, code: str = "REQUEST_FAILED", status: int | None = None):
        super().__init__(message)
        self.message = message
        self.code = code
        self.status = status


class ApiError(RedroidError):
    """Platform REST envelope `{ error: { code, message } }`."""


class McpError(RedroidError):
    """JSON-RPC or tool-level failure from POST /mcp."""
