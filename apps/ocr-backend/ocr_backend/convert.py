"""RapidOCR rows -> the vision worker's OCR backend contract.

The vision worker (apps/vision-worker, ocr.py) posts {"image": base64 PNG} and
reads {"texts": [{text, score, x, y, width, height}]} with x/y the centre of
the box in screenshot pixels.
"""

from __future__ import annotations

from typing import Any, Iterable


def to_texts(rows: Iterable[Any] | None) -> list[dict[str, object]]:
    texts: list[dict[str, object]] = []
    for row in rows or []:
        if not isinstance(row, (list, tuple)) or len(row) < 3:
            raise ValueError(f"OCR 结果行格式无法识别：{row!r}")
        box, text, score = row[0], row[1], row[2]
        xs = [float(point[0]) for point in box]
        ys = [float(point[1]) for point in box]
        x1, x2, y1, y2 = min(xs), max(xs), min(ys), max(ys)
        texts.append(
            {
                "text": str(text),
                "score": float(score),
                "x": int(round((x1 + x2) / 2)),
                "y": int(round((y1 + y2) / 2)),
                "width": max(1, int(round(x2 - x1))),
                "height": max(1, int(round(y2 - y1))),
            }
        )
    return texts
