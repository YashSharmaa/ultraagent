/**
 * Replying in someone's own chats, where a channel lets a person connect us to their account
 * (Telegram Business). A message there is between them and someone else, so none of its words
 * is read or kept: only who wrote, in which chat and when, so the person can choose the chat and
 * a reply stays inside the provider's window. A reply goes only to a chat they chose, only with
 * their yes to its exact words, and the first one says it comes from an AI assistant.
 */
import type { ChannelEvent } from "@core/ports/channel";
import type { ChannelId } from "@core/control-plane/types";
import {
  noteOnBehalfIncoming,
  readBusinessConnection,
} from "@db/services/connectors";
import { subjectHash } from "./subject";

/** How long after their last message a provider lets a reply in. Telegram's is a day. */
export const replyWindowMs = 24 * 60 * 60 * 1000;

export async function noteOnBehalfMessage(
  channel: ChannelId,
  event: Extract<ChannelEvent, { type: "onbehalf.message" }>
) {
  const connection = await readBusinessConnection(channel, event.connectionId);
  if (!connection?.enabled) return;
  // Their own messages in the chat come through too, and say nothing about the window.
  if (subjectHash(channel, event.senderId) === connection.ownerHash) return;
  await noteOnBehalfIncoming({
    channel,
    connectionId: event.connectionId,
    chatId: event.conversation.conversationId,
    ownerHash: connection.ownerHash,
    displayName: (event.senderName ?? "").slice(0, 64) || "Someone",
    at: new Date(event.occurredAt),
  });
}
