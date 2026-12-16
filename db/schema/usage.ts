/**
 * Usage counts per person (decision OV8): counts, codes, days and durations, and nothing a
 * person said. Two tables, keyed by a pseudonym made for this purpose alone
 * (`shared/identity/usage-ref.ts`), so they join no subject hash by themselves:
 *
 * - `usage_accounts`: one channel identity, with lifetime totals, so "how many tool calls since
 *   joining" survives past 35 days. Kept while the account is open.
 * - `usage_days`: one identity on one of its own local days. Kept 35 days.
 *
 * Neither holds an IANA zone, a time of day per person, a place finer than a state, or a word.
 * Both are written only where `features.usageCounts` is on, deleted at once on "delete
 * everything" and again ten minutes later, and frozen when someone stops us. Every text column
 * is a code the database checks, and every map's keys are codes too.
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

function refCheck(column: AnyPgColumn): SQL {
  return sql`${column} ~ '^[a-f0-9]{32}$'`;
}

function dayCheck(column: AnyPgColumn): SQL {
  return sql`(${column} IS NULL OR ${column} ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$')`;
}

/** A map whose keys are codes and whose values are counts or maps of counts, nothing else. */
function mapCheck(column: AnyPgColumn): SQL {
  return sql`(jsonb_typeof(${column}) = 'object' AND NOT jsonb_path_exists(${column}, 'strict $.** ? (@.type() == "string" || @.type() == "boolean" || @.type() == "array")') AND NOT jsonb_path_exists(${column}, 'lax $.keyvalue() ? (!(@.key like_regex "^[a-z0-9][a-z0-9_.-]{0,63}$"))') AND NOT jsonb_path_exists(${column}, 'lax $.* ? (@.type() == "object").keyvalue() ? (!(@.key like_regex "^[a-z0-9][a-z0-9_.-]{0,63}$"))'))`;
}

/** Counts by a code, such as inbound messages by kind or value events by family. */
const countMap = (name: string) =>
  jsonb(name).$type<Record<string, number>>().default({}).notNull();

/** ok, failed and denied, per tool family. */
const outcomeMap = (name: string) =>
  jsonb(name)
    .$type<Record<string, { ok: number; failed: number; denied: number }>>()
    .default({})
    .notNull();

/** started and done, per kind of job. */
const taskMap = (name: string) =>
  jsonb(name)
    .$type<Record<string, { started: number; done: number }>>()
    .default({})
    .notNull();

/** What both tables count, so a day's row and an account's lifetime say the same things. */
const counts = {
  sessions: integer("sessions").default(0).notNull(),
  engagedSessions: integer("engaged_sessions").default(0).notNull(),
  sessionMs: bigint("session_ms", { mode: "number" }).default(0).notNull(),
  activeMinutes: integer("active_minutes").default(0).notNull(),
  agentMs: bigint("agent_ms", { mode: "number" }).default(0).notNull(),
  turns: integer("turns").default(0).notNull(),
  failedTurns: integer("failed_turns").default(0).notNull(),
  bubblesOut: integer("bubbles_out").default(0).notNull(),
  inboundByKind: countMap("inbound_by_kind"),
  toolCallsByFamily: outcomeMap("tool_calls_by_family"),
  tasksByKind: taskMap("tasks_by_kind"),
  valueEvents: integer("value_events").default(0).notNull(),
  valueByFamily: countMap("value_by_family"),
  approvalsAsked: integer("approvals_asked").default(0).notNull(),
  approvalsGranted: integer("approvals_granted").default(0).notNull(),
  approvalsDenied: integer("approvals_denied").default(0).notNull(),
  proactiveReceived: integer("proactive_received").default(0).notNull(),
  proactiveAnswered: integer("proactive_answered").default(0).notNull(),
  browserMs: bigint("browser_ms", { mode: "number" }).default(0).notNull(),
};

const countChecks = (
  prefix: string,
  table: {
    inboundByKind: AnyPgColumn;
    toolCallsByFamily: AnyPgColumn;
    tasksByKind: AnyPgColumn;
    valueByFamily: AnyPgColumn;
  }
) => [
  check(`${prefix}_inbound_map_check`, mapCheck(table.inboundByKind)),
  check(`${prefix}_tool_map_check`, mapCheck(table.toolCallsByFamily)),
  check(`${prefix}_task_map_check`, mapCheck(table.tasksByKind)),
  check(`${prefix}_value_map_check`, mapCheck(table.valueByFamily)),
];

/** One channel identity: who they are as codes, when they started, and their lifetime totals. */
export const usageAccounts = pgTable(
  "usage_accounts",
  {
    identityRef: text("identity_ref").primaryKey(),
    /** Their account's ref: the same for every channel they have linked. */
    personRef: text("person_ref").notNull(),
    market: text("market").notNull(),
    channel: text("channel").notNull(),
    population: text("population").notNull(),
    /** `none` until billing exists. */
    plan: text("plan").default("none").notNull(),
    signedUpAt: instant("signed_up_at").notNull(),
    /** Their own local day, worked out from their zone when it was written. */
    signupDay: text("signup_day").notNull(),
    activatedAt: instant("activated_at"),
    /** The family of their first value event, and how long after sign-up it came. */
    firstValueKind: text("first_value_kind"),
    firstValueMs: bigint("first_value_ms", { mode: "number" }),
    /** Sign-up to our first bubble, and to their first message that is not onboarding. */
    firstBubbleMs: bigint("first_bubble_ms", { mode: "number" }),
    firstAskMs: bigint("first_ask_ms", { mode: "number" }),
    /** ISO 3166-2 or `unknown`, and where it came from. Never a city, a postcode or an IP. */
    subnational: text("subnational").default("unknown").notNull(),
    subnationalSource: text("subnational_source").default("none").notNull(),
    lastActiveAt: instant("last_active_at"),
    lastActiveDay: text("last_active_day"),
    /** The later of their last active event and our reply to it: where a session ends. */
    lastMomentAt: instant("last_moment_at"),
    sessionStartedAt: instant("session_started_at"),
    sessionEvents: integer("session_events").default(0).notNull(),
    sessionEngaged: boolean("session_engaged").default(false).notNull(),
    /** The last clock minute an active event was counted in, as minutes since the epoch. */
    lastCountedMinute: bigint("last_counted_minute", { mode: "number" }),
    activeDays: integer("active_days").default(0).notNull(),
    /** Bit n: active on day n after the sign-up day (0 to 62). D1, D7 and D30 read from here. */
    activeDayBits: bigint("active_day_bits", { mode: "bigint" })
      .default(sql`0`)
      .notNull(),
    /** Bit k: active in days 7k to 7k + 6 after sign-up. W1 to W12 read from here. */
    activeWeekBits: bigint("active_week_bits", { mode: "bigint" })
      .default(sql`0`)
      .notNull(),
    /** Bit m: active in days 28m to 28m + 27 after sign-up. M1 to M12 read from here. */
    activeMonthBits: bigint("active_month_bits", { mode: "bigint" })
      .default(sql`0`)
      .notNull(),
    ...counts,
    /** They stopped us or withdrew AI processing: nothing more is written, and this ages out. */
    stoppedAt: instant("stopped_at"),
    updatedAt: instant("updated_at").defaultNow().notNull(),
  },
  (table) => [
    index("usage_accounts_person_idx").on(table.personRef),
    index("usage_accounts_market_idx").on(table.market, table.signupDay),
    check("usage_accounts_identity_ref_check", refCheck(table.identityRef)),
    check("usage_accounts_person_ref_check", refCheck(table.personRef)),
    check("usage_accounts_market_code_check", codeCheck(table.market)),
    check("usage_accounts_channel_code_check", codeCheck(table.channel)),
    check("usage_accounts_population_code_check", codeCheck(table.population)),
    check("usage_accounts_plan_code_check", codeCheck(table.plan)),
    check("usage_accounts_signup_day_check", dayCheck(table.signupDay)),
    check(
      "usage_accounts_first_value_code_check",
      codeCheck(table.firstValueKind)
    ),
    // `unknown`, or an ISO 3166-2 code (`US-CA`, `AU-NSW`): never a city, a zone or a postcode,
    // and never below country for India (observability plan, R14). Nothing writes one yet.
    check(
      "usage_accounts_subnational_code_check",
      sql`${table.subnational} = 'unknown' OR (${table.subnational} ~ '^[A-Z]{2}-[A-Z0-9]{1,3}$' AND ${table.subnational} NOT LIKE 'IN-%' AND ${table.market} IS DISTINCT FROM 'in')`
    ),
    check(
      "usage_accounts_subnational_source_code_check",
      codeCheck(table.subnationalSource)
    ),
    check("usage_accounts_last_day_check", dayCheck(table.lastActiveDay)),
    ...countChecks("usage_accounts", table),
  ]
);

/**
 * One identity on one of its own local days. Kept 35 days; the nightly fold carries what it
 * says into `kpi_daily` and `cohort_retention`, which name nobody.
 */
export const usageDays = pgTable(
  "usage_days",
  {
    identityRef: text("identity_ref").notNull(),
    day: text("day").notNull(),
    personRef: text("person_ref").notNull(),
    market: text("market").notNull(),
    channel: text("channel").notNull(),
    population: text("population").notNull(),
    ...counts,
    /**
     * How long our replies took to arrive, as an exponential histogram at scale 3
     * (`core/telemetry/histogram.ts`): the card's p50 and p90, without a time on any of them.
     */
    deliveredScale: integer("delivered_scale").default(3).notNull(),
    deliveredZero: bigint("delivered_zero", { mode: "number" })
      .default(0)
      .notNull(),
    deliveredOffset: integer("delivered_offset").default(0).notNull(),
    deliveredCounts: jsonb("delivered_counts")
      .$type<number[]>()
      .default([])
      .notNull(),
    updatedAt: instant("updated_at").defaultNow().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.identityRef, table.day] }),
    index("usage_days_day_idx").on(table.day, table.market),
    index("usage_days_person_idx").on(table.personRef),
    check("usage_days_identity_ref_check", refCheck(table.identityRef)),
    check("usage_days_person_ref_check", refCheck(table.personRef)),
    check("usage_days_day_check", dayCheck(table.day)),
    check("usage_days_market_code_check", codeCheck(table.market)),
    check("usage_days_channel_code_check", codeCheck(table.channel)),
    check("usage_days_population_code_check", codeCheck(table.population)),
    check(
      "usage_days_delivered_counts_check",
      sql`jsonb_typeof(${table.deliveredCounts}) = 'array'`
    ),
    ...countChecks("usage_days", table),
  ]
);
