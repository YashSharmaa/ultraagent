/**
 * One visit of the sign-up page, for 30 minutes (design 6.4, decision FI1). It holds hashes of the
 * tags that tie a message to the visit, a keyed hash of the number typed and never the number,
 * where the page put them, and what they would rather not be asked: the name they typed, the
 * device's zone and languages, and the invite they came with. It opens no session and sets no
 * cookie. A message that proves a number binds it once, and its facts go onto their identity in
 * the same step. A place held or denied leaves no row at all. Purged a day after it runs out.
 */
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { portalDevices } from "@core/portal/infer";
import { betaInvites } from "./beta";
import { channelIdentities } from "./messaging";

const instant = (name: string) =>
  timestamp(name, { mode: "date", precision: 3, withTimezone: true });

export const portalSessions = pgTable(
  "portal_sessions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    // The Telegram start token's hash, the iMessage reference's keyed hash and the page's own.
    startHash: text("start_hash").notNull().unique(),
    refHash: text("ref_hash").unique(),
    watchHash: text("watch_hash").unique(),
    // Keyed, so the number itself is nowhere here. Only to see that the proven one matches it.
    numberHash: text("number_hash"),
    market: text("market"),
    country: text("country"),
    // `join`, or `waitlist` for someone holding a place by message (critic L2).
    intent: text("intent", { enum: ["join", "waitlist"] })
      .default("join")
      .notNull(),
    callName: text("call_name"),
    timezone: text("timezone"),
    languages: text("languages").array(),
    device: text("device"),
    inviteHash: text("invite_hash"),
    // What the line beside the button said, as a digest, and that it was shown and tapped.
    // `terms_version` is the version of the Terms the line linked to when it was shown, not one
    // agreed to: since the founders' answer F8 (2026-11-19) the line says the tap starts a chat and
    // points to the Terms (a draft for counsel until PP, a working draft until R10 of 2026-11-20,
    // and since then the Terms that say how it works). A row from before F8
    // digests the older "you agree to the Terms" line, which is a true record of what that person
    // saw; NULL means no line was shown (Android, or no market), as before.
    termsVersion: text("terms_version"),
    consentWording: text("consent_wording"),
    ageAttested: boolean("age_attested").default(false).notNull(),
    // How many taps the page counted to the hop, and when the page was first painted.
    taps: integer("taps"),
    viewedAt: instant("viewed_at"),
    createdAt: instant("created_at").defaultNow().notNull(),
    expiresAt: instant("expires_at").notNull(),
    // A start link opened in Telegram before the form arrived ties the visit to that chat.
    claimedChannel: text("claimed_channel"),
    claimedSubject: text("claimed_subject"),
    claimedAt: instant("claimed_at"),
    // The message that proved the number, once, and what came of it.
    boundAt: instant("bound_at"),
    boundChannel: text("bound_channel"),
    boundSubject: text("bound_subject"),
    outcome: text("outcome", {
      enum: ["bound", "declined", "waitlisted", "expired"],
    }),
  },
  (table) => [
    index("portal_sessions_expires_idx").on(table.expiresAt),
    index("portal_sessions_claimed_idx").on(table.claimedSubject),
    check(
      "portal_sessions_expiry_check",
      sql`${table.expiresAt} > ${table.createdAt}`
    ),
    check(
      "portal_sessions_device_check",
      sql`${table.device} IS NULL OR ${table.device} IN ('ios', 'android', 'mac', 'windows', 'linux', 'other')`
    ),
    check(
      "portal_sessions_wording_check",
      sql`${table.consentWording} IS NULL OR ${table.consentWording} ~ '^[a-f0-9]{16}$'`
    ),
    check(
      "portal_sessions_name_check",
      sql`${table.callName} IS NULL OR char_length(${table.callName}) <= 40`
    ),
    check(
      "portal_sessions_country_check",
      sql`${table.country} IS NULL OR ${table.country} ~ '^[A-Z]{2}$'`
    ),
  ]
);

/**
 * What a person goes by and where they came in, beside their identity (decisions FI2, FI3): the
 * name they asked to be called and where it came from, the language their device or channel
 * reported, whether they signed up on the page, and the kind of device they signed up on. A table
 * of its own, so nothing that reads an identity changes; it goes with the identity it belongs to.
 */
export const channelProfiles = pgTable(
  "channel_profiles",
  {
    channel: text("channel").notNull(),
    externalId: text("external_id").notNull(),
    // Only ever a quoted label to a model: what they asked to be called.
    callName: text("call_name"),
    callNameSource: text("call_name_source", {
      enum: ["portal", "channel", "stated"],
    }),
    language: text("language"),
    languageSource: text("language_source", {
      enum: ["device", "channel", "stated"],
    }),
    signup: text("signup", { enum: ["portal", "channel"] }),
    // The chat's get-to-know asks since the page stopped asking a name and an email (SMS7): when
    // they came in through the door after that release, so nobody already in is ever asked; then
    // when the agent was asked to ask each, once.
    getToKnowFrom: instant("get_to_know_from"),
    nameAskedAt: instant("name_asked_at"),
    emailAskedAt: instant("email_asked_at"),
    // The kind of device the sign-up page read, carried from its visit with the name and the
    // language (IMO2). Only the one offer of iMessage reads it: `ios` is an iPhone or an iPad,
    // which has Messages. Nothing else sets it, so a profile with no visit behind it has none.
    device: text("device", { enum: portalDevices }),
    updatedAt: instant("updated_at").defaultNow().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.channel, table.externalId] }),
    // It follows the identity's key too: WhatsApp moves someone to a new id on a new number
    // (`rekeyChannelIdentity`), and since SMS7 every newcomer has a row here (REL18-7).
    foreignKey({
      columns: [table.channel, table.externalId],
      foreignColumns: [channelIdentities.channel, channelIdentities.externalId],
    })
      .onDelete("cascade")
      .onUpdate("cascade"),
    check(
      "channel_profiles_name_check",
      sql`${table.callName} IS NULL OR char_length(${table.callName}) <= 40`
    ),
    check(
      "channel_profiles_device_check",
      sql`${table.device} IS NULL OR ${table.device} IN ('ios', 'android', 'mac', 'windows', 'linux', 'other')`
    ),
  ]
);

/**
 * The first name an invite page shows, "Your friend Dhruv invited you" (decision FI6), beside the
 * invite it belongs to, at most 24 letters. It goes with the invite.
 */
export const inviteNames = pgTable(
  "invite_names",
  {
    inviteId: uuid("invite_id")
      .primaryKey()
      .references(() => betaInvites.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
  },
  (table) => [
    check("invite_names_name_check", sql`char_length(${table.name}) <= 24`),
  ]
);
