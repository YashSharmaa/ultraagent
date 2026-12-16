/**
 * What the browser knows of one food delivery site (round 2b, builder FD, decision FDL3): the
 * person's own account on DoorDash, Uber Eats, Grubhub, Zomato, Swiggy or magicpin, driven by our
 * browser agent where the provider has no route open to outside agents. Its flows are recipes in
 * the format `core/browser/recipes` replays with no model in the loop, built per order from the
 * site's own words; its readers turn the checkout page into the honest quote and the order page
 * into a state, a cancel fee or a refund.
 *
 * A recipe is a shortcut and never a gate: every press the floor reads as a commit goes through
 * the commit gate, the final "place order" only while the page's total is the total they said yes
 * to, and a step not as recorded stops the replay so the run's model explores from a fresh
 * reading. Nothing here signs in: a sign-in, a one-time code or a bot check is handed to them.
 */
import type { Money } from "../../ports/booking/offers";
import type { ProviderOrderState } from "../../ports/booking/on-demand";
import type { RecipeSlot, RecipeStep } from "../../browser/recipes/recipe";

/** A site's own words on its ordering pages, as the recipe looks for them. */
export interface FoodSiteLabels {
  /** The button that adds a dish, for its name: "Add Paneer tikka". */
  readonly add: (item: string) => string;
  /** Opens the cart. */
  readonly cart: string;
  /** From the cart to checkout. */
  readonly checkout: string;
  /** The delivery address field at checkout. */
  readonly address: string;
  /** The final press that orders and charges. */
  readonly place: string;
  /** On the order's own page. */
  readonly cancel: string;
  /** The second press that confirms a cancel. */
  readonly confirmCancel: string;
  /** Opens help for an order. */
  readonly help: string;
  /** The issue kinds as the site lists them. */
  readonly missingItem: string;
  readonly wrongItem: string;
  readonly late: string;
  /** Sends the issue. */
  readonly submitIssue: string;
}

/** How a site writes the lines of its checkout, each a pattern on one line of the page. */
export interface PriceWords {
  readonly subtotal: RegExp;
  /** Delivery, service, small order, packaging, platform fees: each kept with its own label. */
  readonly fees: RegExp;
  readonly taxes: RegExp;
  readonly tip: RegExp;
  /** A busy-time or surge fee, named apart and also counted as a fee. */
  readonly surge: RegExp;
  readonly promotion: RegExp;
  readonly total: RegExp;
}

export interface FoodSiteProfile {
  readonly id: string;
  /** How the site names itself, for the receipt. */
  readonly name: string;
  /** The registrable sites it answers on, bare. */
  readonly sites: readonly string[];
  /** ISO 3166 alpha-2, where it delivers. */
  readonly countries: readonly string[];
  readonly currency: string;
  /** How it writes money: "$", "A$", "₹". */
  readonly money: string;
  readonly labels: FoodSiteLabels;
  readonly prices: PriceWords;
  /** The order's id on its confirmation or order page; the first group is the id. */
  readonly orderId: RegExp;
  /** Words that say the order went through. */
  readonly placed: RegExp;
  /** Words that say the payment failed and nothing was ordered. */
  readonly paymentFailed: RegExp;
  readonly closed: RegExp;
  readonly soldOut: RegExp;
  readonly outOfRange: RegExp;
  /** The fee a cancel costs now, on the confirm step; the first group is the amount. */
  readonly cancelFee: RegExp;
  /** Words that say a cancel is no longer possible here. */
  readonly cannotCancel: RegExp;
  readonly cancelled: RegExp;
  /** A refund or credit given; the first group the amount, the second "refund" or "credit". */
  readonly refunded: RegExp;
  /** An issue taken but not settled; the first group is the case id. */
  readonly caseOpen: RegExp;
  /** Status words on the order page, first match wins. */
  readonly states: readonly (readonly [RegExp, ProviderOrderState])[];
  /** "Arriving in 12 min": the first group is minutes. */
  readonly eta: RegExp;
  /** The store's page, the order's page and the orders list, as paths on the first site. */
  readonly paths: {
    readonly store: (storeId: string) => string;
    readonly order: (orderId: string) => string;
    readonly orders: string;
  };
}

/** A locator by label, the first of its kind. */
const by = (role: string, name: string) => ({ role, name, nth: 0 });
const bySlot = (role: string, slot: string) => ({ role, slot, nth: 0 });
const stay = { navigates: false } as const;
const moves = { navigates: true } as const;

/** The most dishes one order's recipe carries: one slot each, below the format's sixteen. */
const maxSiteLines = 10;
/** The most presses of "add" one order's recipe makes, so the recipe stays within forty steps. */
const maxSiteAdds = 30;

export interface FoodSiteFlow {
  readonly steps: readonly RecipeStep[];
  readonly slots: readonly RecipeSlot[];
}

/**
 * The order flow for this cart: add each dish as many times as wanted, open the cart, go to
 * checkout, give the address, and the final press. Null when the cart is too big for one recipe,
 * so the run's model takes it instead.
 */
export function orderFlow(
  profile: FoodSiteProfile,
  lines: readonly { readonly name: string; readonly quantity: number }[],
  /** False when the cart was built by the quote's pass and is only checked out now. */
  build = true
): {
  readonly flow: FoodSiteFlow;
  readonly values: Readonly<Record<string, string>>;
} | null {
  const adds = lines.reduce((sum, line) => sum + line.quantity, 0);
  if (lines.length === 0 || lines.length > maxSiteLines || adds > maxSiteAdds)
    return null;
  if (
    lines.some((line) => !Number.isInteger(line.quantity) || line.quantity < 1)
  )
    return null;
  const { labels } = profile;
  const steps: RecipeStep[] = [];
  const slots: RecipeSlot[] = [];
  const values: Record<string, string> = {};
  for (const [index, line] of (build ? lines : []).entries()) {
    const slot = `item_${String(index)}`;
    slots.push({ name: slot, hint: "A dish's add button, like Add <dish>" });
    values[slot] = labels.add(line.name);
    for (let time = 0; time < line.quantity; time += 1) {
      steps.push({
        kind: "click",
        at: bySlot("button", slot),
        commit: false,
        expect: stay,
      });
    }
  }
  steps.push(
    {
      kind: "click",
      at: by("button", labels.cart),
      commit: false,
      expect: moves,
    },
    {
      kind: "click",
      at: by("button", labels.checkout),
      commit: false,
      expect: moves,
    },
    {
      kind: "fill",
      at: by("textbox", labels.address),
      slot: "address",
      expect: stay,
    },
    {
      kind: "click",
      at: by("button", labels.place),
      commit: true,
      expect: moves,
    }
  );
  slots.push({
    name: "address",
    hint: "Delivery address",
    personal: "address",
  });
  return { flow: { steps, slots }, values };
}

/** Cancel from the order's own page: the first press opens the confirm, the second cancels. */
export function cancelFlow(profile: FoodSiteProfile): FoodSiteFlow {
  return {
    steps: [
      {
        kind: "click",
        at: by("button", profile.labels.cancel),
        commit: false,
        expect: moves,
      },
      {
        kind: "click",
        at: by("button", profile.labels.confirmCancel),
        commit: true,
        expect: moves,
      },
    ],
    slots: [],
  };
}

export type SiteIssueKind = "missing_item" | "wrong_item" | "late";

/** An issue from the order's own page: help, the kind, the dish it is about, and send. */
export function issueFlow(
  profile: FoodSiteProfile,
  kind: SiteIssueKind,
  itemName?: string
) {
  const { labels } = profile;
  const kindLabel =
    kind === "missing_item"
      ? labels.missingItem
      : kind === "wrong_item"
        ? labels.wrongItem
        : labels.late;
  const steps: RecipeStep[] = [
    {
      kind: "click",
      at: by("button", labels.help),
      commit: false,
      expect: moves,
    },
    {
      kind: "click",
      at: by("button", kindLabel),
      commit: false,
      expect: moves,
    },
  ];
  const slots: RecipeSlot[] = [];
  const values: Record<string, string> = {};
  if (itemName !== undefined && kind !== "late") {
    steps.push({
      kind: "check",
      at: bySlot("checkbox", "issue_item"),
      checked: true,
      expect: stay,
    });
    slots.push({ name: "issue_item", hint: "The dish it is about" });
    values.issue_item = itemName;
  }
  steps.push({
    kind: "click",
    at: by("button", labels.submitIssue),
    commit: true,
    expect: moves,
  });
  const flow: FoodSiteFlow = { steps, slots };
  return { flow, values };
}

const minorDigits = (currency: string) => (currency === "JPY" ? 0 : 2);

/** "$1,234.50", "A$12.00", "₹ 349" as minor units, or undefined when it is not money. */
export function moneyIn(text: string, currency: string): Money | undefined {
  const match =
    /(-)?\s*(?:A\$|US\$|\$|₹|Rs\.?|INR|AUD|USD)\s?(-)?\s?(\d{1,3}(?:,\d{2,3})*(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)/u.exec(
      text
    );
  if (!match?.[3]) return undefined;
  const value = Number(match[3].replaceAll(",", ""));
  if (!Number.isFinite(value)) return undefined;
  return {
    amountMinor: Math.round(value * 10 ** minorDigits(currency)),
    currency,
  };
}

/**
 * What the site route can do for an on-demand order. A site honours no key of ours, so a lost
 * place is read back from the orders page and never sent again.
 */
export const foodSiteAbilities = Object.freeze({
  search: false,
  menu: false,
  quote: true,
  place: true,
  track: true,
  cancel: true,
  cancelQuote: true,
  issue: true,
  scheduled: false,
  tip: false,
  idempotentPlace: false,
} as const);
