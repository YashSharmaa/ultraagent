/**
 * An investor's thesis (8G; GAP-90, W-31, W-33): what they back, in their own words and as a few
 * criteria read from them, kept as a standing note they can see, change and forget. Every deck in
 * their deal flow is held up against it here, in code: its stage, its sector, where it is and the
 * size of its round each fit, miss or are not said, and a thing they never do puts a deck outside
 * whatever else it is. A model reads what a deck says; whether it fits is decided here. Pure.
 */
import { z } from "zod";

export const thesisStages = [
  "pre-seed",
  "seed",
  "series-a",
  "series-b",
  "series-c",
  "growth",
] as const;
export type ThesisStage = (typeof thesisStages)[number];

const term = z.string().trim().toLowerCase().min(1).max(60);

export const thesisCriteriaSchema = z.strictObject({
  stages: z.array(z.enum(thesisStages)).max(6).default([]),
  /** In their words, lower case: "b2b saas", "fintech", "climate". */
  sectors: z.array(term).max(20).default([]),
  /** Countries or regions, lower case: "india", "australia". */
  geographies: z.array(term).max(20).default([]),
  /** Their own cheque, in whole units of `currency`. */
  chequeMin: z.number().positive().optional(),
  chequeMax: z.number().positive().optional(),
  currency: z
    .string()
    .trim()
    .transform((code) => code.toUpperCase())
    .pipe(z.string().regex(/^[A-Z]{3}$/u))
    .default("USD"),
  /** What they never do: "crypto", "gambling". */
  exclude: z.array(term).max(20).default([]),
});
export type ThesisCriteria = z.infer<typeof thesisCriteriaSchema>;

/** A change said as what is added and what is dropped, so "add climate, drop fintech" is exact. */
export const thesisChangeSchema = z.strictObject({
  addStages: z.array(z.enum(thesisStages)).max(6).default([]),
  dropStages: z.array(z.enum(thesisStages)).max(6).default([]),
  addSectors: z.array(term).max(20).default([]),
  dropSectors: z.array(term).max(20).default([]),
  addGeographies: z.array(term).max(20).default([]),
  dropGeographies: z.array(term).max(20).default([]),
  addExclude: z.array(term).max(20).default([]),
  dropExclude: z.array(term).max(20).default([]),
  chequeMin: z.number().positive().optional(),
  chequeMax: z.number().positive().optional(),
});
export type ThesisChange = z.infer<typeof thesisChangeSchema>;

const unique = <T>(values: readonly T[]) => [...new Set(values)];

/** The criteria with a change made, nothing else touched. */
export function changedCriteria(
  criteria: ThesisCriteria,
  change: ThesisChange
): ThesisCriteria {
  const apply = <T>(
    held: readonly T[],
    add: readonly T[],
    drop: readonly T[]
  ) => unique([...held, ...add]).filter((value) => !drop.includes(value));
  return {
    ...criteria,
    stages: apply(criteria.stages, change.addStages, change.dropStages),
    sectors: apply(criteria.sectors, change.addSectors, change.dropSectors),
    geographies: apply(
      criteria.geographies,
      change.addGeographies,
      change.dropGeographies
    ),
    exclude: apply(criteria.exclude, change.addExclude, change.dropExclude),
    chequeMin: change.chequeMin ?? criteria.chequeMin,
    chequeMax: change.chequeMax ?? criteria.chequeMax,
  };
}

const stageWords: Readonly<Record<ThesisStage, string>> = {
  "pre-seed": "pre-seed",
  seed: "seed",
  "series-a": "Series A",
  "series-b": "Series B",
  "series-c": "Series C",
  growth: "growth",
};

function listed(items: readonly string[], joiner = "and") {
  if (items.length < 2) return items.join("");
  return `${items.slice(0, -1).join(", ")} ${joiner} ${items.at(-1) ?? ""}`;
}

const knownCase: ReadonlyMap<string, string> = new Map([
  ["b2b saas", "B2B SaaS"],
  ["saas", "SaaS"],
  ["ai", "AI"],
  ["us", "the US"],
  ["usa", "the US"],
  ["uk", "the UK"],
  ["india", "India"],
  ["australia", "Australia"],
  ["singapore", "Singapore"],
  ["new zealand", "New Zealand"],
  ["southeast asia", "Southeast Asia"],
  ["europe", "Europe"],
  ["d2c", "D2C"],
]);

const said = (word: string) => knownCase.get(word) ?? word;

/**
 * A whole number of money, as a person writes it: $100k, $1.5M, ₹50L stays in its own currency.
 * With no currency known, the figure alone (A2B12).
 */
export function moneyShort(amount: number, currency: string | undefined) {
  const symbol =
    currency === undefined
      ? ""
      : currency === "USD"
        ? "$"
        : currency === "INR"
          ? "₹"
          : currency === "AUD"
            ? "A$"
            : `${currency} `;
  if (amount >= 1_000_000) {
    const millions = amount / 1_000_000;
    return `${symbol}${Number.isInteger(millions) ? String(millions) : millions.toFixed(1)}M`;
  }
  if (amount >= 1000) return `${symbol}${String(Math.round(amount / 1000))}k`;
  return `${symbol}${String(Math.round(amount))}`;
}

/** The thesis said back in fixed words, from the criteria alone, so they can see what was kept. */
export function thesisSaid(criteria: ThesisCriteria) {
  const parts: string[] = [];
  if (criteria.stages.length > 0) {
    const stages = criteria.stages.map((stage) => stageWords[stage]);
    parts.push(listed(stages).replace(/^./u, (first) => first.toUpperCase()));
  }
  if (criteria.sectors.length > 0)
    parts.push(listed(criteria.sectors.map(said)));
  if (criteria.geographies.length > 0) {
    parts.push(`in ${listed(criteria.geographies.map(said))}`);
  }
  if (criteria.chequeMin !== undefined || criteria.chequeMax !== undefined) {
    const low =
      criteria.chequeMin === undefined
        ? undefined
        : moneyShort(criteria.chequeMin, criteria.currency);
    const high =
      criteria.chequeMax === undefined
        ? undefined
        : moneyShort(criteria.chequeMax, criteria.currency);
    parts.push(
      low && high
        ? `cheques of ${low} to ${high}`
        : low
          ? `cheques from ${low}`
          : `cheques up to ${high ?? ""}`
    );
  }
  if (criteria.exclude.length > 0) {
    parts.push(`never ${listed(criteria.exclude.map(said), "or")}`);
  }
  return parts.length === 0 ? "nothing yet" : `${parts.join("; ")}.`;
}

// Fit -------------------------------------------------------------------------------------------

/** What a deck says about itself, as far as fit goes. Each is undefined where it does not say. */
export interface DeckProfile {
  readonly stage: ThesisStage | undefined;
  readonly sectors: readonly string[];
  /** Where it is based or sells, as the deck says it. */
  readonly geography: string | undefined;
  /** The round it is raising, in whole units of `roundCurrency`. */
  readonly roundSize: number | undefined;
  readonly roundCurrency: string | undefined;
  /** Its own one line, for an exclusion that is said there and not in a sector. */
  readonly oneLine: string;
}

const deckFits = ["fits", "partly", "outside"] as const;
export type DeckFit = (typeof deckFits)[number];

export interface FitVerdict {
  readonly fit: DeckFit;
  /** One short reason, in fixed words. */
  readonly reason: string;
  /** For ranking within a fit: tests met, less tests missed, less tests not said. */
  readonly score: number;
}

/** Words that mean the same sector, both ways, so "payments" is fintech and "SaaS" is B2B SaaS. */
const sectorFamilies: readonly (readonly string[])[] = [
  [
    "b2b saas",
    "saas",
    "b2b",
    "software",
    "enterprise software",
    "vertical saas",
    "devtools",
    "developer tools",
    "sme",
    "smb",
  ],
  [
    "fintech",
    "payments",
    "banking",
    "lending",
    "credit",
    "insurtech",
    "wealthtech",
    "neobank",
    "fin tech",
  ],
  [
    "climate",
    "climate tech",
    "cleantech",
    "clean energy",
    "energy",
    "carbon",
    "sustainability",
    "ev",
    "electric vehicles",
    "solar",
  ],
  [
    "healthtech",
    "health",
    "healthcare",
    "medtech",
    "digital health",
    "biotech",
  ],
  ["ai", "artificial intelligence", "machine learning", "genai", "llm"],
  [
    "consumer",
    "d2c",
    "consumer apps",
    "marketplace",
    "e-commerce",
    "ecommerce",
  ],
  ["crypto", "web3", "blockchain", "defi", "nft", "token"],
  ["edtech", "education", "learning"],
  ["agritech", "agriculture", "food"],
  ["mobility", "logistics", "transport"],
];

function familyOf(word: string) {
  const clean = word.trim().toLowerCase();
  return sectorFamilies.find((family) =>
    family.some((member) => member === clean || clean.includes(member))
  );
}

/**
 * The words a deck could name a sector by: the sector itself and its family's ("payments" for
 * fintech). A sector stands on a card only where the deck's own words name it (XD4).
 */
export function sectorWords(sector: string): readonly string[] {
  const clean = sector.trim().toLowerCase();
  return [...new Set([clean, ...(familyOf(clean) ?? [])])];
}

function sameSector(left: string, right: string) {
  const a = left.trim().toLowerCase();
  const b = right.trim().toLowerCase();
  if (a === b || a.includes(b) || b.includes(a)) return true;
  const family = familyOf(a);
  return family !== undefined && family === familyOf(b);
}

/** Places that belong to a country or region the thesis names. */
const placeFamilies: readonly (readonly string[])[] = [
  [
    "india",
    "bengaluru",
    "bangalore",
    "mumbai",
    "delhi",
    "new delhi",
    "gurugram",
    "gurgaon",
    "pune",
    "hyderabad",
    "chennai",
    "noida",
    "kolkata",
  ],
  [
    "australia",
    "sydney",
    "melbourne",
    "brisbane",
    "perth",
    "adelaide",
    "canberra",
    "anz",
  ],
  [
    "us",
    "usa",
    "united states",
    "america",
    "san francisco",
    "new york",
    "nyc",
    "boston",
    "austin",
    "seattle",
    "los angeles",
    "silicon valley",
    "bay area",
  ],
  ["uk", "united kingdom", "london", "england", "manchester", "britain"],
  ["singapore", "sg"],
  ["new zealand", "auckland", "wellington", "nz"],
  [
    "southeast asia",
    "sea",
    "indonesia",
    "jakarta",
    "vietnam",
    "philippines",
    "malaysia",
    "thailand",
    "singapore",
  ],
  [
    "europe",
    "eu",
    "germany",
    "berlin",
    "france",
    "paris",
    "netherlands",
    "amsterdam",
    "spain",
    "uk",
    "london",
  ],
];

function samePlace(place: string, wanted: string) {
  const a = place.trim().toLowerCase();
  const b = wanted.trim().toLowerCase();
  if (a === b || a.includes(b)) return true;
  return placeFamilies.some(
    (family) =>
      family[0] === b &&
      family.some((member) => a === member || a.includes(member))
  );
}

/** A round so large that the largest cheque is under 2% of it is not one they would be in. */
const smallestShare = 0.02;

export function fitOf(criteria: ThesisCriteria, deck: DeckProfile): FitVerdict {
  const everything = [...deck.sectors, deck.oneLine].join(" ").toLowerCase();
  const never = criteria.exclude.find(
    (word) =>
      everything.includes(word) ||
      deck.sectors.some((sector) => sameSector(sector, word))
  );
  if (never !== undefined) {
    return {
      fit: "outside",
      reason: `it's ${said(never)}, which you never do`,
      score: -10,
    };
  }
  const met: string[] = [];
  const missed: string[] = [];
  const unsaid: string[] = [];
  if (criteria.stages.length > 0) {
    if (deck.stage === undefined) unsaid.push("its stage");
    else if (criteria.stages.includes(deck.stage))
      met.push(stageWords[deck.stage]);
    else missed.push(stageWords[deck.stage]);
  }
  if (criteria.sectors.length > 0) {
    const match = deck.sectors.find((sector) =>
      criteria.sectors.some((wanted) => sameSector(sector, wanted))
    );
    if (deck.sectors.length === 0) unsaid.push("its sector");
    else if (match !== undefined) met.push(said(match));
    else missed.push(said(deck.sectors[0] ?? "its sector"));
  }
  if (criteria.geographies.length > 0) {
    if (deck.geography === undefined) unsaid.push("where it is");
    else if (
      criteria.geographies.some((wanted) =>
        samePlace(deck.geography ?? "", wanted)
      )
    ) {
      met.push(`in ${deck.geography}`);
    } else missed.push(`in ${deck.geography}`);
  }
  if (criteria.chequeMax !== undefined && deck.roundSize !== undefined) {
    const comparable =
      deck.roundCurrency === undefined ||
      deck.roundCurrency === criteria.currency;
    if (comparable && criteria.chequeMax < deck.roundSize * smallestShare) {
      missed.push(
        `a ${moneyShort(deck.roundSize, deck.roundCurrency ?? criteria.currency)} round`
      );
    } else if (
      comparable &&
      criteria.chequeMin !== undefined &&
      deck.roundSize < criteria.chequeMin
    ) {
      missed.push(
        `a ${moneyShort(deck.roundSize, deck.roundCurrency ?? criteria.currency)} round`
      );
    } else if (comparable) {
      met.push(
        `a ${moneyShort(deck.roundSize, deck.roundCurrency ?? criteria.currency)} round`
      );
    }
  }
  const score = met.length * 3 - missed.length * 2 - unsaid.length;
  if (missed.length >= 2) {
    return {
      fit: "outside",
      reason: `${listed(missed)}, outside your thesis`,
      score,
    };
  }
  if (missed.length === 1) {
    return {
      fit: "partly",
      reason:
        met.length > 0
          ? `${listed(met)}, but ${missed[0] ?? ""}`
          : `${missed[0] ?? ""}, and the rest isn't said`,
      score,
    };
  }
  if (unsaid.length > 0) {
    return {
      fit: "partly",
      reason:
        met.length > 0
          ? `${listed(met)}; the deck doesn't say ${listed(unsaid)}`
          : `the deck doesn't say ${listed(unsaid)}`,
      score,
    };
  }
  return { fit: "fits", reason: listed(met), score };
}

/** Fits first, then partly, then outside; within each, the most tests met; then the newest. */
export function rankByFit<
  T extends { readonly verdict: FitVerdict; readonly receivedAt: number },
>(decks: readonly T[]): readonly T[] {
  const order: Readonly<Record<DeckFit, number>> = {
    fits: 0,
    partly: 1,
    outside: 2,
  };
  return decks.toSorted(
    (left, right) =>
      order[left.verdict.fit] - order[right.verdict.fit] ||
      right.verdict.score - left.verdict.score ||
      right.receivedAt - left.receivedAt
  );
}
