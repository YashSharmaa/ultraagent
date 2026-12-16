"""A passport or visa photo at the size a country asks, on a white background, at 300 dpi.

    python ~/.agents/skills/images/scripts/passport.py /workspace/in/photo.jpg --country in \
        --out /workspace/out/passport.jpg [--face x,y,w,h] [--sheet]

The face is found with scikit-image's frontal-face detector; when it finds none, or the wrong
one, look at the photo and give the face's box with `--face` (pixels, left, top, width, height).
The background goes white with `sandbox-cutout` when the models bundle is on the machine, and
otherwise only where the wall behind them is plain: a busy background is refused, never guessed.
`--sheet` also lays 6 copies on a 4 by 6 inch print. It prints one JSON object: `outcome`,
`file`, `pixels`, `mm`, `head_share` and `background` (`cutout` or `plain_wall`), with the rule it
used in `rule`. Say that rule, and that the photo still has to meet the country's own checks.
"""

from __future__ import annotations

import argparse
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

import numpy as np
from PIL import Image

from picturekit import emit, open_picture

#: Country: (width mm, height mm, head share of the height, low and high), from each
#: government's own photo rules as of 2026-11. The skill's table says the same.
SIZES = {
    "in": (35, 45, 0.70, 0.80, "India passport: 35 x 45 mm, head 70 to 80% of the height"),
    "us": (51, 51, 0.50, 0.69, "US passport and visa: 2 x 2 in, head 1 to 1 3/8 in"),
    "uk": (35, 45, 0.64, 0.76, "UK passport: 35 x 45 mm, head 29 to 34 mm"),
    "au": (35, 45, 0.71, 0.80, "Australia passport: 35 x 45 mm, head 32 to 36 mm"),
    "schengen": (35, 45, 0.70, 0.80, "Schengen visa: 35 x 45 mm, head 32 to 36 mm"),
    "ca": (50, 70, 0.44, 0.51, "Canada passport: 50 x 70 mm, head 31 to 36 mm"),
    "cn": (33, 48, 0.58, 0.69, "China visa: 33 x 48 mm, head 28 to 33 mm"),
}
DPI = 300


def mm_to_px(mm: float) -> int:
    return round(mm / 25.4 * DPI)


def found_face(picture: Image.Image) -> tuple[int, int, int, int] | None:
    from skimage import data
    from skimage.feature import Cascade

    detector = Cascade(data.lbp_frontal_face_cascade_filename())
    grey = np.asarray(picture.convert("L"), dtype=np.float64) / 255.0
    side = min(picture.size)
    faces = detector.detect_multi_scale(img=grey, scale_factor=1.2, step_ratio=1, min_size=(side // 8, side // 8), max_size=(side, side))
    if not faces:
        return None
    best = max(faces, key=lambda face: face["width"] * face["height"])
    return best["c"], best["r"], best["width"], best["height"]


def white_by_cutout(picture: Image.Image) -> Image.Image | None:
    if not Path("/opt/sandbox/bundles/models").is_dir() or shutil.which("sandbox-cutout") is None:
        return None
    with tempfile.TemporaryDirectory() as folder:
        source, target = Path(folder) / "in.png", Path(folder) / "out.png"
        picture.save(source)
        run = subprocess.run(["sandbox-cutout", str(source), str(target), "--background", "white"], capture_output=True, timeout=300)
        if run.returncode != 0 or not target.exists():
            return None
        with Image.open(target) as made:
            return made.convert("RGB")


def white_by_plain_wall(picture: Image.Image, face: tuple[int, int, int, int]) -> Image.Image | None:
    """White where the wall is: the pixels close to the border's own colour, reached from the edge.
    None when the border is not one plain colour, which a guess would get wrong."""
    rgb = np.asarray(picture.convert("RGB"), dtype=np.int16)
    height, width, _ = rgb.shape
    band = max(4, min(width, height) // 30)
    border = np.concatenate([rgb[:band].reshape(-1, 3), rgb[:, :band].reshape(-1, 3), rgb[:, -band:].reshape(-1, 3)])
    wall = np.median(border, axis=0)
    if np.percentile(np.abs(border - wall).sum(axis=1), 90) > 60:
        return None
    close = np.abs(rgb - wall).sum(axis=1 if rgb.ndim == 2 else 2) < 70
    # Only what joins the border counts as wall, never a patch inside the face.
    from scipy import ndimage

    labels, _ = ndimage.label(close)
    edge = set(np.unique(np.concatenate([labels[0], labels[:, 0], labels[:, -1]]))) - {0}
    wall_mask = np.isin(labels, list(edge))
    x, y, w, h = face
    wall_mask[y : y + h, x : x + w] = False
    out = rgb.copy()
    out[wall_mask] = 255
    return Image.fromarray(out.astype(np.uint8))


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description="A passport or visa photo.")
    parser.add_argument("photo", type=Path)
    parser.add_argument("--country", choices=sorted(SIZES), required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--face", help="The face's box in pixels: left,top,width,height.")
    parser.add_argument("--sheet", action="store_true")
    args = parser.parse_args(argv)
    width_mm, height_mm, low, high, rule = SIZES[args.country]
    try:
        picture = open_picture(args.photo).convert("RGB")
    except (OSError, ValueError, Image.DecompressionBombError) as error:
        emit({"outcome": "refused", "why": f"{type(error).__name__}: {error}"})
        return 0
    if args.face:
        parts = [int(part) for part in args.face.split(",")]
        if len(parts) != 4 or min(parts) < 0 or parts[2] == 0 or parts[3] == 0:
            emit({"outcome": "refused", "why": "--face is left,top,width,height in pixels."})
            return 0
        face = (parts[0], parts[1], parts[2], parts[3])
    else:
        face = found_face(picture)
        if face is None:
            emit({"outcome": "no_face", "why": "No face was found: look at the photo and pass --face left,top,width,height."})
            return 0
    whitened = white_by_cutout(picture)
    background = "cutout"
    if whitened is None:
        whitened = white_by_plain_wall(picture, face)
        background = "plain_wall"
    if whitened is None:
        emit({"outcome": "busy_background", "why": "The wall behind them is not plain, and the cut-out models are not on this machine. Ask for a photo against a plain light wall."})
        return 0
    # The head is the face box and about 45% more above it for hair and the crown, 10% below the chin.
    x, y, w, h = face
    head_top = y - 0.45 * h
    head_height = h * 1.55
    share = (low + high) / 2
    frame_h = head_height / share
    frame_w = frame_h * width_mm / height_mm
    centre_x = x + w / 2
    top = head_top - (frame_h - head_height) * 0.4
    box = (round(centre_x - frame_w / 2), round(top), round(centre_x + frame_w / 2), round(top + frame_h))
    canvas = Image.new("RGB", (box[2] - box[0], box[3] - box[1]), "white")
    canvas.paste(whitened.crop((max(0, box[0]), max(0, box[1]), min(picture.width, box[2]), min(picture.height, box[3]))), (max(0, -box[0]), max(0, -box[1])))
    size = (mm_to_px(width_mm), mm_to_px(height_mm))
    photo = canvas.resize(size, Image.Resampling.LANCZOS)
    args.out.parent.mkdir(parents=True, exist_ok=True)
    clean = Image.frombytes(photo.mode, photo.size, photo.tobytes())
    clean.save(args.out, "JPEG", quality=95, dpi=(DPI, DPI))
    result = {
        "outcome": "ok",
        "file": str(args.out),
        "pixels": list(size),
        "mm": [width_mm, height_mm],
        "head_share": round(head_height / frame_h, 3),
        "background": background,
        "rule": rule,
    }
    if args.sheet:
        sheet = Image.new("RGB", (6 * DPI, 4 * DPI), "white")
        for index in range(6):
            column, row = index % 3, index // 3
            sheet.paste(photo, (40 + column * (size[0] + 40), 40 + row * (size[1] + 40)))
        target = args.out.with_name(args.out.stem + "-sheet.jpg")
        Image.frombytes(sheet.mode, sheet.size, sheet.tobytes()).save(target, "JPEG", quality=95, dpi=(DPI, DPI))
        result["sheet"] = str(target)
    emit(result)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
