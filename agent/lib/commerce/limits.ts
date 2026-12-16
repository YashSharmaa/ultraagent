/**
 * The person's own spend limits (`set_spend_limits`) against a total, read the same way for a
 * booking through a partner and a payment under a mandate (PY-7; decision WTP8), so a limit they
 * set holds whichever way the money would go. `spendStops` adds the circle cap's second yes on top
 * (CR10), so every tool that spends holds both in one call (the founders' answer F4, C3F4).
 */
import { checkLimits } from "@core/commerce/rules";
import { limitStopWords } from "@core/commerce/words";
import type { Money } from "@core/ports/booking/offers";
import { db } from "@db";
import { readSpendLimits, spentSince } from "@db/services/purchases";
import { secondYesFor, secondYesNote } from "@agent/lib/circles/approvals";
import type { buyerOf } from "@agent/lib/commerce/buyer";

const dayMs = 86_400_000;

/** The stop in words when the total passes a limit they set, or undefined when it fits. */
export async function spendLimitStop(
  userId: string,
  amount: Money,
  now = Date.now()
) {
  const limits = await readSpendLimits(db, userId);
  const limit = checkLimits(
    limits,
    {
      dayMinor: limits
        ? await spentSince(db, userId, limits.currency, new Date(now - dayMs))
        : 0,
      thirtyDayMinor: limits
        ? await spentSince(
            db,
            userId,
            limits.currency,
            new Date(now - 30 * dayMs)
          )
        : 0,
    },
    amount
  );
  return limit.ok ? undefined : limitStopWords(limit.limit);
}

export interface SpendStop {
  /** `spend_limit`: a limit of their own; `circle_cap`: a cap two people agreed waits or was declined. */
  readonly why: "spend_limit" | "circle_cap";
  /** Model-facing words, ready to return as the tool's `say` or `message`. */
  readonly say: string;
}

/**
 * Their own spend limits, then the circle cap's second yes, in that order, for a spend whose own
 * yes is already in hand and before any rail, store or desk hears of it. Undefined when both let
 * it go: no limit is passed, and no cap holds or the other person approved exactly this payee,
 * amount and currency (that approval is then spent; the binding is unchanged, ruling R9).
 *
 * Call it in `execute`, once per spend, never in an approval's `request`: a spend over a cap asks
 * the other person in their own chat.
 */
export async function spendStops(input: {
  readonly buyer: NonNullable<ReturnType<typeof buyerOf>>;
  /** Where the money goes: the store's site or the payee's name, as the question named it. */
  readonly payee: string;
  /** What it is, in a few words, as the spender was shown it. */
  readonly what: string;
  readonly amount: Money;
  /** What did not happen, in the tool's own words, said after a limit's stop: "Nothing was bought." */
  readonly nothing: string;
  readonly now?: number;
}): Promise<SpendStop | undefined> {
  const now = input.now ?? Date.now();
  const stop = await spendLimitStop(input.buyer.userId, input.amount, now);
  if (stop !== undefined) {
    return {
      why: "spend_limit",
      say: `${stop}. ${input.nothing} Tell them, and that they can change their limits.`,
    };
  }
  const second = await secondYesFor({
    userId: input.buyer.userId,
    conversationId: input.buyer.turn.conversationId,
    payee: input.payee,
    what: input.what,
    amountMinor: input.amount.amountMinor,
    currency: input.amount.currency,
    subjectHash: input.buyer.turn.subjectHash,
    market: input.buyer.turn.market,
    now,
  });
  return second.outcome === "waiting" || second.outcome === "declined"
    ? { why: "circle_cap", say: secondYesNote(second) }
    : undefined;
}
