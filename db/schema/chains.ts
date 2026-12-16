/**
 * Chains (wave 8, 8A; decisions CH1 onwards): an errand of kind `chain` whose plan is typed steps
 * advanced by code from these rows. `chains` holds the plan, where it is and its lease; each step's
 * row holds its status, what holds its work (a task root, a monitor, an offer, a schedule) and what
 * it found, with the keys already told; `errand_grants` holds N10's bounded yes; and
 * `chain_journal` what happened, as codes and counts and never words.
 *
 * Every table here goes with its conversation and its errand (foreign keys that cascade), so
 * "delete everything" takes it with the transcript. "Forget X" scrubs a plan's and a step's words
 * and ends a chain about X (`forgetInChains`), and a line still owed that holds X goes with it; an
 * export carries each (`chainsForExport`); and retention takes a chain with its errand, by the
 * foreign key, when `purgeEndedErrands` takes the errand.
 * `tests/rights/coverage.test.ts` names them.
 */
import { sql } from "drizzle-orm";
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
  uuid,
} from "drizzle-orm/pg-core";
import { nothingKept } from "@core/control-plane/registry/pieces";
import type { KeptWords } from "@core/control-plane/registry/pieces";
import type { GrantDraft } from "@core/errands/grants";
import {
  chainStatuses,
  chainStepOutcomes,
  chainStepStatuses,
} from "@core/errands/machine";
import type { ChainFindings, ChainOwedLine } from "@core/errands/machine";
import type { ChainPlan } from "@core/errands/plan";
import { errands } from "./errands";
import { conversations } from "./messaging";

const instant = (name: string) =>
  timestamp(name, { mode: "date", precision: 3, withTimezone: true });

export const chains = pgTable(
  "chains",
  {
    /** The same as its errand's `source_id`. */
    id: uuid("id").defaultRandom().primaryKey(),
    errandId: uuid("errand_id")
      .notNull()
      .unique()
      .references(() => errands.id, { onDelete: "cascade" }),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull(),
    market: text("market").notNull(),
    channel: text("channel").notNull(),
    subjectHash: text("subject_hash").notNull(),
    /** Their words, as the plan holds them: scrubbed by "forget X", gone with the errand. */
    plan: jsonb("plan").$type<ChainPlan>().notNull(),
    /**
     * The plan's name by its pieces (the cold check on batch 7b's fixes): the model's words as its
     * call sent them, which its legs are worded from; none for a plan built in code. The plan above
     * holds the same words as text, for the read-back and a card. A chain kept before 0104 holds a
     * legacy piece, which words no leg (the table's own trigger refuses a new one). Kept words alone
     * (PRG255): only `storedOf` makes them, and this column's own read.
     */
    named: jsonb("named").$type<KeptWords>().notNull().default(nothingKept()),
    /**
     * What they asked, in their own words, from the turn that planned it: what its legs' gates and
     * judge read as their request, as any job's do. Cleared by "forget X" when it holds X.
     */
    request: text("request"),
    /** The same, by its pieces: theirs as their turn's record holds them, or none (as `named`). */
    asked: jsonb("asked").$type<KeptWords>().notNull().default(nothingKept()),
    /** The sites they named themselves in that turn, which its legs may read (as `start_task`'s). */
    vouchedHosts: jsonb("vouched_hosts")
      .$type<readonly string[]>()
      .notNull()
      .default([]),
    status: text("status", { enum: chainStatuses })
      .notNull()
      .default("planned"),
    /** The step it is on, from 1. */
    cursor: integer("cursor").notNull().default(1),
    /** The round of a chain that repeats, from 1. */
    round: integer("round").notNull().default(1),
    /** When the conductor looks next. Nothing: only an event wakes it. */
    wakeAt: instant("wake_at"),
    leaseToken: uuid("lease_token"),
    leaseUntil: instant("lease_until"),
    /** The envelope they agreed, in micros, and what its legs have spent of it (N11). */
    budgetMicros: integer("budget_micros").notNull(),
    spentMicros: integer("spent_micros").notNull().default(0),
    /** What the plan was estimated at, said back with its [Start]. */
    estimateMicros: integer("estimate_micros").notNull(),
    /** The offer their [Start] answers, while it is planned. */
    startOfferId: uuid("start_offer_id"),
    /** The offer that asks to spend more, while its envelope is spent (N11). */
    budgetOfferId: uuid("budget_offer_id"),
    /** Their zone when it was planned, for a repeat's time and the words it says times in. */
    zone: text("zone"),
    /** It stops whatever happens by then. */
    endsAt: instant("ends_at").notNull(),
    /** Lines something held back (quiet hours, a meeting, the day's cap), each to go at its time (CH16). */
    owed: jsonb("owed").$type<readonly ChainOwedLine[]>().notNull().default([]),
    /** When the first of them is due: a chain asleep till its round still says what it owes. */
    owedAt: instant("owed_at"),
    endedAt: instant("ended_at"),
    createdAt: instant("created_at").defaultNow().notNull(),
    updatedAt: instant("updated_at").defaultNow().notNull(),
    /**
     * When its words were last written: made, or a word written into their plan, request or pieces
     * that the field did not hold (0107). Stamped by the table's own trigger from the row's own
     * times, whatever writes it, an older image's included, so a stretch's forget and incognito's end
     * reach words written in their time into a row made before it. A write that only takes words
     * out (a forget, a plan with fewer words) or writes none never moves it (PRG293).
     */
    wordsAt: instant("words_at").defaultNow().notNull(),
    /**
     * When words last went out of those fields, by the same trigger, whatever writes it: what the
     * nightly retention run reads to find a forget or a plan an older image wrote, which left the
     * pieces as they were (PRG293). None for a chain no word has left.
     */
    wordsCutAt: instant("words_cut_at"),
  },
  (table) => [
    index("chains_due_idx")
      .on(table.wakeAt)
      .where(
        sql`${table.status} IN ('running', 'waiting', 'sleeping') AND ${table.wakeAt} IS NOT NULL`
      ),
    index("chains_owed_idx")
      .on(table.owedAt)
      .where(sql`${table.owedAt} IS NOT NULL`),
    index("chains_conversation_idx").on(table.conversationId, table.createdAt),
    check(
      "chains_status_check",
      sql`${table.status} IN ('planned', 'running', 'waiting', 'sleeping', 'paused', 'done', 'failed', 'cancelled')`
    ),
    check("chains_cursor_check", sql`${table.cursor} >= 1`),
    check("chains_budget_check", sql`${table.budgetMicros} >= 0`),
  ]
);

export const chainSteps = pgTable(
  "chain_steps",
  {
    chainId: uuid("chain_id")
      .notNull()
      .references(() => chains.id, { onDelete: "cascade" }),
    place: integer("place").notNull(),
    kind: text("kind").notNull(),
    /**
     * The step's name, and what its leg is told (a job's assignment) or its reminder says (an act's
     * words), by their pieces as the model wrote them in the plan (as `chains.named` keeps the
     * plan's name): none for a plan built in code, a legacy piece for a step kept before 0104.
     */
    named: jsonb("named").$type<KeptWords>().notNull().default(nothingKept()),
    assigned: jsonb("assigned")
      .$type<KeptWords>()
      .notNull()
      .default(nothingKept()),
    /**
     * The page a checkout or a fare act opens where what it reads found none of its own, by its
     * pieces as the model wrote it in the plan (0106): its address (the act's own, or the page its
     * watch watches) and its site (the one the act names, or that page's host). None for any other
     * step, a plan built in code, or a step kept before 0106.
     */
    address: jsonb("address")
      .$type<KeptWords>()
      .notNull()
      .default(nothingKept()),
    site: jsonb("site").$type<KeptWords>().notNull().default(nothingKept()),
    status: text("status", { enum: chainStepStatuses })
      .notNull()
      .default("pending"),
    outcome: text("outcome", { enum: chainStepOutcomes }),
    /** Legs taken this round. */
    legs: integer("legs").notNull().default(0),
    /** What holds its work now: a leg's task root, a watch's monitor, an ask's offer. */
    taskId: uuid("task_id"),
    monitorId: uuid("monitor_id"),
    offerId: uuid("offer_id"),
    scheduleId: text("schedule_id"),
    /** What it found: items with their keys, a figure, a checkout's stage. Page facts only. */
    findings: jsonb("findings").$type<ChainFindings>(),
    /** What a leg carries to the next one, as data: what was found and read so far. */
    carry: text("carry"),
    /** Keys of what a tell has said, across rounds, so nothing is said twice (CH5). */
    told: jsonb("told").$type<readonly string[]>().notNull().default([]),
    /** The last figure a tell said, for "only if it moved". */
    toldMinor: integer("told_minor"),
    /** A wait's own clock. */
    wakeAt: instant("wake_at"),
    startedAt: instant("started_at"),
    endedAt: instant("ended_at"),
    updatedAt: instant("updated_at").defaultNow().notNull(),
    /**
     * When its words were last written: its pieces, what it found or what a leg carries (0107),
     * stamped by the table's own trigger from the row's own time.
     */
    wordsAt: instant("words_at").defaultNow().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.chainId, table.place] }),
    index("chain_steps_task_idx").on(table.taskId),
    index("chain_steps_monitor_idx").on(table.monitorId),
    index("chain_steps_offer_idx").on(table.offerId),
    check(
      "chain_steps_status_check",
      sql`${table.status} IN ('pending', 'running', 'waiting', 'done', 'skipped', 'failed', 'cancelled')`
    ),
  ]
);

/**
 * Their yes to a plan, bounded and checked in code (N10): the step it covers, the site, the total
 * with fees and its currency, refundable only, until when, and how many uses are left.
 */
export const errandGrants = pgTable(
  "errand_grants",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    chainId: uuid("chain_id")
      .notNull()
      .references(() => chains.id, { onDelete: "cascade" }),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull(),
    place: integer("place").notNull(),
    bounds: jsonb("bounds").$type<GrantDraft>().notNull(),
    usesLeft: integer("uses_left").notNull(),
    /** The offer their yes answered, which named every bound. */
    offerId: uuid("offer_id"),
    expiresAt: instant("expires_at").notNull(),
    revokedAt: instant("revoked_at"),
    usedAt: instant("used_at"),
    createdAt: instant("created_at").defaultNow().notNull(),
  },
  (table) => [
    index("errand_grants_chain_idx").on(table.chainId, table.place),
    check("errand_grants_uses_check", sql`${table.usesLeft} >= 0`),
  ]
);

export const chainJournalCodes = [
  "planned",
  "started",
  "declined",
  "leg_started",
  "leg_ended",
  "armed",
  "hit",
  "checked",
  "asked",
  "answered",
  "acted",
  "covered",
  "not_covered",
  "told",
  "nothing_new",
  "slept",
  "woke",
  "budget_asked",
  "budget_raised",
  "paused",
  "resumed",
  "round",
  "done",
  "failed",
  "cancelled",
] as const;
export type ChainJournalCode = (typeof chainJournalCodes)[number];

/**
 * What happened to a chain, as codes, counts and amounts, never words: what the morning's "Since
 * yesterday" lines and a restart read. It holds nothing a person said, so it goes with its errand.
 */
export const chainJournal = pgTable(
  "chain_journal",
  {
    id: bigint("id", { mode: "bigint" })
      .primaryKey()
      .generatedAlwaysAsIdentity(),
    chainId: uuid("chain_id")
      .notNull()
      .references(() => chains.id, { onDelete: "cascade" }),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    code: text("code", { enum: chainJournalCodes }).notNull(),
    place: integer("place"),
    /** A count: legs, items found, items new. */
    count: integer("count"),
    /** A figure, in minor units, and its currency. */
    minor: integer("minor"),
    currency: text("currency"),
    /** It said something to them. */
    said: boolean("said").notNull().default(false),
    at: instant("at").defaultNow().notNull(),
  },
  (table) => [
    index("chain_journal_chain_idx").on(table.chainId, table.at),
    index("chain_journal_conversation_idx").on(table.conversationId, table.at),
  ]
);
