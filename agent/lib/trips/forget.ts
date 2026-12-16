/**
 * "Forget X" reaches a trip that names it (decision TR10, master plan rule 8): the trip goes whole,
 * its receipts with it (their pictures are made files, which end with it whatever they are titled,
 * cold audit 142), and its pinned itinerary is unpinned and changed to say it was forgotten, so nothing of it
 * stays at the top of their chat or in a group it was pinned in. A message too old to change stays
 * as the channel keeps it, which the forget line already says (BD10).
 */
import { productionComposition } from "@compose/production";
import { channelIdSchema } from "@core/control-plane/types";
import { db } from "@db";
import { markLivingGone, readLiving } from "@db/services/living";
import { groupById } from "@db/services/groups";
import { readConversationForProactive } from "@db/services/proactive";
import { forgetInTrips } from "@db/services/trips";
import { ctlFor, roomOf } from "../groups/room";
import { logFailure } from "../messaging/trace";

const forgottenText = "Forgotten.";

/** The group's copy says it was forgotten and comes down, where the agent may pin there. */
async function forgetInGroup(trip: {
  readonly id: string;
  readonly groupId: string | null;
  readonly groupMessageId: string | null;
}) {
  if (trip.groupId === null || trip.groupMessageId === null) return;
  const group = await groupById(db, trip.groupId).catch(() => undefined);
  if (!group) return;
  const message = {
    conversation: roomOf(group),
    messageId: trip.groupMessageId,
  };
  const channel = productionComposition.stackFor(group.market).channel;
  await channel
    .edit(message, forgottenText, ctlFor(group), { buttons: [] })
    .catch(() => undefined);
  await channel.unpin?.(message, ctlFor(group)).catch(() => undefined);
}

export async function forgetTripsAbout(input: {
  readonly userId: string;
  readonly terms: readonly string[];
}) {
  const gone = await forgetInTrips(db, input);
  /* oxlint-disable eslint/no-await-in-loop -- A trip or two, one after another. */
  for (const trip of gone) {
    await forgetInGroup(trip);
    try {
      const living = await readLiving(db, {
        conversationId: trip.conversationId,
        kind: "trip",
        subjectId: trip.id,
      });
      const chat = await readConversationForProactive(db, trip.conversationId);
      const channel = channelIdSchema.safeParse(chat?.channel);
      if (
        !living ||
        !chat ||
        !channel.success ||
        living.providerMessageId === null
      ) {
        if (living) await markLivingGone(db, living.id, Date.now());
        continue;
      }
      const stack = productionComposition.stackFor(chat.market);
      const ctl = { market: chat.market, signal: AbortSignal.timeout(15_000) };
      const message = {
        conversation: {
          channel: channel.data,
          conversationId: chat.providerConversationId,
          deliveryHint: chat.deliveryHint ?? undefined,
        },
        messageId: living.providerMessageId,
      };
      await stack.channel
        .edit(message, forgottenText, ctl, { buttons: [] })
        .catch(() => undefined);
      await stack.channel.unpin?.(message, ctl).catch(() => undefined);
      await markLivingGone(db, living.id, Date.now());
    } catch (cause) {
      logFailure("forget trip", cause);
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return gone.length;
}
