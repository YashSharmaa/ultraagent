"""Reviews bank statements at the depth an accountant would, every row kept and accounted for.

    python ~/.agents/skills/bank/scripts/review.py /workspace/in/<statement>.csv [more statements: .csv, .xlsx or .pdf]
        [--invoice /workspace/in/<invoice>.pdf ...] [--currency USD] [--out /workspace/out] [--name bank-review]
        [--dayfirst | --monthfirst]

What it finds, each tied to the rows it came from, ranked by what to check first:
- a payee whose name is one or two letters off a known one (an invoice's supplier, or a payee
  paid before): the classic invoice-fraud pattern, checked against the invoices given;
- a large payment to a payee not seen before in these statements, and whether it was on a weekend;
- the same payee charged the same amount twice within 3 days;
- a subscription whose price changed, and a payee whose charge jumped well above its usual;
- whether each statement's balance runs row to row (a break means a missing or changed row).

Subscriptions are payees charged a repeated, fixed amount in at least two months (rent, payroll,
loans, taxes and transfers are not subscriptions), totalled by month to the cent, with and without
any duplicate charge. Findings are leads to verify, not proof of fraud, and it says so.

It writes a styled workbook with four tabs (Transactions, Monthly summary, Subscriptions, Findings;
the summary and subscriptions are live formulas over Transactions, recalculated, with a native
chart), a chart picture, work tables, and the money figures to /workspace/results.json for
check_results, with a balance check for each statement that prints balances: our own code runs the
balance through the work table its figures come from, from the statement's opening balance to its
closing one where it states them, and holds every figure if a row was dropped or misread. It
prints one JSON object whose `says` lines are the reply's facts, in order.
"""

from __future__ import annotations

import argparse
import json
import re
import statistics
import sys
from collections import defaultdict
from datetime import date
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "data" / "scripts"))
import datakit  # noqa: E402

NOT_SUBSCRIPTIONS = re.compile(r"\brent\b|lease|payroll|salary|wages|\bloan\b|\bemi\b|mortgage|\btax\b|gst|transfer|neft|imps|rtgs|\bupi\b|insurance premium|atm|cash", re.IGNORECASE)
CATEGORIES = [
    ("Payroll", re.compile(r"payroll|salary|wages", re.IGNORECASE)),
    ("Rent", re.compile(r"\brent\b|lease", re.IGNORECASE)),
    ("Software", re.compile(r"google workspace|g ?suite|microsoft|office 365|adobe|figma|notion|slack|github|gitlab|atlassian|jira|zoom|dropbox|canva|\baws\b|amazon web services|azure|google cloud|openai|anthropic|heroku|vercel|digitalocean|cloudflare|shopify|hubspot|salesforce|zendesk|intercom|mailchimp|twilio|software|saas", re.IGNORECASE)),
    ("Travel", re.compile(r"airline|airways|\bdelta\b|united air|indigo|air india|vistara|\buber\b|\bola\b|lyft|taxi|marriott|hilton|hyatt|hotel|airbnb|irctc|railway", re.IGNORECASE)),
    ("Meals", re.compile(r"lunch|dinner|restaurant|caf[eé]|coffee|starbucks|swiggy|zomato|\bfood\b", re.IGNORECASE)),
    ("Shipping", re.compile(r"fedex|\bdhl\b|\bups\b|usps|blue ?dart|delhivery|courier|shiprocket", re.IGNORECASE)),
    ("Office", re.compile(r"staples|office supplies|stationery|amazon", re.IGNORECASE)),
    ("Fuel", re.compile(r"\bshell\b|petrol|\bfuel\b|iocl|indian oil|bharat petroleum|hpcl|chevron|exxon", re.IGNORECASE)),
    ("Contractors", re.compile(r"consult|design studio|freelanc|contractor|agency|\bstudio\b", re.IGNORECASE)),
    ("Transfers", re.compile(r"transfer|neft|imps|rtgs|\bupi\b", re.IGNORECASE)),
]
LEADING = re.compile(r"^(?:transfer|payment|paid|pmt|pos|upi|neft|imps|rtgs|ach|direct debit|dd|card purchase|card)\s*(?:to|-|/|:)?\s+", re.IGNORECASE)
WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]


def payee_of(description: str) -> str:
    text = LEADING.sub("", description.strip())
    text = re.sub(r"[*#].*$", "", text)
    text = re.sub(r"\b(?:ref|txn|utr)\b.*$", "", text, flags=re.IGNORECASE)
    text = re.sub(r"\b\d{5,}\b", "", text)
    return re.sub(r"\s+", " ", text).strip(" -/") or description.strip()


def key_of(payee: str) -> str:
    return re.sub(r"[^a-z0-9 ]", "", payee.lower()).strip()


def distance(a: str, b: str) -> int:
    """Damerau-Levenshtein: a swapped pair of letters counts once."""
    rows = [[0] * (len(b) + 1) for _ in range(len(a) + 1)]
    for i in range(len(a) + 1):
        rows[i][0] = i
    for j in range(len(b) + 1):
        rows[0][j] = j
    for i in range(1, len(a) + 1):
        for j in range(1, len(b) + 1):
            cost = 0 if a[i - 1] == b[j - 1] else 1
            rows[i][j] = min(rows[i - 1][j] + 1, rows[i][j - 1] + 1, rows[i - 1][j - 1] + cost)
            if i > 1 and j > 1 and a[i - 1] == b[j - 2] and a[i - 2] == b[j - 1]:
                rows[i][j] = min(rows[i][j], rows[i - 2][j - 2] + 1)
    return rows[len(a)][len(b)]


def category_of(description: str, minor: int) -> str:
    if minor > 0:
        return "Income"
    for name, pattern in CATEGORIES:
        if pattern.search(description):
            return name
    return "Other"


# ---------------------------------------------------------------------------------------------
# Reading statements


def rows_of_table(path: Path, args, removed: list[dict]) -> tuple[list[dict], str | None]:
    table = datakit.read_table(path)
    header = table.header
    date_i = datakit.find_column(header, "date")
    desc_i = datakit.find_column(header, "description")
    drcr_i = datakit.find_column(header, "drcr")
    debit_i = datakit.find_column(header, "debit")
    credit_i = datakit.find_column(header, "credit")
    balance_i = datakit.find_column(header, "balance")
    amount_i = datakit.find_column(header, "amount", avoid=tuple(i for i in (debit_i, credit_i, balance_i, drcr_i) if i is not None))
    if date_i is None or (amount_i is None and debit_i is None):
        raise ValueError(f"{path.name}: could not tell which column is the date and which the amount ({', '.join(header)})")
    currency = None
    for name in header:
        match = re.search(r"\b(usd|inr|sgd|aud|gbp|eur)\b|_(usd|inr|sgd|aud|gbp|eur)\b|\((usd|inr|sgd|aud|gbp|eur)\)", name, re.IGNORECASE)
        if match:
            currency = next(group for group in match.groups() if group).upper()
    rule = datakit.date_order(table.values(date_i), default_dayfirst=not args.monthfirst)
    for line in table.not_data:
        removed.append({"source": path.name, "where": f"line {line['line']}", "why": line["why"], **({"cells": line["cells"]} if "cells" in line else {})})
    # Each row's own line as the file has it, so a finding or a subscription can be checked
    # against the statement itself by a reader that is not this script.
    raw_lines = [] if path.suffix.lower() in {".xlsx", ".xlsm"} else datakit.read_text(path)[0].splitlines()
    out = []
    for row in table.rows:
        cells = row.cells
        day = datakit.parse_date(cells[date_i], rule.dayfirst)
        if amount_i is not None and drcr_i is not None:
            minor = datakit.signed_amount(cells[amount_i], cells[drcr_i])
        elif amount_i is not None:
            minor = datakit.parse_money(cells[amount_i])
        else:
            debit = datakit.parse_money(cells[debit_i]) if cells[debit_i].strip() else 0
            credit = datakit.parse_money(cells[credit_i]) if credit_i is not None and cells[credit_i].strip() else 0
            minor = None if debit is None or credit is None else abs(credit) - abs(debit)
        balance = datakit.parse_money(cells[balance_i]) if balance_i is not None and cells[balance_i].strip() else None
        if day is None or minor is None:
            removed.append({"source": path.name, "where": f"line {row.line}", "why": "its date or amount could not be read", "cells": cells})
            continue
        text = raw_lines[row.line - 1] if 0 < row.line <= len(raw_lines) else ",".join(cell for cell in cells if cell.strip())
        out.append({"date": day, "description": cells[desc_i] if desc_i is not None else "", "minor": minor, "balance": balance, "source": path.name, "where": f"line {row.line}", "order": len(out), "text": text[:300]})
    return out, currency


_PDF_LINE = re.compile(
    r"^(?P<date>\d{4}-\d{2}-\d{2}|\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}|\d{1,2}\s+[A-Za-z]{3,9}\.?\s+\d{2,4})\s+(?P<text>.+?)\s+"
    r"(?P<amount>[-(]?[^\s\d(]{0,3}\s?[\d,]+\.\d{2}\)?(?:\s?(?:Dr|Cr|DR|CR))?)\s+(?P<balance>[-(]?[^\s\d(]{0,3}\s?[\d,]+\.\d{2}\)?(?:\s?(?:Dr|Cr|DR|CR))?)$"
)


def rows_of_pdf(path: Path, args, removed: list[dict]) -> tuple[list[dict], str | None]:
    """A text statement: one transaction per line, `date description amount balance`. Opening and
    closing balance lines and page furniture are listed as not transactions, never dropped quietly."""
    import pdfplumber

    out = []
    currency = None
    with pdfplumber.open(path) as pdf:
        for number, page in enumerate(pdf.pages, start=1):
            for line in (page.extract_text() or "").splitlines():
                text = line.strip()
                if not text:
                    continue
                found = re.search(r"\b(USD|INR|SGD|AUD|GBP|EUR)\b", text)
                if found and currency is None:
                    currency = found.group(1)
                match = _PDF_LINE.match(text)
                if not match:
                    if re.match(r"^\s*(?:opening|closing)\s+balance", text, re.IGNORECASE):
                        removed.append({"source": path.name, "where": f"page {number}", "why": "a balance line, not a transaction", "cells": [text]})
                    elif re.match(r"^(?:\d{4}-\d{2}-\d{2}|\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4})\b", text):
                        removed.append({"source": path.name, "where": f"page {number}", "why": "a dated line whose amount could not be read", "cells": [text]})
                    continue
                if re.match(r"^\s*(?:opening|closing)\s+balance", match.group("text"), re.IGNORECASE):
                    removed.append({"source": path.name, "where": f"page {number}", "why": "a balance line, not a transaction", "cells": [text]})
                    continue
                day = datakit.parse_date(match.group("date"), not args.monthfirst)
                minor = datakit.parse_money(match.group("amount"))
                balance = datakit.parse_money(match.group("balance"))
                if day is None or minor is None:
                    removed.append({"source": path.name, "where": f"page {number}", "why": "its date or amount could not be read", "cells": [text]})
                    continue
                out.append({"date": day, "description": match.group("text").strip(), "minor": minor, "balance": balance, "source": path.name, "where": f"page {number}", "order": len(out), "text": text[:300]})
    return out, currency


def invoices_of(paths: list[Path]) -> list[dict]:
    """What each invoice says of itself: its number, and its text for finding the payee it names."""
    import pdfplumber

    found = []
    for path in paths:
        try:
            if path.suffix.lower() == ".pdf":
                with pdfplumber.open(path) as pdf:
                    text = "\n".join(page.extract_text() or "" for page in pdf.pages)
            else:
                text, _, _ = datakit.read_text(path)
        except Exception as error:  # noqa: BLE001 - an unreadable invoice is said, not fatal
            found.append({"file": path.name, "number": None, "text": "", "error": str(error)[:200]})
            continue
        number = re.search(r"invoice\s*(?:no\.?|number|#)?\s*[:#]?\s*([A-Z0-9][A-Z0-9/-]*\d)", text, re.IGNORECASE)
        first_line = next((line.strip() for line in text.splitlines() if line.strip()), "")
        found.append({"file": path.name, "number": number.group(1) if number else None, "text": text, "first_line": first_line})
    return found


# ---------------------------------------------------------------------------------------------


def main() -> None:
    parser = argparse.ArgumentParser(description=(__doc__ or "Reviews bank statements.").splitlines()[0])
    parser.add_argument("statements", type=Path, nargs="+")
    parser.add_argument("--invoice", type=Path, action="append", default=[])
    parser.add_argument("--currency")
    parser.add_argument("--out", type=Path, default=datakit.WORKSPACE / "out")
    parser.add_argument("--name", default="bank-review")
    order = parser.add_mutually_exclusive_group()
    order.add_argument("--dayfirst", action="store_true")
    order.add_argument("--monthfirst", action="store_true")
    args = parser.parse_args()

    removed: list[dict] = []
    txns: list[dict] = []
    currency = args.currency
    rows_read = 0
    for path in args.statements:
        if not path.is_file():
            datakit.finish({"outcome": "refused", "error": f"no such file: {path}"})
            return
        try:
            rows, found = rows_of_pdf(path, args, removed) if path.suffix.lower() == ".pdf" else rows_of_table(path, args, removed)
        except ValueError as error:
            datakit.finish({"outcome": "unreadable", "error": str(error)})
            return
        currency = currency or found
        for row in rows:
            row["file_order"] = len(txns)
        txns.extend(rows)
        rows_read += len(rows) + sum(1 for item in removed if item["source"] == path.name and item["why"].startswith("its date"))
    if not txns:
        datakit.finish({"outcome": "unreadable", "error": "no transaction could be read", "removed": removed[:20]})
        return
    txns.sort(key=lambda t: (t["date"], t["file_order"]))
    for number, txn in enumerate(txns, start=1):
        txn["row"] = number
        txn["payee"] = payee_of(txn["description"])
        txn["key"] = key_of(txn["payee"])
        txn["category"] = category_of(txn["description"], txn["minor"])
        txn["month"] = txn["date"].strftime("%Y-%m")
        txn["flags"] = []
    months = sorted({t["month"] for t in txns})
    debits = [t for t in txns if t["minor"] < 0]
    by_payee: dict[str, list[dict]] = defaultdict(list)
    for txn in debits:
        by_payee[txn["key"]].append(txn)
    debit_sizes = sorted(-t["minor"] for t in debits)

    def percentile(share: float) -> int:
        return debit_sizes[min(len(debit_sizes) - 1, int(share * len(debit_sizes)))] if debit_sizes else 0

    # Balances: each statement's rows must run from one printed balance to the next, every amount
    # between two balances summed, in whichever order and sense the statement runs (as filed or
    # newest first; money held, or owed on a card). The reading with the fewest breaks is the
    # statement's, and our own code checks it again (`check_balance` below).
    breaks = []
    balanced_files = set()
    runs: dict[str, dict] = {}
    for source in dict.fromkeys(t["source"] for t in txns):
        own = sorted((t for t in txns if t["source"] == source), key=lambda t: t["file_order"])
        if sum(1 for t in own if t["balance"] is not None) < 2:
            continue
        balanced_files.add(source)
        newest_first, owed, found = min(
            ((newest_first, owed, balance_breaks(own, newest_first, owed)) for newest_first in (False, True) for owed in (False, True)),
            key=lambda reading: len(reading[2]),
        )
        runs[source] = {"newest_first": newest_first, "owed": owed}
        for place, txn in enumerate(reversed(own) if newest_first else own):
            txn["run"] = place
        for after, expected in found:
            breaks.append({"source": source, "where": after["where"], "expected": datakit.minor_text(expected), "stated": datakit.minor_text(after["balance"])})

    # Subscriptions: a payee charged a repeated, fixed amount in two months or more.
    subscriptions: dict[str, dict] = {}
    for key, charges in by_payee.items():
        if NOT_SUBSCRIPTIONS.search(charges[0]["description"]):
            continue
        charged_months = {t["month"] for t in charges}
        amounts = [t["minor"] for t in charges]
        usual, repeats = max(((amount, amounts.count(amount)) for amount in set(amounts)), key=lambda pair: (pair[1], pair[0]))
        if len(charged_months) >= 2 and repeats >= 2 and len(charges) <= len(charged_months) + 2:
            subscriptions[key] = {"payee": charges[0]["payee"], "usual": usual, "charges": charges}
            for txn in charges:
                txn["subscription"] = True

    findings: list[dict] = []
    invoices = invoices_of(args.invoice)
    known = {}  # payee key -> why it is known
    for invoice in invoices:
        folded = re.sub(r"[^a-z0-9 ]", "", invoice["text"].lower())
        for key in by_payee:
            if key and key in folded:
                known[key] = f"invoice {invoice['number']}" if invoice["number"] else f"the invoice {invoice['file']}"
    for key, charges in by_payee.items():
        if len(charges) >= 2 and key not in known:
            known[key] = "paid before"

    # Lookalikes: one or two letters off a payee that is known, by an invoice or by being paid before.
    flagged_lookalike = set()
    for key, charges in by_payee.items():
        if len(key) < 6 or known.get(key, "").startswith("invoice"):
            continue
        for real, why in known.items():
            if real == key or len(real) < 6:
                continue
            gap = distance(key, real)
            if not (0 < gap <= 2 and gap / max(len(key), len(real)) <= 0.12):
                continue
            # The genuine one is the invoice's supplier, or the payee paid more often.
            if not why.startswith("invoice") and len(by_payee[real]) <= len(charges):
                continue
            real_name = by_payee[real][0]["payee"]
            source = f"{why} names your supplier \"{real_name}\"" if why.startswith("invoice") else f"you have paid \"{real_name}\" before"
            for txn in charges:
                findings.append(
                    {
                        "kind": "Lookalike payee",
                        "rank": 100,
                        "minor": -txn["minor"],
                        "rows": [txn],
                        "detail": f"The payee \"{txn['payee']}\" took {datakit.money_words(-txn['minor'], currency)} on {weekday_words(txn['date'])}; {source}, so this spelling is not theirs{', and it is a first-time payee' if len(charges) == 1 else ''}.",
                        "short": f"\"{txn['payee']}\" ({datakit.money_words(-txn['minor'], currency)}, {short_day(txn['date'])}) is {gap} letter{'s' if gap > 1 else ''} off \"{real_name}\"",
                    }
                )
                txn["flags"].append("Lookalike payee")
            flagged_lookalike.add(key)
            break

    # A large payment to a payee not seen before in these statements.
    large = max(percentile(0.95), 100_000)
    for key, charges in by_payee.items():
        if key in flagged_lookalike or len(charges) != 1 or key in known:
            continue
        txn = charges[0]
        if -txn["minor"] < large:
            continue
        weekend = txn["date"].weekday() >= 5
        findings.append(
            {
                "kind": "Large first-time payee",
                "rank": 90,
                "minor": -txn["minor"],
                "rows": [txn],
                "detail": f"{datakit.money_words(-txn['minor'], currency)} went to {txn['payee']}, a payee not seen before in these statements, on {weekday_words(txn['date'])}{', a weekend' if weekend else ''}.",
                "short": f"{datakit.money_words(-txn['minor'], currency)} to a first-time payee, {txn['payee']}, on {weekday_words(txn['date'])}",
            }
        )
        txn["flags"].append("First-time payee")

    # The same payee, the same amount, within 3 days.
    for key, charges in by_payee.items():
        ordered = sorted(charges, key=lambda t: (t["date"], t["file_order"]))
        for before, after in zip(ordered, ordered[1:]):
            if before["minor"] == after["minor"] and (after["date"] - before["date"]).days <= 3:
                same_day = before["date"] == after["date"]
                when = f"on {short_day(before['date'])}" if same_day else f"on {short_day(before['date'])} and {short_day(after['date'])}"
                findings.append(
                    {
                        "kind": "Possible duplicate",
                        "rank": 70,
                        "minor": -after["minor"],
                        "rows": [before, after],
                        "detail": f"{after['payee']} charged {datakit.money_words(-after['minor'], currency)} twice, {when}.",
                        "short": f"{after['payee']} {datakit.money_words(-after['minor'], currency)} twice, {when}",
                    }
                )
                after["flags"].append("Possible duplicate")
                after["duplicate"] = True

    # A subscription whose price changed.
    for key, sub in subscriptions.items():
        ordered = sorted(sub["charges"], key=lambda t: t["date"])
        by_month: dict[str, int] = {}
        for txn in ordered:
            by_month.setdefault(txn["month"], -txn["minor"])
        seen = list(by_month.items())
        for (month_before, before), (month_after, after) in zip(seen, seen[1:]):
            if before != after:
                txn = next(t for t in ordered if t["month"] == month_after)
                findings.append(
                    {
                        "kind": "Price change",
                        "rank": 60,
                        "minor": after - before,
                        "rows": [txn],
                        "detail": f"{sub['payee']} went from {datakit.money_words(before, currency)} to {datakit.money_words(after, currency)} in {datakit.month_words(month_after, long=True)}.",
                        "short": f"{sub['payee']} from {datakit.money_words(before, currency)} to {datakit.money_words(after, currency)} in {datakit.month_words(month_after, long=True)}",
                    }
                )
                txn["flags"].append("Price change")

    # A charge well above what that payee usually takes.
    jump_floor = percentile(0.9)
    for key, charges in by_payee.items():
        if key in subscriptions or len(charges) < 3:
            continue
        for txn in charges:
            others = [-t["minor"] for t in charges if t is not txn]
            if -txn["minor"] > 2.5 * max(others) and -txn["minor"] - statistics.median(others) >= jump_floor:
                low, high = min(others), max(others)
                findings.append(
                    {
                        "kind": "Spike",
                        "rank": 50,
                        "minor": -txn["minor"],
                        "rows": [txn],
                        "detail": f"{txn['payee']} jumped to {datakit.money_words(-txn['minor'], currency)} in {datakit.month_words(txn['month'], long=True)}; its other charges were {datakit.money_words(low, currency)} to {datakit.money_words(high, currency)}.",
                        "short": f"{txn['payee']} jumped to {datakit.money_words(-txn['minor'], currency)} in {datakit.month_words(txn['month'], long=True)}",
                    }
                )
                txn["flags"].append("Spike")

    for item in breaks:
        findings.append({"kind": "Balance break", "rank": 80, "minor": 0, "rows": [], "detail": f"In {item['source']} the balance does not run at {item['where']}: it should be {item['expected']}, it says {item['stated']}. A row may be missing or changed.", "short": f"the balance breaks in {item['source']} at {item['where']}"})
    findings.sort(key=lambda f: (-f["rank"], -f["minor"]))
    # Each flagged row names the finding it is in, so the two tabs point at each other.
    for number, finding in enumerate(findings, start=1):
        for txn in finding["rows"]:
            txn.setdefault("finding_numbers", []).append(number)

    # Monthly figures.
    income = {m: sum(t["minor"] for t in txns if t["month"] == m and t["minor"] > 0) for m in months}
    spending = {m: sum(-t["minor"] for t in txns if t["month"] == m and t["minor"] < 0) for m in months}
    sub_month = {m: sum(-t["minor"] for t in txns if t["month"] == m and t.get("subscription")) for m in months}
    sub_month_clean = {m: sum(-t["minor"] for t in txns if t["month"] == m and t.get("subscription") and not t.get("duplicate")) for m in months}

    stem = re.sub(r"[^\w.-]+", "-", args.name).strip("-") or "bank-review"
    work = datakit.WORKSPACE / "work" / stem
    table_path = datakit.write_csv(
        work / "transactions.csv",
        ["row", "source", "where", "date", "month", "payee", "category", "spend", "income", "subscription", "duplicate", "amount", "balance", "run"],
        [
            [
                t["row"],
                t["source"],
                t["where"],
                t["date"].isoformat(),
                t["month"],
                t["payee"],
                t["category"],
                datakit.minor_text(max(0, -t["minor"])),
                datakit.minor_text(max(0, t["minor"])),
                "yes" if t.get("subscription") else "no",
                "yes" if t.get("duplicate") else "no",
                datakit.minor_text(t["minor"]),
                "" if t["balance"] is None else datakit.minor_text(t["balance"]),
                t.get("run", t["file_order"]),
            ]
            for t in txns
        ],
    )

    # The workbook.
    book = datakit.Book()
    n = len(txns)
    last = n + 1
    money_name = f"Amount ({currency})" if currency else "Amount"
    book.sheet(
        "Transactions",
        ["Date", "Description", "Payee", "Category", money_name, "Balance", "Month", "Subscription", "Flag", "Statement", "Where"],
        [[t["date"], t["description"], t["payee"], t["category"], t["minor"], t["balance"], t["month"], "Yes" if t.get("subscription") else "", flag_words(t), t["source"], t["where"]] for t in txns],
        kinds=["date", "text", "text", "text", "money", "money", "text", "text", "text", "text", "text"],
        notes=[f"Every row of {', '.join(p.name for p in args.statements)}, {n} in all, in date order. Money out is negative.", LEGEND],
    )
    colour_rows(book.workbook["Transactions"], [tone_of(t) for t in txns], columns=11)
    rng = lambda column: f"Transactions!${column}$2:${column}${last}"  # noqa: E731
    month_rows = []
    for index, month in enumerate(months, start=2):
        month_rows.append(
            [
                month,
                f'=SUMIFS({rng("E")},{rng("G")},A{index},{rng("E")},">0")',
                f'=-SUMIFS({rng("E")},{rng("G")},A{index},{rng("E")},"<0")',
                f"=B{index}-C{index}",
                f"=COUNTIFS({rng('G')},A{index})",
            ]
        )
    summary = book.sheet(
        "Monthly summary",
        ["Month", "Money in", "Spending", "Net", "Transactions"],
        month_rows,
        kinds=["text", "money", "money", "money", "count"],
        total={0: "Total", 1: "sum", 2: "sum", 3: "sum", 4: "sum"},
        notes=["Live formulas over the Transactions tab."],
    )
    book.bar_chart(summary, "Spending by month", 1, [3], len(months), "H2", y_title=currency or "", x_title="Month")
    sub_payees = sorted(subscriptions.values(), key=lambda s: s["payee"].lower())
    sub_rows = []
    for index, sub in enumerate(sub_payees, start=2):
        sub_rows.append([sub["payee"], *[f'=-SUMIFS({rng("E")},{rng("C")},$A{index},{rng("G")},"{m}",{rng("H")},"Yes")' for m in months]])
    subs = book.sheet(
        "Subscriptions",
        ["Payee", *months],
        sub_rows,
        kinds=["text", *["money"] * len(months)],
        total={0: "Total", **{i + 1: "sum" for i in range(len(months))}},
        notes=[
            "A subscription is a payee charged a repeated, fixed amount in two months or more. Rent, payroll, loans, taxes and transfers are not counted.",
        ],
    )
    clean_row = len(sub_payees) + 3
    subs.cell(row=clean_row, column=1, value="Without duplicate charges")
    for index, month in enumerate(months, start=2):
        cell = subs.cell(row=clean_row, column=index, value=datakit.minor_decimal(sub_month_clean[month]))
        cell.number_format = datakit.MONEY_FORMAT
    checks = checked_lines(balanced_files, breaks, txns, currency)
    findings_sheet = book.sheet(
        "Findings",
        ["Rank", "What to check", "Detail", f"Amount at stake ({currency})" if currency else "Amount at stake", "Date", "Rows on Transactions"],
        [[rank, f["kind"], f["detail"], f["minor"] if f["minor"] else None, f["rows"][0]["date"] if f["rows"] else None, ", ".join(str(t["row"] + 1) for t in f["rows"])] for rank, f in enumerate(findings, start=1)]
        + [[None, "Checked", line, None, None, None] for line in checks],
        kinds=["count", "text", "text", "money", "date", "text"],
        widths={2: 90},
        notes=["These are leads to verify with the payee or the bank, not proof of fraud.", LEGEND],
    )
    colour_rows(findings_sheet, [TONE_OF_KIND.get(f["kind"], "check") for f in findings] + ["ok"] * len(checks), columns=6)
    # Each finding's rows, a link inside the workbook to the first of them on the Transactions tab.
    from openpyxl.worksheet.hyperlink import Hyperlink

    for rank, finding in enumerate(findings, start=1):
        if finding["rows"]:
            cell = findings_sheet.cell(row=rank + 1, column=6)
            cell.hyperlink = Hyperlink(ref=cell.coordinate, location=f"'Transactions'!A{finding['rows'][0]['row'] + 1}")
    book_path = book.save(args.out / f"{stem}.xlsx")
    recalc = datakit.recalculate(book_path)
    values_ok, mismatches = read_back(book_path, months, income, spending, sub_month, sub_payees)

    peak = max(months, key=lambda m: spending[m])
    chart = datakit.chart_png(
        args.out / f"{stem}-by-month.png",
        [datakit.month_words(m) for m in months],
        {"Money in": [income[m] / 100 for m in months], "Spending": [spending[m] / 100 for m in months]},
        f"Spending peaked in {datakit.month_words(peak, long=True)} at {datakit.money_words(spending[peak], currency)}",
        f"{currency}" if currency else "Amount",
        subtitle=f"{n} transactions from {len(args.statements)} statement{'s' if len(args.statements) != 1 else ''}; {len(findings)} things to check are on the Findings tab",
    )

    results = datakit.Results(script=str(Path(__file__)), inputs=[str(p) for p in args.statements + args.invoice])
    unit = currency or "XXX"
    for m in months:
        results.money(f"subscriptions-{m}", f"Subscriptions in {datakit.month_words(m, long=True)}", sub_month[m], unit, table_path, "spend", [{"column": "month", "equals": m}, {"column": "subscription", "equals": "yes"}])
        if sub_month_clean[m] != sub_month[m]:
            results.money(f"subscriptions-{m}-without-duplicates", f"Subscriptions in {datakit.month_words(m, long=True)} without the duplicate", sub_month_clean[m], unit, table_path, "spend", [{"column": "month", "equals": m}, {"column": "subscription", "equals": "yes"}, {"column": "duplicate", "equals": "no"}])
        results.money(f"spending-{m}", f"Spending in {datakit.month_words(m, long=True)}", spending[m], unit, table_path, "spend", [{"column": "month", "equals": m}])
        results.money(f"money-in-{m}", f"Money in, {datakit.month_words(m, long=True)}", income[m], unit, table_path, "income", [{"column": "month", "equals": m}])
    for index, finding in enumerate(findings[:20], start=1):
        if finding["rows"] and finding["kind"] != "Price change":
            results.money(f"finding-{index}", f"{finding['kind']}: {finding['short']}"[:160], -finding["rows"][-1]["minor"], unit, table_path, "spend", [{"column": "row", "equals": str(finding["rows"][-1]["row"])}])
    for path in args.statements:
        run = runs.get(path.name)
        if run is None:
            continue
        opening, closing = anchors_of(path, removed)
        results.check_balance(table_path, "balance", "amount", order="run", where=[{"column": "source", "equals": path.name}], opening=opening, closing=closing, owed=run["owed"])
    results.save()
    found = subscriptions_found(sub_payees, months)
    found_path = work / "subscriptions.json"
    found_path.parent.mkdir(parents=True, exist_ok=True)
    found_path.write_text(json.dumps({"version": 1, "currency": currency, "subscriptions": found}, indent=1))

    says = []
    top = [f for f in findings if f["rank"] >= 90][:2]
    if top:
        says.append(f"Check {'these two' if len(top) == 2 else 'this'} first: " + " ".join(f"{index}) {f['detail']}" for index, f in enumerate(top, start=1)))
    others = [f for f in findings if f not in top]
    if others:
        says.append("Also: " + " ".join(f["detail"] for f in others))
    if findings:
        says.append("These are leads to verify, not confirmed fraud.")
    else:
        says.append("Nothing stood out: no duplicate, lookalike or first-time large payee, and no price jump.")
    sub_words = []
    for m in months:
        words = f"{datakit.month_words(m, long=True)} {datakit.money_words(sub_month[m], currency)}"
        if sub_month_clean[m] != sub_month[m]:
            words += f" ({datakit.money_words(sub_month_clean[m], currency)} without the duplicate)"
        sub_words.append(words)
    if subscriptions:
        says.append(f"Subscriptions ({', '.join(s['payee'] for s in sub_payees)}): " + ", ".join(sub_words) + ".")
    datakit.finish(
        {
            "outcome": "ok",
            "statements": [p.name for p in args.statements],
            "rows_read": rows_read,
            "rows_out": n,
            "rows_removed": len([r for r in removed if r["why"].startswith("its date")]),
            "not_transactions": removed[:40],
            "currency": currency,
            "months": months,
            "findings": [{"rank": i, "kind": f["kind"], "detail": f["detail"], "rows": [t["row"] + 1 for t in f["rows"]]} for i, f in enumerate(findings, start=1)],
            "subscriptions": {m: datakit.minor_text(sub_month[m]) for m in months},
            "subscriptions_without_duplicates": {m: datakit.minor_text(sub_month_clean[m]) for m in months},
            "balance": "runs row to row" if balanced_files and not breaks else ("breaks" if breaks else "no balance column"),
            "invoices": [{"file": i["file"], "number": i["number"]} for i in invoices],
            "recalc": recalc.get("status") or recalc.get("outcome"),
            "read_back": "the workbook's formulas give the same figures as the code" if values_ok else {"mismatches": mismatches[:10]},
            "files": [str(chart), str(book_path)],
            "results": str(datakit.RESULTS),
            "subscriptions_found": {"count": len(found), "file": str(found_path)},
            "says": says,
        }
    )


# Colour by what a row is, the most pressing first: a payee to check, a duplicate, a price change
# or spike, a subscription. The same colours on both tabs, said in a note on each.
TONES = {"suspicious": "F8CBAD", "duplicate": "FFE699", "unusual": "FCE4D6", "subscription": "DDEBF7", "ok": "E2EFDA"}
TONE_OF_KIND = {
    "Lookalike payee": "suspicious",
    "Large first-time payee": "suspicious",
    "Balance break": "suspicious",
    "Possible duplicate": "duplicate",
    "Price change": "unusual",
    "Spike": "unusual",
}
LEGEND = "Colours: red, check this payee or row first; amber, a possible duplicate; orange, a price change or a spike; blue, a subscription; green, a check that came out fine."


def tone_of(txn: dict) -> str | None:
    flags = txn["flags"]
    if "Lookalike payee" in flags or "First-time payee" in flags:
        return "suspicious"
    if "Possible duplicate" in flags:
        return "duplicate"
    if "Price change" in flags or "Spike" in flags:
        return "unusual"
    if txn.get("subscription"):
        return "subscription"
    return None


def flag_words(txn: dict) -> str:
    words = "; ".join(txn["flags"])
    numbers = txn.get("finding_numbers") or []
    if numbers:
        words += f" (finding {', '.join(str(number) for number in sorted(set(numbers)))})"
    return words


def colour_rows(sheet, tones: list[str | None], columns: int) -> None:
    from openpyxl.styles import PatternFill

    for index, tone in enumerate(tones, start=2):
        if tone is None or tone not in TONES:
            continue
        fill = PatternFill("solid", fgColor=TONES[tone])
        for column in range(1, columns + 1):
            sheet.cell(row=index, column=column).fill = fill


def subscriptions_found(sub_payees: list[dict], months: list[str]) -> list[dict]:
    """Each subscription with its newest charge, a price change between its last two months, and
    the line of the statement that charge was read from, for the person's money desk."""
    found = []
    for sub in sub_payees:
        charges = sorted(sub["charges"], key=lambda t: (t["date"], t["file_order"]))
        last = charges[-1]
        by_month: dict[str, int] = {}
        for txn in charges:
            by_month.setdefault(txn["month"], -txn["minor"])
        seen = list(by_month.items())
        change = None
        if len(seen) >= 2 and seen[-1][1] != seen[-2][1]:
            change = {"from_minor": seen[-2][1], "to_minor": seen[-1][1], "month": seen[-1][0]}
        found.append(
            {
                "payee": sub["payee"][:80],
                "usual_minor": -sub["usual"],
                "last_minor": -last["minor"],
                "last_date": last["date"].isoformat(),
                "months": sorted(by_month),
                "charges": len(charges),
                "price_change": change,
                "duplicate": any(t.get("duplicate") for t in charges),
                "source": {"file": last["source"], "where": last["where"], "text": last.get("text", "")[:300]},
            }
        )
    return found


def balance_breaks(rows: list[dict], newest_first: bool, owed: bool) -> list[tuple[dict, int]]:
    """Where a statement's balance does not run, read in one order and sense: each printed balance
    must be the last one plus every amount since (a charge raises what is owed). Each break is the
    row and what the balance should have been there."""
    running = None
    found = []
    for txn in reversed(rows) if newest_first else rows:
        if running is not None:
            running += -txn["minor"] if owed else txn["minor"]
        if txn["balance"] is None:
            continue
        if running is not None and running != txn["balance"]:
            found.append((txn, running))
        running = txn["balance"]
    return found


_ANCHOR = re.compile(r"^\s*(opening|closing)\s+balance\b", re.IGNORECASE)


def anchors_of(path: Path, removed: list[dict]) -> tuple[dict | None, dict | None]:
    """The opening and closing balances a statement states on lines of their own, as it writes them,
    for the balance check to start and end on. Only a text export: the check looks for the amount
    in the file itself, which a workbook or a PDF does not hold as text."""
    if path.suffix.lower() not in {".csv", ".tsv", ".txt"}:
        return None, None
    found: dict[str, dict] = {}
    for item in removed:
        cells = item.get("cells") or []
        if item.get("source") != path.name or not cells:
            continue
        label = _ANCHOR.match(str(cells[0]))
        amounts = [str(cell) for cell in cells[1:] if datakit.parse_money(cell) is not None]
        # One amount on the line, or it is not clear which is the balance: then none is used.
        if label and len(amounts) == 1:
            found.setdefault(label.group(1).lower(), datakit.stated(amounts[0], path))
    return found.get("opening"), found.get("closing")


def weekday_words(day: date) -> str:
    return f"{WEEKDAYS[day.weekday()]} {day.day} {day.strftime('%B')}"


def short_day(day: date) -> str:
    return f"{day.day} {day.strftime('%B')}"


def checked_lines(balanced_files: set, breaks: list, txns: list[dict], currency: str | None) -> list[str]:
    lines = []
    if balanced_files and not breaks:
        lines.append("The balance runs row to row in every statement, so no row is missing or changed.")
    payroll = sorted({t["minor"] for t in txns if t["category"] == "Payroll"})
    if len(payroll) == 1:
        lines.append(f"Payroll is the same amount every time ({datakit.money_words(-payroll[0], currency)}).")
    return lines


def read_back(path: Path, months: list[str], income: dict, spending: dict, subs: dict, sub_payees: list) -> tuple[bool, list]:
    """The recalculated workbook, opened again with its values, against what the code worked out."""
    import openpyxl

    mismatches = []
    try:
        book = openpyxl.load_workbook(path, data_only=True)
    except Exception as error:  # noqa: BLE001
        return False, [str(error)[:200]]
    summary = book["Monthly summary"]
    for index, month in enumerate(months, start=2):
        for column, expected in ((2, income[month]), (3, spending[month])):
            value = summary.cell(row=index, column=column).value
            if value is None or datakit.parse_money(value) != expected:
                mismatches.append({"sheet": "Monthly summary", "month": month, "column": column, "value": value, "expected": datakit.minor_text(expected)})
    sheet = book["Subscriptions"]
    total_row = len(sub_payees) + 2
    for index, month in enumerate(months, start=2):
        value = sheet.cell(row=total_row, column=index).value
        if value is None or datakit.parse_money(value) != subs[month]:
            mismatches.append({"sheet": "Subscriptions", "month": month, "value": value, "expected": datakit.minor_text(subs[month])})
    return not mismatches, mismatches


if __name__ == "__main__":
    main()
