"""Recalculates a workbook's formulas and stores their values in the file (decision HX52).

    sandbox-recalc <file.xlsx> [--timeout 30] [--dry-run]

openpyxl writes formulas with no cached values, so a sheet that is opened in a
preview, read by pandas or read with `data_only=True` shows nothing where every
formula is. This evaluates the whole workbook with IronCalc (Apache-2.0 or MIT,
in-process, no LibreOffice) and writes each formula cell's value next to its
formula, in place. It changes nothing else: every other part of the file is
copied as it was, so charts, pivots, validation, styles and macros survive. The
workbook is also marked to recalculate when Excel opens it.

It prints one JSON object, in the shape the Office skill reads:

- `status`: `success`, or `errors_found` when a formula evaluates to an error;
- `total_formulas`, `total_errors`, and `error_summary` naming up to 100 cells
  per error, with `locations_truncated` saying how many it left out;
- `unsupported_functions`: functions IronCalc does not evaluate, with their
  cells. Those cells keep whatever value they had: rewrite them with functions
  it does evaluate, or say the values appear only once Excel recalculates;
- `kept_external`: formulas that read another workbook. Their saved values are
  the only copy of that data, so they are kept, never recalculated.

`outcome` is `ok`, `errors_found` or `unsupported` when it ran, and then the
file is written unless --dry-run; anything else means nothing was written.
"""

from __future__ import annotations

import argparse
import os
import re
import signal
import tempfile
import zipfile
from pathlib import Path

from lxml import etree

from .common import finish

MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
PKG_REL = "http://schemas.openxmlformats.org/package/2006/relationships"
WORKSHEET = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet"
NS = {"m": MAIN, "r": REL}

PARSER = etree.XMLParser(resolve_entities=False, no_network=True, huge_tree=True, remove_blank_text=False)
EXTERNAL = re.compile(r"\[\d+\]")
FUNCTION = re.compile(r"(?<![A-Z0-9_.])([A-Z][A-Z0-9_.]*)\s*\(")
CELL = re.compile(r"^([A-Z]{1,3})(\d+)$")
MAX_LOCATIONS = 100
ENGINE_ERRORS = {"#N/IMPL!"}


class TimedOut(Exception):
    pass


def cell_position(reference: str) -> tuple[int, int]:
    match = CELL.match(reference)
    if not match:
        raise ValueError(f"not a cell reference: {reference}")
    column = 0
    for letter in match.group(1):
        column = column * 26 + (ord(letter) - 64)
    return int(match.group(2)), column


def sheet_parts(archive: zipfile.ZipFile) -> list[tuple[str, str]]:
    """(sheet name, part name) for each worksheet, in the workbook's order."""
    workbook = etree.fromstring(archive.read("xl/workbook.xml"), PARSER)
    rels = etree.fromstring(archive.read("xl/_rels/workbook.xml.rels"), PARSER)
    targets = {
        rel.get("Id"): rel.get("Target")
        for rel in rels.findall(f"{{{PKG_REL}}}Relationship")
        if rel.get("Type") == WORKSHEET
    }
    parts = []
    for sheet in workbook.findall("m:sheets/m:sheet", NS):
        target = targets.get(sheet.get(f"{{{REL}}}id"))
        if target is None:
            parts.append((sheet.get("name"), ""))  # a chart sheet or a dialog: no cells
            continue
        part = target.lstrip("/") if target.startswith("/") else f"xl/{target}"
        parts.append((sheet.get("name"), os.path.normpath(part).replace(os.sep, "/")))
    return parts


def set_value(cell, value, kind: str) -> None:
    """Write `<v>` after the formula, with the type attribute Excel expects."""
    for old in cell.findall("m:v", NS) + cell.findall("m:is", NS):
        cell.remove(old)
    v = etree.Element(f"{{{MAIN}}}v")
    if kind == "Number":
        cell.attrib.pop("t", None)
        v.text = repr(float(value)) if not float(value).is_integer() else str(int(value)) if abs(value) < 1e15 else repr(float(value))
    elif kind == "LogicalValue":
        cell.set("t", "b")
        v.text = "1" if value else "0"
    elif kind == "ErrorValue":
        cell.set("t", "e")
        v.text = str(value)
    else:
        cell.set("t", "str")
        v.text = str(value)
    formula = cell.find("m:f", NS)
    formula.addnext(v)


def recalculate(path: Path, dry_run: bool) -> dict:
    import ironcalc

    with zipfile.ZipFile(path) as archive:
        names = set(archive.namelist())
        if "xl/workbook.xml" not in names:
            finish("unreadable", error="not an Excel workbook: it has no xl/workbook.xml")
        parts = sheet_parts(archive)
        try:
            model = ironcalc.load_from_xlsx(str(path), "en", "UTC")
        except Exception as error:  # IronCalc's own parse error, whatever its class
            finish("unsupported", error=f"the engine could not load this workbook: {error}")
        model.evaluate()
        engine_names = [p["name"] for p in model.get_worksheets_properties()]
        if engine_names != [name for name, _ in parts]:
            finish("unsupported", error="the engine read the sheets in another order; nothing was written")

        total = errors = kept = 0
        summary: dict[str, list[str]] = {}
        unsupported: dict[str, list[str]] = {}
        changed: dict[str, bytes] = {}
        for index, (sheet_name, part) in enumerate(parts):
            if not part or part not in names:
                continue
            tree = etree.fromstring(archive.read(part), PARSER)
            shared: dict[str, str] = {}
            touched = False
            for cell in tree.iterfind("m:sheetData/m:row/m:c", NS):
                formula = cell.find("m:f", NS)
                if formula is None:
                    continue
                total += 1
                text = formula.text or ""
                if formula.get("t") == "shared" and formula.get("si") is not None:
                    if text:
                        shared[formula.get("si")] = text
                    else:
                        text = shared.get(formula.get("si"), "")
                where = f"{sheet_name}!{cell.get('r')}"
                if EXTERNAL.search(text):
                    kept += 1
                    continue
                row, column = cell_position(cell.get("r"))
                value = model.get_cell_value(index, row, column)
                kind = str(model.get_cell_type(index, row, column)).rsplit(".", 1)[-1]
                if kind == "ErrorValue" and value in ENGINE_ERRORS:
                    for name in sorted(set(FUNCTION.findall(text.upper()))) or ["(unknown)"]:
                        unsupported.setdefault(name, []).append(where)
                    continue
                if kind == "ErrorValue":
                    errors += 1
                    summary.setdefault(str(value), []).append(where)
                if value is None:
                    value, kind = "", "Text"
                set_value(cell, value, kind)
                touched = True
            if touched:
                changed[part] = etree.tostring(tree, xml_declaration=True, encoding="UTF-8", standalone=True)

        workbook = etree.fromstring(archive.read("xl/workbook.xml"), PARSER)
        calc = workbook.find("m:calcPr", NS)
        if calc is None:
            calc = etree.SubElement(workbook, f"{{{MAIN}}}calcPr")
            # calcPr belongs after definedNames and before the rest; Excel tolerates the end too.
        calc.set("fullCalcOnLoad", "1")
        changed["xl/workbook.xml"] = etree.tostring(workbook, xml_declaration=True, encoding="UTF-8", standalone=True)

        written = False
        if not dry_run and changed:
            handle, temporary = tempfile.mkstemp(dir=path.parent, prefix=".recalc-", suffix=".xlsx")
            os.close(handle)
            try:
                with zipfile.ZipFile(temporary, "w") as out:
                    for info in archive.infolist():
                        data = changed.get(info.filename)
                        out.writestr(info, data if data is not None else archive.read(info.filename))
                os.replace(temporary, path)
                written = True
            finally:
                if os.path.exists(temporary):
                    os.remove(temporary)

    truncated = sum(max(0, len(cells) - MAX_LOCATIONS) for cells in summary.values())
    return {
        "status": "errors_found" if errors else "success",
        "engine": f"ironcalc {getattr(ironcalc, '__version__', '0.9.1')}",
        "total_formulas": total,
        "total_errors": errors,
        "error_summary": {
            error: {"count": len(cells), "locations": cells[:MAX_LOCATIONS]} for error, cells in sorted(summary.items())
        },
        "locations_truncated": truncated,
        "unsupported_functions": {name: cells[:MAX_LOCATIONS] for name, cells in sorted(unsupported.items())},
        "kept_external": kept,
        "written": written,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=(__doc__ or "").strip().split("\n")[0] or None)
    parser.add_argument("file", type=Path)
    parser.add_argument("timeout", nargs="?", type=int, default=None, help="seconds (also --timeout)")
    parser.add_argument("--timeout", dest="timeout_option", type=int, default=30)
    parser.add_argument("--dry-run", action="store_true", help="report, and write nothing")
    args = parser.parse_args()
    seconds = args.timeout or args.timeout_option
    if not args.file.is_file():
        finish("unreadable", error=f"no such file: {args.file}")
    if args.file.suffix.lower() not in {".xlsx", ".xlsm", ".xltx", ".xltm"}:
        finish("unsupported", error="only .xlsx, .xlsm, .xltx and .xltm can be recalculated; save a .xls or .csv as .xlsx first")

    def on_alarm(_signum, _frame):
        raise TimedOut()

    signal.signal(signal.SIGALRM, on_alarm)
    signal.alarm(seconds)
    try:
        result = recalculate(args.file, args.dry_run)
    except TimedOut:
        finish("timeout", error=f"recalculation took longer than {seconds} s; nothing was written")
    except zipfile.BadZipFile:
        finish("unreadable", error="not a readable Office file (it is not a ZIP archive)")
    finally:
        signal.alarm(0)
    outcome = "unsupported" if result["unsupported_functions"] else ("errors_found" if result["total_errors"] else "ok")
    finish(outcome, **result)


if __name__ == "__main__":
    main()
