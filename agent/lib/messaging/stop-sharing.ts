/**
 * A page made in a group goes to the room with a share link of its own, and the owner can stop that
 * link from their own chat (decision BD11, PR7's limit, wave 6's leftover 8): one line there says it
 * was shared, with [Stop sharing] under it. Only they can tap it, since a tap in a group is never
 * read, and only for a page made for them.
 */
import { productionComposition } from "@compose/production";
import type { ChannelDoor } from "@compose/door";
import type { ChannelEvent, ConversationRef } from "@core/ports/channel";
import { db } from "@db";
import { unshareGroupPage } from "@db/services/board";
import { findIdentityForConversation } from "@db/services/messaging";
import { claimDoorEvent } from "@db/services/onboarding";
import { conversationIdFor } from "@db/services/tasks";
import type { TurnAttributes } from "./attributes";
import { provenOwnerOf } from "./board";
import { sendOwed } from "./delivery";
import { subjectHash } from "./subject";
import { logFailure } from "./trace";

type ChoiceEvent = Extract<ChannelEvent, { readonly type: "choice.in" }>;

const stopTap = /^s:(?<page>[0-9a-f-]{36})$/u;

/**
 * Tell the owner, in their own chat, that a page went to the group with a link, with the button that
 * stops it. Where they have no chat of their own here, nothing goes: the link still ends with the page.
 */
export async function offerStopSharing(input: {
  readonly turn: TurnAttributes;
  readonly userId: string;
  readonly pageId: string;
  readonly title: string;
}) {
  const { turn } = input;
  try {
    const identity = await findIdentityForConversation(
      db,
      turn.channel,
      input.userId
    );
    if (!identity) return;
    // A private chat's id is the person's own, on the one channel that has groups (Telegram).
    const conversation: ConversationRef = {
      channel: turn.channel,
      conversationId: identity.externalId,
    };
    const conversationId = await conversationIdFor(db, {
      channel: turn.channel,
      providerConversationId: identity.externalId,
    });
    if (!conversationId || conversationId === turn.conversationId) return;
    const { plane } = await productionComposition.source.effective();
    const copy = plane.copy.touches;
    const text = copy.sharedInGroup.replaceAll("{{title}}", input.title);
    await sendOwed({
      conversationId,
      conversation,
      market: turn.market,
      subjectHash: subjectHash(turn.channel, identity.externalId),
      key: `stop-sharing:${input.pageId}`,
      body: text,
      bubbles: [text],
      buttons: [
        [
          {
            kind: "callback",
            label: copy.stopSharing,
            value: `s:${input.pageId}`,
          },
        ],
      ],
    });
  } catch (cause) {
    logFailure("stop sharing offer", cause);
  }
}

/** [Stop sharing], tapped by the person the page was made for, in their own chat. */
export async function passStopSharingTap(input: {
  readonly door: ChannelDoor;
  readonly event: ChoiceEvent;
}): Promise<"handled" | "not_ours"> {
  const pageId = stopTap.exec(input.event.optionId)?.groups?.page;
  if (pageId === undefined) return "not_ours";
  const owner = await provenOwnerOf(input.door, input.event);
  if (!owner) return "not_ours";
  const channel = input.event.conversation.channel;
  if (!(await claimDoorEvent(db, channel, input.event.eventId))) {
    return "handled";
  }
  const stopped = await unshareGroupPage(db, {
    id: pageId,
    userId: owner.userId,
  });
  const { plane } = await productionComposition.source.effective();
  const words = stopped
    ? plane.copy.touches.sharingStopped
    : plane.copy.touches.sharingAlreadyStopped;
  await sendOwed({
    conversationId: owner.conversationId,
    conversation: input.event.conversation,
    market: owner.market,
    subjectHash: owner.subjectHash,
    key: `stop-sharing-tap:${input.event.eventId}`,
    body: words,
    bubbles: [words],
  });
  return "handled";
}
