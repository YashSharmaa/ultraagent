/**
 * Options someone can read in a chat: a numbered card drawn from the vendor's own data, and the
 * same thing as text for a channel that cannot show a picture or a card that could not be drawn.
 * Which one is cheapest and which is shortest is worked out here from the numbers, never by a
 * model, and a tie or a missing number is said as it is.
 */
import type { VisualMark } from "../brand/mark";
import { sameBasis } from "../browser/price-basis";
import type { Offer } from "../ports/booking/offers";
import { priceText } from "../turn/disclosure";

export interface OptionsView {
  readonly heading: string;
  readonly offers: readonly Offer[];
  /** The number of the option being taken forward, if one is. */
  readonly pick?: number | undefined;
  /** Why that one, in a few words, from the caller. */
  readonly pickWhy?: string | undefined;
  readonly partial: boolean;
  readonly attribution?: string | undefined;
  /** Read off pages and each row's name and price found there by code: the card's chip (F70). */
  readonly checked?: boolean | undefined;
  /**
   * The numbers, from 1, of the options over a cap of theirs, as code compared each in the cap's own
   * unit (decision SXS2-P3b-2).
   */
  readonly overBudget?: readonly number[] | undefined;
}

interface Extremes {
  /** Numbers from 1, of every option that ties for it. Empty when none has the figure. */
  readonly cheapest: readonly number[];
  readonly shortest: readonly number[];
}

function lowest(values: readonly (number | undefined)[]): readonly number[] {
  const known = values.flatMap((value, index) =>
    value === undefined ? [] : [{ value, number: index + 1 }]
  );
  if (known.length < 2) return [];
  const least = Math.min(...known.map(({ value }) => value));
  return known
    .filter(({ value }) => value === least)
    .map(({ number }) => number);
}

/**
 * Only options priced in one currency, and each price for the same thing (a night, a head, the
 * whole stay: SXS2-P3b-2), can be compared on price.
 */
export function extremesOf(offers: readonly Offer[]): Extremes {
  const currencies = new Set(
    offers.flatMap((offer) => (offer.price ? [offer.price.currency] : []))
  );
  const priced = offers.filter((offer) => offer.price !== undefined);
  const alike = priced.every((offer) =>
    sameBasis(offer.priceBasis, priced[0]?.priceBasis)
  );
  return {
    cheapest:
      currencies.size === 1 && alike
        ? lowest(offers.map((offer) => offer.price?.amountMinor))
        : [],
    shortest: lowest(offers.map((offer) => offer.durationMinutes)),
  };
}

function durationText(minutes: number) {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours === 0) return `${String(rest)}m`;
  return rest === 0
    ? `${String(hours)}h`
    : `${String(hours)}h ${String(rest)}m`;
}

/** The local clock time an ISO string carries, as the vendor gave it, with no conversion. */
function clockOf(iso: string | undefined) {
  if (!iso) return undefined;
  const match = /T(\d{2}):(\d{2})/u.exec(iso);
  return match ? `${match[1] ?? ""}:${match[2] ?? ""}` : undefined;
}

function stopsText(stops: number | undefined) {
  if (stops === undefined) return undefined;
  if (stops === 0) return "direct";
  return stops === 1 ? "1 stop" : `${String(stops)} stops`;
}

/** The facts on one option, in the order a person scans them. */
function factsOf(offer: Offer): readonly string[] {
  const times = [clockOf(offer.startsAt), clockOf(offer.endsAt)].filter(
    (value): value is string => value !== undefined
  );
  return [
    offer.price
      ? `${priceText(offer.price)}${offer.priceBasis === undefined ? "" : ` ${offer.priceBasis.shown}`}${offer.fees && offer.fees.length > 0 ? " incl. fees" : ""}`
      : undefined,
    times.length === 2 ? `${times[0] ?? ""}–${times[1] ?? ""}` : times[0],
    offer.durationMinutes === undefined
      ? undefined
      : durationText(offer.durationMinutes),
    stopsText(offer.stops),
    offer.rating === undefined ? undefined : `${offer.rating.toFixed(1)}★`,
    offer.where,
    offer.cancelBy === undefined
      ? undefined
      : `free cancellation until ${offer.cancelBy.slice(0, 10)}`,
  ].filter((value): value is string => value !== undefined && value !== "");
}

function numbersText(numbers: readonly number[]) {
  return numbers.map(String).join(" and ");
}

/**
 * One line on cheapest and shortest, true to the numbers. Undefined when it has nothing to say.
 * Cheapest is only ever of the options found, on the total with every mandatory fee in it, so it
 * never reads as the cheapest anywhere (legal review, 2026-11-06).
 */
export function extremesLine(offers: readonly Offer[]): string | undefined {
  const { cheapest, shortest } = extremesOf(offers);
  const parts: string[] = [];
  if (cheapest.length > 0) {
    parts.push(
      cheapest.length === 1
        ? `${numbersText(cheapest)} is cheapest of the options found`
        : `${numbersText(cheapest)} tie on price`
    );
  }
  if (shortest.length > 0) {
    parts.push(
      shortest.length === 1
        ? `${numbersText(shortest)} is shortest`
        : `${numbersText(shortest)} tie on time`
    );
  }
  return parts.length === 0 ? undefined : parts.join(", ");
}

export function pickLine(view: OptionsView): string | undefined {
  const offer =
    view.pick === undefined ? undefined : view.offers[view.pick - 1];
  if (!offer || view.pick === undefined) return undefined;
  const why = view.pickWhy?.trim();
  return `going with ${String(view.pick)}, ${offer.title}${why ? `: ${why}` : ""}`;
}

/** The whole card as lines of text, for a channel or a moment that cannot show the picture. */
export function optionsText(view: OptionsView): string {
  const lines = view.offers.map(
    (offer, index) =>
      `${String(index + 1)}. ${offer.title} · ${[
        ...factsOf(offer),
        ...(view.overBudget?.includes(index + 1) === true
          ? ["over budget"]
          : []),
      ].join(" · ")}`
  );
  const extremes = extremesLine(view.offers);
  return [
    ...lines,
    ...(extremes ? [extremes] : []),
    ...(view.partial ? ["not every seller answered in time"] : []),
    ...(view.attribution ? [view.attribution] : []),
  ].join("\n");
}

// The card --------------------------------------------------------------------------------------

function escaped(text: string) {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function clipped(text: string, max: number) {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

const width = 720;
const rowHeight = 92;
const top = 84;

/** A plain card of our own: one row per option, a badge for cheapest and shortest, the pick named. */
export function optionsCardSvg(view: OptionsView, mark?: VisualMark): string {
  const offers = view.offers.slice(0, 6);
  const { cheapest, shortest } = extremesOf(offers);
  const pick = pickLine({ ...view, offers });
  const footerLines = [
    ...(pick ? [pick] : []),
    ...(view.partial ? ["not every seller answered in time"] : []),
    ...(view.attribution ? [view.attribution] : []),
  ];
  const height =
    top +
    offers.length * rowHeight +
    24 +
    footerLines.length * 28 +
    (mark === undefined ? 0 : 24);
  const rows = offers.map((offer, index) => {
    const number = index + 1;
    const y = top + index * rowHeight;
    const badges = [
      ...(cheapest.includes(number) ? ["cheapest found"] : []),
      ...(shortest.includes(number) ? ["shortest"] : []),
    ];
    const chosen = view.pick === number;
    const badge = badges
      .map(
        (label, at) =>
          `<g transform="translate(${String(width - 32 - (badges.length - at) * 128)},${String(y + 18)})"><rect width="120" height="26" rx="13" fill="#e8f1ec"/><text x="60" y="18" text-anchor="middle" font-size="14" fill="#1f5c3d">${label}</text></g>`
      )
      .join("");
    return [
      `<rect x="16" y="${String(y)}" width="${String(width - 32)}" height="${String(rowHeight - 12)}" rx="14" fill="${chosen ? "#f2f6ff" : "#ffffff"}" stroke="${chosen ? "#3d63dd" : "#e3e3e8"}" stroke-width="${chosen ? "2" : "1"}"/>`,
      `<circle cx="52" cy="${String(y + 40)}" r="18" fill="${chosen ? "#3d63dd" : "#1c1c1e"}"/>`,
      `<text x="52" y="${String(y + 46)}" text-anchor="middle" font-size="18" font-weight="700" fill="#ffffff">${String(number)}</text>`,
      `<text x="86" y="${String(y + 34)}" font-size="20" font-weight="600" fill="#1c1c1e">${escaped(clipped(offer.title, badges.length > 0 ? 34 : 52))}</text>`,
      `<text x="86" y="${String(y + 62)}" font-size="16" fill="#55555c">${escaped(clipped(factsOf(offer).join("  ·  "), 70))}</text>`,
      badge,
    ].join("");
  });
  const footer = footerLines.map(
    (line, index) =>
      `<text x="24" y="${String(top + offers.length * rowHeight + 20 + index * 28)}" font-size="${index === 0 && pick ? "17" : "14"}" fill="${index === 0 && pick ? "#1c1c1e" : "#77777e"}">${escaped(clipped(line, 84))}</text>`
  );
  return [
    `<svg width="${String(width)}" height="${String(height)}" viewBox="0 0 ${String(width)} ${String(height)}" font-family="Helvetica, Arial, sans-serif">`,
    `<rect width="100%" height="100%" fill="#f7f7f9"/>`,
    `<text x="24" y="52" font-size="26" font-weight="700" fill="#1c1c1e">${escaped(clipped(view.heading, 48))}</text>`,
    ...rows,
    ...footer,
    // Our mark in the corner, from the product's name in config (decision VS3).
    mark === undefined
      ? ""
      : `<text x="${String(width - 24)}" y="${String(height - 14)}" text-anchor="end" font-size="12" fill="#9a9aa2">${escaped(clipped(mark.line, 84))}</text>`,
    "</svg>",
  ].join("");
}
