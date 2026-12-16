/**
 * What a send has to know about a conversation, carried on the conversation itself. Any
 * replica can send with no shared state, and the 24-hour window travels with the thread:
 * each inbound message writes a new hint, and the channel stores the newest one.
 */
import { z } from "zod";
import type { JsonObject } from "@core/control-plane/types";
import type { ConversationRef } from "@core/ports/channel";
import { isBsuid, isPhoneDigits } from "./lanes";
import type { LaneRecipient } from "./lanes";

/** Meta's customer service window: it opens and resets on each message from the user. */
export const serviceWindowMs = 24 * 60 * 60 * 1000;

const hintSchema = z.strictObject({
  /** A typing signal has to name the message it answers. */
  lastInboundId: z.string().min(1),
  /** When the person sent it, by Meta's clock. Epoch ms. */
  lastInboundAt: z.number().int().positive(),
  phoneSignal: z.string().min(1).optional(),
});
export type ConversationHint = z.infer<typeof hintSchema>;

export function writeHint(hint: ConversationHint) {
  return JSON.stringify(hint);
}

/** Undefined means nothing is known, and a closed window is what that comes to. */
export function readHint(conversation: ConversationRef) {
  if (!conversation.deliveryHint) return undefined;
  try {
    const parsed = hintSchema.safeParse(JSON.parse(conversation.deliveryHint));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

export function windowClosesAt(hint: ConversationHint) {
  return hint.lastInboundAt + serviceWindowMs;
}

export function windowIsOpen(hint: ConversationHint | undefined, now: number) {
  return hint !== undefined && now < windowClosesAt(hint);
}

export function recipientOf(conversation: ConversationRef): LaneRecipient {
  return {
    id: conversation.conversationId,
    phoneSignal: readHint(conversation)?.phoneSignal,
  };
}

/**
 * Where a message goes. A BSUID goes in `recipient` and a number in `to`, and Meta lets
 * the number win when both are set, so a thread keyed on a BSUID never sends one.
 */
export function addressFields(id: string): JsonObject | undefined {
  if (isBsuid(id)) return { recipient: id };
  const digits = id.startsWith("+") ? id.slice(1) : id;
  return isPhoneDigits(digits) ? { to: `+${digits}` } : undefined;
}
