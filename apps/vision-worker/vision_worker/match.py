from __future__ import annotations

from dataclasses import dataclass
from typing import Literal

import cv2
import numpy as np

Method = Literal["template", "feature"]

DEFAULT_TEMPLATE_THRESHOLD = 0.8
DEFAULT_FEATURE_THRESHOLD = 0.2
TEMPLATE_SCALES = tuple(round(scale, 2) for scale in np.arange(0.5, 2.05, 0.1))


@dataclass(frozen=True)
class MatchArea:
    x: int
    y: int
    width: int
    height: int


@dataclass(frozen=True)
class MatchResult:
    matched: bool
    score: float
    x: int
    y: int
    width: int
    height: int
    method: Method

    def to_json(self) -> dict[str, object]:
        return {
            "matched": self.matched,
            "score": self.score,
            "x": self.x,
            "y": self.y,
            "width": self.width,
            "height": self.height,
            "method": self.method,
        }


def decode_png(bytes_in: bytes, label: str) -> np.ndarray:
    array = np.frombuffer(bytes_in, dtype=np.uint8)
    image = cv2.imdecode(array, cv2.IMREAD_COLOR)
    if image is None:
        raise ValueError(f"{label} 不是可读的 PNG")
    return image


def _gray(image: np.ndarray) -> np.ndarray:
    return cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)


def _crop(image: np.ndarray, area: MatchArea | None) -> tuple[np.ndarray, int, int]:
    if area is None:
        return image, 0, 0
    height, width = image.shape[:2]
    x1 = max(0, area.x)
    y1 = max(0, area.y)
    x2 = min(width, area.x + area.width)
    y2 = min(height, area.y + area.height)
    if x2 <= x1 or y2 <= y1:
        raise ValueError("area 超出截图范围")
    return image[y1:y2, x1:x2], x1, y1


def _template_match(screenshot: np.ndarray, template: np.ndarray) -> MatchResult:
    shot_gray = _gray(screenshot)
    tmpl_gray = _gray(template)
    tmpl_h, tmpl_w = tmpl_gray.shape[:2]
    best_score = -1.0
    best_box = (0, 0, tmpl_w, tmpl_h)
    for scale in TEMPLATE_SCALES:
        width = max(1, int(round(tmpl_w * scale)))
        height = max(1, int(round(tmpl_h * scale)))
        if width > shot_gray.shape[1] or height > shot_gray.shape[0]:
            continue
        scaled = tmpl_gray if scale == 1.0 else cv2.resize(tmpl_gray, (width, height), interpolation=cv2.INTER_AREA)
        result = cv2.matchTemplate(shot_gray, scaled, cv2.TM_CCOEFF_NORMED)
        _, max_val, _, max_loc = cv2.minMaxLoc(result)
        if float(max_val) > best_score:
            best_score = float(max_val)
            best_box = (int(max_loc[0]), int(max_loc[1]), width, height)
    x, y, width, height = best_box
    score = max(0.0, min(1.0, best_score if best_score > 0 else 0.0))
    return MatchResult(
        matched=False,
        score=score,
        x=x + width // 2,
        y=y + height // 2,
        width=width,
        height=height,
        method="template",
    )


def _feature_match(screenshot: np.ndarray, template: np.ndarray) -> MatchResult:
    shot_gray = _gray(screenshot)
    tmpl_gray = _gray(template)
    orb = cv2.ORB_create(nfeatures=2000)
    kp_tmpl, des_tmpl = orb.detectAndCompute(tmpl_gray, None)
    kp_shot, des_shot = orb.detectAndCompute(shot_gray, None)
    tmpl_h, tmpl_w = tmpl_gray.shape[:2]
    empty = MatchResult(
        matched=False,
        score=0.0,
        x=0,
        y=0,
        width=tmpl_w,
        height=tmpl_h,
        method="feature",
    )
    if des_tmpl is None or des_shot is None or len(kp_tmpl) < 4 or len(kp_shot) < 4:
        return empty
    matcher = cv2.BFMatcher(cv2.NORM_HAMMING, crossCheck=False)
    pairs = matcher.knnMatch(des_tmpl, des_shot, k=2)
    good = []
    for pair in pairs:
        if len(pair) < 2:
            continue
        first, second = pair[0], pair[1]
        if first.distance < 0.75 * second.distance:
            good.append(first)
    if len(good) < 4:
        score = len(good) / max(len(kp_tmpl), 1)
        return MatchResult(
            matched=False,
            score=round(min(1.0, score), 6),
            x=0,
            y=0,
            width=tmpl_w,
            height=tmpl_h,
            method="feature",
        )
    src = np.float32([kp_tmpl[m.queryIdx].pt for m in good]).reshape(-1, 1, 2)
    dst = np.float32([kp_shot[m.trainIdx].pt for m in good]).reshape(-1, 1, 2)
    homography, mask = cv2.findHomography(src, dst, cv2.RANSAC, 5.0)
    if homography is None or mask is None:
        return empty
    inliers = int(mask.ravel().sum())
    score = inliers / max(len(good), 1)
    corners = np.float32(
        [[0, 0], [tmpl_w, 0], [tmpl_w, tmpl_h], [0, tmpl_h]]
    ).reshape(-1, 1, 2)
    projected = cv2.perspectiveTransform(corners, homography).reshape(4, 2)
    xs = projected[:, 0]
    ys = projected[:, 1]
    x1, x2 = int(round(xs.min())), int(round(xs.max()))
    y1, y2 = int(round(ys.min())), int(round(ys.max()))
    width = max(1, x2 - x1)
    height = max(1, y2 - y1)
    return MatchResult(
        matched=False,
        score=round(min(1.0, float(score)), 6),
        x=x1 + width // 2,
        y=y1 + height // 2,
        width=width,
        height=height,
        method="feature",
    )


def match_images(
    screenshot_png: bytes,
    template_png: bytes,
    *,
    method: Method = "template",
    threshold: float | None = None,
    area: MatchArea | None = None,
) -> MatchResult:
    if method not in ("template", "feature"):
        raise ValueError("method 只能是 template 或 feature")
    if threshold is not None:
        if not 0 <= threshold <= 1:
            raise ValueError("threshold 必须在 0 和 1 之间")
        cutoff = threshold
    else:
        cutoff = (
            DEFAULT_TEMPLATE_THRESHOLD
            if method == "template"
            else DEFAULT_FEATURE_THRESHOLD
        )
    screenshot = decode_png(screenshot_png, "screenshot")
    template = decode_png(template_png, "template")
    region, offset_x, offset_y = _crop(screenshot, area)
    result = (
        _template_match(region, template)
        if method == "template"
        else _feature_match(region, template)
    )
    matched = result.score >= cutoff
    return MatchResult(
        matched=matched,
        score=result.score,
        x=result.x + offset_x,
        y=result.y + offset_y,
        width=result.width,
        height=result.height,
        method=method,
    )
