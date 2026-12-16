"""A collage of their photos in a grid, each upright, cropped to fill its cell, with nothing of
their metadata left in the result.

    python ~/.agents/skills/images/scripts/collage.py /workspace/in/a.jpg /workspace/in/b.jpg ... \
        --out /workspace/out/collage.jpg [--columns 3] [--width 2048] [--gap 12] [--background white]

Two to 36 photos. It prints one JSON object: `outcome` (`ok`, or `refused` with `why`), `file`,
`pixels`, `used` (the photos in the order placed) and `failed` (each that would not open, and why).
"""

from __future__ import annotations

import argparse
import math
import sys
from pathlib import Path

from PIL import Image, ImageOps

from picturekit import emit, marked, open_picture, save

MOST_PHOTOS = 36


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description="Photos in a grid.")
    parser.add_argument("photos", type=Path, nargs="+")
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--columns", type=int, default=0)
    parser.add_argument("--width", type=int, default=2048)
    parser.add_argument("--gap", type=int, default=12)
    parser.add_argument("--background", default="white")
    parser.add_argument("--label", default="Made with AI")
    args = parser.parse_args(argv)

    if not 2 <= len(args.photos) <= MOST_PHOTOS:
        emit({"outcome": "refused", "why": f"A collage takes 2 to {MOST_PHOTOS} photos."})
        return 0
    width = max(400, min(args.width, 6000))
    pictures, used, failed = [], [], []
    for path in args.photos:
        try:
            pictures.append(open_picture(path).convert("RGB"))
            used.append(path.name)
        except (OSError, ValueError, Image.DecompressionBombError) as error:
            failed.append({"file": path.name, "why": type(error).__name__})
    if len(pictures) < 2:
        emit({"outcome": "refused", "why": "Fewer than two of the photos would open.", "failed": failed})
        return 0
    columns = args.columns or math.ceil(math.sqrt(len(pictures)))
    rows = math.ceil(len(pictures) / columns)
    gap = max(0, min(args.gap, 80))
    cell = (width - gap * (columns + 1)) // columns
    sheet = Image.new("RGB", (width, rows * cell + gap * (rows + 1)), args.background)
    for index, picture in enumerate(pictures):
        tile = ImageOps.fit(picture, (cell, cell), Image.Resampling.LANCZOS)
        x = gap + (index % columns) * (cell + gap)
        y = gap + (index // columns) * (cell + gap)
        sheet.paste(tile, (x, y))
    wrote = save(marked(sheet, args.label), args.out, label=args.label)
    emit({"outcome": "ok", **wrote, "used": used, "failed": failed})
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
