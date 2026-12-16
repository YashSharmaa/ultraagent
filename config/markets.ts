/**
 * Every country as a market, from the seed table rather than 249 hand-written blocks. A row
 * says its status, wave and regimes, and three tables say the rest: `__default__` for anywhere
 * not held or denied, `__held__` and `__deny__`. What is special about a market goes in
 * `specifics` in `config/control-plane.ts`, and a sub-national key such as `us-ny` overrides
 * its country. Readings for counsel, not legal advice. See docs/architecture.md section 13.
 */
import type { ControlPlaneInput } from "@core/control-plane/types";
import { countryTable } from "./regimes";

type MarketInput = ControlPlaneInput["markets"][string];
type CountryRow = (typeof countryTable)[number];

/** What a market would serve with, the same everywhere until a market says otherwise. */
type MarketBase = Pick<
  MarketInput,
  "stack" | "channels" | "features" | "dataPolicy" | "disclosure" | "reviewBy"
>;

const openaiSupportedList =
  "https://developers.openai.com/api/docs/supported-countries";

/** What a place with no researched law carries, so an empty list can never read as none. */
export const unreviewedRegimes = [
  "global-sanctions",
  "iso27001",
  "iso27701",
  "iso42001",
  "pci-dss",
  "soc2",
  "local-law-unreviewed",
];

/**
 * The places grouped into one market, because their numbers cannot be split from each other
 * or because they open together (decision 35). Every other held row joins the EU's. France's
 * overseas regions are the EU's in law and not in Meta's list of WhatsApp lanes, which goes by
 * calling code (+262, +590, +594, +596), so they are a market of their own, held as the EU is,
 * and WhatsApp's general-purpose rule does not reach them (decisions RBC8, RBV).
 */
const heldGroups = new Map([
  ["GB", "uk"],
  ["GG", "uk"],
  ["IM", "uk"],
  ["JE", "uk"],
  ["CH", "ch"],
  ["BL", "fr-overseas"],
  ["GF", "fr-overseas"],
  ["GP", "fr-overseas"],
  ["MF", "fr-overseas"],
  ["MQ", "fr-overseas"],
  ["RE", "fr-overseas"],
  ["YT", "fr-overseas"],
]);

function marketIdOf(row: CountryRow) {
  if (row.recommendedStatus !== "hold") return row.iso2.toLowerCase();
  return heldGroups.get(row.iso2) ?? "eu";
}

function holdsOf(row: CountryRow): NonNullable<MarketInput["holds"]> {
  if (row.openaiSupported === false) {
    return [
      {
        id: "vendor-unsupported",
        ceiling: "deny",
        reason: `Refused before any model call. ${row.reason}`,
        source: openaiSupportedList,
      },
    ];
  }
  return row.openaiSupported === "unknown"
    ? [
        {
          id: "vendor-list-unknown",
          ceiling: "waitlist",
          reason: `${row.name} is not named on OpenAI's list. It stays on waitlist until OpenAI's list names it.`,
          source: openaiSupportedList,
        },
      ]
    : [];
}

/** One market per row, or one row's share of a group. */
function rowMarket(row: CountryRow): Partial<MarketInput> {
  const status =
    row.recommendedStatus === "beta" ? "waitlist" : row.recommendedStatus;
  return {
    status,
    // Nothing starts above waitlist. What the research recommends is where it goes next.
    target: row.recommendedStatus === "beta" ? "beta" : undefined,
    wave: row.wave,
    regimes: row.regimes,
    countries: [row.iso2],
    holds: holdsOf(row),
  };
}

function uniqueHolds(holds: NonNullable<MarketInput["holds"]>) {
  const seen = new Map<string, (typeof holds)[number]>();
  for (const hold of holds) {
    const held = seen.get(hold.id);
    seen.set(
      hold.id,
      held && held.reason !== hold.reason
        ? {
            ...hold,
            reason:
              "Parts of this market are not named on OpenAI's list. They stay on waitlist until OpenAI's list names them.",
          }
        : hold
    );
  }
  return [...seen.values()];
}

/** The rows of one market, as one entry: the union of their regimes, so it fails closed. */
function groupRows(rows: readonly CountryRow[]): Partial<MarketInput> {
  const [first] = rows;
  if (!first) return {};
  const parts = rows.map(rowMarket);
  return {
    ...parts[0],
    wave: first.wave,
    regimes: [...new Set(rows.flatMap((row) => row.regimes))],
    countries: rows.map((row) => row.iso2),
    holds: uniqueHolds(parts.flatMap((part) => part.holds ?? [])),
  };
}

export function buildMarkets(input: {
  /** What a market serves with when it opens, and the tables' common values. */
  readonly base: MarketBase;
  /** `__held__`, and each held market, on top of `base`. */
  readonly held: Partial<MarketInput>;
  /** `__deny__`, and each denied market, on top of `base`. */
  readonly denied: Partial<MarketInput>;
  /** What is special about a market, by its id. This is what a person edits. */
  readonly specifics: Readonly<Record<string, Partial<MarketInput>>>;
}): ControlPlaneInput["markets"] {
  const { base, held, denied, specifics } = input;
  const byMarket = new Map<string, CountryRow[]>();
  for (const row of countryTable) {
    const id = marketIdOf(row);
    byMarket.set(id, [...(byMarket.get(id) ?? []), row]);
  }

  const markets: ControlPlaneInput["markets"] = {
    // A number lands here only where the phone library names a country no row does (Ascension,
    // Tristan da Cunha). Kosovo has a row of its own (OBR2). No source raises this table (OBR2).
    __default__: {
      ...base,
      status: "waitlist",
      countries: [],
      regimes: unreviewedRegimes,
      decline: { mode: "waitlist" },
    },
    __held__: {
      ...base,
      ...held,
      status: "hold",
      countries: [],
      regimes: unreviewedRegimes,
      decline: { mode: "no_capture" },
    },
    __deny__: {
      ...base,
      ...denied,
      status: "deny",
      countries: [],
      regimes: ["global-sanctions", "local-law-unreviewed"],
      decline: { mode: "refuse" },
    },
  };

  for (const [id, rows] of byMarket) {
    const group = groupRows(rows);
    const table =
      group.status === "hold" ? held : group.status === "deny" ? denied : {};
    markets[id] = {
      ...base,
      ...table,
      status: "waitlist",
      countries: [],
      ...group,
      decline: {
        mode:
          group.status === "hold"
            ? "no_capture"
            : group.status === "deny"
              ? "refuse"
              : "waitlist",
      },
      ...specifics[id],
    };
  }

  // Markets no row names: sub-national keys, and the dev market.
  for (const [id, specific] of Object.entries(specifics)) {
    if (byMarket.has(id)) continue;
    const parentId = specific.subdivision?.of;
    const parent = parentId ? markets[parentId] : undefined;
    markets[id] = {
      ...base,
      status: "waitlist",
      countries: [],
      ...parent,
      // Which model reads the founders' words is named market by market, so a subdivision never
      // takes its parent's internal stack unless its own block names one (decision BM1).
      internalStack: undefined,
      ...specific,
    };
  }

  // What the file reads every market as for a closed-beta place (CBA14), read once from the markets
  // as built, and carried on each so the plane can follow it where it cannot read this file.
  const readings = new Map(
    Object.keys(markets).map((id) => [
      id,
      placeReading({ markets, specifics, base }, id).kind,
    ])
  );
  const seatsFrom = [...readings]
    .filter(([, each]) => each === "seatable")
    .map(([each]) => each)
    .toSorted();
  for (const [id, market] of Object.entries(markets)) {
    const kind = readings.get(id);
    const beta = {
      allowlist: [],
      ...market.beta,
      reading:
        kind === "seatable"
          ? ("seat" as const)
          : kind === "own"
            ? ("own" as const)
            : ("refused" as const),
    };
    // A market of places alone seats testers from every market the file reads as a seat (CBA14).
    markets[id] = {
      ...market,
      beta: market.placesOnly === true ? { ...beta, seatsFrom } : beta,
    };
  }
  return markets;
}

/** The parts of the file a seatable market may say about itself, and no more (CBA2). */
const seatableSpecifics: ReadonlySet<string> = new Set(["beta", "safety"]);
const reservedTables: ReadonlySet<string> = new Set([
  "__default__",
  "__held__",
  "__deny__",
]);

type SeatInput = Pick<
  Parameters<typeof buildMarkets>[0],
  "specifics" | "base"
> & {
  readonly markets: ControlPlaneInput["markets"];
};

/**
 * Why the numbers of this market cannot be seated in the file's market of places alone, in plain
 * words, or nothing when they can (decision CBA2). Seatable means a place with nothing about it
 * read or held: one country with a row, standing at `waitlist` with no next step, no hold of any
 * ceiling, only the unreviewed regimes, the launch data policy, nothing in the file but a crisis
 * line and a beta block, no sanction of any kind, and on the model vendor's list. A law that was
 * read, a hold, a sanction or a vendor's silence each keeps its people out, so seating them could
 * never drop a rule someone wrote down. `pnpm ctl beta accept` prints these.
 */
function seatReasons(input: SeatInput, id: string): readonly string[] {
  if (reservedTables.has(id)) {
    return [
      "it is not a country's market: a number lands here only where no market names its country",
    ];
  }
  const market = Object.hasOwn(input.markets, id)
    ? input.markets[id]
    : undefined;
  if (market === undefined) return ["no market has that name"];
  if (market.placesOnly === true) return ["it is the market of places itself"];
  const reasons: string[] = [];
  const { countries } = market;
  const row =
    countries.length === 1
      ? countryTable.find((each) => each.iso2 === countries[0])
      : undefined;
  if (countries.length !== 1 || market.subdivision !== undefined) {
    reasons.push(
      "it is a group of countries or a part of one, not one country"
    );
  }
  if (market.status !== "waitlist") {
    reasons.push(`it stands at ${market.status} in the file`);
  }
  if (market.target !== undefined) {
    reasons.push(
      `the file names its next step (${market.target}), so its law has been read: it takes its own testers by a reviewed change`
    );
  }
  const holds = market.holds ?? [];
  if (holds.length > 0) {
    reasons.push(
      `it is held (${holds.map((hold) => `${hold.id}, up to ${hold.ceiling}`).join("; ")})`
    );
  }
  const read = (market.regimes ?? []).filter(
    (regime) => !unreviewedRegimes.includes(regime)
  );
  if (read.length > 0) {
    reasons.push(
      `its law has been read (${read.join(", ")}): seating it elsewhere would drop those rules, so it takes its own testers by a reviewed change`
    );
  }
  if (
    JSON.stringify(market.dataPolicy) !== JSON.stringify(input.base.dataPolicy)
  ) {
    reasons.push("its data policy is not the launch default");
  }
  const specific = Object.hasOwn(input.specifics, id)
    ? input.specifics[id]
    : undefined;
  const extra = Object.keys(specific ?? {}).filter(
    (key) => !seatableSpecifics.has(key)
  );
  const safety = Object.keys(specific?.safety ?? {}).filter(
    (key) => key !== "crisisResource"
  );
  if (extra.length > 0 || safety.length > 0) {
    reasons.push(
      `the file says more about it (${[...extra, ...safety.map((key) => `safety.${key}`)].join(", ")})`
    );
  }
  if (row === undefined && countries.length === 1) {
    reasons.push("its country has no row in the country table");
  }
  if (row !== undefined && row.sanctioned !== "none") {
    reasons.push(
      `a sanctions regime reaches it (${row.sanctioned}), and screening it needs counsel's method`
    );
  }
  if (row !== undefined && row.openaiSupported !== true) {
    reasons.push(
      row.openaiSupported === false
        ? "the model vendor does not serve it"
        : "the model vendor's list does not confirm it"
    );
  }
  return reasons;
}

/**
 * What `pnpm ctl beta accept` may do with a number from this market, as the file reads it (the
 * founder's ruling of 2026-12-07, decision CBA14): refused where a sanctions regime reaches it, fully
 * or partly, where the model vendor refuses it, or where it is no country's market; a place in the
 * person's own market, keeping every rule of its own, where the file read its law, its data policy at
 * rest and for account data is the launch default's, and nothing holds it (a market standing at
 * `internal` or `beta` at run time takes its own testers whatever this says, `placeFor`); and a seat
 * in the market of places alone for everything else: the seatable countries, every held market, a
 * stricter reading of residency, and a country the vendor's list does not confirm. A seat needs
 * nothing of the person's own market to open. The refusals are refused by every source but a
 * reviewed change of the file, and the plain reason says so.
 */
export type PlaceReading =
  | { readonly kind: "seatable" }
  | { readonly kind: "own" }
  | {
      readonly kind: "sanctions" | "vendor" | "denied" | "not_a_country";
      readonly reasons: readonly string[];
    };

export function placeReading(input: SeatInput, id: string): PlaceReading {
  const market = Object.hasOwn(input.markets, id)
    ? input.markets[id]
    : undefined;
  if (market === undefined) {
    return { kind: "not_a_country", reasons: ["no market has that name"] };
  }
  if (
    reservedTables.has(id) ||
    market.placesOnly === true ||
    market.devOnly === true ||
    market.countries.length === 0
  ) {
    return {
      kind: "not_a_country",
      reasons:
        market.placesOnly === true
          ? ["it is the market of places alone itself"]
          : [
              "it is not a country's market: a number lands here only where no market names its country",
            ],
    };
  }
  const parentId = market.subdivision?.of;
  const parent =
    parentId !== undefined && Object.hasOwn(input.markets, parentId)
      ? input.markets[parentId]
      : undefined;
  const rows = market.countries.flatMap((country) => {
    const row = countryTable.find((each) => each.iso2 === country);
    return row === undefined ? [] : [row];
  });
  const sanctioned = rows.filter((row) => row.sanctioned !== "none");
  if (sanctioned.length > 0) {
    return {
      kind: "sanctions",
      reasons: [
        `a sanctions regime reaches it (${[...new Set(sanctioned.map((row) => row.sanctioned))].join(", ")}): the founders keep every sanctioned country out, fully or partly (their ruling of 2026-12-07)`,
      ],
    };
  }
  if (rows.some((row) => row.openaiSupported === false)) {
    return {
      kind: "vendor",
      reasons: [
        "the model vendor does not serve it, so the product cannot run there under the vendor's terms",
      ],
    };
  }
  const holds = [...(market.holds ?? []), ...(parent?.holds ?? [])];
  if (
    market.status === "deny" ||
    parent?.status === "deny" ||
    holds.some((hold) => hold.ceiling === "deny")
  ) {
    return {
      kind: "denied",
      reasons: [
        "it stands at deny in the file, which nothing but a reviewed change of the file can open (C3)",
      ],
    };
  }
  const held =
    holds.length > 0 || market.status === "hold" || parent?.status === "hold";
  const plain =
    JSON.stringify(market.dataPolicy.allowAtRestIn) ===
      JSON.stringify(input.base.dataPolicy.allowAtRestIn) &&
    JSON.stringify(market.dataPolicy.allowMetadataIn) ===
      JSON.stringify(input.base.dataPolicy.allowMetadataIn);
  return !held && plain && seatReasons(input, id).length > 0
    ? { kind: "own" }
    : { kind: "seatable" };
}
