/**
 * When a person last agreed at a provider, for the reconnect nudge (decision RH10). Google gives an
 * app still in Testing, as ours is, a sign-in that lasts 7 days, so on day 6 they hear once that it
 * is about to end. Nothing about the account is here: who, which provider, when they agreed, and
 * when they were told. The row hangs off the connection itself, so disconnecting, a lapse that is
 * deleted and an erasure take it with them.
 */
import {
  foreignKey,
  index,
  pgTable,
  primaryKey,
  text,
  timestamp,
} from "drizzle-orm/pg-core";
import { connectorAccounts } from "./connectors";

const instant = (name: string) =>
  timestamp(name, { mode: "date", precision: 3, withTimezone: true });

export const connectorConsents = pgTable(
  "connector_consents",
  {
    userId: text("user_id").notNull(),
    provider: text("provider").notNull(),
    /** When they last agreed at the provider: a first connection, a reconnect or more abilities. */
    consentedAt: instant("consented_at").notNull(),
    /** When they were told it is about to end. Cleared by the next consent. */
    nudgedAt: instant("nudged_at"),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.provider] }),
    foreignKey({
      columns: [table.userId, table.provider],
      foreignColumns: [connectorAccounts.userId, connectorAccounts.provider],
    }).onDelete("cascade"),
    index("connector_consents_consented_idx").on(table.consentedAt),
  ]
);
