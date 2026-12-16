/**
 * The food delivery providers of the US, Australia and India, best route first (round 2b, builder
 * FD, decision FDL1), in the order most people there use them. Data only: the adapters and the
 * site profiles hold the routes, and this says which exist for whom and what each still needs,
 * so the doctor can name it (integration request FD-5).
 *
 * Routes: `partner` is an API or MCP server open to outside agents; `site` is the person's own
 * account through our browser; `link` opens the provider's app with one tap. Menulog closed in
 * Australia on 26 November 2025 and sent its customers to Uber Eats, so it is kept as closed and
 * answered with Uber Eats.
 */
import type { OnDemandRoute } from "../../ports/booking/on-demand";
import type { FoodSiteId } from "./profiles";

interface FoodProvider {
  readonly id: string;
  readonly name: string;
  /** ISO 3166 alpha-2 to its place in that market by how many people use it, 1 the most. */
  readonly rank: Readonly<Record<string, number>>;
  readonly status: "live" | "closed";
  /** For a closed one: the provider that took its customers. */
  readonly successor?: string | undefined;
  readonly routes: readonly {
    readonly route: OnDemandRoute;
    /** The adapter id, or the site profile's id for `site`. */
    readonly by: string;
    /** What must happen before it can run: a key, an agreement, the person's own sign-in. */
    readonly needs: readonly string[];
  }[];
}

export const foodProviders: readonly FoodProvider[] = [
  {
    id: "doordash",
    name: "DoorDash",
    rank: { US: 1, AU: 2 },
    status: "live",
    routes: [
      {
        route: "site",
        by: "doordash" satisfies FoodSiteId,
        needs: [
          "the person's own DoorDash sign-in",
          "counsel: terms on automated use of a person's account",
        ],
      },
      { route: "link", by: "doordash-food-link", needs: [] },
    ],
  },
  {
    id: "ubereats",
    name: "Uber Eats",
    rank: { US: 2, AU: 1 },
    status: "live",
    routes: [
      {
        route: "site",
        by: "ubereats" satisfies FoodSiteId,
        needs: [
          "the person's own Uber sign-in",
          "counsel: terms on automated use of a person's account",
        ],
      },
      { route: "link", by: "ubereats-food-link", needs: [] },
    ],
  },
  {
    id: "grubhub",
    name: "Grubhub",
    rank: { US: 3 },
    status: "live",
    routes: [
      {
        route: "site",
        by: "grubhub" satisfies FoodSiteId,
        needs: [
          "the person's own Grubhub sign-in",
          "counsel: terms on automated use of a person's account",
        ],
      },
      { route: "link", by: "grubhub-food-link", needs: [] },
    ],
  },
  {
    id: "menulog",
    name: "Menulog",
    rank: { AU: 3 },
    status: "closed",
    successor: "ubereats",
    routes: [],
  },
  {
    id: "zomato",
    name: "Zomato",
    rank: { IN: 1 },
    status: "live",
    routes: [
      {
        route: "site",
        by: "zomato" satisfies FoodSiteId,
        needs: [
          "the person's own Zomato sign-in",
          "counsel: terms on automated use of a person's account",
        ],
      },
      { route: "link", by: "zomato-food-link", needs: [] },
    ],
  },
  {
    id: "swiggy",
    name: "Swiggy",
    rank: { IN: 2 },
    status: "live",
    routes: [
      {
        route: "partner",
        by: "swiggy-food",
        needs: [
          "SWIGGY_MCP_CLIENT_ID",
          "Swiggy Builders Club production approval",
          "the person's own Swiggy sign-in",
        ],
      },
      {
        route: "site",
        by: "swiggy" satisfies FoodSiteId,
        needs: [
          "the person's own Swiggy sign-in",
          "counsel: terms on automated use of a person's account",
        ],
      },
      { route: "link", by: "swiggy-food", needs: [] },
    ],
  },
  {
    id: "magicpin",
    name: "magicpin",
    rank: { IN: 3 },
    status: "live",
    routes: [
      {
        route: "site",
        by: "magicpin" satisfies FoodSiteId,
        needs: [
          "the person's own magicpin sign-in",
          "counsel: terms on automated use of a person's account",
        ],
      },
      { route: "link", by: "magicpin-food-link", needs: [] },
    ],
  },
];

/** The live providers in a country, most used first; a closed one answers with its successor. */
export function foodProvidersIn(country: string): readonly FoodProvider[] {
  return foodProviders
    .filter((one) => one.status === "live" && one.rank[country] !== undefined)
    .toSorted((a, b) => (a.rank[country] ?? 99) - (b.rank[country] ?? 99));
}

/** A provider asked for by name: itself, or for a closed one, the one that took its customers. */
export function foodProviderFor(
  id: string
):
  | { readonly provider: FoodProvider; readonly closed?: string | undefined }
  | undefined {
  const found = foodProviders.find((one) => one.id === id);
  if (!found) return undefined;
  if (found.status === "live") return { provider: found };
  const next = foodProviders.find((one) => one.id === found.successor);
  return next ? { provider: next, closed: found.name } : undefined;
}

/**
 * What each provider's best route still needs here: environment names that are not set, then the
 * agreements and sign-ins. Empty when the best route can run.
 */
export function foodRouteGaps(
  env: Readonly<Record<string, string | undefined>>
) {
  return foodProviders
    .filter((one) => one.status === "live")
    .map((one) => {
      const best = one.routes[0];
      const missing = (best?.needs ?? []).filter(
        (need) => !/^[A-Z][A-Z0-9_]+$/u.test(need) || !env[need]?.trim()
      );
      return { provider: one.id, route: best?.route ?? "link", missing };
    });
}
