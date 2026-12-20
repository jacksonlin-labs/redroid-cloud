from __future__ import annotations

import json
from threading import Thread
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from vision_worker.content import ContentStore
from vision_worker.fixtures import EXACT_SHOT, EXACT_TMPL, MISS_SHOT, MISS_TMPL, build_cases
from vision_worker.server import serve


def _json(url: str, payload: dict[str, object]) -> dict[str, object]:
    request = Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        headers={"content-type": "application/json"},
        method="POST",
    )
    with urlopen(request) as response:
        return json.loads(response.read().decode("utf-8"))


def test_match_endpoint_returns_score_on_hit_and_miss() -> None:
    store = ContentStore()
    for case in build_cases():
        store.put(case.screenshot_id, case.screenshot)
        store.put(case.template_id, case.template)
    server = serve("127.0.0.1", 0, store)
    thread = Thread(target=server.serve_forever, daemon=True)
    thread.start()
    port = server.server_address[1]
    try:
        hit = _json(
            f"http://127.0.0.1:{port}/match",
            {
                "screenshotContentId": EXACT_SHOT,
                "templateContentId": EXACT_TMPL,
                "method": "template",
            },
        )
        assert hit["matched"] is True
        assert hit["score"] >= 0.8
        assert hit["width"] > 0

        miss = _json(
            f"http://127.0.0.1:{port}/match",
            {
                "screenshotContentId": MISS_SHOT,
                "templateContentId": MISS_TMPL,
                "method": "template",
            },
        )
        assert miss["matched"] is False
        assert "score" in miss
        assert miss["score"] < 0.8

        try:
            _json(
                f"http://127.0.0.1:{port}/match",
                {
                    "screenshotContentId": "00000000-0000-4000-8000-000000000000",
                    "templateContentId": EXACT_TMPL,
                    "method": "template",
                },
            )
            raise AssertionError("missing content should 404")
        except HTTPError as error:
            assert error.code == 404
            body = json.loads(error.read().decode("utf-8"))
            assert "score" not in body
            assert "error" in body
    finally:
        server.shutdown()
