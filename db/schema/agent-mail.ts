/**
 * The agent's own email address, one per person, and what it filed from mail they forwarded
 * (decisions AM1 to AM8). Senders are held as keyed hashes with a masked form to show them, so
 * the list of someone's addresses is not a list of addresses. A filed item holds the facts read
 * from a receipt, booking or bill, each one found word for word in the mail, and never its body.
 * All of it goes with the person on erasure.
 *
 * A filed item's facts and a sent mail's subject are sealed at rest (decision DAR2), and a filed
 * item keeps a keyed hash of its reference beside them, so a booking's later mail still finds it
 * (DAR4).
 */
import { sql } from "drizzle-orm";
import {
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
import { sealedJson, sealedText } from "../sealing/columns";
import { user } from "./auth";

const instant = (name: string) =>
  timestamp(name, { mode: "date", precision: 3, withTimezone: true });

export const agentMailAddresses = pgTable("agent_mail_addresses", {
  userId: text("user_id")
    .primaryKey()
    .references(() => user.id, { onDelete: "cascade" }),
  /**
   * What goes before the @: `<handle>.ua` (AMH1), or, for one made before, a name and a random
   * tail (AM1, still read: AMH6). Guessable, so the reading gate, not the address, keeps strangers
   * out. Unique, so two people never hold one, and a claim of one taken gets the next (AMH2).
   */
  localPart: text("local_part").notNull().unique(),
  market: text("market").notNull(),
  /** Mail that came in and was turned away, as a count: who sent it is not kept. */
  turnedAway: integer("turned_away").default(0).notNull(),
  lastTurnedAwayAt: instant("last_turned_away_at"),
  /** When they last changed its handle, so the next change waits 30 days (AMH9). */
  handleChangedAt: instant("handle_changed_at"),
  /**
   * When they were told the address, once (AMH13, AMH19): set only when words delivered to them
   * say it, whoever said it. One made before was told by the tool that made it.
   */
  toldAt: instant("told_at"),
  createdAt: instant("created_at").defaultNow().notNull(),
});

/**
 * Every address ever given out, as a keyed hash of its local part and nothing else (AMH8): no
 * user, no time and no plain handle, under a key the database does not hold, so the row cannot
 * be read back into an address or tied to anyone without it. Consulted by every claim and every
 * suggestion, so an address once given is never given to anyone else, after a change, a deletion,
 * an erasure or an account fold. Kept for good, on purpose: it stays when the person goes, and the
 * schedule says why (`retired_mail_addresses`).
 */
export const agentMailRetiredAddresses = pgTable(
  "agent_mail_retired_addresses",
  { localPartHash: text("local_part_hash").primaryKey() }
);

/**
 * An address someone changed away from (AMH3): it still reaches them, through the same reading
 * gate, until `receivesUntil`, 30 days after the change, and then stops, and nobody else may take
 * it before then. The row is the record of when it stops, and the sweep deletes it then. It goes
 * with the person.
 */
export const agentMailOldAddresses = pgTable(
  "agent_mail_old_addresses",
  {
    localPart: text("local_part").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    receivesUntil: instant("receives_until").notNull(),
    createdAt: instant("created_at").defaultNow().notNull(),
  },
  (table) => [
    index("agent_mail_old_addresses_user_idx").on(table.userId),
    index("agent_mail_old_addresses_until_idx").on(table.receivesUntil),
  ]
);

export const agentMailSenders = pgTable(
  "agent_mail_senders",
  {
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    senderHash: text("sender_hash").notNull(),
    /** As shown back to them, such as `ya***@gmail.com`. */
    masked: text("masked").notNull(),
    createdAt: instant("created_at").defaultNow().notNull(),
    /**
     * When they last said yes, in their own chat, to this address being theirs to write to their
     * agent from, so a mail they write from it is a message from them, answered by email back to it
     * (EMC14). Null for an address listed only to forward from, as every one listed before is.
     */
    writesAt: instant("writes_at"),
  },
  (table) => [primaryKey({ columns: [table.userId, table.senderHash] })]
);

export const filedKindValues = [
  "order",
  "trip",
  "bill",
  "other",
  "reply",
] as const;

/**
 * A mail the agent sent for someone, so a reply to it can come back to them (decision AM12). Its
 * reply address carries `tag`; who it went to is kept as keyed hashes, never as addresses, and
 * only to know a reply came from one of them. It goes with the person, and after `expiresAt` a
 * reply to it is no longer taken.
 */
export const agentMailSent = pgTable(
  "agent_mail_sent",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    tag: text("tag").notNull(),
    /** Keyed hashes of each address it went to. */
    recipients: jsonb("recipients").notNull(),
    /** The subject it went with, as the reply line names it. */
    subject: sealedText("agent_mail_sent.subject")("subject").notNull(),
    expiresAt: instant("expires_at").notNull(),
    createdAt: instant("created_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("agent_mail_sent_tag_uidx").on(table.userId, table.tag),
    index("agent_mail_sent_expiry_idx").on(table.expiresAt),
  ]
);

/**
 * A mail the person wrote to their own address and that became a message from them (decisions
 * EMC1 to EMC8): one row a mail, so a redelivery is one message and the rate limit counts them.
 * Their message itself is a line of their chat, as anything they send there. `replyTo` is the
 * proven address its answer goes back to and `messageId` the mail's own id, to thread it: both are
 * kept only until the answer goes, or `expiresAt`, a day on, and the sweep deletes the row then.
 * A forget reaches it before that (SXR9, `forgetInMailMessages`): the row goes with its line, and
 * never keeps what a forget named, while its ids, keyed hash and times stay for its day, so the
 * same mail coming again is still the one message it was. It goes with the person.
 */
export const agentMailMessages = pgTable(
  "agent_mail_messages",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    /** The vendor's id for the mail. */
    sourceId: text("source_id").notNull(),
    conversationId: uuid("conversation_id").notNull(),
    /** The stored line's event id in their chat (`<channel>:agent-mail:<id>`). */
    providerEventId: text("provider_event_id").notNull(),
    replyTo: text("reply_to"),
    messageId: text("message_id"),
    /** `References` before it, for the answer's own. */
    references: jsonb("references"),
    /**
     * What the proved mail is known by, keyed (its signed Message-ID, or the signature that proved
     * it), for the row's day, so the same mail sent again is no second message (EMC17).
     */
    messageKey: text("message_key"),
    subject: text("subject").notNull(),
    /** When its answer went, or a forget closed it so none goes (SXR9). */
    answeredAt: instant("answered_at"),
    expiresAt: instant("expires_at").notNull(),
    createdAt: instant("created_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("agent_mail_messages_source_uidx").on(
      table.userId,
      table.sourceId
    ),
    uniqueIndex("agent_mail_messages_key_uidx").on(
      table.userId,
      table.messageKey
    ),
    index("agent_mail_messages_user_idx").on(table.userId, table.createdAt),
    index("agent_mail_messages_open_idx")
      .on(table.conversationId)
      .where(sql`${table.answeredAt} IS NULL`),
    index("agent_mail_messages_expiry_idx").on(table.expiresAt),
  ]
);

export const filedItems = pgTable(
  "filed_items",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: filedKindValues }).notNull(),
    /** The vendor's id for the mail, so a redelivery files once. */
    sourceId: text("source_id").notNull(),
    /** Checked against `filedFactsSchema` in `core/agent-mail/filing.ts` on every read. */
    facts: sealedJson("filed_items.facts")("facts").notNull(),
    /**
     * A keyed hash of `facts.reference` without case (`lookupHashOf`), so a booking's later mail
     * finds this one while the facts stay sealed (DAR4). Null where it has none, and on a row from
     * before sealing until the pass seals its facts.
     */
    referenceHash: text("reference_hash"),
    receivedAt: instant("received_at").notNull(),
    /** Past this the market's message retention has run out for it. */
    expiresAt: instant("expires_at").notNull(),
    /** When the person was told. Held by quiet hours or a cap, the sweep tries again. */
    notifiedAt: instant("notified_at"),
    createdAt: instant("created_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("filed_items_source_uidx").on(table.userId, table.sourceId),
    index("filed_items_user_idx").on(table.userId, table.receivedAt.desc()),
    index("filed_items_expiry_idx").on(table.expiresAt),
    index("filed_items_unnotified_idx")
      .on(table.createdAt)
      .where(sql`${table.notifiedAt} IS NULL`),
  ]
);
