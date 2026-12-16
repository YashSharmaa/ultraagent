/**
 * One person across channels (wave 8, 8F; decisions ID1 to ID7). A pairing holds a code made in a
 * person's home chat for another channel, until that channel sends it back and the home chat says
 * yes; it keeps a hash of the code, never the code. Misses count wrong codes from one sender, so six
 * digits cannot be walked. An urgent climb is a message marked as one that will not wait, watched
 * for a sign they saw it before it climbs once to another of their chats (the urgent ladder).
 *
 * How each is forgotten, exported and kept (rule 8): a pairing goes with the home account and its
 * conversation, is never anything to export, and goes a day after it settles or runs out
 * (`purgeSettledPairings`). A miss holds a hash and a count, and goes after its hour. A climb holds
 * no words, only the key of the message it watches, goes with that conversation, and goes a day
 * after it settles. `tests/rights/coverage.test.ts` names them.
 */
import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { user } from "./auth";
import { conversations } from "./messaging";

const instant = (name: string) =>
  timestamp(name, { mode: "date", precision: 3, withTimezone: true });

export const pairingStates = [
  "waiting",
  "presented",
  "linked",
  "declined",
  "expired",
] as const;

export const channelPairings = pgTable(
  "channel_pairings",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    /** The account that already knows them: where the code was made and the yes is asked. */
    homeUserId: text("home_user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    homeChannel: text("home_channel").notNull(),
    homeExternalId: text("home_external_id").notNull(),
    homeConversationId: uuid("home_conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    market: text("market").notNull(),
    /** The channel the code has to come back from. */
    forChannel: text("for_channel").notNull(),
    /** Keyed to the channel, so a code means nothing on another. Never the code itself. */
    codeHash: text("code_hash").notNull(),
    state: text("state", { enum: pairingStates }).notNull().default("waiting"),
    /** Who sent the code back, once it came. */
    joinerExternalId: text("joiner_external_id"),
    joinerUserId: text("joiner_user_id"),
    joinerConversationId: uuid("joiner_conversation_id").references(
      () => conversations.id,
      { onDelete: "set null" }
    ),
    /** A move: the identity on that channel that closes once the joiner is in. */
    replacesExternalId: text("replaces_external_id"),
    /** The account the joiner came from, emptied by the link, deleted once nothing runs in it. */
    foldedUserId: text("folded_user_id"),
    /** The question asked at home, by its key, so only a yes to that question answers it. */
    questionKey: text("question_key"),
    expiresAt: instant("expires_at").notNull(),
    createdAt: instant("created_at").defaultNow().notNull(),
    updatedAt: instant("updated_at").defaultNow().notNull(),
  },
  (table) => [
    check(
      "channel_pairings_state_check",
      sql`${table.state} IN ('waiting', 'presented', 'linked', 'declined', 'expired')`
    ),
    // Two open codes never share a value on one channel, so a code names one pairing.
    uniqueIndex("channel_pairings_code_uidx")
      .on(table.forChannel, table.codeHash)
      .where(sql`${table.state} = 'waiting'`),
    index("channel_pairings_home_idx").on(table.homeConversationId),
    index("channel_pairings_expires_idx").on(table.expiresAt),
    index("channel_pairings_folded_idx")
      .on(table.foldedUserId)
      .where(sql`${table.foldedUserId} IS NOT NULL`),
  ]
);

/** Wrong codes from one sender, by a keyed hash of who they are, for an hour (ID2). */
export const channelPairingMisses = pgTable(
  "channel_pairing_misses",
  {
    channel: text("channel").notNull(),
    subjectHash: text("subject_hash").notNull(),
    misses: integer("misses").notNull().default(0),
    since: instant("since").defaultNow().notNull(),
  },
  (table) => [primaryKey({ columns: [table.channel, table.subjectHash] })]
);

export const climbStates = ["waiting", "climbed", "settled"] as const;

/** One urgent message, watched for a sign they saw it (ID7). Its words stay on its own row. */
export const urgentClimbs = pgTable(
  "urgent_climbs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    /** Where it went first, and the key it went with. */
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    messageKey: text("message_key").notNull(),
    channel: text("channel").notNull(),
    market: text("market").notNull(),
    /** What kind of message it was, so its climb goes under the same rules. */
    kind: text("kind").notNull(),
    sentAt: instant("sent_at").notNull(),
    state: text("state", { enum: climbStates }).notNull().default("waiting"),
    /** Where it climbed to, or why it settled where it was. Codes, never words. */
    climbedTo: uuid("climbed_to"),
    reason: text("reason"),
    createdAt: instant("created_at").defaultNow().notNull(),
    updatedAt: instant("updated_at").defaultNow().notNull(),
  },
  (table) => [
    check(
      "urgent_climbs_state_check",
      sql`${table.state} IN ('waiting', 'climbed', 'settled')`
    ),
    uniqueIndex("urgent_climbs_message_uidx").on(
      table.conversationId,
      table.messageKey
    ),
    index("urgent_climbs_waiting_idx")
      .on(table.sentAt)
      .where(sql`${table.state} = 'waiting'`),
    index("urgent_climbs_updated_idx").on(table.updatedAt),
  ]
);
