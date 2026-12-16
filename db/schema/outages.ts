/**
 * When the deployment itself was down, and the one line each person is owed about it (decisions
 * NL1 to NL3). A process that comes back after the last heartbeat of the messaging sweep, by more
 * than a few minutes, or a shutdown that said it was going, opens an `outages` row; the first sweep
 * after it runs the recovery once and stamps `recovered_at`. The row itself is about nobody: two
 * instants, how it was found and when it was dealt with.
 */
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { conversations } from "./messaging";

const instant = (name: string) =>
  timestamp(name, { mode: "date", precision: 3, withTimezone: true });

/** How an outage was found: a gap in the heartbeat, or a shutdown that said so on its way out. */
export const outageDetections = ["heartbeat", "shutdown"] as const;

export const outages = pgTable(
  "outages",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    // The last moment anything here was known to be running.
    startedAt: instant("started_at").notNull(),
    // When a process came back. Null while a shutdown's row waits for one.
    endedAt: instant("ended_at"),
    detectedBy: text("detected_by", { enum: outageDetections }).notNull(),
    // Whoever ran the recovery, once, set this. A recovery that broke off is tried again.
    recoveredAt: instant("recovered_at"),
    createdAt: instant("created_at").defaultNow().notNull(),
  },
  (table) => [
    check(
      "outages_detected_by_check",
      sql`${table.detectedBy} IN ('heartbeat', 'shutdown')`
    ),
    index("outages_recovery_idx").on(table.recoveredAt, table.startedAt),
  ]
);

/** One reminder that came due while we were down, said in the offline line instead of on its own. */
export interface MissedReminder {
  /** ISO. When it was due. */
  readonly at: string;
  /** Its own words, as it would have gone. Cleared once the line has gone. */
  readonly say: string;
}

/**
 * The one line a person is owed after an outage: the work it picks back up, by id, and the
 * reminders it says were missed. A reminder's words wait here only until the line has gone, and the
 * row goes with the conversation, so "delete everything" takes it too. A sent row is deleted a day
 * later by the sweep, and nothing here is exported, because nothing here outlives a day.
 */
export const outageNotices = pgTable(
  "outage_notices",
  {
    outageId: uuid("outage_id")
      .notNull()
      .references(() => outages.id, { onDelete: "cascade" }),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    // Work it picks back up, as background task ids. Their labels are read when it goes.
    taskIds: jsonb("task_ids").$type<readonly string[]>().default([]).notNull(),
    // Routines that were under way, as scheduled job ids.
    routineIds: jsonb("routine_ids")
      .$type<readonly string[]>()
      .default([])
      .notNull(),
    missed: jsonb("missed")
      .$type<readonly MissedReminder[]>()
      .default([])
      .notNull(),
    // Whether one of those reminders was at a time they named, which lets it through quiet hours.
    timeNamed: boolean("time_named").default(false).notNull(),
    status: text("status", { enum: ["pending", "sent", "dropped"] })
      .default("pending")
      .notNull(),
    retryAt: instant("retry_at"),
    sentAt: instant("sent_at"),
    createdAt: instant("created_at").defaultNow().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.outageId, table.conversationId] }),
    check(
      "outage_notices_status_check",
      sql`${table.status} IN ('pending', 'sent', 'dropped')`
    ),
    index("outage_notices_due_idx").on(table.status, table.retryAt),
  ]
);
