/**
 * Errands and offers (wave 7, 7A; decisions ER1 to ER12). An errand is one thing carried for a
 * person, numbered per person (#n); the rows that hold its work (a task tree, a monitor, a
 * schedule, an open loop) stay the truth of where it is, and an errand row adds only the handle, a
 * pause, how it ended and the plan a restart needs. An offer is what we said we could do next, as
 * data: what a yes does, the values it is bound to, its source, its expiry and its state.
 *
 * Every table here goes with its conversation (a foreign key that cascades), so "delete
 * everything" takes it with the transcript; "forget X" scrubs labels and plans and removes result
 * sets and offers that hold X (`forgetInErrands`); an export carries each (`errandsForExport`); and
 * retention takes an ended errand, its result sets and its offers once the market's messages go
 * (`purgeEndedErrands`). `tests/rights/coverage.test.ts` names them.
 */
import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import {
  errandKinds,
  errandOutcomes,
  offerActions,
  offerSources,
  offerStates,
} from "@core/errands/model";
import type { ErrandPlan, OfferSlots, ResultPick } from "@core/errands/model";
import { conversations } from "./messaging";

const instant = (name: string) =>
  timestamp(name, { mode: "date", precision: 3, withTimezone: true });

export const errands = pgTable(
  "errands",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull(),
    market: text("market").notNull(),
    channel: text("channel").notNull(),
    subjectHash: text("subject_hash").notNull(),
    /** Its number for them, "#2", in the order their errands began. Never reused. */
    handle: integer("handle").notNull(),
    kind: text("kind", { enum: errandKinds }).notNull(),
    /** What holds its work: a task root's id, a monitor's, a schedule's or an open loop's. */
    sourceId: text("source_id").notNull(),
    /** A few of their own words, as a status line and the board show it. */
    label: text("label").notNull(),
    /** The message it answers, so what it says can be threaded to that. */
    originMessageId: text("origin_message_id"),
    /** A topic of its own (7B's trial): a message inside it is about this errand. */
    threadId: text("thread_id"),
    /**
     * A job's plan, for "keep going" and "try again": its kind, label, request, assignment, parts
     * and the hosts they vouched for. Their words, so it is cleared when the errand ends unless an
     * offer to restart it stands, which then holds it until it is taken or runs out.
     */
    plan: jsonb("plan").$type<ErrandPlan>(),
    /** A loose end's next move: theirs (`them`) or ours (`us`). */
    waitingOn: text("waiting_on", { enum: ["them", "us"] }),
    /**
     * The day a loose end is due on their clock, read by code from `dueSaid` (`datesIn`), never a
     * date a model wrote; none where their words named no day it could read (ON-DUE-OWED).
     */
    dueOn: date("due_on", { mode: "string" }),
    /** Their words for when it is due, as they said it ("Friday", "kal"), shown beside the day. */
    dueSaid: text("due_said"),
    /** Who is owed it, besides them and us, in their words. A forget takes it like the label. */
    owedTo: text("owed_to"),
    pausedAt: instant("paused_at"),
    /** What a paused job had left of its time, so resuming gives it back. */
    pausedLeftMs: integer("paused_left_ms"),
    endedAt: instant("ended_at"),
    outcome: text("outcome", { enum: errandOutcomes }),
    /**
     * The one line of our own words an errand closed with (er-r56, plan round 5): their question,
     * whose word settled it, what and when. Never a mail's words. A forget takes it like the label.
     */
    resolution: text("resolution"),
    createdAt: instant("created_at").defaultNow().notNull(),
    updatedAt: instant("updated_at").defaultNow().notNull(),
    /**
     * When its words were last written: made, or its label, plan, loose end or closing line written again (0107).
     * Stamped by the table's own trigger from the row's own times, whatever writes it, an older
     * image's included, so a stretch's forget and incognito's end reach words written in their time
     * into a row made before it.
     */
    wordsAt: instant("words_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("errands_handle_uidx").on(table.userId, table.handle),
    uniqueIndex("errands_source_uidx").on(table.kind, table.sourceId),
    index("errands_conversation_idx").on(table.conversationId, table.createdAt),
    index("errands_open_idx")
      .on(table.userId)
      .where(sql`${table.endedAt} IS NULL`),
    check(
      "errands_kind_check",
      sql`${table.kind} IN ('job', 'watch', 'routine', 'reminder', 'loop', 'chain', 'automation', 'trip')`
    ),
    check(
      "errands_outcome_check",
      sql`${table.outcome} IS NULL OR ${table.outcome} IN ('done', 'failed', 'cancelled')`
    ),
    check("errands_handle_check", sql`${table.handle} >= 1`),
    check(
      "errands_label_check",
      sql`char_length(${table.label}) between 1 and 120`
    ),
    check(
      "errands_due_said_check",
      sql`${table.dueSaid} IS NULL OR char_length(${table.dueSaid}) between 1 and 40`
    ),
    check(
      "errands_owed_to_check",
      sql`${table.owedTo} IS NULL OR char_length(${table.owedTo}) between 1 and 60`
    ),
    check(
      "errands_resolution_check",
      sql`${table.resolution} IS NULL OR char_length(${table.resolution}) between 1 and 200`
    ),
  ]
);

/**
 * An errand's steps. A job's parts are its steps now, each with its own worker, so one part can be
 * stopped or changed on its own; 8A's typed steps (job, watch, wait, ask, act, make, tell) are rows
 * here too.
 */
export const errandSteps = pgTable(
  "errand_steps",
  {
    errandId: uuid("errand_id")
      .notNull()
      .references(() => errands.id, { onDelete: "cascade" }),
    /** From 1, in the order the parts were given. */
    place: integer("place").notNull(),
    kind: text("kind").notNull().default("job"),
    label: text("label").notNull(),
    /** The worker that runs it, for a job's part. */
    taskId: uuid("task_id"),
    createdAt: instant("created_at").defaultNow().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.errandId, table.place] }),
    index("errand_steps_task_idx").on(table.taskId),
  ]
);

/**
 * What happened to an errand, as codes and never words: begun, paused, resumed, changed, stopped,
 * kept going, offered, taken, and a status they asked for that a turn or the door answers
 * (`claimedBy`), so a status and a change sent together get one reply (GAP-57).
 */
export const errandEvents = pgTable(
  "errand_events",
  {
    id: bigint("id", { mode: "bigint" })
      .primaryKey()
      .generatedAlwaysAsIdentity(),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    errandId: uuid("errand_id").references(() => errands.id, {
      onDelete: "cascade",
    }),
    code: text("code").notNull(),
    /** Who answered a status they asked for: the door, or a turn by its key. */
    claimedBy: text("claimed_by"),
    at: instant("at").defaultNow().notNull(),
  },
  (table) => [
    index("errand_events_conversation_idx").on(
      table.conversationId,
      table.code,
      table.at
    ),
    check(
      "errand_events_code_check",
      sql`${table.code} IN ('begun', 'paused', 'resumed', 'changed', 'cancelled', 'kept_going', 'restarted', 'ended', 'offered', 'taken', 'declined', 'status_asked')`
    ),
  ]
);

/**
 * What a finished job kept (GAP-16): the picks of its card, each with the page it was read on, so
 * "get me the second one" two days later opens that page. Kept while the market keeps messages
 * (`expiresAt`), and scrubbed by "forget X".
 */
export const resultSets = pgTable(
  "result_sets",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    errandId: uuid("errand_id").references(() => errands.id, {
      onDelete: "cascade",
    }),
    userId: text("user_id").notNull(),
    market: text("market").notNull(),
    /** What a yes to a pick does: take a product, or a fare, to the step before payment. */
    action: text("action", { enum: ["checkout", "flight"] }).notNull(),
    label: text("label").notNull(),
    picks: jsonb("picks").$type<readonly ResultPick[]>().notNull(),
    /** The pick its card led with. */
    pick: integer("pick").notNull().default(1),
    /** The message that carried it, by its key in the transcript. */
    messageKey: text("message_key"),
    createdAt: instant("created_at").defaultNow().notNull(),
    expiresAt: instant("expires_at").notNull(),
  },
  (table) => [
    index("result_sets_conversation_idx").on(
      table.conversationId,
      table.createdAt
    ),
    index("result_sets_expires_idx").on(table.expiresAt),
    check(
      "result_sets_action_check",
      sql`${table.action} IN ('checkout', 'flight')`
    ),
  ]
);

/**
 * Messages that belong to an errand or answer an offer, by a key of the channel's: an inbound
 * message they swiped to reply with or a tap on an offer's button (`in:<event id>`), and a topic of
 * the errand's own (`thread:<id>`, 7B), so whatever is said there goes to that errand.
 */
export const errandMessages = pgTable(
  "errand_messages",
  {
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    ref: text("ref").notNull(),
    errandId: uuid("errand_id").references(() => errands.id, {
      onDelete: "cascade",
    }),
    offerId: uuid("offer_id").references(() => offers.id, {
      onDelete: "cascade",
    }),
    role: text("role", { enum: ["reply", "tap", "topic"] }).notNull(),
    createdAt: instant("created_at").defaultNow().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.conversationId, table.ref] }),
    check(
      "errand_messages_role_check",
      sql`${table.role} IN ('reply', 'tap', 'topic')`
    ),
  ]
);

/**
 * What we said we could do next, from any source (a card, a turn, a watch, help, a job's ending, a
 * forward or a voice note), so a yes, a number, a button or a reaction takes it up in code. Its
 * line and slots are words of ours bound to their errand, so it goes with the conversation, ends
 * at `expiresAt`, and is deleted by "forget X" when it holds X. Supersedes the offer kept on a
 * message (`conversation_messages.offer`, CC1), which is no longer written.
 */
export const offers = pgTable(
  "offers",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull(),
    market: text("market").notNull(),
    channel: text("channel").notNull(),
    errandId: uuid("errand_id").references(() => errands.id, {
      onDelete: "set null",
    }),
    source: text("source", { enum: offerSources }).notNull(),
    action: text("action", { enum: offerActions }).notNull(),
    label: text("label").notNull(),
    line: text("line").notNull(),
    tool: text("tool"),
    slots: jsonb("slots").$type<OfferSlots>().notNull().default({}),
    picks: jsonb("picks").$type<readonly ResultPick[]>().notNull().default([]),
    pick: integer("pick"),
    /** The turn whose reply carries it (a model's own offer), until that reply is on the record. */
    turnKey: text("turn_key"),
    /** The message that carries it, by its key in the transcript. */
    messageKey: text("message_key"),
    state: text("state", { enum: offerStates }).notNull().default("open"),
    createdAt: instant("created_at").defaultNow().notNull(),
    expiresAt: instant("expires_at").notNull(),
    answeredAt: instant("answered_at"),
  },
  (table) => [
    index("offers_open_idx")
      .on(table.conversationId, table.createdAt)
      .where(sql`${table.state} = 'open'`),
    index("offers_message_idx").on(table.conversationId, table.messageKey),
    index("offers_turn_idx").on(table.turnKey),
    index("offers_expires_idx").on(table.expiresAt),
    check(
      "offers_source_check",
      sql`${table.source} IN ('card', 'turn', 'watch', 'help', 'failure', 'forward', 'voice', 'automation')`
    ),
    check(
      "offers_action_check",
      sql`${table.action} IN ('checkout', 'flight', 'restart', 'keep_going', 'tool', 'chain', 'link')`
    ),
    check(
      "offers_state_check",
      sql`${table.state} IN ('open', 'taken', 'declined', 'expired', 'withdrawn')`
    ),
    check(
      "offers_tool_check",
      sql`${table.action} <> 'tool' OR ${table.tool} IS NOT NULL`
    ),
  ]
);
