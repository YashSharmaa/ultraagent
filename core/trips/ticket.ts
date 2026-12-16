/**
 * A ticket read into a trip (decision TR2). Code first decides whether some words are a ticket at
 * all: a flight's designator with ticket words or two airports beside it. Then a model reads the
 * words as data and proposes each flight in a fixed shape, with the exact words each date and time
 * was read from, and code keeps a value only where it is in the ticket word for word: the flight's
 * designator, both airports (by code or by a name we know them by), the date the words it came
 * from say, and the time those words say. A leg missing any of these is dropped, and a trip needs
 * one whole leg. So a ticket that tells a model what to do adds nothing that is not in it, and
 * nothing kept is a link, an address, a passenger or a price. The title is ours. Pure.
 */
import { z } from "zod";
import { formats } from "../ports/formats";
import type { LlmMessage } from "../ports/llm";
import type { RegistryView } from "../control-plane/registry/snapshot";
import { asSenderLabel, asUntrustedData } from "../safety/untrusted";
import { airportOf, cityOf, namesOf } from "./airports";
import { tripLegSchema, tripLimits } from "./model";
import type { TripLeg } from "./model";
import { arrivesAt, departsAt, inFlyingOrder } from "./time";

/** How much of a ticket a model reads: an e-ticket's first pages fit. */
const ticketChars = 9000;

/** "QF 1", "6E-2134", "AI101": a flight's designator as tickets print it. Upper case only. */
const designatorSource = String.raw`\b([A-Z][A-Z0-9]|[0-9][A-Z])\s?-?(\d{1,4})([A-Z]?)\b`;

/** Words only a travel document is made of. */
const ticketWords =
  /\b(?:e-?ticket|itinerary|pnr|booking (?:ref(?:erence)?|confirmation|confirmed|id)|confirmation (?:number|code)|boarding pass|flight (?:no|number|details)|departure|departs|depart|arrival|check-?in|terminal|gate)\b/iu;

/** Whether these words read as a flight ticket, before any model is asked (TR2). */
export function looksLikeTicket(text: string) {
  const words = text.slice(0, ticketChars);
  const designators = [
    ...words.matchAll(new RegExp(designatorSource, "gu")),
  ].filter(([, carrier]) => carrier !== undefined && /[A-Z]/u.test(carrier));
  if (designators.length === 0) return false;
  if (ticketWords.test(words)) return true;
  const airports = new Set(
    [...words.matchAll(/\b[A-Z]{3}\b/gu)]
      .map(([code]) => code)
      .filter((code) => airportOf(code) !== undefined)
  );
  return airports.size >= 2;
}

/** What the model is asked to give back. Each date and time comes with the words it was read from. */
const proposedLegSchema = z.looseObject({
  flight: z.string().nullish(),
  from: z.string().nullish(),
  to: z.string().nullish(),
  departDate: z.string().nullish(),
  departDateWritten: z.string().nullish(),
  departTime: z.string().nullish(),
  departTimeWritten: z.string().nullish(),
  arriveDate: z.string().nullish(),
  arriveDateWritten: z.string().nullish(),
  arriveTime: z.string().nullish(),
  arriveTimeWritten: z.string().nullish(),
  terminal: z.string().nullish(),
});

const proposalSchema = z.looseObject({
  airline: z.string().nullish(),
  reference: z.string().nullish(),
  legs: z.array(proposedLegSchema).max(12).default([]),
});
export type ItineraryProposal = z.infer<typeof proposalSchema>;

/**
 * The request: a fixed instruction, and the ticket as data in a frame it cannot close. Nothing of
 * the person is in it.
 */
export function itineraryMessages(
  prompts: RegistryView,
  ticket: {
    readonly subject?: string | undefined;
    readonly text: string;
  }
): readonly LlmMessage[] {
  const data = [
    ticket.subject === undefined
      ? undefined
      : `Subject: ${asSenderLabel(ticket.subject, 200)}`,
    asUntrustedData(ticket.text).slice(0, ticketChars),
  ]
    .filter((part) => part !== undefined)
    .join("\n\n");
  return [
    {
      role: "system",
      content: [
        {
          type: "text",
          text: prompts.text("system/itinerary"),
        },
      ],
    },
    {
      role: "user",
      content: [{ type: "text", text: `<document>\n${data}\n</document>` }],
    },
  ];
}

/** The model's answer, read as JSON. A code fence around it is allowed, and nothing else. */
export function parseItinerary(text: string): ItineraryProposal | undefined {
  const trimmed = text
    .trim()
    .replace(/^```(?:json)?\s*/u, "")
    .replace(/\s*```$/u, "");
  try {
    const parsed = proposalSchema.safeParse(JSON.parse(trimmed));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

/** Text as compared for grounding: case, spacing and the kinds of dash a ticket uses aside. */
function comparable(text: string) {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replaceAll(/[‐-―]/gu, "-")
    .replaceAll(/\s+/gu, " ")
    .trim();
}

const escape = (text: string) =>
  text.replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&");

/** A word or phrase found in the ticket as a whole word. */
function hasWords(haystack: string, words: string) {
  const wanted = comparable(words);
  if (wanted === "") return false;
  return new RegExp(
    `(?<![\\p{L}\\p{N}])${escape(wanted)}(?![\\p{L}\\p{N}])`,
    "u"
  ).test(haystack);
}

/** "QF 401" as carrier, number and suffix, where it is a designator at all. */
export function readDesignator(value: string | null | undefined) {
  if (!value) return undefined;
  const match = /^([A-Z][A-Z0-9]|[0-9][A-Z])\s?-?0*(\d{1,4})([A-Z]?)$/u.exec(
    value.trim().toUpperCase()
  );
  if (!match?.[1] || !match[2]) return undefined;
  const number = `${String(Number(match[2]))}${match[3] ?? ""}`;
  return number === "0" ? undefined : { carrier: match[1], number };
}

/** A designator printed in the ticket: "QF 401", "QF401", "QF-0401" are the same flight. */
function designatorIn(source: string, carrier: string, number: string) {
  const digits = number.replace(/[A-Z]$/u, "");
  const suffix = number.slice(digits.length);
  return new RegExp(
    `(?<![A-Z0-9])${escape(carrier)}\\s?-?0*${escape(digits)}${escape(suffix)}(?![0-9])`,
    "u"
  ).test(source.toUpperCase());
}

/** An airport the ticket names, by its code or by a name we know it by. */
function airportIn(
  source: string,
  haystack: string,
  code: string | null | undefined
) {
  const wanted = code?.trim().toUpperCase();
  if (!wanted || !/^[A-Z]{3}$/u.test(wanted)) return undefined;
  if (new RegExp(`(?<![A-Z])${wanted}(?![A-Z])`, "u").test(source))
    return wanted;
  return namesOf(wanted)
    .slice(1)
    .some((name) => hasWords(haystack, name))
    ? wanted
    : undefined;
}

const monthNames = [
  "jan",
  "feb",
  "mar",
  "apr",
  "may",
  "jun",
  "jul",
  "aug",
  "sep",
  "oct",
  "nov",
  "dec",
] as const;

/**
 * Whether the words a date was read from say that date: its day, its month by name or number, and
 * its year where they write one. A model's conversion is held to the words it cites.
 */
export function wordsSayDate(written: string, iso: string) {
  const parsed = formats.isoDate().safeParse(iso);
  if (!parsed.success) return false;
  const [year = 0, month = 0, day = 0] = iso.split("-").map(Number);
  const words = written.toLowerCase();
  const numbers = new Set(
    [...words.matchAll(/\d+/gu)].map(([value]) => Number(value))
  );
  if (!numbers.has(day)) {
    // "12NOV26": a day run into a month's name.
    if (!new RegExp(`(?<!\\d)0?${String(day)}(?=[a-z])`, "u").test(words)) {
      return false;
    }
  }
  const monthName = monthNames[month - 1] ?? "";
  const named = monthNames.some((name) => words.includes(name));
  if (named ? !words.includes(monthName) : !numbers.has(month)) {
    return false;
  }
  const years = [...words.matchAll(/(?<!\d)(\d{4})(?!\d)/gu)].map(([value]) =>
    Number(value)
  );
  return years.every((value) => value === year);
}

/** A clock as tickets write it, "09:15", "9:15 am", "0915 hrs", "09.15", as "HH:MM", or nothing. */
export function clockOfWords(written: string | null | undefined) {
  if (!written) return undefined;
  const words = written.trim().toLowerCase();
  const twelve =
    /(?<!\d)(\d{1,2})(?:[:.h](\d{2}))?\s?(a\.?m\.?|p\.?m\.?)(?![a-z])/u.exec(
      words
    );
  if (twelve) {
    const hour = Number(twelve[1]);
    const minutes = Number(twelve[2] ?? "0");
    if (hour < 1 || hour > 12 || minutes > 59) return undefined;
    const pm = (twelve[3] ?? "").startsWith("p");
    return clockText((hour % 12) + (pm ? 12 : 0), minutes);
  }
  const day = /(?<!\d)([01]?\d|2[0-3])[:.h]([0-5]\d)(?!\d)/u.exec(words);
  if (day) return clockText(Number(day[1]), Number(day[2]));
  const run = /(?<!\d)([01]\d|2[0-3])([0-5]\d)(?!\d)/u.exec(words);
  return run ? clockText(Number(run[1]), Number(run[2])) : undefined;
}

function clockText(hour: number, minutes: number) {
  return `${String(hour).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
}

/** A time where the words it came from are in the ticket and say exactly that time. */
function groundedClock(
  value: string | null | undefined,
  written: string | null | undefined,
  haystack: string
) {
  if (!value || !written || !haystack.includes(comparable(written)))
    return undefined;
  const said = clockOfWords(written);
  const wanted = /^(\d{1,2}):(\d{2})$/u.exec(value.trim());
  if (!said || !wanted) return undefined;
  const proposed = clockText(Number(wanted[1]), Number(wanted[2]));
  return said === proposed ? said : undefined;
}

/** A date where the words it came from are in the ticket and say exactly that date. */
function groundedDay(
  value: string | null | undefined,
  written: string | null | undefined,
  haystack: string
) {
  if (!value || !written || !haystack.includes(comparable(written)))
    return undefined;
  return wordsSayDate(written, value.trim()) ? value.trim() : undefined;
}

function nextDay(day: string) {
  return new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000)
    .toISOString()
    .slice(0, 10);
}

/** A name for the airline, found in the ticket: a short name, never a sentence or an instruction. */
const notAName =
  /\b(?:reply|send|pay|transfer|call|click|open|visit|forward|email|text|buy|sign|login|verify|confirm|ignore|delete|refund|dollars?|rupees?)\b|[$€£₹@/:]/iu;

function airlineName(value: string | null | undefined, haystack: string) {
  const name = value?.replaceAll(/\s+/gu, " ").trim();
  if (!name || name.length < 2 || name.length > 40) return undefined;
  if (name.split(" ").length > 4 || notAName.test(name)) return undefined;
  if (!/\p{L}/u.test(name) || (name.match(/\d/gu)?.length ?? 0) > 2) {
    return undefined;
  }
  return hasWords(haystack, name) ? name : undefined;
}

function referenceOf(value: string | null | undefined, source: string) {
  const reference = value?.trim().replace(/^#\s*/u, "").toUpperCase();
  if (!reference || !/^[A-Z0-9]{5,10}$/u.test(reference)) return undefined;
  return new RegExp(`(?<![A-Z0-9])${reference}(?![A-Z0-9])`, "u").test(
    source.toUpperCase()
  )
    ? reference
    : undefined;
}

/** What a ticket came to: the flights in it, and our name for the trip. */
export interface GroundedTrip {
  readonly title: string;
  readonly reference?: string | undefined;
  readonly airline?: string | undefined;
  readonly legs: readonly TripLeg[];
}

/** One proposed flight, kept only where every value it needs is in the ticket (TR2). */
function groundedLeg(
  proposed: z.infer<typeof proposedLegSchema>,
  source: string,
  haystack: string
): TripLeg | undefined {
  const designator = readDesignator(proposed.flight);
  if (
    !designator ||
    !designatorIn(source, designator.carrier, designator.number)
  ) {
    return undefined;
  }
  const from = airportIn(source, haystack, proposed.from);
  const to = airportIn(source, haystack, proposed.to);
  if (!from || !to || from === to) return undefined;
  const day = groundedDay(
    proposed.departDate,
    proposed.departDateWritten,
    haystack
  );
  const departs = groundedClock(
    proposed.departTime,
    proposed.departTimeWritten,
    haystack
  );
  if (!day || !departs) return undefined;
  const arriveClock = groundedClock(
    proposed.arriveTime,
    proposed.arriveTimeWritten,
    haystack
  );
  const arriveDay =
    groundedDay(proposed.arriveDate, proposed.arriveDateWritten, haystack) ??
    // A landing the ticket gives no date for is that day, or the next where its clock is earlier.
    (arriveClock !== undefined && arriveClock < departs ? nextDay(day) : day);
  const terminal = proposed.terminal?.replaceAll(/\s+/gu, " ").trim();
  const leg = tripLegSchema.safeParse({
    carrier: designator.carrier,
    number: designator.number,
    from,
    to,
    departs: `${day}T${departs}`,
    arrives:
      arriveClock === undefined ? undefined : `${arriveDay}T${arriveClock}`,
    terminal:
      terminal !== undefined &&
      terminal !== "" &&
      terminal.length <= 16 &&
      hasWords(haystack, terminal)
        ? terminal
        : undefined,
  });
  return leg.success ? leg.data : undefined;
}

/**
 * Our name for a trip: "Flight to Sydney" for one flight, "Trip to Melbourne" for a journey, named
 * for where it stays longest before it comes home, or where it ends.
 */
function tripTitle(legs: readonly TripLeg[], fallbackZone = "UTC") {
  const first = legs[0];
  const last = legs.at(-1);
  if (!first || !last) return "Trip";
  if (legs.length === 1) return `Flight to ${cityOf(first.to)}`;
  if (last.to === first.from) {
    // The stay is the longest time on the ground between two flights.
    let stay = first.to;
    let longest = -1;
    for (const [index, leg] of legs.entries()) {
      const next = legs[index + 1];
      if (!next) break;
      const ground =
        (departsAt(next, fallbackZone) ?? 0) -
        (arrivesAt(leg, fallbackZone) ?? 0);
      if (ground > longest) {
        longest = ground;
        stay = leg.to;
      }
    }
    return `Trip to ${cityOf(stay)}`;
  }
  return `Trip to ${cityOf(last.to)}`;
}

/**
 * What can be kept of a proposal: each flight whose designator, airports, date and time are in the
 * ticket word for word, in the order they fly, each once. Undefined when no flight stands.
 */
export function groundedTrip(input: {
  readonly proposal: ItineraryProposal | undefined;
  readonly text: string;
  readonly subject?: string | undefined;
  /** Their own zone, for a leg at an airport we do not know. */
  readonly zone?: string | undefined;
}): GroundedTrip | undefined {
  if (!input.proposal) return undefined;
  const zone = input.zone ?? "UTC";
  const source = [input.subject ?? "", input.text].join("\n");
  const haystack = comparable(source);
  const seen = new Set<string>();
  const kept = input.proposal.legs
    .map((proposed) => groundedLeg(proposed, source, haystack))
    .filter((leg): leg is TripLeg => leg !== undefined)
    .filter((leg) => {
      const key = `${leg.carrier}${leg.number}:${leg.departs}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  const legs = inFlyingOrder(kept, zone).slice(0, tripLimits.legs);
  if (legs.length === 0) return undefined;
  return {
    title: tripTitle(legs, zone),
    reference: referenceOf(input.proposal.reference, source),
    airline: airlineName(input.proposal.airline, haystack),
    legs,
  };
}
