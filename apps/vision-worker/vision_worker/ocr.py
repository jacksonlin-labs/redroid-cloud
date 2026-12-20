from __future__ import annotations

from dataclasses import dataclass
import json
import os
from typing import Any
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen
import base64
import re

from vision_worker.match import MatchArea


@dataclass(frozen=True)
class OcrHit:
    text: str
    score: float
    x: int
    y: int
    width: int
    height: int

    def to_json(self) -> dict[str, object]:
        return {
            "text": self.text,
            "score": self.score,
            "x": self.x,
            "y": self.y,
            "width": self.width,
            "height": self.height,
        }


def ocr_backend_url() -> str | None:
    value = os.environ.get("OCR_BACKEND_URL", "").strip()
    return value or None


def _box_from_points(points: list[Any]) -> tuple[int, int, int, int]:
    xs: list[float] = []
    ys: list[float] = []
    for point in points:
        if not isinstance(point, (list, tuple)) or len(point) < 2:
            continue
        xs.append(float(point[0]))
        ys.append(float(point[1]))
    if not xs or not ys:
        raise ValueError("OCR 框缺少坐标")
    x1, x2 = int(round(min(xs))), int(round(max(xs)))
    y1, y2 = int(round(min(ys))), int(round(max(ys)))
    return x1, y1, max(1, x2 - x1), max(1, y2 - y1)


def parse_backend_payload(payload: object) -> list[OcrHit]:
    if isinstance(payload, dict) and isinstance(payload.get("texts"), list):
        hits: list[OcrHit] = []
        for item in payload["texts"]:
            if not isinstance(item, dict):
                continue
            text = item.get("text") or item.get("transcription")
            if not isinstance(text, str) or text == "":
                continue
            score = item.get("score", item.get("confidence", 1.0))
            hits.append(
                OcrHit(
                    text=text,
                    score=float(score),
                    x=int(item["x"]),
                    y=int(item["y"]),
                    width=int(item["width"]),
                    height=int(item["height"]),
                )
            )
        return hits
    rows: list[Any]
    if isinstance(payload, dict) and isinstance(payload.get("results"), list):
        rows = payload["results"]
    elif isinstance(payload, list):
        rows = payload
    else:
        raise ValueError("OCR 后端响应无法识别")
    hits = []
    for item in rows:
        if isinstance(item, dict):
            text = item.get("text") or item.get("transcription")
            points = item.get("points") or item.get("bbox")
            if not isinstance(text, str) or not isinstance(points, list):
                continue
            x, y, width, height = _box_from_points(points)
            score = float(item.get("score", item.get("confidence", 1.0)))
            hits.append(OcrHit(text=text, score=score, x=x + width // 2, y=y + height // 2, width=width, height=height))
            continue
        if isinstance(item, (list, tuple)) and len(item) >= 2:
            points, rec = item[0], item[1]
            if isinstance(rec, (list, tuple)) and rec:
                text = str(rec[0])
                score = float(rec[1]) if len(rec) > 1 else 1.0
            else:
                text = str(rec)
                score = 1.0
            if not isinstance(points, list):
                continue
            x, y, width, height = _box_from_points(points)
            hits.append(OcrHit(text=text, score=score, x=x + width // 2, y=y + height // 2, width=width, height=height))
    return hits


def _matches_query(hit: OcrHit, text: str | None, contains: str | None, pattern: str | None) -> bool:
    if text is not None and hit.text != text:
        return False
    if contains is not None and contains not in hit.text:
        return False
    if pattern is not None and re.search(pattern, hit.text) is None:
        return False
    return True


def _in_area(hit: OcrHit, area: MatchArea | None) -> bool:
    if area is None:
        return True
    return (
        area.x <= hit.x <= area.x + area.width
        and area.y <= hit.y <= area.y + area.height
    )


def recognize(
    screenshot_png: bytes,
    *,
    backend_url: str,
    text: str | None = None,
    text_contains: str | None = None,
    text_matches: str | None = None,
    threshold: float | None = None,
    area: MatchArea | None = None,
    timeout_s: float = 15.0,
) -> list[OcrHit]:
    body = json.dumps({"image": base64.b64encode(screenshot_png).decode("ascii")}).encode("utf-8")
    request = Request(
        backend_url,
        data=body,
        headers={"content-type": "application/json"},
        method="POST",
    )
    try:
        with urlopen(request, timeout=timeout_s) as response:
            raw = response.read().decode("utf-8")
    except HTTPError as error:
        detail = error.read().decode("utf-8", errors="replace")[:300]
        raise ValueError(f"OCR 后端 HTTP {error.code} {detail}") from error
    except URLError as error:
        raise ValueError(f"OCR 后端不可达：{error.reason}") from error
    try:
        payload = json.loads(raw)
    except json.JSONDecodeError as error:
        raise ValueError(f"OCR 后端返回了非 JSON：{raw[:300]}") from error
    hits = parse_backend_payload(payload)
    cutoff = 0.0 if threshold is None else threshold
    return [
        hit
        for hit in hits
        if hit.score >= cutoff
        and _in_area(hit, area)
        and _matches_query(hit, text, text_contains, text_matches)
    ]
