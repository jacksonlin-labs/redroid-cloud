from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

import cv2
import numpy as np

from vision_worker.content import ContentStore

EXACT_SHOT = "11111111-1111-4111-8111-111111111111"
EXACT_TMPL = "11111111-1111-4111-8111-111111111112"
SCALE_SHOT = "22222222-2222-4222-8222-222222222221"
SCALE_TMPL = "22222222-2222-4222-8222-222222222222"
OCCLUDE_SHOT = "33333333-3333-4333-8333-333333333331"
OCCLUDE_TMPL = "33333333-3333-4333-8333-333333333332"
MISS_SHOT = "44444444-4444-4444-8444-444444444441"
MISS_TMPL = "44444444-4444-4444-8444-444444444442"

SCREEN_W = 720
SCREEN_H = 1280
MARKER_SIZE = 96
MARKER_X = 240
MARKER_Y = 480


def _encode_png(image: np.ndarray) -> bytes:
    ok, encoded = cv2.imencode(".png", image)
    if not ok:
        raise RuntimeError("PNG 编码失败")
    return encoded.tobytes()


def _noise_background(width: int, height: int, seed: int) -> np.ndarray:
    rng = np.random.default_rng(seed)
    base = np.full((height, width, 3), 48, dtype=np.uint8)
    grain = rng.integers(0, 40, size=(height, width, 3), dtype=np.uint8)
    return cv2.add(base, grain)


def _marker(size: int, seed: int) -> np.ndarray:
    rng = np.random.default_rng(seed)
    cells = 8
    cell = size // cells
    image = np.zeros((size, size, 3), dtype=np.uint8)
    palette = np.array(
        [
            [30, 90, 220],
            [20, 180, 80],
            [200, 40, 40],
            [240, 200, 30],
            [180, 60, 200],
            [20, 200, 200],
        ],
        dtype=np.uint8,
    )
    for row in range(cells):
        for col in range(cells):
            color = palette[(row * 3 + col * 5 + seed) % len(palette)]
            if rng.random() < 0.15:
                color = palette[(row + col) % len(palette)]
            y1, x1 = row * cell, col * cell
            image[y1 : y1 + cell, x1 : x1 + cell] = color
    cv2.circle(image, (size // 2, size // 2), size // 6, (255, 255, 255), -1)
    cv2.circle(image, (size // 2, size // 2), size // 12, (10, 10, 10), -1)
    for index in range(12):
        angle = index * 0.52
        radius = size // 3
        cx = int(size / 2 + radius * np.cos(angle))
        cy = int(size / 2 + radius * np.sin(angle))
        cv2.circle(image, (cx, cy), 3 + index % 3, (255, 255, 255), -1)
    return image


def _place(background: np.ndarray, marker: np.ndarray, x: int, y: int) -> np.ndarray:
    out = background.copy()
    h, w = marker.shape[:2]
    out[y : y + h, x : x + w] = marker
    return out


@dataclass(frozen=True)
class FixtureCase:
    name: str
    screenshot_id: str
    template_id: str
    method: str
    expected_x: int
    expected_y: int
    screenshot: bytes
    template: bytes


def build_cases() -> list[FixtureCase]:
    marker = _marker(MARKER_SIZE, 7)
    template = _encode_png(marker)
    exact = _place(_noise_background(SCREEN_W, SCREEN_H, 1), marker, MARKER_X, MARKER_Y)

    scaled_size = int(MARKER_SIZE * 1.25)
    scaled_marker = cv2.resize(marker, (scaled_size, scaled_size), interpolation=cv2.INTER_LINEAR)
    scaled = _place(
        _noise_background(SCREEN_W, SCREEN_H, 2),
        scaled_marker,
        MARKER_X,
        MARKER_Y,
    )

    occluded = exact.copy()
    cover_h = MARKER_SIZE // 2
    occluded[
        MARKER_Y : MARKER_Y + cover_h,
        MARKER_X : MARKER_X + MARKER_SIZE,
    ] = (8, 8, 8)

    other = _marker(MARKER_SIZE, 99)

    cx = MARKER_X + MARKER_SIZE // 2
    cy = MARKER_Y + MARKER_SIZE // 2
    scaled_cx = MARKER_X + scaled_size // 2
    scaled_cy = MARKER_Y + scaled_size // 2
    return [
        FixtureCase(
            name="exact",
            screenshot_id=EXACT_SHOT,
            template_id=EXACT_TMPL,
            method="template",
            expected_x=cx,
            expected_y=cy,
            screenshot=_encode_png(exact),
            template=template,
        ),
        FixtureCase(
            name="scaled",
            screenshot_id=SCALE_SHOT,
            template_id=SCALE_TMPL,
            method="template",
            expected_x=scaled_cx,
            expected_y=scaled_cy,
            screenshot=_encode_png(scaled),
            template=template,
        ),
        FixtureCase(
            name="occluded",
            screenshot_id=OCCLUDE_SHOT,
            template_id=OCCLUDE_TMPL,
            method="feature",
            expected_x=cx,
            expected_y=cy,
            screenshot=_encode_png(occluded),
            template=template,
        ),
        FixtureCase(
            name="miss",
            screenshot_id=MISS_SHOT,
            template_id=MISS_TMPL,
            method="template",
            expected_x=-1,
            expected_y=-1,
            screenshot=_encode_png(exact),
            template=_encode_png(other),
        ),
    ]


def seed_store(store: ContentStore, directory: Path | None = None) -> list[FixtureCase]:
    cases = build_cases()
    if directory is not None:
        directory.mkdir(parents=True, exist_ok=True)
    for case in cases:
        store.put(case.screenshot_id, case.screenshot)
        store.put(case.template_id, case.template)
        if directory is not None:
            (directory / f"{case.screenshot_id}.png").write_bytes(case.screenshot)
            (directory / f"{case.template_id}.png").write_bytes(case.template)
    return cases


def write_fixtures(directory: Path) -> None:
    seed_store(ContentStore(directory), directory)


if __name__ == "__main__":
    write_fixtures(Path("fixtures"))
