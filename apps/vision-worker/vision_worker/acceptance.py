from __future__ import annotations

import json
import time

from vision_worker.fixtures import build_cases
from vision_worker.match import match_images


def main() -> None:
    rows = []
    for case in build_cases():
        started = time.perf_counter()
        result = match_images(
            case.screenshot,
            case.template,
            method=case.method,  # type: ignore[arg-type]
            threshold=0.2 if case.method == "feature" else None,
        )
        elapsed_ms = (time.perf_counter() - started) * 1000
        ok = (not result.matched) if case.name == "miss" else result.matched
        rows.append(
            {
                "group": case.name,
                "method": result.method,
                "matched": result.matched,
                "score": round(result.score, 4),
                "x": result.x,
                "y": result.y,
                "elapsedMs": round(elapsed_ms, 2),
                "ok": ok,
            }
        )
    print(json.dumps({"cases": rows, "passed": all(row["ok"] for row in rows)}, indent=2))
    if not all(row["ok"] for row in rows):
        raise SystemExit(1)


if __name__ == "__main__":
    main()
