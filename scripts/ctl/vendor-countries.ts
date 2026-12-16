/**
 * `pnpm ctl vendor-countries`: read the model vendor's public list of supported countries and
 * compare it with ours (`global-sanctions/track-vendor-list`). A country we serve that the list
 * no longer names, in a market that can serve anyone, exits 1 and is named, and `--apply` holds
 * that market at waitlist with an audited row, as a kill switch would. A page that cannot be read
 * fails the same way. Run it daily against the page, from a scheduled job of your own, so a change
 * reaches someone. One read-only fetch of a public page, nothing sent. Not legal advice. Decision
 * LB4.
 */
import { readFile } from "node:fs/promises";
import { countryTable } from "@config/regimes";
import { vendorListDiff } from "@core/compliance/vendor-countries";
import type { ControlPlane } from "@core/control-plane/types";

export const vendorCountriesUsage = `  vendor-countries [--from <saved page>] [--json] [--apply --reason "..."]
                                    The model vendor's country list against ours. Exit 1 when a
                                    served country is gone. --apply holds that market at waitlist`;

const listPage = "https://developers.openai.com/api/docs/supported-countries";

/** The page's own names for countries our table calls something else. */
const aliases = {
  "aland islands": "AX",
  "côte d'ivoire": "CI",
  "czechia (czech republic)": "CZ",
  "eswatini (swaziland)": "SZ",
  "holy see (vatican city)": "VA",
  "saint barthelemy": "BL",
  "saint helena": "SH",
  "timor-leste (east timor)": "TL",
  turkey: "TR",
  "ukraine (with certain exceptions)": "UA",
  "united states of america": "US",
} as const satisfies Readonly<Record<string, string>>;
const aliasOf: ReadonlyMap<string, string> = new Map(Object.entries(aliases));

function decoded(text: string) {
  return text
    .replaceAll("&amp;", "&")
    .replaceAll("&#39;", "'")
    .replaceAll("&rsquo;", "'")
    .replaceAll("’", "'")
    .trim();
}

/** The list items of the page's main article, as names. */
export function namesOnPage(page: string) {
  const start = page.indexOf('id="mainContent"');
  if (start === -1) return [];
  const end = page.indexOf("</article>", start);
  const article = page.slice(start, end === -1 ? undefined : end);
  return [...article.matchAll(/<li>([^<]{1,80})<\/li>/gu)].flatMap((match) =>
    match[1] ? [decoded(match[1])] : []
  );
}

export function listedCodes(names: readonly string[]) {
  const byName = new Map(
    countryTable.map((row) => [
      row.name.toLowerCase().replaceAll("’", "'"),
      row.iso2,
    ])
  );
  const listed: string[] = [];
  const unmatched: string[] = [];
  for (const name of names) {
    const key = name.toLowerCase();
    const iso2 = byName.get(key) ?? aliasOf.get(key);
    if (iso2) listed.push(iso2);
    else unmatched.push(name);
  }
  return { listed, unmatched };
}

export async function runVendorCountries(
  context: {
    readonly fetch?: typeof fetch;
    print(line: string): void;
  },
  plane: Pick<ControlPlane, "markets">,
  options: { readonly from: string | undefined; readonly json: boolean }
) {
  // A page nobody could fetch reads as empty, which fails closed below.
  const page = await (
    options.from
      ? readFile(options.from, "utf8")
      : (context.fetch ?? fetch)(listPage, {
          signal: AbortSignal.timeout(20_000),
        }).then((response) => response.text())
  ).catch(() => "");
  const { listed, unmatched } = listedCodes(namesOnPage(page));
  const diff = vendorListDiff({ listed, unmatched, rows: countryTable, plane });
  if (options.json) {
    context.print(
      JSON.stringify({ source: options.from ?? listPage, ...diff }, null, 2)
    );
  } else {
    context.print(
      `${String(listed.length)} countries listed at ${options.from ?? listPage}.`
    );
    if (diff.unreadable) {
      context.print(
        "The page could not be read as a list, so this fails closed."
      );
    }
    context.print(
      `marked served by us and not listed: ${diff.dropped.length === 0 ? "none" : diff.dropped.join(", ")}`
    );
    context.print(
      `listed and not marked served by us: ${diff.added.length === 0 ? "none" : diff.added.join(", ")}`
    );
    if (diff.unmatched.length > 0) {
      context.print(
        `names that matched no country: ${diff.unmatched.join(", ")}`
      );
    }
    for (const hold of diff.hold) {
      context.print(
        `HOLD ${hold.market}: it can serve people in ${hold.countries.join(", ")}, which the list no longer names.`
      );
    }
    for (const seat of diff.unseat) {
      context.print(
        `UNSEAT ${seat.market} from ${seat.home}: --apply stops its closed-beta places (markets.${seat.market}.beta.placesStopped), and everyone seated from it is turned away.`
      );
    }
  }
  return diff;
}
