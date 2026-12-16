/**
 * The investor desk's own rows (wave 8, 8G; decisions IV4 to IV9). Nothing here is a copy of a
 * mailbox, a CRM or a deck: a thesis and a portfolio are what the person told us, in their words;
 * a deal flow run holds our own line about each deck it read and the facts that stood up against
 * the deck's own words, kept for the card's buttons; a chase holds which companies sent their
 * update and the numbers that stood, kept for the sheet and the LP note. Each names how it is
 * forgotten (rule 8):
 * - a thesis and a portfolio go with their person, and on "forget my thesis" or "forget my
 *   portfolio";
 * - a run and its decks, and a chase and its rows, go with their conversation and their person,
 *   on "forget X" for a company or a sender in them, and at `expires_at` (14 days for deal flow,
 *   45 for a chase, so next month's sheet can say what changed).
 * All of them are in the export as `investorDesk`.
 */
import { sql } from "drizzle-orm";
import {
  check,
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
import type { DeckFacts } from "@core/investors/decks";
import { deckOutcomes, deckStates } from "@core/investors/decks";
import type { UpdateNumbers } from "@core/investors/portfolio";
import type { ThesisCriteria } from "@core/investors/thesis";
import { user } from "./auth";
import { conversations } from "./messaging";

const instant = (name: string) =>
  timestamp(name, { mode: "date", precision: 3, withTimezone: true });

/** Their thesis, in their own words and as the criteria read from them. One per person. */
export const investorTheses = pgTable("investor_theses", {
  userId: text("user_id")
    .primaryKey()
    .references(() => user.id, { onDelete: "cascade" }),
  subjectHash: text("subject_hash").notNull(),
  /** What they said, as they said it. */
  words: text("words").notNull(),
  criteria: jsonb("criteria").$type<ThesisCriteria>().notNull(),
  createdAt: instant("created_at").defaultNow().notNull(),
  updatedAt: instant("updated_at").defaultNow().notNull(),
});

/** The companies they back, as they named them: a name and the domain its founders write from. */
export const portfolioCompanies = pgTable(
  "portfolio_companies",
  {
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    domain: text("domain").notNull(),
    name: text("name").notNull(),
    contact: text("contact"),
    createdAt: instant("created_at").defaultNow().notNull(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.domain] })]
);

/** One "triage this week's deal flow": its card, and where its decks have got to. */
export const dealFlowRuns = pgTable(
  "deal_flow_runs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    /** What a button names it by, unique in its conversation. */
    tag: text("tag").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    market: text("market").notNull(),
    subjectHash: text("subject_hash").notNull(),
    /** The mailbox it read: `google` or `microsoft`. */
    provider: text("provider").notNull(),
    /** `reading` while a deck is still open, then `done`; `stopped` when they cancelled it. */
    status: text("status").notNull().default("reading"),
    since: instant("since").notNull(),
    createdAt: instant("created_at").defaultNow().notNull(),
    endedAt: instant("ended_at"),
    expiresAt: instant("expires_at").notNull(),
  },
  (table) => [
    uniqueIndex("deal_flow_runs_tag_idx").on(table.conversationId, table.tag),
    index("deal_flow_runs_user_idx").on(table.userId, table.createdAt),
    index("deal_flow_runs_expires_idx").on(table.expiresAt),
    check(
      "deal_flow_runs_status_check",
      sql`${table.status} IN ('reading', 'done', 'stopped')`
    ),
  ]
);

/**
 * One deck of a run, read by a job of its own. It holds where the deck is in their mailbox, our own
 * line about who sent it, and the facts that stood against the deck's words, never the deck.
 */
export const dealFlowDecks = pgTable(
  "deal_flow_decks",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    runId: uuid("run_id")
      .notNull()
      .references(() => dealFlowRuns.id, { onDelete: "cascade" }),
    messageId: text("message_id").notNull(),
    threadId: text("thread_id").notNull(),
    attachmentId: text("attachment_id"),
    fileName: text("file_name").notNull(),
    /** Who sent it, as the card says it: "Rohan Das (startup.example)". */
    sender: text("sender").notNull(),
    /** Their address, for a pass or an ask for a call that answers them. */
    senderAddress: text("sender_address"),
    subject: text("subject").notNull(),
    receivedAt: instant("received_at").notNull(),
    /** A DocSend link the mail held instead of a file. */
    docsendUrl: text("docsend_url"),
    state: text("state", { enum: deckStates }).notNull().default("queued"),
    failure: text("failure"),
    facts: jsonb("facts").$type<DeckFacts>(),
    outcome: text("outcome", { enum: deckOutcomes }),
    attempts: integer("attempts").notNull().default(0),
    /** While a job holds it: another job leaves it alone until then. */
    leaseUntil: instant("lease_until"),
    readAt: instant("read_at"),
  },
  (table) => [
    index("deal_flow_decks_run_idx").on(table.runId),
    uniqueIndex("deal_flow_decks_source_idx").on(
      table.runId,
      table.messageId,
      table.fileName
    ),
    check(
      "deal_flow_decks_state_check",
      sql`${table.state} IN ('queued', 'reading', 'read', 'failed', 'link')`
    ),
  ]
);

/** One "chase the portfolio updates": its card, the month it is for, and when it runs out. */
export const portfolioChases = pgTable(
  "portfolio_chases",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tag: text("tag").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    market: text("market").notNull(),
    subjectHash: text("subject_hash").notNull(),
    provider: text("provider").notNull(),
    /** "October 2026", as the card and the sheet say it. */
    month: text("month").notNull(),
    since: instant("since").notNull(),
    createdAt: instant("created_at").defaultNow().notNull(),
    /** When the watch on the missing ones last looked. */
    lookedAt: instant("looked_at"),
    expiresAt: instant("expires_at").notNull(),
  },
  (table) => [
    uniqueIndex("portfolio_chases_tag_idx").on(table.conversationId, table.tag),
    index("portfolio_chases_user_idx").on(table.userId, table.createdAt),
    index("portfolio_chases_expires_idx").on(table.expiresAt),
  ]
);

/** One company of a chase: whether its update came, where it is, and the numbers that stood. */
export const portfolioChaseRows = pgTable(
  "portfolio_chase_rows",
  {
    chaseId: uuid("chase_id")
      .notNull()
      .references(() => portfolioChases.id, { onDelete: "cascade" }),
    place: integer("place").notNull(),
    company: text("company").notNull(),
    domain: text("domain").notNull(),
    contact: text("contact"),
    messageId: text("message_id"),
    threadId: text("thread_id"),
    subject: text("subject"),
    receivedAt: instant("received_at"),
    numbers: jsonb("numbers").$type<UpdateNumbers>(),
    nudgedAt: instant("nudged_at"),
  },
  (table) => [primaryKey({ columns: [table.chaseId, table.place] })]
);
