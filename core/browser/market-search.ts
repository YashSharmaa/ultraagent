/**
 * A search opened in the person's market, not the browser's (decision RR8). The browser leaves from
 * wherever it runs (a machine in India, say), so a flight or hotel search there shows India's
 * results and rupees to someone in Sydney. A site that reads a country, a language and a currency
 * from its address (the control plane names its parameters, as `browser.flightSearch.marketParams`)
 * gets the market's own, on every page of that site the browser opens. Nothing a model wrote goes
 * in: the values are the market's, and an address that already says them keeps its own. Pure.
 */

/** The currency each served country pays in (ISO 4217), for a search's own money. */
const currencyByCountry: ReadonlyMap<string, string> = new Map([
  ["IN", "INR"],
  ["AU", "AUD"],
  ["US", "USD"],
  ["CA", "CAD"],
  ["GB", "GBP"],
  ["NZ", "NZD"],
  ["SG", "SGD"],
  ["AE", "AED"],
  ["JP", "JPY"],
  ["IE", "EUR"],
  ["DE", "EUR"],
  ["FR", "EUR"],
  ["ES", "EUR"],
  ["IT", "EUR"],
  ["NL", "EUR"],
  ["BE", "EUR"],
  ["AT", "EUR"],
  ["PT", "EUR"],
  ["FI", "EUR"],
  ["SE", "SEK"],
  ["NO", "NOK"],
  ["DK", "DKK"],
  ["CH", "CHF"],
  ["PL", "PLN"],
  ["BR", "BRL"],
  ["MX", "MXN"],
  ["ZA", "ZAR"],
  ["TR", "TRY"],
  ["KR", "KRW"],
  ["ID", "IDR"],
  ["VN", "VND"],
  ["TH", "THB"],
  ["MY", "MYR"],
  ["PH", "PHP"],
  ["HK", "HKD"],
]);

/** The currency a country pays in, or nothing for one not on the list (a fare watch's money). */
export function currencyOfCountry(country: string | undefined) {
  return country === undefined
    ? undefined
    : currencyByCountry.get(country.toUpperCase());
}

/** The parameters a site reads a country, a language and a currency from. */
export interface MarketParams {
  readonly country?: string | undefined;
  readonly language?: string | undefined;
  readonly currency?: string | undefined;
}

/**
 * The address with the market's country, language and currency added, when it is on the same site
 * (origin) as `site` and does not say them already. Anything else comes back as it was.
 */
export function inTheirMarket(
  address: string,
  site: { readonly address: string; readonly marketParams?: MarketParams },
  market: { readonly countries: readonly string[] }
) {
  const params = site.marketParams;
  if (params === undefined) return address;
  let url: URL;
  let own: URL;
  try {
    url = new URL(address);
    own = new URL(site.address);
  } catch {
    return address;
  }
  if (url.origin !== own.origin) return address;
  const country = market.countries[0]?.toUpperCase();
  const values: readonly (readonly [string | undefined, string | undefined])[] =
    [
      [params.country, country],
      [params.language, "en"],
      [
        params.currency,
        country === undefined ? undefined : currencyByCountry.get(country),
      ],
    ];
  for (const [name, value] of values) {
    if (name === undefined || value === undefined) continue;
    if (!url.searchParams.has(name)) url.searchParams.set(name, value);
  }
  return url.href;
}

/** "near 110001", "near me", "near my location": a place search defaulted to where it runs. */
const nearWhereItRuns =
  /(?<![\p{L}\p{N}])near\s+(?:me|my location|your location|current location|\d{4,6})(?![\p{L}\p{N}])/iu;

/**
 * Whether a place search reads as near wherever the browser is, rather than the place they named
 * (decision RR8): Google Hotels searched "near" the browser's own PIN code, on the live audit's
 * hotel asks. Read off the address's own query and the page's search boxes. The words are said back
 * only to the worker, never in a picture's caption.
 */
export function searchedNearTheBrowser(page: {
  readonly url: string;
  readonly elements: readonly {
    readonly role: string;
    readonly value?: string | undefined;
  }[];
}) {
  let values: string[] = [];
  try {
    values = [...new URL(page.url).searchParams.values()];
  } catch {
    // An address that does not parse holds no query.
  }
  const boxes = page.elements
    .filter((element) => /^(?:textbox|combobox|searchbox)$/u.test(element.role))
    .map((element) => element.value ?? "");
  return [...values, ...boxes].some((value) => nearWhereItRuns.test(value));
}
