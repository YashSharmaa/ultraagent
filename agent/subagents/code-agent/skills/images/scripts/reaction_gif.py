"""A reaction GIF made here, from words and an optional emoji or mood: animated text, shapes and
colour that loop, sized to play inline (decisions PXG1 to PXG4). No vendor, no network and no
font that is not in the image: Pillow draws every frame, with Noto or DejaVu for the words and
Noto Color Emoji for the emoji.

    python ~/.agents/skills/images/scripts/reaction_gif.py --words "Congrats team" --emoji "🎉" \
        --mood party --out /workspace/out/congrats.gif [--photo /workspace/in/photo.jpg] [--seconds 2]

or `--spec <file.json>` holding {"words": ..., "emoji": ..., "mood": ...}, so words never pass
through a shell. Moods: party, love, laugh, wow, yes, no, sad, calm, hype (party when left out).
`--photo` puts their own photo behind the words; only their own photo or one made for them.

Every frame carries "Made with AI" in its corner and the file carries it in its comment (VS3):
`--label` adds words beside it and never takes it off (decision MY4). The GIF is at most 480 px
wide, at most 3 s a loop and at most 1 MB, and loops forever; one that cannot fit is refused.
It prints one JSON object: `outcome` (`ok` or `refused`), `file`, `bytes`, `pixels`, `frames`,
`seconds`, `loop`, `label`, `mark_box` and `mood`.
"""

from __future__ import annotations

import argparse
import io
import json
import math
import random
import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageOps

from meme import EMOJI, draw_line
from picturekit import ai_label, emit, font, open_picture, pixels_only

MOST_WIDTH = 480
MOST_SECONDS = 3.0
MOST_BYTES = 1024 * 1024
MOST_CHARS = 60
MOST_EMOJI = 3
#: One frame every 80 ms: GIF delays are in hundredths of a second, so 12.5 frames a second.
FRAME_MS = 80
MOODS = ("party", "love", "laugh", "wow", "yes", "no", "sad", "calm", "hype")

#: Each mood's two background colours, what moves behind the words, and how the words move.
LOOKS = {
    "party": ((92, 37, 160), (236, 72, 153), "confetti", "bounce"),
    "love": ((190, 24, 93), (251, 113, 133), "hearts", "pulse"),
    "laugh": ((234, 179, 8), (249, 115, 22), "none", "wobble"),
    "wow": ((30, 58, 138), (6, 182, 212), "rays", "pop"),
    "yes": ((21, 128, 61), (74, 222, 128), "check", "pop"),
    "no": ((127, 29, 29), (100, 116, 139), "none", "shake"),
    "sad": ((51, 65, 85), (100, 116, 139), "rain", "sink"),
    "calm": ((15, 118, 110), (59, 130, 246), "waves", "float"),
    "hype": ((239, 68, 68), (168, 85, 247), "stars", "jump"),
}
CONFETTI = ((250, 204, 21), (34, 211, 238), (255, 255, 255), (74, 222, 128), (251, 146, 60))


def refuse(why: str) -> int:
    emit({"outcome": "refused", "why": why})
    return 0


def gradient(width: int, height: int, top: tuple, bottom: tuple) -> Image.Image:
    column = Image.new("RGB", (1, height))
    for y in range(height):
        share = y / max(1, height - 1)
        column.putpixel((0, y), tuple(round(a + (b - a) * share) for a, b in zip(top, bottom)))
    return column.resize((width, height)).convert("RGBA")


def shifted(colour: tuple, turn: float) -> tuple:
    """The colour turned round the hue wheel by `turn` (0 to 1), for hype's cycling ground."""
    import colorsys

    h, s, v = colorsys.rgb_to_hsv(*(c / 255 for c in colour))
    return tuple(round(c * 255) for c in colorsys.hsv_to_rgb((h + turn) % 1, s, v))


def emoji_only(text: str) -> str | None:
    """The emoji in `text`, at most MOST_EMOJI of them, or None where anything else is in it."""
    text = "".join(text.split())
    if text == "":
        return ""
    if EMOJI.fullmatch(text) is None:
        return None
    shown = [c for c in text if c not in "️‍"]
    return text if len(shown) <= MOST_EMOJI else None


def width_of(draw: ImageDraw.ImageDraw, text: str, size: int) -> float:
    """As meme.draw_line lays a line out: words by the font, each emoji one size wide."""
    face = font(size)
    total = 0.0
    for part in (p for p in EMOJI.split(text) if p):
        total += size * len([c for c in part if c not in "️‍"]) if EMOJI.fullmatch(part) else draw.textlength(part, font=face)
    return total


def wrapped(draw: ImageDraw.ImageDraw, words: str, size: int, room: float) -> list[str] | None:
    lines: list[str] = []
    for word in words.split():
        if lines and width_of(draw, f"{lines[-1]} {word}", size) <= room:
            lines[-1] = f"{lines[-1]} {word}"
        elif width_of(draw, word, size) <= room:
            lines.append(word)
        else:
            return None
    return lines if len(lines) <= 3 else None


def words_layer(width: int, height: int, words: str, top: int) -> Image.Image:
    """The words once, centred under `top`, as large as fit in three lines: moved per frame."""
    layer = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    draw = ImageDraw.Draw(layer)
    room_w, room_h = width * 0.86, (height - top) * 0.62
    size = max(14, height // 5)
    lines = wrapped(draw, words, size, room_w)
    while size > 14 and (lines is None or len(lines) * size * 1.2 > room_h):
        size -= 2
        lines = wrapped(draw, words, size, room_w)
    lines = lines or [words]
    block = len(lines) * int(size * 1.2)
    y = top + max(0, ((height - top) - block) // 2) - size // 6
    for line in lines:
        y += draw_line(layer, line, y, size)
    return layer


def emoji_layer(emoji: str, size: int) -> Image.Image | None:
    if emoji == "":
        return None
    canvas = Image.new("RGBA", (size * (len(emoji) + 1), size + size // 2), (0, 0, 0, 0))
    draw_line(canvas, emoji, size // 4, size)
    box = canvas.getbbox()
    return canvas.crop(box) if box else None


def moved(layer: Image.Image, scale: float, angle: float) -> Image.Image:
    if abs(scale - 1) > 0.002:
        layer = layer.resize((max(1, round(layer.width * scale)), max(1, round(layer.height * scale))), Image.Resampling.BICUBIC)
    if abs(angle) > 0.05:
        layer = layer.rotate(angle, Image.Resampling.BICUBIC, expand=True)
    return layer


def place(frame: Image.Image, layer: Image.Image, centre: tuple[float, float]) -> None:
    x, y = round(centre[0] - layer.width / 2), round(centre[1] - layer.height / 2)
    frame.paste(layer, (x, y), layer)


def motion(kind: str, t: float) -> tuple[float, float, float, float]:
    """How the words sit at time t (0 to 1, one loop): (scale, angle, dx, dy) as shares of the frame."""
    wave = math.sin(2 * math.pi * t)
    if kind == "bounce":
        return 1.0, 0.0, 0.0, -abs(math.sin(2 * math.pi * t * 2)) * 0.05
    if kind == "pulse":
        return 1 + 0.07 * abs(math.sin(2 * math.pi * t * 2)), 0.0, 0.0, 0.0
    if kind == "wobble":
        return 1.0, 6 * math.sin(2 * math.pi * t * 3), 0.0, 0.01 * wave
    if kind == "pop":
        return 0.9 + 0.12 * (0.5 - 0.5 * math.cos(2 * math.pi * t)), 0.0, 0.0, 0.0
    if kind == "shake":
        return 1.0, 0.0, 0.035 * math.sin(2 * math.pi * t * 4), 0.0
    if kind == "sink":
        return 1.0, 0.0, 0.0, 0.03 * wave
    if kind == "float":
        return 1.0, 2 * wave, 0.0, 0.025 * wave
    if kind == "jump":
        return 1 + 0.05 * abs(wave), 3 * math.sin(2 * math.pi * t * 4), 0.0, -abs(math.sin(2 * math.pi * t * 2)) * 0.06
    return 1.0, 0.0, 0.0, 0.0


def heart(draw: ImageDraw.ImageDraw, x: float, y: float, r: float, fill: tuple) -> None:
    draw.ellipse((x - r, y - r, x, y), fill=fill)
    draw.ellipse((x, y - r, x + r, y), fill=fill)
    draw.polygon(((x - r, y - r * 0.4), (x + r, y - r * 0.4), (x, y + r)), fill=fill)


def star(draw: ImageDraw.ImageDraw, x: float, y: float, r: float, fill: tuple) -> None:
    points = []
    for i in range(10):
        reach = r if i % 2 == 0 else r * 0.45
        angle = math.pi / 2 + i * math.pi / 5
        points.append((x + reach * math.cos(angle), y - reach * math.sin(angle)))
    draw.polygon(points, fill=fill)


def scenery(frame: Image.Image, kind: str, t: float, seed: int) -> None:
    """What moves behind the words, each thing on a whole number of cycles a loop, so it joins up."""
    width, height = frame.size
    draw = ImageDraw.Draw(frame)
    rng = random.Random(seed)
    if kind in ("confetti", "hearts", "rain", "stars"):
        count = {"confetti": 34, "hearts": 12, "rain": 40, "stars": 14}[kind]
        for _ in range(count):
            x0, y0, laps = rng.random(), rng.random(), rng.choice((1, 1, 2))
            size = rng.uniform(0.012, 0.03) * width
            colour = rng.choice(CONFETTI)
            if kind == "hearts":
                y = (y0 - t * laps) % 1.1 - 0.05
                heart(draw, x0 * width + 6 * math.sin(2 * math.pi * (t * laps + x0)), y * height, size * 1.6, (255, 228, 230, 255))
            elif kind == "rain":
                y = (y0 + t * laps * 2) % 1.1 - 0.05
                draw.line((x0 * width, y * height, x0 * width - 2, y * height + size * 2.2), fill=(191, 219, 254, 255), width=2)
            elif kind == "stars":
                glow = 0.5 + 0.5 * math.sin(2 * math.pi * (t * laps * 2 + y0))
                star(draw, x0 * width, y0 * height, size * (0.6 + glow), (255, 255, 200, 255))
            else:
                y = (y0 + t * laps) % 1.1 - 0.05
                spin = abs(math.cos(2 * math.pi * (t * laps * 2 + x0)))
                draw.rectangle((x0 * width, y * height, x0 * width + size, y * height + size * max(0.2, spin)), fill=colour)
    elif kind == "rays":
        centre = (width / 2, height / 2)
        reach = max(width, height)
        for i in range(12):
            a0 = 2 * math.pi * (i / 12 + t / 12)
            a1 = a0 + math.pi / 24
            draw.polygon((centre, (centre[0] + reach * math.cos(a0), centre[1] + reach * math.sin(a0)),
                          (centre[0] + reach * math.cos(a1), centre[1] + reach * math.sin(a1))), fill=(255, 255, 255, 40))
    elif kind == "waves":
        for band in range(4):
            points = [(x, height * (0.62 + band * 0.1) + 8 * math.sin(2 * math.pi * (x / width * 2 + t + band / 4)))
                      for x in range(0, width + 8, 8)]
            draw.line(points, fill=(255, 255, 255, 70), width=3)
    elif kind == "check":
        grow = min(1.0, 0.5 - 0.5 * math.cos(2 * math.pi * t) + 0.25)
        size = min(width, height) * 0.16
        x, y = width * 0.86, height * 0.2
        path = [(x - size * 0.5, y), (x - size * 0.15, y + size * 0.35), (x + size * 0.5, y - size * 0.4)]
        draw.ellipse((x - size * 0.8, y - size * 0.8, x + size * 0.8, y + size * 0.8), fill=(255, 255, 255, 60))
        draw.line(path[:2] if grow < 0.5 else path, fill=(255, 255, 255, 255), width=max(3, round(size * 0.14 * grow)))


def mark(frame: Image.Image, label: str) -> tuple[int, int, int, int]:
    """The AI mark in the bottom-left corner, on a band dark enough that nothing moving behind it
    (confetti, a ray) can take a letter away in any frame. Its box."""
    size = max(12, round(min(frame.size) * 0.045))
    face = font(size, bold=False)
    draw = ImageDraw.Draw(frame)
    left, top, right, bottom = draw.textbbox((0, 0), label, font=face)
    pad = max(3, size // 3)
    box = (pad, frame.height - (bottom - top) - 3 * pad, pad * 3 + (right - left), frame.height - pad)
    band = Image.new("RGBA", frame.size, (0, 0, 0, 0))
    ImageDraw.Draw(band).rounded_rectangle(box, radius=pad, fill=(0, 0, 0, 215))
    frame.alpha_composite(band)
    ImageDraw.Draw(frame).text((box[0] + pad, box[1] + pad - top), label, font=face, fill=(255, 255, 255, 255))
    return box


def background(width: int, height: int, look: tuple, photo: Image.Image | None, t: float, mood: str) -> Image.Image:
    if photo is not None:
        zoom = 1 + 0.03 * (0.5 - 0.5 * math.cos(2 * math.pi * t))
        grown = photo.resize((round(width * zoom), round(height * zoom)), Image.Resampling.BICUBIC)
        left, top = (grown.width - width) // 2, (grown.height - height) // 2
        frame = grown.crop((left, top, left + width, top + height)).convert("RGBA")
        frame.alpha_composite(Image.new("RGBA", frame.size, (0, 0, 0, 70)))
        return frame
    top, bottom = look[0], look[1]
    if mood == "hype":
        top, bottom = shifted(top, t), shifted(bottom, t)
    return gradient(width, height, top, bottom)


def frames_for(words: str, emoji: str, mood: str, width: int, height: int, count: int, photo: Image.Image | None, label: str):
    look = LOOKS[mood]
    emoji_size = round(min(width, height) * 0.22)
    top = round(emoji_size * 1.15) if emoji else 0
    text = words_layer(width, height, words, top)
    face = emoji_layer(emoji, emoji_size)
    shown: list[Image.Image] = []
    box = (0, 0, 0, 0)
    for index in range(count):
        t = index / count
        frame = background(width, height, look, photo, t, mood)
        # On a layer of its own, so a soft ray or wave blends with the ground instead of replacing it.
        overlay = Image.new("RGBA", frame.size, (0, 0, 0, 0))
        scenery(overlay, look[2], t, seed=len(words) * 31 + MOODS.index(mood))
        frame.alpha_composite(overlay)
        scale, angle, dx, dy = motion(look[3], t)
        place(frame, moved(text, scale, angle), (width / 2 + dx * width, height / 2 + dy * height))
        if face is not None:
            bob = math.sin(2 * math.pi * t * 2) * 0.03 * height
            place(frame, moved(face, 1 + 0.06 * math.sin(2 * math.pi * t * 2), 0), (width / 2, top * 0.55 + bob))
        box = mark(frame, label)
        shown.append(frame.convert("RGB"))
    return shown, box


def encoded(frames: list[Image.Image], colours: int, step: int, label: str, photo: bool) -> tuple[bytes, int]:
    """The GIF on one shared palette, looping forever, with the label in its comment, and its frames.
    Every `step`th frame is kept, and only as many as fit in the time the whole set took."""
    kept = frames[: len(frames) // step * step : step]
    sample = Image.new("RGB", (kept[0].width, kept[0].height * min(4, len(kept))))
    for slot, frame in enumerate(kept[:: max(1, len(kept) // 4)][:4]):
        sample.paste(frame, (0, slot * kept[0].height))
    palette = sample.quantize(colors=colours, method=Image.Quantize.MEDIANCUT)
    dither = Image.Dither.FLOYDSTEINBERG if photo else Image.Dither.NONE
    indexed = [pixels_only(frame.quantize(palette=palette, dither=dither)) for frame in kept]
    out = io.BytesIO()
    indexed[0].save(
        out, "GIF", save_all=True, append_images=indexed[1:], duration=FRAME_MS * step, loop=0,
        disposal=1, optimize=False, comment=label.encode("utf-8"),
    )
    return out.getvalue(), len(kept)


def read_spec(path: Path) -> dict:
    if path.stat().st_size > 4096:
        raise ValueError("the spec is larger than 4 KB")
    spec = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(spec, dict) or set(spec) - {"words", "emoji", "mood"}:
        raise ValueError("the spec holds words, emoji and mood only")
    if not all(isinstance(value, str) for value in spec.values()):
        raise ValueError("every value in the spec is text")
    return spec


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description="A looping reaction GIF from words.")
    parser.add_argument("--words", default="")
    parser.add_argument("--emoji", default="")
    parser.add_argument("--mood", default="")
    parser.add_argument("--spec", type=Path)
    parser.add_argument("--photo", type=Path)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--width", type=int, default=MOST_WIDTH)
    parser.add_argument("--seconds", type=float, default=2.0)
    parser.add_argument("--label", default="Made with AI")
    args = parser.parse_args(argv)
    try:
        spec = read_spec(args.spec) if args.spec else {}
    except (OSError, ValueError) as error:
        return refuse(f"{type(error).__name__}: {error}")
    words = " ".join(spec.get("words", args.words).split())
    emoji = emoji_only(spec.get("emoji", args.emoji))
    mood = (spec.get("mood", args.mood) or "party").strip().lower()
    if args.out.suffix.lower() != ".gif":
        return refuse("A reaction GIF is a .gif.")
    if not words or len(words) > MOST_CHARS:
        return refuse(f"Give the words, at most {MOST_CHARS} characters.")
    if emoji is None:
        return refuse(f"--emoji takes emoji only, at most {MOST_EMOJI}.")
    if mood not in MOODS:
        return refuse(f"--mood is one of {', '.join(MOODS)}.")
    # Its limits hold whatever is asked: 480 px, 3 s and 1 MB at most.
    width = max(160, min(args.width, MOST_WIDTH))
    seconds = max(1.0, min(args.seconds, MOST_SECONDS))
    label = ai_label(args.label)
    photo = None
    height = round(width * 3 / 4)
    if args.photo is not None:
        try:
            opened = open_picture(args.photo).convert("RGB")
        except (OSError, ValueError, Image.DecompressionBombError) as error:
            return refuse(f"{type(error).__name__}: {error}")
        height = round(width * max(0.5625, min(1.0, opened.height / opened.width)))
        photo = ImageOps.fit(opened, (width, height), Image.Resampling.LANCZOS)
    # Whole frames that fit in the time asked, never past it: 3 s is 37 frames, 2.96 s.
    count = max(2, int(seconds * 1000) // FRAME_MS)
    # Smaller each try until it fits in 1 MB: fewer colours, then fewer pixels, then fewer frames.
    tries = ((128, 1.0, 1), (64, 1.0, 1), (64, 0.85, 1), (48, 0.75, 2), (32, 0.66, 2))
    drawn: dict[float, tuple[list[Image.Image], tuple]] = {}
    for colours, scale, step in tries:
        w, h = round(width * scale), round(height * scale)
        if scale not in drawn:
            drawn[scale] = frames_for(words, emoji, mood, w, h, count, None if photo is None else photo.resize((w, h)), label)
        frames, box = drawn[scale]
        data, shown = encoded(frames, colours, step, label, photo is not None)
        if len(data) > MOST_BYTES:
            continue
        # Written once, when it fits: nothing half-made is left behind.
        try:
            args.out.parent.mkdir(parents=True, exist_ok=True)
            args.out.write_bytes(data)
        except OSError as error:
            return refuse(f"{type(error).__name__}: {error}")
        emit({
            "outcome": "ok", "file": str(args.out), "bytes": len(data), "pixels": [w, h], "frames": shown,
            "seconds": round(shown * FRAME_MS * step / 1000, 2), "loop": "forever", "label": label,
            "mark_box": list(box), "mood": mood,
        })
        return 0
    return refuse("It would not fit in 1 MB; try fewer words or no photo.")


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
