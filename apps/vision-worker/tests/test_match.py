from __future__ import annotations

from vision_worker.fixtures import build_cases
from vision_worker.match import match_images


def test_three_real_groups_and_a_scored_miss() -> None:
    cases = {case.name: case for case in build_cases()}

    exact = match_images(
        cases["exact"].screenshot,
        cases["exact"].template,
        method="template",
    )
    assert exact.matched is True
    assert exact.score >= 0.8
    assert abs(exact.x - cases["exact"].expected_x) <= 8
    assert abs(exact.y - cases["exact"].expected_y) <= 8

    scaled = match_images(
        cases["scaled"].screenshot,
        cases["scaled"].template,
        method="template",
    )
    assert scaled.matched is True
    assert scaled.score >= 0.8
    assert abs(scaled.x - cases["scaled"].expected_x) <= 16
    assert abs(scaled.y - cases["scaled"].expected_y) <= 16

    occluded = match_images(
        cases["occluded"].screenshot,
        cases["occluded"].template,
        method="feature",
        threshold=0.2,
    )
    assert occluded.matched is True
    assert occluded.score >= 0.2
    assert abs(occluded.x - cases["occluded"].expected_x) <= 24
    assert abs(occluded.y - cases["occluded"].expected_y) <= 24

    missed = match_images(
        cases["miss"].screenshot,
        cases["miss"].template,
        method="template",
    )
    assert missed.matched is False
    assert isinstance(missed.score, float)
    assert 0 <= missed.score < 0.8
