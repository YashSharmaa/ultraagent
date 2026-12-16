"""Builds matplotlib's font list into the image, in a stable byte order.

Run once at build time: `python -m sandbox_tools.fontcache <folder>`. The
login profile copies the list to the machine's own matplotlib folder in /tmp,
so the first chart on a new machine does not scan every font (decision HX55).
The lists are sorted because the scan's order follows the file system's, and
two builds of the same inputs must write the same bytes (HX50).
"""

from __future__ import annotations

import json
import os
import sys
from pathlib import Path


def main(argv: list[str]) -> int:
    folder = Path(argv[0])
    folder.mkdir(parents=True, exist_ok=True)
    os.environ["MPLCONFIGDIR"] = str(folder)
    from matplotlib import font_manager  # builds and writes the list

    written = sorted(folder.glob("fontlist-*.json"))
    if len(written) != 1:
        print(f"expected one font list in {folder}, found {len(written)}", file=sys.stderr)
        return 1
    data = json.loads(written[0].read_text(encoding="utf-8"))
    for key in ("ttflist", "afmlist"):
        data[key] = sorted(
            data.get(key, []),
            key=lambda entry: json.dumps(entry, sort_keys=True),
        )
    written[0].write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")
    # Reading it back proves matplotlib takes the sorted list as its own.
    loaded = font_manager.json_load(written[0])
    if getattr(loaded, "_version", None) != font_manager.FontManager.__version__:
        print("matplotlib did not accept the sorted font list", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
