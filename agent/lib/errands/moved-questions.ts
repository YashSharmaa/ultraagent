/**
 * A chain handed over to another chat asks its open questions there too (decision PO4). XD2 moved
 * a chain's row, journal, grants, legs and watches, and left a question it had already asked
 * answerable only where it was asked: someone who said "move #3 to iMessage" and answered on
 * iMessage found nothing there to answer. Each question still open is asked again in the chat it
 * went to, as a twin of the first, bound to the same chain and step and to the first by its id: a
 * yes or a no to either is the answer to both (`settleOfferTwins` in `chain-events.ts`), so the
 * conductor, which reads the first, carries on whichever chat it came from. The first stays
 * answerable where it was asked, as XD2 keeps it. Only "move #n to …" asks again; nothing else does.
 */
import { productionComposition } from "@compose/production";
import { offerAnswerKey } from "@core/errands/model";
import { db } from "@db";
import { proactiveKeyPrefix } from "@db/services/proactive";
import {
  closeOffer,
  keepOffer,
  openOffersOfChain,
  openTwinsOf,
} from "@db/services/offers";
import { reachPerson } from "../messaging/proactive";
import { logFailure, traceMetric } from "../messaging/trace";

/** Asks each of the chain's open questions again in the chat it moved to. Never throws. */
export async function reaskMovedChainQuestions(input: {
  readonly chainId: string;
  /** The chat it went to, which its row already names. */
  readonly conversationId: string;
}) {
  try {
    const now = Date.now();
    const open = await openOffersOfChain(db, { chainId: input.chainId, now });
    if (open.length === 0) return 0;
    const { plane } = await productionComposition.source.effective();
    const copy = plane.copy.errands;
    let asked = 0;
    /* oxlint-disable eslint/no-await-in-loop -- A chain has a few questions open at most, each once by its key. */
    for (const first of open) {
      // A twin left in a chat the chain has since left goes; one already here stays, asked once.
      const twins = await openTwinsOf(db, first.id);
      for (const left of twins.filter(
        ({ conversationId }) => conversationId !== input.conversationId
      )) {
        await closeOffer(db, { offerId: left.id, state: "withdrawn", now });
      }
      if (
        first.conversationId === input.conversationId ||
        twins.some(
          ({ conversationId }) => conversationId === input.conversationId
        )
      ) {
        continue;
      }
      const key = `chain:${input.chainId}:moved:${first.id}:${input.conversationId}`;
      const twin = await keepOffer(db, {
        conversationId: input.conversationId,
        userId: first.userId,
        market: first.market,
        channel: first.channel,
        errandId: first.errandId ?? undefined,
        source: first.source,
        action: first.action,
        label: first.label,
        line: first.line,
        slots: { ...first.slots, twin: first.id },
        messageKey: `${proactiveKeyPrefix}${key}`,
        standsMs: Math.max(60_000, first.expiresAt.getTime() - now),
        now,
      });
      const reached = await reachPerson({
        kind: "report",
        conversationId: input.conversationId,
        key,
        text: first.line,
        // They moved it here a moment ago, so its question is theirs to answer now.
        askedForThisTime: true,
        requestedAt: first.createdAt.getTime(),
        dueAt: now,
        buttons: [
          [
            {
              kind: "callback",
              label: copy.buttonYes,
              value: offerAnswerKey(twin.id, "y"),
            },
            {
              kind: "callback",
              label: copy.buttonNo,
              value: offerAnswerKey(twin.id, "n"),
            },
          ],
        ],
        whole: true,
      });
      if ("outcome" in reached && reached.outcome === "sent") asked += 1;
      // A twin is an offer kept as a row, as any is (ER6).
      traceMetric("offer.kept", 1, {
        market: first.market,
        kind: first.source,
        id: first.action,
      });
    }
    /* oxlint-enable eslint/no-await-in-loop */
    return asked;
  } catch (cause) {
    logFailure("chain moved question", cause);
    return 0;
  }
}
