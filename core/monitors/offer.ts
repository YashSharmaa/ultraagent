/**
 * Acting on a hit with one tap (decision WT4). An alert that offers to buy or book carries the
 * offer as data, bound to what it saw: the page it read, the price as the alert says it, the date
 * or the time. Their yes, a number, or the button under it, runs that offer in code as a yes to any
 * card's offer does (CC1, LM10): a browser job opens that very page and goes as far as the step
 * before payment, where the commit gate asks again with the exact total (BK1). Nothing here pays,
 * books or holds a card; a standing order to act on a hit by itself is wave 8's grant. Pure.
 */
import { siteOf } from "../browser/domains";
import { shownLink } from "../cards/caption";
import { cardText } from "../cards/text";
import { priceText } from "../turn/disclosure";
import type { OpenOffer } from "../turn/offer";
import type { MonitorHit } from "./check";
import type { MonitorTarget } from "./model";
import { clockShown } from "./words";

function hostSite(link: string) {
  try {
    return siteOf(new URL(link).hostname);
  } catch {
    return undefined;
  }
}

/** As a card shows a price: real cents kept, ".00" dropped. */
function priceShown(minor: number, currency: string | undefined) {
  return priceText({
    amountMinor: minor,
    currency: currency ?? "USD",
  }).replace(/[.,]00(?=\D*$)/u, "");
}

/**
 * The offer an alert carries, or nothing: only where they asked for one when they set it up
 * (`offer` buy or book), and only for a hit that names something to take to checkout. `link` is the
 * page the check read, for a fare its results page for that date.
 */
export function offerOfHit(input: {
  readonly hit: MonitorHit;
  readonly target: MonitorTarget;
  readonly label: string;
  readonly offer: "none" | "buy" | "book";
  readonly link?: string | undefined;
}): OpenOffer | undefined {
  if (input.offer === "none") return undefined;
  const label = cardText(input.label, 60) ?? "that";
  const { hit, target } = input;
  if (hit.kind === "price" && target.kind === "price") {
    const link = shownLink(target.url);
    const site = hostSite(target.url);
    const title = cardText(hit.name, 120) ?? site;
    if (!link || !site || !title) return undefined;
    return {
      kind: "checkout",
      label,
      pick: 1,
      picks: [
        {
          number: 1,
          title,
          site,
          link,
          price: priceShown(hit.nowMinor, hit.currency),
        },
      ],
    };
  }
  if (hit.kind === "fare" && target.kind === "fare") {
    const link = input.link === undefined ? undefined : shownLink(input.link);
    if (!link) return undefined;
    const title =
      cardText(
        [hit.airline, hit.stops].filter(Boolean).join(", ") || hit.route,
        120
      ) ?? `${target.from} to ${target.to}`;
    return {
      kind: "flight",
      label,
      pick: 1,
      picks: [
        {
          number: 1,
          title,
          site: "Google Flights",
          link,
          price: priceShown(hit.nowMinor, hit.currency),
          facts: cardText(`${hit.route}, ${hit.date}`, 120),
        },
      ],
    };
  }
  if (hit.kind === "slot" && target.kind === "slot") {
    const link = shownLink(target.url);
    const site = hostSite(target.url);
    const [first] = hit.times;
    if (!link || !site || first === undefined) return undefined;
    const when = [
      clockShown(first),
      target.date,
      target.party === undefined ? undefined : `for ${String(target.party)}`,
    ]
      .filter(Boolean)
      .join(", ");
    return {
      kind: "checkout",
      label,
      pick: 1,
      picks: [
        {
          number: 1,
          title: cardText(`${hit.title ?? site}: ${when}`, 120) ?? when,
          site,
          link,
          facts: cardText(when, 120),
        },
      ],
    };
  }
  return undefined;
}
