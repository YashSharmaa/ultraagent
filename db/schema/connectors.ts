/**
 * Accounts a person connected themselves, such as their own Google account, and the short-lived
 * attempts that connect one. Nothing read through a connection is kept: mail, events and contacts
 * are read on demand and gone. What is kept is the grant, sealed under a key of that person's
 * own, which is itself sealed under the deployment's key, so deleting the row leaves nothing that
 * opens anything, and a copy of the database alone opens nothing either.
 */
import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  index,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { user } from "./auth";

const instant = (name: string) =>
  timestamp(name, { mode: "date", precision: 3, withTimezone: true });

export const connectorAccounts = pgTable(
  "connector_accounts",
  {
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    /**
     * Which kind of account, such as `google`. Never the address. A person's first account at a
     * provider is the provider alone; each further one is `<provider>#<their name for it>`, such
     * as `google#work`, so every key that hangs off this row (the work desk's drafts and style
     * notes, the reconnect nudge) holds for each account (wave 9, 9E, decision WA3). Only
     * `db/services/connectors.ts` reads that shape.
     */
    provider: text("provider").notNull(),
    /**
     * Their own name for this account, such as `work`, or `primary` for a first one they did not
     * name, as every row made before wave 9 is. Never the address.
     */
    account: text("account").notNull().default("primary"),
    /**
     * A keyed hash of the vendor's own lasting id for the account (Google's `sub`), so connecting
     * the same account again renews its row rather than adding a second. Absent where the vendor
     * gives none, and for a row made before wave 9 until it is connected again.
     */
    accountKey: text("account_key"),
    /** When they said to use this one unless they name another. The latest wins. */
    preferredAt: instant("preferred_at"),
    /** The keyed hash the ledger knows them by. */
    subjectHash: text("subject_hash").notNull(),
    market: text("market").notNull(),
    /** What they allowed, in our words (`core/ports/connector.ts`). */
    abilities: text("abilities").array().notNull(),
    /** This person's own data key, sealed under the deployment's key. */
    sealedKey: text("sealed_key").notNull(),
    sealedAccess: text("sealed_access").notNull(),
    sealedRefresh: text("sealed_refresh"),
    accessExpiresAt: instant("access_expires_at").notNull(),
    /** `active`, or `lapsed` once the vendor refused a refresh and only connecting again helps. */
    status: text("status").notNull().default("active"),
    /** The domain of an organization's account, read once, for decision 25. Never an address. */
    organizationDomain: text("organization_domain"),
    /** When a read was asked whether this looks like a clinic's or a health plan's inbox. */
    workInboxCheckedAt: instant("work_inbox_checked_at"),
    /**
     * When the help sweep last looked at this account (`takeConnectedForHelp`), so each sweep takes
     * the ones looked at longest ago and nobody is always last (finding 136). NULL on a row made
     * before 0072, or never looked at since: such a row sorts first. It only orders the sweep; it
     * never decides whether anything is sent (`reachPerson` decides that, fresh).
     */
    helpLookedAt: instant("help_looked_at"),
    /** Bumped on every refresh, so two replicas cannot both spend one refresh token. */
    version: bigint("version", { mode: "number" }).notNull().default(0),
    createdAt: instant("created_at").defaultNow().notNull(),
    updatedAt: instant("updated_at").defaultNow().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.provider] }),
    index("connector_accounts_subject_idx").on(table.subjectHash),
    // One row for one account at a vendor, whatever it is called here. The key names the vendor.
    uniqueIndex("connector_accounts_account_key_idx").on(
      table.userId,
      table.accountKey
    ),
    check(
      "connector_accounts_status_check",
      sql`${table.status} IN ('active', 'lapsed')`
    ),
    check(
      "connector_accounts_account_check",
      sql`${table.account} ~ '^[a-z0-9][a-z0-9-]{0,23}$'`
    ),
  ]
);

/**
 * One try at connecting, from the link a turn sent to its owner. The link's token is kept only
 * as a hash, and so is the OAuth `state` it turns into once spent. The PKCE verifier is sealed.
 * A row is good once, for ten minutes, and the retention job takes it after that.
 */
export const connectorAttempts = pgTable(
  "connector_attempts",
  {
    linkHash: text("link_hash").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    provider: text("provider").notNull(),
    /**
     * Which of their accounts at the provider this connects, by their name for it (WA3). Left
     * empty, the one they have there, or their first.
     */
    account: text("account"),
    subjectHash: text("subject_hash").notNull(),
    market: text("market").notNull(),
    /** What this attempt asks for, in our words. */
    abilities: text("abilities").array().notNull(),
    expiresAt: instant("expires_at").notNull(),
    /** Set when the button spent the link and the person went to agree. */
    openedAt: instant("opened_at"),
    stateHash: text("state_hash").unique(),
    sealedVerifier: text("sealed_verifier"),
    /** Set when the vendor sent them back, whatever it said, or a key link's check ended. */
    finishedAt: instant("finished_at"),
    /**
     * For a key link whose check ended without a key taken (decision CK21): `refused` when the
     * vendor refused the key, `unchecked` when the check ended any other way (the vendor out, a
     * timeout, a hold that failed), so the chat says which. Null for every other attempt.
     */
    keyOutcome: text("key_outcome"),
    createdAt: instant("created_at").defaultNow().notNull(),
  },
  (table) => [index("connector_attempts_expires_idx").on(table.expiresAt)]
);

/**
 * Telegram Business: the chats a person chose to have replies drafted in, and when each last
 * wrote to them, because Telegram lets a bot answer there only within a day of that. The words
 * are never kept here: only who, which chat and when.
 */
export const onBehalfChats = pgTable(
  "on_behalf_chats",
  {
    channel: text("channel").notNull(),
    connectionId: text("connection_id").notNull(),
    chatId: text("chat_id").notNull(),
    /** The keyed hash of the person who connected, so an erasure finds these. */
    ownerHash: text("owner_hash").notNull(),
    /** The name the other side shows, so the person can choose. Theirs to see, never a model's. */
    displayName: text("display_name").notNull(),
    lastIncomingAt: instant("last_incoming_at"),
    /** When the person chose this chat. Unchosen chats are listed, and nothing is drafted there. */
    chosenAt: instant("chosen_at"),
    createdAt: instant("created_at").defaultNow().notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.channel, table.connectionId, table.chatId],
    }),
    index("on_behalf_chats_owner_idx").on(table.ownerHash),
  ]
);
