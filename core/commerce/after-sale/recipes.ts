/**
 * Each store's follow-up flows as recipes (round 2b, builder PU, decision PUX12): track, cancel and
 * return, in the format `core/browser/recipes` replays with no model in the loop, in the person's
 * own signed-in account. Each starts at the store's orders list, opens the order by its own label,
 * and stops before the final press, which is a commit asked about bound to the order, the window
 * and any fee. A recipe is a shortcut, never a gate: a step that is not as recorded stops it, and
 * the run's model explores from a fresh reading or the person gets the store's own page. Pure.
 */
import { recipeSchema, recipeVersion } from "../../browser/recipes/recipe";
import type { Recipe, RecipeStep } from "../../browser/recipes/recipe";
import { siteAddress } from "./stores";
import type { AfterSaleCountry, StoreProfile } from "./stores";

export const afterSaleFlows = ["track", "cancel", "return"] as const;
export type AfterSaleFlow = (typeof afterSaleFlows)[number];

const moves = { navigates: true } as const;
const stays = { navigates: false } as const;

const openOrder: RecipeStep = Object.freeze({
  kind: "click",
  at: { role: "link", slot: "order", nth: 0 },
  commit: false,
  expect: moves,
});

function stepsOf(store: StoreProfile, flow: AfterSaleFlow): RecipeStep[] {
  const { labels } = store;
  switch (flow) {
    case "track":
      return [
        openOrder,
        {
          kind: "click",
          at: { role: "button", name: labels.trackButton, nth: 0 },
          commit: false,
          expect: moves,
        },
      ];
    case "cancel":
      return [
        openOrder,
        {
          kind: "click",
          at: { role: "button", name: labels.cancelButton, nth: 0 },
          commit: false,
          expect: moves,
        },
        {
          kind: "select",
          at: { role: "combobox", name: labels.reasonField, nth: 0 },
          slot: "reason",
          expect: stays,
        },
        {
          kind: "click",
          at: { role: "button", name: labels.cancelConfirm, nth: 0 },
          commit: true,
          expect: moves,
        },
      ];
    case "return":
      return [
        openOrder,
        {
          kind: "click",
          at: { role: "button", name: labels.returnButton, nth: 0 },
          commit: false,
          expect: moves,
        },
        {
          kind: "select",
          at: { role: "combobox", name: labels.reasonField, nth: 0 },
          slot: "reason",
          expect: stays,
        },
        {
          kind: "click",
          at: { role: "button", name: labels.returnConfirm, nth: 0 },
          commit: true,
          expect: moves,
        },
      ];
    default:
      return [];
  }
}

/**
 * One store's flow in one country, starting at its orders list. A Shopify store's own origin is
 * passed in, from its order status page. Validated as any stored recipe is.
 */
export function afterSaleRecipe(
  store: StoreProfile,
  country: AfterSaleCountry,
  flow: AfterSaleFlow,
  origin?: string
): Recipe | undefined {
  const base = origin ?? siteAddress(store, country);
  if (base === undefined) return undefined;
  const start = new URL(store.ordersPath, base);
  const steps = stepsOf(store, flow);
  const read = recipeSchema.safeParse({
    version: recipeVersion,
    site: start.hostname.replace(/^www\./u, ""),
    flow: `after_sale_${flow}`,
    start: `${start.origin}${start.pathname}`,
    steps,
    slots: [
      { name: "order", hint: "The order's link, like View order dddd" },
      ...(flow === "track"
        ? []
        : [{ name: "reason", hint: store.labels.reasonField }]),
    ],
  });
  return read.success ? read.data : undefined;
}

/** What a flow's slots hold for one order. */
export function recipeValues(
  store: StoreProfile,
  orderId: string,
  reason?: string
) {
  const values = new Map([["order", store.orderLabel(orderId)]]);
  if (reason !== undefined) values.set("reason", reason);
  return Object.fromEntries(values);
}

/**
 * The rest of a recipe from a step on, starting where the page is now: after a press the floor
 * read as a commit was asked about and made, the replay goes on from the next step.
 */
export function restOf(
  recipe: Recipe,
  fromStep: number,
  here: string
): Recipe | undefined {
  const steps = recipe.steps.slice(fromStep);
  if (steps.length === 0) return undefined;
  const read = recipeSchema.safeParse({ ...recipe, start: here, steps });
  return read.success ? read.data : undefined;
}
