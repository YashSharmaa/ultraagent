/**
 * The warmth hold's two times (decision EQ19), read across everything that is this person: their
 * account and any with the same verified number, as one opt-out is (decision V10). Every function
 * takes its database handle. What starts a hold, how long it runs and what it holds back are
 * `core/proactive/holds.ts`.
 */
import {
  and,
  eq,
  exists,
  gte,
  inArray,
  isNotNull,
  isNull,
  like,
  lt,
  lte,
  max,
  or,
  sql,
} from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import {
  warmthHeldUntilFrom,
  warmthHoldMs,
  warmthHoldOf,
} from "@core/proactive/holds";
import type { WarmthHold } from "@core/proactive/holds";
import {
  channelIdentities,
  conversationMessages,
  conversations,
} from "../schema/messaging";
import type { MessagingDatabase } from "./messaging";

/** Their account, and every other with a number one of theirs carries. */
async function accountsOfPerson<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, userId: string) {
  const theirNumbers = database
    .select({ phone: channelIdentities.phoneE164 })
    .from(channelIdentities)
    .where(
      and(
        eq(channelIdentities.userId, userId),
        isNotNull(channelIdentities.phoneE164)
      )
    );
  const rows = await database
    .selectDistinct({ userId: channelIdentities.userId })
    .from(channelIdentities)
    .where(
      or(
        eq(channelIdentities.userId, userId),
        inArray(channelIdentities.phoneE164, theirNumbers)
      )
    );
  return [...new Set([userId, ...rows.map((row) => row.userId)])];
}

/**
 * When a referral last went to any of these accounts, in any conversation of theirs, from the
 * referral's own message (keyed `<turn>:crisis` in `agent/lib/messaging/crisis.ts`, clear or
 * gentle alike). Only the hold's window is read. Epoch ms, or undefined when there was none.
 */
export async function lastReferralAcross<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly userIds: readonly string[]; readonly now: number }
) {
  if (input.userIds.length === 0) return undefined;
  const [row] = await database
    .select({ at: max(conversationMessages.createdAt) })
    .from(conversationMessages)
    .innerJoin(
      conversations,
      eq(conversations.id, conversationMessages.conversationId)
    )
    .where(
      and(
        inArray(conversations.userId, [...input.userIds]),
        eq(conversationMessages.direction, "out"),
        like(conversationMessages.idempotencyKey, "%:crisis"),
        gte(conversationMessages.createdAt, new Date(input.now - warmthHoldMs))
      )
    );
  return row?.at?.getTime();
}

/**
 * Whether unasked warmth waits for this person now (EQ19), and until when: seven days after the
 * newest referral in any conversation of theirs, or until what a grave turn set. A read that
 * fails is a hold (`unread`), because nobody misses a line they never expected and a cheerful
 * one in the week after a loss is the worst there is.
 */
export async function warmthHeldFor<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly userId: string; readonly now: number }
): Promise<WarmthHold & { readonly unread?: true | undefined }> {
  try {
    const userIds = await accountsOfPerson(database, input.userId);
    const [[row], lastReferralAt] = await Promise.all([
      database
        .select({ until: max(channelIdentities.warmthHeldUntil) })
        .from(channelIdentities)
        .where(inArray(channelIdentities.userId, userIds)),
      lastReferralAcross(database, { userIds, now: input.now }),
    ]);
    return warmthHoldOf({
      lastReferralAt,
      heldUntil: row?.until?.getTime(),
      now: input.now,
    });
  } catch {
    return { held: true, unread: true };
  }
}

/**
 * Grave news in their own life: unasked warmth waits seven days from now, on every way of reaching
 * them. A hold already running longer is left as it is. Its end, epoch ms.
 */
export async function holdWarmth<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly userId: string;
    readonly now: number;
    /**
     * Where the reading came from, so forgetting that conversation takes the hold (270). Required:
     * a hold that named none would outlive a forget of its chat, since NULL matches none (S3).
     */
    readonly conversationId: string;
  }
) {
  const until = warmthHeldUntilFrom(input.now);
  const at = new Date(until).toISOString();
  await database
    .update(channelIdentities)
    .set({
      // GREATEST skips a null, so an empty one takes this and a longer one stays.
      warmthHeldUntil: sql`GREATEST(${channelIdentities.warmthHeldUntil}, ${at}::timestamptz)`,
      // The newest reading's conversation goes with the hold it set.
      warmthHeldFrom: sql`CASE WHEN ${channelIdentities.warmthHeldUntil} IS NULL OR ${channelIdentities.warmthHeldUntil} <= ${at}::timestamptz THEN ${input.conversationId}::uuid ELSE ${channelIdentities.warmthHeldFrom} END`,
    })
    .where(eq(channelIdentities.userId, input.userId));
  return until;
}

/**
 * Their hold gone now, on every way of reaching them, when the reading that set it is among what
 * they forgot: a forget of the conversation the reading came from takes it with it, as /trust
 * says, and a forget of any other stretch leaves it (finding 270). The newest reading was
 * `warmthHoldMs` before the hold's end, so it is in the stretch when it is at or after `from`, and
 * in the conversation forgotten when that conversation is named on it. How many identities it was
 * on.
 *
 * `warmth_held_from` NULL is a hold set before that column existed (0071), whose chat was not
 * written. A forget of every chat from `from` takes it. A forget of one conversation takes it when
 * that conversation holds a message from the half hour before its reading (its end less
 * `warmthHoldMs`), the time the grave turn or the referral that set it was in, so a forget of the
 * chat it came from takes it as /trust says (B2V20). A forget of a chat that said nothing then
 * leaves it, since its reading came from another chat (S3): no hold is cleared early by an
 * unrelated forget. Where two chats both spoke in that half hour, a forget of either takes it.
 * The caller reads this before the forgotten messages go. Every caller of `holdWarmth` names the
 * conversation (`crisis.ts`, and `eq.ts` from the turn), so no hold written now reads as one of
 * these, and the last of them passes on its own seven days after 0071.
 */
/**
 * How long before a hold's reading the turn that set it can have been: a grave turn's later half
 * lands after its reply, and a referral is read as it goes (B2V20).
 */
const readingWindowMs = 30 * 60_000;
/** The database's clock and the app's, read a moment apart. */
const clockSlackMs = 60_000;

export async function clearWarmthHold<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly userId: string;
    readonly from: Date;
    /** The one conversation forgotten; left out, every chat of theirs from `from`. */
    readonly conversationId?: string | undefined;
  }
) {
  const readFrom = new Date(input.from.getTime() + warmthHoldMs);
  const cleared = await database
    .update(channelIdentities)
    .set({ warmthHeldUntil: null, warmthHeldFrom: null })
    .where(
      and(
        eq(channelIdentities.userId, input.userId),
        isNotNull(channelIdentities.warmthHeldUntil),
        gte(channelIdentities.warmthHeldUntil, readFrom),
        input.conversationId === undefined
          ? undefined
          : or(
              eq(channelIdentities.warmthHeldFrom, input.conversationId),
              and(
                isNull(channelIdentities.warmthHeldFrom),
                exists(
                  database
                    .select({ one: sql`1` })
                    .from(conversationMessages)
                    .where(
                      and(
                        eq(
                          conversationMessages.conversationId,
                          input.conversationId
                        ),
                        gte(
                          conversationMessages.createdAt,
                          sql`${channelIdentities.warmthHeldUntil} - (${warmthHoldMs + readingWindowMs} * interval '1 millisecond')`
                        ),
                        lte(
                          conversationMessages.createdAt,
                          sql`${channelIdentities.warmthHeldUntil} - (${warmthHoldMs - clockSlackMs} * interval '1 millisecond')`
                        )
                      )
                    )
                )
              )
            )
      )
    )
    .returning({ id: channelIdentities.externalId });
  return cleared.length;
}

/** A hold that has passed says nothing to anyone, so it is not kept. How many were cleared. */
export async function clearPassedWarmthHolds<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, now: number) {
  const cleared = await database
    .update(channelIdentities)
    .set({ warmthHeldUntil: null, warmthHeldFrom: null })
    .where(
      and(
        isNotNull(channelIdentities.warmthHeldUntil),
        lt(channelIdentities.warmthHeldUntil, new Date(now))
      )
    )
    .returning({ userId: channelIdentities.userId });
  return cleared.length;
}
