/**
 * The grocery sites the browser has recipes for (round 2b, builder GR, decision GRQ12): route 2,
 * the person's own signed-in account, for every store with no API open to us. Each site's flows
 * are recipes in the format `core/browser/recipes` replays with no model in the loop:
 * - `add_item`: search, open the product by its own name, add it;
 * - `checkout`: from the cart, set substitutions where the site asks, choose a delivery slot where
 *   the site has them, go to checkout, and stop before the final press.
 * A recipe is a shortcut, never a gate: a label a site has changed stops the replay and the run's
 * model explores from a fresh reading. Labels are each site's own words as its public pages show
 * them (`scripts/grocery-sites-check.ts` checks the search page's on the real site, read only); the
 * signed-in labels are to be confirmed on a founder's own account, stopping before the final press.
 *
 * Where the browser may go is not decided here: the domain table in the control plane, and real
 * sites only at `internal` with the final press refused (decision RV1). Pure.
 */
import { recipeSchema, recipeVersion } from "../browser/recipes/recipe";
import type { Recipe, RecipeStep } from "../browser/recipes/recipe";

export interface GrocerySiteLabels {
  /** The search box. */
  readonly search: string;
  /** The button that adds the open product to the cart. */
  readonly add: string;
  /** The checkbox that allows substitutions, where the site asks per order. */
  readonly substitutions?: string | undefined;
  /** The button that opens the delivery times, where the site has slots. */
  readonly chooseSlot?: string | undefined;
  /** The button from the cart to checkout. */
  readonly checkout: string;
  /** The final press. */
  readonly placeOrder: string;
}

export interface GrocerySite {
  readonly id: string;
  readonly name: string;
  /** Registrable sites, bare. */
  readonly sites: readonly string[];
  readonly countries: readonly string[];
  /** Where its pages are, bare: "www.walmart.com". */
  readonly host: string;
  readonly cartPath: string;
  readonly currency: string;
  /** Quick commerce: no slots, delivered in minutes. */
  readonly quick: boolean;
  readonly labels: GrocerySiteLabels;
  /** Whether automated use of the person's own account must be cleared against the site's terms first. */
  readonly counselFirst: boolean;
}

/** Every grocery site with recipes, built per call so nothing is shared between callers. */
export function grocerySites(): readonly GrocerySite[] {
  return [
    {
      id: "walmart",
      name: "Walmart",
      sites: ["walmart.com"],
      countries: ["US"],
      host: "www.walmart.com",
      cartPath: "/cart",
      currency: "USD",
      quick: false,
      labels: {
        search: "Search Walmart",
        add: "Add to cart",
        chooseSlot: "Reserve a time",
        checkout: "Continue to checkout",
        placeOrder: "Place order",
      },
      counselFirst: true,
    },
    {
      id: "amazon-fresh",
      name: "Amazon Fresh",
      sites: ["amazon.com"],
      countries: ["US"],
      host: "www.amazon.com",
      cartPath: "/cart/localmarket",
      currency: "USD",
      quick: false,
      labels: {
        search: "Search Amazon",
        add: "Add to Cart",
        chooseSlot: "Choose a delivery time",
        checkout: "Proceed to checkout",
        placeOrder: "Place your order",
      },
      counselFirst: true,
    },
    {
      id: "woolworths",
      name: "Woolworths",
      sites: ["woolworths.com.au"],
      countries: ["AU"],
      host: "www.woolworths.com.au",
      cartPath: "/shop/cart",
      currency: "AUD",
      quick: false,
      labels: {
        search: "Search products, recipes & ideas",
        add: "Add to cart",
        substitutions: "Allow substitutions",
        chooseSlot: "Choose a time",
        checkout: "Checkout",
        placeOrder: "Place order",
      },
      counselFirst: true,
    },
    {
      id: "coles",
      name: "Coles",
      sites: ["coles.com.au"],
      countries: ["AU"],
      host: "www.coles.com.au",
      cartPath: "/trolley",
      currency: "AUD",
      quick: false,
      labels: {
        search: "Search products",
        add: "Add",
        substitutions: "Allow substitutes",
        chooseSlot: "Book a time",
        checkout: "Checkout",
        placeOrder: "Place order",
      },
      counselFirst: true,
    },
    {
      id: "bigbasket",
      name: "BigBasket",
      sites: ["bigbasket.com"],
      countries: ["IN"],
      host: "www.bigbasket.com",
      cartPath: "/basket/",
      currency: "INR",
      quick: false,
      labels: {
        search: "Search for Products...",
        add: "Add",
        chooseSlot: "Select delivery slot",
        checkout: "Checkout",
        placeOrder: "Place Order",
      },
      counselFirst: true,
    },
    {
      id: "blinkit",
      name: "Blinkit",
      sites: ["blinkit.com"],
      countries: ["IN"],
      host: "blinkit.com",
      cartPath: "/",
      currency: "INR",
      quick: true,
      labels: {
        search: "Search",
        add: "ADD",
        checkout: "Proceed To Pay",
        placeOrder: "Pay Now",
      },
      counselFirst: true,
    },
    {
      id: "zepto",
      name: "Zepto",
      sites: ["zeptonow.com", "zepto.com"],
      countries: ["IN"],
      host: "www.zeptonow.com",
      cartPath: "/",
      currency: "INR",
      quick: true,
      labels: {
        search: "Search for products",
        add: "Add To Cart",
        checkout: "Click to Pay",
        placeOrder: "Pay",
      },
      counselFirst: true,
    },
    {
      id: "swiggy-instamart",
      name: "Swiggy Instamart",
      sites: ["swiggy.com"],
      countries: ["IN"],
      host: "www.swiggy.com",
      cartPath: "/checkout",
      currency: "INR",
      quick: true,
      labels: {
        search: "Search for",
        add: "ADD",
        checkout: "Proceed to Pay",
        placeOrder: "Pay",
      },
      counselFirst: false,
    },
    {
      id: "instacart",
      name: "Instacart",
      sites: ["instacart.com"],
      countries: ["US", "CA"],
      host: "www.instacart.com",
      cartPath: "/store/checkout",
      currency: "USD",
      quick: false,
      labels: {
        search: "Search products, stores, and recipes",
        add: "Add",
        chooseSlot: "Choose delivery time",
        checkout: "Go to checkout",
        placeOrder: "Place order",
      },
      counselFirst: false,
    },
  ];
}

/** A site's own https origin. */
export function originOf(s: GrocerySite) {
  return `https://${s.host}`;
}

export function grocerySite(id: string) {
  return grocerySites().find((one) => one.id === id);
}

export type GroceryFlow = "add_item" | "checkout";

const moves = { navigates: true } as const;
const stays = { navigates: false } as const;

function stepsOf(
  s: GrocerySite,
  flow: GroceryFlow,
  allowSubstitutions: boolean
): RecipeStep[] {
  const { labels } = s;
  if (flow === "add_item") {
    return [
      {
        kind: "fill",
        at: { role: "textbox", name: labels.search, nth: 0 },
        slot: "query",
        expect: stays,
      },
      {
        kind: "press",
        at: { role: "textbox", name: labels.search, nth: 0 },
        key: "Enter",
        commit: false,
        expect: moves,
      },
      {
        kind: "click",
        at: { role: "link", slot: "product", nth: 0 },
        commit: false,
        expect: moves,
      },
      {
        kind: "click",
        at: { role: "button", name: labels.add, nth: 0 },
        commit: false,
        expect: stays,
      },
    ];
  }
  const steps: RecipeStep[] = [];
  if (labels.substitutions) {
    steps.push({
      kind: "check",
      at: { role: "checkbox", name: labels.substitutions, nth: 0 },
      checked: allowSubstitutions,
      expect: stays,
    });
  }
  if (!s.quick && labels.chooseSlot) {
    steps.push(
      {
        kind: "click",
        at: { role: "button", name: labels.chooseSlot, nth: 0 },
        commit: false,
        expect: stays,
      },
      {
        kind: "click",
        at: { role: "button", slot: "slot", nth: 0 },
        commit: false,
        expect: stays,
      }
    );
  }
  steps.push(
    {
      kind: "click",
      at: { role: "button", name: labels.checkout, nth: 0 },
      commit: false,
      expect: moves,
    },
    {
      kind: "click",
      at: { role: "button", name: labels.placeOrder, nth: 0 },
      commit: true,
      expect: moves,
    }
  );
  return steps;
}

/** The recipe for one flow on one site, parsed as every stored recipe is. */
export function groceryRecipe(
  s: GrocerySite,
  flow: GroceryFlow,
  allowSubstitutions = false
): Recipe {
  const slots =
    flow === "add_item"
      ? [
          { name: "query", hint: "What to search for" },
          { name: "product", hint: "The product's own name" },
        ]
      : s.quick || !s.labels.chooseSlot
        ? []
        : [{ name: "slot", hint: "A delivery time, like ddam to ddam" }];
  return recipeSchema.parse({
    version: recipeVersion,
    site: s.sites[0],
    flow:
      flow === "checkout" && allowSubstitutions ? "checkout_allow_swaps" : flow,
    start: `${originOf(s)}${flow === "add_item" ? "/" : s.cartPath}`,
    steps: stepsOf(s, flow, allowSubstitutions),
    slots,
  });
}
