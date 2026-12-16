/**
 * What a link opened, held until its owner says so from their own chat. A link can be forwarded,
 * and whoever presses it is not known to be the person it was sent to: a Google account connected
 * through someone else's link would be read by the chat that asked for it, and logins typed into
 * someone else's vault would be theirs. So what a link opens waits here, with a short code shown
 * only on the page it opened, and nothing it opened is used until that code arrives in the
 * owner's chat. Only a hash of the code is kept, a grant is sealed, and a row lasts ten minutes.
 */
import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
} from "drizzle-orm/pg-core";
import { session, user } from "./auth";

const instant = (name: string) =>
  timestamp(name, { mode: "date", precision: 3, withTimezone: true });

export const linkConfirmations = pgTable(
  "link_confirmations",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    /**
     * `connector`, a grant held until it is confirmed; `vault`, a browser session; or `app`, an
     * account at the connection service held until it is confirmed (`app_connections`, whose row
     * has this row's id).
     */
    kind: text("kind").notNull(),
    /** A keyed hash of the code. The code itself is shown on the page and kept nowhere. */
    codeHash: text("code_hash").notNull(),
    expiresAt: instant("expires_at").notNull(),
    /** Codes sent from the owner's chat that matched nothing, while this waited. */
    misses: integer("misses").notNull().default(0),
    confirmedAt: instant("confirmed_at"),
    /** For `vault`: the browser session the link opened, which stays shut until this is confirmed. */
    sessionId: text("session_id").references(() => session.id, {
      onDelete: "cascade",
    }),
    /** For `connector`: which kind of account, and the grant, sealed under the deployment's key. */
    provider: text("provider"),
    subjectHash: text("subject_hash"),
    market: text("market"),
    sealedGrant: text("sealed_grant"),
    createdAt: instant("created_at").defaultNow().notNull(),
  },
  (table) => [
    index("link_confirmations_user_idx").on(table.userId),
    index("link_confirmations_session_idx").on(table.sessionId),
    index("link_confirmations_expires_idx").on(table.expiresAt),
    check(
      "link_confirmations_kind_check",
      sql`${table.kind} IN ('connector', 'vault', 'app')`
    ),
  ]
);
