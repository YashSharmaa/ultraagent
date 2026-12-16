/**
 * Composio's list prices per tool call, read 2026-11-21 from composio.dev/pricing/platform (apps
 * plan 3.2), in millionths of a dollar. The class rides on `usage.route`. An own-app or key call is
 * priced at the paid rate although the first 100,000 a month are free, so it over-states a little;
 * the zero-retention add-on is added only to a call made under the proof, since only then is it on.
 * A class not listed here stays unknown, never zero.
 *
 * Re-read 2026-11-27 for the relay (OLK6): a proxied call is "billed as one tool call at the base
 * rate plus a small proxy add-on", "+$0.0002 per call", and "on Composio-managed apps, the managed
 * rate replaces the base rate". Hobby and Pro each include "Proxy execute 1K / month", which
 * "Counts toward your 100K tool calls"; past it, Pro bills the add-on. So a relayed call is its
 * class's price plus 200, and is never free: it over-states within the allowance, as an own call does.
 */
import type { CallUsage } from "@core/ports/common";

const appCallPrices = {
  readOn: "2026-11-27",
  perCallMicros: {
    own: 300,
    // Composio's own managed apps, by the price group its pricing page puts each in.
    "managed-premium": 2000,
    "managed-top": 10_000,
    "managed-other": 500,
  },
  zdrAddMicros: 100,
  proxyAddMicros: 200,
} as const;

export type AppPriceClass = keyof typeof appCallPrices.perCallMicros;

/** When the table above was read, for the dated price books (`compose/prices.ts`, OV7). */
export const appCallPriceBook = {
  readOn: appCallPrices.readOn,
  validUntil: {},
} as const;

/** Which managed group an app's slug is in, from the same page. */
const managedGroups: ReadonlyMap<string, AppPriceClass> = new Map([
  ["gmail", "managed-premium"],
  ["googlecalendar", "managed-premium"],
  ["googledrive", "managed-premium"],
  ["microsoft_teams", "managed-premium"],
  ["slack", "managed-premium"],
  ["hubspot", "managed-premium"],
  ["salesforce", "managed-top"],
  ["linkedin", "managed-top"],
]);

/** The class a call is billed in: an own app or key, or a managed app's group. */
export function priceClassOf(app: string, managed: boolean): AppPriceClass {
  return managed ? (managedGroups.get(app) ?? "managed-other") : "own";
}

/** Between a class and each add-on: a code character, which no class name holds. */
const routeSeparator = ".";

/**
 * `route` is `<class>[.proxy][.zdr]`: a relayed call (OLK6) and a call under the proof, each add-on
 * at most once and in that order. Every character is a code character, since `cost_daily` holds
 * the route to the code pattern and refused the `+` that stood here in v0.33.19 (CMC1, CMC2).
 */
export function routeOf(
  priceClass: AppPriceClass,
  zdr: boolean,
  proxy = false
) {
  return [
    priceClass,
    ...(proxy ? ["proxy"] : []),
    ...(zdr ? ["zdr"] : []),
  ].join(routeSeparator);
}

function isPriceClass(text: string): text is AppPriceClass {
  return Object.hasOwn(appCallPrices.perCallMicros, text);
}

/**
 * Every route `routeOf` makes, with its price per call: each class alone, relayed, under the proof
 * and both. A route not here, an add-on twice or out of order included, has no price.
 */
const routePrices: ReadonlyMap<string, number> = new Map(
  Object.keys(appCallPrices.perCallMicros)
    .filter(isPriceClass)
    .flatMap((priceClass) =>
      [false, true].flatMap((proxy) =>
        [false, true].map(
          (zdr) =>
            [
              routeOf(priceClass, zdr, proxy),
              appCallPrices.perCallMicros[priceClass] +
                (proxy ? appCallPrices.proxyAddMicros : 0) +
                (zdr ? appCallPrices.zdrAddMicros : 0),
            ] as const
        )
      )
    )
);

/** Every route a call of this adapter can carry, each of which the ledger's checks must take. */
export function appCallRoutes(): readonly string[] {
  return [...routePrices.keys()];
}

/** The price of one usage row, or undefined where it cannot be said. */
export function appCallPricing(usage: CallUsage): number | undefined {
  if (usage.kind !== "app-call" || usage.route === undefined) return undefined;
  if (usage.costMicros !== undefined) return usage.costMicros;
  const each = routePrices.get(usage.route);
  return each === undefined ? undefined : (usage.calls ?? 1) * each;
}
