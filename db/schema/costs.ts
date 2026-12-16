/**
 * Money, summed and reconciled (decisions OV4 to OV6). `cost_daily` is written in the same
 * transaction as each cost ledger row, so it is exactly once by construction, and it is the
 * source for money for 35 days. `cost_monthly` keeps 25 months, merged up so no row has fewer
 * than 5 accounts behind its market or model. A founder enters fixed bills, credits and vendor
 * invoices through `pnpm ctl cost`, never through `/ops`, which only reads.
 *
 * Nothing here names a person: a day's row is summed over everyone in its cell, and a person's
 * share moves to an `erased` row on "delete everything", so totals never shrink. Every text
 * column is a code the database checks.
 */
import { sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import {
  bigint,
  check,
  doublePrecision,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

const instant = (name: string) =>
  timestamp(name, { mode: "date", precision: 3, withTimezone: true });

/** No space fits, so no sentence does: the same pattern as the ledger's. */
function codeCheck(column: AnyPgColumn): SQL {
  return sql`(${column} IS NULL OR ${column} ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')`;
}

/** What one key of `cost_daily` and `cost_monthly` adds up. */
const sums = {
  knownMicros: bigint("known_micros", { mode: "number" }).default(0).notNull(),
  /** Calls nobody could price that count against a ceiling. */
  unknownCalls: integer("unknown_calls").default(0).notNull(),
  /** Calls that came back with nothing at all, which count against nobody. */
  noResponseCalls: integer("no_response_calls").default(0).notNull(),
  /** Ledger rows: billed tries. */
  calls: integer("calls").default(0).notNull(),
  inputTokens: bigint("input_tokens", { mode: "number" }).default(0).notNull(),
  cachedTokens: bigint("cached_tokens", { mode: "number" })
    .default(0)
    .notNull(),
  cacheWriteTokens: bigint("cache_write_tokens", { mode: "number" })
    .default(0)
    .notNull(),
  outputTokens: bigint("output_tokens", { mode: "number" })
    .default(0)
    .notNull(),
  reasoningTokens: bigint("reasoning_tokens", { mode: "number" })
    .default(0)
    .notNull(),
  audioSeconds: doublePrecision("audio_seconds").default(0).notNull(),
  cpuSeconds: doublePrecision("cpu_seconds").default(0).notNull(),
  memoryGbSeconds: doublePrecision("memory_gb_seconds").default(0).notNull(),
};

/**
 * One UTC day of one kind of call, in one market and population. Kept 35 days. `model`, `route`
 * and `attempt` are `none` where a call had none, so the key is whole.
 */
export const costDaily = pgTable(
  "cost_daily",
  {
    day: text("day").notNull(),
    market: text("market").notNull(),
    population: text("population").notNull(),
    work: text("work").notNull(),
    port: text("port").notNull(),
    adapter: text("adapter").notNull(),
    kind: text("kind").notNull(),
    model: text("model").notNull(),
    route: text("route").notNull(),
    attempt: text("attempt").notNull(),
    ...sums,
    /** Rows whose person was not on their trace, so they took their identity's own ref. */
    personFallbackCalls: integer("person_fallback_calls").default(0).notNull(),
    /** Set by the nightly fold: distinct identities and people behind this key. */
    accounts: integer("accounts"),
    people: integer("people"),
  },
  (table) => [
    primaryKey({
      columns: [
        table.day,
        table.market,
        table.population,
        table.work,
        table.port,
        table.adapter,
        table.kind,
        table.model,
        table.route,
        table.attempt,
      ],
    }),
    index("cost_daily_day_idx").on(table.day),
    check("cost_daily_day_check", sql`${table.day} ~ '^\\d{4}-\\d{2}-\\d{2}$'`),
    check("cost_daily_market_code_check", codeCheck(table.market)),
    check("cost_daily_population_code_check", codeCheck(table.population)),
    check("cost_daily_work_code_check", codeCheck(table.work)),
    check("cost_daily_port_code_check", codeCheck(table.port)),
    check("cost_daily_adapter_code_check", codeCheck(table.adapter)),
    check("cost_daily_kind_code_check", codeCheck(table.kind)),
    check("cost_daily_model_code_check", codeCheck(table.model)),
    check("cost_daily_route_code_check", codeCheck(table.route)),
    check("cost_daily_attempt_code_check", codeCheck(table.attempt)),
  ]
);

/**
 * One UTC month, kept 25 months. A row keeps its model only where at least 5 accounts are
 * behind it, or the model becomes its adapter; it keeps its market under the same rule, or the
 * market becomes `rest`. Founders and synthetic runs stay apart, at cell level.
 */
export const costMonthly = pgTable(
  "cost_monthly",
  {
    month: text("month").notNull(),
    market: text("market").notNull(),
    population: text("population").notNull(),
    workFamily: text("work_family").notNull(),
    adapter: text("adapter").notNull(),
    model: text("model").notNull(),
    ...sums,
    accounts: integer("accounts"),
  },
  (table) => [
    primaryKey({
      columns: [
        table.month,
        table.market,
        table.population,
        table.workFamily,
        table.adapter,
        table.model,
      ],
    }),
    check("cost_monthly_month_check", sql`${table.month} ~ '^\\d{4}-\\d{2}$'`),
    check("cost_monthly_market_code_check", codeCheck(table.market)),
    check("cost_monthly_population_code_check", codeCheck(table.population)),
    check("cost_monthly_work_code_check", codeCheck(table.workFamily)),
    check("cost_monthly_adapter_code_check", codeCheck(table.adapter)),
    check("cost_monthly_model_code_check", codeCheck(table.model)),
  ]
);

/**
 * A fixed bill, credit or development cost for one month, entered with
 * `pnpm ctl cost fixed set`. The amount is in millionths of its own currency, converted at the
 * rate stored beside it. A credit is a negative row. Setting it again replaces it.
 */
export const fixedCosts = pgTable(
  "fixed_costs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    month: text("month").notNull(),
    vendor: text("vendor").notNull(),
    item: text("item").notNull(),
    /** A market's id, or `shared` for the whole cell. */
    market: text("market").notNull(),
    amountMicros: bigint("amount_micros", { mode: "number" }).notNull(),
    currency: text("currency").notNull(),
    usdPerUnit: doublePrecision("usd_per_unit").notNull(),
    rateReadOn: text("rate_read_on").notNull(),
    basis: text("basis", {
      enum: [
        "list",
        "contract",
        "invoice",
        "credit",
        "metered_elsewhere",
        "development",
      ],
    }).notNull(),
    allocation: text("allocation", {
      enum: [
        "active_accounts",
        "service_share",
        "imessage_accounts",
        "browser_seconds",
        "none",
      ],
    }).notNull(),
    /** A short code for where the figure came from, never a URL. */
    source: text("source").notNull(),
    recordedAt: instant("recorded_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("fixed_costs_item_idx").on(
      table.month,
      table.vendor,
      table.item,
      table.market
    ),
    check("fixed_costs_month_check", sql`${table.month} ~ '^\\d{4}-\\d{2}$'`),
    check("fixed_costs_vendor_code_check", codeCheck(table.vendor)),
    check("fixed_costs_item_code_check", codeCheck(table.item)),
    check("fixed_costs_market_code_check", codeCheck(table.market)),
    check("fixed_costs_currency_code_check", codeCheck(table.currency)),
    check(
      "fixed_costs_rate_day_check",
      sql`${table.rateReadOn} ~ '^\\d{4}-\\d{2}-\\d{2}$'`
    ),
    check("fixed_costs_source_code_check", codeCheck(table.source)),
    // Development spend is operational cost, never spread over people (OV6).
    check(
      "fixed_costs_development_check",
      sql`${table.basis} NOT IN ('development', 'metered_elsewhere') OR ${table.allocation} = 'none'`
    ),
  ]
);

/** A vendor's invoice for one project and month, entered with `pnpm ctl cost invoice set`. */
export const vendorInvoices = pgTable(
  "vendor_invoices",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    month: text("month").notNull(),
    vendor: text("vendor").notNull(),
    project: text("project").notNull(),
    amountMicros: bigint("amount_micros", { mode: "number" }).notNull(),
    currency: text("currency").notNull(),
    usdPerUnit: doublePrecision("usd_per_unit").notNull(),
    rateReadOn: text("rate_read_on").notNull(),
    source: text("source").notNull(),
    recordedAt: instant("recorded_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("vendor_invoices_item_idx").on(
      table.month,
      table.vendor,
      table.project
    ),
    check(
      "vendor_invoices_month_check",
      sql`${table.month} ~ '^\\d{4}-\\d{2}$'`
    ),
    check("vendor_invoices_vendor_code_check", codeCheck(table.vendor)),
    check("vendor_invoices_project_code_check", codeCheck(table.project)),
    check("vendor_invoices_currency_code_check", codeCheck(table.currency)),
    check(
      "vendor_invoices_rate_day_check",
      sql`${table.rateReadOn} ~ '^\\d{4}-\\d{2}-\\d{2}$'`
    ),
    check("vendor_invoices_source_code_check", codeCheck(table.source)),
  ]
);
