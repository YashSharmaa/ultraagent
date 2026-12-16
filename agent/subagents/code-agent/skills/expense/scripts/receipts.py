"""Turns a pile of receipt photos and PDFs into an expense report, every receipt accounted for.

    python ~/.agents/skills/expense/scripts/receipts.py /workspace/in/receipts [more files or folders]
        [--currency INR] [--rate SGD=64.85 --rate-date 2026-11-06 --rate-source FEDAI]
        [--title "November trip"] [--lang eng+hin] [--out /workspace/out] [--name expenses]

For each receipt: turned upright (a sideways or upside-down photo is found and turned), read
with Tesseract (English and Hindi by default; any installed language by `--lang`), and its
merchant, date, total, GSTIN and CGST, SGST, IGST or GST read off, with the items, taxes and total
checked against each other. Then:

- the same receipt photographed twice (same merchant, date and total) is counted once, and said;
- a receipt that cannot be read, and a card slip with no items, are not guessed at: they are listed
  together under "Needs a look", to ask the person about in one message;
- a foreign currency is converted at the rate given (`--rate`, with its date and source, said in
  the report); with no rate, its receipts wait under "Needs a look".

It writes a workbook (Receipts, Summary, GST, Needs a look, Exchange rate), a PDF report, a picture
of the totals, work tables, and the money figures to /workspace/results.json for check_results.
It prints one JSON object whose `says` lines are the reply's facts.
"""

from __future__ import annotations

import argparse
import html
import os
import re
import subprocess
import sys
import tempfile
from collections import defaultdict
from concurrent.futures import ProcessPoolExecutor
from decimal import ROUND_HALF_UP, Decimal
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "data" / "scripts"))
import datakit  # noqa: E402

# One thread per Tesseract: the pool already runs one per CPU, and more only fight for them (the
# machine sets OMP_THREAD_LIMIT to its CPUs, which makes four Tesseracts at once ten times slower).
os.environ["OMP_THREAD_LIMIT"] = "1"

KINDS = {".jpg", ".jpeg", ".png", ".webp", ".tif", ".tiff", ".bmp", ".heic", ".heif", ".pdf"}
MONEY = re.compile(r"(?<![\d.,])(\d{1,3}(?:,\d{2,3})+\.\d{2}|\d+\.\d{2})(?![\d%])")
GSTIN = re.compile(r"\b(\d{2}[A-Z]{5}\d{4}[A-Z][0-9A-Z]Z[0-9A-Z])\b")
TOTAL_WORDS = re.compile(r"\b(?:grand\s+total|total\s+amount|net\s+(?:amount|payable)|amount\s+(?:due|paid|payable)|total)\b", re.IGNORECASE)
CARD_WORDS = re.compile(r"card\s+sale|approved|auth(?:orisation|orization)?\b|\bvisa\b|mastercard|rupay|amex|\*{3,}\s*\d{4}", re.IGNORECASE)
TAX_WORDS = re.compile(r"\b(CGST|SGST|UTGST|IGST|GST|VAT|SERVICE\s+TAX)\b", re.IGNORECASE)
NOT_MERCHANT = re.compile(r"gstin|\bdate\b|invoice|bill\s+no|\btel\b|\bphone\b|www\.|@|\d{6}\b|^-+$", re.IGNORECASE)
CATEGORY_WORDS = [
    ("Lodging", re.compile(r"\broom\b|\bnight\b|\bstay\b|accommodation|lodg|\bsuite\b|check[- ]?in|resort", re.IGNORECASE)),
    ("Travel", re.compile(r"taxi|\bcab\b|airport|transfer|\buber\b|\bola\b|\bride\b|\bfare\b|fuel|petrol|diesel|\btoll\b|parking|train|flight|airline|\bbus\b|metro", re.IGNORECASE)),
    ("Supplies", re.compile(r"notebook|\bpens?\b|stationery|\bbooks?\b|paper|printer|\bink\b|toner|\bfile\b|folder", re.IGNORECASE)),
    ("Meals", re.compile(r"dosa|idli|vada|coffee|\btea\b|chai|thali|lassi|paratha|samosa|jalebi|sandwich|soda|pasta|toast|kopi|eggs?\b|meal|lunch|dinner|breakfast|tiffin|biryani|pizza|burger|juice|cafe|café|restaurant|bhavan|kitchen|bakery|sweets|थाली|लस्सी|पराठा|समोसा|जलेबी|चाय|भोजन|स्वीट्स|मिठाई", re.IGNORECASE)),
]
POSITIONS = "DDLLLLLDDDDLAZA"  # a GSTIN: digit, letter or either, by position


def files_of(paths: list[Path]) -> list[Path]:
    found = []
    for path in paths:
        if path.is_dir():
            found.extend(sorted(p for p in path.rglob("*") if p.is_file() and p.suffix.lower() in KINDS and not p.name.startswith(".")))
        elif path.is_file():
            found.append(path)
    return found


def picture_of(path: Path, scratch: Path):
    from PIL import Image, ImageOps

    suffix = path.suffix.lower()
    if suffix in {".heic", ".heif"}:
        png = scratch / f"{path.stem}.png"
        subprocess.run(["sandbox-convert", str(path), str(png)], capture_output=True, timeout=120)
        path = png
    if suffix == ".pdf":
        import pypdfium2

        pdf = pypdfium2.PdfDocument(str(path))
        image = pdf[0].render(scale=200 / 72).to_pil()
        pdf.close()
        return image.convert("RGB")
    with Image.open(path) as image:
        image.load()
        return ImageOps.exif_transpose(image).convert("RGB")


def pdf_text(path: Path) -> str | None:
    if path.suffix.lower() != ".pdf":
        return None
    import pdfplumber

    with pdfplumber.open(path) as pdf:
        text = "\n".join(page.extract_text() or "" for page in pdf.pages[:3])
    return text if len(text.strip()) > 20 else None


DEVANAGARI_DIGITS = str.maketrans("०१२३४५६७८९", "0123456789")


def ocr(image, lang: str, psm: str = "6") -> tuple[list[str], float]:
    """Tesseract's lines, top to bottom, with the noise lines of a paper edge left out."""
    import pytesseract

    data = pytesseract.image_to_data(image, lang=lang, config=f"--psm {psm}", output_type=pytesseract.Output.DICT)
    lines: dict[tuple, list] = {}
    for index, word in enumerate(data["text"]):
        if not word.strip():
            continue
        key = (data["block_num"][index], data["par_num"][index], data["line_num"][index])
        lines.setdefault(key, []).append((data["top"][index], data["left"][index], word, float(data["conf"][index])))
    ordered = sorted(lines.values(), key=lambda words: min(w[0] for w in words))
    kept = []
    for words in ordered:
        text = " ".join(w[2] for w in sorted(words, key=lambda w: w[1]))
        mean = sum(max(0.0, w[3]) for w in words) / len(words)
        if _wordy(text) and mean >= 25:
            kept.append((text, words))
    text_lines = [re.sub(r"(\d)\s*([.,])\s*(\d)", r"\1\2\3", text.translate(DEVANAGARI_DIGITS)) for text, _ in kept]
    confidences = [w[3] for _, words in kept for w in words if w[3] >= 0]
    return text_lines, (sum(confidences) / len(confidences) if confidences else 0.0)


GSTIN_CHARS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ"


def gstin_valid(gstin: str) -> bool:
    """A real GSTIN's 15th character checks the other 14 (the GST network's mod-36 rule)."""
    total = 0
    for index, char in enumerate(gstin[:14]):
        value = GSTIN_CHARS.index(char) * (2 if index % 2 else 1)
        total += value // 36 + value % 36
    return GSTIN_CHARS[(36 - total % 36) % 36] == gstin[14]


# Letters OCR reads for one another in a GSTIN's typeface, each with the letters it is taken for.
GSTIN_CONFUSED = {"O": "QDJ", "Q": "ODJ", "D": "OQJ", "J": "OQDIL", "I": "JL", "L": "IJ"}


def gstin_settled(reading: str) -> str | None:
    """The reading, or the one GSTIN a single confused letter away whose check character holds.
    Two or more such GSTINs settle nothing: the reading is then left to the vote, never guessed."""
    if gstin_valid(reading):
        return reading
    near = {
        reading[:at] + swap + reading[at + 1 :]
        for at, kind in enumerate(POSITIONS)
        if kind == "L"
        for swap in GSTIN_CONFUSED.get(reading[at], "")
    }
    valid = [option for option in near if gstin_valid(option)]
    return valid[0] if len(valid) == 1 else None


def gstin_vote(image, first: str | None) -> str | None:
    """The GSTIN as several readings of its word agree on it: the word cut out and read again
    enlarged, each reading's letters and digits put back by position. A reading whose check
    character holds wins outright (O, Q and D swapped where a letter belongs, as OCR confuses them);
    otherwise each character goes the way most readings read it."""
    import pytesseract
    from PIL import Image

    readings = [first] if first else []
    data = pytesseract.image_to_data(image, lang="eng", config="--psm 6", output_type=pytesseract.Output.DICT)
    for index, word in enumerate(data["text"]):
        if not word.upper().startswith("GST"):
            continue
        after = index + 1 if index + 1 < len(data["text"]) and len(re.sub(r"[^0-9A-Za-z]", "", word)) <= 6 else index
        box = (data["left"][after], data["top"][after], data["left"][after] + data["width"][after], data["top"][after] + data["height"][after])
        crop = image.crop((max(0, box[0] - 8), max(0, box[1] - 8), min(image.width, box[2] + 8), min(image.height, box[3] + 8))).convert("L")
        for scale, psm in ((2, "8"), (2, "7"), (3, "8")):
            big = crop.resize((crop.width * scale, crop.height * scale), Image.Resampling.LANCZOS)
            text = re.sub(r"[^0-9A-Z]", "", pytesseract.image_to_string(big, lang="eng", config=f"--psm {psm}").upper())
            text = re.sub(r"^GST(?:IN)?", "", text)
            fixed = fix_gstin(text[:15]) if len(text) == 15 else None
            if fixed:
                readings.append(fixed)
        break
    if not readings:
        return None
    for reading in readings:
        settled = gstin_settled(reading)
        if settled:
            return settled
    for reading in readings:
        options = [reading]
        for at, kind in enumerate(POSITIONS):
            if kind == "L" and reading[at] in "OQD":
                options += [option[:at] + swap + option[at + 1 :] for option in options for swap in "OQD" if swap != reading[at]]
        for option in options:
            if gstin_valid(option):
                return option
    return "".join(max(set(chars), key=lambda char, chars=chars: (chars.count(char), char == readings[0][at])) for at, chars in enumerate(zip(*readings)))


def _wordy(line: str) -> bool:
    """A line of words or figures, not the noise of a paper edge or a dashed rule."""
    useful = sum(1 for char in line if char.isalnum())
    return useful >= 2 and useful / max(1, len(line.replace(" ", ""))) >= 0.5


def paper_of(image):
    """The receipt itself: the bright paper, cropped from the table or background around it."""
    gray = image.convert("L")
    box = gray.point(lambda value: 255 if value > 200 else 0).getbbox()
    if box and (box[2] - box[0]) * (box[3] - box[1]) >= 0.3 * image.width * image.height:
        margin = 6
        image = image.crop((max(0, box[0] - margin), max(0, box[1] - margin), min(image.width, box[2] + margin), min(image.height, box[3] + margin)))
    return image


def fix_gstin(token: str) -> str | None:
    """A GSTIN as printed, its letters and digits put back where OCR swapped them by shape."""
    token = re.sub(r"[^0-9A-Z]", "", token.upper())
    if len(token) != 15:
        return None
    to_digit = {"O": "0", "Q": "0", "D": "0", "I": "1", "L": "1", "Z": "2", "S": "5", "B": "8", "G": "6", "T": "7"}
    to_letter = {"0": "O", "1": "I", "2": "Z", "5": "S", "8": "B", "6": "G", "7": "T"}
    out = []
    for char, kind in zip(token, POSITIONS):
        if kind == "D":
            out.append(to_digit.get(char, char))
        elif kind == "L":
            out.append(to_letter.get(char, char))
        elif kind == "Z":
            out.append("Z" if char in "Z2" else char)
        else:
            out.append(char)
    fixed = "".join(out)
    return fixed if GSTIN.fullmatch(fixed) else None


def read_fields(lines: list[str], default_currency: str) -> dict:
    text = "\n".join(lines)
    fields: dict = {"lines": lines}
    merchant = next((line.strip() for line in lines if re.search(r"[A-Za-zऀ-ॿ]{3}", line) and not NOT_MERCHANT.search(line) and not MONEY.search(line)), None)
    fields["merchant"] = merchant
    gstin = None
    for line in lines:
        label = re.search(r"GST\s*(?:IN|NO\.?|NUMBER|REG(?:N|ISTRATION)?\.?(?:\s*NO\.?)?)\s*[:#-]?", line.upper())
        if label:
            rest = re.sub(r"[^0-9A-Z]", "", line.upper()[label.end():])
            gstin = gstin or fix_gstin(rest[:15])
    fields["gstin"] = gstin
    day = None
    for line in lines:
        for candidate in re.findall(r"\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}|\d{1,2}\s+[A-Za-z]{3,9}\.?\s+\d{2,4}", line):
            day = day or datakit.parse_date(candidate, True)
    fields["date"] = day
    currency = default_currency
    if re.search(r"S\$|\bSGD\b", text):
        currency = "SGD"
    elif re.search(r"\bRs\.?|₹|\bINR\b", text):
        currency = "INR"
    elif re.search(r"US\$|\bUSD\b", text):
        currency = "USD"
    fields["currency"] = currency
    total = None
    taxes = {"cgst": 0, "sgst": 0, "igst": 0}
    items = []
    for line in lines:
        amounts = MONEY.findall(line)
        if not amounts:
            continue
        last = datakit.parse_money(amounts[-1])
        tax = TAX_WORDS.search(line)
        if TOTAL_WORDS.search(line) and not re.search(r"sub\s*-?\s*total", line, re.IGNORECASE):
            total = last
        elif re.match(r"^\s*amount\b", line, re.IGNORECASE) and total is None:
            total = last
        elif tax:
            name = tax.group(1).upper()
            if name in ("CGST",):
                taxes["cgst"] += last
            elif name in ("SGST", "UTGST"):
                taxes["sgst"] += last
            else:
                taxes["igst"] += last
        elif not re.search(r"sub\s*-?\s*total|balance|change|tender|cash", line, re.IGNORECASE):
            items.append({"line": line, "minor": last})
    fields["total"] = total
    fields["taxes"] = taxes
    fields["items"] = items
    fields["card_slip"] = bool(CARD_WORDS.search(text)) and not items
    fields["adds_up"] = total is not None and bool(items) and sum(item["minor"] for item in items) + sum(taxes.values()) == total
    return fields


def read_receipt(job: tuple[str, str, str]) -> dict:
    """One receipt, read in its own process: upright first, then its fields."""
    path_text, lang, currency = job
    path = Path(path_text)
    from PIL import Image

    with tempfile.TemporaryDirectory() as scratch:
        text = pdf_text(path)
        if text:
            fields = read_fields([line for line in text.splitlines() if line.strip()], currency)
            fields.update(file=path.name, confidence=100.0, turned=0, source="the PDF's own text")
            return fields
        try:
            image = picture_of(path, Path(scratch))
        except Exception as error:  # noqa: BLE001 - a damaged picture is a receipt to ask about
            return {"file": path.name, "error": str(error)[:200], "total": None, "lines": [], "card_slip": False, "items": [], "taxes": {}, "confidence": 0.0}
        image = paper_of(image)
        if max(image.size) < 600:
            factor = 900 / max(image.size)
            image = image.resize((round(image.width * factor), round(image.height * factor)), Image.Resampling.LANCZOS)

        def attempt(picture, turn: int, lang_now: str, psm: str):
            lines, confidence = ocr(picture, lang_now, psm)
            fields = read_fields(lines, currency)
            score = (2 if fields["total"] is not None else 0) + (1 if fields["date"] else 0) + (1 if fields["adds_up"] else 0) + confidence / 100
            return {"score": score, "turn": turn, "lines": lines, "confidence": confidence, "fields": fields, "lang": lang_now}

        # Which way up: as it is, else the way Tesseract's orientation check says, else every way.
        best = attempt(image, 0, lang, "6")
        upright = image
        if best["fields"]["total"] is None and best["fields"]["date"] is None:
            turns = []
            try:
                import pytesseract

                osd = pytesseract.image_to_osd(image, config="--psm 0 -c min_characters_to_try=5")
                said = re.search(r"Rotate:\s*(\d+)", osd)
                rotate = int(said.group(1)) if said else 0
                if rotate:
                    turns.append(-rotate % 360)
            except Exception:  # noqa: BLE001 - too little text for OSD: try every way round
                pass
            for turn in dict.fromkeys(turns + [90, 270, 180]):
                turned = image.rotate(turn, expand=True, fillcolor="white")
                tried = attempt(turned, turn, "eng", "6")
                if tried["score"] > best["score"]:
                    best, upright = tried, turned
                if best["fields"]["total"] is not None and best["fields"]["date"] is not None:
                    break
            if best["lang"] != lang:
                again = attempt(upright, best["turn"], lang, "6")
                if again["score"] >= best["score"] - 0.5:
                    best = again
        # Items, taxes and total that agree are the proof a receipt was read right; until then,
        # read it again another way: English alone, a column of lines, sharper and larger.
        tries = [best]
        if not best["fields"]["adds_up"]:
            from PIL import ImageFilter, ImageOps

            sharp = ImageOps.autocontrast(upright.convert("L")).filter(ImageFilter.SHARPEN)
            larger = sharp.resize((round(sharp.width * 1.5), round(sharp.height * 1.5)), Image.Resampling.LANCZOS)
            for picture, lang_now, psm in ((upright, "eng", "6"), (upright, lang, "4"), (sharp, "eng", "6"), (larger, "eng", "4"), (larger, lang, "6")):
                tried = attempt(picture, best["turn"], lang_now, psm)
                tries.append(tried)
                if tried["fields"]["adds_up"]:
                    break
        chosen = next((t for t in tries if t["fields"]["adds_up"]), max(tries, key=lambda t: t["score"]))
        fields = chosen["fields"]
        # A merchant written in another script reads best with its own language loaded.
        if lang != "eng" and chosen["lang"] == "eng":
            named = next((t["fields"].get("merchant") for t in tries if t["lang"] == lang and t["fields"].get("merchant")), None)
            if named and re.search(r"[\u0900-\u097F]", named):
                fields["merchant"] = named
        if fields.get("gstin") or any(re.search(r"GST\s*IN", line, re.IGNORECASE) for line in fields["lines"]):
            try:
                fields["gstin"] = gstin_vote(upright, fields.get("gstin")) or fields.get("gstin")
            except Exception:  # noqa: BLE001 - the first reading stands
                pass
        fields.update(file=path.name, confidence=round(chosen["confidence"], 1), turned=chosen["turn"], source="the photo", passes=len(tries))
        return fields


def merchant_key(name: str | None) -> str:
    return re.sub(r"[^a-z0-9ऀ-ॿ]", "", (name or "").lower())


def category_of(fields: dict) -> str:
    words = " ".join([fields.get("merchant") or ""] + [item["line"] for item in fields.get("items", [])])
    item_words = " ".join(item["line"] for item in fields.get("items", []))
    for name, pattern in CATEGORY_WORDS:
        if pattern.search(item_words):
            return name
    for name, pattern in CATEGORY_WORDS:
        if pattern.search(words):
            return name
    return "Other"


def main() -> None:
    parser = argparse.ArgumentParser(description=(__doc__ or "Turns receipts into an expense report.").splitlines()[0])
    parser.add_argument("inputs", type=Path, nargs="+")
    parser.add_argument("--currency", default="INR", help="the report's currency, and a receipt's when it does not say")
    parser.add_argument("--rate", action="append", default=[], help="CODE=units of the report's currency per one, such as SGD=64.85")
    parser.add_argument("--rate-date")
    parser.add_argument("--rate-source")
    parser.add_argument("--title", default="Expense report")
    parser.add_argument("--lang", default="eng+hin")
    parser.add_argument("--out", type=Path, default=datakit.WORKSPACE / "out")
    parser.add_argument("--name", default="expenses")
    args = parser.parse_args()

    files = files_of(args.inputs)
    if not files:
        datakit.finish({"outcome": "refused", "error": "no receipt photos or PDFs found there"})
        return
    rates = {}
    for spec in args.rate:
        code, _, value = spec.partition("=")
        rates[code.strip().upper()] = Decimal(value.strip())
    threads = int(os.environ.get("SANDBOX_THREADS") or os.cpu_count() or 1)
    with ProcessPoolExecutor(max_workers=max(1, min(4, threads))) as pool:
        read = list(pool.map(read_receipt, [(str(path), args.lang, args.currency) for path in files]))

    counted, look, duplicates = [], [], []
    first_of: dict[tuple, dict] = {}
    for fields in read:
        if fields.get("error") or fields["total"] is None or (fields.get("confidence", 0) < 45 and not fields.get("adds_up")):
            look.append({"file": fields["file"], "why": "can't be read: the photo is too blurred or dark to read its total", "shows": " / ".join(fields.get("lines", [])[:3])[:160]})
            continue
        if fields["card_slip"]:
            look.append({"file": fields["file"], "why": f"a card slip with no items ({fields.get('merchant') or 'no merchant'}, {datakit.money_words(fields['total'], fields['currency'])}): what was it for?", "shows": " / ".join(fields["lines"][:4])[:160]})
            continue
        key = (merchant_key(fields.get("merchant")), fields.get("date"), fields["total"])
        if key in first_of:
            twin = first_of[key]
            duplicates.append({"file": fields["file"], "same_as": twin["file"]})
            continue
        first_of[key] = fields
        fields["category"] = category_of(fields)
        counted.append(fields)
    waiting_rate = []
    for fields in counted:
        currency = fields["currency"]
        if currency == args.currency:
            fields["rate"] = Decimal(1)
            fields["home"] = fields["total"]
        elif currency in rates:
            fields["rate"] = rates[currency]
            fields["home"] = int((Decimal(fields["total"]) * rates[currency]).quantize(Decimal(1), ROUND_HALF_UP))
        else:
            fields["rate"] = None
            fields["home"] = None
            waiting_rate.append(fields)
    for fields in waiting_rate:
        counted.remove(fields)
        look.append({"file": fields["file"], "why": f"in {fields['currency']}, and no rate was given for it: which day's rate should I use?", "shows": f"{fields.get('merchant')}, {datakit.money_words(fields['total'], fields['currency'])}"})
    counted.sort(key=lambda f: (str(f.get("date") or ""), f["file"]))

    stem = re.sub(r"[^\w.-]+", "-", args.name).strip("-") or "expenses"
    work = datakit.WORKSPACE / "work" / stem
    home = args.currency
    table_path = datakit.write_csv(
        work / "receipts.csv",
        ["file", "date", "category", "currency", "total", "total_home", "cgst", "sgst", "igst"],
        [[f["file"], f["date"].isoformat() if f["date"] else "", f["category"], f["currency"], datakit.minor_text(f["total"]), datakit.minor_text(f["home"]), datakit.minor_text(f["taxes"]["cgst"]), datakit.minor_text(f["taxes"]["sgst"]), datakit.minor_text(f["taxes"]["igst"])] for f in counted],
    )
    book = datakit.Book()
    book.sheet(
        "Receipts",
        ["File", "Merchant", "Date", "Category", "Currency", "Total", "Rate", f"Total ({home})", "GSTIN", "CGST", "SGST", "IGST or GST", "Items, taxes and total agree", "Read from"],
        [[f["file"], f.get("merchant"), f.get("date"), f["category"], f["currency"], f["total"], float(f["rate"]), f["home"], f.get("gstin") or "", f["taxes"]["cgst"], f["taxes"]["sgst"], f["taxes"]["igst"], "Yes" if f["adds_up"] else "No", f"{f['source']}{', turned upright' if f.get('turned') else ''}"] for f in counted],
        kinds=["text", "text", "date", "text", "text", "money", "text", "money", "text", "money", "money", "money", "text", "text"],
        total={0: "Total", 7: "sum", 9: "sum", 10: "sum", 11: "sum"},
        notes=[f"{len(read)} receipts in all: {len(counted)} here, {len(duplicates)} duplicates counted once, {len(look)} under Needs a look."],
    )
    by_category: dict[str, list] = defaultdict(lambda: [0, 0])
    for f in counted:
        by_category[f["category"]][0] += 1
        by_category[f["category"]][1] += f["home"]
    summary_rows = [[name, count, minor] for name, (count, minor) in sorted(by_category.items(), key=lambda pair: -pair[1][1])]
    summary = book.sheet("Summary", ["Category", "Receipts", f"Total ({home})"], summary_rows, kinds=["text", "count", "money"], total={0: "Total", 1: "sum", 2: "sum"})
    book.bar_chart(summary, "Spending by category", 1, [3], len(summary_rows), "E2", y_title=home)
    gst_rows = [[f["file"], f.get("merchant"), f.get("gstin") or "", f["currency"], f["taxes"]["cgst"], f["taxes"]["sgst"], f["taxes"]["igst"]] for f in counted if any(f["taxes"].values())]
    book.sheet("GST", ["File", "Merchant", "GSTIN", "Currency", "CGST", "SGST", "IGST or GST"], gst_rows, kinds=["text", "text", "text", "text", "money", "money", "money"], notes=["Tax in each receipt's own currency. Indian GST can be claimed only on receipts with a GSTIN."])
    book.sheet("Needs a look", ["File", "Why", "What it shows"], [[item["file"], item["why"], item["shows"]] for item in look] + [[d["file"], f"the same receipt as {d['same_as']}, counted once", ""] for d in duplicates], kinds=["text", "text", "text"], widths={1: 70, 2: 60})
    book.sheet("Exchange rate", ["Currency", f"{home} per unit", "Date", "Source"], [[code, float(value), args.rate_date or "", args.rate_source or ""] for code, value in rates.items()], kinds=["text", "text", "text", "text"])
    book_path = book.save(args.out / f"{stem}.xlsx")
    recalc = datakit.recalculate(book_path)

    grand = sum(f["home"] for f in counted)
    gst_total = {k: sum(f["taxes"][k] for f in counted if f["currency"] == home) for k in ("cgst", "sgst", "igst")}
    chart = datakit.chart_png(
        args.out / f"{stem}-by-category.png",
        [row[0] for row in summary_rows],
        {f"Total ({home})": [row[2] / 100 for row in summary_rows]},
        f"{args.title}: {datakit.money_words(grand, home)} over {len(counted)} receipts",
        home,
        subtitle=f"GST paid: CGST {datakit.money_words(gst_total['cgst'], home)}, SGST {datakit.money_words(gst_total['sgst'], home)}, IGST {datakit.money_words(gst_total['igst'], home)}",
    )
    report = write_report(args, counted, look, duplicates, rates, grand, gst_total, by_category, home, args.out / f"{stem}.pdf")

    results = datakit.Results(script=str(Path(__file__)), inputs=[str(p) for p in args.inputs])
    results.money("expenses-total", f"{args.title}: total", grand, home, table_path, "total_home")
    for key, label in (("cgst", "CGST"), ("sgst", "SGST"), ("igst", "IGST")):
        results.money(f"expenses-{key}", f"{label} on {home} receipts", gst_total[key], home, table_path, key, [{"column": "currency", "equals": home}])
    for name, (count, minor) in by_category.items():
        results.money(f"expenses-{re.sub(r'[^A-Za-z0-9]+', '-', name).lower()}", f"{name}: total", minor, home, table_path, "total_home", [{"column": "category", "equals": name}])
    results.save()

    says = [f"All {len(read)} receipts accounted for: {len(counted)} in the report, totalling {datakit.money_words(grand, home)}."]
    if duplicates:
        says.append("; ".join(f"{Path(d['file']).stem} is the same receipt as {Path(d['same_as']).stem}" for d in duplicates) + ", so each is counted once.")
    for code, value in rates.items():
        says.append(f"{code} receipts are converted at {value} {home} per {code}{' on ' + args.rate_date if args.rate_date else ''}{' (' + args.rate_source + ')' if args.rate_source else ''}.")
    says.append(f"GST: CGST {datakit.money_words(gst_total['cgst'], home)}, SGST {datakit.money_words(gst_total['sgst'], home)} and IGST {datakit.money_words(gst_total['igst'], home)}, on the GST sheet with each GSTIN.")
    if look:
        says.append(f"{len(look)} need you: " + "; ".join(f"{Path(item['file']).stem} {item['why']}" for item in look))
    datakit.finish(
        {
            "outcome": "ok",
            "receipts": len(read),
            "counted": len(counted),
            "duplicates": duplicates,
            "needs_a_look": look,
            "total": datakit.minor_text(grand),
            "currency": home,
            "gst": {k: datakit.minor_text(v) for k, v in gst_total.items()},
            "not_adding_up": [f["file"] for f in counted if not f["adds_up"]],
            "turned_upright": [f["file"] for f in counted if f.get("turned")],
            "recalc": recalc.get("status") or recalc.get("outcome"),
            "files": [str(chart), str(book_path), str(report)],
            "results": str(datakit.RESULTS),
            "says": says,
        }
    )


def write_report(args, counted, look, duplicates, rates, grand, gst_total, by_category, home, target: Path) -> Path:
    from sandbox_tools.render import html_to_pdf

    rows = "".join(
        f"<tr><td>{html.escape(f['date'].isoformat() if f['date'] else '')}</td><td>{html.escape(f.get('merchant') or '')}</td><td>{html.escape(f['category'])}</td>"
        f"<td class=n>{html.escape(datakit.money_words(f['total'], f['currency']))}</td><td class=n>{html.escape(datakit.money_words(f['home'], home))}</td>"
        f"<td>{html.escape(f.get('gstin') or '')}</td><td>{html.escape(f['file'])}</td></tr>"
        for f in counted
    )
    categories = "".join(f"<tr><td>{html.escape(name)}</td><td class=n>{count}</td><td class=n>{html.escape(datakit.money_words(minor, home))}</td></tr>" for name, (count, minor) in sorted(by_category.items(), key=lambda pair: -pair[1][1]))
    asks = "".join(f"<li><b>{html.escape(item['file'])}</b>: {html.escape(item['why'])}</li>" for item in look) + "".join(f"<li><b>{html.escape(d['file'])}</b>: the same receipt as {html.escape(d['same_as'])}, counted once</li>" for d in duplicates)
    rate_lines = "".join(f"<p>{html.escape(code)} at {value} {home} per {code}{' on ' + html.escape(args.rate_date) if args.rate_date else ''}{' (' + html.escape(args.rate_source) + ')' if args.rate_source else ''}.</p>" for code, value in rates.items())
    style = (
        "@page{size:A4;margin:1.6cm}body{font-family:'Liberation Sans','Noto Sans','Noto Sans Devanagari',sans-serif;font-size:9pt;color:#111}"
        "h1{font-size:16pt;margin:0 0 4pt}h2{font-size:11pt;color:#1F3864;margin:14pt 0 4pt}table{border-collapse:collapse;width:100%}"
        "th{background:#1F3864;color:#fff;text-align:left;padding:3px 5px}td{border-bottom:1px solid #ddd;padding:2px 5px}td.n{text-align:right}"
        ".big{font-size:13pt;font-weight:bold}"
    )
    markup = (
        f"<!doctype html><html><head><meta charset='utf-8'><style>{style}</style></head><body>"
        f"<h1>{html.escape(args.title)}</h1><p class=big>{html.escape(datakit.money_words(grand, home))} over {len(counted)} receipts</p>"
        f"<p>GST paid: CGST {html.escape(datakit.money_words(gst_total['cgst'], home))}, SGST {html.escape(datakit.money_words(gst_total['sgst'], home))}, IGST {html.escape(datakit.money_words(gst_total['igst'], home))}.</p>{rate_lines}"
        f"<h2>By category</h2><table><tr><th>Category</th><th>Receipts</th><th>Total</th></tr>{categories}</table>"
        f"<h2>Receipts</h2><table><tr><th>Date</th><th>Merchant</th><th>Category</th><th>Total</th><th>In {home}</th><th>GSTIN</th><th>File</th></tr>{rows}</table>"
        f"{'<h2>Needs a look</h2><ul>' + asks + '</ul>' if asks else ''}"
        "</body></html>"
    )
    target.parent.mkdir(parents=True, exist_ok=True)
    html_to_pdf(markup, target.parent, target)
    return target


if __name__ == "__main__":
    main()
