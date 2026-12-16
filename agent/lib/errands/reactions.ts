/**
 * A thumbs-up on a message that offers something is a yes to that offer (decision ER6, chat-native
 * rule 3: words, a button and a reaction). The reaction becomes the 👍 it is, as a message of
 * theirs linked to that very offer, so the offer reader takes it up as it takes a typed yes: in code
 * for a pick or a restart, and through the model for what only a model can do. Only from the person
 * the offer is for, proven, while it stands; anything else is left to the reaction as a signal.
 */
import type { ChannelDoor } from "@compose/door";
import { productionComposition } from "@compose/production";
import { inboundRef } from "@core/errands/model";
import type { ChannelEvent, InboundMessage } from "@core/ports/channel";
import { senderIsProven } from "@core/turn/entry";
import { db } from "@db";
import { linkMessage, outboundKeyOf } from "@db/services/errands";
import { findChannelIdentity } from "@db/services/messaging";
import { offerOnMessage } from "@db/services/offers";
import { conversationIdFor } from "@db/services/tasks";
import { senderMayAnswer } from "../channel-signals";
import { subjectHash } from "../messaging/subject";
import { logFailure } from "../messaging/trace";

type ReactionEvent = Extract<ChannelEvent, { readonly type: "reaction.in" }>;

/** What reads as yes on a message, and nothing else. */
const yesMarks = ["👍", "👌", "✅", "🆗"];

/** The reaction as their yes to the offer it is on, or nothing. Never throws. */
export async function reactionTakesOffer(input: {
  readonly door: ChannelDoor;
  readonly event: ReactionEvent;
}): Promise<InboundMessage | undefined> {
  const { door, event } = input;
  if (
    event.op !== "add" ||
    !yesMarks.some((mark) => event.emoji.startsWith(mark))
  ) {
    return undefined;
  }
  if (event.transport === undefined) return undefined;
  try {
    const channel = event.conversation.channel;
    const conversationId = await conversationIdFor(db, {
      channel,
      providerConversationId: event.conversation.conversationId,
    });
    if (!conversationId) return undefined;
    const target = await outboundKeyOf(db, {
      conversationId,
      providerMessageId: event.message.messageId,
    });
    if (!target) return undefined;
    const offer = await offerOnMessage(db, {
      conversationId,
      messageKey: target.key,
      turnKey: target.turnKey,
      now: Date.now(),
    });
    if (!offer) return undefined;
    const identity = await findChannelIdentity(db, channel, event.senderId);
    if (!identity || identity.userId !== offer.userId) return undefined;
    const { plane } = await productionComposition.source.effective();
    if (
      !senderIsProven(plane, {
        channel,
        transport: event.transport,
        verifiedPhone: identity.phoneE164 ?? undefined,
      })
    ) {
      return undefined;
    }
    const subject = subjectHash(channel, event.senderId);
    if (!(await senderMayAnswer(door, offer.market, channel, subject))) {
      return undefined;
    }
    const eventId = `reaction-yes:${event.eventId}`;
    await linkMessage(db, {
      conversationId,
      ref: inboundRef(channel, eventId),
      offerId: offer.id,
      errandId: offer.errandId ?? undefined,
      role: "tap",
      now: Date.now(),
    });
    return {
      type: "message.in",
      conversation: event.conversation,
      eventId,
      occurredAt: event.occurredAt,
      message: event.message,
      senderId: event.senderId,
      transport: event.transport,
      text: "👍",
      attachments: [],
    };
  } catch (cause) {
    logFailure("reaction offer", cause);
    return undefined;
  }
}
