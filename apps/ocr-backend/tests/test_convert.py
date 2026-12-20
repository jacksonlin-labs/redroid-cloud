import pytest

from ocr_backend.convert import to_texts


def test_rapidocr_rows_become_centre_boxes():
    rows = [
        [[[10.0, 20.0], [110.0, 20.0], [110.0, 60.0], [10.0, 60.0]], "设置", 0.98],
        [[[0, 0], [5, 0], [5, 2], [0, 2]], "x", 0.5],
    ]
    assert to_texts(rows) == [
        {"text": "设置", "score": 0.98, "x": 60, "y": 40, "width": 100, "height": 40},
        {"text": "x", "score": 0.5, "x": 2, "y": 1, "width": 5, "height": 2},
    ]


def test_nothing_recognised_is_an_empty_list():
    assert to_texts(None) == []


def test_malformed_rows_are_refused_not_skipped():
    with pytest.raises(ValueError):
        to_texts([["only-two", 1]])
