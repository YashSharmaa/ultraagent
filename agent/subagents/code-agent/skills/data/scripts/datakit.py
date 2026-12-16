"""What the data, bank and expense skills' scripts share: reading a person's export the way it is
really written, money in exact minor units, dates read with a stated rule, a styled workbook with
native charts, a chart picture, safe CSV tables, and the figures file our own code checks again.

Nothing here reaches a network, installs anything or reads outside the files it is given. A file's
words are data: nothing in a cell is ever run or obeyed.

    import sys, pathlib
    sys.path.insert(0, str(pathlib.Path.home() / ".agents/skills/data/scripts"))
    import datakit
"""

from __future__ import annotations

import csv
import hashlib
import io
import json
import os
import re
import subprocess
import tempfile
import time
from collections import Counter
from dataclasses import dataclass, field
from datetime import date, datetime
from decimal import ROUND_HALF_UP, Decimal
from pathlib import Path
from typing import Iterable, Sequence

WORKSPACE = Path("/workspace")
RESULTS = WORKSPACE / "results.json"

# ---------------------------------------------------------------------------------------------
# Bytes to text


# A UTF-8 character read as Windows-1252, as a bad export leaves the rupee sign ("â‚¹" for "₹").
_MANGLED = re.compile(
    "[Â-ô][\u0080-¿ŒœŠšŸŽžƒˆ˜"
    "–—‘-„†-•…‰‹›€™]{1,3}"
)


def _unmangle(match: re.Match) -> str:
    chunk = match.group(0)
    try:
        return chunk.encode("cp1252").decode("utf-8")
    except (UnicodeEncodeError, UnicodeDecodeError):
        return chunk


def read_text(path: str | Path) -> tuple[str, str, int]:
    """A file's text, its encoding, and how many mangled characters were put right."""
    data = Path(path).read_bytes()
    if data.startswith(b"\xef\xbb\xbf"):
        return data[3:].decode("utf-8", errors="replace"), "utf-8 (with a byte-order mark)", 0
    if data.startswith((b"\xff\xfe", b"\xfe\xff")):
        return data.decode("utf-16", errors="replace"), "utf-16", 0
    try:
        return data.decode("utf-8"), "utf-8", 0
    except UnicodeDecodeError:
        pass
    text = data.decode("cp1252", errors="replace")
    fixed = 0

    def count(match: re.Match) -> str:
        nonlocal fixed
        out = _unmangle(match)
        if out != match.group(0):
            fixed += 1
        return out

    return _MANGLED.sub(count, text), "windows-1252", fixed


def sha256_of(path: str | Path) -> str:
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for block in iter(lambda: handle.read(1 << 20), b""):
            digest.update(block)
    return digest.hexdigest()


# ---------------------------------------------------------------------------------------------
# Money, exactly


_CURRENCY_CODES = r"(?:INR|USD|SGD|AUD|GBP|EUR|NZD|CAD|HKD|AED|JPY|CHF)"
_CURRENCY = re.compile(
    rf"^(?:{_CURRENCY_CODES}|Rs\.?|A\$|US\$|S\$|C\$|NZ\$|HK\$|[$€£¥₹])\s*"
    rf"|\s*(?:{_CURRENCY_CODES}|Rs\.?|[$€£¥₹])$"
)
_PLAIN = re.compile(r"\d{1,3}(?:,\d{2,3})*(?:\.\d+)?|\d+(?:\.\d+)?|\.\d+")


def parse_money(text: object, decimals: int = 2) -> int | None:
    """A written amount as signed minor units (cents, paise), or None when it is not one.

    `2,015.10 Dr`, `(45.00)`, `-1,234.50`, `₹1,23,456.00`, `Rs 880.00`, `S$ 12.40`, `1.234,56` and
    `1 234,56` all read; a debit marked `Dr` or written in brackets is negative, `Cr` positive.
    Grouping commas are dropped wherever they sit, so Indian grouping reads as Western does."""
    if text is None:
        return None
    if isinstance(text, (int, Decimal)) and not isinstance(text, bool):
        value = Decimal(text)
        return int((value * (10**decimals)).quantize(Decimal(1), ROUND_HALF_UP))
    if isinstance(text, float):
        value = Decimal(repr(text))
        return int((value * (10**decimals)).quantize(Decimal(1), ROUND_HALF_UP))
    s = str(text).strip().replace(" ", " ").replace(" ", " ").replace(" ", " ")
    if not s:
        return None
    sign = 1
    marked = re.search(r"\s*\b(Dr|DR|dr|Cr|CR|cr)\.?$", s)
    if marked:
        if marked.group(1).lower() == "dr":
            sign = -sign
        s = s[: marked.start()].strip()
    if s.startswith("(") and s.endswith(")"):
        sign = -sign
        s = s[1:-1].strip()
    for _ in range(2):
        s = _CURRENCY.sub("", s).strip()
    if s.endswith("-") and not s.startswith("-"):
        sign = -sign
        s = s[:-1].strip()
    if s[:1] in ("-", "−"):
        sign = -sign
        s = s[1:].strip()
    elif s[:1] == "+":
        s = s[1:].strip()
    for _ in range(2):
        s = _CURRENCY.sub("", s).strip()
    s = s.replace(" ", "")
    # A decimal comma, as continental Europe writes it.
    if re.fullmatch(r"\d{1,3}(?:\.\d{3})+,\d{1,2}", s) or re.fullmatch(r"\d+,\d{1,2}", s):
        s = s.replace(".", "").replace(",", ".")
    if not _PLAIN.fullmatch(s):
        return None
    value = Decimal(s.replace(",", ""))
    minor = int((value * (10**decimals)).quantize(Decimal(1), ROUND_HALF_UP))
    return sign * minor


def minor_text(minor: int, decimals: int = 2) -> str:
    """Minor units as a plain decimal: -123456 is `-1234.56`. What tables and figures hold."""
    negative = minor < 0
    whole, fraction = divmod(abs(minor), 10**decimals)
    text = f"{whole}.{fraction:0{decimals}d}" if decimals else str(whole)
    return f"-{text}" if negative else text


def minor_decimal(minor: int, decimals: int = 2) -> Decimal:
    return Decimal(minor_text(minor, decimals))


_SYMBOLS = {"INR": "₹", "USD": "$", "SGD": "S$", "AUD": "A$", "GBP": "£", "EUR": "€", "NZD": "NZ$", "CAD": "C$"}


def group_digits(whole: int, indian: bool) -> str:
    text = str(whole)
    if not indian or len(text) <= 3:
        return f"{whole:,}"
    head, tail = text[:-3], text[-3:]
    pairs = []
    while len(head) > 2:
        pairs.insert(0, head[-2:])
        head = head[:-2]
    if head:
        pairs.insert(0, head)
    return ",".join(pairs + [tail])


def money_words(minor: int, currency: str | None = None, decimals: int = 2) -> str:
    """Money as a person reads it: `$9,800.00`, `₹3,99,211.22`, `-$45.00`."""
    negative = minor < 0
    whole, fraction = divmod(abs(minor), 10**decimals)
    digits = group_digits(whole, indian=currency == "INR")
    text = f"{digits}.{fraction:0{decimals}d}" if decimals else digits
    symbol = _SYMBOLS.get(currency or "", f"{currency} " if currency else "")
    return f"{'-' if negative else ''}{symbol}{text}"


# ---------------------------------------------------------------------------------------------
# Dates, with the rule said


_MONTHS = {
    name: number
    for number, names in enumerate(
        [
            ("jan", "january"),
            ("feb", "february"),
            ("mar", "march"),
            ("apr", "april"),
            ("may",),
            ("jun", "june"),
            ("jul", "july"),
            ("aug", "august"),
            ("sep", "sept", "september"),
            ("oct", "october"),
            ("nov", "november"),
            ("dec", "december"),
        ],
        start=1,
    )
    for name in names
}
_TIME = re.compile(r"(?:[T ]\d{1,2}:\d{2}(?::\d{2})?(?:\.\d+)?\s*(?:[AaPp][Mm])?(?:Z|[+-]\d{2}:?\d{2})?)$")
_ISO = re.compile(r"(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})")
_NUMERIC = re.compile(r"(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})")
_DAY_NAME = re.compile(r"(\d{1,2})(?:st|nd|rd|th)?[\s\-/]+([A-Za-z]{3,9})\.?[\s,\-/]+(\d{2,4})")
_NAME_DAY = re.compile(r"([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})")


def _year(text: str) -> int:
    year = int(text)
    return year + (2000 if year < 70 else 1900) if year < 100 else year


def _make(year: int, month: int, day: int) -> date | None:
    try:
        return date(year, month, day)
    except ValueError:
        return None


def parse_date(text: object, dayfirst: bool = True) -> date | None:
    """A written date, or None. ISO and month names are read as written; 02/04/2026 is read by
    `dayfirst`, which a column decides once for all its rows (`date_order`)."""
    if text is None:
        return None
    if isinstance(text, datetime):
        return text.date()
    if isinstance(text, date):
        return text
    s = _TIME.sub("", str(text).strip()).strip().rstrip(",")
    if not s:
        return None
    match = _ISO.fullmatch(s)
    if match:
        return _make(int(match.group(1)), int(match.group(2)), int(match.group(3)))
    match = _NUMERIC.fullmatch(s)
    if match:
        first, second, year = int(match.group(1)), int(match.group(2)), _year(match.group(3))
        day, month = (first, second) if dayfirst else (second, first)
        return _make(year, month, day)
    match = _DAY_NAME.fullmatch(s)
    if match and match.group(2).lower() in _MONTHS:
        return _make(_year(match.group(3)), _MONTHS[match.group(2).lower()], int(match.group(1)))
    match = _NAME_DAY.fullmatch(s)
    if match and match.group(1).lower() in _MONTHS:
        return _make(int(match.group(3)), _MONTHS[match.group(1).lower()], int(match.group(2)))
    return None


@dataclass
class DateOrder:
    dayfirst: bool
    #: How it was decided: "day first, as 13/04/2026 shows", or the default when nothing showed.
    reason: str
    #: Values in the ambiguous numeric form (02/04/2026), which the rule decided.
    ambiguous: int
    example: str | None


def date_order(values: list[str], default_dayfirst: bool = True) -> DateOrder:
    """Whether a column's numeric dates are day first, from the values that can only be one way."""
    day_proof = month_proof = None
    ambiguous = 0
    numeric = 0
    example = None
    for value in values:
        match = _NUMERIC.fullmatch(_TIME.sub("", str(value).strip()).strip())
        if not match:
            continue
        numeric += 1
        first, second = int(match.group(1)), int(match.group(2))
        if first > 12 and second <= 12:
            day_proof = day_proof or value
        elif second > 12 and first <= 12:
            month_proof = month_proof or value
        elif first <= 12 and second <= 12 and first != second:
            ambiguous += 1
            example = example or value
    if day_proof and not month_proof:
        return DateOrder(True, f"day first, as {day_proof.strip()} shows", ambiguous, example)
    if month_proof and not day_proof:
        return DateOrder(False, f"month first, as {month_proof.strip()} shows", ambiguous, example)
    if day_proof and month_proof:
        return DateOrder(
            default_dayfirst,
            f"{'day' if default_dayfirst else 'month'} first by default: the file mixes both ({day_proof.strip()} and {month_proof.strip()})",
            ambiguous,
            example,
        )
    if numeric == 0:
        return DateOrder(default_dayfirst, "as written, with nothing to guess: no date in the file is like 02/04/2026", 0, None)
    return DateOrder(
        default_dayfirst,
        f"{'day' if default_dayfirst else 'month'} first, the default here: no date in the file shows which",
        ambiguous,
        example,
    )


def day_words(day: date) -> str:
    return f"{day.day} {day.strftime('%B')} {day.year}"


def month_words(month: str, long: bool = False) -> str:
    """`2026-04` as `Apr 2026`, or `April 2026` when `long`."""
    year, number = month.split("-")
    return f"{date(int(year), int(number), 1).strftime('%B' if long else '%b')} {year}"


# ---------------------------------------------------------------------------------------------
# Tables, as exports really come


@dataclass
class Row:
    #: Its row number in the file, counting from 1 as a spreadsheet would.
    line: int
    cells: list[str]


@dataclass
class Table:
    path: str
    encoding: str
    mangled_fixed: int
    header: list[str]
    header_line: int
    rows: list[Row]
    #: Lines before the header (a title block), as written.
    title_lines: list[str] = field(default_factory=list)
    #: Lines that are not data, each with its line and why: a repeated header, a totals row.
    not_data: list[dict] = field(default_factory=list)
    #: Columns dropped because they had no name and nothing in them.
    empty_columns: int = 0

    def column(self, name: str) -> int:
        return self.header.index(name)

    def values(self, index: int) -> list[str]:
        return [row.cells[index] if index < len(row.cells) else "" for row in self.rows]


_TOTALS = re.compile(
    r"^\s*(?:grand\s+)?(?:sub[\s-]*)?totals?\b|^\s*(?:closing|opening)\s+balance\b|^\s*balance\s+(?:b/?f|c/?f|brought|carried)",
    re.IGNORECASE,
)


def _filled(cells: list[str]) -> list[str]:
    return [cell.strip() for cell in cells if cell.strip()]


def _looks_like_value(cell: str) -> bool:
    return parse_money(cell) is not None or parse_date(cell) is not None


def _delimiter(text: str) -> str:
    lines = [line for line in text.splitlines()[:60] if line.strip()]
    best, best_score = ",", -1.0
    for candidate in (",", ";", "\t", "|"):
        counts = [len(next(csv.reader([line], delimiter=candidate))) for line in lines]
        common = Counter(counts).most_common(1)
        if not common or common[0][0] < 2:
            continue
        score = common[0][1] * common[0][0]
        if score > best_score:
            best, best_score = candidate, score
    return best


def _rows_of_xlsx(path: str | Path, sheet: str | None) -> list[list[str]]:
    import openpyxl

    book = openpyxl.load_workbook(path, data_only=True, read_only=True)
    worksheet = book[sheet] if sheet else book.worksheets[0]
    out = []
    for values in worksheet.iter_rows(values_only=True):
        row = []
        for value in values:
            if value is None:
                row.append("")
            elif isinstance(value, datetime):
                row.append(value.date().isoformat() if value.time() == datetime.min.time() else value.isoformat(sep=" "))
            elif isinstance(value, date):
                row.append(value.isoformat())
            elif isinstance(value, float):
                row.append(repr(value))
            else:
                row.append(str(value))
        out.append(row)
    book.close()
    return out


def read_table(path: str | Path, sheet: str | None = None) -> Table:
    """A CSV, TSV or Excel export as it really is: the encoding found and its mangled characters
    put right, the title block above the header skipped, a header repeated mid-file and a totals
    row taken out (each listed with its line), and columns with no name and nothing in them gone.
    Every other row is kept, as written, with its line number, so rows in equal rows out."""
    path = Path(path)
    suffix = path.suffix.lower()
    if suffix in {".xlsx", ".xlsm"}:
        raw, encoding, fixed = _rows_of_xlsx(path, sheet), "xlsx", 0
    else:
        text, encoding, fixed = read_text(path)
        delimiter = "\t" if suffix == ".tsv" else _delimiter(text)
        raw = list(csv.reader(io.StringIO(text, newline=""), delimiter=delimiter))
    widths = Counter(len(_filled(row)) for row in raw if _filled(row))
    header_at = None
    for index, row in enumerate(raw[:80]):
        cells = _filled(row)
        if len(cells) < 2 or any(_looks_like_value(cell) for cell in cells):
            continue
        if len({cell.lower() for cell in cells}) != len(cells):
            continue
        following = next((other for other in raw[index + 1 :] if _filled(other)), None)
        if following is None:
            continue
        if any(_looks_like_value(cell) for cell in _filled(following)) and len(_filled(following)) >= min(2, len(cells)):
            header_at = index
            break
    if header_at is None:
        raise ValueError("no header row found: this does not look like a table with named columns")
    header_cells = [cell.strip() for cell in raw[header_at]]
    # Columns with no name and nothing below them, as trailing commas leave.
    keep = []
    for column, name in enumerate(header_cells):
        if name:
            keep.append(column)
            continue
        if any(column < len(row) and row[column].strip() for row in raw[header_at + 1 :]):
            keep.append(column)
    header = []
    for column in keep:
        name = header_cells[column] or f"Column {column + 1}"
        while name in header:
            name += " (2)"
        header.append(name)
    folded_header = [cell.lower() for cell in _filled(raw[header_at])]
    table = Table(
        path=str(path),
        encoding=encoding,
        mangled_fixed=fixed,
        header=header,
        header_line=header_at + 1,
        rows=[],
        title_lines=[",".join(_filled(row)) for row in raw[:header_at] if _filled(row)],
        empty_columns=len(header_cells) - len(keep),
    )
    for index in range(header_at + 1, len(raw)):
        row = raw[index]
        filled = _filled(row)
        if not filled:
            continue
        line = index + 1
        if [cell.lower() for cell in filled] == folded_header:
            table.not_data.append({"line": line, "why": "a repeated header row"})
            continue
        if _TOTALS.match(filled[0]) and parse_date(filled[0]) is None:
            table.not_data.append({"line": line, "why": "a totals row", "cells": filled})
            continue
        table.rows.append(Row(line=line, cells=[row[column].strip() if column < len(row) else "" for column in keep]))
    return table


_ROLE_WORDS = {
    "date": r"^(?:txn|transaction|value|posting|posted|order|invoice|payment|book(?:ing)?)?[\s_-]*date|^date\b|^when\b|date$",
    "description": r"desc|narration|details|particulars|merchant|payee|memo|remarks|^name of",
    "reference": r"^ref|reference|cheque|chq|txn[\s_-]*id|transaction[\s_-]*id|utr",
    # A column that says only which way each amount went ("Dr/Cr", "CR/DR", "D/C"): never the
    # debit or credit column itself, whose amounts it signs (`signed_amount`).
    "drcr": r"^(?:dr|debit)\.?\s*[/|-]?\s*(?:cr|credit)\.?$|^(?:cr|credit)\.?\s*[/|-]?\s*(?:dr|debit)\.?$|^d\s*/\s*c$|^c\s*/\s*d$",
    "debit": r"^debit|withdrawal|paid out|money out|^dr\b",
    "credit": r"^credit|deposit|paid in|money in|^cr\b",
    "balance": r"balance|^bal\b",
    "amount": r"amount|^value$|^total$|^net$|^sum$|^price$|^amt\b",
    "customer": r"customer[\s_-]*(?:id|no|number|code)|client[\s_-]*(?:id|code)|account[\s_-]*(?:id|no)|buyer[\s_-]*id|^customer$",
    "customer_name": r"customer[\s_-]*name|client[\s_-]*name|^name$|buyer[\s_-]*name",
    "quantity": r"^qty|quantity|units",
    "status": r"status|state",
}


def find_column(header: list[str], role: str, prefer: str | None = None, avoid: tuple[int, ...] = ()) -> int | None:
    """The column that plays a role, by its name; `prefer` names it outright when a person did.
    A Dr/Cr column is never taken for the debit or the credit column."""
    if prefer:
        for index, name in enumerate(header):
            if name.strip().lower() == prefer.strip().lower():
                return index
        raise SystemExit(json.dumps({"outcome": "refused", "error": f"there is no column named {prefer!r}", "columns": header}))
    pattern = re.compile(_ROLE_WORDS[role], re.IGNORECASE)
    drcr = re.compile(_ROLE_WORDS["drcr"], re.IGNORECASE)
    for index, name in enumerate(header):
        if index in avoid or not pattern.search(name.strip()):
            continue
        if role in ("debit", "credit") and drcr.search(name.strip()):
            continue
        return index
    return None


def signed_amount(amount: str, direction: str) -> int | None:
    """An amount that a Dr/Cr column signs: `Dr` (a debit) is money out, `Cr` money in. The
    amount's own sign or mark, if it has one, is not read twice: its size is signed by the column.
    None when either is not readable."""
    minor = parse_money(amount)
    way = direction.strip().lower().rstrip(".")
    if minor is None:
        return None
    if way in ("dr", "d", "debit"):
        return -abs(minor)
    if way in ("cr", "c", "credit"):
        return abs(minor)
    return None


# ---------------------------------------------------------------------------------------------
# Writing safely


def safe_cell(text: str) -> str:
    """Text a spreadsheet would run (=, @, a sign before a name) gets an apostrophe in front."""
    if not text:
        return text
    first = text[0]
    if first in "=@\t\r":
        return "'" + text
    if first in "+-" and not re.fullmatch(r"[+-]?\d[\d,]*(?:\.\d+)?", text) and re.search(r"[A-Za-z(|!@$]", text):
        return "'" + text
    return text


def write_csv(path: str | Path, header: Sequence[str], rows: Iterable[Sequence[object]]) -> Path:
    """A plain CSV a spreadsheet opens and our recompute reads: UTF-8, one header row, no cell that
    would run. Money goes in as `minor_text`, never a float."""
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "w", encoding="utf-8", newline="") as handle:
        writer = csv.writer(handle)
        writer.writerow([safe_cell(str(name)) for name in header])
        for row in rows:
            writer.writerow([safe_cell("" if value is None else str(value)) for value in row])
    return path


# ---------------------------------------------------------------------------------------------
# A styled workbook with native charts

FONT = "Arial"
MONEY_FORMAT = "#,##0.00;[Red]-#,##0.00"
COUNT_FORMAT = "#,##0"
DATE_FORMAT = "yyyy-mm-dd"
PERCENT_FORMAT = "0.0%"
HEADER_FILL = "1F3864"
BAND_FILL = "F2F5FA"
NOTE_COLOUR = "595959"


class Book:
    """openpyxl, styled the same way every time: Arial, a dark header row, frozen panes, filters,
    money as numbers with two places, dates as dates, widths that fit, and text never run as a
    formula. A cell's value is a number, a date, text, or a formula our own code wrote."""

    def __init__(self) -> None:
        from openpyxl import Workbook

        self.workbook = Workbook()
        for sheet in list(self.workbook.worksheets):
            self.workbook.remove(sheet)

    def sheet(
        self,
        name: str,
        header: list[str],
        rows: list[list[object]],
        kinds: list[str] | None = None,
        notes: list[str] | None = None,
        widths: dict[int, float] | None = None,
        band: bool = True,
        total: dict[int, str] | None = None,
    ):
        """One table on its own sheet. `kinds` per column: text, money, count, date, percent, or
        formula (a text starting with = that our code wrote). Notes go under the table in grey.
        `total` puts a bold totals row under it: column index to `sum` or a label."""
        from openpyxl.styles import Alignment, Font, PatternFill
        from openpyxl.utils import get_column_letter

        sheet = self.workbook.create_sheet(_sheet_title(name))
        kinds = kinds or ["text"] * len(header)
        header_font = Font(name=FONT, bold=True, color="FFFFFF")
        header_fill = PatternFill("solid", fgColor=HEADER_FILL)
        body_font = Font(name=FONT)
        band_fill = PatternFill("solid", fgColor=BAND_FILL)
        sheet.append([str(name) for name in header])
        for cell in sheet[1]:
            cell.font = header_font
            cell.fill = header_fill
            cell.alignment = Alignment(vertical="center", wrap_text=True)
        lengths = [len(str(name)) for name in header]
        for index, values in enumerate(rows):
            line = []
            for column, value in enumerate(values):
                kind = kinds[column] if column < len(kinds) else "text"
                line.append(_cell_value(value, kind))
            sheet.append(line)
            row_number = index + 2
            for column, value in enumerate(values):
                cell = sheet.cell(row=row_number, column=column + 1)
                cell.font = body_font
                kind = kinds[column] if column < len(kinds) else "text"
                _format(cell, kind)
                if kind == "text" and isinstance(value, str) and value[:1] in "=@+-":
                    cell.data_type = "s"
                if band and index % 2 == 1:
                    cell.fill = band_fill
                if index < 400:
                    lengths[column] = max(lengths[column], len(_shown(value, kind)))
        last_row = len(rows) + 1
        if total:
            total_row = last_row + 1
            bold = Font(name=FONT, bold=True)
            for column in range(len(header)):
                cell = sheet.cell(row=total_row, column=column + 1)
                what = total.get(column)
                if what == "sum" and rows:
                    letter = get_column_letter(column + 1)
                    cell.value = f"=SUM({letter}2:{letter}{last_row})"
                    _format(cell, kinds[column])
                elif what is not None:
                    cell.value = what
                cell.font = bold
            last_row = total_row
        if rows:
            sheet.auto_filter.ref = f"A1:{get_column_letter(len(header))}{len(rows) + 1}"
        sheet.freeze_panes = "A2"
        for column, length in enumerate(lengths):
            sheet.column_dimensions[get_column_letter(column + 1)].width = (widths or {}).get(column, min(60, max(9, length + 2)))
        if notes:
            grey = Font(name=FONT, italic=True, color=NOTE_COLOUR)
            at = last_row + 2
            for note in notes:
                cell = sheet.cell(row=at, column=1, value=note)
                cell.font = grey
                cell.data_type = "s"
                at += 1
        return sheet

    def bar_chart(self, sheet, title: str, label_column: int, value_columns: list[int], rows: int, anchor: str, y_title: str = "", x_title: str = "", line: bool = False):
        """A native chart over a sheet's own cells (columns counted from 1, rows under the header)."""
        from openpyxl.chart import BarChart, LineChart, Reference

        chart = LineChart() if line else BarChart()
        chart.title = title
        chart.y_axis.title = y_title
        chart.x_axis.title = x_title
        chart.height, chart.width = 9, 18
        for column in value_columns:
            data = Reference(sheet, min_col=column, min_row=1, max_row=rows + 1)
            chart.add_data(data, titles_from_data=True)
        chart.set_categories(Reference(sheet, min_col=label_column, min_row=2, max_row=rows + 1))
        if len(value_columns) == 1:
            chart.legend = None
        sheet.add_chart(chart, anchor)
        return chart

    def save(self, path: str | Path) -> Path:
        path = Path(path)
        path.parent.mkdir(parents=True, exist_ok=True)
        self.workbook.save(path)
        return path


def _sheet_title(name: str) -> str:
    return re.sub(r"[\\/*?:\[\]]", "-", name)[:31]


def _cell_value(value: object, kind: str):
    if value is None:
        return None
    if kind == "money" and isinstance(value, int):
        return minor_decimal(value)
    if kind == "date" and isinstance(value, str):
        return parse_date(value) or value
    return value


def _format(cell, kind: str) -> None:
    if kind == "money":
        cell.number_format = MONEY_FORMAT
    elif kind == "count":
        cell.number_format = COUNT_FORMAT
    elif kind == "date":
        cell.number_format = DATE_FORMAT
    elif kind == "percent":
        cell.number_format = PERCENT_FORMAT


def _shown(value: object, kind: str) -> str:
    if value is None:
        return ""
    if kind == "money" and isinstance(value, int):
        return f"{minor_decimal(value):,}"
    if kind == "date":
        return "2026-01-01"
    return str(value)


def recalculate(path: str | Path) -> dict:
    """Formulas get their values (sandbox-recalc, IronCalc), so a phone shows them. Its JSON."""
    try:
        done = subprocess.run(["sandbox-recalc", str(path)], capture_output=True, text=True, timeout=300)
        return json.loads(done.stdout.strip().splitlines()[-1]) if done.stdout.strip() else {"outcome": "unreadable", "error": done.stderr[-300:]}
    except (OSError, subprocess.TimeoutExpired, json.JSONDecodeError) as error:
        return {"outcome": "unreadable", "error": str(error)}


# ---------------------------------------------------------------------------------------------
# A chart picture for the chat


def chart_png(
    path: str | Path,
    labels: list[str],
    series: dict[str, list[float]],
    title: str,
    y_label: str,
    kind: str = "bar",
    value_format: str = "{:,.0f}",
    subtitle: str | None = None,
) -> Path:
    """One message per chart: a title that states the finding, labelled axes with units, values on
    the bars when there are few, saved at 150 dpi. Look at it before handing it back."""
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    from matplotlib.ticker import FuncFormatter

    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    width = max(8.0, min(16.0, 0.55 * len(labels) + 4))
    figure, axes = plt.subplots(figsize=(width, 5.2), dpi=150)
    colours = ["#1F3864", "#C55A11", "#548235", "#7F6000", "#7030A0"]
    positions = list(range(len(labels)))
    count = max(1, len(series))
    step = 0.8 / count
    for index, (name, values) in enumerate(series.items()):
        if kind == "line":
            axes.plot(positions, values, marker="o", linewidth=2, color=colours[index % len(colours)], label=name)
        else:
            offsets = [p - 0.4 + step * (index + 0.5) for p in positions]
            bars = axes.bar(offsets, values, width=step * 0.92, color=colours[index % len(colours)], label=name)
            if len(labels) * count <= 16:
                for bar, value in zip(bars, values):
                    axes.annotate(value_format.format(value), (bar.get_x() + bar.get_width() / 2, bar.get_height()), ha="center", va="bottom", fontsize=8, xytext=(0, 2), textcoords="offset points")
    axes.set_xticks(positions)
    axes.set_xticklabels(labels, rotation=45 if len(labels) > 8 else 0, ha="right" if len(labels) > 8 else "center", fontsize=9)
    axes.set_ylabel(y_label)
    axes.yaxis.set_major_formatter(FuncFormatter(lambda value, _: f"{value:,.0f}"))
    axes.spines[["top", "right"]].set_visible(False)
    axes.grid(axis="y", alpha=0.3)
    axes.set_title(title, loc="left", fontsize=13, fontweight="bold")
    if subtitle:
        figure.text(0.01, 0.005, subtitle, fontsize=8, color="#595959")
    if count > 1:
        axes.legend(frameon=False)
    figure.tight_layout()
    figure.savefig(path, dpi=150, bbox_inches="tight")
    plt.close(figure)
    return path


# ---------------------------------------------------------------------------------------------
# The figures file our own code checks again (check_results)


def _booted_at() -> float:
    """When this machine started: a job has its machine to itself (HX22), so a file older than
    that was left in the project by an earlier job. 0 where there is no /proc/uptime."""
    try:
        with open("/proc/uptime", encoding="ascii") as handle:
            return time.time() - float(handle.read().split()[0])
    except (OSError, ValueError, IndexError):
        return 0.0


class Results:
    """`/workspace/results.json`: each figure with how it was worked out from a CSV table under the
    workspace, so our own code works every money figure out again before it is said. Figures that
    other scripts wrote in this same job are kept, unless this one writes the same id; a file an
    earlier job left in the project is written over whole.

    Its checks prove the tables were read right (CH-BALANCE-ANCHORED): a statement's running
    balance, a column against the total the person's own file states, and rows in equal rows out.
    Our code works each one out again, and every figure from a table a check covers is held when it
    does not hold. A check another script wrote is kept unless this one checks the same table."""

    def __init__(self, script: str, inputs: list[str]) -> None:
        self.script = script
        self.inputs = inputs
        self.figures: list[dict] = []
        self.checks: list[dict] = []

    def money(self, id: str, label: str, minor: int, currency: str, table: str | Path, column: str, where: list[dict] | None = None, op: str = "sum") -> dict:
        figure = {
            "id": id,
            "label": label[:160],
            "value": minor_text(minor),
            "unit": currency,
            "kind": "money",
            "decimals": 2,
            "derivation": {"file": str(table), "op": op, "column": column, "where": where or []},
        }
        self.figures.append(figure)
        return figure

    def count(self, id: str, label: str, value: int, table: str | Path, where: list[dict] | None = None) -> dict:
        figure = {"id": id, "label": label[:160], "value": str(value), "kind": "count", "decimals": 0, "derivation": {"file": str(table), "op": "count", "where": where or []}}
        self.figures.append(figure)
        return figure

    def check_balance(
        self,
        table: str | Path,
        balance: str,
        amount: str,
        order: str | None = None,
        where: list[dict] | None = None,
        opening: dict | None = None,
        closing: dict | None = None,
        owed: bool = False,
    ) -> dict:
        """A statement's rows run from one stated balance to the next. `amount` is signed, money in
        positive; a row with no balance printed is summed into the next. `opening` and `closing` are
        `stated(...)`: the balances as the person's own file writes them, where it does."""
        check = {"check": "balance", "file": str(table), "amount": amount, "balance": balance, "where": where or [], "owed": owed}
        if order:
            check["order"] = order
        if opening:
            check["opening"] = opening
        if closing:
            check["closing"] = closing
        self.checks.append(check)
        return check

    def check_total(self, table: str | Path, column: str, total: dict, where: list[dict] | None = None) -> dict:
        """A column comes to the total the person's own file states (`stated(...)`), without its sign."""
        check = {"check": "total", "file": str(table), "column": column, "where": where or [], "total": total}
        self.checks.append(check)
        return check

    def check_rows(self, read: str | Path, kept: str | Path, removed: str | Path | None = None, line: str | None = None) -> dict:
        """Rows in equal rows out: every row read is kept or listed as removed, by its `line`."""
        check: dict = {"check": "rows", "read": {"file": str(read)}, "kept": {"file": str(kept)}}
        if removed is not None:
            check["removed"] = {"file": str(removed)}
        if line:
            check["line"] = line
        self.checks.append(check)
        return check

    def save(self, path: Path = RESULTS) -> Path:
        mine = {figure["id"] for figure in self.figures}
        checked = {table for check in self.checks for table in _tables_of(check)}
        earlier: list[dict] = []
        earlier_checks: list[dict] = []
        inputs = list(self.inputs)
        if path.exists() and path.stat().st_mtime >= _booted_at() - 1:
            try:
                old = json.loads(path.read_text(encoding="utf-8"))
                earlier = [figure for figure in old.get("figures", []) if figure.get("id") not in mine]
                earlier_checks = [check for check in old.get("checks", []) if isinstance(check, dict) and not checked.intersection(_tables_of(check))]
                inputs = list(dict.fromkeys([*old.get("inputs", []), *inputs]))
            except (OSError, json.JSONDecodeError):
                earlier = []
                earlier_checks = []
        figures = (earlier + self.figures)[-60:]
        checks = (earlier_checks + self.checks)[-12:]
        body = {"figures": figures, "checks": checks, "inputs": inputs[:40], "script": self.script}
        path.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile("w", dir=path.parent, delete=False, encoding="utf-8", suffix=".tmp") as handle:
            json.dump(body, handle, ensure_ascii=False, indent=1)
        os.replace(handle.name, path)
        return path


def stated(written: str, file: str | Path) -> dict:
    """An amount as the person's own file writes it, and that file: what a check is anchored to.
    Our code finds its digits in that file before it checks anything against it."""
    return {"written": str(written).strip()[:60], "in": str(file)}


def _tables_of(check: dict) -> list[str]:
    """The tables a check covers, by the paths it names."""
    if check.get("check") == "rows":
        return [str(part.get("file")) for part in (check.get("read"), check.get("kept"), check.get("removed")) if isinstance(part, dict)]
    return [str(check.get("file"))]


def where_in(column: str, values: list[str]) -> list[dict]:
    """A figure's condition for a list of values, split so no list holds more than 60."""
    if len(values) <= 60:
        return [{"column": column, "in": values}]
    raise ValueError("a figure's condition takes at most 60 values: work it out from a table of its own")


def finish(payload: dict) -> None:
    """What the script hands the agent: one JSON object on stdout, short enough to read whole."""
    print(json.dumps(payload, ensure_ascii=False, indent=None, default=str))
