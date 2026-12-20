from __future__ import annotations

from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

from vision_worker.content import ContentStore
from vision_worker.match import MatchArea, match_images
from vision_worker.ocr import ocr_backend_url, recognize


class VisionHandler(BaseHTTPRequestHandler):
    store: ContentStore
    ocr_url: str | None = None

    def log_message(self, format: str, *args: object) -> None:
        return

    def _send(self, status: int, payload: dict[str, Any], content_type: str = "application/json") -> None:
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("content-type", content_type)
        self.send_header("content-length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _read(self, limit: int) -> bytes:
        length = int(self.headers.get("content-length") or "0")
        if length <= 0 or length > limit:
            raise ValueError("请求体为空或过大")
        return self.rfile.read(length)

    def do_GET(self) -> None:  # noqa: N802
        path = urlparse(self.path).path
        if path in ("/health", "/health/live"):
            self._send(200, {"status": "ok", "ocr": bool(self.ocr_url)})
            return
        if path.startswith("/content/"):
            content_id = path.rsplit("/", 1)[-1]
            try:
                body = self.store.get(content_id)
            except FileNotFoundError as error:
                self._send(404, {"error": str(error)})
                return
            except ValueError as error:
                self._send(400, {"error": str(error)})
                return
            self.send_response(200)
            self.send_header("content-type", "image/png")
            self.send_header("content-length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        self._send(404, {"error": "not found"})

    def do_PUT(self) -> None:  # noqa: N802
        path = urlparse(self.path).path
        if not path.startswith("/content/"):
            self._send(404, {"error": "not found"})
            return
        content_id = path.rsplit("/", 1)[-1]
        try:
            body = self._read(16 * 1024 * 1024)
            stored = self.store.put(content_id, body)
        except ValueError as error:
            self._send(400, {"error": str(error)})
            return
        self._send(201, {"id": stored})

    def do_POST(self) -> None:  # noqa: N802
        path = urlparse(self.path).path
        if path == "/ocr":
            self._handle_ocr()
            return
        if path != "/match":
            self._send(404, {"error": "not found"})
            return
        try:
            raw = json.loads(self._read(64 * 1024).decode("utf-8"))
        except (ValueError, UnicodeDecodeError) as error:
            self._send(400, {"error": f"JSON 无效：{error}"})
            return
        if not isinstance(raw, dict):
            self._send(400, {"error": "请求体必须是对象"})
            return
        screenshot_id = raw.get("screenshotContentId")
        template_id = raw.get("templateContentId")
        method = raw.get("method", "template")
        threshold = raw.get("threshold")
        area_raw = raw.get("area")
        if not isinstance(screenshot_id, str) or not isinstance(template_id, str):
            self._send(400, {"error": "缺少 screenshotContentId 或 templateContentId"})
            return
        if method not in ("template", "feature"):
            self._send(400, {"error": "method 只能是 template 或 feature"})
            return
        area = None
        if area_raw is not None:
            if not isinstance(area_raw, dict):
                self._send(400, {"error": "area 必须是对象"})
                return
            try:
                area = MatchArea(
                    x=int(area_raw["x"]),
                    y=int(area_raw["y"]),
                    width=int(area_raw["width"]),
                    height=int(area_raw["height"]),
                )
            except (KeyError, TypeError, ValueError):
                self._send(400, {"error": "area 需要整数 x/y/width/height"})
                return
        try:
            screenshot = self.store.get(screenshot_id)
            template = self.store.get(template_id)
            result = match_images(
                screenshot,
                template,
                method=method,
                threshold=None if threshold is None else float(threshold),
                area=area,
            )
        except FileNotFoundError as error:
            self._send(404, {"error": str(error)})
            return
        except ValueError as error:
            self._send(400, {"error": str(error)})
            return
        self._send(200, result.to_json())

    def _parse_area(self, area_raw: object) -> MatchArea | None:
        if area_raw is None:
            return None
        if not isinstance(area_raw, dict):
            raise ValueError("area 必须是对象")
        return MatchArea(
            x=int(area_raw["x"]),
            y=int(area_raw["y"]),
            width=int(area_raw["width"]),
            height=int(area_raw["height"]),
        )

    def _handle_ocr(self) -> None:
        if not self.ocr_url:
            self._send(404, {"error": "OCR 后端未配置"})
            return
        try:
            raw = json.loads(self._read(64 * 1024).decode("utf-8"))
        except (ValueError, UnicodeDecodeError) as error:
            self._send(400, {"error": f"JSON 无效：{error}"})
            return
        if not isinstance(raw, dict):
            self._send(400, {"error": "请求体必须是对象"})
            return
        screenshot_id = raw.get("screenshotContentId")
        if not isinstance(screenshot_id, str):
            self._send(400, {"error": "缺少 screenshotContentId"})
            return
        text = raw.get("text")
        contains = raw.get("textContains")
        pattern = raw.get("textMatches")
        if text is not None and not isinstance(text, str):
            self._send(400, {"error": "text 必须是字符串"})
            return
        if contains is not None and not isinstance(contains, str):
            self._send(400, {"error": "textContains 必须是字符串"})
            return
        if pattern is not None and not isinstance(pattern, str):
            self._send(400, {"error": "textMatches 必须是字符串"})
            return
        try:
            area = self._parse_area(raw.get("area"))
            screenshot = self.store.get(screenshot_id)
            hits = recognize(
                screenshot,
                backend_url=self.ocr_url,
                text=text,
                text_contains=contains,
                text_matches=pattern,
                threshold=None if raw.get("threshold") is None else float(raw["threshold"]),
                area=area,
            )
        except FileNotFoundError as error:
            self._send(404, {"error": str(error)})
            return
        except (ValueError, KeyError, TypeError) as error:
            self._send(400, {"error": str(error)})
            return
        self._send(200, {"hits": [hit.to_json() for hit in hits]})


def serve(
    host: str,
    port: int,
    store: ContentStore,
    ocr_url: str | None = None,
) -> ThreadingHTTPServer:
    handler = type(
        "BoundVisionHandler",
        (VisionHandler,),
        {"store": store, "ocr_url": ocr_url},
    )
    server = ThreadingHTTPServer((host, port), handler)
    return server


def main() -> None:
    import os

    host = os.environ.get("VISION_WORKER_HOST", "0.0.0.0")
    port = int(os.environ.get("VISION_WORKER_PORT", "8090"))
    directory = Path(os.environ["VISION_CONTENT_DIR"]) if os.environ.get("VISION_CONTENT_DIR") else None
    store = ContentStore(directory)
    server = serve(host, port, store, ocr_backend_url())
    print(f"vision-worker listening on {host}:{port}", flush=True)
    server.serve_forever()
