"""Makes a PDF smaller without touching its words (decision MOF9): each picture in it is drawn
again at a target resolution and saved as JPEG with pypdf (BSD-3) and Pillow, and the file's
streams are compressed. Text, fonts and links are copied as they were, and every page's text is
read before and after to prove it.

    python ~/.agents/skills/pdf/scripts/compress.py /workspace/in/scan.pdf /workspace/out/scan-small.pdf \
        [--dpi 150] [--quality 70]

It prints one JSON object: `outcome` (`ok`, `no_gain` when nothing got smaller and the original
should go back as it is, or `refused` with `why`), `before` and `after` in bytes, `ratio`,
`pages`, `pictures` (how many were redrawn) and `text_same` (true only when every page reads the
same after). Never hand back a file whose `text_same` is false.
"""

from __future__ import annotations

import argparse
import io
import json
import sys
from pathlib import Path

from PIL import Image
from pypdf import PdfReader, PdfWriter
from pypdf.errors import PdfReadError

MOST_PIXELS = 80_000_000
MOST_PAGES = 2000


def emit(payload: dict) -> None:
    print(json.dumps(payload, ensure_ascii=False))


def page_texts(path: Path) -> list[str]:
    return [(page.extract_text() or "").strip() for page in PdfReader(str(path)).pages]


def page_inches(page) -> tuple[float, float]:
    """The most a picture can be shown on this page, in inches: the page itself, at most."""
    box = page.mediabox
    return float(box.width) / 72.0, float(box.height) / 72.0


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description="A smaller PDF, its words untouched.")
    parser.add_argument("source", type=Path)
    parser.add_argument("target", type=Path)
    parser.add_argument("--dpi", type=int, default=150)
    parser.add_argument("--quality", type=int, default=70)
    args = parser.parse_args(argv)
    Image.MAX_IMAGE_PIXELS = MOST_PIXELS
    dpi = max(72, min(args.dpi, 600))
    quality = max(30, min(args.quality, 95))
    if args.target.resolve() == args.source.resolve():
        emit({"outcome": "refused", "why": "Write the smaller file beside the original, never over it."})
        return 0
    try:
        reader = PdfReader(str(args.source))
        if reader.is_encrypted:
            emit({"outcome": "refused", "why": "It is locked: unlock it first (the pdf skill says how)."})
            return 0
        if len(reader.pages) > MOST_PAGES:
            emit({"outcome": "refused", "why": f"It has more than {MOST_PAGES} pages."})
            return 0
        before_text = page_texts(args.source)
        writer = PdfWriter(clone_from=reader)
    except (PdfReadError, OSError, ValueError) as error:
        emit({"outcome": "refused", "why": f"It would not open: {type(error).__name__}."})
        return 0

    redrawn = 0
    for page in writer.pages:
        width_in, height_in = page_inches(page)
        most_w, most_h = int(width_in * dpi), int(height_in * dpi)
        for image in page.images:
            try:
                picture = image.image
            except (OSError, ValueError, Image.DecompressionBombError):
                continue
            if picture is None:
                continue
            if picture.mode not in ("RGB", "L"):
                # Transparency and odd colour modes stay as they were: JPEG would change them.
                continue
            smaller = picture.copy()
            smaller.thumbnail((max(1, most_w), max(1, most_h)), Image.Resampling.LANCZOS)
            buffer = io.BytesIO()
            smaller.save(buffer, "JPEG", quality=quality, optimize=True)
            if buffer.tell() >= len(image.data):
                continue
            image.replace(smaller, quality=quality, optimize=True)
            redrawn += 1
        page.compress_content_streams()
    writer.compress_identical_objects(remove_duplicates=True, remove_unreferenced=True)
    args.target.parent.mkdir(parents=True, exist_ok=True)
    with args.target.open("wb") as out:
        writer.write(out)

    before, after = args.source.stat().st_size, args.target.stat().st_size
    same = page_texts(args.target) == before_text
    if after >= before:
        args.target.unlink()
        emit({"outcome": "no_gain", "before": before, "after": after, "pages": len(before_text), "pictures": redrawn, "text_same": True})
        return 0
    emit({
        "outcome": "ok" if same else "text_changed",
        "file": str(args.target),
        "before": before,
        "after": after,
        "ratio": round(after / before, 3),
        "pages": len(before_text),
        "pictures": redrawn,
        "text_same": same,
    })
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
