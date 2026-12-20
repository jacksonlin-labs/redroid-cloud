from __future__ import annotations

from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from threading import Thread
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from vision_worker.content import ContentStore
from vision_worker.fixtures import EXACT_SHOT, build_cases
from vision_worker.ocr import parse_backend_payload
from vision_worker.server import serve


def test_parse_paddle_and_normalized_payloads() -> None:
    paddle = [
        [[[10, 20], [90, 20], [90, 50], [10, 50]], ["登录", 0.98]],
    ]
    hits = parse_backend_payload(paddle)
    assert hits[0].text == "登录"
    assert hits[0].score == 0.98
    assert hits[0].width == 80
    assert hits[0].x == 50

    normalized = {
        "texts": [
            {"text": "设置", "score": 0.9, "x": 12, "y": 40, "width": 20, "height": 10}
        ]
    }
    plain = parse_backend_payload(normalized)
    assert plain[0].text == "设置"
    assert plain[0].x == 12


def _post(url: str, payload: dict[str, object]) -> tuple[int, dict[str, object]]:
    request = Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        headers={"content-type": "application/json"},
        method="POST",
    )
    try:
        with urlopen(request) as response:
            return response.status, json.loads(response.read().decode("utf-8"))
    except HTTPError as error:
        return error.code, json.loads(error.read().decode("utf-8"))


def test_ocr_route_absent_when_backend_unconfigured() -> None:
    store = ContentStore()
    server = serve("127.0.0.1", 0, store, ocr_url=None)
    thread = Thread(target=server.serve_forever, daemon=True)
    thread.start()
    port = server.server_address[1]
    try:
        with urlopen(f"http://127.0.0.1:{port}/health") as response:
            health = json.loads(response.read().decode("utf-8"))
        assert health["ocr"] is False
        status, body = _post(
            f"http://127.0.0.1:{port}/ocr",
            {"screenshotContentId": EXACT_SHOT},
        )
        assert status == 404
        assert "OCR" in body["error"]
    finally:
        server.shutdown()


def test_ocr_filters_backend_hits() -> None:
    class Backend(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args: object) -> None:
            return

        def do_POST(self) -> None:  # noqa: N802
            length = int(self.headers.get("content-length") or "0")
            self.rfile.read(length)
            payload = {
                "texts": [
                    {"text": "登录", "score": 0.99, "x": 120, "y": 240, "width": 80, "height": 40},
                    {"text": "取消", "score": 0.8, "x": 300, "y": 240, "width": 80, "height": 40},
                ]
            }
            body = json.dumps(payload).encode("utf-8")
            self.send_response(200)
            self.send_header("content-type", "application/json")
            self.send_header("content-length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

    backend = ThreadingHTTPServer(("127.0.0.1", 0), Backend)
    Thread(target=backend.serve_forever, daemon=True).start()
    store = ContentStore()
    for case in build_cases():
        store.put(case.screenshot_id, case.screenshot)
        store.put(case.template_id, case.template)
    worker = serve(
        "127.0.0.1",
        0,
        store,
        ocr_url=f"http://127.0.0.1:{backend.server_address[1]}/predict",
    )
    Thread(target=worker.serve_forever, daemon=True).start()
    try:
        with urlopen(f"http://127.0.0.1:{worker.server_address[1]}/health") as response:
            health = json.loads(response.read().decode("utf-8"))
        assert health["ocr"] is True
        status, body = _post(
            f"http://127.0.0.1:{worker.server_address[1]}/ocr",
            {"screenshotContentId": EXACT_SHOT, "text": "登录"},
        )
        assert status == 200
        assert len(body["hits"]) == 1
        assert body["hits"][0]["text"] == "登录"
        assert body["hits"][0]["score"] == 0.99
    finally:
        worker.shutdown()
        backend.shutdown()
