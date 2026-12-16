---
description: "Use for receipts and expense reports: a pile of receipt photos or PDFs (sideways, in Hindi, in another currency) into one report with GST, CGST, SGST and IGST shown separately, duplicates counted once, and the receipts that cannot be read asked about together. Makes a workbook and a PDF report."
---

# Receipts into an expense report

```bash
python ~/.agents/skills/expense/scripts/receipts.py /workspace/in/receipts [more files or folders] \
    [--currency INR] [--rate SGD=64.85 --rate-date 2026-11-06 --rate-source FEDAI] \
    [--title "November trip"] [--lang eng+hin] [--name expenses]
```

- **Every receipt is read**, photos (JPEG, PNG, HEIC) and PDFs: a sideways or upside-down photo is turned upright, a PDF with a text layer is read from it, and Tesseract reads English and Hindi by default (`--lang` takes any installed language: `ben`, `guj`, `kan`, `mal`, `mar`, `ori`, `pan`, `tam`, `tel`).
- **Each is checked**: its items, taxes and total must agree (`not_adding_up` lists those that do not, which you should open with `read_file` and look at). Its merchant, date, total, GSTIN and CGST, SGST, IGST or GST are read off.
- **Duplicates** (the same merchant, date and total, even photographed at another angle) are counted once and named.
- **Never guessed**: a receipt that cannot be read, a card slip with no items, and a foreign receipt with no rate given are listed under `needs_a_look`. Ask about all of them in one message.
- **Other currencies**: give the rate with `--rate`, and its date and source, which go in the report. Get a rate from a page they named with `bring_page_file`, or ask them; never make one up.

## What it writes

- `<name>.xlsx`: Receipts (every counted receipt, totals in its own currency and in the report's), Summary by category with a native chart, GST (with each GSTIN), Needs a look, and Exchange rate.
- `<name>.pdf`: the report to submit: totals, GST, by category, every receipt, and what needs a look.
- `<name>-by-category.png`: a picture of the totals, to send first.
- `/workspace/results.json`: the total, CGST, SGST and IGST, and each category, worked out from `/workspace/work/<name>/receipts.csv`. Run `check_results`.

## The reply

Build it from `says`: all of them accounted for, the duplicates, the rate used and its source, the GST, then the ones that need them, in one message. A GSTIN that matters for a claim should be checked against the photo: OCR can swap O, Q and D.
