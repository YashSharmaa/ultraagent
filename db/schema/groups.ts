/**
 * Group chats the agent is in for someone (decisions GR1 to GR6). A group answers to the one
 * person who added it, and goes with them on erasure. What other people in it said is kept only
 * until `expiresAt`, which the market sets and `core/groups` holds to 72 hours at most, and the
 * newest 50 lines at most: a first name they chose and their words, so the person can ask about
 * the room. None of it is ever memory about them. Leaving or being removed deletes all of it.
 *
 * What the owner carries there (polls, splits, reminders: `polls.ts`, `splits.ts` and
 * `group_reminders` here) hangs off the group's row, never its conversation, which lasts only the
 * context hours. Taken out of the group, the agent keeps the row paused while the owner has
 * something open there, and deletes everything the room said all the same (GR13).
 */
import {
  bigint,
  index,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { sealedText } from "../sealing/columns";

/** Why what the owner carries in a group is paused (GR13). */
export const groupPauseReasons = ["owner_left", "removed"] as const;
export const groupReminderStates = ["waiting", "posted", "cancelled"] as const;
import { user } from "./auth";

const instant = (name: string) =>
  timestamp(name, { mode: "date", precision: 3, withTimezone: true });

export const groupChats = pgTable(
  "group_chats",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    channel: text("channel").notNull(),
    providerConversationId: text("provider_conversation_id").notNull(),
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    /** The keyed hash of the owner's id on this channel, which is what a sender is matched on. */
    ownerSubjectHash: text("owner_subject_hash").notNull(),
    market: text("market").notNull(),
    /** When the room was told what this is and who it works for. It is said once. */
    introducedAt: instant("introduced_at"),
    /** The group's name as the channel shows it, so the owner can name it from their chat. */
    title: text("title"),
    /** The owner's first name as they show it there, a label, for "Reminder from Asha". */
    ownerName: text("owner_name"),
    /**
     * What the owner carries here is paused: they left the group, or the agent was taken out
     * (GR13). Nothing is posted here while it is.
     */
    pausedAt: instant("paused_at"),
    pauseReason: text("pause_reason", { enum: groupPauseReasons }),
    /** When the owner was told it paused: told once, and tried again until it reaches them. */
    pauseToldAt: instant("pause_told_at"),
    /**
     * Someone new joined after this, so what carries the owner's own data waits for their yes
     * (GR14). Cleared by that yes, which `roomConfirmedAt` records.
     */
    roomChangedAt: instant("room_changed_at"),
    roomConfirmedAt: instant("room_confirmed_at"),
    /** When the owner was asked about the room as it is now: once a change, until it reaches them. */
    roomAskedAt: instant("room_asked_at"),
    createdAt: instant("created_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("group_chats_provider_uidx").on(
      table.channel,
      table.providerConversationId
    ),
    index("group_chats_owner_idx").on(table.ownerUserId),
  ]
);

export const groupContext = pgTable(
  "group_context",
  {
    id: bigint("id", { mode: "bigint" })
      .primaryKey()
      .generatedAlwaysAsIdentity(),
    groupId: uuid("group_id")
      .notNull()
      .references(() => groupChats.id, { onDelete: "cascade" }),
    /** The provider's id for the message, so a redelivery is kept once. */
    providerMessageId: text("provider_message_id").notNull(),
    /** A first name they chose, already a label. Sealed at rest, as their words are (DAR2). */
    senderLabel: sealedText("group_context.sender_label")("sender_label"),
    body: sealedText("group_context.body")("body").notNull(),
    at: instant("at").defaultNow().notNull(),
    expiresAt: instant("expires_at").notNull(),
  },
  (table) => [
    uniqueIndex("group_context_message_uidx").on(
      table.groupId,
      table.providerMessageId
    ),
    index("group_context_expiry_idx").on(table.expiresAt),
  ]
);

/**
 * A reminder the owner set in a group, posted there at its time in their own words (GR9). It goes
 * once posted or cancelled, and with the group or the owner.
 */
export const groupReminders = pgTable(
  "group_reminders",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    groupId: uuid("group_id")
      .notNull()
      .references(() => groupChats.id, { onDelete: "cascade" }),
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    /** The owner's words, as they are posted after "Reminder from". */
    words: text("words").notNull(),
    dueAt: instant("due_at").notNull(),
    state: text("state", { enum: groupReminderStates })
      .default("waiting")
      .notNull(),
    postedAt: instant("posted_at"),
    createdAt: instant("created_at").defaultNow().notNull(),
  },
  (table) => [
    index("group_reminders_due_idx").on(table.state, table.dueAt),
    index("group_reminders_group_idx").on(table.groupId),
  ]
);
