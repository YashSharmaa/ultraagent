"""Converts a file from one format to another, inside the machine (decisions HX56, HX57).

    sandbox-convert <input> <output> [--keep-metadata]

The output's extension says what to make. What it can do:

- HEIC or HEIF photo to PNG, JPEG or PDF: libheif's heif-dec with the libde265
  decoder (LGPL, a separate program; no x265), turned upright, metadata gone.
- Word (.docx) to PDF or HTML: mammoth, then WeasyPrint. Approximate: Word's
  own layout is not reproduced. (.doc, the old binary format, needs LibreOffice,
  which waits on counsel: it says so.)
- HTML to PDF: WeasyPrint, loading only files beside the page and data: addresses.
- EPUB to PDF: its chapters in reading order, with their styles and pictures,
  through WeasyPrint. Never EbookLib (AGPL).
- Apple Numbers to Excel: numbers-parser, every table to its own sheet, values only.
- Pictures to PDF (one page each) or to another picture format, upright,
  metadata gone unless --keep-metadata.
- CSV to Excel and Excel to CSV, through pandas.

Nothing it cannot do is guessed at: an unsupported pair says so and writes nothing.
"""

from __future__ import annotations

import argparse
import re
import shutil
import subprocess
import tempfile
import zipfile
from pathlib import Path

from lxml import etree

from .common import finish
from .render import html_to_pdf, docx_html

PICTURES = {".png", ".jpg", ".jpeg", ".webp", ".tif", ".tiff", ".bmp", ".gif"}
HEIF = {".heic", ".heif", ".hif"}
SAFE_PARSER = etree.XMLParser(resolve_entities=False, no_network=True)


def upright(picture, keep_metadata: bool):
    """Turned the way the camera meant, and, unless asked, with only its pixels and
    its colour profile: no EXIF, GPS, XMP or comments survive."""
    from PIL import Image, ImageOps

    picture = ImageOps.exif_transpose(picture)
    if keep_metadata:
        return picture
    clean = Image.frombytes(picture.mode, picture.size, picture.tobytes())
    if picture.mode == "P" and picture.getpalette():
        clean.putpalette(picture.getpalette())
    if picture.info.get("icc_profile"):
        clean.info["icc_profile"] = picture.info["icc_profile"]
    return clean


def save_picture(picture, target: Path) -> None:
    suffix = target.suffix.lower()
    profile = {"icc_profile": picture.info["icc_profile"]} if picture.info.get("icc_profile") else {}
    if suffix in {".jpg", ".jpeg"}:
        picture.convert("RGB").save(target, "JPEG", quality=92, optimize=True, **profile)
    elif suffix == ".pdf":
        picture.convert("RGB").save(target, "PDF", resolution=150)
    else:
        picture.save(target, **profile)


def heif_to(source: Path, target: Path, keep_metadata: bool) -> dict:
    from PIL import Image

    with tempfile.TemporaryDirectory() as scratch:
        png = Path(scratch) / "photo.png"
        result = subprocess.run(["heif-dec", str(source), str(png)], capture_output=True, text=True, timeout=120)
        if result.returncode != 0 or not png.exists():
            finish("unreadable", error=f"heif-dec could not read it: {(result.stderr or result.stdout).strip()[:300]}")
        with Image.open(png) as picture:
            picture.load()
            save_picture(upright(picture, keep_metadata), target)
            size = picture.size
    return {"engine": "libheif (libde265)", "pixels": list(size)}


def epub_html(source: Path, folder: Path) -> str:
    """The chapters in the spine's order, as one HTML page whose files sit in `folder`."""
    with zipfile.ZipFile(source) as book:
        for member in book.infolist():
            name = Path(member.filename)
            if name.is_absolute() or ".." in name.parts:
                finish("refused", error="the book holds a path outside itself")
        book.extractall(folder)
    container = etree.parse(str(folder / "META-INF/container.xml"), SAFE_PARSER)
    rootfile = container.find(".//{*}rootfile").get("full-path")
    opf_path = folder / rootfile
    opf = etree.parse(str(opf_path), SAFE_PARSER)
    manifest = {item.get("id"): item.get("href") for item in opf.iterfind(".//{*}manifest/{*}item")}
    bodies, styles = [], []
    for itemref in opf.iterfind(".//{*}spine/{*}itemref"):
        href = manifest.get(itemref.get("idref"))
        if not href:
            continue
        chapter_path = (opf_path.parent / href).resolve()
        if folder.resolve() not in chapter_path.parents:
            finish("refused", error="a chapter points outside the book")
        chapter = etree.parse(str(chapter_path), etree.XMLParser(resolve_entities=False, no_network=True, recover=True))
        for link in chapter.iterfind(".//{*}link"):
            if (link.get("rel") or "").lower() == "stylesheet" and link.get("href"):
                css = (chapter_path.parent / link.get("href")).resolve()
                if folder.resolve() in css.parents and css.exists():
                    styles.append(css.read_text(encoding="utf-8", errors="replace"))
        body = chapter.find(".//{*}body")
        if body is None:
            continue
        # Pictures and links resolve against the chapter's own folder.
        for element in body.iter():
            for attribute in ("src", "{http://www.w3.org/1999/xlink}href"):
                value = element.get(attribute)
                if value and not re.match(r"^[a-z]+:", value):
                    element.set(attribute, (chapter_path.parent / value).resolve().as_uri())
        for script in body.iterfind(".//{*}script"):
            script.getparent().remove(script)
        inner = "".join(etree.tostring(child, encoding="unicode", method="html") for child in body)
        bodies.append(f"<section style='page-break-before:always'>{inner}</section>")
    css = "\n".join(styles)
    return f"<!doctype html><html><head><meta charset='utf-8'><style>{css}</style></head><body>{''.join(bodies)}</body></html>"


def numbers_to_xlsx(source: Path, target: Path) -> dict:
    import openpyxl
    from numbers_parser import Document

    document = Document(str(source))
    workbook = openpyxl.Workbook()
    workbook.remove(workbook.active)
    count = 0
    for sheet in document.sheets:
        for table in sheet.tables:
            title = re.sub(r"[\\/*?:\[\]]", "_", f"{sheet.name} - {table.name}")[:31] or f"Table {count + 1}"
            while title in workbook.sheetnames:
                title = (title[:28] + f" {count}")[:31]
            out = workbook.create_sheet(title)
            for row in table.rows(values_only=True):
                out.append([value for value in row])
            count += 1
    if count == 0:
        finish("unreadable", error="the Numbers file holds no tables")
    workbook.save(target)
    return {"engine": "numbers-parser", "tables": count, "note": "values only: Numbers formulas arrive as their results"}


def convert(source: Path, target: Path, keep_metadata: bool) -> dict:
    src, dst = source.suffix.lower(), target.suffix.lower()
    target.parent.mkdir(parents=True, exist_ok=True)
    if src in HEIF and dst in PICTURES | {".pdf"}:
        return heif_to(source, target, keep_metadata)
    if src in {".docx", ".dotx", ".docm"} and dst in {".pdf", ".html"}:
        markup = docx_html(source)
        if dst == ".html":
            target.write_text(markup, encoding="utf-8")
        else:
            html_to_pdf(markup, source.parent, target)
        return {"engine": "mammoth+weasyprint", "approximate": True, "note": "Word's own page layout is not reproduced"}
    if src in {".html", ".htm", ".xhtml"} and dst == ".pdf":
        html_to_pdf(source.read_text(encoding="utf-8", errors="replace"), source.parent, target)
        return {"engine": "weasyprint"}
    if src == ".epub" and dst == ".pdf":
        with tempfile.TemporaryDirectory() as scratch:
            folder = Path(scratch)
            html_to_pdf(epub_html(source, folder), folder, target)
        return {"engine": "weasyprint", "note": "chapters in reading order"}
    if src == ".numbers" and dst == ".xlsx":
        return numbers_to_xlsx(source, target)
    if src in PICTURES and dst in PICTURES | {".pdf"}:
        from PIL import Image

        with Image.open(source) as picture:
            picture.load()
            save_picture(upright(picture, keep_metadata), target)
        return {"engine": "pillow"}
    if src == ".csv" and dst == ".xlsx":
        import pandas

        pandas.read_csv(source, dtype=str, keep_default_na=False).to_excel(target, index=False)
        return {"engine": "pandas", "note": "every column kept as text, as it was written"}
    if src in {".xlsx", ".xlsm"} and dst == ".csv":
        import pandas

        pandas.read_excel(source, dtype=str).to_csv(target, index=False)
        return {"engine": "pandas", "note": "the first sheet's values only"}
    if src in {".doc", ".ppt", ".xls", ".key", ".pages", ".odt", ".ods", ".odp", ".rtf"}:
        finish(
            "unsupported",
            error=f"{src} needs LibreOffice or Apple's apps to convert faithfully; neither is on this machine (LibreOffice waits on counsel). Ask for a .docx, .pptx, .xlsx or PDF",
        )
    finish("unsupported", error=f"no conversion from {src or 'no extension'} to {dst or 'no extension'} here")


def main() -> None:
    parser = argparse.ArgumentParser(description=(__doc__ or "").strip().split("\n")[0] or None)
    parser.add_argument("input", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--keep-metadata", action="store_true", help="keep EXIF, GPS and the like in a picture")
    args = parser.parse_args()
    if not args.input.is_file():
        finish("unreadable", error=f"no such file: {args.input}")
    if args.output.exists() and args.output.resolve() == args.input.resolve():
        finish("refused", error="the output would overwrite the input")
    try:
        result = convert(args.input, args.output, args.keep_metadata)
    except SystemExit:
        raise
    except Exception as error:
        if args.output.exists():
            args.output.unlink()
        finish("unreadable", error=f"could not convert it: {str(error) or error.__class__.__name__}")
    finish("ok", output=str(args.output), bytes=args.output.stat().st_size, **result)


if __name__ == "__main__":
    main()
