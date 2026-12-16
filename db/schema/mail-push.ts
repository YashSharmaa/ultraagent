/**
 * A watch on a connected mailbox's inbox, for its push (decisions GPU6 to GPU8). Metadata only: the
 * mailbox's address is never stored, only a keyed hash of it, which maps a ping to the connection;
 * Gmail's change counter; when the watch ends; and the per-mailbox debounce. No message, no id of
 * one, no word of anyone's. The row hangs off the connection itself, so a disconnect, a lapse that
 * is deleted and an erasure take it with them.
 */
import { sql } from "drizzle-orm";
import {
  boolean,
  foreignKey,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
} from "drizzle-orm/pg-core";
import { connectorAccounts } from "./connectors";

const instant = (name: string) =>
  timestamp(name, { mode: "date", precision: 3, withTimezone: true });

export const mailPushWatches = pgTable(
  "mail_push_watches",
  {
    userId: text("user_id").notNull(),
    /** The connection row's own key: `google`, or `google#<name>` for a further account (WA3). */
    provider: text("provider").notNull(),
    /** `subjectHash("mail-push", address)`: never the address. Two of our people may share one. */
    addressHash: text("address_hash").notNull(),
    /** The connection's market, for its switch and its stack. */
    market: text("market").notNull(),
    /** Gmail's change counter, the newest seen. Digits only. */
    historyId: text("history_id").notNull(),
    /**
     * The counter as of the last look that handed new mail out, where every look since read none (a
     * read, a label or an archive pings and adds nothing; round 7's cold check): a consumer at or
     * past it has had everything up to `history_id`, so those looks move the counter on without
     * making every consumer read on its own. Null: `history_id` itself. Digits only.
     */
    handedThrough: text("handed_through"),
    expiresAt: instant("expires_at").notNull(),
    renewedAt: instant("renewed_at").notNull(),
    /**
     * The debounce (GPU8): the last ping, the last look, and a look owed by a ping inside the window,
     * or past the hour's cap. The last ping is also the proof that the mailbox's pushes come (round
     * 7's cold check): a safety read that finds mail no ping announced clears it, and until a ping
     * comes again no consumer's poll is covered.
     */
    pingedAt: instant("pinged_at"),
    lookedAt: instant("looked_at"),
    lookOwed: boolean("look_owed").notNull().default(false),
    /** The per-mailbox hourly cap. */
    looksHourStart: instant("looks_hour_start"),
    looksInHour: integer("looks_in_hour").notNull().default(0),
    /**
     * One look in flight per mailbox (round 7, R7-5): set while a look holds it, so a ping, the
     * safety read and another replica's ping only owe a trailing look; a look that died frees it
     * when this passes.
     */
    lookingUntil: instant("looking_until"),
    /**
     * When a look last read the mailbox through and handed what it read to every consumer (R7-3):
     * a consumer's poll reads nothing while this is fresh, and the safety read runs once it is not.
     */
    readAt: instant("read_at"),
    /**
     * Help's bill finder owes its own read (R7-4): a look's batch held a mail code reads as a bill
     * or a deadline, from its subject and first words in memory, never kept. Help's next sweep reads
     * then, and clears it once nothing it found waits.
     */
    helpOwedAt: instant("help_owed_at"),
    /** Renewals in a row that failed. */
    failures: integer("failures").notNull().default(0),
    createdAt: instant("created_at")
      .notNull()
      .default(sql`now()`),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.provider] }),
    foreignKey({
      columns: [table.userId, table.provider],
      foreignColumns: [connectorAccounts.userId, connectorAccounts.provider],
    }).onDelete("cascade"),
    index("mail_push_watches_address_idx").on(table.addressHash),
    index("mail_push_watches_expires_idx").on(table.expiresAt),
  ]
);
