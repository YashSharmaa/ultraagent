"""A labelled grid of every slide in a deck, for picking template layouts.

    python thumbnail.py deck.pptx [prefix]

Ours (decision HX57), in place of Anthropic's thumbnail.py, which rendered
through LibreOffice and pdftoppm (MPL and GPL). Same arguments and output:
`<prefix>.jpg`, split into `<prefix>-N.jpg` past 12 slides, with each file
printed. The slides are our own approximate drawing (sandbox-render): good for
choosing a layout and spotting overflow, not a pixel-exact view.
"""

import argparse
import sys
import tempfile
from pathlib import Path

from PIL import Image, ImageDraw

sys.path.insert(0, "/opt/sandbox/python")
from sandbox_tools.render import render_pptx  # noqa: E402

COLS, PER_GRID, CELL_W = 4, 12, 400


def grids(pictures, prefix):
    written = []
    for start in range(0, len(pictures), PER_GRID):
        batch = pictures[start : start + PER_GRID]
        thumbs = []
        for path in batch:
            with Image.open(path) as image:
                image = image.convert("RGB")
                image.thumbnail((CELL_W, CELL_W))
                thumbs.append(image.copy())
        cell_h = max(t.height for t in thumbs) + 28
        rows = (len(thumbs) + COLS - 1) // COLS
        sheet = Image.new("RGB", (COLS * (CELL_W + 12) + 12, rows * (cell_h + 12) + 12), "white")
        draw = ImageDraw.Draw(sheet)
        for i, thumb in enumerate(thumbs):
            x = 12 + (i % COLS) * (CELL_W + 12)
            y = 12 + (i // COLS) * (cell_h + 12)
            draw.text((x, y), f"Slide {start + i + 1}", fill="black")
            sheet.paste(thumb, (x, y + 24))
            draw.rectangle((x - 1, y + 23, x + thumb.width, y + 24 + thumb.height), outline="#999999")
        name = f"{prefix}.jpg" if len(pictures) <= PER_GRID else f"{prefix}-{start // PER_GRID + 1}.jpg"
        sheet.save(name, quality=88)
        written.append(name)
    return written


def main():
    parser = argparse.ArgumentParser(description="Create thumbnail grids of a PowerPoint deck")
    parser.add_argument("input", help="Input PowerPoint file (.pptx)")
    parser.add_argument("output_prefix", nargs="?", default="thumbnails", help="Output prefix (default: thumbnails)")
    args = parser.parse_args()
    deck = Path(args.input)
    if deck.suffix.lower() != ".pptx" or not deck.is_file():
        print(f"Error: Invalid PowerPoint file: {args.input}", file=sys.stderr)
        sys.exit(1)
    with tempfile.TemporaryDirectory() as scratch:
        pictures, issues = render_pptx(deck, Path(scratch), None, 1000)
        if not pictures:
            print("Error: No slides found", file=sys.stderr)
            sys.exit(1)
        written = grids(pictures, args.output_prefix)
    print(f"Created {len(written)} grid(s):")
    for name in written:
        print(f"  {name}")
    for issue in issues:
        print(f"  check: {issue}")


if __name__ == "__main__":
    main()
