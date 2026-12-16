/**
 * Fixed bills, credits, development spend and vendors' invoices, as a founder enters them through
 * `pnpm ctl cost` (decision OV6), and the month's reconciliation of the ledger against each
 * invoice. `/ops` only reads these. Amounts are in millionths of their own currency, converted
 * at the rate stored beside them, so a month reads the same however rates move later.
 */
import { eq, sql } from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import type { FixedCostRow } from "@core/control-plane/costs";
import { fixedCosts, vendorInvoices } from "../schema/costs";
import type { AuditDatabase } from "./audit/ledger";
import { monthTotalsByAdapter } from "./observability/cost";

/** Set one month's line, replacing whatever was set for the same vendor, item and market. */
export async function setFixedCost<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, row: FixedCostRow) {
  await database
    .insert(fixedCosts)
    .values(row)
    .onConflictDoUpdate({
      target: [
        fixedCosts.month,
        fixedCosts.vendor,
        fixedCosts.item,
        fixedCosts.market,
      ],
      set: {
        amountMicros: row.amountMicros,
        currency: row.currency,
        usdPerUnit: row.usdPerUnit,
        rateReadOn: row.rateReadOn,
        basis: row.basis,
        allocation: row.allocation,
        source: row.source,
        recordedAt: sql`now()`,
      },
    });
}

/** One month's fixed lines, each with its amount in US micros at its own stored rate. */
export async function fixedCostsOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, month: string) {
  const rows = await database
    .select()
    .from(fixedCosts)
    .where(eq(fixedCosts.month, month))
    .orderBy(fixedCosts.vendor, fixedCosts.item);
  return rows.map((row) =>
    Object.assign(row, {
      amountUsdMicros: Math.round(row.amountMicros * row.usdPerUnit),
    })
  );
}

export interface InvoiceRow {
  readonly month: string;
  readonly vendor: string;
  readonly project: string;
  readonly amountMicros: number;
  readonly currency: FixedCostRow["currency"];
  readonly usdPerUnit: number;
  readonly rateReadOn: string;
  readonly source: string;
}

export async function setVendorInvoice<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, row: InvoiceRow) {
  await database
    .insert(vendorInvoices)
    .values(row)
    .onConflictDoUpdate({
      target: [
        vendorInvoices.month,
        vendorInvoices.vendor,
        vendorInvoices.project,
      ],
      set: {
        amountMicros: row.amountMicros,
        currency: row.currency,
        usdPerUnit: row.usdPerUnit,
        rateReadOn: row.rateReadOn,
        source: row.source,
        recordedAt: sql`now()`,
      },
    });
}

export async function invoicesOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, month: string) {
  const rows = await database
    .select()
    .from(vendorInvoices)
    .where(eq(vendorInvoices.month, month))
    .orderBy(vendorInvoices.vendor, vendorInvoices.project);
  return rows.map((row) =>
    Object.assign(row, {
      amountUsdMicros: Math.round(row.amountMicros * row.usdPerUnit),
    })
  );
}

/**
 * One month's ledger against each invoice for this cell's own project (OV6). Each adapter maps to
 * its vendor and project through `config/costs.ts`; the ledger's cell-wide total per vendor is
 * what that project should have billed. A gap over the threshold is AL15's ticket. The ledger is
 * a floor when calls went unpriced, and the line says so: such a gap is not all the vendor's.
 */
export async function reconcileMonth<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly month: string;
    /** This cell's id, which is the project code its own invoices are entered under. */
    readonly cell: string;
    /** Adapter id to vendor and project, from `config/costs.ts`. */
    readonly adapters: Readonly<
      Record<
        string,
        { readonly vendor: string; readonly project?: string | undefined }
      >
    >;
    readonly gap: number;
  }
) {
  const totals = await monthTotalsByAdapter(database, input.month);
  const invoices = await invoicesOf(database, input.month);
  const ledgerByVendor = new Map<
    string,
    { knownMicros: number; unknownCalls: number; adapters: string[] }
  >();
  for (const row of totals.rows) {
    const mapped = Object.hasOwn(input.adapters, row.adapter)
      ? input.adapters[row.adapter]
      : undefined;
    // Only what the cell's own project bills is compared: development has a project of its own.
    if (!mapped?.project) continue;
    const entry = ledgerByVendor.get(mapped.vendor) ?? {
      knownMicros: 0,
      unknownCalls: 0,
      adapters: [],
    };
    entry.knownMicros += row.knownMicros;
    entry.unknownCalls += row.unknownCalls;
    entry.adapters.push(row.adapter);
    ledgerByVendor.set(mapped.vendor, entry);
  }
  const cellProjects: ReadonlySet<string> = new Set([input.cell, "cell"]);
  const lines = invoices
    .filter((invoice) => cellProjects.has(invoice.project))
    .map((invoice) => {
      const ledger = ledgerByVendor.get(invoice.vendor);
      const ledgerMicros = ledger?.knownMicros ?? 0;
      const gap =
        invoice.amountUsdMicros === 0
          ? ledgerMicros === 0
            ? 0
            : 1
          : Math.abs(invoice.amountUsdMicros - ledgerMicros) /
            Math.abs(invoice.amountUsdMicros);
      return {
        vendor: invoice.vendor,
        project: invoice.project,
        invoiceMicros: invoice.amountUsdMicros,
        ledgerMicros,
        unknownCalls: ledger?.unknownCalls ?? 0,
        adapters: ledger?.adapters.toSorted() ?? [],
        gap,
        overThreshold: gap > input.gap,
      };
    });
  const elsewhere = invoices
    .filter((invoice) => !cellProjects.has(invoice.project))
    .map((invoice) => ({
      vendor: invoice.vendor,
      project: invoice.project,
      invoiceMicros: invoice.amountUsdMicros,
    }));
  const uninvoiced = [...ledgerByVendor.entries()]
    .filter(
      ([vendor]) =>
        !invoices.some(
          (invoice) =>
            invoice.vendor === vendor && cellProjects.has(invoice.project)
        )
    )
    .map(([vendor, ledger]) => ({ vendor, ledgerMicros: ledger.knownMicros }));
  return {
    month: input.month,
    source: totals.source,
    lines,
    elsewhere,
    uninvoiced,
  };
}
