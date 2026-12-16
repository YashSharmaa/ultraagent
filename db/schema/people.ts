/**
 * People messaging (PX1 to PX14, v0.19.0): the names people are found by (`at_names`, with the
 * day's tries in `at_name_tries`), a request to connect by name (`circle_requests`), a block, a
 * mute or a Not now's cool-off between two people (`circle_blocks`), and named lists of people each
 * reached in their own chat (`circle_lists`, `circle_list_members`). The link itself stays
 * `circle_links`, with the `messages` scope on `circle_scopes`: circles are the one link between two
 * people, and this adds no second one.
 *
 * How each is forgotten, exported and kept (rule 8): every row goes with the person it is about (a
 * cascading key), except a name, which on erasure keeps its row with no user for
 * `people.names.holdDays` so nobody can pose as someone who just left, and then the sweep deletes
 * it. A request lapses after `lapseDays` and goes a day after the sender is told; a Not now's
 * cool-off is a `circle_blocks` row that goes when the one who said it asks the other, or either is
 * erased; lists go when ended or with their owner. The export carries the name, requests, blocks
 * and lists (`peopleForExport`). `tests/rights/coverage.test.ts` names every table.
 */
import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { user } from "./auth";

const instant = (name: string) =>
  timestamp(name, { mode: "date", precision: 3, withTimezone: true });

const inList = (values: readonly string[]) =>
  sql.raw(values.map((value) => `'${value}'`).join(", "));

/**
 * A name people find someone by, "@yash". Unique as compared (`name_key`) and as it looks
 * (`skeleton`), across every market. One live name a person. A name freed by a change keeps its
 * owner's id, so only they may take it back during the hold; an erased owner's goes to null.
 */
export const atNames = pgTable(
  "at_names",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    /** As it is shown, without the "@". */
    name: text("name").notNull(),
    /** NFKC and lower case: what is compared. */
    nameKey: text("name_key").notNull(),
    /** Look-alikes folded (`skeletonOf`): "ya.sh" and "yash" share one. */
    skeleton: text("skeleton").notNull(),
    /** When its owner last changed their name: the cadence counts from here. */
    setAt: instant("set_at").defaultNow().notNull(),
    /** When it stopped being anyone's: changed away from, or its owner erased. */
    freedAt: instant("freed_at"),
  },
  (table) => [
    uniqueIndex("at_names_key_idx").on(table.nameKey),
    uniqueIndex("at_names_skeleton_idx").on(table.skeleton),
    uniqueIndex("at_names_owner_idx")
      .on(table.userId)
      .where(sql`${table.userId} is not null and ${table.freedAt} is null`),
    index("at_names_freed_idx").on(table.freedAt),
  ]
);

/** How many names someone tried since `since`, so "taken" can't be used to scan names (A6). */
export const atNameTries = pgTable("at_name_tries", {
  userId: text("user_id")
    .primaryKey()
    .references(() => user.id, { onDelete: "cascade" }),
  tries: integer("tries").notNull().default(0),
  since: instant("since").defaultNow().notNull(),
});

/** A named list of people, each reached in their own chat: not a room (PX8). */
export const circleLists = pgTable(
  "circle_lists",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    /** As the owner named it, a label (`calledSchema`). */
    name: text("name").notNull(),
    nameKey: text("name_key").notNull(),
    createdAt: instant("created_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("circle_lists_owner_name_idx").on(
      table.ownerUserId,
      table.nameKey
    ),
  ]
);

export const circleRequestStates = [
  "open",
  "accepted",
  "not_now",
  "blocked",
  "lapsed",
  "void",
] as const;

/**
 * A request to connect by name, or to join a list from someone not yet connected (A7). The sender
 * hears the same words whoever is behind the name, or nobody (D1, A9): a name nobody holds is kept
 * as `name_key` with no `to_user_id`, and is never delivered to whoever takes the name later. The
 * card goes from the sweep, so the answer comes as fast for every case.
 */
export const circleRequests = pgTable(
  "circle_requests",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    fromUserId: text("from_user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    toUserId: text("to_user_id").references(() => user.id, {
      onDelete: "cascade",
    }),
    /** The name it was asked by, as compared, when it was asked by one. */
    nameKey: text("name_key"),
    /** What the sender called them when asking ("@dhruv", "Dhruv"), for the sender's own lines. */
    shown: text("shown").notNull(),
    listId: uuid("list_id").references(() => circleLists.id, {
      onDelete: "set null",
    }),
    state: text("state", { enum: circleRequestStates })
      .notNull()
      .default("open"),
    /** The card's key once sent, or "-" when no card is owed (an unknown name, a block, a minor). */
    cardKey: text("card_key"),
    createdAt: instant("created_at").defaultNow().notNull(),
    answeredAt: instant("answered_at"),
    expiresAt: instant("expires_at").notNull(),
    /** When the sender was told it lapsed: a day after, the row goes. */
    toldAt: instant("told_at"),
  },
  (table) => [
    index("circle_requests_to_idx").on(table.toUserId, table.state),
    index("circle_requests_from_idx").on(table.fromUserId, table.createdAt),
    index("circle_requests_expires_idx").on(table.expiresAt),
    check(
      "circle_requests_state_check",
      sql`${table.state} in (${inList(circleRequestStates)})`
    ),
  ]
);

export const circleBlockKinds = ["block", "mute", "not_now"] as const;

/**
 * Between two people, one way: `user_id` blocked, muted, or said Not now to `other_user_id`. A
 * block outlives the link it ended; a mute changes delivery only; a Not now is the cool-off, and
 * after `people.requests.notNowsBeforeSilent` of them (`count`) the sender's requests to them get
 * the uniform answer until they ask the sender themselves (A8).
 */
export const circleBlocks = pgTable(
  "circle_blocks",
  {
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    otherUserId: text("other_user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: circleBlockKinds }).notNull(),
    /** Not nows so far, for `not_now`; 1 for the others. */
    count: integer("count").notNull().default(1),
    createdAt: instant("created_at").defaultNow().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.otherUserId, table.kind] }),
    index("circle_blocks_other_idx").on(table.otherUserId),
    check(
      "circle_blocks_kind_check",
      sql`${table.kind} in (${inList(circleBlockKinds)})`
    ),
    check(
      "circle_blocks_two_people_check",
      sql`${table.userId} <> ${table.otherUserId}`
    ),
  ]
);

export const circleListMemberStates = ["invited", "in"] as const;

/** Someone asked into a list, and in it only once they tapped [Join] themselves. */
export const circleListMembers = pgTable(
  "circle_list_members",
  {
    listId: uuid("list_id")
      .notNull()
      .references(() => circleLists.id, { onDelete: "cascade" }),
    memberUserId: text("member_user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    state: text("state", { enum: circleListMemberStates })
      .notNull()
      .default("invited"),
    /** They muted this list: its lines come in quietly. */
    mutedAt: instant("muted_at"),
    cardKey: text("card_key"),
    invitedAt: instant("invited_at").defaultNow().notNull(),
    joinedAt: instant("joined_at"),
  },
  (table) => [
    primaryKey({ columns: [table.listId, table.memberUserId] }),
    index("circle_list_members_member_idx").on(table.memberUserId),
    check(
      "circle_list_members_state_check",
      sql`${table.state} in (${inList(circleListMemberStates)})`
    ),
  ]
);
