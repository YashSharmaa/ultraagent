"""Does one job to every photo in a folder, with a count in and a count out, and a contact sheet.

    python ~/.agents/skills/images/scripts/batch.py /workspace/in/<folder> --out /workspace/out/<name> \
        [--fit 1200x1200 | --max 1600] [--square] [--background white] [--format jpg|png|webp] \
        [--quality 88] [--logo /workspace/in/logo.png] [--logo-share 0.18]

Every photo is turned upright first (its EXIF orientation), and what is written is built from the
pixels alone, so location, camera and every other tag are gone (only the colour profile stays).
Nothing is upscaled: a photo smaller than the frame keeps its size and is listed in `small`. The
originals are never written over. A file that is not a picture, or will not open, is listed in
`failed` with why, and the rest go on.

It prints one JSON object: `outcome` (`ok`, or `nothing_done`), `in` and `out` (the counts),
`wrote` (each output's path, size and pixels), `failed`, `small`, and `sheet`: a contact sheet of
the first results, to open with `read_file` and look at before handing anything back.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from PIL import Image, ImageOps, UnidentifiedImageError

PICTURES = {".jpg", ".jpeg", ".png", ".webp", ".tif", ".tiff", ".bmp", ".gif", ".heic", ".heif"}
SAVE_AS = {"jpg": ("JPEG", ".jpg"), "png": ("PNG", ".png"), "webp": ("WEBP", ".webp")}
#: Past this many pixels a picture is not a photo, and is not opened (a decompression bomb).
MOST_PIXELS = 80_000_000
SHEET_MOST = 12


def emit(payload: dict) -> None:
    print(json.dumps(payload, ensure_ascii=False))


def size_of(text: str) -> tuple[int, int]:
    width, _, height = text.lower().partition("x")
    if not width.isdigit() or not height.isdigit() or int(width) < 1 or int(height) < 1:
        raise argparse.ArgumentTypeError(f"{text} is not a size like 1200x1200")
    return int(width), int(height)


def heif_opener() -> bool:
    try:
        from pillow_heif import register_heif_opener  # type: ignore[import-not-found]
    except ImportError:
        return False
    register_heif_opener()
    return True


def upright(image: Image.Image) -> Image.Image:
    return ImageOps.exif_transpose(image) or image


def pixels_only(image: Image.Image) -> Image.Image:
    """The picture with nothing but its pixels: no EXIF, no GPS, no camera, no comments."""
    clean = Image.frombytes(image.mode, image.size, image.tobytes())
    if image.mode == "P":
        clean.putpalette(image.getpalette() or [])
    return clean


def flattened(image: Image.Image, background: str | None, keeps_alpha: bool) -> Image.Image:
    if image.mode in ("RGBA", "LA", "P") and (background or not keeps_alpha):
        rgba = image.convert("RGBA")
        base = Image.new("RGBA", rgba.size, background or "white")
        base.alpha_composite(rgba)
        return base.convert("RGB")
    if image.mode not in ("RGB", "RGBA", "L"):
        return image.convert("RGB")
    return image


def framed(image: Image.Image, args: argparse.Namespace) -> tuple[Image.Image, bool]:
    """The picture in its frame, never larger than it was. True when it was too small to fill it."""
    width, height = image.size
    if args.fit:
        frame_w, frame_h = args.fit
        small = width < frame_w and height < frame_h
        if args.square or args.crop:
            if small:
                return image, True
            return ImageOps.fit(image, (frame_w, frame_h), Image.Resampling.LANCZOS), False
        copy = image.copy()
        copy.thumbnail((frame_w, frame_h), Image.Resampling.LANCZOS)
        return copy, small
    if args.max:
        copy = image.copy()
        copy.thumbnail((args.max, args.max), Image.Resampling.LANCZOS)
        return copy, max(width, height) < args.max
    if args.square:
        side = min(width, height)
        return ImageOps.fit(image, (side, side), Image.Resampling.LANCZOS), False
    return image, False


def with_logo(image: Image.Image, logo: Image.Image, share: float) -> Image.Image:
    width = max(1, round(image.width * share))
    height = max(1, round(logo.height * width / logo.width))
    mark = logo.resize((width, height), Image.Resampling.LANCZOS)
    margin = max(4, round(image.width * 0.03))
    base = image.convert("RGBA")
    base.alpha_composite(mark, (base.width - width - margin, base.height - height - margin))
    return base.convert(image.mode if image.mode in ("RGB", "RGBA") else "RGB")


def contact_sheet(paths: list[Path], out: Path) -> str | None:
    if not paths:
        return None
    cell, columns = 240, 4
    rows = (min(len(paths), SHEET_MOST) + columns - 1) // columns
    sheet = Image.new("RGB", (columns * cell, rows * cell), "white")
    for index, path in enumerate(paths[:SHEET_MOST]):
        with Image.open(path) as shown:
            thumb = shown.convert("RGB")
            thumb.thumbnail((cell - 8, cell - 8))
            x = (index % columns) * cell + (cell - thumb.width) // 2
            y = (index // columns) * cell + (cell - thumb.height) // 2
            sheet.paste(thumb, (x, y))
    target = out / "_contact-sheet.jpg"
    sheet.save(target, "JPEG", quality=80)
    return str(target)


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description="One job over every photo in a folder.")
    parser.add_argument("folder", type=Path)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--fit", type=size_of, help="Fit inside WxH, keeping the shape.")
    parser.add_argument("--crop", action="store_true", help="With --fit, fill WxH exactly, cropping the edges.")
    parser.add_argument("--max", type=int, help="The longer side at most this many pixels.")
    parser.add_argument("--square", action="store_true", help="Crop to a square from the middle.")
    parser.add_argument("--background", help="A colour behind transparent parts, such as white.")
    parser.add_argument("--format", choices=sorted(SAVE_AS), help="Write every result in this format.")
    parser.add_argument("--quality", type=int, default=88)
    parser.add_argument("--logo", type=Path, help="A logo to put in the bottom right corner.")
    parser.add_argument("--logo-share", type=float, default=0.18, help="The logo's width as a share of the photo's.")
    args = parser.parse_args(argv)

    Image.MAX_IMAGE_PIXELS = MOST_PIXELS
    heif = heif_opener()
    if not args.folder.is_dir():
        emit({"outcome": "nothing_done", "in": 0, "out": 0, "says": [f"There is no folder {args.folder}."]})
        return 0
    if args.out.resolve() == args.folder.resolve():
        emit({"outcome": "nothing_done", "in": 0, "out": 0, "says": ["The results go to a folder of their own, never over the originals."]})
        return 0
    args.out.mkdir(parents=True, exist_ok=True)
    logo = None
    if args.logo:
        with Image.open(args.logo) as opened:
            logo = upright(opened).convert("RGBA")

    sources = sorted(path for path in args.folder.iterdir() if path.is_file() and not path.name.startswith("."))
    wrote: list[dict] = []
    failed: list[dict] = []
    small: list[str] = []
    made: list[Path] = []
    taken: set[str] = set()
    for source in sources:
        suffix = source.suffix.lower()
        if suffix not in PICTURES:
            failed.append({"file": source.name, "why": "not a picture"})
            continue
        if suffix in (".heic", ".heif") and not heif:
            failed.append({"file": source.name, "why": "HEIC needs sandbox-convert first"})
            continue
        try:
            with Image.open(source) as opened:
                opened.load()
                profile = opened.info.get("icc_profile")
                image = upright(opened)
                fmt = args.format or ("png" if suffix == ".png" else "webp" if suffix == ".webp" else "jpg")
                pil_format, extension = SAVE_AS[fmt]
                image = flattened(image, args.background, keeps_alpha=fmt in ("png", "webp"))
                image, too_small = framed(image, args)
                if logo is not None:
                    image = with_logo(image, logo, args.logo_share)
                image = pixels_only(image)
                name = source.stem + extension
                while name.lower() in taken:
                    name = f"{Path(name).stem}-{len(taken)}{extension}"
                taken.add(name.lower())
                target = args.out / name
                options: dict = {"icc_profile": profile} if profile else {}
                if pil_format in ("JPEG", "WEBP"):
                    options["quality"] = args.quality
                if pil_format == "JPEG" and image.mode not in ("RGB", "L"):
                    image = image.convert("RGB")
                image.save(target, pil_format, **options)
        except (UnidentifiedImageError, OSError, ValueError, Image.DecompressionBombError) as error:
            failed.append({"file": source.name, "why": type(error).__name__})
            continue
        if too_small:
            small.append(source.name)
        made.append(target)
        wrote.append({"file": str(target), "from": source.name, "bytes": target.stat().st_size, "pixels": list(image.size)})

    says = [f"{len(wrote)} of {len(sources)} done."]
    if small:
        says.append(f"{len(small)} were smaller than the frame and were not made larger.")
    if failed:
        says.append(f"{len(failed)} could not be done: " + ", ".join(f"{item['file']} ({item['why']})" for item in failed[:10]))
    emit({
        "outcome": "ok" if wrote else "nothing_done",
        "in": len(sources),
        "out": len(wrote),
        "wrote": wrote,
        "failed": failed,
        "small": small,
        "sheet": contact_sheet(made, args.out),
        "says": says,
    })
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
