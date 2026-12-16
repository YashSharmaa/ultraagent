/**
 * The company's numbers, folded nightly from the usage counts and the cost ledger
 * (observability plan 3.8, OV9). Aggregates only: a row is a market, a population and a day or
 * a cohort, never a person, and a cell with fewer than 5 accounts is merged upward before the
 * person-level rows it came from go. "Delete everything" leaves these as they are, because no
 * row here can be traced back to anyone. Every text column is a code the database checks.
 */
import { sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
} from "drizzle-orm/pg-core";

const instant = (name: string) =>
  timestamp(name, { mode: "date", precision: 3, withTimezone: true });

function codeCheck(column: AnyPgColumn): SQL {
  return sql`(${column} IS NULL OR ${column} ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')`;
}

function dayCheck(column: AnyPgColumn): SQL {
  return sql`${column} ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'`;
}

/**
 * A histogram as `core/telemetry/histogram.ts` keeps it, so days can be merged honestly: its
 * scale, the count at or below zero, the first bucket's index and the counts from there up.
 */
const histogramScale = (name: string) => integer(name).default(3).notNull();
const histogramZero = (name: string) =>
  bigint(name, { mode: "number" }).default(0).notNull();
const histogramOffset = (name: string) => integer(name).default(0).notNull();
const histogramCounts = (name: string) =>
  jsonb(name).$type<number[]>().default([]).notNull();

/** ok, failed and denied, for one family's tool calls. */
export interface OutcomeCounts {
  readonly ok: number;
  readonly failed: number;
  readonly denied: number;
}

/** started and done, for one kind of job. */
export interface TaskCounts {
  readonly started: number;
  readonly done: number;
}

/**
 * One market's local day, for one population. Distinct counts (DAU, WAU, MAU28) are kept as
 * they are, because they cannot be summed later. Kept 25 months.
 */
export const kpiDaily = pgTable(
  "kpi_daily",
  {
    /** The local day in the market's own zones, as `YYYY-MM-DD`. */
    day: text("day").notNull(),
    market: text("market").notNull(),
    population: text("population").notNull(),
    peopleDau: integer("people_dau").default(0).notNull(),
    peopleWau: integer("people_wau").default(0).notNull(),
    peopleMau28: integer("people_mau28").default(0).notNull(),
    accountsDau: integer("accounts_dau").default(0).notNull(),
    accountsWau: integer("accounts_wau").default(0).notNull(),
    accountsMau28: integer("accounts_mau28").default(0).notNull(),
    signups: integer("signups").default(0).notNull(),
    activations: integer("activations").default(0).notNull(),
    /** Seconds from sign-up to first value, for those who reached it that day. */
    ttfvScale: histogramScale("ttfv_scale"),
    ttfvZero: histogramZero("ttfv_zero"),
    ttfvOffset: histogramOffset("ttfv_offset"),
    ttfvCounts: histogramCounts("ttfv_counts"),
    sessions: integer("sessions").default(0).notNull(),
    engagedSessions: integer("engaged_sessions").default(0).notNull(),
    sessionMs: bigint("session_ms", { mode: "number" }).default(0).notNull(),
    activeMinutes: integer("active_minutes").default(0).notNull(),
    agentMs: bigint("agent_ms", { mode: "number" }).default(0).notNull(),
    turns: integer("turns").default(0).notNull(),
    failedTurns: integer("failed_turns").default(0).notNull(),
    inboundByKind: jsonb("inbound_by_kind")
      .$type<Record<string, number>>()
      .default({})
      .notNull(),
    toolCallsByFamily: jsonb("tool_calls_by_family")
      .$type<Record<string, OutcomeCounts>>()
      .default({})
      .notNull(),
    tasksByKind: jsonb("tasks_by_kind")
      .$type<Record<string, TaskCounts>>()
      .default({})
      .notNull(),
    valueEvents: integer("value_events").default(0).notNull(),
    valueByFamily: jsonb("value_by_family")
      .$type<Record<string, number>>()
      .default({})
      .notNull(),
    /** Accounts with a value event in the last 7 local days: the value root (WAD). */
    weeklyActiveDoers: integer("weekly_active_doers").default(0).notNull(),
    approvalsAsked: integer("approvals_asked").default(0).notNull(),
    approvalsGranted: integer("approvals_granted").default(0).notNull(),
    approvalsDenied: integer("approvals_denied").default(0).notNull(),
    proactiveReceived: integer("proactive_received").default(0).notNull(),
    proactiveAnswered: integer("proactive_answered").default(0).notNull(),
    browserMs: bigint("browser_ms", { mode: "number" }).default(0).notNull(),
    /** Cost per active person is `cost_micros` over `cost_people`, both kept. */
    costMicros: bigint("cost_micros", { mode: "number" }).default(0).notNull(),
    costUnknownCalls: integer("cost_unknown_calls").default(0).notNull(),
    costPeople: integer("cost_people").default(0).notNull(),
    peopleContributing: integer("people_contributing").default(0).notNull(),
    accountsContributing: integer("accounts_contributing").default(0).notNull(),
    /** Milliseconds from sign-up to the first bubble and to the first real ask. */
    firstBubbleScale: histogramScale("first_bubble_scale"),
    firstBubbleZero: histogramZero("first_bubble_zero"),
    firstBubbleOffset: histogramOffset("first_bubble_offset"),
    firstBubbleCounts: histogramCounts("first_bubble_counts"),
    firstAskScale: histogramScale("first_ask_scale"),
    firstAskZero: histogramZero("first_ask_zero"),
    firstAskOffset: histogramOffset("first_ask_offset"),
    firstAskCounts: histogramCounts("first_ask_counts"),
    /** True once merged upward: the market is `rest`, or the row holds a merged cell. */
    merged: boolean("merged").default(false).notNull(),
    updatedAt: instant("updated_at").defaultNow().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.day, table.market, table.population] }),
    index("kpi_daily_market_idx").on(table.market, table.day),
    check("kpi_daily_day_check", dayCheck(table.day)),
    check("kpi_daily_market_check", codeCheck(table.market)),
    check("kpi_daily_population_check", codeCheck(table.population)),
  ]
);

/** The retention marks a cohort can reach, "on" the day or week and "on or after" it. */
export const retentionMarks = [
  "d1",
  "d7",
  "d30",
  ...Array.from({ length: 12 }, (_, i) => `w${String(i + 1)}`),
  ...Array.from({ length: 12 }, (_, i) => `m${String(i + 1)}`),
] as const;

/**
 * A cohort of sign-ups and how many came back. Each mark is counted the first time an account
 * reaches it and never taken back, so a deletion leaves it as it was. A weekly cohort under 20
 * merges into its month, and a month under 20 into the one `beta` cohort. Kept 25 months.
 */
export const cohortRetention = pgTable(
  "cohort_retention",
  {
    /** week, month or beta. */
    cohortKind: text("cohort_kind").notNull(),
    /** The cohort's first local day, as `YYYY-MM-DD`. */
    cohort: text("cohort").notNull(),
    market: text("market").notNull(),
    population: text("population").notNull(),
    size: integer("size").default(0).notNull(),
    onMarks: jsonb("on_marks")
      .$type<Record<string, number>>()
      .default({})
      .notNull(),
    onOrAfterMarks: jsonb("on_or_after_marks")
      .$type<Record<string, number>>()
      .default({})
      .notNull(),
    updatedAt: instant("updated_at").defaultNow().notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.cohortKind, table.cohort, table.market, table.population],
    }),
    check(
      "cohort_retention_kind_check",
      sql`${table.cohortKind} IN ('week', 'month', 'beta')`
    ),
    check("cohort_retention_cohort_check", dayCheck(table.cohort)),
    check("cohort_retention_market_check", codeCheck(table.market)),
    check("cohort_retention_population_check", codeCheck(table.population)),
  ]
);

/**
 * What a turn cost, by its kind (tool-free, one tool, tools, voice) and whether its model calls
 * started cold or warm. From the ledger joined to each turn's root span by trace, inside the 35
 * days both are kept. Kept 25 months.
 */
export const turnCostDaily = pgTable(
  "turn_cost_daily",
  {
    /** The UTC day, as `YYYY-MM-DD`. */
    day: text("day").notNull(),
    market: text("market").notNull(),
    population: text("population").notNull(),
    turnKind: text("turn_kind").notNull(),
    cache: text("cache").notNull(),
    turns: integer("turns").default(0).notNull(),
    costMicros: bigint("cost_micros", { mode: "number" }).default(0).notNull(),
    unknownCalls: integer("unknown_calls").default(0).notNull(),
    updatedAt: instant("updated_at").defaultNow().notNull(),
  },
  (table) => [
    primaryKey({
      columns: [
        table.day,
        table.market,
        table.population,
        table.turnKind,
        table.cache,
      ],
    }),
    check("turn_cost_daily_day_check", dayCheck(table.day)),
    check("turn_cost_daily_market_check", codeCheck(table.market)),
    check("turn_cost_daily_population_check", codeCheck(table.population)),
    check("turn_cost_daily_kind_check", codeCheck(table.turnKind)),
    check(
      "turn_cost_daily_cache_check",
      sql`${table.cache} IN ('cold', 'warm', 'none')`
    ),
  ]
);
