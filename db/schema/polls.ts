/**
 * Polls the agent put to a group for its owner (decisions GR7, GR8 and GR12): one started in the
 * group by the owner (`room`), or asked from their own chat (`asked`). A row holds the poll's own
 * words and counts, never who voted for what: votes are other people's, so a poll is anonymous
 * unless the owner asks otherwise, and even then only counts come back. A row goes with the group
 * or the owner by foreign key, and the sweep deletes it once it has closed and the group's context
 * hours have passed (`expiresAt`). It is in the owner's export.
 */
import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { user } from "./auth";
import { groupChats } from "./groups";

const instant = (name: string) =>
  timestamp(name, { mode: "date", precision: 3, withTimezone: true });

export const groupPollKinds = ["room", "asked"] as const;
export const groupPollStates = ["open", "closed"] as const;

export const groupPolls = pgTable(
  "group_polls",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    groupId: uuid("group_id")
      .notNull()
      .references(() => groupChats.id, { onDelete: "cascade" }),
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: groupPollKinds }).notNull(),
    /** The question as it was posted, "Asha is asking: …" included for an asked one. */
    question: text("question").notNull(),
    /** The question as the owner put it, for their own chat. */
    topic: text("topic").notNull(),
    options: jsonb("options").$type<readonly string[]>().notNull(),
    anonymous: boolean("anonymous").default(true).notNull(),
    multiple: boolean("multiple").default(false).notNull(),
    /** Votes for each answer, as the channel last said. Counts only. */
    counts: jsonb("counts").$type<readonly number[]>().default([]).notNull(),
    voters: integer("voters").default(0).notNull(),
    /** What the owner wants done with the winner, offered to them alone at the close. */
    next: text("next"),
    providerMessageId: text("provider_message_id"),
    providerPollId: text("provider_poll_id"),
    closesAt: instant("closes_at").notNull(),
    state: text("state", { enum: groupPollStates }).default("open").notNull(),
    closedAt: instant("closed_at"),
    /** When its result was said: in the room, or in the owner's chat. */
    reportedAt: instant("reported_at"),
    createdAt: instant("created_at").defaultNow().notNull(),
    expiresAt: instant("expires_at").notNull(),
  },
  (table) => [
    uniqueIndex("group_polls_provider_uidx").on(table.providerPollId),
    index("group_polls_open_idx").on(table.state, table.closesAt),
    index("group_polls_group_idx").on(table.groupId),
    index("group_polls_expiry_idx").on(table.expiresAt),
  ]
);
