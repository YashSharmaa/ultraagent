/**
 * Which group a call, a span or a point came from (decision OV26): the founders, testers, the
 * public, synthetic runs, or nobody. It names a group, never a person, and it is computed once
 * where a turn is admitted and carried on the trace like `work`.
 *
 * It keeps the founders' own testing out of the testers' figures for good: from `beta`, a
 * default view leaves `founder` out, and every rollup kept 25 months keeps the dimension.
 */
import type { MarketStatus } from "../control-plane/types";

export const populations = [
  "founder",
  "tester",
  "public",
  "synthetic",
  "none",
] as const;
export type Population = (typeof populations)[number];

const populationSet: ReadonlySet<string> = new Set(populations);

export function isPopulation(
  value: string | null | undefined
): value is Population {
  return value !== undefined && value !== null && populationSet.has(value);
}

/**
 * The channels nobody real is on: the simulator that e2e runs and the stress harness drive. A
 * person can never reach it from a phone, so whoever is there is synthetic.
 */
const syntheticChannels: ReadonlySet<string> = new Set(["simulator"]);

/**
 * The population of one subject in one market, pure. The founders are whoever the deployment
 * lists in INTERNAL_SUBJECTS; a synthetic subject is one on a synthetic channel or on the closed
 * list beside it; anyone else is a tester while their market stands below `live`.
 */
export function populationOf(input: {
  readonly subject: string | undefined;
  readonly standing: MarketStatus | undefined;
  /** The hashes in INTERNAL_SUBJECTS. */
  readonly internal: ReadonlySet<string>;
  readonly channel?: string | undefined;
  /** Subjects a synthetic run uses on a real channel, where there are any. */
  readonly synthetic?: ReadonlySet<string> | undefined;
}): Population {
  if (!input.subject) return "none";
  if (input.internal.has(input.subject)) return "founder";
  if (
    (input.channel !== undefined && syntheticChannels.has(input.channel)) ||
    input.synthetic?.has(input.subject) === true
  ) {
    return "synthetic";
  }
  return input.standing === "live" ? "public" : "tester";
}

/**
 * Which populations a view counts when nobody asks (plan 3.3.1). At `internal` the founders are
 * the only people there, so a view without them would be empty: it counts everyone but synthetic
 * runs. From `beta` the testers and the public are the default, and the founders, synthetic runs
 * and the deployment's own work appear only when asked for.
 */
export function defaultPopulations(
  standing: MarketStatus | undefined
): readonly Population[] {
  return standing === "beta" || standing === "live"
    ? ["tester", "public"]
    : ["founder", "tester", "public", "none"];
}

/**
 * The populations a view counts by default, for one market or for the whole cell. A cell-wide
 * view takes the highest standing any market serves at, so the founders leave the default as
 * soon as any market has testers in it.
 */
export function viewPopulations(
  markets: Readonly<
    Record<
      string,
      { readonly status: MarketStatus; readonly devOnly?: boolean | undefined }
    >
  >,
  market: string | undefined
): readonly Population[] {
  if (market !== undefined) {
    return defaultPopulations(
      Object.hasOwn(markets, market) ? markets[market]?.status : undefined
    );
  }
  // A development market serves nobody real, whatever it stands at.
  const standings = new Set(
    Object.values(markets)
      .filter((entry) => entry.devOnly !== true)
      .map((entry) => entry.status)
  );
  return defaultPopulations(
    standings.has("live") ? "live" : standings.has("beta") ? "beta" : "internal"
  );
}

/**
 * The markets where nobody needs hiding from the founders (OV10): at `internal`, only they and the
 * closed-beta testers who stand with them are there, as the default view already counts them
 * (`defaultPopulations`). The company's numbers show those markets' days whatever their size.
 * Every other market keeps the floor (TP-SMALL-CELLS, DY5): one at `beta` or `live` serves testers
 * and the public, and one at `waitlist`, `off`, `hold` or `deny` serves nobody now but may hold days
 * of people from when it served them (decision OPH25).
 */
export function foundersOnlyMarkets(
  markets: Readonly<Record<string, { readonly status: MarketStatus }>>
): readonly string[] {
  return Object.entries(markets)
    .filter(([, entry]) => entry.status === "internal")
    .map(([market]) => market)
    .toSorted();
}
