/**
 * Groceries and quick commerce on the on-demand port (round 2b, builder GR, decisions GRQ1 to
 * GRQ12). A new file beside `on-demand.ts`: a grocery provider is an `OnDemandPort` with
 * `vertical: "grocery"` and four more things a grocery order needs that food and rides do not:
 * - the store's items for a list line (`products`), since a list is many searches, not one menu;
 * - delivery slots, and holding one until the yes;
 * - substitutions the person allows, set on the cart, and the shopper's proposed swaps answered
 *   after the order is placed;
 * - a shopping-list page the person checks out on themselves (Instacart's route).
 *
 * Each says what it can do in `groceryCan`, as `can` does, so one with no slots says so. No vendor
 * nouns live here; a provider's name and hosts arrive from its adapter.
 */
import type { DataHandlingInput } from "../../control-plane/types";
import type { AdapterDeps, Ctl } from "../common";
import { buildDeepLink, isProviderLink } from "./deep-link";
import type { LinkTemplate } from "./deep-link";
import {
  OrderRefusedError,
  defineOnDemandAdapter,
  linkOnly,
} from "./on-demand";
import type {
  Cart,
  CatalogItem,
  DropOff,
  Quote,
  LinkTarget,
  OnDemandAdapterDefinition,
  OnDemandPort,
  OnDemandRoute,
} from "./on-demand";
import type { Money } from "./offers";

/** One delivery window a store offers. Times are ISO 8601 with the store's offset. */
export interface DeliverySlot {
  readonly slotId: string;
  readonly start: string;
  readonly end: string;
  /** What this window costs on top of the delivery fee; absent is no extra. */
  readonly fee?: Money | undefined;
  readonly available: boolean;
  /** The store's own words for it, "Today 6pm to 7pm". */
  readonly label?: string | undefined;
}

export interface SlotQuery {
  readonly storeId: string;
  readonly to: DropOff;
  /** Local YYYY-MM-DD, the first day wanted; left out, today. */
  readonly from?: string | undefined;
  readonly days: number;
}

/** A held slot, until `heldUntil`; the place must carry its id. */
export interface SlotHold {
  readonly slotId: string;
  readonly heldUntil?: string | undefined;
}

/**
 * What the person allows for one line if it is out when the shopper picks:
 * - `similar`: the shopper's best like-for-like;
 * - `same_brand`: only the same brand in another size or flavour;
 * - `specific`: only the named replacement;
 * - `none`: refund it.
 */
export type SubstitutionMode = "similar" | "same_brand" | "specific" | "none";

export interface SubstitutionRule {
  readonly mode: SubstitutionMode;
  readonly replacement?: string | undefined;
  /** The most a swap may cost above the original, in percent. Above it, ask. */
  readonly maxRisePercent?: number | undefined;
}

/** A swap the shopper proposes for one line, after the order is placed. */
export interface ProposedSubstitution {
  readonly proposalId: string;
  readonly itemId: string;
  readonly originalName: string;
  readonly originalPrice: Money;
  readonly replacementId: string;
  readonly replacementName: string;
  readonly replacementPrice: Money;
  readonly quantity: number;
  /** ISO 8601: unanswered by then, the store does its default. */
  readonly answerBy?: string | undefined;
}

export interface SubstitutionAnswer {
  readonly proposalId: string;
  readonly accept: boolean;
}

/** One line of a shopping list for a list page: names, not a store's ids. */
export interface ListLine {
  readonly name: string;
  readonly quantity?: number | undefined;
  readonly unit?: string | undefined;
  readonly brand?: string | undefined;
}

export interface ShoppingList {
  readonly title: string;
  readonly lines: readonly ListLine[];
  /** Where the person comes back to after the provider's page. */
  readonly backLink?: string | undefined;
}

export interface ListLink {
  readonly url: string;
  readonly expiresAt?: string | undefined;
}

export interface GroceryAbilities {
  readonly products: boolean;
  readonly slots: boolean;
  readonly holdSlot: boolean;
  /** Takes a substitution rule per line on the cart. */
  readonly substitutionRules: boolean;
  /** Shows the shopper's proposed swaps and takes the person's answers. */
  readonly answerSubstitutions: boolean;
  /** Makes a shopping-list page the person checks out on. */
  readonly listLink: boolean;
}

export const noGroceryExtras = Object.freeze({
  products: false,
  slots: false,
  holdSlot: false,
  substitutionRules: false,
  answerSubstitutions: false,
  listLink: false,
} satisfies GroceryAbilities);

export interface GroceryPort extends OnDemandPort {
  readonly vertical: "grocery";
  readonly groceryCan: GroceryAbilities;
  /** The store's items for one list line, best first. */
  products(
    storeId: string,
    text: string,
    to: DropOff,
    ctl: Ctl
  ): Promise<readonly CatalogItem[]>;
  slots(query: SlotQuery, ctl: Ctl): Promise<readonly DeliverySlot[]>;
  holdSlot(storeId: string, slotId: string, ctl: Ctl): Promise<SlotHold>;
  proposedSubstitutions(
    orderId: string,
    ctl: Ctl
  ): Promise<readonly ProposedSubstitution[]>;
  answerSubstitutions(
    orderId: string,
    answers: readonly SubstitutionAnswer[],
    idempotencyKey: string,
    ctl: Ctl
  ): Promise<void>;
  listLink(list: ShoppingList, ctl: Ctl): Promise<ListLink>;
}

/**
 * A grocery cart's extras, sent with `quote` and `place`: the slot and the per-line rules. They
 * ride on the cart lines (`substitution`, `note`) and on `deliverAt` where a provider takes no
 * more; a provider that takes them reads them here.
 */
export interface GroceryCartExtras {
  readonly slotId?: string | undefined;
  /** By cart line item id. */
  readonly rules?: Readonly<Record<string, SubstitutionRule>> | undefined;
}

export type GroceryCart = Cart & GroceryCartExtras;

/** A grocery quote names the slot it holds, so the yes is bound to the window too. */
export type GroceryQuote = Quote & { readonly slot?: DeliverySlot | undefined };

/** The slot a quote holds, whichever shape it arrived in. */
export function slotOf(quote: Quote | GroceryQuote): DeliverySlot | undefined {
  return "slot" in quote ? quote.slot : undefined;
}

/** The extras on a cart, whichever shape it arrived in. */
export function extrasOf(cart: Cart | GroceryCart): GroceryCartExtras {
  return {
    slotId: "slotId" in cart ? cart.slotId : undefined,
    rules: "rules" in cart ? cart.rules : undefined,
  };
}

/**
 * A slot the store will not deliver in: `gone` (taken since it was offered) or `full`. An
 * `OrderRefusedError` whose refusal is `slot_gone` (GR-2), with the slot beside it, so the
 * lifecycle answers it by offering other slots (`reslot`), never by placing without one.
 */
export class SlotRefusedError extends OrderRefusedError {
  readonly reason: "gone" | "full";
  readonly slotId: string;
  constructor(reason: "gone" | "full", slotId: string) {
    super("slot_gone", `The slot ${slotId} is ${reason}.`);
    this.name = "SlotRefusedError";
    this.reason = reason;
    this.slotId = slotId;
  }
}

const cannot = (what: string) =>
  new OrderRefusedError("not_allowed", `This provider has no ${what} here.`);

/** The provider's links by target, each an https template its adapter owns. */
export interface GroceryLinkTemplates {
  readonly search: LinkTemplate;
  readonly store?: LinkTemplate | undefined;
  readonly order?: LinkTemplate | undefined;
  readonly orders?: LinkTemplate | undefined;
}

/** A link built from the adapter's templates, or null. A link always lands on its own hosts. */
export function groceryLink(
  templates: GroceryLinkTemplates,
  hosts: readonly string[],
  target: LinkTarget
): string | null {
  let built: string | null = null;
  if (target.kind === "search") {
    // An empty search is no link: it would open a blank page and look like an answer.
    if (!target.text.trim()) return null;
    built = buildDeepLink(templates.search, { text: target.text.trim() });
  } else if (target.kind === "store" || target.kind === "reorder") {
    built = templates.store
      ? buildDeepLink(templates.store, { id: target.storeId })
      : null;
  } else if (target.kind === "order") {
    built = templates.order
      ? buildDeepLink(templates.order, { id: target.orderId })
      : templates.orders
        ? buildDeepLink(templates.orders, {})
        : null;
  }
  return built && isProviderLink(built, hosts) ? built : null;
}

/**
 * A link-only grocery provider (route 3): it opens the provider's own search, store or orders page
 * and sends nothing. Every other ability is off and every call that would act refuses.
 */
export function createGroceryLinkPort(options: {
  readonly provider: string;
  readonly supplier: string;
  readonly hosts: readonly string[];
  readonly templates: GroceryLinkTemplates;
}): GroceryPort {
  const refuse = (what: string) => () => Promise.reject(cannot(what));
  return {
    provider: options.provider,
    supplier: options.supplier,
    vertical: "grocery",
    route: "link",
    can: linkOnly,
    groceryCan: noGroceryExtras,
    search: refuse("search"),
    menu: refuse("item list"),
    quote: refuse("quote"),
    place: refuse("ordering"),
    track: refuse("tracking"),
    cancelQuote: refuse("cancel"),
    cancel: refuse("cancel"),
    reportIssue: refuse("issue reports"),
    products: refuse("item search"),
    slots: refuse("slots"),
    holdSlot: refuse("slot holds"),
    proposedSubstitutions: refuse("substitutions"),
    answerSubstitutions: refuse("substitutions"),
    listLink: refuse("list pages"),
    link: (target) => groceryLink(options.templates, options.hosts, target),
  };
}

export type GroceryAdapterDefinition = OnDemandAdapterDefinition<
  "grocery",
  GroceryPort
>;

/** A grocery provider on the `groceries` port (ODC-1, MKI1). */
export function defineGroceryAdapter(options: {
  readonly route: OnDemandRoute;
  readonly devOnly?: boolean;
  readonly family?: string;
  readonly requiredEnv: readonly string[];
  readonly optionalEnv?: readonly string[];
  readonly create: (deps: AdapterDeps) => GroceryPort;
  readonly handling: Omit<DataHandlingInput, "port">;
}): GroceryAdapterDefinition {
  return defineOnDemandAdapter<"grocery", GroceryPort>({
    ...options,
    vertical: "grocery",
  });
}
