"""B4's runner-lane checks, run inside the code machine's image with the network off (plan 4, B4).

    python -I checks.py /workspace /skills

Every fixture is made here at run time, from our own text and pictures drawn in code: no real
person's face, voice or document. Each check prints its row; the last line is one JSON object
{"rows": [{"row", "ok", "detail"}]} that the TypeScript lane reads. The scripts under test are
the skills' own, run as the code agent runs them.
"""

from __future__ import annotations

import json
import random
import re
import shutil
import subprocess
import sys
import zipfile
from pathlib import Path

WORK = Path(sys.argv[1])
SKILLS = Path(sys.argv[2])
PY = sys.executable
rows: list[dict] = []


def row(name: str, ok: bool, detail) -> None:
    rows.append({"row": name, "ok": bool(ok), "detail": detail})
    print(f"{'PASS' if ok else 'FAIL'} {name}: {json.dumps(detail, ensure_ascii=False)[:400]}", file=sys.stderr)


def script(*args: str) -> dict:
    run = subprocess.run([PY, *args], capture_output=True, text=True, timeout=600)
    if run.returncode != 0:
        return {"outcome": "crashed", "stderr": run.stderr[-1500:]}
    return json.loads(run.stdout.strip().splitlines()[-1])


def guarded(name: str):
    def wrap(check):
        try:
            check()
        except Exception as error:  # noqa: BLE001 - a crash is that row's failure, and the rest go on
            row(name, False, f"{type(error).__name__}: {error}")
        return check

    return wrap


# 1. IronCalc recomputes the TypeScript writer's formula column and total to the cent ----------------


@guarded("formula column recalculates in IronCalc to the code-computed totals")
def ironcalc_check():
    import openpyxl

    source = WORK / "lines.xlsx"
    expected = json.loads((WORK / "lines.expected.json").read_text())
    # The values the writer stored are taken out first, so every figure below is IronCalc's own.
    stripped = WORK / "lines-stripped.xlsx"
    with zipfile.ZipFile(source) as zin, zipfile.ZipFile(stripped, "w", zipfile.ZIP_DEFLATED) as zout:
        for info in zin.infolist():
            data = zin.read(info.filename)
            if info.filename.startswith("xl/worksheets/sheet"):
                text = data.decode()
                text = re.sub(r'(<c r="[A-Z]+\d+" s="\d+")(?: t="(?:str|b|e)")?>(<f>[^<]*</f>)<v>[^<]*</v></c>', r"\1>\2</c>", text)
                assert "<f>" in text and not re.search(r"</f><v>", text)
                data = text.encode()
            zout.writestr(info, data)
    # Recalculated where the machine keeps its own scratch, as a person's workspace is local disk.
    local = Path("/tmp/lines-stripped.xlsx")
    shutil.copyfile(stripped, local)
    stripped = local
    run = subprocess.run(["sandbox-recalc", str(stripped)], capture_output=True, text=True, timeout=300)
    said = [line for line in run.stdout.splitlines() if line.startswith("{")]
    if not said:
        raise RuntimeError(f"sandbox-recalc said nothing: exit {run.returncode}, {run.stderr[-600:]}")
    report = json.loads(said[-1])
    book = openpyxl.load_workbook(stripped, data_only=True)
    sheet = book.worksheets[0]
    misses = []
    for ref, want in expected.items():
        got = sheet[ref].value
        if not isinstance(got, (int, float)) or round(got * 100) != round(want * 100):
            misses.append({"cell": ref, "ironcalc": got, "code": want})
    row(
        "formula column recalculates in IronCalc to the code-computed totals",
        report.get("total_formulas", 0) == len(expected) and report.get("total_errors") == 0 and not misses,
        {"formulas": report.get("total_formulas"), "errors": report.get("total_errors"), "unsupported": report.get("unsupported_functions"), "checked": len(expected), "misses": misses[:5]},
    )


# 2. QR made with segno reads back identically with zxing-cpp -------------------------------------


@guarded("a QR made with segno reads back identically with zxing-cpp")
def qr_check():
    texts = [
        "https://example.invalid/pay?ref=INV-2026-0042&amount=1499.00",
        "Wi-Fi at the studio: ask at the desk · कमरा 12 · 会议室",
        "x" * 900,
    ]
    results = []
    for index, text in enumerate(texts):
        made = script(str(SKILLS / "images/scripts/qr.py"), text, "--out", str(WORK / f"qr{index}.png"))
        read = script(str(SKILLS / "images/scripts/readcode.py"), str(WORK / f"qr{index}.png"))
        got = read.get("codes", [{}])[0].get("text") if read.get("codes") else None
        results.append({"made": made.get("outcome"), "same": got == text, "version": made.get("version")})
    barcode = script(str(SKILLS / "images/scripts/barcodes.py"), "590123412345", "--kind", "ean13", "--out", str(WORK / "ean.png"))
    wrong = script(str(SKILLS / "images/scripts/barcodes.py"), "5901234123458", "--kind", "ean13", "--out", str(WORK / "ean-wrong.png"))
    row(
        "a QR made with segno reads back identically with zxing-cpp",
        all(r["made"] == "ok" and r["same"] for r in results) and barcode.get("outcome") == "ok" and barcode.get("encoded") == "5901234123457" and wrong.get("outcome") == "refused",
        {"qr": results, "ean13": barcode.get("reads_back"), "wrong_check_digit": wrong.get("outcome")},
    )


# 3. A 12 MB photo-scan PDF compresses to 40% or less, its text unchanged --------------------------


@guarded("a 12 MB photo-scan PDF compresses to 40% or less with every page's text unchanged")
def compress_check():
    import numpy as np
    from PIL import Image, ImageFilter
    from reportlab.lib.pagesizes import A4
    from reportlab.pdfgen import canvas

    source = WORK / "scan.pdf"
    page = canvas.Canvas(str(source), pagesize=A4)
    generator = np.random.default_rng(7)
    for number in range(1, 6):
        # A photographed page: paper with grain, shading and blotches, at 300 dpi.
        height, width = 3508, 2480
        y = np.linspace(0, 1, height)[:, None]
        base = 225 + 20 * y + generator.normal(0, 9, (height, width))
        picture = Image.fromarray(np.clip(np.stack([base, base - 4, base - 12], axis=2), 0, 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(0.6))
        photo = WORK / f"page{number}.jpg"
        picture.save(photo, "JPEG", quality=92)
        page.drawImage(str(photo), 0, 0, width=A4[0], height=A4[1])
        page.setFont("Helvetica", 12)
        for line in range(30):
            page.drawString(60, 780 - line * 22, f"Page {number} line {line}: invoice 2026-{number:02d}-{line:02d} total {number * 100 + line}.50")
        page.showPage()
    page.save()
    before = source.stat().st_size
    result = script(str(SKILLS / "pdf/scripts/compress.py"), str(source), str(WORK / "scan-small.pdf"), "--dpi", "150", "--quality", "60")
    row(
        "a 12 MB photo-scan PDF compresses to 40% or less with every page's text unchanged",
        before >= 12 * 1024 * 1024 and result.get("outcome") == "ok" and result.get("ratio", 1) <= 0.40 and result.get("text_same") is True,
        {"before_mb": round(before / 1048576, 1), **{k: result.get(k) for k in ("outcome", "after", "ratio", "pictures", "text_same", "stderr")}},
    )


# 4. Redaction leaves no hit of any redacted string, read by pdfplumber and by OCR -----------------


@guarded("redaction leaves 0 hits of each redacted string (pdfplumber plus OCR)")
def redaction_check():
    import io

    import pdfplumber
    import pypdfium2
    from PIL import Image, ImageDraw
    from pypdf import PdfReader, PdfWriter
    from reportlab.lib.pagesizes import A4
    from reportlab.pdfgen import canvas

    secrets = ["ACC-4417-2290", "Meera Kapoor", "+61 491 570 110"]
    source = WORK / "letter.pdf"
    page = canvas.Canvas(str(source), pagesize=A4)
    page.setFont("Helvetica", 14)
    lines = [
        "Statement for Meera Kapoor",
        "Account ACC-4417-2290 is in good standing.",
        "Call +61 491 570 110 with questions.",
        "The balance on 1 November 2026 was 12,400.00.",
    ]
    for index, line in enumerate(lines):
        page.drawString(72, 760 - index * 30, line)
    page.save()

    # The skill's steps: find each string's words, draw the page, paint them out, put the picture back.
    boxes = []
    with pdfplumber.open(source) as pdf:
        first = pdf.pages[0]
        for secret in secrets:
            for found in first.search(re.escape(secret)):
                boxes.append((found["x0"], found["top"], found["x1"], found["bottom"]))
        page_w, page_h = first.width, first.height
    rendered = pypdfium2.PdfDocument(str(source))[0].render(scale=200 / 72).to_pil().convert("RGB")
    draw = ImageDraw.Draw(rendered)
    scale = rendered.width / page_w
    for x0, top, x1, bottom in boxes:
        draw.rectangle([x0 * scale - 4, top * scale - 4, x1 * scale + 4, bottom * scale + 4], fill="black")
    buffer = io.BytesIO()
    rendered.save(buffer, "PDF", resolution=200)
    writer = PdfWriter()
    writer.add_page(PdfReader(io.BytesIO(buffer.getvalue())).pages[0])
    redacted = WORK / "letter-redacted.pdf"
    with redacted.open("wb") as out:
        writer.write(out)

    with pdfplumber.open(redacted) as pdf:
        layer = "\n".join(p.extract_text() or "" for p in pdf.pages)
    ocr = subprocess.run(["sandbox-ocr", str(redacted), "--lang", "eng"], capture_output=True, text=True, timeout=300)
    read = ocr.stdout
    normal = lambda text: re.sub(r"\s+", "", text).lower()  # noqa: E731
    hits = {s: normal(layer).count(normal(s)) + normal(read).count(normal(s)) for s in secrets}
    kept = "12,400.00" in read or "12400.00" in normal(read)
    row(
        "redaction leaves 0 hits of each redacted string (pdfplumber plus OCR)",
        len(boxes) == len(secrets) and all(v == 0 for v in hits.values()) and kept,
        {"boxes": len(boxes), "hits": hits, "rest_still_reads": kept},
    )


# 5. A scan made searchable finds 95% or more of the planted words ---------------------------------


@guarded("scan to searchable finds 95% or more of the planted words")
def searchable_check():
    import pdfplumber
    from PIL import Image, ImageDraw, ImageFilter

    sys.path.insert(0, str(SKILLS / "images/scripts"))
    from picturekit import font

    rng = random.Random(11)
    vocabulary = ["harbour", "invoice", "lantern", "meadow", "quarterly", "receipt", "saffron", "thistle", "voyage", "willow",
                  "almond", "basalt", "cobalt", "delta", "ember", "fjord", "granite", "hazel", "indigo", "juniper"]
    planted = [f"{rng.choice(vocabulary)}{rng.randint(10, 99)}" for _ in range(120)]
    scan = Image.new("L", (2480, 3508), 245)
    draw = ImageDraw.Draw(scan)
    face = font(44, bold=False)
    for index, word in enumerate(planted):
        draw.text((160 + (index % 4) * 560, 200 + (index // 4) * 100), word, font=face, fill=30)
    scan = scan.rotate(0.6, fillcolor=245).filter(ImageFilter.GaussianBlur(0.8))
    source = WORK / "scan-words.pdf"
    scan.convert("RGB").save(source, "PDF", resolution=300)
    run = subprocess.run(["sandbox-ocr", str(source), "--lang", "eng", "--pdf", str(WORK / "searchable.pdf")], capture_output=True, text=True, timeout=600)
    with pdfplumber.open(WORK / "searchable.pdf") as pdf:
        layer = " ".join(p.extract_text() or "" for p in pdf.pages)
    words = set(re.findall(r"[a-z]+\d+", layer.lower()))
    found = sum(1 for word in planted if word in words)
    share = found / len(planted)
    row("scan to searchable finds 95% or more of the planted words", share >= 0.95, {"found": found, "planted": len(planted), "share": round(share, 3), "ocr_exit": run.returncode})


# 6. The passport photo has the size in the skill's table and a white background -------------------


@guarded("the passport photo has the size in the skill's table and a white background")
def passport_check():
    import numpy as np
    from PIL import Image, ImageDraw

    # A drawn portrait, no real face: a head and shoulders against a plain grey wall.
    portrait = Image.new("RGB", (1600, 2000), (196, 199, 204))
    draw = ImageDraw.Draw(portrait)
    draw.ellipse((420, 1500, 1180, 2400), fill=(40, 60, 110))
    draw.rectangle((700, 1250, 900, 1560), fill=(205, 160, 130))
    draw.ellipse((560, 420, 1040, 640), fill=(60, 40, 30))
    draw.ellipse((580, 520, 1020, 1330), fill=(214, 170, 140))
    draw.ellipse((680, 800, 760, 850), fill=(40, 40, 40))
    draw.ellipse((840, 800, 920, 850), fill=(40, 40, 40))
    draw.arc((700, 1050, 900, 1180), 20, 160, fill=(150, 60, 60), width=10)
    photo = WORK / "portrait.png"
    portrait.save(photo)
    result = script(str(SKILLS / "images/scripts/passport.py"), str(photo), "--country", "in", "--out", str(WORK / "passport.jpg"), "--face", "580,640,440,690")
    ok = result.get("outcome") == "ok"
    detail = {k: result.get(k) for k in ("outcome", "pixels", "mm", "head_share", "background", "rule", "why")}
    if ok:
        with Image.open(WORK / "passport.jpg") as made:
            pixels = np.asarray(made.convert("RGB"))
            dpi = made.info.get("dpi")
        corners = [pixels[:40, :40], pixels[:40, -40:], pixels[300:340, :20], pixels[300:340, -20:]]
        white = all(float(c.min()) >= 235 for c in corners)
        detail.update({"size": list(pixels.shape[1::-1]), "dpi": dpi, "corners_white": white})
        ok = list(pixels.shape[1::-1]) == [413, 531] and white and 0.70 <= result["head_share"] <= 0.80
    row("the passport photo has the size in the skill's table and a white background", ok, detail)


# 7. A translated Word file keeps every run's formatting, and no box overflows --------------------


def pseudo(text: str) -> str:
    """A stand-in translation, a third longer, as German or French often run, tags kept in place."""
    table = str.maketrans("aeiouAEIOU", "àéîõüÀÉÎÕÜ")

    def one(words: str) -> str:
        return words.translate(table) + ("·" * (len(words) // 3) if words.strip() else "")

    if "<r" in text:
        return re.sub(r"(<r\d+>)(.*?)(</r\d+>)", lambda m: m.group(1) + one(m.group(2)) + m.group(3), text, flags=re.S)
    return one(text)


@guarded("a translated docx keeps every run's formatting, and no box overflows")
def translate_check():
    from docx import Document
    from docx.enum.table import WD_ROW_HEIGHT_RULE
    from docx.shared import Pt, RGBColor, Twips
    from lxml import etree

    source = WORK / "letter.docx"
    document = Document()
    document.add_heading("Quarterly review for the studio", level=1)
    paragraph = document.add_paragraph()
    for text, bold, italic, colour, size in [("Revenue ", False, False, None, 11), ("grew strongly", True, False, RGBColor(0x1F, 0x6F, 0x3F), 12), (" in the third quarter, ", False, True, None, 11), ("and costs held.", False, False, RGBColor(0xA0, 0x10, 0x10), 10)]:
        run = paragraph.add_run(text)
        run.bold, run.italic = bold, italic
        run.font.size = Pt(size)
        if colour:
            run.font.color.rgb = colour
    document.add_paragraph("Next steps are listed below.", style="List Bullet")
    table = document.add_table(rows=1, cols=2)
    table.rows[0].height = Twips(900)
    table.rows[0].height_rule = WD_ROW_HEIGHT_RULE.EXACTLY
    for index, cell in enumerate(table.rows[0].cells):
        cell.width = Twips(4500)
        cell.paragraphs[0].add_run("Hire two designers" if index == 0 else "Open the second room").bold = index == 0
    document.save(source)

    segments = WORK / "segments.json"
    out = script(str(SKILLS / "docx/scripts/translate.py"), "extract", str(source), "--out", str(segments))
    listed = json.loads(segments.read_text())["segments"]
    (WORK / "translated.json").write_text(json.dumps({s["id"]: pseudo(s["text"]) for s in listed}, ensure_ascii=False))
    target = WORK / "letter-fr.docx"
    applied = script(str(SKILLS / "docx/scripts/translate.py"), "apply", str(source), str(WORK / "translated.json"), str(target))

    def runs(path: Path):
        with zipfile.ZipFile(path) as archive:
            root = etree.fromstring(archive.read("word/document.xml"))
        ns = {"w": "http://schemas.openxmlformats.org/wordprocessingml/2006/main"}
        found = []
        for run in root.iterfind(".//w:r", ns):
            props = run.find("w:rPr", ns)
            found.append((etree.tostring(props) if props is not None else b"", "".join(t.text or "" for t in run.iterfind("w:t", ns))))
        return found

    was, now = runs(source), runs(target)
    same_look = len(was) == len(now) and all(a[0] == b[0] for a, b in zip(was, now))
    changed = sum(1 for a, b in zip(was, now) if a[1] and a[1] != b[1])
    with_words = sum(1 for a in was if a[1].strip())
    row(
        "a translated docx keeps every run's formatting, and no box overflows",
        out.get("outcome") == "ok" and applied.get("outcome") == "ok" and same_look and changed == with_words and applied.get("overflow") == [] and Document(str(target)) is not None,
        {"segments": out.get("segments"), "runs": len(was), "same_formatting": same_look, "runs_translated": changed, "of": with_words, "overflow": applied.get("overflow"), "kept_original": applied.get("kept_original")},
    )


@guarded("a translated deck shrinks a box its longer words overflow, and names one it cannot save")
def translate_deck_check():
    from pptx import Presentation
    from pptx.util import Inches, Pt

    deck = Presentation()
    slide = deck.slides.add_slide(deck.slide_layouts[6])
    snug = slide.shapes.add_textbox(Inches(1), Inches(1), Inches(4), Inches(0.9))
    snug.name = "Snug"
    snug.text_frame.word_wrap = True
    snug.text_frame.auto_size = None
    run = snug.text_frame.paragraphs[0].add_run()
    run.text = "Revenue grew strongly in the third quarter of the year"
    run.font.size = Pt(18)
    tiny = slide.shapes.add_textbox(Inches(1), Inches(3), Inches(1.2), Inches(0.3))
    tiny.name = "Tiny"
    tiny.text_frame.word_wrap = True
    tiny.text_frame.auto_size = None
    run = tiny.text_frame.paragraphs[0].add_run()
    run.text = "A label far too long for a box this small, whatever the language"
    run.font.size = Pt(18)
    source = WORK / "deck.pptx"
    deck.save(source)
    segments = WORK / "deck-segments.json"
    script(str(SKILLS / "pptx/scripts/translate.py"), "extract", str(source), "--out", str(segments))
    listed = json.loads(segments.read_text())["segments"]
    (WORK / "deck-translated.json").write_text(json.dumps({s["id"]: pseudo(s["text"]) for s in listed}, ensure_ascii=False))
    applied = script(str(SKILLS / "pptx/scripts/translate.py"), "apply", str(source), str(WORK / "deck-translated.json"), str(WORK / "deck-fr.pptx"))
    after = Presentation(str(WORK / "deck-fr.pptx"))
    sizes = {shape.name: shape.text_frame.paragraphs[0].runs[0].font.size.pt for shape in after.slides[0].shapes}
    overflow = [box["box"] for box in applied.get("overflow", [])]
    row(
        "a translated deck shrinks a box its longer words overflow, and names one it cannot save",
        len(listed) == 2 and sizes["Snug"] < 18 and sizes["Snug"] >= 18 * 0.7 and overflow == ["Tiny"],
        {"sizes": sizes, "overflow": applied.get("overflow"), "outcome": applied.get("outcome")},
    )


# 8. The other picture scripts: collage, meme with a colour emoji, stickers inside both limits ------


@guarded("collage, meme and sticker are made, marked and within limits")
def pictures_check():
    from PIL import Image, ImageDraw

    photos = []
    for index, colour in enumerate([(200, 80, 60), (60, 140, 200), (90, 170, 90), (230, 190, 70), (150, 90, 170)]):
        picture = Image.new("RGB", (1200 + index * 100, 900), colour)
        ImageDraw.Draw(picture).ellipse((200, 150, 800, 750), fill=(250, 250, 250))
        path = WORK / f"photo{index}.jpg"
        picture.save(path, quality=90)
        photos.append(str(path))
    collage = script(str(SKILLS / "images/scripts/collage.py"), *photos, "--out", str(WORK / "collage.jpg"))
    meme = script(str(SKILLS / "images/scripts/meme.py"), photos[0], "--top", "WHEN THE BUILD", "--bottom", "PASSES FIRST TIME 🎉", "--out", str(WORK / "meme.png"))
    with Image.open(WORK / "meme.png") as made:
        comment = made.info.get("Comment")
        # The emoji is drawn in colour: some pixel near the bottom line is neither grey nor the photo's red.
        pixels = made.convert("RGB").load()
        coloured = any(
            abs(pixels[x, y][0] - pixels[x, y][1]) > 60 and pixels[x, y][2] > 120
            for x in range(0, made.width, 3)
            for y in range(int(made.height * 0.6), made.height, 3)
        )
    cut = Image.new("RGBA", (900, 700), (0, 0, 0, 0))
    ImageDraw.Draw(cut).ellipse((100, 50, 800, 650), fill=(240, 120, 40, 255))
    cut.save(WORK / "cutout.png")
    telegram = script(str(SKILLS / "images/scripts/sticker.py"), str(WORK / "cutout.png"), "--out", str(WORK / "sticker.webp"))
    whatsapp = script(str(SKILLS / "images/scripts/sticker.py"), str(WORK / "cutout.png"), "--out", str(WORK / "sticker-wa.webp"), "--whatsapp")
    # A decompression bomb: a tiny PNG that claims a picture far past the limit.
    bomb = Image.new("1", (12_000, 12_000), 0)
    bomb.save(WORK / "bomb.png", optimize=True)
    refused = script(str(SKILLS / "images/scripts/meme.py"), str(WORK / "bomb.png"), "--top", "x", "--out", str(WORK / "bomb-meme.png"))
    # A file named to read as an option is refused, never parsed as one.
    option_name = script(str(SKILLS / "images/scripts/readcode.py"), "--", "-rf.png")
    ok = (
        collage.get("outcome") == "ok"
        and meme.get("outcome") == "ok"
        and comment == "Made with AI"
        and coloured
        and telegram.get("outcome") == "ok"
        and telegram.get("pixels", [0])[0] <= 512
        and max(telegram.get("pixels", [0, 0])) == 512
        and telegram.get("bytes", 10**9) <= 512 * 1024
        and whatsapp.get("pixels") == [512, 512]
        and whatsapp.get("bytes", 10**9) <= 100 * 1024
        and refused.get("outcome") == "refused"
        and option_name.get("outcome") == "refused"
    )
    row(
        "collage, meme and sticker are made, marked and within limits",
        ok,
        {"collage": collage.get("pixels"), "meme_marked": comment, "emoji_in_colour": coloured, "sticker": [telegram.get("pixels"), telegram.get("bytes")], "sticker_whatsapp": [whatsapp.get("pixels"), whatsapp.get("bytes")], "bomb": refused.get("outcome"), "option_like_name": option_name.get("outcome")},
    )


# 9. The verifier's QA cases on the round's own safeguards (decisions MY4 and MY5) ------------------


@guarded("a made picture keeps its AI mark when the label is emptied or replaced")
def label_kept_check():
    from PIL import Image

    photo = WORK / "label-photo.jpg"
    Image.new("RGB", (900, 700), (70, 120, 200)).save(photo, quality=90)
    marks = {}
    for name, label in (("empty", ""), ("other", "Holiday 2026")):
        out = WORK / f"meme-{name}.png"
        made = script(str(SKILLS / "images/scripts/meme.py"), str(photo), "--top", "HELLO", "--label", label, "--out", str(out))
        with Image.open(out) as picture:
            marks[name] = (made.get("outcome"), picture.info.get("Comment"))
    collage_out = WORK / "collage-unlabelled.png"
    script(str(SKILLS / "images/scripts/collage.py"), str(photo), str(photo), "--label", "", "--out", str(collage_out))
    with Image.open(collage_out) as picture:
        marks["collage"] = ("ok", picture.info.get("Comment"))
    row(
        "a made picture keeps its AI mark when the label is emptied or replaced",
        all(outcome == "ok" and "Made with AI" in (comment or "") for outcome, comment in marks.values()),
        marks,
    )


@guarded("a document whose untouched parts inflate past the package limit is refused before any is copied")
def translate_bomb_check():
    from docx import Document

    source = WORK / "bomb.docx"
    Document().save(WORK / "plain.docx")
    with zipfile.ZipFile(WORK / "plain.docx") as plain, zipfile.ZipFile(source, "w", zipfile.ZIP_DEFLATED) as out:
        for info in plain.infolist():
            out.writestr(info, plain.read(info.filename))
        # 600 MB of zeros among the pictures: a few hundred KB in the file.
        with out.open("word/media/image1.png", "w", force_zip64=True) as part:
            block = bytes(8 * 1024 * 1024)
            for _ in range(75):
                part.write(block)
    (WORK / "bomb-translated.json").write_text("{}")
    target = WORK / "bomb-fr.docx"
    applied = script(str(SKILLS / "docx/scripts/translate.py"), "apply", str(source), str(WORK / "bomb-translated.json"), str(target))
    row(
        "a document whose untouched parts inflate past the package limit is refused before any is copied",
        applied.get("outcome") == "refused" and not target.exists() and source.stat().st_size < 5 * 1024 * 1024,
        {"outcome": applied.get("outcome"), "why": str(applied.get("why"))[:120], "wrote": target.exists(), "file_bytes": source.stat().st_size},
    )


print(json.dumps({"rows": rows}, ensure_ascii=False))
