/**
 * A card of options someone can pick from by number (wave 3d, T): flights, hotels or products,
 * from a vendor's own data or from what the browser read. Which is cheapest and which is fastest
 * is worked out here from the numbers, never by a model. The same options as a numbered list of
 * text go with the picture, so a person can answer "2" whatever their phone showed.
 */
import type { Money, Offer, PriceBasis } from "../ports/booking/offers";
import { basisNote, sameBasis } from "../browser/price-basis";
import { priceText } from "../turn/disclosure";
import { cardLimits } from "./limits";
import { shownLink } from "./caption";
import { domainOf, openLabel } from "./link-card";
import { cardText } from "./text";
import { cardCheckedChip } from "./checked";

export type CardKind = "flight" | "stay" | "product" | "place" | "other";

/** One option, in neutral terms, whoever found it. */
export interface CardOption {
  readonly title: string;
  /** The carrier, hotel group or store, as it names itself. */
  readonly supplier?: string | undefined;
  readonly price?: Money | undefined;
  /** Said under the price: "incl. fees", "per night", "from". */
  readonly priceNote?: string | undefined;
  /**
   * What the price is for, as code read it (SXS2-P3b-2): only options whose prices are for the same
   * thing are ever called the cheaper.
   */
  readonly priceBasis?: PriceBasis | undefined;
  /** Over a cap of theirs in the cap's own unit, as code compared it (SXS2-P3b-2). */
  readonly overBudget?: boolean | undefined;
  /** Local clock times, "06:10", as the seller gave them. */
  readonly departs?: string | undefined;
  readonly arrives?: string | undefined;
  /** Days after the departure day that it lands. */
  readonly nextDay?: number | undefined;
  readonly from?: string | undefined;
  readonly to?: string | undefined;
  readonly durationMinutes?: number | undefined;
  readonly stops?: number | undefined;
  /** Where it stops on the way, such as "BLR". */
  readonly via?: string | undefined;
  readonly rating?: number | undefined;
  /** How many ratings that is, where the page says. */
  readonly reviews?: number | undefined;
  readonly where?: string | undefined;
  /** Anything else short that bears on choosing: "free cancellation until 12 Nov". */
  readonly facts?: readonly string[] | undefined;
  readonly link?: string | undefined;
  /** A short code for a badge where there is no logo: an airline's IATA code. */
  readonly code?: string | undefined;
  /** The address of its logo or photo, which our server fetches. Never sent to a phone. */
  readonly picture?: string | undefined;
  /**
   * A product's store mark, beside the store's name, where `picture` is the product's own photo
   * (decision SC2). Fetched on our server as a logo; without one, a badge of the store's initials.
   */
  readonly mark?: string | undefined;
}

export interface CardInput {
  readonly kind: CardKind;
  readonly heading: string;
  readonly subheading?: string | undefined;
  readonly options: readonly CardOption[];
  /** The number, from 1, of the one being taken forward. */
  readonly pick?: number | undefined;
  readonly pickWhy?: string | undefined;
  readonly partial?: boolean | undefined;
  /** Where these came from, for the line at the foot: "from Google Flights". */
  readonly attribution?: string | undefined;
  /**
   * Every row was read off a page and code found its name and price there (F70): the checked chip
   * is drawn on the card itself, in `cardCheckedChip`'s words.
   */
  readonly checked?: boolean | undefined;
}

export interface CardRow {
  readonly number: number;
  readonly title: string;
  /** Shown only where it says more than the title. */
  readonly supplier?: string | undefined;
  /** Whose it is, for matching its logo on a page: the supplier, or the title without one. */
  readonly brand: string;
  readonly code: string;
  readonly price?: string | undefined;
  readonly priceNote?: string | undefined;
  readonly departs?: string | undefined;
  readonly arrives?: string | undefined;
  readonly nextDay?: number | undefined;
  readonly from?: string | undefined;
  readonly to?: string | undefined;
  readonly duration?: string | undefined;
  readonly stops?: string | undefined;
  readonly facts: readonly string[];
  readonly chips: readonly string[];
  readonly picked: boolean;
  readonly picture?: string | undefined;
  /** A product's store mark and the initials its badge shows without one. */
  readonly mark?: string | undefined;
  readonly markCode?: string | undefined;
  /** Where it can be opened, with trackers and anything personal taken off (`shownLink`). */
  readonly link?: string | undefined;
}

export interface CardModel {
  readonly kind: CardKind;
  readonly heading: string;
  readonly subheading?: string | undefined;
  readonly rows: readonly CardRow[];
  readonly pickLine?: string | undefined;
  readonly footer: readonly string[];
  /** The checked chip, drawn under the heading (F70). */
  readonly checked?: string | undefined;
}

/** What a seller or a page wrote, cleaned, and short enough for one line of a card. */
const cleanText = cardText;

function durationText(minutes: number) {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours === 0) return `${String(rest)}m`;
  return rest === 0
    ? `${String(hours)}h`
    : `${String(hours)}h ${String(rest)}m`;
}

function stopsText(stops: number | undefined, via?: string) {
  if (stops === undefined) return undefined;
  if (stops === 0) return "Nonstop";
  const count = stops === 1 ? "1 stop" : `${String(stops)} stops`;
  return via ? `${count} · ${via}` : count;
}

/** The local clock an ISO string carries, as the vendor gave it, with no conversion. */
function clockOf(iso: string | undefined) {
  if (!iso) return undefined;
  const match = /T(\d{2}):(\d{2})/u.exec(iso);
  return match ? `${match[1] ?? ""}:${match[2] ?? ""}` : undefined;
}

function dayOf(iso: string | undefined) {
  const match = /^(\d{4}-\d{2}-\d{2})/u.exec(iso ?? "");
  return match?.[1] === undefined ? undefined : Date.parse(match[1]);
}

/** "Fri 14 Nov" from "2026-11-14", read as the calendar day it names. */
export function dayText(isoDay: string) {
  const at = Date.parse(`${isoDay.slice(0, 10)}T12:00:00Z`);
  if (Number.isNaN(at)) return isoDay;
  return new Intl.DateTimeFormat("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  })
    .format(at)
    .replace(",", "");
}

/** The line under a flight card's route: "Fri 14 Nov – Sun 16 Nov · 2 adults · business". */
export function tripLine(trip: {
  readonly departOn: string;
  readonly returnOn?: string | undefined;
  readonly adults?: number | undefined;
  readonly cabin?: string | undefined;
}) {
  const days = trip.returnOn
    ? `${dayText(trip.departOn)} – ${dayText(trip.returnOn)}`
    : dayText(trip.departOn);
  const people =
    trip.adults === undefined
      ? undefined
      : trip.adults === 1
        ? "1 adult"
        : `${String(trip.adults)} adults`;
  const cabin = trip.cabin?.replaceAll("_", " ");
  return [days, people, cabin]
    .filter((part): part is string => part !== undefined && part !== "")
    .join(" · ");
}

/** A vendor's offer as a card's option. */
export function optionOfOffer(offer: Offer): CardOption {
  const start = dayOf(offer.startsAt);
  const end = dayOf(offer.endsAt);
  const nextDay =
    start !== undefined && end !== undefined && end > start
      ? Math.round((end - start) / 86_400_000)
      : undefined;
  return {
    title: offer.title,
    supplier: offer.supplier,
    price: offer.price,
    // What the price is for, as the page wrote it, under it (SXS2-P3b-2): "₹2,000" alone read as a
    // head's price on the acceptance run's 18, where the listing's was for two.
    priceNote:
      basisNote(offer.priceBasis, priceNoteChars) ??
      (offer.fees && offer.fees.length > 0 ? "incl. fees" : undefined),
    priceBasis: offer.priceBasis,
    departs: clockOf(offer.startsAt),
    arrives: clockOf(offer.endsAt),
    nextDay,
    durationMinutes: offer.durationMinutes,
    stops: offer.stops,
    rating: offer.rating,
    reviews: offer.reviews,
    where: offer.where,
    facts: [
      ...(offer.cancelBy === undefined
        ? []
        : [`Free cancellation until ${offer.cancelBy.slice(0, 10)}`]),
      ...(offer.delivery === undefined ? [] : [offer.delivery]),
    ],
    link: offer.link,
    code: offer.code,
    // A product shows its own photo, with the store's mark beside the store's name (SC2); a stay
    // or a place its own page's photo where that page is about it alone, else its mark (CBK4).
    picture:
      offer.vertical === "product"
        ? offer.photo
        : offer.vertical === "stay" || offer.vertical === "place"
          ? (offer.photo ?? offer.logo)
          : offer.logo,
    mark: offer.vertical === "product" ? offer.logo : undefined,
  };
}

function lowest(values: readonly (number | undefined)[]) {
  const known = values.flatMap((value, index) =>
    value === undefined || Number.isNaN(value)
      ? []
      : [{ value, number: index + 1 }]
  );
  if (known.length < 2) return [];
  const least = Math.min(...known.map(({ value }) => value));
  return known
    .filter(({ value }) => value === least)
    .map(({ number }) => number);
}

/** The most of a price's basis a card draws under it, as the page wrote it, never cut. */
const priceNoteChars = 28;

/**
 * Whether every priced option's price is for the same thing (SXS2-P3b-2): a night's beside a whole
 * stay's, or one for two beside one a head, is never the cheaper of the two.
 */
function pricedAlike(options: readonly CardOption[]) {
  const priced = options.filter((option) => option.price !== undefined);
  const [first] = priced;
  return priced.every((option) =>
    sameBasis(option.priceBasis, first?.priceBasis)
  );
}

/**
 * Cheapest, fastest and best rated, from the numbers alone: price only across one currency and one
 * basis, and a rating only where at least two options have one. A tie names none (CT5, SC3).
 */
function extremesOfOptions(options: readonly CardOption[]) {
  const currencies = new Set(
    options.flatMap((option) => (option.price ? [option.price.currency] : []))
  );
  return {
    cheapest:
      currencies.size === 1 && pricedAlike(options)
        ? lowest(options.map((option) => option.price?.amountMinor))
        : [],
    fastest: lowest(options.map((option) => option.durationMinutes)),
    bestRated: lowest(
      options.map((option) =>
        option.rating === undefined ? undefined : -option.rating
      )
    ),
  };
}

/** A price as a card shows it: whole amounts without ".00", and any real cents kept. */
function cardPrice(price: Money) {
  return priceText(price).replace(/[.,]00(?=\D*$)/u, "");
}

/** Two letters for a badge, from a code or the name: "AI", "6E", "Taj" → "TA". */
export function badgeCode(
  option: Pick<CardOption, "code" | "supplier" | "title">
) {
  const code = option.code?.trim().toUpperCase();
  if (code && /^[A-Z0-9]{2,3}$/u.test(code)) return code;
  const name = (option.supplier ?? option.title)
    .replace(/\.(?:com|co|in|net|org|au|uk|us|ca|io|shop|store)\b.*$/iu, "")
    .replaceAll(/[^\p{L}\p{N} ]/gu, " ");
  const words = name.split(/\s+/u).filter(Boolean);
  const first = words[0] ?? "";
  const initials =
    words.length > 1
      ? `${first[0] ?? ""}${words[1]?.[0] ?? ""}`
      : first.slice(0, 2);
  return initials.toUpperCase() || "?";
}

function chipsOf(
  number: number,
  extremes: ReturnType<typeof extremesOfOptions>,
  kind: CardKind,
  overBudget: boolean
) {
  return [
    // Over a cap of theirs, in the cap's own unit (SXS2-P3b-2), before any praise of it.
    ...(overBudget ? ["Over budget"] : []),
    ...(extremes.cheapest.length === 1 && extremes.cheapest[0] === number
      ? ["Cheapest"]
      : []),
    ...(extremes.fastest.length === 1 &&
    extremes.fastest[0] === number &&
    kind === "flight"
      ? ["Fastest"]
      : []),
    ...(extremes.bestRated.length === 1 &&
    extremes.bestRated[0] === number &&
    kind === "product"
      ? ["Best rated"]
      : []),
  ];
}

/** "★ 4.4 (1,234)", the count only where the page gave one. */
function ratingFact(option: CardOption) {
  if (option.rating === undefined) return undefined;
  const reviews =
    option.reviews === undefined || option.reviews <= 0
      ? ""
      : ` (${option.reviews.toLocaleString("en-US")})`;
  return `★ ${option.rating.toFixed(1)}${reviews}`;
}

/** The card, row by row, every word cleaned and cut to fit. */
export function cardModel(input: CardInput): CardModel {
  const options = input.options.slice(0, cardLimits.card.maxRows);
  const extremes = extremesOfOptions(options);
  const pick =
    input.pick !== undefined && input.pick >= 1 && input.pick <= options.length
      ? input.pick
      : undefined;
  const rows = options.map((option, index): CardRow => {
    const number = index + 1;
    const supplier = cleanText(option.supplier, 40);
    const title = cleanText(option.title, 70) ?? `Option ${String(number)}`;
    return {
      number,
      title,
      supplier: supplier === title ? undefined : supplier,
      brand: supplier ?? title,
      code: badgeCode({ code: option.code, supplier, title }),
      price: option.price ? cardPrice(option.price) : undefined,
      priceNote: cleanText(option.priceNote, priceNoteChars),
      departs: cleanText(option.departs, 8),
      arrives: cleanText(option.arrives, 8),
      nextDay:
        option.nextDay !== undefined && option.nextDay > 0 && option.nextDay < 4
          ? option.nextDay
          : undefined,
      from: cleanText(option.from, 4),
      to: cleanText(option.to, 4),
      duration:
        option.durationMinutes === undefined || option.durationMinutes <= 0
          ? undefined
          : durationText(option.durationMinutes),
      stops: stopsText(option.stops, cleanText(option.via, 24)),
      facts: [
        ...(ratingFact(option) === undefined ? [] : [ratingFact(option) ?? ""]),
        ...(cleanText(option.where, 60) === undefined
          ? []
          : [cleanText(option.where, 60) ?? ""]),
        ...(option.facts ?? []).flatMap((fact) => cleanText(fact, 60) ?? []),
      ].slice(0, 3),
      chips: chipsOf(number, extremes, input.kind, option.overBudget === true),
      picked: pick === number,
      picture: option.picture,
      mark: input.kind === "product" ? option.mark : undefined,
      markCode:
        input.kind === "product" && supplier !== undefined
          ? badgeCode({ supplier, title })
          : undefined,
      link: option.link === undefined ? undefined : shownLink(option.link),
    };
  });
  const why = cleanText(input.pickWhy, 80);
  const picked = pick === undefined ? undefined : rows[pick - 1];
  return {
    kind: input.kind,
    heading: cleanText(input.heading, 60) ?? "Options",
    subheading: cleanText(input.subheading, 80),
    rows,
    pickLine:
      picked === undefined
        ? undefined
        : `My pick: ${String(picked.number)}${why ? `, ${why}` : ""}`,
    checked:
      input.checked === true
        ? cardCheckedChip(input.kind, rows.length)
        : undefined,
    footer: [
      ...(input.partial ? ["Not every seller answered in time"] : []),
      ...(cleanText(input.attribution, 80) === undefined
        ? []
        : [cleanText(input.attribution, 80) ?? ""]),
    ],
  };
}

/** One row as a line of text: what someone answers "2" to. */
function rowLine(row: CardRow, kind: CardKind) {
  const times =
    row.departs && row.arrives
      ? `${row.departs}–${row.arrives}${row.nextDay ? `+${String(row.nextDay)}` : ""}`
      : row.departs;
  const who = kind === "flight" ? (row.supplier ?? row.title) : row.title;
  const parts = [
    who,
    times,
    kind === "flight" ? row.stops?.replace(/^Nonstop$/u, "nonstop") : undefined,
    kind === "flight" ? row.duration : undefined,
    row.price
      ? `${row.price}${row.priceNote ? ` ${row.priceNote}` : ""}`
      : undefined,
    kind === "flight" ? undefined : row.supplier,
    // A product's rating and its delivery line both bear on choosing it.
    ...(kind === "flight"
      ? []
      : row.facts.slice(0, kind === "product" ? 2 : 1)),
  ].filter((part): part is string => part !== undefined && part !== "");
  const chips = row.chips.map((chip) => chip.toLowerCase());
  return `${String(row.number)}. ${parts.join(" · ")}${chips.length > 0 ? ` (${chips.join(", ")})` : ""}`;
}

/**
 * Whether a row's link opens that option: a site's front page, or one address every row shares
 * (the search page the options were read on), opens none of them.
 */
function opensOneOption(model: CardModel) {
  const counts = new Map<string, number>();
  for (const row of model.rows) {
    if (row.link !== undefined) {
      counts.set(row.link, (counts.get(row.link) ?? 0) + 1);
    }
  }
  return (link: string | undefined): link is string => {
    if (link === undefined || (counts.get(link) ?? 0) > 1) return false;
    const path = URL.parse(link)?.pathname ?? "/";
    return path !== "/" && path !== "";
  };
}

/**
 * Each option's own link, for a button under the card (decision CD5): "2 · Open on amazon.in". A
 * flight's card is its search, so it has none (VS2), and neither has a link that opens no one
 * option.
 */
export function pickLinks(
  model: CardModel
): readonly { readonly label: string; readonly url: string }[] {
  if (model.kind === "flight") return [];
  const opens = opensOneOption(model);
  return model.rows.flatMap((row) => {
    if (!opens(row.link)) return [];
    const domain = domainOf(row.link);
    return domain === undefined
      ? []
      : [
          {
            label: `${String(row.number)} · ${openLabel(domain)}`,
            url: row.link,
          },
        ];
  });
}

/**
 * The numbered list that goes with the picture, short enough for a caption. Every product, stay
 * and place it names carries its link on the line under it (decision VS2), so a pick can be opened
 * from the chat; a flight's is its search, which the card already is, so it has none. When the
 * links would not all fit, they all go, never one cut short. Where the links go beside the card as
 * buttons (CD5), `links: false` leaves them out of the words.
 */
export function pickListText(
  model: CardModel,
  options: { readonly links?: boolean } = {}
): string {
  const linked = model.kind !== "flight" && options.links !== false;
  const opens = opensOneOption(model);
  const lines = (withLinks: boolean) =>
    [
      ...model.rows.flatMap((row) => [
        rowLine(row, model.kind),
        ...(withLinks && opens(row.link) ? [row.link] : []),
      ]),
      ...(model.pickLine ? [model.pickLine] : []),
    ].join("\n");
  const full = lines(linked);
  const text = full.length <= cardLimits.maxCaptionChars ? full : lines(false);
  return text.length <= cardLimits.maxCaptionChars
    ? text
    : text.slice(0, cardLimits.maxCaptionChars);
}
