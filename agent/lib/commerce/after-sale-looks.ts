/**
 * The looks that pace themselves (field round 2, C3; PU-9; decision AST4): every followed order
 * whose next look is due is looked at once, a parcel by the courier chain and a refund by their
 * mail and the store, and each look sets the next by where the order stands (`paced`). A parcel
 * line goes only when the courier's own reading moved; a refund line when it landed or is late,
 * with no offer in it. A refund that landed has no next look, so its chase stops by itself. Each
 * line goes to the chat the follow was asked in, as a report they asked for, but never in their
 * quiet hours: we chose the look's time, they did not (F2Y3). Never throws.
 */
import { createHash } from "node:crypto";
import { followedOrders as pacing } from "@config/settings";
import { lookDue } from "@core/commerce/after-sale/desk";
import { channelIdSchema } from "@core/control-plane/types";
import { db } from "@db";
import { peopleWithLooksDue, postponeLooks } from "@db/services/after-sale";
import { readConversationForProactive } from "@db/services/proactive";
import { mayLookFor, reachPerson } from "../messaging/proactive";
import { subjectHash } from "../messaging/subject";
import { logFailure } from "../messaging/trace";
import { mayRunFor } from "../rights/may-run";
import { onAfterSaleDesk } from "./after-sale";

const lookMs = 30_000;

/** One run of the schedule: everyone with a look due, up to the batch. */
export async function sweepFollowedOrders(now = Date.now()) {
  let sent = 0;
  try {
    const people = await peopleWithLooksDue(db, {
      at: new Date(now),
      most: pacing.looksPerRun,
    });
    /* oxlint-disable eslint/no-await-in-loop -- One person at a time, each on their own account. */
    for (const person of people) {
      // Their account paused (F51), or a pause nobody could read: no parcel or refund look, and
      // the looks wait a little and go on once they resume (SAF42).
      const standing = await mayRunFor([person.userId], now);
      if (!standing.runs) {
        await postponeLooks(db, {
          userId: person.userId,
          until: new Date(standing.until),
        }).catch((cause: unknown) => {
          logFailure("followed order postpone", cause);
        });
        continue;
      }
      const chat =
        person.conversationId === null
          ? undefined
          : await readConversationForProactive(db, person.conversationId);
      const channel = channelIdSchema.safeParse(chat?.channel);
      const correlationHash =
        chat && channel.success
          ? subjectHash(channel.data, chat.externalId)
          : undefined;
      // Paced by us, not at a time they named: their quiet hours hold every look of theirs, with
      // nothing read, and a stop holds it for days (F2Y3).
      if (chat && person.conversationId !== null) {
        const may = await mayLookFor(person.conversationId).catch(
          (cause: unknown) => {
            logFailure("followed order reach", cause);
            return undefined;
          }
        );
        if (may?.action !== "send") {
          const until =
            may?.action === "hold"
              ? may.until
              : now + pacing.lookCeilingMinutes * 60_000;
          await postponeLooks(db, {
            userId: person.userId,
            until: new Date(until),
          }).catch((cause: unknown) => {
            logFailure("followed order postpone", cause);
          });
          continue;
        }
      }
      const looked = await onAfterSaleDesk(
        {
          userId: person.userId,
          market: person.market,
          ctl: () => ({
            market: person.market,
            signal: AbortSignal.timeout(lookMs),
            correlationHash,
            consumer: "orders",
          }),
        },
        (world) => lookDue(world, pacing.looksPerRun)
      ).catch((cause: unknown) => {
        logFailure("followed order look", cause);
        return undefined;
      });
      if (!looked || !chat || person.conversationId === null) continue;
      for (const text of looked.say) {
        const reached = await reachPerson({
          kind: "report",
          conversationId: person.conversationId,
          key: `after-sale:${createHash("sha256").update(`${person.userId}\n${text}`).digest("hex").slice(0, 24)}`,
          text,
          askedForThisTime: true,
        }).catch((cause: unknown) => {
          logFailure("followed order line", cause);
          return undefined;
        });
        if (
          reached !== undefined &&
          "outcome" in reached &&
          reached.outcome === "sent"
        ) {
          sent += 1;
        }
      }
    }
    /* oxlint-enable eslint/no-await-in-loop */
  } catch (cause) {
    logFailure("followed orders sweep", cause);
  }
  return { sent };
}
