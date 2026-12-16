"""Renders a file's pages to pictures the agent can look at (decision HX57).

    sandbox-render <file> [--out DIR] [--pages 1-3] [--width 1400] [--dpi 110]

No LibreOffice and no poppler (licence/allowlist.json, never): each format has
its own permissive path, and the result says which, and whether it is exact.

- PDF: PDFium through pypdfium2. Exact.
- Word (.docx, .dotx): mammoth to HTML, WeasyPrint to PDF, then PDFium.
  Approximate: the content, tables, pictures and headings in Word's styles,
  but not Word's own line breaks, page breaks, headers or columns.
- PowerPoint (.pptx, .potx): our own drawing of each slide from python-pptx's
  shapes. Approximate: positions, sizes, fills, pictures and text boxes are
  where the file puts them, in the deck's fonts or their metric twins; charts,
  SmartArt and effects are drawn as labelled boxes. It also lists what it
  sees wrong: text that overflows its box, shapes off the slide, text boxes
  that overlap.
- Excel (.xlsx, .xlsm): the first sheets' cached values as an HTML table,
  through WeasyPrint. Approximate: values only, so run sandbox-recalc first.
- HTML: WeasyPrint. Pictures: Pillow.

Every picture is at most `--width` pixels wide (8,000 at most) and is a PNG
under 3 MiB, so it reaches the model as a picture. Nothing is fetched from a
network: a page may load only files beside it and `data:` addresses.
"""

from __future__ import annotations

import argparse
import base64
import html
import io
import os
import re
import tempfile
from pathlib import Path

from .common import finish

MAX_SIDE = 8000
MAX_BYTES = 3 * 1024 * 1024
MAX_PAGES = 50
FONT_DIRS = ["/usr/share/fonts", "/opt/sandbox/venv/lib/python3.13/site-packages/matplotlib/mpl-data/fonts/ttf"]
# Office fonts and the metric twins the image carries.
FONT_TWINS = {
    "calibri": "Carlito",
    "cambria": "Caladea",
    "arial": "Liberation Sans",
    "helvetica": "Liberation Sans",
    "times new roman": "Liberation Serif",
    "times": "Liberation Serif",
    "courier new": "Liberation Mono",
    "courier": "Liberation Mono",
}


def local_fetcher(base: Path):
    """WeasyPrint's fetcher: `data:` addresses and files under `base`, nothing else.

    The machine has no network anyway; this also keeps a page from reading files
    outside its own folder, such as another job's input (decision HX57).
    """
    from urllib.parse import unquote, urlsplit

    from weasyprint.urls import URLFetcher

    root = base.resolve()

    class LocalFetcher(URLFetcher):
        def fetch(self, url, headers=None):
            if url.startswith("file:"):
                target = Path(unquote(urlsplit(url).path)).resolve()
                if not (target == root or root in target.parents):
                    raise ValueError("a page may load only files in its own folder")
            elif not url.startswith("data:"):
                raise ValueError("this machine loads nothing from a network")
            return super().fetch(url, headers)

    return LocalFetcher(allowed_protocols={"data", "file"}, allow_redirects=False)


def parse_pages(spec: str | None, count: int) -> list[int]:
    if not spec:
        return list(range(min(count, MAX_PAGES)))
    chosen: list[int] = []
    for part in spec.split(","):
        first, _, last = part.partition("-")
        start = int(first)
        end = int(last) if last else start
        chosen.extend(range(start - 1, min(end, count)))
    return [p for p in chosen if 0 <= p < count][:MAX_PAGES]


def save_picture(image, target: Path) -> Path:
    """PNG under the model's bounds, shrinking until it fits."""
    from PIL import Image

    image = image.convert("RGB") if image.mode not in ("RGB", "RGBA", "L") else image
    while True:
        if max(image.size) > MAX_SIDE:
            image.thumbnail((MAX_SIDE, MAX_SIDE), Image.LANCZOS)
        buffer = io.BytesIO()
        image.save(buffer, "PNG", optimize=True)
        if buffer.tell() <= MAX_BYTES:
            target.write_bytes(buffer.getvalue())
            return target
        image = image.resize((max(1, image.width * 3 // 4), max(1, image.height * 3 // 4)), Image.LANCZOS)


def render_pdf(path: Path, out: Path, pages: str | None, width: int, password: str | None = None) -> list[Path]:
    import pypdfium2 as pdfium

    document = pdfium.PdfDocument(str(path), password=password)
    written = []
    for index in parse_pages(pages, len(document)):
        page = document[index]
        points = page.get_width()
        scale = max(0.1, min(width / points, MAX_SIDE / max(points, page.get_height())))
        picture = page.render(scale=scale).to_pil()
        # PDFium rounds a page's pixels up, so a 1,400 px page can come out 1,401: never wider than asked.
        if picture.width > width:
            from PIL import Image

            picture = picture.resize((width, max(1, round(picture.height * width / picture.width))), Image.LANCZOS)
        written.append(save_picture(picture, out / f"{path.stem}-page-{index + 1:03d}.png"))
    return written


def html_to_pdf(markup: str, base: Path, target: Path) -> Path:
    from weasyprint import HTML

    HTML(string=markup, base_url=str(base), url_fetcher=local_fetcher(base)).write_pdf(str(target))
    return target


def docx_html(path: Path) -> str:
    import mammoth

    def inline_image(image):
        with image.open() as stream:
            data = base64.b64encode(stream.read()).decode("ascii")
        return {"src": f"data:{image.content_type};base64,{data}"}

    with path.open("rb") as handle:
        result = mammoth.convert_to_html(handle, convert_image=mammoth.images.img_element(inline_image))
    style = (
        "@page{size:A4;margin:2cm}body{font-family:'Carlito','Liberation Sans','Noto Sans',sans-serif;"
        "font-size:11pt;line-height:1.3}table{border-collapse:collapse}td,th{border:1px solid #999;"
        "padding:3px 6px;vertical-align:top}img{max-width:100%}"
    )
    return f"<!doctype html><html><head><meta charset='utf-8'><style>{style}</style></head><body>{result.value}</body></html>"


def xlsx_html(path: Path, max_rows: int = 200, max_sheets: int = 5) -> str:
    import openpyxl

    workbook = openpyxl.load_workbook(path, data_only=True, read_only=True)
    parts = []
    for sheet in workbook.worksheets[:max_sheets]:
        parts.append(f"<h2>{html.escape(sheet.title)}</h2><table>")
        for row_number, row in enumerate(sheet.iter_rows(values_only=True)):
            if row_number >= max_rows:
                parts.append("<tr><td>… more rows</td></tr>")
                break
            cells = "".join(f"<td>{'' if v is None else html.escape(str(v))}</td>" for v in row)
            parts.append(f"<tr>{cells}</tr>")
        parts.append("</table>")
    style = (
        "@page{size:A4 landscape;margin:1cm}body{font-family:'Liberation Sans','Noto Sans',sans-serif;font-size:8pt}"
        "table{border-collapse:collapse}td{border:1px solid #bbb;padding:1px 4px;white-space:nowrap}"
    )
    return f"<!doctype html><html><head><meta charset='utf-8'><style>{style}</style></head><body>{''.join(parts)}</body></html>"


# ---------------------------------------------------------------------------
# PowerPoint: our own approximate drawing


def find_font(name: str | None, bold: bool = False):
    from PIL import ImageFont
    from matplotlib import font_manager

    family = FONT_TWINS.get((name or "").lower(), name or "Noto Sans")
    try:
        found = font_manager.findfont(
            font_manager.FontProperties(family=family, weight="bold" if bold else "normal"),
            fallback_to_default=True,
        )
    except Exception:
        found = font_manager.findfont("DejaVu Sans")
    return found


def emu_color(fill, fallback=None):
    try:
        if fill.type == 1:  # MSO_FILL.SOLID
            rgb = fill.fore_color.rgb
            return f"#{rgb}"
    except Exception:
        return fallback
    return fallback


def draw_text_frame(draw, frame, box, scale, issues, label):
    from PIL import ImageFont

    left, top, right, bottom = box
    y = top + 4
    overflow = False
    for paragraph in frame.paragraphs:
        runs = paragraph.runs or []
        text = "".join(run.text for run in runs) or paragraph.text
        size_pt = next((run.font.size.pt for run in runs if run.font.size is not None), 18)
        bold = any(run.font.bold for run in runs)
        name = next((run.font.name for run in runs if run.font.name), None)
        pixels = max(6, int(size_pt * 12700 * scale))
        font = ImageFont.truetype(find_font(name, bold), pixels)
        words, line = text.split(), ""
        lines = []
        for word in words:
            trial = f"{line} {word}".strip()
            if draw.textlength(trial, font=font) <= max(10, right - left - 8):
                line = trial
            else:
                if line:
                    lines.append(line)
                line = word
        lines.append(line)
        for line in lines:
            if y + pixels > bottom:
                overflow = True
            draw.text((left + 4, y), line, fill="#222222", font=font)
            y += int(pixels * 1.2)
    if overflow:
        draw.rectangle(box, outline="#d00000", width=3)
        issues.append(f"{label}: its text runs past the bottom of its box")


def render_pptx(path: Path, out: Path, pages: str | None, width: int) -> tuple[list[Path], list[str]]:
    from PIL import Image, ImageDraw
    from pptx import Presentation
    from pptx.enum.shapes import MSO_SHAPE_TYPE

    deck = Presentation(str(path))
    slide_w, slide_h = deck.slide_width, deck.slide_height
    scale = width / slide_w
    height = int(slide_h * scale)
    written, issues = [], []
    for index in parse_pages(pages, len(deck.slides)):
        slide = deck.slides[index]
        background = "#ffffff"
        try:
            background = emu_color(slide.background.fill, "#ffffff") or "#ffffff"
        except Exception:
            pass
        image = Image.new("RGB", (width, height), background)
        draw = ImageDraw.Draw(image)
        text_boxes = []

        def walk(shapes, dx=0, dy=0):
            for shape in shapes:
                if shape.left is None or shape.top is None or shape.width is None or shape.height is None:
                    continue
                x0 = int((shape.left + dx) * scale)
                y0 = int((shape.top + dy) * scale)
                x1 = int((shape.left + dx + shape.width) * scale)
                y1 = int((shape.top + dy + shape.height) * scale)
                label = f"slide {index + 1}, {shape.name}"
                if x0 < -2 or y0 < -2 or x1 > width + 2 or y1 > height + 2:
                    issues.append(f"{label}: reaches off the slide")
                if shape.shape_type == MSO_SHAPE_TYPE.GROUP:
                    walk(shape.shapes, dx + shape.left, dy + shape.top)
                    continue
                if shape.shape_type == MSO_SHAPE_TYPE.PICTURE:
                    try:
                        picture = Image.open(io.BytesIO(shape.image.blob)).convert("RGBA")
                        picture = picture.resize((max(1, x1 - x0), max(1, y1 - y0)))
                        image.paste(picture, (x0, y0), picture)
                    except Exception:
                        draw.rectangle((x0, y0, x1, y1), outline="#888888", fill="#eeeeee")
                        draw.text((x0 + 4, y0 + 4), "picture (format not drawn)", fill="#555555")
                    continue
                if getattr(shape, "has_chart", False) and shape.has_chart:
                    draw.rectangle((x0, y0, x1, y1), outline="#4466aa", fill="#eef2fa")
                    draw.text((x0 + 6, y0 + 6), "chart (not drawn here)", fill="#334477")
                    continue
                if getattr(shape, "has_table", False) and shape.has_table:
                    table = shape.table
                    rows, cols = len(table.rows), len(table.columns)
                    for r in range(rows + 1):
                        y = y0 + (y1 - y0) * r // max(rows, 1)
                        draw.line((x0, y, x1, y), fill="#777777")
                    for c in range(cols + 1):
                        x = x0 + (x1 - x0) * c // max(cols, 1)
                        draw.line((x, y0, x, y1), fill="#777777")
                    for r, row in enumerate(table.rows):
                        for c, cell in enumerate(row.cells):
                            cx = x0 + (x1 - x0) * c // max(cols, 1) + 3
                            cy = y0 + (y1 - y0) * r // max(rows, 1) + 2
                            draw.text((cx, cy), cell.text[:40], fill="#222222")
                    continue
                fill = None
                try:
                    fill = emu_color(shape.fill)
                except Exception:
                    fill = None
                if fill:
                    draw.rectangle((x0, y0, x1, y1), fill=fill)
                if getattr(shape, "has_text_frame", False) and shape.has_text_frame and shape.text_frame.text.strip():
                    text_boxes.append((x0, y0, x1, y1, label))
                    draw_text_frame(draw, shape.text_frame, (x0, y0, x1, y1), scale, issues, label)

        walk(slide.shapes)
        for i, (ax0, ay0, ax1, ay1, alabel) in enumerate(text_boxes):
            for bx0, by0, bx1, by1, blabel in text_boxes[i + 1 :]:
                overlap_w = min(ax1, bx1) - max(ax0, bx0)
                overlap_h = min(ay1, by1) - max(ay0, by0)
                if overlap_w > 4 and overlap_h > 4:
                    issues.append(f"{alabel} and {blabel.split(', ', 1)[1]}: their text boxes overlap")
        written.append(save_picture(image, out / f"{path.stem}-slide-{index + 1:03d}.png"))
    return written, issues


def render(path: Path, out: Path, pages: str | None, width: int) -> dict:
    out.mkdir(parents=True, exist_ok=True)
    suffix = path.suffix.lower()
    width = max(200, min(width, MAX_SIDE))
    if suffix == ".pdf":
        return {"engine": "pdfium", "approximate": False, "pictures": render_pdf(path, out, pages, width)}
    if suffix in {".docx", ".dotx", ".docm"}:
        with tempfile.TemporaryDirectory() as scratch:
            pdf = html_to_pdf(docx_html(path), path.parent, Path(scratch) / "doc.pdf")
            return {"engine": "mammoth+weasyprint+pdfium", "approximate": True, "pictures": render_pdf(pdf, out, pages, width)}
    if suffix in {".pptx", ".potx", ".pptm"}:
        pictures, issues = render_pptx(path, out, pages, width)
        return {"engine": "our slide drawing", "approximate": True, "pictures": pictures, "issues": issues}
    if suffix in {".xlsx", ".xlsm", ".xltx"}:
        with tempfile.TemporaryDirectory() as scratch:
            pdf = html_to_pdf(xlsx_html(path), path.parent, Path(scratch) / "sheet.pdf")
            return {"engine": "openpyxl+weasyprint+pdfium", "approximate": True, "pictures": render_pdf(pdf, out, pages, width)}
    if suffix in {".html", ".htm", ".xhtml"}:
        with tempfile.TemporaryDirectory() as scratch:
            pdf = html_to_pdf(path.read_text(encoding="utf-8", errors="replace"), path.parent, Path(scratch) / "page.pdf")
            return {"engine": "weasyprint+pdfium", "approximate": False, "pictures": render_pdf(pdf, out, pages, width)}
    if suffix in {".png", ".jpg", ".jpeg", ".webp", ".gif", ".tif", ".tiff", ".bmp"}:
        from PIL import Image, ImageOps

        with Image.open(path) as picture:
            picture = ImageOps.exif_transpose(picture)
            picture.thumbnail((width, MAX_SIDE))
            return {"engine": "pillow", "approximate": False, "pictures": [save_picture(picture, out / f"{path.stem}-view.png")]}
    finish("unsupported", error=f"no renderer for {suffix or 'a file with no extension'} here; convert it first (sandbox-convert)")


def main() -> None:
    parser = argparse.ArgumentParser(description=(__doc__ or "").strip().split("\n")[0] or None)
    parser.add_argument("file", type=Path)
    parser.add_argument("--out", type=Path, default=Path("/tmp/render"))
    parser.add_argument("--pages", help="for example 1-3,7")
    parser.add_argument("--width", type=int, default=1400)
    args = parser.parse_args()
    if not args.file.is_file():
        finish("unreadable", error=f"no such file: {args.file}")
    try:
        result = render(args.file, args.out, args.pages, args.width)
    except Exception as error:  # a damaged or locked file, in any of five libraries
        message = str(error) or error.__class__.__name__
        finish("unreadable", error=f"could not render it: {message}")
    result["pictures"] = [str(p) for p in result["pictures"]]
    finish("ok", **result)


if __name__ == "__main__":
    main()
