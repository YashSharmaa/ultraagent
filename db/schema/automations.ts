/**
 * Automations built by talking (wave 8, 8B; decisions AT1 to AT14). An automation is data: its
 * trigger, its read step, its condition, its offer and its commit steps (`spec`, checked against
 * `automationSpecSchema` on every read), what its last run read (`state`: figures, digests and
 * which side of a place's edge, never a page's words), when it runs next, and a lease so every
 * replica can sweep at once without running one twice. Each run is a row of its own, with its line
 * in code's words and the one next step it may still be waiting on their tap for. Whether someone
 * wants the weekly recap is a row of its own too, holding no words.
 *
 * Every table here goes with its conversation (a foreign key that cascades), so "delete everything"
 * takes them with the transcript; "forget X" deletes an automation whose label or spec holds X, its
 * runs with it (`forgetInAutomations`); an export carries each (`automationsForExport`); and
 * retention takes runs past 30 days and an automation once it has ended and its errand has gone
 * (`purgeAutomations`). `tests/rights/coverage.test.ts` names them.
 */
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import {
  automationStatuses,
  runOutcomes,
  runTriggers,
} from "@core/automations/model";
import { conversations } from "./messaging";

const instant = (name: string) =>
  timestamp(name, { mode: "date", precision: 3, withTimezone: true });

export const automations = pgTable(
  "automations",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    /** The person, as their conversation holds them. */
    userId: text("user_id").notNull(),
    market: text("market").notNull(),
    channel: text("channel").notNull(),
    subjectHash: text("subject_hash").notNull(),
    /** `standing` or `countdown`, as its spec says, for the sweep's look-ups. */
    kind: text("kind", { enum: ["standing", "countdown"] }).notNull(),
    /** A few of their own words, as its card, its errand and the board show it. */
    label: text("label").notNull(),
    spec: jsonb("spec").notNull(),
    state: jsonb("state").notNull().default({}),
    status: text("status", { enum: automationStatuses })
      .notNull()
      .default("active"),
    /** When it runs or looks next: its time, a place's next look, a countdown's next alarm. */
    nextRunAt: instant("next_run_at"),
    lastRunAt: instant("last_run_at"),
    runs: integer("runs").notNull().default(0),
    /** Runs in a row that could not read. */
    failures: integer("failures").notNull().default(0),
    expiresAt: instant("expires_at").notNull(),
    leaseToken: uuid("lease_token"),
    leaseUntil: instant("lease_until"),
    createdAt: instant("created_at").defaultNow().notNull(),
    updatedAt: instant("updated_at").defaultNow().notNull(),
  },
  (table) => [
    index("automations_due_idx").on(table.status, table.nextRunAt),
    index("automations_conversation_idx").on(
      table.conversationId,
      table.status
    ),
    index("automations_user_idx").on(table.userId, table.status),
    check(
      "automations_kind_check",
      sql`${table.kind} IN ('standing', 'countdown')`
    ),
    check(
      "automations_status_check",
      sql`${table.status} IN ('active', 'paused', 'done', 'deleted', 'expired', 'failed')`
    ),
    check(
      "automations_label_check",
      sql`char_length(${table.label}) between 1 and 120`
    ),
    check(
      "automations_counts_check",
      sql`${table.runs} >= 0 and ${table.failures} >= 0`
    ),
  ]
);

/**
 * One run of an automation: what set it off, what it came to, its line in code's words as the card
 * shows it, the offer its message carried, and a next commit step that waits on their tap (the
 * calendar, with exactly the title and day it will add), until they answer it.
 */
export const automationRuns = pgTable(
  "automation_runs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    automationId: uuid("automation_id")
      .notNull()
      .references(() => automations.id, { onDelete: "cascade" }),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    /** Its number, from 1, in the order its automation ran. */
    n: integer("n").notNull(),
    trigger: text("trigger", { enum: runTriggers }).notNull(),
    outcome: text("outcome", { enum: runOutcomes }).notNull(),
    line: text("line").notNull(),
    offerId: uuid("offer_id"),
    messageKey: text("message_key"),
    /** A next step that waits on their tap: what it will do, exactly. */
    step: jsonb("step"),
    stepState: text("step_state", {
      enum: ["asked", "done", "declined", "failed"],
    }),
    at: instant("at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("automation_runs_n_uidx").on(table.automationId, table.n),
    index("automation_runs_conversation_idx").on(
      table.conversationId,
      table.at
    ),
    index("automation_runs_offer_idx").on(table.offerId),
    check(
      "automation_runs_trigger_check",
      sql`${table.trigger} IN ('schedule', 'place', 'fallback', 'manual', 'alarm')`
    ),
    check(
      "automation_runs_outcome_check",
      sql`${table.outcome} IN ('offered', 'told', 'quiet', 'unreadable', 'held', 'skipped')`
    ),
    check(
      "automation_runs_step_check",
      sql`${table.stepState} IS NULL OR ${table.stepState} IN ('asked', 'done', 'declined', 'failed')`
    ),
    check(
      "automation_runs_line_check",
      sql`char_length(${table.line}) between 1 and 240`
    ),
  ]
);

/**
 * Whether someone wants the weekly "what I did for you" card (AT12): on unless they said no, and
 * the week it last went, so it goes once a week. No words.
 */
export const recapChoices = pgTable("recap_choices", {
  conversationId: uuid("conversation_id")
    .primaryKey()
    .references(() => conversations.id, { onDelete: "cascade" }),
  off: boolean("off").notNull().default(false),
  /** The week it last went, as an ISO week ("2026-W46"), where they are. */
  lastWeek: text("last_week"),
  updatedAt: instant("updated_at").defaultNow().notNull(),
});
