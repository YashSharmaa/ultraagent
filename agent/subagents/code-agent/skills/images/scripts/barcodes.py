"""A barcode, made with python-barcode (MIT), read back with zxing-cpp (Apache-2.0).

    python ~/.agents/skills/images/scripts/barcodes.py <digits or text> --kind ean13|ean8|upca|code128|code39|isbn13 \
        --out /workspace/out/code.png

EAN, UPC and ISBN take their digits without the check digit or with the right one; a wrong check
digit is refused, never corrected silently. It prints one JSON object: `outcome` (`ok`,
`refused` with `why`, or `unreadable`), `file`, `kind`, `encoded` (with its check digit) and
`reads_back`.
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

import barcode
from barcode.writer import ImageWriter
from PIL import Image

from picturekit import emit, save

KINDS = {"ean13": "ean13", "ean8": "ean8", "upca": "upca", "code128": "code128", "code39": "code39", "isbn13": "isbn13"}


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description="A barcode, read back before it is handed back.")
    parser.add_argument("value")
    parser.add_argument("--kind", choices=sorted(KINDS), default="code128")
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args(argv)

    if len(args.value) > 80:
        emit({"outcome": "refused", "why": "At most 80 characters go in a barcode."})
        return 0
    try:
        maker = barcode.get_barcode_class(KINDS[args.kind])
        code = maker(args.value, writer=ImageWriter())
    except (barcode.errors.BarcodeError, ValueError) as error:
        emit({"outcome": "refused", "why": str(error)})
        return 0
    encoded = code.get_fullcode()
    if args.kind in ("ean13", "ean8", "upca", "isbn13"):
        digits = args.value.replace("-", "")
        if len(digits) == len(encoded) and digits != encoded:
            emit({"outcome": "refused", "why": f"The check digit is wrong: it would be {encoded[-1]}."})
            return 0
    staging = args.out.with_suffix("")
    written = Path(code.save(str(staging), options={"module_height": 18.0, "quiet_zone": 6.5, "font_size": 10}))
    with Image.open(written) as image:
        picture = image.convert("RGB")
    written.unlink()
    wrote = save(picture, args.out.with_suffix(".png"))

    import zxingcpp

    with Image.open(wrote["file"]) as image:
        found = zxingcpp.read_barcodes(image.convert("L"))
    read = found[0].text if found else None
    expected = {encoded, args.value}
    emit({
        "outcome": "ok" if read in expected or (read and read.lstrip("0") == encoded.lstrip("0")) else "unreadable",
        **wrote,
        "kind": args.kind,
        "encoded": encoded,
        "reads_back": read,
    })
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
