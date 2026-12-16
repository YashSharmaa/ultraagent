---
description: "Use for data work at full size: CSV or Excel exports, sales or orders, card or bank exports, expense tables; clean, group, total, compare months, find who stopped buying, outliers or duplicates, and chart the result. Has ready scripts for cleaning a messy export and for grouping orders by customer."
---

# Data at full size

pandas, DuckDB, Polars, numpy, scipy, scikit-learn, matplotlib and seaborn are installed. Ready scripts are in `scripts/` next to this file (`$HOME/.agents/skills/data/scripts/`). Each reads the whole file, works money in exact minor units, writes its files to `/workspace/out` and its money figures to `/workspace/results.json`, and prints one JSON object whose `says` lines are the facts for your reply.

## Ready scripts

| Job                                                                                                                                                | Run                                                                                                         |
| -------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| **Clean a messy export** and total spending by month (title rows, a repeated header, a totals row, a bad encoding, mixed date formats, duplicates) | `python ~/.agents/skills/data/scripts/clean.py /workspace/in/<file>.csv [--currency INR]`                   |
| **Group orders by customer**: lifetime value, first and last order, who stopped buying and who is only seasonal                                    | `python ~/.agents/skills/data/scripts/customers.py /workspace/in/<orders>.csv [--recent 3] [--regular 0.9]` |

- `clean.py` keeps every row of theirs that is not an exact copy, removes and lists each exact duplicate with the line it copies, keeps and flags near-duplicates (same day, merchant and amount, another reference), checks the file's own totals row, and nets refunds from the same merchant. It writes `<name>-cleaned.csv`, `<name>-cleaned.xlsx` (Cleaned, By month with a chart, What I changed) and a chart picture, and two checks our own code works out again: every row read is kept or listed as removed (`rows`), and the kept rows come to the file's own total (`total`).
- `customers.py` reads 60,000 rows in seconds. "Stopped buying" means bought in at least 90% of months up to the last 3 and nothing since; seasonal customers (one or two calendar months, two years or more) are left out with the reason. Change `--recent` and `--regular` when they ask for another rule, and say the rule you used. It writes a workbook (Stopped buying, Seasonal (left out), Customers, By month with a chart, Notes) and a chart picture.
- Column names are found by their headers; when one is not found the script says so and lists the columns: pass `--date`, `--amount`, `--customer` and the like.
- Both read dates by one rule for the whole column (day first when a date like 13/04/2026 shows it, else the default) and say which. Put that in your reply.

After a script: `check_results`, open the chart picture with `read_file` and look at it, then `hand_back_file` the files in the order it lists them (the picture first). Build the reply from `says`: those numbers are in the files.

## When you write your own code

The scripts' helpers are yours to import:

```python
import sys, pathlib
sys.path.insert(0, str(pathlib.Path.home() / ".agents/skills/data/scripts"))
import datakit
```

- **Whole file, never a sample.** Print the row count you read and the row count you used; when rows are dropped, say how many and why.
- **Money is exact**: `datakit.parse_money` (in `scripts/`) reads `2,015.10 Dr`, `(45.00)`, `₹1,23,456.00` and `1.234,56` into integer minor units; or parse amounts as `Decimal` from `dtype=str`. Never floats, and check the parts add up to the whole.
- **Messy exports**: `datakit.read_table(path)` finds the real header row, fixes a mangled `â‚¹`, and takes out a repeated header and a totals row, listing each with its line. Keep the original column next to any cleaned one until the end.
- **Big files**: DuckDB reads CSV and Parquet straight from disk (`duckdb.sql("select ... from 'in.csv'")`); set its threads with `SET threads = <SANDBOX_THREADS>` (the variable is in the environment). Polars is fast for wide frames.
- **Charts**: `datakit.chart_png` or matplotlib (non-interactive already). One message per chart, a title that states the finding, labelled axes with units, `savefig(path, dpi=150, bbox_inches="tight")`. Open the PNG with `read_file` and look at it before handing it back.
- **Workbooks**: `datakit.Book` writes the house style (Arial, a dark header row, frozen panes, filters, money with two places, dates as dates, text never run as a formula) and native charts; `datakit.recalculate` gives formulas their values.
- **Checks**: a duplicate check on the key columns, the date range covered, and totals by month that add up to the grand total. Put each figure you will state in `/workspace/results.json` (`datakit.Results`), from your code, never typed by hand, with the checks that prove you read the file right: `results.check_balance` for a running balance, `results.check_total` against a total the file states (`datakit.stated(written, path)`: the amount exactly as the file writes it), and `results.check_rows` for rows in equal rows out. A figure from a table whose check fails is held.
