/**
 * Someone seems to be using this for work on patients, which can make us a business associate
 * by what happens and not by what anyone meant. So it opens a case with a clock for an operator
 * to look at, and nothing about what they said. See docs/architecture.md section 14.
 */
import { sql } from "drizzle-orm";
import {
  check,
  index,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

const instant = (name: string) =>
  timestamp(name, { mode: "date", precision: 3, withTimezone: true });

export const complianceCases = pgTable(
  "compliance_cases",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    // A closed code: `clinician`, `work_inbox` or `age_below_line`. What they said is nowhere.
    signal: text("signal").notNull(),
    subjectHash: text("subject_hash").notNull(),
    market: text("market").notNull(),
    channel: text("channel").notNull(),
    openedAt: instant("opened_at").defaultNow().notNull(),
    // When the clock runs out. From `caseClockDays`, a research reading for counsel.
    dueAt: instant("due_at").notNull(),
    closedAt: instant("closed_at"),
    closedBy: text("closed_by"),
    closedReason: text("closed_reason"),
  },
  (table) => [
    // One open case per person per signal. A second sign adds nothing to the clock.
    uniqueIndex("compliance_cases_open_uidx")
      .on(table.subjectHash, table.signal)
      .where(sql`${table.closedAt} IS NULL`),
    index("compliance_cases_due_idx")
      .on(table.dueAt)
      .where(sql`${table.closedAt} IS NULL`),
    check(
      "compliance_cases_signal_check",
      sql`${table.signal} IN ('clinician', 'work_inbox', 'age_below_line')`
    ),
  ]
);
