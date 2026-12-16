/**
 * Someone who asked to hear when the product opens where they are: on the public page, or by
 * asking for a place in a chat it turned away. A place denied leaves nothing here at all. The
 * number, and a held chat's address, are sealed under a key the database does not hold, and found
 * again by a keyed hash. See docs/architecture.md section 13.
 */
import { sql } from "drizzle-orm";
import {
  check,
  index,
  pgTable,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

const instant = (name: string) =>
  timestamp(name, { mode: "date", precision: 3, withTimezone: true });

export const waitlistEntries = pgTable(
  "waitlist_entries",
  {
    numberHash: text("number_hash").primaryKey(),
    sealedNumber: text("sealed_number").notNull(),
    country: text("country").notNull(),
    market: text("market").notNull(),
    // A digest of the words they agreed to. The words themselves are versioned config.
    consentWording: text("consent_wording").notNull(),
    consentedAt: instant("consented_at").notNull(),
    expiresAt: instant("expires_at").notNull(),
    /**
     * The chat a place was held from (C3A1, ruling R8): set only by a hold in a chat, under its
     * `placeHeld` consent, and left as it is by a page join of the same number. NULL means the
     * row was joined on the page, or is a chat hold from before migration 0073, whose chat was
     * never kept: reachable only by a text to the number, which nothing sends, so the notice
     * command never sends to it and never deletes it.
     */
    channel: text("channel"),
    /** That chat's address (a Telegram chat id, or the iMessage handle), sealed like the number. */
    sealedAddress: text("sealed_address"),
    /**
     * The decline's own subject for that chat, so a stop sent there finds the row without the
     * number. NULL: no chat can find it (a page join, or a hold from before 0073).
     */
    chatHash: text("chat_hash"),
    /**
     * When the notice command took the row to tell it (C3A2): set before the ledger row and the
     * send, so a rerun deletes it and never sends twice. NULL means not taken. Every row from
     * before 0073 is NULL and has no `channel` either, so it is never sent to on this alone.
     */
    noticeClaimedAt: instant("notice_claimed_at"),
    /**
     * An email they chose to add on the page (CBT8), sealed like the number under its own key: the
     * latest one given, kept only so the founders can write once a place is given, and set to NULL
     * in the transaction that gives it (CBT20). NULL: none was given, or a place took it.
     */
    sealedEmail: text("sealed_email"),
  },
  (table) => [
    index("waitlist_entries_expires_idx").on(table.expiresAt),
    index("waitlist_entries_market_idx").on(table.market),
    index("waitlist_entries_chat_idx").on(table.chatHash),
    check(
      "waitlist_entries_country_check",
      sql`${table.country} ~ '^[A-Z]{2}$'`
    ),
    check(
      "waitlist_entries_wording_check",
      sql`${table.consentWording} ~ '^[a-f0-9]{16}$'`
    ),
    check(
      "waitlist_entries_channel_check",
      sql`${table.channel} IS NULL OR ${table.channel} IN ('telegram', 'imessage')`
    ),
    check(
      "waitlist_entries_address_check",
      sql`${table.channel} IS NULL OR ${table.sealedAddress} IS NOT NULL`
    ),
    check(
      "waitlist_entries_chat_check",
      sql`${table.channel} IS NULL OR ${table.chatHash} IS NOT NULL`
    ),
  ]
);

/**
 * The public waitlist (the founder, 2026-12-11; decisions JWL1 to JWL4): a name and an email left on
 * the landing site's own form, by someone who is not a user and gave no number. One row a person,
 * found again by a keyed hash of the email (`leadHashOf`, a list of its own). The email and the
 * name are each sealed under the installation's key, as `sealed_email` above is, and no column, log
 * line, ledger row or counter holds either in the clear. Nothing is sent from here: the sweep mails
 * the welcome note (WLM3) and, once a founder invites them, their own single-use link (WLA1, WLA3). It goes by its date (the same 12 months as an entry above), by the
 * person's own leave, by a founder's removal, or with the account of whoever's email it is.
 */
export const waitlistLeads = pgTable(
  "waitlist_leads",
  {
    leadHash: text("lead_hash").primaryKey(),
    sealedEmail: text("sealed_email").notNull(),
    sealedName: text("sealed_name").notNull(),
    // A digest of the words the form showed under its button. The words are versioned config.
    consentWording: text("consent_wording").notNull(),
    consentedAt: instant("consented_at").notNull(),
    expiresAt: instant("expires_at").notNull(),
    /** Where it was left: a closed code, and only the landing site's form today. */
    from: text("from", { enum: ["site"] }).notNull(),
    /**
     * When the welcome note is due (WLM2): set by a join whose consent named the note, cleared once
     * it went, was a day late, or failed three times. Null when none is due.
     */
    welcomeDueAt: instant("welcome_due_at"),
    /** When the welcome note went. A row with one is never due again. */
    welcomedAt: instant("welcomed_at"),
    /** How many sends of the welcome note have failed. */
    welcomeTries: smallint("welcome_tries").notNull().default(0),
    /**
     * When a founder's invite is due to be mailed (WLM30): set by the console's invite, cleared once
     * it went or failed three times. Null when none is due. Never dropped for being late.
     */
    inviteDueAt: instant("invite_due_at"),
    /** When the invite went. A row with one is not invited again. */
    invitedAt: instant("invited_at"),
    /** How many sends of the invite have failed. */
    inviteTries: smallint("invite_tries").notNull().default(0),
    /**
     * The place (`beta_invites.id`) the lead's own link gave at proof (WLA2), kept after; null before
     * one was given. Since WLA1 no place is made when a founder invites.
     */
    inviteId: uuid("invite_id"),
    /**
     * The link's code, sealed under the lead's own key as the email is, until it is mailed; then
     * null. A send that failed three times keeps it, so a founder can send it again.
     */
    sealedInvite: text("sealed_invite"),
    /**
     * The open link's hash (`inviteCodeHash` of its code, WLA1, WLA3): what a sign-up page's visit
     * that carried it is matched by. Null when none is open: never invited, placed, or taken back.
     */
    inviteLinkHash: text("invite_link_hash"),
    /** When the link runs out (WLA3). Kept after it ran out or was taken back, for its state. */
    inviteExpiresAt: instant("invite_expires_at"),
    /** Who invited: a founder's console name (`founder:` and 16 hex) or a command's actor name. */
    invitedBy: text("invited_by"),
    /** When a founder blocked this lead (WLA8): never invited while set. Null when not blocked. */
    blockedAt: instant("blocked_at"),
  },
  (table) => [
    index("waitlist_leads_expires_idx").on(table.expiresAt),
    index("waitlist_leads_welcome_idx").on(table.welcomeDueAt),
    index("waitlist_leads_invite_idx").on(table.inviteDueAt),
    check(
      "waitlist_leads_hash_check",
      sql`${table.leadHash} ~ '^[a-f0-9]{32}$'`
    ),
    check(
      "waitlist_leads_wording_check",
      sql`${table.consentWording} ~ '^[a-f0-9]{16}$'`
    ),
    check("waitlist_leads_from_check", sql`${table.from} IN ('site')`),
    uniqueIndex("waitlist_leads_link_idx")
      .on(table.inviteLinkHash)
      .where(sql`${table.inviteLinkHash} IS NOT NULL`),
    check(
      "waitlist_leads_link_check",
      sql`${table.inviteLinkHash} IS NULL OR ${table.inviteLinkHash} ~ '^[a-f0-9]{64}$'`
    ),
  ]
);

/**
 * An email domain a founder blocked (WLA9): every lead at it or under it reads blocked, is never
 * invited, and an open link or an unspent place it holds was taken back when it was blocked. The
 * domain alone, lower case, never an address. A personal-mail domain is never one.
 */
export const waitlistBlockedDomains = pgTable(
  "waitlist_blocked_domains",
  {
    domain: text("domain").primaryKey(),
    createdAt: instant("created_at").notNull(),
  },
  (table) => [
    check(
      "waitlist_blocked_domains_domain_check",
      sql`${table.domain} ~ '^[a-z0-9-]+(\\.[a-z0-9-]+)+$' AND length(${table.domain}) <= 253`
    ),
  ]
);

/**
 * A lead's block kept after its entry went (WLA17, the ruling on ADM-1): written when a
 * blocked lead leaves or a founder removes it, put back on the entry when that same email joins
 * again within 12 months of the block, where it then stays like any block until a founder's unblock,
 * the account's erasure or the entry goes (F3), so a block outlasts a leave and a join. The lead's
 * keyed hash alone (`leadHashOf`), never the email or the name. This kept row goes by a founder's
 * unblock, with the account whose email it is, or past `expires_at`, 12 months from the block, by
 * the minute sweep.
 */
export const waitlistBlockedLeads = pgTable(
  "waitlist_blocked_leads",
  {
    leadHash: text("lead_hash").primaryKey(),
    blockedAt: instant("blocked_at").notNull(),
    expiresAt: instant("expires_at").notNull(),
  },
  (table) => [
    index("waitlist_blocked_leads_expires_idx").on(table.expiresAt),
    check(
      "waitlist_blocked_leads_hash_check",
      sql`${table.leadHash} ~ '^[a-f0-9]{32}$'`
    ),
  ]
);
