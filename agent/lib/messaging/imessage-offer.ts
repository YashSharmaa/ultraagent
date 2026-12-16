/**
 * The one offer, on Telegram, of iMessage too (decisions IMO1 to IMO12), read as the reply it would
 * ride is about to go. Cheapest first and the claim last, so a reply that cannot carry it spends
 * nothing, and someone offered it once, or shown the way there when they asked, is never offered it
 * again. The line is ours, fixed copy, the last line of the one message (ONR4); its [Yes] [No] are
 * the turn's own offer buttons, and its yes runs in code (`runOffer`'s `link`): the code of ID1,
 * which they send from Messages themselves, so nothing of ours reaches iMessage before they write
 * there, and only their yes in this chat links the two. What the EQ read says reaches it only as
 * that read's one answer for an unasked offer, a yes or a no (`agent/lib/eq/offers.ts`, EQ18 and
 * SXR19), asked first from the turn's own read and again as the reply goes.
 */
import { openDoor } from "@compose/door";
import { productionComposition } from "@compose/production";
import { oneReply } from "@config/settings";
import { adapterIsKilled, ownEntry } from "@core/control-plane/decide";
import {
  linkOfferLimits,
  personRefusal,
  replyRefusal,
  turnRefusal,
} from "@core/identity/offer";
import type { LinkOfferOutcome } from "@core/identity/offer-codes";
import { fillName } from "@core/turn/entry";
import { db } from "@db";
import {
  claimLinkOffer,
  identityOn,
  linkOfferFactsOf,
  releaseLinkOffer,
} from "@db/services/channel-links";
import { closeOffer, offerOfTurn } from "@db/services/offers";
import { ridersOf, sendsOfTurn } from "@db/services/send-budget";
import { offerMayRide, offerMayRideNow } from "../eq/offers";
import { keepOfferFor } from "../errands/offers";
import type { TurnAttributes } from "./attributes";
import { noticeDue } from "./delivery";
import { logFailure, traceMetric } from "./trace";

/** The one offer on a reply, claimed and kept: its line, and what gives it back (IMO7). */
export interface LinkOfferOnReply {
  readonly line: string;
  readonly offerId: string;
  readonly identity: { readonly channel: string; readonly externalId: string };
  readonly claimedAt: Date;
}

/**
 * Whether the iMessage line is on for this market, its provider not switched off there, and it can
 * be texted from here: the same line a "link my iMessage" names.
 */
async function imessageLineReady(market: string) {
  const { plane } = await productionComposition.source.effective();
  if (ownEntry(plane.markets, market)?.channels.imessage?.enabled !== true) {
    return { plane, ready: false };
  }
  const door = await openDoor(productionComposition, "imessage").catch(
    () => undefined
  );
  if (!door || adapterIsKilled(plane, market, door.adapter)) {
    return { plane, ready: false };
  }
  const link = await door
    .reachLink?.({ market: "door", signal: AbortSignal.timeout(3000) })
    .catch(() => undefined);
  return { plane, ready: link?.startsWith("sms:") === true };
}

/** What one reply's offer came to: its code, and the offer itself where it was made. */
interface LinkOfferRead {
  readonly outcome: LinkOfferOutcome;
  readonly offer?: LinkOfferOnReply | undefined;
}

const refused = (outcome: LinkOfferOutcome): LinkOfferRead => ({ outcome });

async function offerOrRefusal(
  turn: TurnAttributes,
  bubbles: readonly string[],
  spoken: boolean
): Promise<LinkOfferRead> {
  const fromTurn = turnRefusal({
    channel: turn.channel,
    inGroup: turn.inGroup,
    incognito: turn.incognito,
    crisis: turn.crisis,
    dangerRead: turn.dangerRead,
    personaOff: turn.personaOff,
    mayRide: offerMayRide(turn),
    spoken,
  });
  if (fromTurn !== undefined) return refused(fromTurn);
  const facts = await linkOfferFactsOf(db, {
    conversationId: turn.conversationId,
    channel: turn.channel,
  });
  if (!facts) return refused("failed");
  const fromPerson = personRefusal(facts);
  if (fromPerson !== undefined) return refused(fromPerson);
  const { plane, ready } = await imessageLineReady(turn.market);
  if (!ready) return refused("channel_off");
  const line = fillName(plane, plane.copy.channels.imessageOffer);
  // A notice due now goes in the same message, before the line (JC9), so its room is kept.
  const notice = await noticeDue(turn.conversationId);
  const fromReply = replyRefusal({
    bubbles,
    line,
    room:
      oneReply.messageChars -
      (notice === undefined ? 0 : notice.line.length + 2),
  });
  if (fromReply !== undefined) return refused(fromReply);
  if (await identityOn(db, { userId: facts.userId, channel: "imessage" })) {
    return refused("linked");
  }
  // Another offer of this turn's, or a line held to ride in this message, keeps it as it is: one
  // offer under one set of buttons, and the line the last thing said. A line of this turn that went
  // before the reply (a scam check's, a tool's own) means the reply is not the turn's one message,
  // and such a turn may be a safety one: nothing unasked follows it.
  const [standing, riding, sentBefore] = await Promise.all([
    offerOfTurn(db, { turnKey: turn.turnKey, now: Date.now() }),
    ridersOf(db, turn.conversationId),
    sendsOfTurn(db, turn.turnKey),
  ]);
  if (standing !== undefined || riding.length > 0) {
    return refused("reply_carries");
  }
  if (sentBefore > 0) return refused("turn_said");
  // The same answer as the reply goes, with a serious moment's hold read fresh, as the offers after
  // an answer read it (PSV7).
  if (!(await offerMayRideNow(turn, facts.userId))) return refused("not_light");
  const claimedAt = await claimLinkOffer(db, {
    channel: turn.channel,
    externalId: facts.externalId,
  });
  // Another reply claimed it first.
  if (claimedAt === undefined) return refused("told");
  const identity = { channel: turn.channel, externalId: facts.externalId };
  const kept = await keepOfferFor({
    conversationId: turn.conversationId,
    turnKey: turn.turnKey,
    draft: {
      source: "help",
      action: "link",
      label: "iMessage",
      line,
      slots: { channel: "imessage" },
      standsMs: linkOfferLimits.standsMs,
    },
  });
  if (!kept) {
    await releaseLinkOffer(db, { ...identity, claimedAt });
    return refused("failed");
  }
  return {
    outcome: "offered",
    offer: { line, offerId: kept.id, identity, claimedAt },
  };
}

/**
 * The one offer for the reply about to go, claimed and kept as this turn's offer, or undefined.
 * `spoken` is a turn whose answer goes as a voice note too (its dispatch kept a reason, VR1). Only
 * a Telegram reply is read, and never throws: a step that fails offers nothing, by a code.
 */
export async function linkOfferFor(
  turn: TurnAttributes,
  bubbles: readonly string[],
  spoken: boolean
): Promise<LinkOfferOnReply | undefined> {
  if (turn.channel !== "telegram") return undefined;
  const read = await offerOrRefusal(turn, bubbles, spoken).catch(
    (cause: unknown) => {
      logFailure("link offer", cause);
      return refused("failed");
    }
  );
  traceMetric("channel.link_offer", 1, {
    market: turn.market,
    outcome: read.outcome,
  });
  return read.offer;
}

/**
 * The reply that carried it never went (IMO7): the offer is withdrawn and the claim given back, so
 * the one offer they get is one that reached them. Never throws.
 */
export async function giveBackLinkOffer(
  offer: LinkOfferOnReply,
  market: string
) {
  try {
    await closeOffer(db, {
      offerId: offer.offerId,
      state: "withdrawn",
      now: Date.now(),
    });
    await releaseLinkOffer(db, {
      ...offer.identity,
      claimedAt: offer.claimedAt,
    });
    traceMetric("channel.link_offer", 1, { market, outcome: "released" });
  } catch (cause) {
    logFailure("link offer", cause);
  }
}
