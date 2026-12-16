/**
 * Circles and care (wave 9, 9A; decisions CR1 to CR14). Two of our people in each other's circle
 * (`circle_links`), the scopes between them, one way each, live only once both have said yes
 * (`circle_scopes`), and the invite that started it (`circle_invites`, its code kept as a hash).
 * What they carry: care reminders with their open occurrence (`care_reminders`), a person's simple
 * mode (`care_settings`), a spend or a time asked of the other (`circle_asks`), an ETA watch on a
 * live share (`circle_eta_watches`), and which lines about someone went to someone else's chat
 * (`circle_lines`), so forgetting reaches every copy.
 *
 * How each is forgotten, exported and kept (rule 8): every row goes with either person (a cascading
 * key on both), so "delete everything" by either takes the link and all it carries; leaving a
 * circle or taking a scope back deletes the rows, never marks them; an export carries the links,
 * scopes, reminders, asks and settings (`circlesForExport`); and the sweep deletes invites and asks
 * past their time and lines past 90 days (`purgeCircles`). Before a person's rows go, the lines
 * about them in other people's chats go too (`forgetCircleCopiesOf`). `tests/rights/coverage.test.ts`
 * names every table.
 */
import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import type { InviteAsk } from "@core/circles/model";
import { circleRelations, circleScopes } from "@core/circles/model";
import { careLanguages } from "@core/circles/copy";
import type { RelayThing } from "@core/circles/relay";
import { user } from "./auth";
import { conversations } from "./messaging";

const instant = (name: string) =>
  timestamp(name, { mode: "date", precision: 3, withTimezone: true });

const inList = (values: readonly string[]) =>
  sql.raw(values.map((value) => `'${value}'`).join(", "));

export const circleInviteStates = [
  "waiting",
  "presented",
  "confirming",
  "joined",
  "declined",
  "expired",
] as const;

/** An invite: its code's hash, what it asks, and how far it got. */
export const circleInvites = pgTable(
  "circle_invites",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    /** SHA-256 of the eight digits, while it is open. */
    codeHash: text("code_hash").notNull(),
    inviterUserId: text("inviter_user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    inviterConversationId: uuid("inviter_conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    market: text("market").notNull(),
    /** What the inviter calls them: "Mum". */
    called: text("called").notNull(),
    /** What the person invited calls the inviter: their first name, as their profile has it. */
    inviterName: text("inviter_name").notNull(),
    relation: text("relation", { enum: circleRelations }).notNull(),
    asks: jsonb("asks").$type<readonly InviteAsk[]>().notNull(),
    /** The grants the person invited kept on, by their place. All of them to start with. */
    kept: jsonb("kept").$type<readonly number[]>().notNull(),
    /** The card's language, as they last chose it. */
    language: text("language", { enum: careLanguages }).notNull().default("en"),
    state: text("state", { enum: circleInviteStates })
      .notNull()
      .default("waiting"),
    joinerUserId: text("joiner_user_id").references(() => user.id, {
      onDelete: "cascade",
    }),
    joinerConversationId: uuid("joiner_conversation_id").references(
      () => conversations.id,
      { onDelete: "cascade" }
    ),
    /** Who opened it, as the inviter is shown them: a first name and the app. */
    joinerShown: text("joiner_shown"),
    /** The card in the joiner's chat, to edit in place as lines are turned on and off. */
    cardProviderMessageId: text("card_provider_message_id"),
    /** The inviter's "is that them?" question. */
    questionKey: text("question_key"),
    linkId: uuid("link_id"),
    /**
     * The keyed hash of a chat that opened the code before it was through the door (a parent new
     * here): its first message after that brings the card. Never who they are.
     */
    heldBySubject: text("held_by_subject"),
    expiresAt: instant("expires_at").notNull(),
    createdAt: instant("created_at").defaultNow().notNull(),
    updatedAt: instant("updated_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("circle_invites_code_idx").on(table.codeHash),
    index("circle_invites_held_idx").on(table.heldBySubject),
    index("circle_invites_inviter_idx").on(table.inviterUserId, table.state),
    index("circle_invites_expires_idx").on(table.expiresAt),
    check(
      "circle_invites_state_check",
      sql`${table.state} in (${inList(circleInviteStates)})`
    ),
  ]
);

/** Two people in each other's circle, and what each calls the other. One row a pair. */
export const circleLinks = pgTable(
  "circle_links",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    /** The pair's ids, sorted and joined, so a pair has one row whoever invited. */
    pairKey: text("pair_key").notNull(),
    aUserId: text("a_user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    bUserId: text("b_user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    /** What A calls B, and B calls A. */
    aCallsB: text("a_calls_b").notNull(),
    bCallsA: text("b_calls_a").notNull(),
    relation: text("relation", { enum: circleRelations }).notNull(),
    createdAt: instant("created_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("circle_links_pair_idx").on(table.pairKey),
    index("circle_links_a_idx").on(table.aUserId),
    index("circle_links_b_idx").on(table.bUserId),
  ]
);

/**
 * One scope, one way: whose it is (the subject) and who it serves (the viewer), with each one's yes.
 * Live only while both are set. Taking it back deletes the row.
 */
export const circleScopeRows = pgTable(
  "circle_scopes",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    linkId: uuid("link_id")
      .notNull()
      .references(() => circleLinks.id, { onDelete: "cascade" }),
    scope: text("scope", { enum: circleScopes }).notNull(),
    subjectUserId: text("subject_user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    viewerUserId: text("viewer_user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    subjectYesAt: instant("subject_yes_at"),
    viewerYesAt: instant("viewer_yes_at"),
    /** `spend_approval`: the cap, in minor units of `currency`. */
    capMinor: bigint("cap_minor", { mode: "number" }),
    currency: text("currency"),
    /** `escalate`: minutes a reminder waits for a tap. */
    windowMinutes: integer("window_minutes"),
    /** Who asked for it, while the other's yes is awaited, and their question's key. */
    askedByUserId: text("asked_by_user_id"),
    askKey: text("ask_key"),
    createdAt: instant("created_at").defaultNow().notNull(),
    updatedAt: instant("updated_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("circle_scopes_one_idx").on(
      table.linkId,
      table.scope,
      table.subjectUserId
    ),
    index("circle_scopes_subject_idx").on(table.subjectUserId, table.scope),
    index("circle_scopes_viewer_idx").on(table.viewerUserId, table.scope),
    check(
      "circle_scopes_scope_check",
      sql`${table.scope} in (${inList(circleScopes)})`
    ),
    check(
      "circle_scopes_two_people_check",
      sql`${table.subjectUserId} <> ${table.viewerUserId}`
    ),
    check(
      "circle_scopes_cap_check",
      sql`(${table.scope} = 'spend_approval') = (${table.capMinor} is not null and ${table.currency} is not null)`
    ),
  ]
);

export const careReminderStatuses = ["active", "stopped"] as const;

/** A reminder that goes to a person at a time of theirs, set by them or by someone they let. */
export const careReminders = pgTable(
  "care_reminders",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    /** Whom it goes to. */
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    /** Who set it: themselves, or someone in their circle with `care_reminders`. */
    setByUserId: text("set_by_user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    linkId: uuid("link_id").references(() => circleLinks.id, {
      onDelete: "cascade",
    }),
    /** The words of whoever set it, as a label: "BP tablet". */
    words: text("words").notNull(),
    /** "HH:MM" on their clock, and the weekdays, 0 Sunday to 6 Saturday; none is every day. */
    at: text("at").notNull(),
    days: jsonb("days").$type<readonly number[]>().notNull().default([]),
    /** Their zone when it was set, for when their identity has none. */
    zone: text("zone").notNull(),
    status: text("status", { enum: careReminderStatuses })
      .notNull()
      .default("active"),
    nextDueAt: instant("next_due_at").notNull(),
    /** The open occurrence, named by when it was due, and how it stands. */
    occurrenceDueAt: instant("occurrence_due_at"),
    occurrenceSentAt: instant("occurrence_sent_at"),
    occurrenceDoneAt: instant("occurrence_done_at"),
    snoozedUntil: instant("snoozed_until"),
    snoozes: integer("snoozes").notNull().default(0),
    /** Someone was told this occurrence had no tap, so a later tap tells them it was done. */
    occurrenceEscalatedAt: instant("occurrence_escalated_at"),
    /** The message the occurrence went in, to tick it in place. */
    occurrenceProviderMessageId: text("occurrence_provider_message_id"),
    leaseUntil: instant("lease_until"),
    createdAt: instant("created_at").defaultNow().notNull(),
    updatedAt: instant("updated_at").defaultNow().notNull(),
  },
  (table) => [
    index("care_reminders_due_idx").on(table.status, table.nextDueAt),
    index("care_reminders_snoozed_idx").on(table.snoozedUntil),
    index("care_reminders_user_idx").on(table.userId),
    check(
      "care_reminders_status_check",
      sql`${table.status} in (${inList(careReminderStatuses)})`
    ),
    check(
      "care_reminders_at_check",
      sql`${table.at} ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'`
    ),
  ]
);

/** Simple mode, theirs to turn on and off: big buttons, short answers, spoken, in their language. */
export const careSettings = pgTable("care_settings", {
  userId: text("user_id")
    .primaryKey()
    .references(() => user.id, { onDelete: "cascade" }),
  simpleMode: boolean("simple_mode").notNull().default(false),
  language: text("language", { enum: careLanguages }).notNull().default("en"),
  changedAt: instant("changed_at").defaultNow().notNull(),
});

export const circleAskKinds = ["spend", "time"] as const;
export const circleAskStates = [
  "asked",
  "approved",
  "declined",
  "other",
  "expired",
  "used",
  "booked",
] as const;

/** A spend over a cap, or a time, asked of the other person in their own chat. */
export const circleAsks = pgTable(
  "circle_asks",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    kind: text("kind", { enum: circleAskKinds }).notNull(),
    linkId: uuid("link_id")
      .notNull()
      .references(() => circleLinks.id, { onDelete: "cascade" }),
    askerUserId: text("asker_user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    answererUserId: text("answerer_user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    askerConversationId: uuid("asker_conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    answererConversationId: uuid("answerer_conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    state: text("state", { enum: circleAskStates }).notNull().default("asked"),
    /** What a yes is bound to: a spend's payee, amount and currency; a time's start and length. */
    binding: text("binding").notNull(),
    /** A spend: where, what and how much, as asked. */
    payee: text("payee"),
    what: text("what"),
    amountMinor: bigint("amount_minor", { mode: "number" }),
    currency: text("currency"),
    capMinor: bigint("cap_minor", { mode: "number" }),
    /** A time: when, how long, and what it is called. */
    startsAt: instant("starts_at"),
    minutes: integer("minutes"),
    title: text("title"),
    /** Both calendars could be read, so the time was free on both. */
    bothSeen: boolean("both_seen"),
    /** The calendar event a yes made, on the asker's calendar. */
    eventId: text("event_id"),
    questionKey: text("question_key"),
    expiresAt: instant("expires_at").notNull(),
    answeredAt: instant("answered_at"),
    usedAt: instant("used_at"),
    createdAt: instant("created_at").defaultNow().notNull(),
  },
  (table) => [
    index("circle_asks_asker_idx").on(
      table.askerUserId,
      table.kind,
      table.state
    ),
    index("circle_asks_expires_idx").on(table.state, table.expiresAt),
    check(
      "circle_asks_kind_check",
      sql`${table.kind} in (${inList(circleAskKinds)})`
    ),
    check(
      "circle_asks_state_check",
      sql`${table.state} in (${inList(circleAskStates)})`
    ),
    check(
      "circle_asks_spend_check",
      sql`${table.kind} <> 'spend' or (${table.amountMinor} is not null and ${table.currency} is not null and ${table.payee} is not null)`
    ),
    check(
      "circle_asks_time_check",
      sql`${table.kind} <> 'time' or (${table.startsAt} is not null and ${table.minutes} is not null)`
    ),
  ]
);

export const etaModeValues = ["drive", "walk"] as const;

/** "Tell Mum when I'm 10 minutes away": once, from the live share, while it runs. */
export const circleEtaWatches = pgTable(
  "circle_eta_watches",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    viewerUserId: text("viewer_user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    linkId: uuid("link_id")
      .notNull()
      .references(() => circleLinks.id, { onDelete: "cascade" }),
    placeName: text("place_name").notNull(),
    latitude: doublePrecision("latitude").notNull(),
    longitude: doublePrecision("longitude").notNull(),
    withinMinutes: integer("within_minutes").notNull(),
    mode: text("mode", { enum: etaModeValues }).notNull().default("drive"),
    firedAt: instant("fired_at"),
    expiresAt: instant("expires_at").notNull(),
    createdAt: instant("created_at").defaultNow().notNull(),
  },
  (table) => [
    index("circle_eta_watches_user_idx").on(table.userId),
    index("circle_eta_watches_expires_idx").on(table.expiresAt),
  ]
);

/**
 * A line about one person that went to another's chat: an escalation, an "about" line, a scam
 * alert, an approval asked. Kept so that when the person it is about is forgotten, every copy is
 * found and taken back. Its words are in the message rows, never here.
 */
export const circleLines = pgTable(
  "circle_lines",
  {
    id: bigint("id", { mode: "bigint" })
      .primaryKey()
      .generatedAlwaysAsIdentity(),
    subjectUserId: text("subject_user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    /** The outbound message's key in that conversation. */
    messageKey: text("message_key").notNull(),
    sentAt: instant("sent_at").defaultNow().notNull(),
  },
  (table) => [
    index("circle_lines_subject_idx").on(table.subjectUserId),
    index("circle_lines_sent_idx").on(table.sentAt),
  ]
);

/**
 * A line to someone in a circle that their own gate held (their quiet hours, the day's cap, their
 * talking just now): kept, words and buttons as code made them, and tried again at the time the
 * gate gave, by the sweep, under the same key, so it goes once. Gone once it goes or is dropped.
 */
export const circlePending = pgTable(
  "circle_pending",
  {
    key: text("key").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    /** Whose line it is, when it is about someone else, so their forgetting finds it. */
    aboutUserId: text("about_user_id").references(() => user.id, {
      onDelete: "cascade",
    }),
    text: text("text").notNull(),
    buttons: jsonb("buttons")
      .$type<
        readonly (readonly {
          readonly label: string;
          readonly value: string;
        }[])[]
      >()
      .notNull()
      .default([]),
    dueAt: instant("due_at").notNull(),
    createdAt: instant("created_at").defaultNow().notNull(),
    /**
     * What a held person's line carries besides its words (people messaging, PX4): made-file ids
     * of the sender's own, never bytes. Sent in order once the receiver's gate says send.
     */
    things: jsonb("things")
      .$type<readonly RelayThing[]>()
      .notNull()
      .default([]),
    /** It goes without a sound: the receiver muted the sender, or it is their quiet hours. */
    quiet: boolean("quiet").notNull().default(false),
  },
  (table) => [index("circle_pending_due_idx").on(table.dueAt)]
);
