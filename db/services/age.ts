/**
 * What is established about someone's age, and who has been asked. Only the result, its method
 * and when: what anyone answered is read and gone. Asking is one atomic claim, so a person is
 * asked once across replicas, and being told of a second way in the same.
 */
import { and, eq, inArray, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { channelIdentities } from "../schema/messaging";
import type { MessagingDatabase } from "./messaging";

/** No identity that is this row's person, by its account or its number, is under age. */
// Written out, not interpolated: an UPDATE may render a column unqualified, and inside the
// subquery that would name the other row, not this one.
const noMinorBeside = sql`NOT EXISTS (SELECT 1 FROM channel_identities beside WHERE beside.age_status = 'minor' AND (beside.user_id = channel_identities.user_id OR (beside.phone_e164 IS NOT NULL AND beside.phone_e164 = channel_identities.phone_e164)))`;

export async function setAgeStatus<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly channel: string;
    readonly externalId: string;
    readonly status: "adult" | "minor";
    readonly method: string;
  }
) {
  const [row] = await database
    .update(channelIdentities)
    .set({
      ageStatus: input.status,
      ageMethod: input.method,
      ageCheckedAt: sql`now()`,
    })
    .where(
      and(
        eq(channelIdentities.channel, input.channel),
        eq(channelIdentities.externalId, input.externalId),
        // This does not lift it. Only `correctMinorStatus` or an operator's reversal can.
        ne(channelIdentities.ageStatus, "minor"),
        // Nor does it make someone adult who is under age on another chat of theirs: a sign-up
        // tick or an answer here cannot outrank a stop there (one person, one age; A2B1).
        ...(input.status === "adult" ? [noMinorBeside] : [])
      )
    )
    .returning({ userId: channelIdentities.userId });
  return row !== undefined;
}

/**
 * Which identities are this person: their account's, across every link, and any other account
 * on a number one of them holds. The same reach `identitiesOfPerson` reads, one hop wider, so a
 * stop on a chat with no number still finds the account its linked chat's number is on.
 */
async function personWhere<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly userId: string; readonly phoneE164?: string | null }
) {
  const own = await database
    .select({ phoneE164: channelIdentities.phoneE164 })
    .from(channelIdentities)
    .where(eq(channelIdentities.userId, input.userId));
  const phones = [
    ...new Set(
      [input.phoneE164, ...own.map((row) => row.phoneE164)].filter(
        (phone): phone is string =>
          phone !== null && phone !== undefined && phone !== ""
      )
    ),
  ];
  return phones.length > 0
    ? or(
        eq(channelIdentities.userId, input.userId),
        inArray(channelIdentities.phoneE164, phones)
      )
    : eq(channelIdentities.userId, input.userId);
}

/**
 * One person has one age (decision A2B1): a stop read on one chat holds on every chat that is
 * them, so no other chat of theirs is let in, reached first or left running. Every account it
 * touched, so their work can end and their schedules pause on each.
 */
export async function markPersonMinor<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly userId: string;
    readonly phoneE164?: string | null;
    readonly method: string;
  }
) {
  const rows = await database
    .update(channelIdentities)
    .set({
      ageStatus: "minor",
      ageMethod: input.method,
      ageCheckedAt: sql`now()`,
    })
    .where(
      and(
        await personWhere(database, input),
        ne(channelIdentities.ageStatus, "minor")
      )
    )
    .returning({ userId: channelIdentities.userId });
  return [...new Set([input.userId, ...rows.map((row) => row.userId)])];
}

/**
 * Whether any identity that is this person is under age: by their account where there is one,
 * and by the number they came with. What the door reads, so a chat left adult beside a stopped
 * one is still turned away. The stop's own record, for the line it hears.
 */
export async function minorOfPerson<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly userId?: string | undefined;
    readonly phoneE164?: string | null | undefined;
  }
) {
  const by = [
    ...(input.userId ? [eq(channelIdentities.userId, input.userId)] : []),
    ...(input.phoneE164
      ? [eq(channelIdentities.phoneE164, input.phoneE164)]
      : []),
  ];
  if (by.length === 0) return undefined;
  const [row] = await database
    .select({
      ageMethod: channelIdentities.ageMethod,
      ageCorrectedAt: channelIdentities.ageCorrectedAt,
    })
    .from(channelIdentities)
    .where(and(or(...by), eq(channelIdentities.ageStatus, "minor")))
    .limit(1);
  return row;
}

/**
 * They say this was wrong, in words their market takes. Once: this is on the record, and someone
 * who says it again needs a person to look. False when that is not theirs to do any more.
 */
export async function correctMinorStatus<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly channel: string;
    readonly externalId: string;
    readonly method: string;
  }
) {
  const rows = await database
    .update(channelIdentities)
    .set({
      ageStatus: "adult",
      ageMethod: input.method,
      ageCheckedAt: sql`now()`,
      ageCorrectedAt: sql`now()`,
    })
    .where(
      and(
        eq(channelIdentities.channel, input.channel),
        eq(channelIdentities.externalId, input.externalId),
        eq(channelIdentities.ageStatus, "minor"),
        isNull(channelIdentities.ageCorrectedAt)
      )
    )
    .returning({
      userId: channelIdentities.userId,
      phoneE164: channelIdentities.phoneE164,
    });
  const [corrected] = rows;
  if (!corrected) return false;
  // One person has one age: the correction holds on every chat of theirs the stop reached (A2B1).
  await database
    .update(channelIdentities)
    .set({
      ageStatus: "adult",
      ageMethod: input.method,
      ageCheckedAt: sql`now()`,
      ageCorrectedAt: sql`now()`,
    })
    .where(
      and(
        await personWhere(database, corrected),
        eq(channelIdentities.ageStatus, "minor")
      )
    );
  return true;
}

/** They said it again, in answer to being asked. That is their answer now, and it stands. */
export async function restateMinorAnswer<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly channel: string;
    readonly externalId: string;
    readonly method: string;
  }
) {
  await database
    .update(channelIdentities)
    .set({ ageMethod: input.method, ageCheckedAt: sql`now()` })
    .where(
      and(
        eq(channelIdentities.channel, input.channel),
        eq(channelIdentities.externalId, input.externalId),
        eq(channelIdentities.ageStatus, "minor")
      )
    );
}

const knowingNothing = {
  ageStatus: "unknown",
  ageMethod: null,
  ageCheckedAt: null,
  ageAskedAt: null,
  ageAskedAgainAt: null,
  ageCorrectedAt: null,
} as const;

/**
 * An operator says this was wrong. It goes back to knowing nothing rather than to adult, so they
 * are asked afresh, and with a clean slate. False when nobody was under age here.
 */
export async function reverseMinorStatus<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly channel: string; readonly externalId: string }
) {
  const rows = await database
    .update(channelIdentities)
    .set(knowingNothing)
    .where(
      and(
        eq(channelIdentities.channel, input.channel),
        eq(channelIdentities.externalId, input.externalId),
        eq(channelIdentities.ageStatus, "minor")
      )
    )
    .returning({
      userId: channelIdentities.userId,
      phoneE164: channelIdentities.phoneE164,
    });
  const [reversed] = rows;
  if (!reversed) return undefined;
  // Every chat of theirs the stop reached, or they would stay stopped everywhere else (A2B1).
  await database
    .update(channelIdentities)
    .set(knowingNothing)
    .where(
      and(
        await personWhere(database, reversed),
        eq(channelIdentities.ageStatus, "minor")
      )
    );
  return reversed.userId;
}

/**
 * A sign about their age, for someone who has had the first question or is on record as an adult.
 * It opens the one further question they can get, which goes after this turn's answer. Once.
 */
export async function askAgainOnASign<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly channel: string; readonly externalId: string }
) {
  const rows = await database
    .update(channelIdentities)
    .set({ ageAskedAt: null, ageAskedAgainAt: sql`now()` })
    .where(
      and(
        eq(channelIdentities.channel, input.channel),
        eq(channelIdentities.externalId, input.externalId),
        isNull(channelIdentities.ageAskedAgainAt),
        ne(channelIdentities.ageStatus, "minor")
      )
    )
    .returning({ userId: channelIdentities.userId });
  return rows.length > 0;
}

/** True for whichever caller gets to ask. */
export async function claimAgeQuestion<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly channel: string; readonly externalId: string }
) {
  const claimed = await database
    .update(channelIdentities)
    .set({ ageAskedAt: sql`now()` })
    .where(
      and(
        eq(channelIdentities.channel, input.channel),
        eq(channelIdentities.externalId, input.externalId),
        isNull(channelIdentities.ageAskedAt),
        ne(channelIdentities.ageStatus, "minor"),
        or(
          eq(channelIdentities.ageStatus, "unknown"),
          isNotNull(channelIdentities.ageAskedAgainAt)
        )
      )
    )
    .returning({ userId: channelIdentities.userId });
  return claimed.length > 0;
}

/** True for whichever caller gets to tell them of another way to reach us. */
export async function claimSecondChannelOffer<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly channel: string; readonly externalId: string }
) {
  const claimed = await database
    .update(channelIdentities)
    .set({ secondChannelOfferedAt: sql`now()` })
    .where(
      and(
        eq(channelIdentities.channel, input.channel),
        eq(channelIdentities.externalId, input.externalId),
        isNull(channelIdentities.secondChannelOfferedAt),
        isNull(channelIdentities.secondChannel)
      )
    )
    .returning({ userId: channelIdentities.userId });
  return claimed.length > 0;
}

/**
 * Another way to reach someone, from a number we have proved. Each identity with that number on
 * another channel points at the other, which is a route and not a joined account: V10 still
 * holds, and neither sees the other's memory. Where nobody else has the number, the number
 * itself is a route on the channel named, and nothing is sent there until they write.
 */
export async function noteSecondChannel<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly channel: string;
    readonly externalId: string;
    readonly phoneE164: string;
    /** Where this number can be reached with nobody else on record. */
    readonly byNumber?: string | undefined;
  }
) {
  const others = await database
    .select({
      channel: channelIdentities.channel,
      externalId: channelIdentities.externalId,
    })
    .from(channelIdentities)
    .where(
      and(
        eq(channelIdentities.phoneE164, input.phoneE164),
        ne(channelIdentities.channel, input.channel)
      )
    )
    .limit(1);
  const [other] = others;
  const route = other?.channel ?? input.byNumber;
  if (!route) return undefined;
  await database
    .update(channelIdentities)
    .set({ secondChannel: route })
    .where(
      and(
        eq(channelIdentities.channel, input.channel),
        eq(channelIdentities.externalId, input.externalId)
      )
    );
  if (other) {
    await database
      .update(channelIdentities)
      .set({ secondChannel: input.channel })
      .where(
        and(
          eq(channelIdentities.channel, other.channel),
          eq(channelIdentities.externalId, other.externalId)
        )
      );
  }
  return route;
}
