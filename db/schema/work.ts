/**
 * The work desk's own rows (wave 7, 7G). Nothing here is a copy of someone's mailbox or CRM: what a
 * card lists is our own short line about a thread, kept two days for its buttons, and a draft is
 * the words we wrote for them, kept two days for the yes that sends it. How they write is a short
 * note of patterns, never their mail. Each row names how it is forgotten:
 * - a card goes with its conversation and its person, and at `expires_at`;
 * - a draft goes with its conversation, its person, the connection it was saved through, and at
 *   `expires_at`;
 * - the style note goes with the connection it was learnt from (disconnecting deletes it), with
 *   its person, and when they say "forget how I write" or "don't learn from my mail".
 *
 * A card's lines, a draft's recipients, subject and words, and the style note are sealed at rest
 * (decision DAR2): the table holds only their ciphertext, read back as words through these columns.
 *
 * The connection is a grant of ours (`connector_accounts`, by the person and the provider's key),
 * or, where their mailbox is an Outlook the app-connection service holds in place of a grant of
 * ours, that account's own row (`app_connections`, OLK27): `app_connection_id` names it, and the
 * database then holds the row to it alone, never to a grant that is not there. That account's row
 * is made `deleting` the moment it is asked to go (`markAppsDeleting`), which takes these with it
 * in the same step; the key below is what still holds once the row itself goes.
 */
import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { sealedJson, sealedText } from "../sealing/columns";
import { appConnections } from "./app-connections";
import { user } from "./auth";
import { connectorAccounts } from "./connectors";
import { conversations } from "./messaging";

/**
 * The provider's key of the grant of ours a row hangs off, or null where the connection service
 * holds the account it came through (OLK27): written by the database, so a row can never name both
 * and the key to the grant holds wherever there is one.
 */
const grantOf = sql`CASE WHEN "app_connection_id" IS NULL THEN "provider" END`;

const instant = (name: string) =>
  timestamp(name, { mode: "date", precision: 3, withTimezone: true });

/** What a card lists: the inbox (`inbox`), or the deals that went quiet (`deals`). */
export const workCardKinds = ["inbox", "deals"] as const;

/**
 * One card a person was sent, with its rows as drawn and what happened to each, so a tap can be
 * answered and the card changed in place. The rows hold our own line about each thread or deal, with
 * one line quoted from the sender, and the ids to act on, never a whole message.
 */
export const workCards = pgTable(
  "work_cards",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    /** What a button names it by: a few characters, unique in its conversation. */
    tag: text("tag").notNull(),
    kind: text("kind", { enum: workCardKinds }).notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    /** Whose scope a reminder set from it goes under, as the turn named it. */
    scopeUserId: text("scope_user_id").notNull(),
    workspaceId: text("workspace_id").notNull(),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    market: text("market").notNull(),
    subjectHash: text("subject_hash").notNull(),
    provider: text("provider").notNull(),
    /** The card as `core/living/inbox.ts` draws it. */
    card: sealedJson("work_cards.card")("card").notNull(),
    createdAt: instant("created_at").defaultNow().notNull(),
    updatedAt: instant("updated_at").defaultNow().notNull(),
    expiresAt: instant("expires_at").notNull(),
  },
  (table) => [
    uniqueIndex("work_cards_tag_idx").on(table.conversationId, table.tag),
    index("work_cards_conversation_idx").on(
      table.conversationId,
      table.createdAt
    ),
    index("work_cards_expires_idx").on(table.expiresAt),
  ]
);

/**
 * A draft we saved in their own mailbox, with the exact words, so "send all the drafts from this
 * morning" can show each and send what the yes was to. Its body is ours, written for them.
 */
export const workDrafts = pgTable(
  "work_drafts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id").notNull(),
    provider: text("provider").notNull(),
    /**
     * The account at the connection service it was saved through, where their Outlook is held
     * there (OLK27); null for a grant of ours.
     */
    appConnectionId: text("app_connection_id").references(
      () => appConnections.id,
      { onDelete: "cascade" }
    ),
    /** The grant of ours it was saved through, by its key, or null (`grantOf`). */
    grantProvider: text("grant_provider").generatedAlwaysAs(grantOf),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    /** The mailbox's own id for the draft, to take it out once the mail is sent. */
    providerDraftId: text("provider_draft_id"),
    threadId: text("thread_id"),
    inReplyTo: text("in_reply_to"),
    to: sealedText("work_drafts.to")("to").array().notNull(),
    cc: sealedText("work_drafts.cc")("cc").array().notNull(),
    subject: sealedText("work_drafts.subject")("subject").notNull(),
    body: sealedText("work_drafts.body")("body").notNull(),
    /** The card row it answers, so that row ticks off: `<tag>:<row>`. */
    cardRow: text("card_row"),
    createdAt: instant("created_at").defaultNow().notNull(),
    sentAt: instant("sent_at"),
    expiresAt: instant("expires_at").notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.userId, table.grantProvider],
      foreignColumns: [connectorAccounts.userId, connectorAccounts.provider],
      name: "work_drafts_connection_fk",
    }).onDelete("cascade"),
    index("work_drafts_conversation_idx").on(
      table.conversationId,
      table.createdAt
    ),
    index("work_drafts_expires_idx").on(table.expiresAt),
  ]
);

/**
 * How someone writes email, learnt from their own sent mail after their yes: patterns only, as
 * `core/work/voice.ts` keeps them, and the words they can read and change. `learning` off keeps
 * no note, only that they said not to.
 */
export const workStyleNotes = pgTable(
  "work_style_notes",
  {
    /**
     * Its person, held to them by a key of its own: an account the connection service holds
     * outlives its person until the service has deleted it, so the note cannot go with that.
     */
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    provider: text("provider").notNull(),
    /**
     * The account at the connection service it was learnt from, where their Outlook is held there
     * (OLK27); null for a grant of ours.
     */
    appConnectionId: text("app_connection_id").references(
      () => appConnections.id,
      { onDelete: "cascade" }
    ),
    /** The grant of ours it was learnt from, by its key, or null (`grantOf`). */
    grantProvider: text("grant_provider").generatedAlwaysAs(grantOf),
    learning: text("learning").notNull().default("on"),
    note: sealedJson("work_style_notes.note")("note"),
    learntFrom: integer("learnt_from").notNull().default(0),
    createdAt: instant("created_at").defaultNow().notNull(),
    updatedAt: instant("updated_at").defaultNow().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.provider] }),
    foreignKey({
      columns: [table.userId, table.grantProvider],
      foreignColumns: [connectorAccounts.userId, connectorAccounts.provider],
      name: "work_style_notes_connection_fk",
    }).onDelete("cascade"),
    check(
      "work_style_notes_learning_check",
      sql`${table.learning} IN ('on', 'off')`
    ),
  ]
);
