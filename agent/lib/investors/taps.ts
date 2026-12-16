/**
 * A tap on the investor desk's cards (8G). [Pass kindly n], [Ask for a call n] and [Log n] under a
 * deck, and [Draft the nudges] under a portfolio chase, each go on as what the button says in full,
 * because each needs a model and their voice; the yes to anything that leaves is still asked after.
 * Only the card's own person can act on it, and only on a deck still open.
 */
import { tapWords } from "@core/turn/inbound-body";
import type { ChannelDoor } from "@compose/door";
import type { ChannelEvent } from "@core/ports/channel";
import { deckAtRow, readDeckKey } from "@core/investors/decks";
import { db } from "@db";
import { findChannelIdentity } from "@db/services/messaging";
import { conversationIdFor } from "@db/services/tasks";
import {
  chaseByTag,
  dealFlowRunByTag,
  decksOfRun,
  deckRowOf,
  readThesis,
} from "@db/services/investors";

type ChoiceEvent = Extract<ChannelEvent, { readonly type: "choice.in" }>;

export async function passInvestorTap(input: {
  readonly door: ChannelDoor;
  readonly event: ChoiceEvent;
}): Promise<"handled" | { readonly words: string } | undefined> {
  const { event } = input;
  const key = readDeckKey(event.optionId);
  if (!key) return undefined;
  const channel = event.conversation.channel;
  const conversationId = await conversationIdFor(db, {
    channel,
    providerConversationId: event.conversation.conversationId,
  });
  if (!conversationId) return "handled";
  const identity = await findChannelIdentity(db, channel, event.senderId);
  if (!identity) return "handled";
  if (key.action === "nudge") {
    const chase = await chaseByTag(conversationId, key.tag);
    if (chase?.userId !== identity.userId) return "handled";
    return {
      words: `Draft the nudges for the companies on my ${chase.month} portfolio card that haven't sent their update.`,
    };
  }
  const run = await dealFlowRunByTag(conversationId, key.tag);
  if (run?.userId !== identity.userId) return "handled";
  const thesis = await readThesis(run.userId);
  if (!thesis) return "handled";
  const deck = deckAtRow(
    (await decksOfRun(run.id)).map(deckRowOf),
    thesis.criteria,
    key.row
  );
  if (!deck?.facts || deck.outcome !== undefined) return "handled";
  const company = deck.facts.company;
  switch (key.action) {
    // What a deck says of itself is the sender's words, on a note line of its own (A2B8).
    case "pass":
      return {
        words: tapWords(
          `Pass kindly on deck ${String(key.row)} on my deal flow card.`,
          "deal flow card",
          [company]
        ),
      };
    case "call":
      return {
        words: tapWords(
          `Ask for a call about deck ${String(key.row)} on my deal flow card.`,
          "deal flow card",
          [company]
        ),
      };
    default:
      return {
        words: tapWords(
          `Log deck ${String(key.row)} on my deal flow card in my CRM as a deal.`,
          "deal flow card",
          [company, deck.facts.oneLine]
        ),
      };
  }
}
