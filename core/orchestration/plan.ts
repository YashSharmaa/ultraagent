/**
 * One errand per goal (decision SXS2-P3b-1). The acceptance run's 19 asked for "a short trip for two:
 * ... the best value direct flights and a nice beachside stay in North Goa under ₹9,000 a night, and
 * give me the total", and got two separate answers over six minutes, no chosen stay and no total.
 * A plan is one root whose parts are of different kinds (the flights a flight search, the stay a
 * browser's), each its kind's own worker, and it answers once, when every part has ended or the
 * last part's deadline has passed, with what each part found, a total code works out from the
 * rows each part kept, and what did not finish named.
 *
 * Every total it says is true (decision SXS2-P3b-7): each price's whole is worked out from what its
 * page said it is for, in their own count of people and each stay's own nights; taxes a page said
 * are extra are said as not in it; a part that prices nothing (things to do, places to eat) is
 * left out rather than holding the rest back; and where there is no total, the reason given is the
 * one there is.
 *
 * The errand a plan's root is keeps its parts' kinds (`partKinds`), which outlive the root's own
 * words once it has ended, so a root is a plan by that alone (`planKindsOfJob`). Pure.
 */
import type { Money } from "../ports/booking/offers";
import { labelsForParts } from "../errands/words";
import { nightsBetween, wholeOf } from "../browser/price-basis";
import type { WholeMissing } from "../browser/price-basis";
import { sameName } from "../browser/read-options";
import type { KeptOptions } from "./report";

/** One part of a plan as it ended, for its answer. */
export interface PlanPart {
  /** The part's own label, in their words. */
  readonly label: string;
  /** The part's own kind: research, shopping, browser or flight. */
  readonly kind: string;
  /** Whether it finished: a part stopped at its deadline, failed or stopped is not finished. */
  readonly finished: boolean;
  /** The options its card was drawn from, as kept, where it kept any. */
  readonly options?: KeptOptions | undefined;
  /** The pick its answer settled, by name, where one stood (`SettledLead.pick.choice`). */
  readonly pickName?: string | undefined;
  /**
   * The number on its card its own kept words lead with, where they name one: a flight part names
   * its pick so, in a claim (`flightAssignment`'s third step), as a flight job's answer does.
   */
  readonly pickNumber?: number | undefined;
}

/** What their own words say of the whole plan: its people and, for a plan of one stay, its nights. */
export interface PlanAsked {
  readonly people?: number | undefined;
  readonly nights?: number | undefined;
}

/** A count the whole of one price was worked out with, as its working says it. */
interface PlanFactor {
  readonly count: number;
  readonly unit: "night" | "person";
}

/** A part's option the total takes, and what code worked out of it. */
interface PlanPick {
  readonly label: string;
  readonly title: string;
  /** Its number on its own card, from 1. */
  readonly number: number;
  /** It is the part's own pick, by its answer's name or its words' number; else its card's first. */
  readonly picked: boolean;
  /** The price as the card shows it. */
  readonly price: Money;
  /** The price for the whole of what the part is for, as code worked it out. */
  readonly whole: Money;
  /** The counts the whole is the price times, each more than one. */
  readonly factors: readonly PlanFactor[];
  readonly overBudget: boolean;
  /** The page said taxes are extra on this price: the total leaves them out, and says so. */
  readonly taxesExtra: boolean;
}

export type PlanSum =
  | {
      readonly outcome: "total";
      readonly total: Money;
      readonly picks: readonly PlanPick[];
    }
  | {
      readonly outcome: "none";
      /**
       * `open`: a part that could have priced did not finish. `unpriced`: a part the total needs
       * kept no option with a price. `currency`: the prices are in more than one currency. The rest
       * are why a price's whole is not known (`WholeMissing`).
       */
      readonly why: "open" | "unpriced" | "currency" | WholeMissing;
      /** The parts it names, by label. */
      readonly parts: readonly string[];
      /** What each part that has one would be counted as, for the lines that still name them. */
      readonly picks: readonly PlanPick[];
    }
  | {
      /** Fewer than two parts a total is made of: there is no total to give, and none is said. */
      readonly outcome: "nothing";
      readonly picks: readonly PlanPick[];
    };

/**
 * What a trip's total is made of: travel, a stay, tickets, a product, a ride. A table's or a place's
 * price ("₹1,500 for two") is what a meal there may cost, never part of what a trip costs to book.
 */
const totalled: ReadonlySet<string> = new Set([
  "flight",
  "stay",
  "event",
  "product",
  "ride",
]);

/** A part's option: its answer's pick by name, else its words' pick by number, else its card's first. */
function chosenOf(part: PlanPart) {
  const offers = part.options?.offers ?? [];
  const named =
    part.pickName === undefined
      ? -1
      : offers.findIndex((offer) => sameName(offer.title, part.pickName));
  const numbered =
    part.pickNumber !== undefined &&
    part.pickNumber >= 1 &&
    part.pickNumber <= offers.length
      ? part.pickNumber - 1
      : -1;
  const at = named === -1 ? numbered : named;
  const offer = offers[at === -1 ? 0 : at];
  return offer?.price === undefined
    ? undefined
    : { offer, number: (at === -1 ? 0 : at) + 1, picked: at !== -1 };
}

/** Whether a part is one a total is made of: it kept a card of what a trip costs, or is a flight search. */
function countsTowardTotal(part: PlanPart) {
  return part.options === undefined
    ? part.kind === "flight"
    : totalled.has(part.options.vertical);
}

/**
 * A plan's total, from the option each part's answer settled (else its card's first), every one's
 * whole worked out from its price's basis (`wholeOf`) in their own count of people and its own
 * stay's nights, in the one currency they share; or why there is none. Never a total over a part
 * that might have priced and did not finish, or that kept no price, never one across currencies,
 * and never one a basis code could not read for certain went into. A part that prices nothing for
 * a trip (research with no card, places to eat) is not one of it, and holds no total back.
 */
export function planSum(
  parts: readonly PlanPart[],
  asked: PlanAsked = {}
): PlanSum {
  const counted = parts.filter(
    (part) => part.finished && countsTowardTotal(part)
  );
  // A part still out could have priced, unless it is research: that never holds the rest back.
  const open = parts.filter(
    (part) => !part.finished && part.kind !== "research"
  );
  const stays = counted.filter((part) => part.options?.vertical === "stay");
  const picks: PlanPick[] = [];
  const missing: { readonly label: string; readonly why: WholeMissing }[] = [];
  for (const part of counted) {
    const chosen = chosenOf(part);
    if (chosen === undefined) continue;
    const { offer, number, picked } = chosen;
    const price = offer.price;
    if (price === undefined) continue;
    const basis = offer.priceBasis;
    const stay = part.options?.vertical === "stay";
    // Only a stay's own first and last days count its nights, never another stay's or a flight's;
    // their own words' nights only where the plan has that one stay.
    const nights = stay
      ? (nightsBetween(offer.startsAt, offer.endsAt?.slice(0, 10)) ??
        (stays.length === 1 ? asked.nights : undefined))
      : undefined;
    const worked = wholeOf(price.amountMinor, basis, {
      stay,
      nights,
      people: asked.people,
    });
    if ("missing" in worked) {
      missing.push({ label: part.label, why: worked.missing });
      continue;
    }
    const people = basis?.people ?? asked.people;
    const night = basis?.nights ?? nights;
    const factors: PlanFactor[] = [
      ...((basis?.per === "person" || basis?.mixed === true) &&
      people !== undefined
        ? [{ count: people, unit: "person" as const }]
        : []),
      ...((basis?.per === "night" || basis?.mixed === true) &&
      night !== undefined
        ? [{ count: night, unit: "night" as const }]
        : []),
    ].filter(({ count }) => count > 1);
    picks.push({
      label: part.label,
      title: offer.title,
      number,
      picked,
      price,
      whole: { amountMinor: worked.minor, currency: price.currency },
      factors,
      overBudget: offer.overBudget === true,
      taxesExtra: basis?.taxes === "excluded",
    });
  }
  if (open.length > 0 && open.length + counted.length >= 2) {
    return {
      outcome: "none",
      why: "open",
      parts: open.map(({ label }) => label),
      picks,
    };
  }
  if (counted.length < 2) return { outcome: "nothing", picks };
  const unpriced = counted
    .filter((part) => chosenOf(part) === undefined)
    .map(({ label }) => label);
  if (unpriced.length > 0) {
    return { outcome: "none", why: "unpriced", parts: unpriced, picks };
  }
  const currencies = new Set(
    counted.flatMap((part) => chosenOf(part)?.offer.price?.currency ?? [])
  );
  if (currencies.size !== 1) {
    return { outcome: "none", why: "currency", parts: [], picks };
  }
  const [first] = missing;
  if (first !== undefined) {
    return {
      outcome: "none",
      why: first.why,
      parts: missing
        .filter(({ why }) => why === first.why)
        .map(({ label }) => label),
      picks,
    };
  }
  const [currency = ""] = currencies;
  return {
    outcome: "total",
    total: {
      amountMinor: picks.reduce((sum, pick) => sum + pick.whole.amountMinor, 0),
      currency,
    },
    picks,
  };
}

/**
 * The kinds a plan's part may be: never a code job. A connector part reads their own records beside
 * research's parts, answered in the one message (OWN6), and what it read never reaches the plan's
 * page or file (SXS3-14, per part).
 */
const planKinds = [
  "research",
  "shopping",
  "browser",
  "flight",
  "connector",
] as const;
export type PlanKind = (typeof planKinds)[number];

/** Whether a kind may be a plan's part (OWN6): every kind but a code job. */
export function isPlanKind(kind: string): kind is PlanKind {
  return planKinds.some((each) => each === kind);
}

/** "[flight] ", "[Browser]": a part that opens with its kind, in brackets. */
const kindOpening = /^\s*\[\s*([a-z]+)\s*\]\s*/iu;

/** "Flights: best value ...": a label of a few words before the part's first colon. */
const labelOpening = /^([^:\n]{1,60}):\s+(\S[\s\S]*)$/u;

/**
 * One goal in parts of different kinds, as `start_task` takes it (decision SXS2-P3b-6): parts that
 * each open with their kind in brackets and their label, as "[flight] Flights: ...". It costs one
 * sentence of the tool's description and no field of its own, so every person's turn keeps its room
 * under the compaction line (XI2). `none`: no part opens so, and they are parts of one kind as
 * before. `partly`: some do and some do not, a kind no plan's part may be, or one part alone,
 * refused whole (fail closed). A label left out is the job's label cut into parts, or the part's
 * first words (`labelsForParts`).
 */
export function partsAsPlan(
  parts: readonly string[],
  label: string
):
  | { readonly outcome: "none" }
  | { readonly outcome: "partly" }
  | {
      readonly outcome: "plan";
      readonly parts: readonly {
        readonly kind: PlanKind;
        readonly label: string;
        readonly assignment: string;
      }[];
    } {
  const opened = parts.map((part) => kindOpening.exec(part));
  if (opened.every((match) => match === null)) return { outcome: "none" };
  const read = parts.flatMap((part, at) => {
    const match = opened[at];
    const kind = planKinds.find((each) => each === match?.[1]?.toLowerCase());
    if (match === null || match === undefined || kind === undefined) return [];
    const rest = part.slice(match[0].length).trim();
    const labelled = labelOpening.exec(rest);
    return [
      {
        kind,
        label: labelled?.[1]?.trim(),
        assignment: (labelled?.[2] ?? rest).trim(),
      },
    ];
  });
  if (
    read.length !== parts.length ||
    read.length < 2 ||
    read.some(({ assignment }) => assignment === "")
  ) {
    return { outcome: "partly" };
  }
  const fallback = labelsForParts(
    label,
    read.map(({ assignment }) => assignment)
  );
  return {
    outcome: "plan",
    parts: read.map((part, at) => ({
      kind: part.kind,
      label:
        part.label === undefined || part.label === ""
          ? // One label a part, always (`labelsForParts`): the part's own words where none came.
            (fallback[at] ?? part.assignment.slice(0, 60))
          : part.label,
      assignment: part.assignment,
    })),
  };
}
