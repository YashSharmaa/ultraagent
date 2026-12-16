/**
 * One live link: the agent's browser handed to its person for something only they should do
 * (decision BW12). Not a web grant, which opens a session for the whole account: this opens one
 * browser for one task, once, on one device. Only a hash of the token is kept, and nothing here
 * holds a URL, a site, a title or anything they typed.
 */
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { user } from "./auth";

const instant = (name: string) =>
  timestamp(name, { mode: "date", precision: 3, withTimezone: true });

export const liveHandoffStates = [
  "offered",
  "opened",
  "returned",
  "finished_by_person",
  "cancelled",
  "expired",
  "abandoned",
  "gone",
] as const;

/**
 * `handoff`: the worker handed the browser over for something only they should do. `watch`: a link
 * to watch the agent work (decision SW3), frames only, which becomes the same kind of hand-over,
 * on the same screen, when they take over (`taken_at`) or the worker hands over while they watch.
 */
export const liveHandoffKinds = ["handoff", "watch"] as const;

export const liveHandoffReasons = [
  "captcha",
  "two_factor",
  "three_ds",
  "login",
  "details",
  "person_asked",
] as const;

export const liveHandoffs = pgTable(
  "live_handoffs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tokenHash: text("token_hash").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    workspaceId: text("workspace_id").notNull(),
    browserSessionId: text("browser_session_id").notNull(),
    taskId: uuid("task_id").notNull(),
    /** The worker's question this answers, so whichever ending comes reaches the right wait. */
    interactionId: text("interaction_id").notNull(),
    conversationId: text("conversation_id").notNull(),
    channel: text("channel").notNull(),
    market: text("market").notNull(),
    reason: text("reason", { enum: liveHandoffReasons }).notNull(),
    kind: text("kind", { enum: liveHandoffKinds }).notNull().default("handoff"),
    /**
     * A watch they took over, from when, until they hand it back: the browser is theirs while it is
     * set, as for any hand-over. Null on a handoff, and on a watch that is only being watched.
     */
    takenAt: instant("taken_at"),
    /** When a watch they took over was last handed back, so a late ask to hand over is answered. */
    returnedAt: instant("returned_at"),
    state: text("state", { enum: liveHandoffStates })
      .notNull()
      .default("offered"),
    /** `mini_app` or `web`, once opened. A code, never a device. */
    surface: text("surface"),
    /** A hash of the device key or the Telegram user that holds it now. Never the key. */
    deviceHash: text("device_hash"),
    /** Whether the one extension was used. */
    extended: boolean("extended").notNull().default(false),
    /**
     * They pressed something that commits, read off its label at the tap, so the agent never
     * presses it again (plan 3.10). The label itself is not kept here.
     */
    personCommitted: boolean("person_committed").notNull().default(false),
    /** How many fields they typed into, set at hand-back. A count of fields, never of keys. */
    fieldsFilled: integer("fields_filled").notNull().default(0),
    /** They ticked "Keep me signed in" at hand-back (decision BW14). */
    keepSignedIn: boolean("keep_signed_in").notNull().default(false),
    /** Which fixed chat lines this link has already had, so each is said at most once. */
    said: integer("said").notNull().default(0),
    createdAt: instant("created_at").defaultNow().notNull(),
    openedAt: instant("opened_at"),
    settledAt: instant("settled_at"),
    linkExpiresAt: instant("link_expires_at").notNull(),
    sessionEndsAt: instant("session_ends_at"),
    /** The last input, to the minute: idle timers only, never a keystroke time. */
    activeAt: instant("active_at"),
    /** When the phone's socket dropped, while it is down. */
    droppedAt: instant("dropped_at"),
    traceId: text("trace_id"),
  },
  (table) => [
    uniqueIndex("live_handoffs_token_idx").on(table.tokenHash),
    index("live_handoffs_open_idx")
      .on(table.state, table.linkExpiresAt)
      .where(sql`${table.state} in ('offered', 'opened')`),
    index("live_handoffs_task_idx").on(table.taskId),
    index("live_handoffs_user_idx").on(table.userId),
    index("live_handoffs_settled_idx").on(table.settledAt),
    check(
      "live_handoffs_settled_check",
      sql`(${table.state} in ('offered', 'opened')) = (${table.settledAt} is null)`
    ),
    check(
      "live_handoffs_taken_check",
      sql`${table.takenAt} is null or ${table.kind} = 'watch'`
    ),
    check(
      "live_handoffs_surface_check",
      sql`${table.surface} is null or ${table.surface} in ('mini_app', 'web')`
    ),
  ]
);
