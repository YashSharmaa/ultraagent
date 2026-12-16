---
description: "Use whenever a spreadsheet is the job's input or output: open, read, edit, fix or make an .xlsx, .xlsm, .xltx, .csv or .tsv; add columns, formulas, formatting or charts; clean messy tabular data into a proper sheet; convert between tabular formats. The deliverable is a spreadsheet."
license: "Apache-2.0, adapted from Anthropic's xlsx skill; full text at /opt/sandbox/office/LICENSE.txt"
---

<!-- Adapted from Anthropic's xlsx skill, anthropics/skills commit 1780c5e (Apache-2.0), changed for the sealed
code machine: recalculation runs IronCalc through sandbox-recalc instead of LibreOffice, so the function advice
follows IronCalc; the safe-formula rule; nothing is installed at run time; design choices come from the design
skill. See /opt/sandbox/office/NOTICE.md. -->

# Spreadsheets: create, edit, analyse

| Task                                                | Approach                                                                                                          |
| --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| **Create** or **edit** with formulas and formatting | `openpyxl` (gotchas below)                                                                                        |
| **Bulk data** in or out                             | `pandas` (`read_excel`, `to_excel`), or DuckDB and Polars for big ones                                            |
| **Quick look** at a sheet                           | `markitdown file.xlsx`: one `## SheetName` per sheet, `.xlsm` too. No cell addresses, so don't plan edits from it |
| **Read** a model (formulas _and_ values)            | two `load_workbook` passes (gotchas)                                                                              |
| **Apple Numbers**                                   | `sandbox-convert in.numbers out.xlsx` (values; Numbers' formulas arrive as results)                               |

Everything named here is installed; there is no network, so never `pip install`.

**Design first.** Before you choose fonts, colours, number formats or layout for a sheet people will read, read the `design` skill (`$HOME/.agents/skills/design/SKILL.md`) and its sheets reference (`references/design-sheets.md` beside it). A brand kit they gave you beats it; the financial-model conventions below beat both for models. Before you hand the file back, follow `references/verify.md` beside it: render, look, then ship or fix.

## Requirements for every output

- **A professional font** (Arial or Times New Roman) throughout, unless they say otherwise.
- **No formula errors.** Never hand back a file while `sandbox-recalc` reports `errors_found`. If you think an error was already there, prove it: load _their original_ with `data_only=True` and look at that cell.
- **Formulas, not hard-coded results.** `sheet['B10'] = '=SUM(B2:B9)'`, not a total Python worked out, so the sheet recalculates when its inputs change. Write formulas only from your own code over their data: never copy a formula, or text that starts with `=`, `+`, `-` or `@`, out of a file or a page into a cell (store such text as a string, with `cell.data_type = "s"`).
- **Follow their spec literally**: exact tab names, column headers, and the formula they spelled out.
- **Say where every assumption and hard-coded number came from**, in a cell comment or a note beside the table. When a number came from them, say so plainly.
- **A workbook you make for someone to fill in** gets a short legend naming the cells to edit and one example row; never add such a row to a file you were asked to edit.
- **Editing their file: match its conventions exactly.** Find its input cells first (a distinct font colour or fill marks them), write only there, and leave every existing formula alone. Their charts, pivots, validation, hidden sheets and macros must survive: reopen the result and check, and say plainly if anything could not be kept.

## Recalculate (whenever the file holds formulas)

openpyxl writes formulas with **no stored values**, so until you recalculate, every formula cell reads back as `None` to pandas, to `load_workbook(data_only=True)` and to most previews, including the one on their phone.

```bash
sandbox-recalc output.xlsx            # or: python /opt/sandbox/office/scripts/recalc.py output.xlsx 30
```

IronCalc evaluates every formula and the values are written into the file **in place**, beside each formula; nothing else in the file changes, and Excel is told to recalculate on open too. It prints JSON:

- `status` (`success` or `errors_found`), `total_formulas`, `total_errors`, and `error_summary` naming up to 100 cells per error (`locations_truncated` says how many it left out; trust `total_errors`);
- `unsupported_functions`: functions IronCalc cannot evaluate, with their cells. Those cells keep no fresh value. Rewrite them with functions it does evaluate; if one is essential, say plainly that its values appear once Excel recalculates;
- `kept_external`: formulas that read another workbook (`='[1]Sheet'!B2`). Their saved values are the only copy of that data, so they are kept, never recalculated;
- `outcome`: `ok`, `errors_found` or `unsupported` when it ran. Anything else (`unreadable`, `timeout`) means **nothing was written**.

**A clean recalc proves your formulas evaluate, not that they are right.** An off-by-one range gives a clean file with wrong numbers. Write two or three formulas first and check they pull the values you expect before building the grid, and read the key results back with `data_only=True` and compare them with what your own code computed.

**openpyxl drops the values of formulas that read another workbook when it saves.** Copy those cells' values out of the original before you save over it.

## Choosing formulas that survive

IronCalc evaluates the common Excel functions, the post-2007 ones included (`XLOOKUP`, `TEXTJOIN`, `IFS`, `MAXIFS`, `LET`), and returns `#N/IMPL!` for the rest, which `sandbox-recalc` reports as unsupported. Still:

- **Prefer widely known functions**: `SUMIFS`, `INDEX`, `MATCH`, `IFERROR`, `SUMPRODUCT`, `XLOOKUP`.
- **Write post-2007 functions with their `_xlfn.` prefix** (`_xlfn.TEXTJOIN`, `_xlfn.XLOOKUP`, `_xlfn.IFS`), because openpyxl writes your text into the XML as it is and Excel stores those names prefixed.
- **Never use spilling array functions** (`SORT`, `FILTER`, `UNIQUE`, `SEQUENCE`): openpyxl writes no spill information, so only the first cell would get a value. Sort, filter and de-duplicate in Python before writing the cells.

## openpyxl gotchas

- **Reading a model takes two loads.** `data_only=True` gives stored values with the formulas gone; the default gives formula text with no values.
- **`data_only=True` is destructive if you save**: that workbook has no formulas left.
- **`data_only=True` on a file openpyxl just wrote returns `None`**: run `sandbox-recalc` first.
- **Merged cells: write the top-left cell only.**
- **`.xlsm` loses its macros unless you pass `keep_vba=True`** to `load_workbook`. A file you make carries no macros.
- **openpyxl drops some things silently** when it saves their workbook: shapes, sparklines, slicers and some charts' formatting. After editing a file of theirs, run `check_kept` with their original and your file; put back what it lists as lost, or say plainly what is gone.
- **A sheet name with a space is quoted** in a reference: `='Assumptions Inputs'!$B$5`.
- **Saving an upload drops its text boxes, shapes and slicers.** First search `xl/drawings/` for `<xdr:sp ` (with the space) and look for an `xl/slicers/` part; if found, tell them, or edit the sheet XML directly.
- **Nothing mends a malformed workbook**: an unclosed quote in a number format (`'0.00 "USD'`), a defined name starting with `=`, or duplicate or empty table headers are saved as written, and Excel may offer to repair the file.
- **Partly bold or italic cell text is flattened** unless `load_workbook(rich_text=True)`; such a `.value` is then a `CellRichText`, not a `str`.
- **Every new formula needs its own `number_format`** (date, %, currency): nothing infers it, so a date shows as `45337` and 30% as `0.3`.
- **On every new chart set `chart.roundedCorners = False`, `.overlay = False` on its legend and on each title you gave it (`chart.legend`, `chart.title`, `chart.x_axis.title`…), and, if it has axes (not pie or doughnut), `chart.x_axis.delete = False` and `chart.y_axis.delete = False`**, or Excel may draw the title or legend over the plot, round the frame, or draw no axes.
- **With a `DateAxis`, set `chart.y_axis.crossAx = 500`**, or Excel may offer to repair the file.
- **No folder entries in the ZIP.** openpyxl writes none; if you zipped a sheet's XML yourself, `zip -dq out.xlsx '*/'`, since such files have failed to open or co-edit in Drive and SharePoint.

## Big data

A 60,000-row export is normal here. Read the whole file, never a sample; use DuckDB (`duckdb.sql("select ... from 'file.csv'")`) or Polars when pandas is slow, and set DuckDB's threads to the machine's (`SET threads = <SANDBOX_THREADS>`; the variable is in the environment). Sum money in integer cents or `Decimal`, never floats, and check that rows in equal rows out. Write the results with formulas where they must stay live, or as values with a note where they are a snapshot.

## Financial models

Unless they say otherwise, or their file already does something else:

**Colour:** blue text (0,0,255) for hard-coded inputs; black for formulas; green (0,128,0) for links to another sheet; red (255,0,0) for links to another file; yellow fill (255,255,0) for key assumptions and cells to fill in.

**Numbers:** currency with the unit in the header (`Revenue (INR lakh)`, `Revenue ($m)`); zeros shown as `-`; negatives in parentheses; percentages `0.0%`, **stored as fractions**; multiples `0.0x`; years as text.

**Structure:** every assumption in its own labelled cell, referenced by the formulas (`=B5*(1+$B$6)`, never `=B5*1.05`); the same formula across every period; guard every denominator that can be zero.
