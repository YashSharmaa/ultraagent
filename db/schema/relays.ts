/**
 * One row for each line a person sent another through people messaging (PX3, PX4, PX10; plan 2.3).
 * It never holds words or file names: the words are in the sender's own transcript and in the
 * receiver's copy (an outbound row in the receiver's conversation, keyed `proactive:<message_key>`),
 * and a thing's receiver copy is a `made_files` row of the receiver's (`made_file_ids`). This row
 * is what finds those copies again: for "forget what I sent dhruv", for "forget what yash sent me",
 * for "forget everything" and for erasure, and for a reply routed back to its sender.
 *
 * How it is forgotten, exported and kept (rule 8): it goes with either person and with the
 * receiver's conversation (cascading keys), and the circle sweep deletes a row whose transcript row
 * is gone (`purgeRelays`). The export carries it as metadata only (`circlesForExport`): to whom,
 * when, what kind, never words. `tests/rights/coverage.test.ts` names it.
 */
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { user } from "./auth";
import { conversations } from "./messaging";
import { circleLists } from "./people";

const instant = (name: string) =>
  timestamp(name, { mode: "date", precision: 3, withTimezone: true });

/** What a relay carried, a closed list for the metric and the export (`RelayKind`). */
export const relayKinds = [
  "text",
  "gif",
  "picture",
  "audio",
  "video",
  "file",
  "made",
] as const;

/** The content screen's verdict on the words, read by the receiver's turn (G1). */
export const relayScreens = ["clean", "injected", "unscreened"] as const;

const inList = (values: readonly string[]) =>
  sql.raw(values.map((value) => `'${value}'`).join(", "));

export const circleMessages = pgTable(
  "circle_messages",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    senderUserId: text("sender_user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    receiverUserId: text("receiver_user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    /** A line to a list goes to each member under its own row and key. */
    listId: uuid("list_id").references(() => circleLists.id, {
      onDelete: "set null",
    }),
    receiverConversationId: uuid("receiver_conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    /** `px:<hash>`, once a send: made from the turn's key and the tool call's, and the receiver. */
    messageKey: text("message_key").notNull(),
    /**
     * What it carried, by id only: `m:<made file id>` of the sender's own, or `o:<hash part>` of a
     * file they sent us, kept as they sent it (PXS1).
     */
    thingKeys: text("thing_keys")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    /** The receiver-side copies: `made_files` rows in the receiver's conversation. */
    madeFileIds: uuid("made_file_ids")
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    kind: text("kind", { enum: relayKinds }).notNull(),
    screen: text("screen", { enum: relayScreens })
      .notNull()
      .default("unscreened"),
    /**
     * Jev read a payment asked for, a sign-in link or a code asked for in it, so the one fixed
     * caution line follows it in the receiver's chat, now or when a held line goes (PXS3).
     */
    caution: boolean("caution").notNull().default(false),
    /** When it went: until then a reply cannot be routed to it, and nothing counts it as sent. */
    sentAt: instant("sent_at"),
    createdAt: instant("created_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("circle_messages_key_idx").on(table.messageKey),
    index("circle_messages_receiver_idx").on(
      table.receiverConversationId,
      table.createdAt
    ),
    index("circle_messages_pair_idx").on(
      table.senderUserId,
      table.receiverUserId,
      table.createdAt
    ),
    check(
      "circle_messages_kind_check",
      sql`${table.kind} in (${inList(relayKinds)})`
    ),
    check(
      "circle_messages_screen_check",
      sql`${table.screen} in (${inList(relayScreens)})`
    ),
  ]
);
