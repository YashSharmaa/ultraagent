"""Reads the text in a picture or a scanned PDF (decision HX50).

    sandbox-ocr <picture|pdf> [--lang eng+hin] [--pdf searchable.pdf] [--dpi 300] [--pages 1-5]

Tesseract 5 with the fast models for English, Hindi, Marathi, Bengali, Tamil,
Telugu, Kannada, Gujarati, Malayalam, Punjabi and Odia (`--lang` joins them
with +; `--list-langs` lists what is here). A PDF's pages are drawn by PDFium
first. `--pdf` also writes a searchable PDF: Tesseract's own PDF for each page,
joined with pypdf, never OCRmyPDF or Ghostscript. Figures read this way are a
reading, not a fact: check totals in code, and look at the page when one matters.
"""

from __future__ import annotations

import argparse
import io
from pathlib import Path

from .common import finish

INSTALLED = ["eng", "osd", "hin", "mar", "ben", "tam", "tel", "kan", "guj", "mal", "pan", "ori"]


def pages_of(path: Path, dpi: int, pages: str | None):
    from PIL import Image, ImageOps

    if path.suffix.lower() == ".pdf":
        import pypdfium2 as pdfium

        from .render import parse_pages

        document = pdfium.PdfDocument(str(path))
        for index in parse_pages(pages, len(document)):
            yield index + 1, document[index].render(scale=dpi / 72).to_pil()
    else:
        with Image.open(path) as picture:
            yield 1, ImageOps.exif_transpose(picture).convert("RGB")


def main() -> None:
    parser = argparse.ArgumentParser(description=(__doc__ or "").strip().split("\n")[0] or None)
    parser.add_argument("file", type=Path, nargs="?")
    parser.add_argument("--lang", default="eng")
    parser.add_argument("--pdf", type=Path)
    parser.add_argument("--dpi", type=int, default=300)
    parser.add_argument("--pages")
    parser.add_argument("--psm", type=int, default=3)
    parser.add_argument("--list-langs", action="store_true")
    args = parser.parse_args()

    import pytesseract

    if args.list_langs:
        finish("ok", languages=sorted(pytesseract.get_languages(config="")))
    if args.file is None or not args.file.is_file():
        finish("unreadable", error=f"no such file: {args.file}")
    wanted = args.lang.split("+")
    missing = [lang for lang in wanted if lang not in INSTALLED]
    if missing:
        finish("unsupported", error=f"no OCR model here for {', '.join(missing)}; installed: {', '.join(INSTALLED)}")
    config = f"--psm {args.psm}"
    texts, pdf_pages = [], []
    try:
        for number, page in pages_of(args.file, args.dpi, args.pages):
            texts.append({"page": number, "text": pytesseract.image_to_string(page, lang=args.lang, config=config)})
            if args.pdf:
                pdf_pages.append(pytesseract.image_to_pdf_or_hocr(page, lang=args.lang, config=config, extension="pdf"))
    except pytesseract.TesseractError as error:
        finish("unreadable", error=f"tesseract could not read it: {error}")
    result = {"pages": texts, "lang": args.lang}
    if args.pdf:
        from pypdf import PdfReader, PdfWriter

        writer = PdfWriter()
        for blob in pdf_pages:
            for page in PdfReader(io.BytesIO(blob)).pages:
                writer.add_page(page)
        args.pdf.parent.mkdir(parents=True, exist_ok=True)
        with args.pdf.open("wb") as handle:
            writer.write(handle)
        result["searchable_pdf"] = str(args.pdf)
    finish("ok", **result)


if __name__ == "__main__":
    main()
