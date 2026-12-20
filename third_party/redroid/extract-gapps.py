"""Extracts only MindTheGapps' payload from its flashable zip.

META-INF, the bundled toybox and the installer shell script are recovery
scaffolding for flashing a real handset. None of it has any business inside an
image, so the extraction is an allowlist rather than a full unpack.
"""

import sys
import zipfile

WANTED = ("system/product/", "system/system_ext/")


def main() -> int:
    archive, out = sys.argv[1:3]
    with zipfile.ZipFile(archive) as source:
        members = [name for name in source.namelist() if name.startswith(WANTED)]
        if not members:
            print(
                "GApps zip carries no system/product or system/system_ext",
                file=sys.stderr,
            )
            return 1
        source.extractall(out, members)
    print(f"extracted {len(members)} files", file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
