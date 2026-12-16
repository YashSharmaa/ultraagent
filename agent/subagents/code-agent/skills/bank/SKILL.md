---
description: "Use for bank or card statements: find duplicate payments, lookalike or first-time payees, price changes and spikes; total subscriptions by month to the cent; check the balance runs; and make a cleaned, categorised workbook with a chart. Takes CSV, Excel or text PDF statements, several months at once, with their invoices."
---

# Bank statements, at an accountant's depth

One script does the review, and says what it found in plain words:

```bash
python ~/.agents/skills/bank/scripts/review.py /workspace/in/<statement>.csv [/workspace/in/<another>.pdf ...] \
    [--invoice /workspace/in/<invoice>.pdf ...] [--currency USD] [--name bank-review]
```

- **Statements**: CSV or Excel exports, or text PDFs (one transaction a line: date, description, amount, balance), several at once, such as three monthly PDFs. A locked PDF is opened with `unlock_file` first.
- **Invoices**: pass every invoice they sent with `--invoice`. A payee one or two letters off the supplier an invoice names is the classic invoice-fraud pattern, and the script checks every payee against them.
- **Every row is kept**: the Transactions tab has all of them, each with its statement and line or page. Opening and closing balance lines, and anything it could not read, are listed under `not_transactions`, never dropped quietly. `rows_read` equals `rows_out` plus `rows_removed`.

What it finds, ranked by what to check first (`findings`, and the Findings tab):

1. a **lookalike payee** (against the invoices, or a payee paid before);
2. a **large first-time payee**, and whether it was a weekend;
3. a **possible duplicate**: the same payee and amount within 3 days;
4. a subscription's **price change**, and a **spike** well above a payee's usual;
5. a **balance break**: the running balance does not follow, so a row is missing or changed.

**Subscriptions** are payees charged a repeated, fixed amount in two months or more (rent, payroll, loans, tax and transfers are not), by month, with and without a duplicate charge.

## What it writes

- `<name>.xlsx`: Transactions, Monthly summary (live formulas over Transactions, recalculated, with a native chart), Subscriptions (live formulas, with a "Without duplicate charges" row) and Findings, in the house style. The script reads the recalculated file back and says whether its figures match the code's (`read_back`).
- `<name>-by-month.png`: money in and spending by month, the title stating the peak.
- `/workspace/results.json`: subscriptions, spending and money in by month, and each finding's amount, each worked out from `/workspace/work/<name>/transactions.csv`, and a balance check for each statement that prints balances: our own code runs the balance through that table, from the statement's opening balance to its closing one where it states them, and holds every figure if it does not run. Run `check_results` and cite what it confirms; a figure `held_by` the balance means a row is missing or misread, in the statement or in our reading of it: say so, and do not state the figure.

## Their money desk

When the assignment asks to keep or track the subscriptions on their money desk (or money card), run the script with `--name money-desk`, then call `keep_money_items` with `name: money-desk`. It reads `/workspace/work/money-desk/subscriptions.json` (each subscription with its newest charge, a price change and the statement line it came from), checks every line against the statement, and keeps those that hold. Say in one line how many are on their money card; never list a card or account number.

## The reply

- Build it from `says`, in its order: the two things to check first, then the rest, then that these are **leads to verify, not confirmed fraud**, then the subscriptions by month. Its numbers are in the workbook.
- Hand back the picture first, then the workbook (`hand_back_file`, in the order `files` lists them).
- Never print a full card or account number. If a statement holds one, the workbook keeps it as written but your reply does not.
