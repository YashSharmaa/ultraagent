/**
 * Options found for someone, shown to them as a card of our own drawing through the one delivery
 * path, and handed to the model as data it may not take for instructions. If the card cannot be
 * drawn or the channel cannot show it, the model gets the same thing as text to send as it is.
 */
import type { SessionContext } from "eve/context";
import { extremesLine, optionsText, pickLine } from "@core/commerce/options";
import type { OptionsView } from "@core/commerce/options";
import type { Offer, OfferList } from "@core/ports/booking/offers";
import { asUntrustedData } from "@core/safety/untrusted";
import { turnAttributes } from "@agent/lib/messaging/attributes";
import { sendOwed } from "@agent/lib/messaging/delivery";
import { noteConnectorRead } from "@agent/lib/messaging/taint";
import { turnStack } from "@agent/lib/turn-stack";
import { logFailure } from "@agent/lib/messaging/trace";
import { drawOffersCard } from "@agent/lib/cards/options";

type Context = Pick<SessionContext, "session"> & { readonly callId?: string };

export type Prefer = "cheapest" | "shortest" | "rating" | "earliest" | "none";

/** Which number to take forward, from the numbers alone. */
function pickOf(offers: readonly Offer[], prefer: Prefer) {
  if (prefer === "none" || offers.length === 0) return undefined;
  // Prices compare only in one currency, as `extremesOf` holds (finding 208).
  if (
    prefer === "cheapest" &&
    new Set(
      offers.flatMap((offer) => (offer.price ? [offer.price.currency] : []))
    ).size > 1
  ) {
    return undefined;
  }
  const score = (offer: Offer) => {
    switch (prefer) {
      case "cheapest":
        return offer.price?.amountMinor;
      case "shortest":
        return offer.durationMinutes;
      case "rating":
        return offer.rating === undefined ? undefined : -offer.rating;
      case "earliest":
        return offer.startsAt === undefined
          ? undefined
          : Date.parse(offer.startsAt);
      default:
        return undefined;
    }
  };
  let best: number | undefined;
  let at: number | undefined;
  for (const [index, offer] of offers.entries()) {
    const value = score(offer);
    if (
      value !== undefined &&
      !Number.isNaN(value) &&
      (best === undefined || value < best)
    ) {
      best = value;
      at = index + 1;
    }
  }
  return at;
}

const pickWhy: Readonly<Record<Prefer, string | undefined>> = {
  cheapest: "cheapest of these",
  shortest: "shortest",
  rating: "best rated",
  earliest: "earliest",
  none: undefined,
};

/** What a vendor wrote, cleaned as anything read from outside is, field by field. */
function clean(text: string | undefined) {
  return text === undefined ? undefined : asUntrustedData(text);
}

function cleaned(offers: readonly Offer[]): readonly Offer[] {
  return offers.map((offer) => ({
    ...offer,
    title: asUntrustedData(offer.title),
    supplier: asUntrustedData(offer.supplier),
    where: clean(offer.where),
    terms: clean(offer.terms),
  }));
}

/**
 * Send the card, note what was read, and say what the model should do with it. `found` is what
 * the vendor gave, and only the first six go on a card.
 */
export async function showOptions(
  context: Context,
  input: {
    readonly heading: string;
    /** A second line under it, such as the date and who is travelling. */
    readonly subheading?: string | undefined;
    readonly found: OfferList;
    readonly prefer: Prefer;
  }
) {
  const offers = cleaned(input.found.offers).slice(0, 6);
  const pick = pickOf(offers, input.prefer);
  const view: OptionsView = {
    heading: input.heading,
    offers,
    pick,
    pickWhy: pick === undefined ? undefined : pickWhy[input.prefer],
    partial: input.found.partial,
    attribution:
      input.found.attributions.length === 0
        ? undefined
        : `from ${input.found.attributions.map(({ text }) => text).join(", ")}`,
  };
  const text = optionsText(view);
  await noteConnectorRead(context.session.auth, text, {
    issued: offers.map((offer) => offer.id),
  });
  const shown =
    offers.length >= 2 && (await sendCard(context, view, input.subheading));
  return {
    view,
    shown,
    text,
    extremes: extremesLine(offers),
    pick: pickLine(view),
  };
}

/**
 * The card our own Chromium draws (wave 3d, T), with each carrier's or hotel's logo where its
 * vendor gave one and the numbered list as its caption, or the plain card where it cannot.
 */
async function drawn(
  context: Context,
  view: OptionsView,
  subheading: string | undefined
) {
  const { stack, ctl } = await turnStack(context);
  const card = await drawOffersCard(stack, ctl(), { ...view, subheading });
  return {
    bytes: card.bytes,
    mediaType: card.mediaType,
    caption: card.caption === "" ? undefined : card.caption,
    // Each option's own link as a button beside it, never as addresses in its words (CD5).
    links: card.links,
  };
}

async function sendCard(
  context: Context,
  view: OptionsView,
  subheading: string | undefined
) {
  const turn = turnAttributes(context.session.auth);
  if (!turn) return false;
  try {
    const image = await drawn(context, view, subheading);
    const sent = await sendOwed({
      conversationId: turn.conversationId,
      conversation: turn.conversation,
      market: turn.market,
      subjectHash: turn.subjectHash,
      key: `${turn.turnKey}:card:${context.callId ?? "options"}`,
      turnKey: turn.turnKey,
      inboundId: turn.inboundId,
      body: "[options card]",
      bubbles: [],
      file: {
        name: "options.png",
        mediaType: image.mediaType,
        bytes: image.bytes,
        caption: image.caption,
        links: image.links,
      },
    });
    return sent === "landed";
  } catch (cause) {
    logFailure("options card", cause);
    return false;
  }
}

/** What the model is told about a list it was handed, whichever way it reached the person. */
export function optionsNote(shown: boolean, text: string) {
  return shown
    ? "They can already see these as a numbered card. Do not list them again. In one short line, say which number you would take forward and why, then anything they need to decide."
    : `They have not seen these. Send them this list as it is, then one line on which you would take forward:\n${text}`;
}
