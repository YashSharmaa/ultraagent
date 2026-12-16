/**
 * The EQ round's two aggregates (plan 7.4; decisions EQ17, EQ62 and EQ63). Neither names anyone:
 * a row is a day, a market, a closed code and a number.
 *
 * - `eq_day_counts`: what comes from someone's words (the mode a reply took, the `ties` line, why
 *   a follow-up was withheld, an objection), counted per day and market only, in the shape of
 *   `crisis_referral_counts`: no subject, no trace and no time of day. Kept 25 months, like the
 *   day rollups. Since BG-2 it also holds the beta-gate round's memory day counts, the capture
 *   funnel and the consent question (IN12), in the same shape and under the same floor.
 * - `kpi_followups_daily`: the nightly fold behind E11 version 2 and E12, follow-ups and the
 *   logistics lines apart, read from the transcript while it lasts and kept as counts.
 *
 * "Delete everything" leaves both as they are: no row can be traced back to anyone, and a read
 * covering fewer than 20 accounts shows nothing (`core/telemetry/eq.ts`).
 */
import { sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import {
  check,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
} from "drizzle-orm/pg-core";

const instant = (name: string) =>
  timestamp(name, { mode: "date", precision: 3, withTimezone: true });

/** No space fits, so no sentence does. The same pattern as `audit.ts` and the sanitizer. */
function codeCheck(column: AnyPgColumn): SQL {
  return sql`(${column} IS NULL OR ${column} ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')`;
}

function dayCheck(column: AnyPgColumn): SQL {
  return sql`${column} ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'`;
}

/** One closed code of one `eq.*` name, in one market, on one UTC day. A count and nothing else. */
export const eqDayCounts = pgTable(
  "eq_day_counts",
  {
    day: text("day").notNull(),
    market: text("market").notNull(),
    name: text("name").notNull(),
    code: text("code").notNull(),
    count: integer("count").default(0).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.day, table.market, table.name, table.code] }),
    check("eq_day_counts_day_check", dayCheck(table.day)),
    check("eq_day_counts_market_check", codeCheck(table.market)),
    // The EQ round's names, since BG-2 the beta-gate round's day counts of memory (IN12), and since
    // the feedback round the notes offered, stored and refused by area (FBK13).
    check(
      "eq_day_counts_name_check",
      sql`${table.name} ~ '^(eq|memory|feedback)\\.[a-z_]+$'`
    ),
    check("eq_day_counts_code_check", codeCheck(table.code)),
    check("eq_day_counts_count_check", sql`${table.count} >= 0`),
  ]
);

/**
 * One market's UTC day of lines we started, folded nightly (E11 version 2, E12): follow-ups after
 * a moment (care) and every other line we started (logistics), each with how many had a message
 * back within a day; the follow-ups' offers and the ones taken; reactions on them; and check-ins
 * withdrawn that day. Written over whole each time a day is folded.
 */
export const followUpDaily = pgTable(
  "kpi_followups_daily",
  {
    day: text("day").notNull(),
    market: text("market").notNull(),
    careSent: integer("care_sent").default(0).notNull(),
    careAnswered: integer("care_answered").default(0).notNull(),
    careOffered: integer("care_offered").default(0).notNull(),
    careTaken: integer("care_taken").default(0).notNull(),
    careReacted: integer("care_reacted").default(0).notNull(),
    checkinsStopped: integer("checkins_stopped").default(0).notNull(),
    logisticsSent: integer("logistics_sent").default(0).notNull(),
    logisticsAnswered: integer("logistics_answered").default(0).notNull(),
    updatedAt: instant("updated_at").defaultNow().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.day, table.market] }),
    check("kpi_followups_daily_day_check", dayCheck(table.day)),
    check("kpi_followups_daily_market_check", codeCheck(table.market)),
  ]
);
