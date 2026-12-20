from __future__ import annotations

from pathlib import Path
import re

CONTENT_ID = re.compile(
    r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
    re.IGNORECASE,
)

MAX_CONTENT_BYTES = 16 * 1024 * 1024


class ContentStore:
    def __init__(self, directory: Path | None = None) -> None:
        self._memory: dict[str, bytes] = {}
        self._directory = directory

    def assert_id(self, content_id: str) -> str:
        value = content_id.strip().lower()
        if not CONTENT_ID.match(value):
            raise ValueError("content id 不是有效的 UUID")
        return value

    def put(self, content_id: str, body: bytes) -> str:
        key = self.assert_id(content_id)
        if len(body) == 0 or len(body) > MAX_CONTENT_BYTES:
            raise ValueError("图片字节为空或超过 16MiB")
        self._memory[key] = body
        if self._directory is not None:
            self._directory.mkdir(parents=True, exist_ok=True)
            (self._directory / f"{key}.png").write_bytes(body)
        return key

    def get(self, content_id: str) -> bytes:
        key = self.assert_id(content_id)
        cached = self._memory.get(key)
        if cached is not None:
            return cached
        if self._directory is not None:
            path = self._directory / f"{key}.png"
            if path.is_file():
                body = path.read_bytes()
                self._memory[key] = body
                return body
        raise FileNotFoundError(f"内容不存在：{key}")
