/**
 * A model vendor's own list of the countries it serves, against ours (`global-sanctions/
 * track-vendor-list`). The list is data in `config/regimes/countries.json`. What reads the vendor's
 * page lives with the command that fetches it; this only compares, so it can be tested on its own.
 * A country we mark as served that the vendor no longer lists, in a market that can serve anyone,
 * or one a market of places alone seats from (CBA7), is what fails closed. Research readings for counsel, not legal advice. Decision LB4.
 */
import type { ControlPlane } from "../control-plane/types";

/** Fewer names than this and the page was not read, whatever it says. */
const fewestCountriesListed = 150;

const servingStatuses: ReadonlySet<string> = new Set([
  "internal",
  "beta",
  "live",
]);

export interface VendorListRow {
  readonly iso2: string;
  /** `unknown` is not served on the vendor's word, so it is never counted as dropped. */
  readonly openaiSupported: boolean | "unknown";
}

export function vendorListDiff(input: {
  /** The ISO codes the vendor's page lists today. */
  readonly listed: readonly string[];
  /** Names on the page that matched no country of ours. */
  readonly unmatched: readonly string[];
  readonly rows: readonly VendorListRow[];
  readonly plane: Pick<ControlPlane, "markets">;
}) {
  const listed = new Set(input.listed);
  const unreadable = input.listed.length < fewestCountriesListed;
  const dropped = input.rows
    .filter((row) => row.openaiSupported === true && !listed.has(row.iso2))
    .map((row) => row.iso2);
  const added = input.rows
    .filter((row) => row.openaiSupported !== true && listed.has(row.iso2))
    .map((row) => row.iso2);
  const marketOf = (iso2: string) =>
    Object.entries(input.plane.markets).find(([, market]) =>
      market.countries.includes(iso2)
    );
  // A market a market of places alone seats from serves its seated people, whatever it stands at
  // itself (CBA7): dropped there, it comes off that list as well.
  const seatedIn = (id: string) =>
    Object.entries(input.plane.markets)
      .filter(
        ([, market]) =>
          market.placesOnly && (market.beta.seatsFrom ?? []).includes(id)
      )
      .map(([home]) => home);
  // Dropped where a market could serve someone today: that market is held until a person looks.
  const hold = new Map<string, string[]>();
  const unseat: { readonly home: string; readonly market: string }[] = [];
  for (const iso2 of dropped) {
    const found = marketOf(iso2);
    if (!found) continue;
    const homes = seatedIn(found[0]);
    for (const home of homes) {
      if (
        !unseat.some((each) => each.home === home && each.market === found[0])
      ) {
        unseat.push({ home, market: found[0] });
      }
    }
    if (!servingStatuses.has(found[1].status) && homes.length === 0) continue;
    hold.set(found[0], [...(hold.get(found[0]) ?? []), iso2]);
  }
  return {
    unreadable,
    dropped,
    added,
    unmatched: [...input.unmatched],
    hold: [...hold].map(([market, countries]) => ({ market, countries })),
    /** Each market to take off a market of places alone's list (CBA7). */
    unseat,
    /** Anything a person must act on. An unreadable page fails closed as well. */
    failed: unreadable || hold.size > 0,
  };
}
