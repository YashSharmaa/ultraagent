---
description: "Use whenever the job touches a PDF: read text or tables, merge, split, rotate, watermark, sign or stamp, make a new PDF, fill a form, unlock or lock it, redact, pull out pictures, make it smaller, or OCR a scan into a searchable PDF."
license: "Apache-2.0, adapted from Anthropic's pdf skill; full text at /opt/sandbox/office/LICENSE.txt"
---

<!-- Adapted from Anthropic's pdf skill (anthropics/skills, commit 1780c5e, Apache-2.0). Changed by us: poppler
(pdftotext, pdftoppm, pdf2image), pdftk and ImageMagick are gone, replaced by pdfplumber, pypdfium2, qpdf and
Pillow; OCR runs through sandbox-ocr; redaction and passwords follow our rules. See /opt/sandbox/office/NOTICE.md. -->

# PDFs

Installed: pypdf, pdfplumber, pypdfium2 (PDFium), qpdf, reportlab, WeasyPrint, Pillow, Tesseract. Never PyMuPDF, Ghostscript, poppler or pdftk: they are not here, and there is no network to fetch them. To fill a form, read `forms.md` beside this file first and follow it.

## Read

```python
import pdfplumber
with pdfplumber.open("in.pdf") as pdf:
    for page in pdf.pages:
        text = page.extract_text()           # layout-aware text
        for table in page.extract_tables():  # lists of rows
            ...
```

`pypdf.PdfReader(path)` gives pages, metadata, form fields and attachments. When `extract_text()` returns nothing, the page is a scan: OCR it (below). Read the whole document, every page: never a sample.

## Look at a page

`sandbox-render in.pdf --pages 1-3 --out /tmp/pages` draws pages exactly (PDFium) and prints the PNG paths; open them with `read_file`. In Python: `pypdfium2.PdfDocument(path)[i].render(scale=2).to_pil()`.

## Merge, split, rotate, repair

```bash
qpdf --empty --pages a.pdf b.pdf c.pdf -- merged.pdf
qpdf in.pdf --pages . 1-5 -- first-five.pdf
qpdf in.pdf out.pdf --rotate=+90:1          # rotate page 1
qpdf --check in.pdf ; qpdf in.pdf repaired.pdf
qpdf --linearize in.pdf web.pdf             # fast to open on a phone
```

or pypdf's `PdfWriter` (`add_page`, `page.rotate(90)`).

## Make a PDF

- **From a layout you write**: HTML and CSS through WeasyPrint (`weasyprint.HTML(string=html).write_pdf("out.pdf")`). It handles tables, fonts including the Indian scripts (Noto is installed), page size with `@page { size: A4 }`, headers and page numbers in `@page` margin boxes. It loads only files beside the page and `data:` addresses.
- **Drawn precisely**: reportlab's canvas or platypus. Never use Unicode sub or superscript characters in reportlab's built-in fonts (they render as boxes): use `<sub>` and `<super>` in a `Paragraph`.
- **From pictures**: `sandbox-convert photo.jpg page.pdf`, or Pillow's `save(..., "PDF")`.
- **From Word or HTML**: `sandbox-convert in.docx out.pdf` (approximate: Word's own layout is not reproduced; say so).

## Stamp, sign or watermark

Make the stamp as a one-page PDF the size of the target page (reportlab, or Pillow for a signature picture with a transparent background), then:

```python
from pypdf import PdfReader, PdfWriter
stamp = PdfReader("stamp.pdf").pages[0]
writer = PdfWriter(clone_from="in.pdf")
writer.pages[1].merge_page(stamp)           # page 2
writer.write("signed.pdf")
```

A signature picture of theirs is placed only where the job says, and only on the page it names.

## Passwords

A locked PDF's password never reaches you as text: the job's own unlock step hands it to `qpdf` on its standard input (`qpdf --password-file=- --decrypt in.pdf out.pdf`), so it is in no command line, file, variable, output or reply. Work on the unlocked copy it leaves. If a file is still locked, say so: never guess, search for or ask the file for a password. To lock a file you make, take the passwords the same way, on standard input.

## Redact for real

Drawing a black box over text leaves the text underneath. Real redaction removes it:

1. Find the words and their boxes with pdfplumber (`page.extract_words()`), or, on a scan, with `sandbox-ocr` and Tesseract's word boxes (`pytesseract.image_to_data`).
2. Draw each affected page with pypdfium2 at 200 dpi, paint the boxes solid black with Pillow, and put the picture back as that page (Pillow to a one-page PDF, then pypdf `PdfWriter` replacing the page). The page then has no text layer; run `sandbox-ocr --pdf` on it if it must stay searchable.
3. Drop the metadata (`writer.add_metadata({})` on a fresh `PdfWriter`, and no XMP), attachments and form fields.
4. Prove it: reopen the result with pdfplumber and search for every redacted string. Not one may be found. Say so with that check.

## Make it smaller

`python ~/.agents/skills/pdf/scripts/compress.py in.pdf small.pdf [--dpi 150] [--quality 70]` draws each picture again at that resolution as JPEG and compresses the streams; the words, fonts and links are not touched, and every page's text is read before and after. Hand back `small.pdf` only when `outcome` is `ok` and `text_same` is true, and say the sizes (`before`, `after`). `no_gain` means the original was already as small: send it as it is. For a document to email, 150 dpi; to print, 200 to 300.

## Pictures out

`pypdfium2`: `page.get_objects(filter=[pypdfium2.raw.FPDF_PAGEOBJ_IMAGE])`, and each object's `get_bitmap().to_pil()`; or draw the page and crop.

## OCR a scan

```bash
sandbox-ocr scan.pdf --lang eng+hin --pdf searchable.pdf     # text per page, and a searchable PDF
sandbox-ocr --list-langs
```

Tesseract's fast models for English and the Indian scripts. A figure read by OCR is a reading, not a fact: check totals in code (rows add up to the stated total), look at the page when a number matters, and say which figures came from OCR.

## Check before handing back

Reopen what you made with a different library than the one that wrote it (pdfplumber or pypdfium2 for a pypdf output), count the pages, search for the text that must be there, and draw page 1 to look at it. A PDF you hand back carries no JavaScript, no launch actions and no embedded files: make it from content, never by copying an unknown PDF's catalogue.
