/**
 * "Forget my bookings" from a forget (C2-4, decision CRT4): the booking and appointment ledgers,
 * whole, only where both the forget's terms and the person's own words in this request name them,
 * and never under a legal hold. Nothing named, nothing reached: a forget of words leaves a record
 * of a yes, as it always has (TAT3, R2X6).
 */
import { ledgersNamed } from "@core/bookings/forgetting";
import type { LedgersNamed } from "@core/bookings/forgetting";
import { ownWordsOfBody } from "@core/turn/inbound-body";
import { db } from "@db";
import { forgetBookingLedgers } from "@db/services/booking-forget";
import { bodiesOfTurn } from "@db/services/messaging";
import type { TurnAttributes } from "@agent/lib/messaging/attributes";
import { logFailure } from "@agent/lib/messaging/trace";

/**
 * Which ledgers this request names, read before anything is forgotten: the forget takes the
 * words out of this request's own message too.
 */
export async function ledgersTheyNamed(
  turn: TurnAttributes | undefined,
  about: readonly string[]
): Promise<LedgersNamed | undefined> {
  if (turn === undefined) return undefined;
  try {
    const bodies = await bodiesOfTurn(db, turn.turnKey);
    const named = ledgersNamed({
      about,
      ownWords: bodies.map(ownWordsOfBody).join("\n"),
    });
    return named.bookings || named.appointments || named.orders
      ? named
      : undefined;
  } catch (cause) {
    logFailure("forget bookings", cause);
    return undefined;
  }
}

/** The ledgers they named, gone with their reminders; nothing under a legal hold. */
export async function forgetLedgersTheyNamed(input: {
  readonly named: LedgersNamed | undefined;
  readonly userId: string | undefined;
  readonly workspaceId: string;
  readonly held: boolean;
}) {
  const { named, userId } = input;
  if (named === undefined || userId === undefined || input.held) {
    return undefined;
  }
  return forgetBookingLedgers(db, {
    userId,
    workspaceId: input.workspaceId,
    named,
  }).catch((cause: unknown) => {
    logFailure("forget bookings", cause);
    return undefined;
  });
}
