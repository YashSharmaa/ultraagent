"""Cleans a messy transactions export and totals spending by month, every row accounted for.

    python ~/.agents/skills/data/scripts/clean.py /workspace/in/<file>.csv [--currency INR]
        [--out /workspace/out] [--name <stem>] [--dayfirst | --monthfirst]
        [--date COL] [--description COL] [--amount COL] [--debit COL] [--credit COL] [--reference COL]

What it does, and says it did:
- reads the file as it is (its encoding found, mangled characters such as "â‚¹" put right), skips
  the title block above the header, and takes out a header repeated mid-file and a totals row;
- reads every amount exactly (`2,015.10 Dr` is a charge, `Cr` a refund) and every date by one
  rule for the whole column (day first when a date such as 13/04/2026 shows it);
- removes exact duplicate rows and lists each with the line it copies; keeps near-duplicates
  (same day, merchant and amount, another reference) and flags them;
- checks the file's own totals row against the rows it kept;
- writes a cleaned CSV, a workbook (Cleaned, By month with a native chart, What I changed) and a
  chart picture, and the money figures to /workspace/results.json for check_results, with two
  checks our own code works out again: every row read is kept or listed as removed, by its line
  (`rows`), and the kept rows come to the total the file itself states on its totals row
  (`total`, for a text export with one amount there). A figure from a table that fails either is
  held.

Rows in equal rows out: kept plus removed is every data row, and each removed row is listed.
It prints one JSON object: what it read, what it changed, the months, the files, and `says`,
plain sentences to build the reply from.
"""

from __future__ import annotations

import argparse
import re
import sys
from collections import defaultdict
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import datakit  # noqa: E402

PAYMENT_WORDS = re.compile(r"payment received|thank you|autopay|auto debit|bill ?pay|neft|imps|rtgs|upi|transfer", re.IGNORECASE)


def merchant_key(description: str) -> str:
    """A description folded for matching: lower case, codes and numbers after `*` or `#` gone."""
    text = description.lower()
    text = re.sub(r"[*#].*$", "", text)
    text = re.sub(r"\b\d{4,}\b", "", text)
    text = re.sub(r"[^\w\s&]", " ", text)
    return re.sub(r"\s+", " ", text).strip() or description.lower().strip()


def guess_currency(table: datakit.Table) -> str | None:
    words = " ".join(table.title_lines + table.header + [" ".join(row.cells) for row in table.rows[:50]])
    if re.search(r"₹|\bRs\.?|\bINR\b", words):
        return "INR"
    if re.search(r"S\$|\bSGD\b", words):
        return "SGD"
    if re.search(r"A\$|\bAUD\b", words):
        return "AUD"
    if re.search(r"£|\bGBP\b", words):
        return "GBP"
    if re.search(r"€|\bEUR\b", words):
        return "EUR"
    if re.search(r"\$|\bUSD\b", words):
        return "USD"
    return None


def main() -> None:
    parser = argparse.ArgumentParser(description=(__doc__ or "Cleans a messy transactions export.").splitlines()[0])
    parser.add_argument("input", type=Path)
    parser.add_argument("--out", type=Path, default=datakit.WORKSPACE / "out")
    parser.add_argument("--name")
    parser.add_argument("--currency")
    order = parser.add_mutually_exclusive_group()
    order.add_argument("--dayfirst", action="store_true")
    order.add_argument("--monthfirst", action="store_true")
    for role in ("date", "description", "amount", "debit", "credit", "reference", "drcr"):
        parser.add_argument(f"--{role}")
    args = parser.parse_args()

    if not args.input.is_file():
        datakit.finish({"outcome": "refused", "error": f"no such file: {args.input}"})
        return
    try:
        table = datakit.read_table(args.input)
    except ValueError as error:
        datakit.finish({"outcome": "unreadable", "error": str(error)})
        return
    header = table.header
    date_i = datakit.find_column(header, "date", args.date)
    desc_i = datakit.find_column(header, "description", args.description)
    ref_i = datakit.find_column(header, "reference", args.reference)
    drcr_i = datakit.find_column(header, "drcr", args.drcr)
    debit_i = datakit.find_column(header, "debit", args.debit)
    credit_i = datakit.find_column(header, "credit", args.credit)
    amount_i = datakit.find_column(header, "amount", args.amount, avoid=tuple(i for i in (debit_i, credit_i, drcr_i) if i is not None))
    if amount_i is None and (debit_i is None or credit_i is None):
        amount_i = None
    if date_i is None or (amount_i is None and debit_i is None):
        datakit.finish({"outcome": "unreadable", "error": "could not tell which column is the date and which the amount: name them with --date and --amount", "columns": header})
        return
    currency = args.currency or guess_currency(table)
    rule = datakit.date_order(table.values(date_i), default_dayfirst=not args.monthfirst)
    if args.dayfirst or args.monthfirst:
        rule = datakit.DateOrder(args.dayfirst, f"{'day' if args.dayfirst else 'month'} first, as asked", rule.ambiguous, rule.example)

    removed: list[dict] = []
    seen: dict[tuple, int] = {}
    kept: list[dict] = []
    for row in table.rows:
        cells = row.cells
        written = tuple(cells)
        if written in seen:
            removed.append({"line": row.line, "why": f"an exact copy of line {seen[written]}"})
            continue
        seen[written] = row.line
        day = datakit.parse_date(cells[date_i], rule.dayfirst)
        if amount_i is not None and drcr_i is not None:
            minor = datakit.signed_amount(cells[amount_i], cells[drcr_i])
        elif amount_i is not None:
            minor = datakit.parse_money(cells[amount_i])
        else:
            out = datakit.parse_money(cells[debit_i]) if debit_i is not None and cells[debit_i].strip() else 0
            into = datakit.parse_money(cells[credit_i]) if credit_i is not None and cells[credit_i].strip() else 0
            minor = None if out is None or into is None else abs(into) - abs(out)
        if day is None or minor is None:
            removed.append({"line": row.line, "why": "its date or amount could not be read", "cells": cells})
            continue
        description = cells[desc_i] if desc_i is not None else ""
        kept.append(
            {
                "line": row.line,
                "date": day,
                "description": description,
                "merchant": merchant_key(description),
                "reference": cells[ref_i] if ref_i is not None else "",
                "written": cells[amount_i] if amount_i is not None else " / ".join(cells[i] for i in (debit_i, credit_i) if i is not None),
                "minor": minor,
                "flag": "",
            }
        )

    # Near-duplicates: the same day, merchant and amount with another reference. Kept, and flagged.
    first_of: dict[tuple, dict] = {}
    near = []
    for item in kept:
        twin_key = (item["date"], item["merchant"], item["minor"])
        twin = first_of.get(twin_key)
        if twin is None:
            first_of[twin_key] = item
            continue
        if ref_i is not None and item["reference"] != twin["reference"]:
            item["flag"] = f"looks like line {twin['line']} (same day, merchant and amount) but has its own reference, so it is kept"
            near.append({"line": item["line"], "like": twin["line"]})

    # A credit is a refund when the same merchant was also charged; other credits are money in.
    charged = {item["merchant"] for item in kept if item["minor"] < 0}
    for item in kept:
        if item["minor"] > 0:
            item["kind"] = "Refund" if item["merchant"] in charged and not PAYMENT_WORDS.search(item["description"]) else "Money in"
        else:
            item["kind"] = "Spend"

    months: dict[str, dict] = defaultdict(lambda: {"spend": 0, "refunds": 0, "rows": 0, "refund_rows": 0})
    for item in kept:
        month = item["date"].strftime("%Y-%m")
        bucket = months[month]
        bucket["rows"] += 1
        if item["kind"] == "Spend":
            bucket["spend"] += -item["minor"]
        elif item["kind"] == "Refund":
            bucket["refunds"] += item["minor"]
            bucket["refund_rows"] += 1
    ordered = sorted(months)
    net = {month: months[month]["spend"] - months[month]["refunds"] for month in ordered}

    # The file's own totals row, checked against every row kept: a total is its column's sum.
    totals_check = None
    for line in table.not_data:
        if line["why"] != "a totals row":
            continue
        written = [str(cell) for cell in line.get("cells", [])[1:] if datakit.parse_money(cell) is not None]
        if not written:
            continue
        stated = datakit.parse_money(written[0])
        ours = sum(-item["minor"] for item in kept)
        totals_check = {"line": line["line"], "stated": datakit.minor_text(abs(stated)), "ours": datakit.minor_text(abs(ours)), "stated_minor": abs(stated), "ours_minor": abs(ours), "matches": abs(stated) == abs(ours), "written": written[0], "amounts": len(written)}

    stem = args.name or re.sub(r"[^\w.-]+", "-", args.input.stem).strip("-") + "-cleaned"
    work = datakit.WORKSPACE / "work" / stem
    out = args.out
    money_label = f"Amount ({currency})" if currency else "Amount"
    cleaned_rows = [
        [
            item["date"].isoformat(),
            item["description"],
            item["reference"],
            datakit.minor_text(item["minor"]),
            item["kind"],
            item["date"].strftime("%Y-%m"),
            item["flag"],
            item["line"],
        ]
        for item in kept
    ]
    cleaned_header = ["Date", "Description", "Reference", money_label, "Type", "Month", "Flag", "Line in your file"]
    cleaned_csv = datakit.write_csv(out / f"{stem}.csv", cleaned_header, cleaned_rows)
    # The recompute's own table: one row per kept row, spending positive and refunds negative, with
    # each row's signed amount and its line in their file for the checks.
    table_rows = [[item["date"].strftime("%Y-%m"), item["kind"], datakit.minor_text(-item["minor"] if item["kind"] != "Money in" else 0), datakit.minor_text(item["minor"]), item["line"]] for item in kept]
    work_table = datakit.write_csv(work / "by-row.csv", ["month", "type", "net_spend", "amount", "line"], table_rows)
    # Every data row read, and every one removed with why: rows in equal rows out, by line.
    read_csv = datakit.write_csv(work / "read.csv", ["line"], [[row.line] for row in table.rows])
    removed_table = datakit.write_csv(work / "removed.csv", ["line", "why"], [[item["line"], item["why"]] for item in removed])

    book = datakit.Book()
    book.sheet(
        "Cleaned",
        cleaned_header,
        [[item["date"], item["description"], item["reference"], item["minor"], item["kind"], item["date"].strftime("%Y-%m"), item["flag"], item["line"]] for item in kept],
        kinds=["date", "text", "text", "money", "text", "text", "text", "count"],
        notes=[f"Every row of {args.input.name} that is not a duplicate, in its own order. Money out is negative."],
    )
    month_rows = [[month, months[month]["spend"], months[month]["refunds"], net[month], months[month]["rows"]] for month in ordered]
    by_month = book.sheet(
        "By month",
        ["Month", f"Spending ({currency or 'amount'})", "Refunds", "Net spending", "Rows"],
        month_rows,
        kinds=["text", "money", "money", "money", "count"],
        total={0: "Total", 1: "sum", 2: "sum", 3: "sum", 4: "sum"},
        notes=["Net spending is spending less refunds from the same merchants. Other money in is not netted."],
    )
    book.bar_chart(by_month, "Net spending by month", 1, [4], len(month_rows), "H2", y_title=currency or "", x_title="Month")
    changes = [
        ["Rows read (not counting the header, title or totals lines)", len(table.rows)],
        ["Rows kept", len(kept)],
        ["Exact duplicates removed", sum(1 for item in removed if item["why"].startswith("an exact copy"))],
        ["Rows whose date or amount could not be read", sum(1 for item in removed if item["why"].startswith("its date"))],
        ["Near-duplicates kept and flagged", len(near)],
        ["Title lines above the header skipped", len(table.title_lines)],
        ["Repeated header rows removed", sum(1 for line in table.not_data if line["why"] == "a repeated header row")],
        ["Totals rows removed", sum(1 for line in table.not_data if line["why"] == "a totals row")],
        ["Empty columns removed", table.empty_columns],
        ["Characters put right (a mangled ₹ or é)", table.mangled_fixed],
    ]
    detail = [[item["line"], item["why"]] for item in removed] + [[line["line"], line["why"]] for line in table.not_data] + [[item["line"], f"kept: looks like line {item['like']}, another reference"] for item in near]
    notes = [
        f"The file was read as {table.encoding}.",
        f"Dates were read {rule.reason}.",
    ]
    if totals_check:
        notes.append(f"The file's own total on line {totals_check['line']} is {totals_check['stated']}; the kept rows come to {totals_check['ours']}: {'they match' if totals_check['matches'] else 'they differ'}.")
    what = book.sheet("What I changed", ["Change", "Count"], changes, kinds=["text", "count"], notes=notes)
    start = len(changes) + 3 + len(notes) + 2
    from openpyxl.styles import Font

    for column, title in enumerate(("Line in your file", "What happened to it"), start=1):
        what.cell(row=start, column=column, value=title).font = Font(name=datakit.FONT, bold=True)
    for offset, (line, why) in enumerate(sorted(detail), start=1):
        what.cell(row=start + offset, column=1, value=line)
        cell = what.cell(row=start + offset, column=2, value=why)
        cell.data_type = "s"
    book_path = book.save(out / f"{stem}.xlsx")
    recalc = datakit.recalculate(book_path)

    peak = max(ordered, key=lambda month: net[month]) if ordered else None
    chart = datakit.chart_png(
        out / f"{stem}-by-month.png",
        [datakit.month_words(month) for month in ordered],
        {"Net spending": [net[month] / 100 for month in ordered]},
        f"Spending peaked in {datakit.month_words(peak, long=True)} at {datakit.money_words(net[peak], currency)}" if peak else "Spending by month",
        f"Net spending ({currency})" if currency else "Net spending",
        subtitle=f"{len(kept):,} rows; refunds from the same merchant netted; {len(removed)} rows removed (listed in the workbook)",
    )

    results = datakit.Results(script=str(Path(__file__)), inputs=[str(args.input)])
    for month in ordered:
        results.money(f"net-spend-{month}", f"Net spending in {month}", net[month], currency or "XXX", work_table, "net_spend", [{"column": "month", "equals": month}])
    results.check_rows(read_csv, work_table, removed_table, line="line")
    # The file's own total, where our code can find it written in the file: a text export, with one
    # amount on its totals row and one amount column, so the total is that column's sum.
    if totals_check and totals_check["amounts"] == 1 and amount_i is not None and args.input.suffix.lower() in {".csv", ".tsv", ".txt"}:
        results.check_total(work_table, "amount", datakit.stated(totals_check["written"], args.input))
    results.save()

    duplicates = sum(1 for item in removed if item["why"].startswith("an exact copy"))
    says = [
        f"Read {len(table.rows):,} rows from {ordered[0]} to {ordered[-1]}; kept {len(kept):,} and removed {len(removed)} (each listed on the What I changed sheet)." if ordered else "No rows could be read.",
        f"Removed {duplicates} exact duplicate rows; {len(near)} near-duplicates (same day, merchant and amount, another reference) are kept and flagged." if duplicates or near else "No duplicate rows.",
        f"Dates were read {rule.reason}.",
    ]
    if table.mangled_fixed:
        says.append(f"The file was saved as {table.encoding}; {table.mangled_fixed} mangled character{'s' if table.mangled_fixed != 1 else ''} (such as the ₹ sign) put right.")
    if totals_check:
        stated = datakit.money_words(totals_check["stated_minor"], currency)
        ours = datakit.money_words(totals_check["ours_minor"], currency)
        says.append(f"The file's own total ({stated}) {'matches' if totals_check['matches'] else 'does not match'} the rows kept ({ours}).")
    says.append("Net spending by month: " + ", ".join(f"{month} {datakit.money_words(net[month], currency)}" for month in ordered) + ".")
    datakit.finish(
        {
            "outcome": "ok",
            "rows_read": len(table.rows),
            "rows_kept": len(kept),
            "rows_removed": len(removed),
            "removed": removed[:40],
            "near_duplicates": near,
            "not_data": table.not_data,
            "encoding": table.encoding,
            "header_line": table.header_line,
            "title_lines": len(table.title_lines),
            "dates": rule.reason,
            "currency": currency,
            "months": [{"month": month, "spend": datakit.minor_text(months[month]["spend"]), "refunds": datakit.minor_text(months[month]["refunds"]), "net": datakit.minor_text(net[month])} for month in ordered],
            "totals_check": totals_check,
            "recalc": recalc.get("status") or recalc.get("outcome"),
            "files": [str(chart), str(book_path), str(cleaned_csv)],
            "results": str(datakit.RESULTS),
            "says": says,
        }
    )


if __name__ == "__main__":
    main()
