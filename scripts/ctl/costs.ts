/**
 * `pnpm ctl cost fixed`, `cost invoice`, `cost reconcile` and `cost fold` (decision OV6). A
 * founder enters a month's fixed bills, credits, development spend and vendors' invoices here,
 * never through `/ops`, which only reads, and each entry is on the ledger with its amount in the
 * sealed detail. The reconciliation compares the ledger with each invoice for this cell's own
 * project: a gap past the threshold is AL15's ticket.
 */
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { costs } from "@config/costs";
import {
  allocationSchema,
  currencySchema,
  fixedCostBasisSchema,
} from "@core/control-plane/costs";
import type { Currency } from "@core/control-plane/costs";
import { foldCostMonth } from "@db/services/cost";
import {
  fixedCostsOf,
  invoicesOf,
  reconcileMonth,
  setFixedCost,
  setVendorInvoice,
} from "@db/services/fixed-costs";
import { RefusedError, refusedIfUnreachable, UsageError } from "./errors";
import { readOnTheLedger, requireDatabase, writeOnTheLedger } from "./ledger";
import type { LedgerContext } from "./ledger";

export interface CostEntryOptions {
  readonly json: boolean;
  readonly month?: string | undefined;
  readonly vendor?: string | undefined;
  readonly item?: string | undefined;
  readonly market?: string | undefined;
  readonly project?: string | undefined;
  /** An amount in US dollars. */
  readonly usd?: string | undefined;
  /** An amount in `currency`, converted at `rate`, read on `rateOn`. */
  readonly amount?: string | undefined;
  readonly currency?: string | undefined;
  readonly rate?: string | undefined;
  readonly rateOn?: string | undefined;
  readonly basis?: string | undefined;
  readonly allocate?: string | undefined;
  readonly ref?: string | undefined;
}

const codePattern = /^[a-z0-9][a-z0-9_.-]{0,63}$/u;

function code(value: string | undefined, flag: string) {
  if (value === undefined || !codePattern.test(value)) {
    throw new UsageError(
      `${flag} takes a short code: lower-case letters, digits, dots, dashes and underscores.`
    );
  }
  return value;
}

function monthOf(value: string | undefined) {
  if (value === undefined || !/^\d{4}-(0[1-9]|1[0-2])$/u.test(value)) {
    throw new UsageError("--month takes a month, such as 2026-11.");
  }
  return value;
}

/** An amount and its currency and rate. US dollars need no rate; anything else names its day. */
function amountOf(options: CostEntryOptions, today: string) {
  if (options.usd !== undefined) {
    const usd = Number(options.usd);
    if (!Number.isFinite(usd)) throw new UsageError("--usd takes a number.");
    return {
      amountMicros: Math.round(usd * 1_000_000),
      currency: "USD" as const,
      usdPerUnit: 1,
      rateReadOn: today,
    };
  }
  const amount = Number(options.amount);
  const currency = currencySchema.safeParse(options.currency);
  const rate = Number(options.rate);
  if (
    !Number.isFinite(amount) ||
    !currency.success ||
    !Number.isFinite(rate) ||
    rate <= 0 ||
    options.rateOn === undefined ||
    !/^\d{4}-\d{2}-\d{2}$/u.test(options.rateOn)
  ) {
    throw new UsageError(
      "Give --usd <amount>, or --amount <n> --currency AUD|INR|USD --rate <US$ per unit> --rate-on <date>."
    );
  }
  return {
    amountMicros: Math.round(amount * 1_000_000),
    currency: currency.data,
    usdPerUnit: rate,
    rateReadOn: options.rateOn,
  };
}

/** What the ledger's sealed detail holds: the amount in minor units, unsigned, and its currency. */
function detailOf(amountMicros: number, currency: Currency) {
  return {
    amountMinor: Math.round(Math.abs(amountMicros) / 10_000),
    currency,
  };
}

function dollars(micros: number) {
  return `$${(micros / 1_000_000).toFixed(2)}`;
}

export async function runCostFixed<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  context: LedgerContext<TQuery, TSchema>,
  action: string | undefined,
  options: CostEntryOptions
) {
  const database = requireDatabase(context);
  const month = monthOf(options.month);
  if (action === "list") {
    await readOnTheLedger(context, "cost:fixed");
    const rows = await refusedIfUnreachable(fixedCostsOf(database, month));
    if (options.json) {
      context.print(JSON.stringify(rows, null, 2));
      return;
    }
    for (const row of rows) {
      context.print(
        `${row.vendor} ${row.item} (${row.market}): ${dollars(row.amountUsdMicros)}, ${row.basis}, spread by ${row.allocation}, from ${row.source}`
      );
    }
    if (rows.length === 0) context.print("(nothing entered for this month)");
    return;
  }
  if (action !== "set") throw new UsageError("cost fixed takes set or list.");
  const basis = fixedCostBasisSchema.safeParse(options.basis);
  if (!basis.success) {
    throw new UsageError(
      `--basis takes one of ${fixedCostBasisSchema.options.join(", ")}.`
    );
  }
  // Development and what is metered elsewhere are never spread over people (OV5, OV6).
  const spreadable =
    basis.data !== "development" && basis.data !== "metered_elsewhere";
  const allocation = allocationSchema.safeParse(
    options.allocate ?? (spreadable ? undefined : "none")
  );
  if (!allocation.success) {
    throw new UsageError(
      `--allocate takes one of ${allocationSchema.options.join(", ")}.`
    );
  }
  if (!spreadable && allocation.data !== "none") {
    throw new UsageError(
      `A ${basis.data} cost is never spread over people, so its --allocate is none.`
    );
  }
  const amount = amountOf(
    options,
    new Date(context.now()).toISOString().slice(0, 10)
  );
  if (basis.data === "credit" && amount.amountMicros > 0) {
    throw new UsageError("A credit is a negative amount, written as --usd=-5.");
  }
  const row = {
    month,
    vendor: code(options.vendor, "--vendor"),
    item: code(options.item, "--item"),
    market: code(options.market ?? "shared", "--market"),
    ...amount,
    basis: basis.data,
    allocation: allocation.data,
    source: code(options.ref ?? "ctl", "--ref"),
  };
  await writeOnTheLedger(context, {
    type: "cost.fixed_recorded",
    market: row.market === "shared" ? undefined : row.market,
    rule: `vendor:${row.vendor}`,
    reasonCode: row.basis,
    detail: detailOf(row.amountMicros, row.currency),
  });
  await refusedIfUnreachable(setFixedCost(database, row));
  context.print(
    `set: ${row.month} ${row.vendor} ${row.item} (${row.market}) ${dollars(row.amountMicros * row.usdPerUnit)}, ${row.basis}, spread by ${row.allocation}`
  );
}

export async function runCostInvoice<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  context: LedgerContext<TQuery, TSchema>,
  action: string | undefined,
  options: CostEntryOptions
) {
  const database = requireDatabase(context);
  const month = monthOf(options.month);
  if (action === "list") {
    await readOnTheLedger(context, "cost:invoices");
    const rows = await refusedIfUnreachable(invoicesOf(database, month));
    if (options.json) {
      context.print(JSON.stringify(rows, null, 2));
      return;
    }
    for (const row of rows) {
      context.print(
        `${row.vendor} ${row.project}: ${dollars(row.amountUsdMicros)}, from ${row.source}`
      );
    }
    if (rows.length === 0) context.print("(no invoice entered for this month)");
    return;
  }
  if (action !== "set") throw new UsageError("cost invoice takes set or list.");
  const amount = amountOf(
    options,
    new Date(context.now()).toISOString().slice(0, 10)
  );
  if (amount.amountMicros < 0) {
    throw new UsageError(
      "An invoice is what was billed: not a negative amount."
    );
  }
  const row = {
    month,
    vendor: code(options.vendor, "--vendor"),
    project: code(options.project ?? context.file.cell.id, "--project"),
    ...amount,
    source: code(options.ref ?? "ctl", "--ref"),
  };
  await writeOnTheLedger(context, {
    type: "cost.invoice_recorded",
    rule: `vendor:${row.vendor}`,
    reasonCode: row.project,
    detail: detailOf(row.amountMicros, row.currency),
  });
  await refusedIfUnreachable(setVendorInvoice(database, row));
  context.print(
    `set: ${row.month} ${row.vendor} ${row.project} ${dollars(row.amountMicros * row.usdPerUnit)}`
  );
}

/** `pnpm ctl cost reconcile --month`: the ledger against each invoice for this cell's project. */
export async function runCostReconcile<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(context: LedgerContext<TQuery, TSchema>, options: CostEntryOptions) {
  const database = requireDatabase(context);
  const month = monthOf(options.month);
  await readOnTheLedger(context, "cost:reconcile");
  const result = await refusedIfUnreachable(
    reconcileMonth(database, {
      month,
      cell: context.file.cell.id,
      adapters: costs.adapters,
      gap: costs.reconcileGap,
    })
  );
  if (options.json) {
    context.print(JSON.stringify(result, null, 2));
  } else {
    context.print(
      `${month}, the ledger (from ${result.source}) against this cell's invoices. Over ${String(Math.round(costs.reconcileGap * 100))}% is a ticket.`
    );
    for (const line of result.lines) {
      context.print(
        `${line.overThreshold ? "GAP" : "ok "} ${line.vendor} ${line.project}: invoice ${dollars(line.invoiceMicros)}, ledger ${dollars(line.ledgerMicros)}${line.unknownCalls > 0 ? ` (a floor: ${String(line.unknownCalls)} calls unpriced)` : ""}, gap ${(line.gap * 100).toFixed(1)}%`
      );
    }
    for (const other of result.elsewhere) {
      context.print(
        `not this cell's: ${other.vendor} ${other.project} ${dollars(other.invoiceMicros)}. Enter development spend as a fixed cost with --basis development.`
      );
    }
    for (const missing of result.uninvoiced) {
      context.print(
        `no invoice yet: ${missing.vendor}, ledger ${dollars(missing.ledgerMicros)}`
      );
    }
    if (result.lines.length === 0) {
      context.print("(no invoice for this cell's project this month)");
    }
  }
  if (result.lines.some((line) => line.overThreshold)) {
    throw new RefusedError("");
  }
}

/** `pnpm ctl cost fold --month`: carry a closed month into `cost_monthly`, merged up. */
export async function runCostFold<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(context: LedgerContext<TQuery, TSchema>, options: CostEntryOptions) {
  const database = requireDatabase(context);
  const month = monthOf(options.month);
  const [year = 1970, monthNumber = 1] = month.split("-").map(Number);
  if (Date.UTC(year, monthNumber, 1) > context.now()) {
    throw new RefusedError(`${month} is not over, so it cannot be folded yet.`);
  }
  const rows = await refusedIfUnreachable(foldCostMonth(database, month));
  context.print(`${month}: ${String(rows)} rows in cost_monthly`);
}

export const costUsage = `  cost fixed set --month <yyyy-mm> --vendor <code> --item <code> --usd <n>
          --basis list|contract|invoice|credit|metered_elsewhere|development
          [--allocate active_accounts|service_share|imessage_accounts|browser_seconds|none]
          [--market <id>|shared] [--ref <code>]   A month's fixed bill. A credit is negative: --usd=-5
          (or --amount <n> --currency AUD|INR --rate <US$ per unit> --rate-on <date>)
  cost fixed list --month <yyyy-mm> [--json]
  cost invoice set --month <yyyy-mm> --vendor <code> [--project <code>] --usd <n> [--ref <code>]
  cost invoice list --month <yyyy-mm> [--json]
  cost reconcile --month <yyyy-mm> [--json]   The ledger against each invoice. Exit 1 on a gap
  cost fold --month <yyyy-mm>       Carry a closed month into cost_monthly, merged up`;
