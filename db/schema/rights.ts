/**
 * What someone has agreed to, what they have asked of us, and what a deletion left behind.
 * Nothing here holds what anyone wrote to the agent, with one exception that says so: a sealed
 * row a law makes us keep, under a key the database does not hold. See docs/architecture.md
 * section 14.
 */
import { sql } from "drizzle-orm";
import {
  check,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import type { ErasureReceipt } from "@core/rights/receipt";
import { user } from "./auth";
import { conversations } from "./messaging";

const instant = (name: string) =>
  timestamp(name, { mode: "date", precision: 3, withTimezone: true });

/**
 * Every consent and every withdrawal, one row each and never changed but for how long it
 * stays. It outlives the account on purpose, as narrow evidence if consent is ever disputed:
 * a keyed hash, a scope, a template and a time, and no word anyone wrote.
 */
export const consentRecords = pgTable(
  "consent_records",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    subjectHash: text("subject_hash").notNull(),
    channel: text("channel").notNull(),
    market: text("market"),
    scope: text("scope", {
      enum: [
        "ai_processing",
        "proactive",
        "health_facts",
        "proactive_help",
        "checkins",
      ],
    }).notNull(),
    action: text("action", { enum: ["given", "withdrawn"] }).notNull(),
    // How it came to be said. A closed list in `core/rights/consent.ts`.
    source: text("source").notNull(),
    // A digest of the wording they saw, where they saw any. The words are versioned config.
    template: text("template"),
    at: instant("at").defaultNow().notNull(),
    // Unset while a consent stands. Set once it is withdrawn, and then it goes on this date.
    keepUntil: instant("keep_until"),
  },
  (table) => [
    index("consent_records_subject_idx").on(table.subjectHash, table.at),
    index("consent_records_keep_idx").on(table.keepUntil),
    check(
      "consent_records_scope_check",
      sql`${table.scope} IN ('ai_processing', 'proactive', 'health_facts', 'proactive_help', 'checkins')`
    ),
    check(
      "consent_records_action_check",
      sql`${table.action} IN ('given', 'withdrawn')`
    ),
    check(
      "consent_records_source_check",
      sql`${table.source} ~ '^[a-z_]{1,40}$'`
    ),
    check(
      "consent_records_template_check",
      sql`${table.template} IS NULL OR ${table.template} ~ '^[A-Za-z0-9_.:-]{1,64}$'`
    ),
  ]
);

/**
 * Each thing someone asked of us about their data, and how long it had. What can reach them
 * goes when the request closes, and a closed deletion keeps only ids that point at nothing, so
 * the deletion can be done again after a restore from a backup.
 */
export const rightsRequests = pgTable(
  "rights_requests",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    kind: text("kind", {
      enum: ["know", "did", "export", "erase", "consent"],
    }).notNull(),
    status: text("status", {
      enum: ["asked", "approved", "running", "held", "receipt_owed", "closed"],
    }).notNull(),
    outcome: text("outcome"),
    // The keyed hash, so a replayed webhook from before a deletion can be told apart.
    subjectHash: text("subject_hash"),
    userId: text("user_id"),
    workspaceId: text("workspace_id"),
    channel: text("channel").notNull(),
    market: text("market").notNull(),
    // Where to reach them with a receipt. Gone once they have it.
    providerConversationId: text("provider_conversation_id"),
    deliveryHint: text("delivery_hint"),
    openedAt: instant("opened_at").defaultNow().notNull(),
    // The law's own number, from the market's regimes. Null where no seed gives one.
    dueAt: instant("due_at"),
    dueWords: text("due_words").notNull(),
    dueSource: text("due_source"),
    targetAt: instant("target_at").notNull(),
    closedAt: instant("closed_at"),
    receiptId: uuid("receipt_id"),
    leaseUntil: instant("lease_until"),
    keepUntil: instant("keep_until").notNull(),
    // A provider said to wait. What they asked for is worked out again then, so no answer and
    // no link waits anywhere, and this says only which one to work out.
    retryAt: instant("retry_at"),
    askedAs: text("asked_as"),
    /**
     * An erasure's second pass (D13): when it last ran, so a pass missed while the scheduler was
     * down still runs once after the seventy-minute mark (finding 131), and every hash and the
     * usage person ref the deletion took, so the pass takes a late row on any chat of theirs
     * (finding 132). Nulled with `subject_hash` when the replay window ends.
     */
    lateRowsAt: instant("late_rows_at"),
    lateSubjects: text("late_subjects").array(),
    latePersonRef: text("late_person_ref"),
  },
  (table) => [
    index("rights_requests_open_idx")
      .on(table.status, table.openedAt)
      .where(sql`${table.status} <> 'closed'`),
    index("rights_requests_subject_idx").on(table.subjectHash),
    index("rights_requests_user_idx").on(table.userId),
    index("rights_requests_keep_idx").on(table.keepUntil),
    index("rights_requests_retry_idx")
      .on(table.retryAt)
      .where(sql`${table.retryAt} IS NOT NULL`),
    check(
      "rights_requests_asked_as_check",
      sql`${table.askedAs} IS NULL OR ${table.askedAs} IN ('know', 'remember', 'did', 'export', 'erase')`
    ),
    check(
      "rights_requests_kind_check",
      sql`${table.kind} IN ('know', 'did', 'export', 'erase', 'consent')`
    ),
    check(
      "rights_requests_status_check",
      sql`${table.status} IN ('asked', 'approved', 'running', 'held', 'receipt_owed', 'closed')`
    ),
    check(
      "rights_requests_outcome_check",
      sql`${table.outcome} IS NULL OR ${table.outcome} ~ '^[a-z_]{1,40}$'`
    ),
  ]
);

/**
 * A link to someone's own data. Only a hash of it is here, so a copy of this table opens
 * nothing, and the file is made when the link is used, so no copy of the data waits anywhere.
 */
export const exportLinks = pgTable(
  "export_links",
  {
    tokenHash: text("token_hash").primaryKey(),
    requestId: uuid("request_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    expiresAt: instant("expires_at").notNull(),
    usedAt: instant("used_at"),
    createdAt: instant("created_at").defaultNow().notNull(),
  },
  (table) => [index("export_links_expires_idx").on(table.expiresAt)]
);

/** What a deletion said it did, signed. It names nobody, so it can outlive what it describes. */
export const erasureReceipts = pgTable(
  "erasure_receipts",
  {
    id: uuid("id").primaryKey(),
    body: jsonb("body").$type<ErasureReceipt>().notNull(),
    keyId: text("key_id").notNull(),
    signature: text("signature").notNull(),
    keepUntil: instant("keep_until").notNull(),
  },
  (table) => [index("erasure_receipts_keep_idx").on(table.keepUntil)]
);

/**
 * What a law says must stay when the live copy has gone, sealed under its own key, which the
 * master key outside this database wraps. Nothing in the product reads this, no memory or
 * analytics or support tool, and it is erased on `held_until`. See research 5.2.
 */
export const statutoryHolds = pgTable(
  "statutory_holds",
  {
    id: uuid("id").primaryKey(),
    subjectHash: text("subject_hash"),
    market: text("market").notNull(),
    class: text("class").notNull(),
    obligation: text("obligation").notNull(),
    wrappedKey: text("wrapped_key").notNull(),
    ciphertext: text("ciphertext").notNull(),
    processedAt: instant("processed_at").notNull(),
    heldUntil: instant("held_until").notNull(),
  },
  (table) => [
    index("statutory_holds_until_idx").on(table.heldUntil),
    index("statutory_holds_subject_idx").on(table.subjectHash),
  ]
);

/**
 * A direct chat in incognito (TS-08, decision RR13). From `started_at` nothing said in it is
 * remembered or filed and no file or voice note of it is kept, and when it ends, by "end incognito"
 * or a day after their last message in it, its words, its session and what was made or set up in it
 * go. The row says only when, never what: it goes once it has ended and they know, and a window that
 * ended by itself waits here with `ended_at` set until their next message tells them, 30 days at most.
 */
export const incognitoWindows = pgTable(
  "incognito_windows",
  {
    conversationId: uuid("conversation_id")
      .primaryKey()
      .references(() => conversations.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    /** The keyed hash of who asked, so the door can tell them without a lookup. */
    subjectHash: text("subject_hash").notNull(),
    startedAt: instant("started_at").defaultNow().notNull(),
    /** Set when it ended by itself and its words went; they have not been told yet. */
    endedAt: instant("ended_at"),
    /**
     * What could not all go when it ended by itself, for the line they are told: `files` still
     * being removed, or a `project` not finished (finding 66's sibling). Null when all went.
     */
    left: text("left", { enum: ["files", "project"] }),
  },
  (table) => [
    index("incognito_windows_user_idx").on(table.userId),
    index("incognito_windows_subject_idx").on(table.subjectHash),
  ]
);

/**
 * A window that ended while a legal hold kept its words, or while the hold could not be read
 * (finding 120): its bounds, so what was said in it, and only that, goes once no hold covers them.
 * The row says only when, never what, and goes when its deletion has run.
 */
export const incognitoHolds = pgTable(
  "incognito_holds",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    subjectHash: text("subject_hash").notNull(),
    market: text("market").notNull(),
    channel: text("channel").notNull(),
    startedAt: instant("started_at").notNull(),
    endedAt: instant("ended_at").notNull(),
    createdAt: instant("created_at").defaultNow().notNull(),
    /**
     * When the sweep last read this window's hold and could not run it (still held, or its code
     * project not finished), so each sweep reads the windows read longest ago and one released
     * later is never stuck behind five still held (S2's sibling). NULL on a row made before 0072,
     * or never read since: it sorts first. It only orders the sweep; whether anything goes is the
     * hold read itself, fresh for each window, and the window's own bounds.
     */
    heldReadAt: instant("held_read_at"),
  },
  (table) => [index("incognito_holds_user_idx").on(table.userId)]
);

/**
 * What someone chose to keep less of than a turn would (decision RR14). One choice today: whether
 * the sound of their voice notes is kept once heard (VO-07). No row keeps them as before, which is
 * only ever for a code job and only where code jobs are on; `drop` keeps none, whatever a market
 * keeps for code. It goes with them.
 */
export const privacyChoices = pgTable(
  "privacy_choices",
  {
    userId: text("user_id")
      .primaryKey()
      .references(() => user.id, { onDelete: "cascade" }),
    voiceAudio: text("voice_audio", { enum: ["keep", "drop"] }).notNull(),
    updatedAt: instant("updated_at").defaultNow().notNull(),
  },
  (table) => [
    check(
      "privacy_choices_voice_audio_check",
      sql`${table.voiceAudio} IN ('keep', 'drop')`
    ),
  ]
);

/**
 * The account paused from one of their own chats (F51, AS-01): while a row is here
 * nothing is sent to them and no job, routine or watch runs for them, on any channel of theirs,
 * until "resume my account" comes from the chat that paused it. Which channel and keyed hash
 * paused it, and when: codes and a time, never a word. It goes with them.
 */
export const accountPauses = pgTable("account_pauses", {
  userId: text("user_id")
    .primaryKey()
    .references(() => user.id, { onDelete: "cascade" }),
  pausedFromChannel: text("paused_from_channel").notNull(),
  pausedFromSubject: text("paused_from_subject").notNull(),
  pausedAt: instant("paused_at").defaultNow().notNull(),
});

/**
 * An operator let into one conversation, for a reason and for a time. Nothing logs content in
 * any sink, so this is the only way anyone reads it, and each opening, reading and closing
 * goes on the ledger under the person's own chain, where "what did you do?" reads it.
 */
export const breakGlassGrants = pgTable(
  "break_glass_grants",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    subjectHash: text("subject_hash").notNull(),
    openedBy: text("opened_by").notNull(),
    reasonCode: text("reason_code").notNull(),
    openedAt: instant("opened_at").defaultNow().notNull(),
    expiresAt: instant("expires_at").notNull(),
    closedAt: instant("closed_at"),
    closedBy: text("closed_by"),
  },
  (table) => [
    index("break_glass_grants_conversation_idx").on(table.conversationId),
    check(
      "break_glass_grants_reason_check",
      sql`${table.reasonCode} ~ '^[a-z0-9_.-]{1,64}$'`
    ),
  ]
);
