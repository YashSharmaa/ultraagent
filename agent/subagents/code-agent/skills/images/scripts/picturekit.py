"""What the picture scripts share (decisions MOF6 to MOF8): open a picture defensively, write one
with nothing but its pixels, and mark a made picture as made with AI (VS3).

A picture someone sent can be built to attack: a decompression bomb (a small file that opens to
billions of pixels), a name that reads as an option, or a path out of the folder. So every open is
bounded by MOST_PIXELS, every path is resolved and kept under the folder it came from, and nothing
is read from a path that starts with "-".
"""

from __future__ import annotations

import json
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont, ImageOps, PngImagePlugin

#: Past this many pixels a picture is not a photo, and is not opened.
MOST_PIXELS = 80_000_000
#: The mark a made picture carries, in its corner and, for a PNG, in its own text chunk.
AI_LABEL = "Made with AI"
FONT_DIRS = ("/usr/share/fonts/truetype/noto", "/usr/share/fonts/truetype/dejavu", "/usr/share/fonts/truetype/liberation")
EMOJI_FONT = "/usr/share/fonts/truetype/noto/NotoColorEmoji.ttf"


def emit(payload: dict) -> None:
    print(json.dumps(payload, ensure_ascii=False))


def safe_input(path: Path, under: Path | None = None) -> Path:
    """A file to read: it exists, is not a link out, and when `under` is given it sits inside it."""
    if str(path).startswith("-"):
        raise ValueError(f"{path} reads as an option; pass ./{path}")
    resolved = path.resolve(strict=True)
    if under is not None and not resolved.is_relative_to(under.resolve()):
        raise ValueError(f"{path} is outside {under}")
    if not resolved.is_file():
        raise ValueError(f"{path} is not a file")
    return resolved


def open_picture(path: Path) -> Image.Image:
    """The picture, upright, its pixels loaded, refused past MOST_PIXELS before it is decoded."""
    Image.MAX_IMAGE_PIXELS = MOST_PIXELS
    with Image.open(safe_input(path)) as opened:
        width, height = opened.size
        if width * height > MOST_PIXELS:
            raise Image.DecompressionBombError(f"{width}x{height} is more than a photo")
        opened.load()
        return ImageOps.exif_transpose(opened) or opened.copy()


def pixels_only(image: Image.Image) -> Image.Image:
    clean = Image.frombytes(image.mode, image.size, image.tobytes())
    if image.mode == "P":
        clean.putpalette(image.getpalette() or [])
    return clean


def font(size: int, bold: bool = True) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    names = ("NotoSans-Black.ttf", "NotoSans-Bold.ttf", "DejaVuSans-Bold.ttf", "LiberationSans-Bold.ttf") if bold else (
        "NotoSans-Regular.ttf", "DejaVuSans.ttf", "LiberationSans-Regular.ttf")
    for folder in FONT_DIRS:
        for name in names:
            candidate = Path(folder) / name
            if candidate.exists():
                return ImageFont.truetype(str(candidate), size)
    return ImageFont.load_default(size)


def ai_label(label: str | None = AI_LABEL) -> str:
    """The words a made picture carries: "Made with AI" always, with any of the caller's beside it.
    An empty or other label never takes the mark off (VS3, decision MY4)."""
    words = " ".join((label or "").split())[:60]
    return words if AI_LABEL.lower() in words.lower() else (f"{AI_LABEL} · {words}" if words else AI_LABEL)


def marked(image: Image.Image, label: str = AI_LABEL) -> Image.Image:
    """The picture with the label small in its bottom-left corner, on a soft band it reads through."""
    label = ai_label(label)
    base = image.convert("RGBA")
    size = max(10, round(min(base.size) * 0.028))
    face = font(size, bold=False)
    draw = ImageDraw.Draw(base)
    left, top, right, bottom = draw.textbbox((0, 0), label, font=face)
    pad = max(3, size // 3)
    box = (pad, base.height - (bottom - top) - 3 * pad, pad * 3 + (right - left), base.height - pad)
    band = Image.new("RGBA", base.size, (0, 0, 0, 0))
    ImageDraw.Draw(band).rounded_rectangle(box, radius=pad, fill=(0, 0, 0, 120))
    base.alpha_composite(band)
    ImageDraw.Draw(base).text((box[0] + pad, box[1] + pad - top), label, font=face, fill=(255, 255, 255, 235))
    return base if image.mode == "RGBA" else base.convert("RGB")


def save(image: Image.Image, target: Path, label: str = AI_LABEL, **options) -> dict:
    """Writes the picture from its pixels alone, with the label in a PNG's text, and says what it wrote."""
    target.parent.mkdir(parents=True, exist_ok=True)
    clean = pixels_only(image)
    suffix = target.suffix.lower()
    if suffix == ".png":
        info = PngImagePlugin.PngInfo()
        info.add_text("Comment", ai_label(label))
        clean.save(target, "PNG", pnginfo=info, optimize=True)
    elif suffix in (".jpg", ".jpeg"):
        clean.convert("RGB").save(target, "JPEG", quality=options.get("quality", 90))
    elif suffix == ".webp":
        clean.save(target, "WEBP", **options)
    else:
        raise ValueError(f"{suffix} is not a picture format these scripts write")
    return {"file": str(target), "bytes": target.stat().st_size, "pixels": list(clean.size)}
