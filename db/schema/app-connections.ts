/**
 * A person's other apps, connected through the connection service behind the `apps` port (the
 * apps round, decisions CMCMPCONN1 onward). The service holds every sign-in and every key: what is
 * kept here is which app, the service's id for the account (sealed under the deployment's key),
 * the opaque owner id the service knows the person by, and where the account stands.
 *
 * An account is `held` from the moment the service makes it until the code from the owner's chat
 * arrives (FX15), `active` after that, `reconnect` once the service says its sign-in no longer
 * works, and `deleting` from the moment anyone asks for it to go until the service has answered
 * the delete. A `deleting` or `held` row is never used for a call, and a row leaves this table
 * only once the service has confirmed the account is gone there, so nothing stands at the service
 * that this table has forgotten. The sweep (`sweepAppConnections`) finishes every `deleting` row
 * and every `held` row past its time, and names any still here after 48 hours.
 *
 * A row outlives its person on purpose: erasing them sets `user_id` to null and leaves the opaque
 * owner id and the sealed account, so the sweep can still delete the account at the service.
 */
import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { user } from "./auth";

const instant = (name: string) =>
  timestamp(name, { mode: "date", precision: 3, withTimezone: true });

export const appConnections = pgTable(
  "app_connections",
  {
    id: text("id").primaryKey(),
    /** Null once the person is erased, while the account at the service is still being deleted. */
    userId: text("user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    /** The opaque id the service knows them by (`u_` and a keyed hash), never a number or address. */
    ownerRef: text("owner_ref").notNull(),
    /** The keyed hash the ledger knows them by, while the row is theirs; cleared once it is going. */
    subjectHash: text("subject_hash"),
    /** The market the account was made in, so the sweep reaches it through that market's port. */
    market: text("market").notNull(),
    /** The service's name for the app, such as `airtable`. */
    app: text("app").notNull(),
    /** The service's id for the account, sealed under the deployment's key. */
    sealedAccount: text("sealed_account").notNull(),
    /** `key`, `oauth-own` or `oauth-managed` (`AppConnectKind`). */
    connectKind: text("connect_kind").notNull(),
    /** `held`, `active`, `reconnect` or `deleting`. Only `active` is ever used for a call. */
    state: text("state").notNull(),
    /** The name the app shows for the account, sealed. Theirs to see, never a model's. */
    sealedShownAs: text("sealed_shown_as"),
    /** The hash of the browser cookie that started this sign-in, for the service's return. */
    cookieHash: text("cookie_hash"),
    /** Until when a `held` row waits for its code. Past it, the sweep deletes the account. */
    holdUntil: instant("hold_until"),
    createdAt: instant("created_at").defaultNow().notNull(),
    activatedAt: instant("activated_at"),
    /** When it was first asked to go: the 48-hour report counts from here. */
    deleteAskedAt: instant("delete_asked_at"),
    deleteAttempts: integer("delete_attempts").notNull().default(0),
    nextTryAt: instant("next_try_at"),
    /**
     * When its mailbox was first read for decision 25's check (a clinic's or a health plan's work
     * inbox), so it is asked once per connection, as an account of ours is (OLK9). Null until then.
     */
    workInboxCheckedAt: instant("work_inbox_checked_at"),
    /**
     * When its first read after connecting ran, whatever came of it, taken once within a day of
     * its connecting (OLK23): a first read that failed as not connected or refused is counted for
     * the operators by app and market, so a connection that cannot do what we said pages. Null
     * until then, and for good past that day.
     */
    firstReadAt: instant("first_read_at"),
  },
  (table) => [
    // One account per person per app that is held or in use; one being deleted does not count.
    uniqueIndex("app_connections_one_per_app")
      .on(table.userId, table.app)
      .where(sql`${table.state} <> 'deleting'`),
    index("app_connections_due_idx").on(table.state, table.nextTryAt),
    index("app_connections_owner_idx").on(table.ownerRef),
    check(
      "app_connections_state_check",
      sql`${table.state} IN ('held', 'active', 'reconnect', 'deleting')`
    ),
    check(
      "app_connections_kind_check",
      sql`${table.connectKind} IN ('key', 'oauth-own', 'oauth-managed')`
    ),
    check(
      "app_connections_app_check",
      sql`${table.app} ~ '^[a-z0-9][a-z0-9_]{0,63}$'`
    ),
  ]
);

/**
 * One link a turn or the web account sent its owner to connect one app. The token is kept only as
 * a hash, good once, for ten minutes. Pressing it is what makes anything at the service.
 */
export const appConnectAttempts = pgTable(
  "app_connect_attempts",
  {
    linkHash: text("link_hash").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    subjectHash: text("subject_hash").notNull(),
    market: text("market").notNull(),
    app: text("app").notNull(),
    /** `key`, `oauth-own` or `oauth-managed`, as the catalogue said when the link was made. */
    connectKind: text("connect_kind").notNull(),
    expiresAt: instant("expires_at").notNull(),
    /** Set when the link was pressed (or its key form sent), which spends it. */
    openedAt: instant("opened_at"),
    createdAt: instant("created_at").defaultNow().notNull(),
  },
  (table) => [index("app_connect_attempts_expires_idx").on(table.expiresAt)]
);
