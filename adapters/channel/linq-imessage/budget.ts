/**
 * How much we may say. Linq enforces 30 messages in 60 seconds per pair of numbers, and
 * asks for about one inbound for every two outbound, because a line that talks into
 * silence is what Apple's filters punish.
 */
import type { ConversationActivity } from "@core/ports/channel";

const pairLimit = { messages: 30, windowMs: 60_000 } as const;

/** Chats kept in memory at once. An old one aged out only costs a read. */
const maxTrackedChats = 5000;

/**
 * Sends per chat on this process. Each replica counts for itself, and Linq's own 429 is
 * what stops replicas that add up to too many, so this is a courtesy and not the limit.
 */
export class PairWindow {
  readonly #sent = new Map<string, number[]>();

  /** Undefined when a send may go now, or how long until one may. */
  waitMs(chatId: string, now: number) {
    const recent = (this.#sent.get(chatId) ?? []).filter(
      (at) => now - at < pairLimit.windowMs
    );
    if (recent.length < pairLimit.messages) return undefined;
    return (recent[0] ?? now) + pairLimit.windowMs - now;
  }

  record(chatId: string, now: number) {
    const recent = (this.#sent.get(chatId) ?? []).filter(
      (at) => now - at < pairLimit.windowMs
    );
    recent.push(now);
    this.#sent.delete(chatId);
    this.#sent.set(chatId, recent);
    if (this.#sent.size > maxTrackedChats) {
      const oldest = this.#sent.keys().next().value;
      if (oldest !== undefined) this.#sent.delete(oldest);
    }
  }
}

/** A new conversation has said little yet, and a reply to it is not a streak. */
const reciprocitySlack = 4;

/**
 * Messages left before this conversation passes one inbound for every two outbound.
 * Rows are counted as messages, so a reply in several bubbles counts as one here and
 * this errs towards saying more: it is guidance, and a person who asked gets an answer.
 */
export function outboundLeft(activity: ConversationActivity) {
  const allowed = 2 * activity.inboundLastDay + reciprocitySlack;
  return Math.max(0, allowed - activity.outboundLastDay);
}

/** A space in front of the next bubble, longer for a longer one, as if it were typed. */
export function gapBeforeBubbleMs(text: string) {
  return Math.min(2000, 800 + text.length * 12);
}

/** A link follows what introduced it as one thought. */
export const gapBeforeLinkMs = 400;
