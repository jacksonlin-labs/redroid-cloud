"""HTTP OCR backend for the vision worker: POST / {"image": base64 PNG}."""

from __future__ import annotations

import base64
import binascii
import json
import os
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import cv2
import numpy as np
from rapidocr_onnxruntime import RapidOCR

from ocr_backend.convert import to_texts

MAX_BODY = 32 * 1024 * 1024
ENGINE = RapidOCR()


class Handler(BaseHTTPRequestHandler):
    def _send(self, status: int, body: dict[str, object]) -> None:
        raw = json.dumps(body, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("content-type", "application/json; charset=utf-8")
        self.send_header("content-length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self) -> None:  # noqa: N802
        if self.path in ("/health", "/health/live"):
            self._send(200, {"status": "ok", "engine": "rapidocr-onnxruntime"})
            return
        self._send(404, {"error": "not found"})

    def do_POST(self) -> None:  # noqa: N802
        if self.path not in ("/", "/ocr"):
            self._send(404, {"error": "not found"})
            return
        length = int(self.headers.get("content-length") or "0")
        if length <= 0 or length > MAX_BODY:
            self._send(400, {"error": "请求体为空或过大"})
            return
        try:
            payload = json.loads(self.rfile.read(length).decode("utf-8"))
            png = base64.b64decode(payload["image"], validate=True)
        except (ValueError, KeyError, TypeError, binascii.Error) as error:
            self._send(400, {"error": f"需要 JSON {{\"image\": base64}}：{error}"})
            return
        image = cv2.imdecode(np.frombuffer(png, dtype=np.uint8), cv2.IMREAD_COLOR)
        if image is None:
            self._send(400, {"error": "图像无法解码"})
            return
        rows, _elapsed = ENGINE(image)
        self._send(200, {"texts": to_texts(rows)})

    def log_message(self, format: str, *args: object) -> None:  # noqa: A002
        return


def main() -> None:
    host = os.environ.get("OCR_BACKEND_HOST", "127.0.0.1")
    port = int(os.environ.get("OCR_BACKEND_PORT", "8091"))
    ThreadingHTTPServer((host, port), Handler).serve_forever()


if __name__ == "__main__":
    main()
