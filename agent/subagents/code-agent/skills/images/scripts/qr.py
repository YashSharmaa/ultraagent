"""A QR code, made with segno (BSD-3), read back with zxing-cpp (Apache-2.0) before it is handed back.

    python ~/.agents/skills/images/scripts/qr.py "<text or link>" --out /workspace/out/qr.png \
        [--scale 12] [--error m] [--wifi SSID --password ... --security WPA] [--label "Made with AI"]

The text goes in exactly as given. `--wifi` makes a Wi-Fi join code instead (the text is then
ignored). PNG or SVG by the out file's name. It prints one JSON object: `outcome` (`ok`, or
`refused` with `why`), `file`, `version` (the code's size), `error` (its correction level) and
`reads_back` (what zxing-cpp read from the PNG; `ok` only when that is the text exactly).
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

import segno
import segno.helpers
from PIL import Image

from picturekit import emit, save

MOST_CHARS = 2000


def read_back(path: Path) -> str | None:
    import zxingcpp

    with Image.open(path) as image:
        found = zxingcpp.read_barcodes(image.convert("L"))
    return found[0].text if found else None


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description="A QR code, read back before it is handed back.")
    parser.add_argument("text", nargs="?", default="")
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--scale", type=int, default=12)
    parser.add_argument("--error", choices=["l", "m", "q", "h"], default="m")
    parser.add_argument("--wifi", help="A Wi-Fi network's name, for a join code.")
    parser.add_argument("--password", default=None)
    parser.add_argument("--security", default="WPA")
    parser.add_argument("--label", default="", help="Small words under the code, such as what it opens.")
    args = parser.parse_args(argv)

    if args.wifi:
        code = segno.helpers.make_wifi(ssid=args.wifi, password=args.password, security=args.security, error=args.error)
        text = None
    else:
        if not args.text or len(args.text) > MOST_CHARS:
            emit({"outcome": "refused", "why": f"The text has to be 1 to {MOST_CHARS} characters."})
            return 0
        code = segno.make(args.text, error=args.error, micro=False)
        text = args.text
    out = args.out
    if out.suffix.lower() == ".svg":
        code.save(str(out), scale=args.scale, border=4)
        emit({"outcome": "ok", "file": str(out), "version": code.version, "error": code.error, "reads_back": None})
        return 0
    if out.suffix.lower() != ".png":
        emit({"outcome": "refused", "why": "Write a .png or an .svg."})
        return 0
    staging = out.with_suffix(".tmp.png")
    code.save(str(staging), scale=args.scale, border=4)
    with Image.open(staging) as image:
        picture = image.convert("RGB")
    staging.unlink()
    if args.label:
        from PIL import ImageDraw

        from picturekit import font

        face = font(max(14, args.scale * 2), bold=False)
        extra = max(24, args.scale * 4)
        framed = Image.new("RGB", (picture.width, picture.height + extra), "white")
        framed.paste(picture, (0, 0))
        draw = ImageDraw.Draw(framed)
        width = draw.textlength(args.label, font=face)
        draw.text(((framed.width - width) / 2, picture.height), args.label, font=face, fill="black")
        picture = framed
    # A code is not drawn over: the made-with-AI mark goes in the PNG's own text (VS3).
    wrote = save(picture, out)
    read = read_back(out)
    ok = read is not None and (text is None or read == text)
    emit({
        "outcome": "ok" if ok else "unreadable",
        **wrote,
        "version": code.version,
        "error": code.error,
        "reads_back": read,
    })
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
