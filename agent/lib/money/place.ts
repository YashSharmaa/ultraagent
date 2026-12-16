/**
 * Where the money desk speaks and what it may do in a market (9B; decisions MO1, MO7, MO10): the
 * desk itself (`moneyDesk`); a [Pay] that opens their own UPI app, only where the money last mile is
 * on (N5, `moneyLastMile`, at `internal` or a market kept for this deployment's own runs); and a
 * subscription cancelled on its own site, only where a press that commits may be asked about there
 * (N4, `realSiteCommits`, the same way). Their chat, their clock and what their channel can show.
 */
import { productionComposition } from "@compose/production";
import { channelIdSchema } from "@core/control-plane/types";
import { ownEntry } from "@core/control-plane/decide";
import { seedPiece } from "@core/control-plane/registry/pieces";
import type { SeedEntry } from "@core/control-plane/registry/pieces";
import type { ConversationRef } from "@core/ports/channel";
import { personZone } from "@core/turn/timezone/person";
import { db } from "@db";
import { moneyDeskOf } from "@db/services/money";
import { readConversationForProactive } from "@db/services/proactive";

async function entryOf(market: string) {
  const { plane } = await productionComposition.source.effective();
  return { plane, entry: ownEntry(plane.markets, market) };
}

/** Whether the desk runs in this market. */
export async function moneyDeskOn(market: string) {
  const { entry } = await entryOf(market);
  return entry?.features.moneyDesk === true;
}

/**
 * What a code job they start is told while their money desk is on, in fixed words, a seed's
 * (registry batch 7b, decision PRG239), a blank line after what the model assigned: a bank
 * statement's subscriptions go on it, through the bank skill and `keep_money_items`, which keeps
 * only the lines that hold against the statement (MO10, XI5).
 */
export function moneyDeskPiece(): SeedEntry {
  return { seed: seedPiece("message/job.money-desk"), joined: "\n\n" };
}

/**
 * The money desk's line for a code job they start, where their desk is on. Undefined where the
 * desk is off, here or for them, so nothing of the desk reaches a job then.
 */
export async function moneyDeskLineFor(userId: string, market: string) {
  if (!(await moneyDeskOn(market))) return undefined;
  const desk = await moneyDeskOf(userId);
  return desk?.on === true ? moneyDeskPiece() : undefined;
}

/** Whether a [Pay] may open their UPI app here (N5, FN5). */
export async function payButtonsOn(market: string) {
  const { entry } = await entryOf(market);
  return (
    entry?.features.moneyLastMile === true &&
    (entry.status === "internal" || entry.devOnly)
  );
}

/** Whether a subscription may be cancelled on its own site here (N4, RR3). */
export async function cancelsOnSitesOn(market: string) {
  const { entry } = await entryOf(market);
  return (
    entry?.features.realSiteCommits === true &&
    (entry.status === "internal" || entry.devOnly)
  );
}

/** Their chat as the channel names it, what it can show, and their clock. */
export async function placeOf(conversationId: string, market: string) {
  const conversation = await readConversationForProactive(db, conversationId);
  const channel = channelIdSchema.safeParse(conversation?.channel);
  if (!conversation || !channel.success) return undefined;
  const ref: ConversationRef = {
    channel: channel.data,
    conversationId: conversation.providerConversationId,
    deliveryHint: conversation.deliveryHint ?? undefined,
  };
  const capabilities = await productionComposition
    .stackFor(market)
    .channel.capabilities(ref, {
      market,
      signal: AbortSignal.timeout(5000),
    })
    .catch(() => undefined);
  const zone = personZone(conversation, Date.now());
  return {
    ref,
    userId: conversation.userId,
    capabilities,
    buttons: (capabilities?.buttons.callback ?? "none") !== "none",
    edits: capabilities?.edit.support === "native",
    /** Their zone, or the market's own, so a card always has a day. */
    zone: zone.zone ?? marketZone(market),
  };
}

/** A market's own clock, for someone whose zone nothing has told us yet. */
export function marketZone(market: string) {
  switch (market) {
    case "in":
      return "Asia/Kolkata";
    case "au":
      return "Australia/Sydney";
    case "ca":
      return "America/Toronto";
    case "us":
      return "America/New_York";
    default:
      return "UTC";
  }
}
