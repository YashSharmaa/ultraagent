/**
 * Visits of the sign-up page, in the database (design 6.4, decision FI1). Replicas race on one
 * message, so binding a visit is one atomic statement that only an unbound, unexpired visit
 * passes, and only its winner speaks. A visit holds hashes and the few facts a person would rather
 * not be asked, never a number, and goes a day after it runs out.
 */
import { and, desc, eq, gt, isNull, lt, ne, or, sql } from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { portalDevices } from "@core/portal/infer";
import type { PortalDevice } from "@core/portal/infer";
import { channelProfiles, portalSessions } from "../schema/portal";
import { channelIdentities } from "../schema/messaging";
import type { MessagingDatabase } from "./messaging";

type Row = typeof portalSessions.$inferSelect;
export type PortalVisit = Row;

/** What the page sent on the tap, already read through the route's own schema. */
export interface PortalFacts {
  readonly startHash: string;
  readonly refHash?: string | undefined;
  readonly watchHash: string;
  readonly numberHash?: string | undefined;
  readonly market?: string | undefined;
  readonly country?: string | undefined;
  readonly intent: "join" | "waitlist";
  readonly callName?: string | undefined;
  readonly timezone?: string | undefined;
  readonly languages: readonly string[];
  readonly device: PortalDevice;
  readonly inviteHash?: string | undefined;
  readonly termsVersion?: string | undefined;
  readonly consentWording?: string | undefined;
  readonly ageAttested: boolean;
  readonly taps?: number | undefined;
  readonly viewedAt?: Date | undefined;
  readonly expiresAt: Date;
}

/**
 * The page's tap, kept until a message proves the number. Idempotent on the start token, and a
 * start link opened before the form arrived already made its row, which this fills in.
 */
export async function recordPortalVisit<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, facts: PortalFacts) {
  const values = {
    refHash: facts.refHash ?? null,
    watchHash: facts.watchHash,
    numberHash: facts.numberHash ?? null,
    market: facts.market ?? null,
    country: facts.country ?? null,
    intent: facts.intent,
    callName: facts.callName ?? null,
    timezone: facts.timezone ?? null,
    languages: facts.languages.length > 0 ? [...facts.languages] : null,
    device: facts.device,
    inviteHash: facts.inviteHash ?? null,
    termsVersion: facts.termsVersion ?? null,
    consentWording: facts.consentWording ?? null,
    ageAttested: facts.ageAttested,
    taps: facts.taps ?? null,
    viewedAt: facts.viewedAt ?? null,
  };
  const [row] = await database
    .insert(portalSessions)
    .values({
      startHash: facts.startHash,
      expiresAt: facts.expiresAt,
      ...values,
    })
    .onConflictDoUpdate({
      target: portalSessions.startHash,
      set: values,
      // A bound visit is done with: a second tap on an old page changes nothing about it.
      setWhere: isNull(portalSessions.boundAt),
    })
    .returning({ id: portalSessions.id });
  return row?.id;
}

/**
 * A page's watch token let go by its unbound visits, so the visit a proved number was just given is
 * the one the page waits on (SMS1): a code typed again after an answer that never reached the page.
 */
export async function releasePortalWatch<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, watchHash: string) {
  await database
    .update(portalSessions)
    .set({ watchHash: null })
    .where(
      and(
        eq(portalSessions.watchHash, watchHash),
        isNull(portalSessions.boundAt)
      )
    );
}

/** The visit a page's tags name, both of them, unbound and not run out: the one a tap is on (OBW6). */
export async function portalVisitForTap<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly startHash: string;
    readonly watchHash: string;
    readonly now: Date;
  }
) {
  const [row] = await database
    .select()
    .from(portalSessions)
    .where(
      and(
        eq(portalSessions.startHash, input.startHash),
        eq(portalSessions.watchHash, input.watchHash),
        isNull(portalSessions.boundAt),
        gt(portalSessions.expiresAt, input.now)
      )
    )
    .limit(1);
  return row;
}

/**
 * The consent a tap on a way in gives, the latest tap's (OBW6): the line above the iMessage
 * button, its terms and its age statement on that button's tap, and none on any other, so a tap
 * on Telegram after it takes it back, as the page's tap did before the form. A bound visit is done
 * with. True when the visit took it.
 */
export async function setPortalTapConsent<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly id: string;
    readonly termsVersion?: string | undefined;
    readonly consentWording?: string | undefined;
    readonly ageAttested: boolean;
    readonly now: Date;
  }
) {
  const rows = await database
    .update(portalSessions)
    .set({
      termsVersion: input.termsVersion ?? null,
      consentWording: input.consentWording ?? null,
      ageAttested: input.ageAttested,
    })
    .where(
      and(
        eq(portalSessions.id, input.id),
        isNull(portalSessions.boundAt),
        gt(portalSessions.expiresAt, input.now)
      )
    )
    .returning({ id: portalSessions.id });
  return rows.length > 0;
}

/**
 * A start link opened in Telegram, before or after the form: the visit is this chat's from now on.
 * Someone else's chat cannot take a visit another has claimed. Undefined when it cannot be had.
 */
export async function claimPortalStart<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly startHash: string;
    readonly channel: string;
    readonly subject: string;
    readonly expiresAt: Date;
    readonly now: Date;
  }
) {
  if (input.expiresAt.getTime() <= input.now.getTime()) return undefined;
  await database
    .insert(portalSessions)
    .values({
      startHash: input.startHash,
      expiresAt: input.expiresAt,
      createdAt: input.now,
    })
    .onConflictDoNothing({ target: portalSessions.startHash });
  const [row] = await database
    .update(portalSessions)
    .set({
      claimedChannel: input.channel,
      claimedSubject: input.subject,
      claimedAt: input.now,
    })
    .where(
      and(
        eq(portalSessions.startHash, input.startHash),
        isNull(portalSessions.boundAt),
        gt(portalSessions.expiresAt, input.now),
        or(
          isNull(portalSessions.claimedSubject),
          eq(portalSessions.claimedSubject, input.subject)
        )
      )
    )
    .returning();
  return row;
}

/** The newest visit this chat claimed with a start link, unbound and not run out. */
export async function claimedPortalVisit<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly channel: string;
    readonly subject: string;
    readonly now: Date;
  }
) {
  const [row] = await database
    .select()
    .from(portalSessions)
    .where(
      and(
        eq(portalSessions.claimedChannel, input.channel),
        eq(portalSessions.claimedSubject, input.subject),
        isNull(portalSessions.boundAt),
        gt(portalSessions.expiresAt, input.now)
      )
    )
    .orderBy(desc(portalSessions.claimedAt))
    .limit(1);
  return row;
}

/** The visit a reference names, unbound and not run out. */
export async function portalVisitByRef<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, refHash: string, now: Date) {
  const [row] = await database
    .select()
    .from(portalSessions)
    .where(
      and(
        eq(portalSessions.refHash, refHash),
        isNull(portalSessions.boundAt),
        gt(portalSessions.expiresAt, now)
      )
    )
    .limit(1);
  return row;
}

/**
 * The message that proved the number binds the visit, once. Of two deliveries or two replicas only
 * one gets the row back, and its facts go onto their identity in the same transaction: the name
 * they typed, the device's zone where they have not said one, the device's language, and the kind
 * of device, which only the one offer of iMessage reads (IMO2).
 */
export async function bindPortalVisit<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly id: string;
    readonly channel: string;
    readonly externalId: string;
    readonly subject: string;
    readonly outcome: "bound" | "declined" | "waitlisted";
    /** Whether the visit's facts go onto their identity: only where `features.portal` is on. */
    readonly applyFacts: boolean;
    readonly now: Date;
  }
) {
  return database.transaction(async (transaction) => {
    const [bound] = await transaction
      .update(portalSessions)
      .set({
        boundAt: input.now,
        boundChannel: input.channel,
        boundSubject: input.subject,
        outcome: input.outcome,
      })
      .where(
        and(
          eq(portalSessions.id, input.id),
          isNull(portalSessions.boundAt),
          gt(portalSessions.expiresAt, input.now)
        )
      )
      .returning();
    if (!bound) return undefined;
    if (input.outcome === "bound" && input.applyFacts) {
      const who = and(
        eq(channelIdentities.channel, input.channel),
        eq(channelIdentities.externalId, input.externalId)
      );
      // What they said in their own words stays; the device's zone fills in the rest.
      if (bound.timezone !== null) {
        await transaction
          .update(channelIdentities)
          .set({ timezone: bound.timezone, timezoneSource: "device" })
          .where(
            and(
              who,
              or(
                isNull(channelIdentities.timezoneSource),
                ne(channelIdentities.timezoneSource, "stated")
              )
            )
          );
      }
      const language = bound.languages?.[0] ?? null;
      // As the page read it, one of its kinds or none: the visit's own check holds the same list.
      const device =
        portalDevices.find((kind) => kind === bound.device) ?? null;
      await transaction
        .insert(channelProfiles)
        .values({
          channel: input.channel,
          externalId: input.externalId,
          signup: "portal",
          callName: bound.callName,
          callNameSource: bound.callName === null ? null : "portal",
          language,
          languageSource: language === null ? null : "device",
          device,
          updatedAt: input.now,
        })
        .onConflictDoUpdate({
          target: [channelProfiles.channel, channelProfiles.externalId],
          set: {
            signup: "portal",
            // A name typed on the page now replaces one before it, as the design says.
            callName: sql`COALESCE(excluded.call_name, ${channelProfiles.callName})`,
            callNameSource: sql`CASE WHEN excluded.call_name IS NULL THEN ${channelProfiles.callNameSource} ELSE 'portal' END`,
            language: sql`CASE WHEN ${channelProfiles.languageSource} = 'stated' THEN ${channelProfiles.language} ELSE COALESCE(excluded.language, ${channelProfiles.language}) END`,
            languageSource: sql`CASE WHEN ${channelProfiles.languageSource} = 'stated' THEN ${channelProfiles.languageSource} ELSE COALESCE(excluded.language_source, ${channelProfiles.languageSource}) END`,
            // The newest visit's device, where it read one; else the one before stays.
            device: sql`COALESCE(excluded.device, ${channelProfiles.device})`,
            updatedAt: input.now,
          },
        });
    }
    return bound;
  });
}

/** What the page shows while it waits: still waiting, in, turned away, or run out. */
export async function portalVisitState<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, watchHash: string, now: Date) {
  const [row] = await database
    .select({
      boundAt: portalSessions.boundAt,
      boundChannel: portalSessions.boundChannel,
      outcome: portalSessions.outcome,
      expiresAt: portalSessions.expiresAt,
      callName: portalSessions.callName,
    })
    .from(portalSessions)
    .where(eq(portalSessions.watchHash, watchHash))
    .limit(1);
  if (!row) return { state: "unknown" as const };
  if (row.boundAt !== null) {
    return {
      state:
        row.outcome === "bound"
          ? ("verified" as const)
          : row.outcome === "waitlisted"
            ? ("waitlisted" as const)
            : ("declined" as const),
      channel: row.boundChannel ?? undefined,
      callName: row.callName ?? undefined,
    };
  }
  return row.expiresAt.getTime() <= now.getTime()
    ? { state: "expired" as const }
    : { state: "pending" as const };
}

/** Visits a day past running out. Their counts are in telemetry already, with no one in them. */
export async function purgePortalVisits<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, now: Date) {
  const removed = await database
    .delete(portalSessions)
    .where(lt(portalSessions.expiresAt, new Date(now.getTime() - 86_400_000)))
    .returning({ id: portalSessions.id });
  return removed.length;
}

/**
 * What they asked to be called, from their own words or their channel (design 1.4). Their words
 * win over anything else and stay; a channel's name fills in only where nothing better is held.
 */
export async function setCallName<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly channel: string;
    readonly externalId: string;
    readonly name: string;
    readonly source: "channel" | "stated";
  }
) {
  const values = {
    channel: input.channel,
    externalId: input.externalId,
    callName: input.name,
    callNameSource: input.source,
    signup: "channel" as const,
  };
  const written =
    input.source === "stated"
      ? await database
          .insert(channelProfiles)
          .values(values)
          .onConflictDoUpdate({
            target: [channelProfiles.channel, channelProfiles.externalId],
            set: { callName: input.name, callNameSource: "stated" },
          })
          .returning({ name: channelProfiles.callName })
      : await database
          .insert(channelProfiles)
          .values(values)
          .onConflictDoUpdate({
            target: [channelProfiles.channel, channelProfiles.externalId],
            set: { callName: input.name, callNameSource: "channel" },
            setWhere: isNull(channelProfiles.callName),
          })
          .returning({ name: channelProfiles.callName });
  return written.length > 0;
}

/**
 * Someone new through the door is asked their name and their email in the chat from now on (SMS7),
 * since the page asks neither. Set once, at their first admission after this release, so nobody
 * already in is ever asked; a profile row is made where none is.
 */
export async function markGetToKnow<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly channel: string;
    readonly externalId: string;
    readonly now: Date;
  }
) {
  await database
    .insert(channelProfiles)
    .values({
      channel: input.channel,
      externalId: input.externalId,
      getToKnowFrom: input.now,
      updatedAt: input.now,
    })
    .onConflictDoUpdate({
      target: [channelProfiles.channel, channelProfiles.externalId],
      set: { getToKnowFrom: input.now },
      setWhere: isNull(channelProfiles.getToKnowFrom),
    });
}

/**
 * Where the chat stands with asking their name and their email (SMS7): from when, what it knows
 * them by, and when each was asked. Undefined for anyone the asks were never set for.
 */
export async function getToKnowOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  channel: string,
  externalId: string
) {
  const [row] = await database
    .select({
      from: channelProfiles.getToKnowFrom,
      callName: channelProfiles.callName,
      nameAskedAt: channelProfiles.nameAskedAt,
      emailAskedAt: channelProfiles.emailAskedAt,
    })
    .from(channelProfiles)
    .where(
      and(
        eq(channelProfiles.channel, channel),
        eq(channelProfiles.externalId, externalId)
      )
    )
    .limit(1);
  return row?.from === null || row?.from === undefined
    ? undefined
    : { ...row, from: row.from };
}

/**
 * The chat was asked to ask this, once: true for the one call that marked it, so of two turns at
 * once only one carries the note (SMS7).
 */
export async function markAsked<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly channel: string;
    readonly externalId: string;
    readonly what: "name" | "email";
    readonly now: Date;
  }
) {
  const column =
    input.what === "name"
      ? channelProfiles.nameAskedAt
      : channelProfiles.emailAskedAt;
  const rows = await database
    .update(channelProfiles)
    .set(
      input.what === "name"
        ? { nameAskedAt: input.now }
        : { emailAskedAt: input.now }
    )
    .where(
      and(
        eq(channelProfiles.channel, input.channel),
        eq(channelProfiles.externalId, input.externalId),
        isNull(column)
      )
    )
    .returning({ channel: channelProfiles.channel });
  return rows.length > 0;
}

/** What they asked to be called, where anything has said. Only ever a label. */
export async function callNameOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  channel: string,
  externalId: string
) {
  const [row] = await database
    .select({ name: channelProfiles.callName })
    .from(channelProfiles)
    .where(
      and(
        eq(channelProfiles.channel, channel),
        eq(channelProfiles.externalId, externalId)
      )
    )
    .limit(1);
  return row?.name ?? undefined;
}

/** What each of a person's identities goes by, for their export (rule 8). */
export async function profilesOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  identities: readonly {
    readonly channel: string;
    readonly externalId: string;
  }[]
) {
  if (identities.length === 0) return [];
  return database
    .select()
    .from(channelProfiles)
    .where(
      or(
        ...identities.map((identity) =>
          and(
            eq(channelProfiles.channel, identity.channel),
            eq(channelProfiles.externalId, identity.externalId)
          )
        )
      )
    );
}
