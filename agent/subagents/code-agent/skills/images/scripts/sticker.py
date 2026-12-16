"""A sticker: a WebP whose longer side is 512 pixels, on a transparent ground, small enough for
Telegram (512 KB) and WhatsApp (100 KB, both sides exactly 512), marked as made with AI (VS3).

    python ~/.agents/skills/images/scripts/sticker.py /workspace/in/cutout.png --out /workspace/out/sticker.webp \
        [--whatsapp] [--outline 8]

Give it a cut-out first (`sandbox-cutout photo.jpg cutout.png --background transparent`) for a
photo; a picture with no transparency keeps its own background. `--whatsapp` pads it to 512 by
512. It prints one JSON object: `outcome` (`ok` or `refused`), `file`, `bytes`, `pixels` and
`quality` (the WebP quality it took to fit).
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

from PIL import Image, ImageFilter

from picturekit import emit, marked, open_picture, save

SIDE = 512
LIMIT_TELEGRAM = 512 * 1024
LIMIT_WHATSAPP = 100 * 1024


def with_outline(picture: Image.Image, width: int) -> Image.Image:
    """A white edge round the cut-out, as stickers have, drawn from its own alpha."""
    if width <= 0:
        return picture
    alpha = picture.getchannel("A")
    grown = alpha.filter(ImageFilter.MaxFilter(width * 2 + 1))
    edge = Image.new("RGBA", picture.size, (255, 255, 255, 0))
    edge.putalpha(grown)
    edge.alpha_composite(picture)
    return edge


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description="A sticker from a picture.")
    parser.add_argument("picture", type=Path)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--whatsapp", action="store_true")
    parser.add_argument("--outline", type=int, default=8)
    parser.add_argument("--label", default="Made with AI")
    args = parser.parse_args(argv)
    if args.out.suffix.lower() != ".webp":
        emit({"outcome": "refused", "why": "A sticker is a .webp."})
        return 0
    try:
        picture = open_picture(args.picture).convert("RGBA")
    except (OSError, ValueError, Image.DecompressionBombError) as error:
        emit({"outcome": "refused", "why": f"{type(error).__name__}: {error}"})
        return 0
    box = picture.getchannel("A").getbbox()
    if box:
        picture = picture.crop(box)
    outline = max(0, min(args.outline, 24))
    room = SIDE - 2 * outline
    picture.thumbnail((room, room), Image.Resampling.LANCZOS)
    if max(picture.size) < room:
        scale = room / max(picture.size)
        picture = picture.resize((round(picture.width * scale), round(picture.height * scale)), Image.Resampling.LANCZOS)
    padded = Image.new("RGBA", (picture.width + 2 * outline, picture.height + 2 * outline), (0, 0, 0, 0))
    padded.alpha_composite(picture, (outline, outline))
    sticker = with_outline(padded, outline)
    if args.whatsapp:
        square = Image.new("RGBA", (SIDE, SIDE), (0, 0, 0, 0))
        square.alpha_composite(sticker, ((SIDE - sticker.width) // 2, (SIDE - sticker.height) // 2))
        sticker = square
    sticker = marked(sticker, args.label)
    limit = LIMIT_WHATSAPP if args.whatsapp else LIMIT_TELEGRAM
    for quality in (90, 80, 70, 60, 50, 40, 30):
        wrote = save(sticker, args.out, label=args.label, quality=quality, method=6)
        if wrote["bytes"] <= limit:
            emit({"outcome": "ok", **wrote, "quality": quality})
            return 0
    args.out.unlink(missing_ok=True)
    emit({"outcome": "refused", "why": f"It would not fit in {limit // 1024} KB even at quality 30."})
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
