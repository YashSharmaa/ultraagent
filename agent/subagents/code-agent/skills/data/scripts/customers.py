"""Groups an orders export by customer, at full size, and finds the regular customers who stopped.

    python ~/.agents/skills/data/scripts/customers.py /workspace/in/<orders>.csv
        [--recent 3] [--regular 0.9] [--min-history 6] [--currency INR]
        [--customer COL] [--name COL] [--date COL] [--amount COL] [--out /workspace/out] [--name-as <stem>]

Every row is read (60,000 is normal), amounts in exact minor units, a refund row's negative
amount netted. Per customer: orders, lifetime value, first and last order, the months they bought.

- **Stopped buying**: bought in at least `--regular` of the months from their first order up to
  the last `--recent` months of the file, over at least `--min-history` months, and nothing since.
- **Seasonal, left out**: everything they bought falls in one or two calendar months, over at
  least two years (every December, say). They are not counted as stopped, and the reason is said.

It writes a workbook (Stopped buying, Seasonal (left out), Customers, By month with a native chart,
Notes), a chart picture of what the stopped customers spent each month, work tables, and the money
figures to /workspace/results.json for check_results. It prints one JSON object with `says`.
"""

from __future__ import annotations

import argparse
import re
import sys
from collections import defaultdict
from datetime import date
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import datakit  # noqa: E402


def month_of(day: date) -> str:
    return f"{day.year:04d}-{day.month:02d}"


def months_between(first: str, last: str) -> list[str]:
    year, month = map(int, first.split("-"))
    end_year, end_month = map(int, last.split("-"))
    out = []
    while (year, month) <= (end_year, end_month):
        out.append(f"{year:04d}-{month:02d}")
        month += 1
        if month == 13:
            year, month = year + 1, 1
    return out


def main() -> None:
    parser = argparse.ArgumentParser(description=(__doc__ or "Groups an orders export by customer.").splitlines()[0])
    parser.add_argument("input", type=Path)
    parser.add_argument("--recent", type=int, default=3, help="months at the end of the file with no order")
    parser.add_argument("--regular", type=float, default=0.9, help="share of months bought in before that")
    parser.add_argument("--min-history", type=int, default=6)
    parser.add_argument("--currency")
    parser.add_argument("--customer")
    parser.add_argument("--name")
    parser.add_argument("--date")
    parser.add_argument("--amount")
    parser.add_argument("--out", type=Path, default=datakit.WORKSPACE / "out")
    parser.add_argument("--name-as")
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
    customer_i = datakit.find_column(header, "customer", args.customer)
    name_i = datakit.find_column(header, "customer_name", args.name)
    date_i = datakit.find_column(header, "date", args.date)
    amount_i = datakit.find_column(header, "amount", args.amount)
    if customer_i is None or date_i is None or amount_i is None:
        datakit.finish({"outcome": "unreadable", "error": "could not tell the customer, date and amount columns apart: name them with --customer, --date and --amount", "columns": header})
        return
    currency = args.currency
    if currency is None:
        currency_i = next((index for index, name in enumerate(header) if name.strip().lower() == "currency"), None)
        if currency_i is not None:
            seen = {row.cells[currency_i].strip().upper() for row in table.rows[:500] if row.cells[currency_i].strip()}
            currency = seen.pop() if len(seen) == 1 else None
    rule = datakit.date_order(table.values(date_i))

    removed: list[dict] = []
    customers: dict[str, dict] = {}
    by_month: dict[str, dict] = defaultdict(lambda: {"orders": 0, "minor": 0, "buyers": set()})
    order_rows: list[tuple[str, str, int]] = []
    for row in table.rows:
        cells = row.cells
        who = cells[customer_i].strip()
        day = datakit.parse_date(cells[date_i], rule.dayfirst)
        minor = datakit.parse_money(cells[amount_i])
        if not who or day is None or minor is None:
            removed.append({"line": row.line, "why": "its customer, date or amount could not be read", "cells": cells[:6]})
            continue
        month = month_of(day)
        entry = customers.get(who)
        if entry is None:
            entry = customers[who] = {"id": who, "name": "", "orders": 0, "minor": 0, "first": day, "last": day, "months": set()}
        if name_i is not None and not entry["name"]:
            entry["name"] = cells[name_i].strip()
        entry["orders"] += 1
        entry["minor"] += minor
        entry["first"] = min(entry["first"], day)
        entry["last"] = max(entry["last"], day)
        entry["months"].add(month)
        bucket = by_month[month]
        bucket["orders"] += 1
        bucket["minor"] += minor
        bucket["buyers"].add(who)
        order_rows.append((who, month, minor))

    if not customers:
        datakit.finish({"outcome": "unreadable", "error": "no row could be read", "removed": removed[:20]})
        return
    all_months = months_between(min(by_month), max(by_month))
    recent = all_months[-args.recent :] if args.recent > 0 else []
    before_end = all_months[-args.recent - 1] if len(all_months) > args.recent else None

    stopped, seasonal = [], []
    for entry in customers.values():
        first_month = month_of(entry["first"])
        history = months_between(first_month, before_end) if before_end and first_month <= before_end else []
        bought_before = [month for month in history if month in entry["months"]]
        share = len(bought_before) / len(history) if history else 0.0
        calendar = sorted({int(month[5:]) for month in entry["months"]})
        years = sorted({month[:4] for month in entry["months"]})
        span = months_between(first_month, month_of(entry["last"]))
        entry["share"] = share
        entry["history"] = len(history)
        if len(calendar) <= 2 and len(years) >= 2 and len(entry["months"]) / max(1, len(span)) <= 0.5:
            names = " and ".join(date(2000, number, 1).strftime("%B") for number in calendar)
            next_due = min(
                (f"{int(year) + 1}-{number:02d}" for year in years[-1:] for number in calendar),
                default=None,
            )
            entry["status"] = "Seasonal"
            entry["why"] = f"buys only in {names} ({', '.join(years)}); not due again until {datakit.month_words(next_due, long=True)}" if next_due else f"buys only in {names}"
            seasonal.append(entry)
        elif not entry["months"].intersection(recent) and len(history) >= args.min_history and share >= args.regular:
            entry["status"] = "Stopped buying"
            stopped.append(entry)
        elif entry["months"].intersection(recent):
            entry["status"] = "Buying"
        else:
            entry["status"] = "Occasional, none lately"
    stopped.sort(key=lambda entry: (-entry["minor"], entry["id"]))
    seasonal.sort(key=lambda entry: entry["id"])

    stem = args.name_as or re.sub(r"[^\w.-]+", "-", args.input.stem).strip("-") + "-customers"
    work = datakit.WORKSPACE / "work" / stem
    orders_table = datakit.write_csv(work / "orders.csv", ["customer", "month", "amount"], [[who, month, datakit.minor_text(minor)] for who, month, minor in order_rows])
    customer_table = datakit.write_csv(
        work / "customers.csv",
        ["customer", "status", "orders", "lifetime_value", "first_order", "last_order", "months_bought"],
        [[e["id"], e["status"], e["orders"], datakit.minor_text(e["minor"]), e["first"].isoformat(), e["last"].isoformat(), len(e["months"])] for e in customers.values()],
    )

    book = datakit.Book()
    money = f"Lifetime value ({currency})" if currency else "Lifetime value"
    book.sheet(
        "Stopped buying",
        ["Customer ID", "Name", "Orders", money, "First order", "Last order", "Months bought", "Share of months bought"],
        [[e["id"], e["name"], e["orders"], e["minor"], e["first"], e["last"], len(e["months"]), round(e["share"], 4)] for e in stopped],
        kinds=["text", "text", "count", "money", "date", "date", "count", "percent"],
        total={0: "Total", 2: "sum", 3: "sum"},
        notes=[
            f"Bought in at least {args.regular:.0%} of the months from their first order to {datakit.month_words(before_end, long=True) if before_end else 'the start of the window'}, over {args.min_history} months or more, and nothing in {', '.join(datakit.month_words(m, long=True) for m in recent)}.",
            "Seasonal customers are on their own sheet and not counted here.",
        ],
    )
    book.sheet(
        "Seasonal (left out)",
        ["Customer ID", "Name", "Orders", money, "Months bought", "Why left out"],
        [[e["id"], e["name"], e["orders"], e["minor"], ", ".join(datakit.month_words(m) for m in sorted(e["months"])), e["why"]] for e in seasonal],
        kinds=["text", "text", "count", "money", "text", "text"],
        notes=["They buy at the same time each year, so a quiet stretch is their usual pattern, not stopping."],
    )
    everyone = sorted(customers.values(), key=lambda e: (-e["minor"], e["id"]))
    book.sheet(
        "Customers",
        ["Customer ID", "Name", "Status", "Orders", money, "First order", "Last order", "Months bought"],
        [[e["id"], e["name"], e["status"], e["orders"], e["minor"], e["first"], e["last"], len(e["months"])] for e in everyone],
        kinds=["text", "text", "text", "count", "money", "date", "date", "count"],
        total={0: "Total", 3: "sum", 4: "sum"},
    )
    stopped_ids = {e["id"] for e in stopped}
    stopped_by_month = defaultdict(int)
    for who, month, minor in order_rows:
        if who in stopped_ids:
            stopped_by_month[month] += minor
    month_rows = [[m, by_month[m]["orders"], by_month[m]["minor"], len(by_month[m]["buyers"]), stopped_by_month[m]] for m in all_months]
    revenue = f"Revenue ({currency})" if currency else "Revenue"
    month_sheet = book.sheet(
        "By month",
        ["Month", "Orders", revenue, "Customers buying", "From the stopped customers"],
        [[datakit.month_words(m), o, r, b, s] for m, o, r, b, s in month_rows],
        kinds=["text", "count", "money", "count", "money"],
        total={0: "Total", 1: "sum", 2: "sum", 4: "sum"},
    )
    book.bar_chart(month_sheet, "Revenue by month", 1, [3], len(month_rows), "H2", y_title=currency or "", x_title="Month")
    rows_read = len(table.rows)
    notes = book.sheet(
        "Notes",
        ["What", "Count"],
        [
            ["Rows read", rows_read],
            ["Rows used", len(order_rows)],
            ["Rows that could not be read (listed below)", len(removed)],
            ["Customers", len(customers)],
            ["Stopped buying", len(stopped)],
            ["Seasonal, left out", len(seasonal)],
            ["Months in the file", len(all_months)],
        ],
        kinds=["text", "count"],
        notes=[
            f"{args.input.name}: {datakit.month_words(all_months[0], long=True)} to {datakit.month_words(all_months[-1], long=True)}.",
            f"Dates were read {rule.reason}.",
            "Lifetime value is every amount of theirs added up, refunds netted, to the paisa.",
        ]
        + [f"Line {item['line']}: {item['why']}" for item in removed[:200]],
    )
    del notes
    book_path = book.save(args.out / f"{stem}.xlsx")
    recalc = datakit.recalculate(book_path)

    labels = [datakit.month_words(m) for m in all_months]
    stopped_total = sum(e["minor"] for e in stopped)
    title = (
        f"{len(stopped)} regular customers stopped buying after {datakit.month_words(before_end, long=True)}"
        if stopped and before_end
        else "No regular customer stopped buying"
    )
    chart = datakit.chart_png(
        args.out / f"{stem}-stopped.png",
        labels,
        {"What the stopped customers spent": [stopped_by_month[m] / 100 for m in all_months]},
        title,
        f"Spent ({currency})" if currency else "Spent",
        subtitle=f"{rows_read:,} rows, {len(customers):,} customers; {len(seasonal)} seasonal customers left out; together the {len(stopped)} spent {datakit.money_words(stopped_total, currency)}",
    )

    results = datakit.Results(script=str(Path(__file__)), inputs=[str(args.input)])
    total_minor = sum(e["minor"] for e in customers.values())
    unit = currency or "XXX"
    results.money("revenue-total", "All revenue in the file", total_minor, unit, orders_table, "amount")
    if stopped:
        results.money("stopped-lifetime-value", "What the customers who stopped spent in all", stopped_total, unit, orders_table, "amount", datakit.where_in("customer", sorted(stopped_ids)))
        for e in stopped[:20]:
            results.money(f"ltv-{re.sub(r'[^A-Za-z0-9_.-]', '-', e['id'])[:50]}", f"Lifetime value of {e['id']}", e["minor"], unit, orders_table, "amount", [{"column": "customer", "equals": e["id"]}])
    results.count("stopped-count", "Customers who stopped buying", len(stopped), customer_table, [{"column": "status", "equals": "Stopped buying"}])
    results.count("seasonal-count", "Seasonal customers left out", len(seasonal), customer_table, [{"column": "status", "equals": "Seasonal"}])
    results.save()

    says = [
        f"Read all {rows_read:,} rows ({len(order_rows):,} used{'; ' + str(len(removed)) + ' could not be read and are listed' if removed else ''}): {len(customers):,} customers from {datakit.month_words(all_months[0])} to {datakit.month_words(all_months[-1])}.",
        f"{len(stopped)} regular customers stopped buying: each bought in at least {args.regular:.0%} of months until {datakit.month_words(before_end, long=True) if before_end else '-'}, and nothing since." if stopped else "No regular customer stopped buying.",
        f"{len(seasonal)} seasonal customers are left out on purpose: they only buy at one time of year, so their quiet months are normal." if seasonal else "No seasonal customers.",
        f"Together the {len(stopped)} spent {datakit.money_words(stopped_total, currency)}; the largest is {stopped[0]['name'] or stopped[0]['id']} ({datakit.money_words(stopped[0]['minor'], currency)}, last order {datakit.day_words(stopped[0]['last'])})." if stopped else "",
    ]
    datakit.finish(
        {
            "outcome": "ok",
            "rows_read": rows_read,
            "rows_used": len(order_rows),
            "rows_removed": len(removed),
            "removed": removed[:20],
            "customers": len(customers),
            "months": [all_months[0], all_months[-1]],
            "recent": recent,
            "dates": rule.reason,
            "currency": currency,
            "stopped": [{"id": e["id"], "name": e["name"], "lifetime_value": datakit.minor_text(e["minor"]), "last_order": e["last"].isoformat(), "orders": e["orders"]} for e in stopped],
            "seasonal": [{"id": e["id"], "name": e["name"], "why": e["why"]} for e in seasonal],
            "revenue_total": datakit.minor_text(total_minor),
            "recalc": recalc.get("status") or recalc.get("outcome"),
            "files": [str(chart), str(book_path)],
            "results": str(datakit.RESULTS),
            "says": [line for line in says if line],
        }
    )


if __name__ == "__main__":
    main()
