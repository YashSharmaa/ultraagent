"""Turns a file into a PDF with page 1 pictured, or says plainly why it could not.

    python ~/.agents/skills/convert/scripts/to_pdf.py /workspace/in/<file> [--out /workspace/out/<stem>.pdf]

- HEIC or HEIF photos, other pictures, Word (.docx), web pages and EPUB books go through
  `sandbox-convert` (libheif, mammoth and WeasyPrint): pictures upright with their metadata gone,
  Word approximate (its content, not Word's own page layout), a book's chapters in reading order.
- Apple Numbers: every table read with numbers-parser, then laid out as tables in the PDF (values:
  Numbers' formulas arrive as their results). Excel, CSV and plain text are laid out the same way.
- Keynote, Pages, the old Office formats (.doc, .ppt, .xls), OpenDocument and RTF need apps this
  machine does not carry: it writes nothing and says what to send instead.

Then it checks the PDF opens, counts its pages, and draws page 1 as a picture (`sandbox-render`),
so the agent can look at it before handing anything back. It prints one JSON object: `outcome`
(`ok` or `could_not_convert`), the PDF and the picture, the pages, how faithful it is, and `says`.
"""

from __future__ import annotations

import argparse
import html
import json
import shutil
import subprocess
import sys
import tempfile
from datetime import date, datetime
from pathlib import Path

PICTURES = {".png", ".jpg", ".jpeg", ".webp", ".tif", ".tiff", ".bmp", ".gif"}
HEIF = {".heic", ".heif", ".hif"}
THROUGH_CONVERT = HEIF | PICTURES | {".docx", ".dotx", ".docm", ".html", ".htm", ".xhtml", ".epub"}
TABLES = {".xlsx", ".xlsm", ".csv", ".tsv"}
TEXT = {".txt", ".md", ".markdown"}
DECKS = {".pptx", ".potx", ".pptm"}
MOST_ROWS = 3000

#: What cannot be converted here, and what to ask for instead, in words a person reads.
CANNOT = {
    ".key": "Keynote files can only be turned into a PDF by Apple's Keynote. In Keynote, choose File > Export To > PDF (or PowerPoint) and send me that.",
    ".pages": "Pages files need Apple's Pages. In Pages, choose File > Export To > PDF (or Word) and send me that.",
    ".doc": "This is the old Word format (.doc), which needs Word or LibreOffice. Save it as .docx or PDF and send that.",
    ".ppt": "This is the old PowerPoint format (.ppt). Save it as .pptx or PDF and send that.",
    ".xls": "This is the old Excel format (.xls). Save it as .xlsx or CSV and send that.",
    ".odt": "OpenDocument files need LibreOffice, which this machine does not carry. Save it as .docx or PDF and send that.",
    ".ods": "OpenDocument files need LibreOffice, which this machine does not carry. Save it as .xlsx or PDF and send that.",
    ".odp": "OpenDocument files need LibreOffice, which this machine does not carry. Save it as .pptx or PDF and send that.",
    ".rtf": "RTF needs Word or LibreOffice to keep its layout. Save it as .docx or PDF and send that.",
}


def emit(payload: dict) -> None:
    print(json.dumps(payload, ensure_ascii=False, default=str))


def cannot(source: Path, why: str) -> None:
    emit({"outcome": "could_not_convert", "input": str(source), "wrote": None, "says": [f"I couldn't turn {source.name} into a PDF here. {why}"]})


def tool(*argv: str) -> dict:
    done = subprocess.run(list(argv), capture_output=True, text=True, timeout=600)
    lines = done.stdout.strip().splitlines()
    try:
        return json.loads(lines[-1]) if lines else {"outcome": "failed", "error": done.stderr.strip()[-400:]}
    except json.JSONDecodeError:
        return {"outcome": "failed", "error": (done.stderr or done.stdout).strip()[-400:]}


def shown(value: object) -> str:
    if value is None:
        return ""
    if isinstance(value, datetime):
        return value.date().isoformat() if value.time() == datetime.min.time() else value.isoformat(sep=" ", timespec="minutes")
    if isinstance(value, date):
        return value.isoformat()
    if isinstance(value, float):
        return f"{value:,.2f}" if abs(value) >= 1000 or value != int(value) else f"{int(value):,}"
    if isinstance(value, int) and not isinstance(value, bool):
        return f"{value:,}"
    return str(value)


def tables_html(title: str, sheets: list[tuple[str, list[list]]]) -> tuple[str, list[str]]:
    """Tables laid out for A4, landscape when wide; each sheet its own section. Long sheets are
    cut at MOST_ROWS rows, and that is said, never hidden."""
    cut = []
    parts = [f"<h1>{html.escape(title)}</h1>"]
    trimmed = []
    for name, rows in sheets:
        rows = [row for row in rows if any(cell not in (None, "") for cell in row)]
        width = max((index + 1 for row in rows for index, cell in enumerate(row) if cell not in (None, "")), default=0)
        trimmed.append((name, [list(row[:width]) + [None] * (width - len(row[:width])) for row in rows]))
    sheets = trimmed
    for name, rows in sheets:
        if not rows:
            continue
        parts.append(f"<section><h2>{html.escape(name)}</h2><table>")
        head, *body = rows
        parts.append("<thead><tr>" + "".join(f"<th>{html.escape(shown(cell))}</th>" for cell in head) + "</tr></thead><tbody>")
        for row in body[:MOST_ROWS]:
            parts.append("<tr>" + "".join(f"<td class='{'n' if isinstance(cell, (int, float)) and not isinstance(cell, bool) else 't'}'>{html.escape(shown(cell))}</td>" for cell in row) + "</tr>")
        parts.append("</tbody></table>")
        if len(body) > MOST_ROWS:
            cut.append(f"{name}: the first {MOST_ROWS:,} of {len(body):,} rows")
            parts.append(f"<p class='cut'>The first {MOST_ROWS:,} of {len(body):,} rows are shown here; the spreadsheet has them all.</p>")
        parts.append("</section>")
    wide = max((len(rows[0]) for _, rows in sheets if rows), default=0) > 7
    style = (
        f"@page{{size:A4 {'landscape' if wide else 'portrait'};margin:1.4cm}}"
        "body{font-family:'Liberation Sans','Noto Sans',sans-serif;font-size:9pt;color:#111}"
        "h1{font-size:15pt;margin:0 0 8pt}h2{font-size:11pt;margin:14pt 0 4pt;color:#1F3864}"
        "section{page-break-inside:auto}section+section{page-break-before:always}"
        "table{border-collapse:collapse;width:auto}th{background:#1F3864;color:#fff;text-align:left;padding:3px 6px}"
        "td{border-bottom:1px solid #ddd;padding:2px 6px;vertical-align:top}td.n{text-align:right;font-variant-numeric:tabular-nums}"
        "thead{display:table-header-group}tr{page-break-inside:avoid}.cut{color:#595959;font-style:italic}"
    )
    return f"<!doctype html><html><head><meta charset='utf-8'><title>{html.escape(title)}</title><style>{style}</style></head><body>{''.join(parts)}</body></html>", cut


def workbook_rows(path: Path) -> list[tuple[str, list[list]]]:
    import openpyxl

    book = openpyxl.load_workbook(path, data_only=True, read_only=True)
    sheets = [(sheet.title, [list(row) for row in sheet.iter_rows(values_only=True)]) for sheet in book.worksheets]
    book.close()
    return sheets


def csv_rows(path: Path) -> list[tuple[str, list[list]]]:
    sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "data" / "scripts"))
    import datakit

    text, _, _ = datakit.read_text(path)
    import csv
    import io

    delimiter = "\t" if path.suffix.lower() == ".tsv" else datakit._delimiter(text)  # noqa: SLF001
    return [(path.stem, [list(row) for row in csv.reader(io.StringIO(text, newline=""), delimiter=delimiter)])]


def text_html(path: Path) -> str:
    text = path.read_text(encoding="utf-8", errors="replace")
    blocks = []
    for block in text.split("\n\n"):
        stripped = block.strip()
        if not stripped:
            continue
        if path.suffix.lower() in {".md", ".markdown"} and stripped.startswith("#"):
            level = min(3, len(stripped) - len(stripped.lstrip("#")))
            blocks.append(f"<h{level}>{html.escape(stripped.lstrip('#').strip())}</h{level}>")
        else:
            blocks.append("<p>" + "<br>".join(html.escape(line) for line in stripped.splitlines()) + "</p>")
    style = "@page{size:A4;margin:2cm}body{font-family:'Liberation Serif','Noto Serif',serif;font-size:11pt;line-height:1.4}"
    return f"<!doctype html><html><head><meta charset='utf-8'><style>{style}</style></head><body>{''.join(blocks)}</body></html>"


def main() -> None:
    parser = argparse.ArgumentParser(description=(__doc__ or "Turns a file into a PDF.").splitlines()[0])
    parser.add_argument("input", type=Path)
    parser.add_argument("--out", type=Path)
    args = parser.parse_args()
    source = args.input
    if not source.is_file():
        emit({"outcome": "could_not_convert", "input": str(source), "wrote": None, "says": [f"There is no file at {source}."]})
        return
    suffix = source.suffix.lower()
    target = args.out or Path("/workspace/out") / f"{source.stem}.pdf"
    target.parent.mkdir(parents=True, exist_ok=True)
    if target.resolve() == source.resolve():
        emit({"outcome": "could_not_convert", "input": str(source), "wrote": None, "says": ["The PDF would overwrite the file it comes from: name another --out."]})
        return
    if suffix in CANNOT:
        cannot(source, CANNOT[suffix])
        return

    engine, approximate, notes, lost = "", False, [], []
    try:
        if suffix == ".pdf":
            shutil.copyfile(source, target)
            engine, notes = "none", ["It was already a PDF."]
        elif suffix in THROUGH_CONVERT:
            result = tool("sandbox-convert", str(source), str(target))
            if result.get("outcome") != "ok":
                cannot(source, f"It could not be read ({result.get('error', 'no reason given')}). If it opens on your phone, export it as PDF there and send that.")
                return
            engine = result.get("engine", "")
            approximate = bool(result.get("approximate"))
            if suffix in {".docx", ".dotx", ".docm"}:
                lost.append("Word's own page layout (line and page breaks, headers and footers, columns): the text, tables, pictures and headings are all there")
            if suffix in HEIF:
                notes.append("The photo is upright, with its location and camera data left out.")
        elif suffix == ".numbers":
            with tempfile.TemporaryDirectory() as scratch:
                workbook = Path(scratch) / "tables.xlsx"
                result = tool("sandbox-convert", str(source), str(workbook))
                if result.get("outcome") != "ok":
                    cannot(source, f"Its tables could not be read ({result.get('error', 'no reason given')}). In Numbers, choose File > Export To > PDF and send that.")
                    return
                sheets = workbook_rows(workbook)
            from sandbox_tools.render import html_to_pdf

            markup, cut = tables_html(source.stem, sheets)
            html_to_pdf(markup, source.parent, target)
            engine, approximate = "numbers-parser+weasyprint", True
            lost.append("Numbers' own look (fonts, colours, charts): every table's values are there, and formulas arrive as their results")
            lost.extend(cut)
        elif suffix in TABLES:
            sheets = workbook_rows(source) if suffix in {".xlsx", ".xlsm"} else csv_rows(source)
            from sandbox_tools.render import html_to_pdf

            markup, cut = tables_html(source.stem, sheets)
            html_to_pdf(markup, source.parent, target)
            engine, approximate = "weasyprint", True
            lost.append("the spreadsheet's own look and its charts: the values are there")
            lost.extend(cut)
        elif suffix in DECKS:
            from PIL import Image

            with tempfile.TemporaryDirectory() as scratch:
                drawn = tool("sandbox-render", str(source), "--out", scratch, "--width", "1600")
                if drawn.get("outcome") != "ok" or not drawn.get("pictures"):
                    cannot(source, f"Its slides could not be drawn ({drawn.get('error', 'no reason given')}). Export it as PDF from PowerPoint or Keynote and send that.")
                    return
                slides = [Image.open(path).convert("RGB") for path in drawn["pictures"]]
                slides[0].save(target, "PDF", resolution=150, save_all=True, append_images=slides[1:])
            engine, approximate = "our slide drawing", True
            lost.append("the slides are pictures in this PDF, so their text cannot be selected, and charts and effects are drawn as labelled boxes")
        elif suffix in TEXT:
            from sandbox_tools.render import html_to_pdf

            html_to_pdf(text_html(source), source.parent, target)
            engine = "weasyprint"
        else:
            kind = subprocess.run(["file", "--brief", "--mime-type", str(source)], capture_output=True, text=True).stdout.strip()
            cannot(source, f"I can't tell how to convert a {suffix or 'file with no extension'} ({kind or 'unknown kind'}). Send it as PDF, Word, Excel, a photo or an EPUB.")
            return
    except Exception as error:  # noqa: BLE001 - a damaged file, in any of five libraries
        if target.exists():
            target.unlink()
        cannot(source, f"It could not be read ({str(error)[:200] or error.__class__.__name__}).")
        return

    from pypdf import PdfReader

    try:
        pages = len(PdfReader(target).pages)
    except Exception as error:  # noqa: BLE001
        target.unlink(missing_ok=True)
        cannot(source, f"The PDF it made does not open ({str(error)[:200]}).")
        return
    pictured = tool("sandbox-render", str(target), "--pages", "1", "--out", str(target.parent / f".{target.stem}-render"))
    picture = None
    if pictured.get("outcome") == "ok" and pictured.get("pictures"):
        from PIL import Image

        picture = target.parent / f"{target.stem}-page-1.png"
        with Image.open(pictured["pictures"][0]) as drawn:
            drawn.load()
            # At most 1,400 pixels wide, as a picture the model reads whole (the renderer can round to 1,401).
            if drawn.width > 1400:
                drawn = drawn.resize((1400, round(drawn.height * 1400 / drawn.width)), Image.Resampling.LANCZOS)
            drawn.save(picture, "PNG", optimize=True)
        shutil.rmtree(target.parent / f".{target.stem}-render", ignore_errors=True)
    says = [f"{source.name} is now a {pages}-page PDF{' (approximate)' if approximate else ''}."]
    if lost:
        says.append("Not kept: " + "; ".join(lost) + ".")
    says.extend(notes)
    emit(
        {
            "outcome": "ok",
            "input": str(source),
            "wrote": str(target),
            "bytes": target.stat().st_size,
            "pages": pages,
            "picture": str(picture) if picture else None,
            "engine": engine,
            "approximate": approximate,
            "lost": lost,
            "says": says,
        }
    )


if __name__ == "__main__":
    main()
