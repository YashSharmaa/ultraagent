/**
 * Messages we keep alive by changing them in place, instead of sending more (decisions LM5 to
 * LM7): one row a thing we carry, such as a job's card, holding which message it is on now and what
 * it last showed, never its words. The words are in the transcript, on the outbound row this points
 * at, so "what are you working on" and the next turn read what the person sees. A row goes with its
 * conversation, and with the thing it is about once that has settled and been told.
 *
 * And the latest point of a location someone is sharing live (LM8): one row a share, its newest
 * point only, gone when the share ends, so a move never becomes words and nothing keeps a trail.
 */
import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  doublePrecision,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { conversations } from "./messaging";

const instant = (name: string) =>
  timestamp(name, { mode: "date", precision: 3, withTimezone: true });

/** What a living message is for. Only `job` is drawn in wave 6; the rest are named for later ones. */
export const livingKinds = [
  "job",
  "board",
  "screen",
  "checklist",
  // The work desk's cards: the inbox, and the deals that went quiet (7G).
  "work",
  // An automation's card, or a countdown's (8B, AT5).
  "automation",
  // A trip's pinned itinerary (9C, TR3).
  "trip",
  // An errand's case card: one row per party its mail went to (er-r4, EC1).
  "correspondence",
] as const;

/**
 * `live` is being kept up to date. `settled` showed its last state and takes no more edits.
 * `gone` was taken back or could not be reached, and nothing edits it again.
 */
export const livingStatuses = ["live", "settled", "gone"] as const;

export const livingMessages = pgTable(
  "living_messages",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    channel: text("channel").notNull(),
    kind: text("kind", { enum: livingKinds }).notNull(),
    /** What it is about: a job's root task id. An id, never words. */
    subjectId: text("subject_id").notNull(),
    /** The message it is on now. A refused edit, or a move to the bottom, puts it on a new one. */
    providerMessageId: text("provider_message_id"),
    /** The outbound row whose body is its latest words, in the transcript. */
    outboundId: bigint("outbound_id", { mode: "bigint" }),
    /** What it last showed, without the clock: only a change here counts as news (C-10). */
    contentHash: text("content_hash"),
    /** What it last showed, the clock included. */
    renderHash: text("render_hash"),
    /** How many times it changed in place, over its whole life. */
    editCount: integer("edit_count").notNull().default(0),
    /** Edits on the message it is on now, for a channel that caps them (Linq: 5 in 15 minutes). */
    editsOnMessage: integer("edits_on_message").notNull().default(0),
    /** How many times it was sent again at the bottom (GAP-74). */
    moves: integer("moves").notNull().default(0),
    /** When the message it is on now went out. */
    sentAt: instant("sent_at"),
    lastEditAt: instant("last_edit_at"),
    /** The last real change: a stage, a count, something found or a question. */
    lastChangeAt: instant("last_change_at"),
    lastMovedAt: instant("last_moved_at"),
    /**
     * The newest step the work said it was on, in code's own fixed words ("Looking on
     * cradleworks.example."), never a model's or a page's. Shown until a newer one.
     */
    stage: text("stage"),
    stageAt: instant("stage_at"),
    /**
     * The AI notice its first send carried, when one was due, kept at its end through every change
     * so that changing it in place never takes back what they were told (decision DN2).
     */
    notice: text("notice"),
    pinned: boolean("pinned").notNull().default(false),
    status: text("status", { enum: livingStatuses }).notNull().default("live"),
    /** Whoever is changing it now, so two replicas never edit one message at once. */
    leaseUntil: instant("lease_until"),
    createdAt: instant("created_at").defaultNow().notNull(),
    updatedAt: instant("updated_at").defaultNow().notNull(),
  },
  (table) => [
    check(
      "living_messages_kind_check",
      sql`${table.kind} IN ('job', 'board', 'screen', 'checklist', 'work', 'automation', 'trip', 'correspondence')`
    ),
    check(
      "living_messages_status_check",
      sql`${table.status} IN ('live', 'settled', 'gone')`
    ),
    uniqueIndex("living_messages_subject_uidx").on(
      table.conversationId,
      table.kind,
      table.subjectId
    ),
    index("living_messages_live_idx")
      .on(table.updatedAt)
      .where(sql`${table.status} = 'live'`),
  ]
);

/**
 * The newest point of a location someone is sharing live (LM8). One row a share, written over by
 * each move, and deleted once the share has ended: the latest point only, as P5 asks. Only the
 * person's own direct chat writes one.
 */
export const liveLocations = pgTable(
  "live_locations",
  {
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    /** The message the share is, which each move edits. */
    providerMessageId: text("provider_message_id").notNull(),
    latitude: doublePrecision("latitude").notNull(),
    longitude: doublePrecision("longitude").notNull(),
    /** When the share ends, from its `live_period`. */
    liveUntil: instant("live_until").notNull(),
    moves: integer("moves").notNull().default(0),
    updatedAt: instant("updated_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("live_locations_share_uidx").on(
      table.conversationId,
      table.providerMessageId
    ),
    index("live_locations_until_idx").on(table.liveUntil),
  ]
);
