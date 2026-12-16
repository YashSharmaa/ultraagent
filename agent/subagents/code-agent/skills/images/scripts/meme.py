"""A meme: words at the top and bottom of their photo, white with a black outline, emoji drawn in
colour with Noto Color Emoji (OFL-1.1), and marked as made with AI (VS3).

    python ~/.agents/skills/images/scripts/meme.py /workspace/in/photo.jpg --top "WHEN THE BUILD" \
        --bottom "PASSES FIRST TIME 🎉" --out /workspace/out/meme.jpg

Use only a photo they sent, or one made for them. A meme is never made to look like a real post,
a screenshot of a person's account or a news item, and never of a real person's face unless it is
their own photo of themselves or a friend who is in on it. It prints one JSON object: `outcome`,
`file`, `pixels`, and `shrunk` when the words had to be made smaller to fit.
"""

from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

from picturekit import EMOJI_FONT, emit, font, marked, open_picture, save

#: Emoji, by the blocks they live in, so they go to the colour font.
EMOJI = re.compile("([\U0001F000-\U0001FAFF☀-➿️‍]+)")
MOST_CHARS = 120


def emoji_face(size: int):
    if not Path(EMOJI_FONT).exists():
        return None
    # The colour font is a bitmap at 109 px: drawn at that size, then scaled to fit the line.
    return ImageFont.truetype(EMOJI_FONT, 109)


def draw_line(canvas: Image.Image, text: str, y: int, size: int) -> int:
    """Draws one line centred at y, words with an outline and emoji in colour. Its height."""
    face = font(size)
    emoji = emoji_face(size)
    draw = ImageDraw.Draw(canvas)
    parts = [part for part in EMOJI.split(text) if part]
    widths = []
    for part in parts:
        if EMOJI.fullmatch(part) and emoji is not None:
            widths.append(size * len([c for c in part if c not in "️‍"]))
        else:
            widths.append(draw.textlength(part, font=face))
    x = (canvas.width - sum(widths)) / 2
    stroke = max(2, size // 14)
    for part, width in zip(parts, widths):
        if EMOJI.fullmatch(part) and emoji is not None:
            glyph = Image.new("RGBA", (int(109 * 1.3 * len(part)) + 20, 140), (0, 0, 0, 0))
            ImageDraw.Draw(glyph).text((0, 0), part, font=emoji, embedded_color=True)
            box = glyph.getbbox()
            if box:
                glyph = glyph.crop(box)
                scale = size / max(1, glyph.height)
                glyph = glyph.resize((max(1, int(glyph.width * scale)), size), Image.Resampling.LANCZOS)
                canvas.alpha_composite(glyph, (int(x), int(y)))
        else:
            draw.text((x, y), part, font=face, fill="white", stroke_width=stroke, stroke_fill="black")
        x += width
    return int(size * 1.2)


def fitted_size(canvas: Image.Image, text: str, start: int) -> int:
    draw = ImageDraw.Draw(canvas)
    size = start
    while size > 12 and draw.textlength(text, font=font(size)) > canvas.width * 0.94:
        size -= 2
    return size


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description="Words on a photo, as a meme.")
    parser.add_argument("photo", type=Path)
    parser.add_argument("--top", default="")
    parser.add_argument("--bottom", default="")
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--label", default="Made with AI")
    args = parser.parse_args(argv)
    if not (args.top or args.bottom) or len(args.top) > MOST_CHARS or len(args.bottom) > MOST_CHARS:
        emit({"outcome": "refused", "why": f"Give --top or --bottom, each at most {MOST_CHARS} characters."})
        return 0
    try:
        picture = open_picture(args.photo).convert("RGBA")
    except (OSError, ValueError, Image.DecompressionBombError) as error:
        emit({"outcome": "refused", "why": f"{type(error).__name__}: {error}"})
        return 0
    picture.thumbnail((2048, 2048))
    start = max(18, picture.height // 9)
    shrunk = False
    margin = picture.height // 40
    if args.top:
        size = fitted_size(picture, args.top, start)
        shrunk |= size < start
        draw_line(picture, args.top, margin, size)
    if args.bottom:
        size = fitted_size(picture, args.bottom, start)
        shrunk |= size < start
        draw_line(picture, args.bottom, picture.height - margin - int(size * 1.25) - picture.height // 25, size)
    wrote = save(marked(picture, args.label).convert("RGB"), args.out, label=args.label)
    emit({"outcome": "ok", **wrote, "shrunk": shrunk})
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
