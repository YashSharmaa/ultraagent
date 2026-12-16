/**
 * The Mini App (wave 9, 9D; decisions AP1 to AP12). It opens only for its own person: through the
 * per-chat menu button, where Telegram's signed opening says who they are, or through a one-time
 * link a turn sent to their own chat, spent once by a press and, outside Telegram, confirmed by a
 * code sent back from that chat. What it opens is a session of 30 minutes that the page holds in
 * memory alone; only hashes of tokens are kept here.
 *
 * How each is forgotten (master plan rule 8):
 * - every row goes with its person (`user`) or its conversation, by a foreign key;
 * - a link at its ten minutes, a session at its thirty, and a menu button's row with its chat;
 * - a deletion's row holds no words, only which kind of account, when each step happened and
 *   counts, and goes 24 months after it was asked for, as a rights request does.
 */
import { sql } from "drizzle-orm";
import {
  check,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { user } from "./auth";
import { conversations } from "./messaging";

const instant = (name: string) =>
  timestamp(name, { mode: "date", precision: 3, withTimezone: true });

/** How a session opened: the menu button, a one-time link inside Telegram, or a link and a code. */
export const appOpenings = ["menu", "link", "code"] as const;

/** A one-time link to the app, sent to its owner's chat and nowhere else. */
export const appLinks = pgTable(
  "app_links",
  {
    tokenHash: text("token_hash").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    /** The chat it was sent to: a Telegram opening of it must be that chat's own account. */
    channel: text("channel").notNull(),
    externalId: text("external_id").notNull(),
    market: text("market").notNull(),
    /** Where it opens: a view from `core/app/model.ts`, and maybe one item in it. */
    opening: text("opening").notNull(),
    expiresAt: instant("expires_at").notNull(),
    usedAt: instant("used_at"),
    createdAt: instant("created_at").defaultNow().notNull(),
  },
  (table) => [
    index("app_links_user_idx").on(table.userId),
    index("app_links_expires_idx").on(table.expiresAt),
  ]
);

/** An open app, by the hash of the token its page holds in memory. */
export const appSessions = pgTable(
  "app_sessions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tokenHash: text("token_hash").notNull().unique(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    channel: text("channel").notNull(),
    externalId: text("external_id").notNull(),
    subjectHash: text("subject_hash").notNull(),
    market: text("market").notNull(),
    via: text("via", { enum: appOpenings }).notNull(),
    opening: text("opening"),
    /**
     * For `code`: when the code shown on the page came back from their own chat. Until then the
     * session opens nothing. `menu` and `link` are confirmed by Telegram's signed opening.
     */
    confirmedAt: instant("confirmed_at"),
    expiresAt: instant("expires_at").notNull(),
    createdAt: instant("created_at").defaultNow().notNull(),
  },
  (table) => [
    index("app_sessions_user_idx").on(table.userId),
    index("app_sessions_expires_idx").on(table.expiresAt),
    check(
      "app_sessions_via_check",
      sql`${table.via} IN ('menu', 'link', 'code')`
    ),
  ]
);

/** The menu button a chat shows: set to open the app, put back, or refused by the channel. */
export const appMenuStates = ["set", "reset", "refused"] as const;

export const appMenuButtons = pgTable(
  "app_menu_buttons",
  {
    conversationId: uuid("conversation_id")
      .primaryKey()
      .references(() => conversations.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull(),
    market: text("market").notNull(),
    /** The address it opens, so a new address sets it again. Empty once it was put back. */
    origin: text("origin"),
    state: text("state", { enum: appMenuStates }).notNull(),
    setAt: instant("set_at").notNull(),
  },
  (table) => [
    index("app_menu_buttons_user_idx").on(table.userId),
    check(
      "app_menu_buttons_state_check",
      sql`${table.state} IN ('set', 'reset', 'refused')`
    ),
  ]
);

/**
 * A deletion asked for from the app, per account: what was kept of it, or the account itself
 * (CX30, CX31). Its steps and their times, and counts of what went; never a word of what it was.
 */
export const appDeletions = pgTable(
  "app_deletions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    subjectHash: text("subject_hash").notNull(),
    market: text("market").notNull(),
    /** `imported` keeps the connection; `disconnect` takes the account's access back too. */
    scope: text("scope", { enum: ["imported", "disconnect"] }).notNull(),
    provider: text("provider").notNull(),
    /** Their own name for the account (9E's `account`), or empty for every one at the provider. */
    account: text("account"),
    requestedAt: instant("requested_at").notNull(),
    deletedHereAt: instant("deleted_here_at"),
    /**
     * A legal hold kept it as it was; only its links stopped. `unread`: the hold could not be read,
     * so it was kept too, and is not said as a hold (finding 120). Either is deleted by the sweep
     * once a hold read says no hold covers them.
     */
    held: text("held", { enum: ["yes", "no", "unread"] })
      .notNull()
      .default("no"),
    /**
     * When the sweep last read the hold for this held row and found it still held, so each sweep
     * reads the rows read longest ago and a row released later is never stuck behind ten still
     * held (S2). NULL on a row made before 0072, or never read since: it sorts first. It only
     * orders the sweep; whether anything goes is the hold read itself, fresh for each row.
     */
    heldReadAt: instant("held_read_at"),
    /** `revoked`, `not_at_vendor` (they remove us there), `failed`, or `none` for a key. */
    vendorStep: text("vendor_step", {
      enum: ["revoked", "not_at_vendor", "failed", "none"],
    }),
    vendorAt: instant("vendor_at"),
    counts: jsonb("counts").$type<Readonly<Record<string, number>>>(),
    /**
     * A disconnect's last step (decision RR12): every session of theirs ended, and its framework
     * rows gone, because a session that read the account holds what it read. Null while owed; the
     * sweep does it. A chat's own disconnect is written here too, so its receipt is on this row.
     */
    sessionsEndedAt: instant("sessions_ended_at"),
    createdAt: instant("created_at").defaultNow().notNull(),
  },
  (table) => [
    index("app_deletions_user_idx").on(table.userId),
    index("app_deletions_requested_idx").on(table.requestedAt),
    index("app_deletions_sessions_owed_idx")
      .on(table.deletedHereAt)
      .where(
        sql`${table.scope} = 'disconnect' AND ${table.sessionsEndedAt} IS NULL`
      ),
    check(
      "app_deletions_scope_check",
      sql`${table.scope} IN ('imported', 'disconnect')`
    ),
  ]
);

/**
 * An approval a turn asked in someone's chat, by the session that waits on it (AP5): ids only and
 * no word of it. The app reads the question and its terms from that session's own record, and
 * answers through it, as the chat's own button does; a chat's sessions are its channel's own, so
 * the app needs the session itself. Kept two hours, past the hour an approval stays open.
 */
export const appAsks = pgTable(
  "app_asks",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull(),
    sessionId: text("session_id").notNull(),
    interactionId: text("interaction_id").notNull(),
    turnKey: text("turn_key").notNull(),
    askedAt: instant("asked_at").notNull(),
  },
  (table) => [
    uniqueIndex("app_asks_interaction_idx").on(
      table.sessionId,
      table.interactionId
    ),
    index("app_asks_user_idx").on(table.userId, table.askedAt),
  ]
);
