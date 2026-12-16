/**
 * Orders that happen now: food delivery, groceries and quick commerce, and rides (round 2b,
 * builder ODC, decisions ODC1 to ODC10). A new file beside `verticals.ts`, as the booking ports
 * are: rides keep `RideQuery` and gain the same follow-ups here.
 *
 * One port for every on-demand provider, whatever its route: a partner's own interface, the
 * person's own account through the browser agent, or a link the person finishes with one tap.
 * Each says what it can do in `can`, so one that cannot cancel says so before anyone asks. No
 * vendor nouns live here; a provider's name arrives as data from its adapter.
 *
 * Every write carries an idempotency key, one per approved action, so a retry never orders twice,
 * and nothing is called placed without the provider's own order id.
 */
import type { DataHandlingInput } from "../../control-plane/types";
import type { AdapterDeps, Ctl } from "../common";
import { defineOffChainAdapter } from "../parcels";
import type { OffChainAdapterDefinition } from "../parcels";
import type { FeeLine, Money } from "./offers";
import type { RideQuery } from "./verticals";

export type OnDemandVertical = "food" | "grocery" | "ride";

interface Point {
  readonly latitude: number;
  readonly longitude: number;
}

/** Where it goes. Only what the provider needs to deliver: no name, no number. */
export interface DropOff {
  readonly address: string;
  readonly point?: Point | undefined;
  /** A flat, a gate code, "leave at the door". Untrusted on the other side. */
  readonly instructions?: string | undefined;
}

export interface FoodQuery {
  /** A dish, a cuisine or a restaurant's name. */
  readonly text: string;
  readonly to: DropOff;
  /** The provider's own id for the restaurant, when one is already chosen. */
  readonly storeId?: string | undefined;
  /** ISO 3166 alpha-2, so results lean to the market. */
  readonly regionCode?: string | undefined;
  /** Local YYYY-MM-DDTHH:MM for a scheduled order; left out, as soon as possible. */
  readonly deliverAt?: string | undefined;
  readonly maxResults: number;
}

export interface GroceryQuery {
  /** What they want, one line each: "2 litres of milk", "bananas". */
  readonly items: readonly string[];
  readonly to: DropOff;
  /** A chosen store or dark store, by the provider's own id. */
  readonly storeId?: string | undefined;
  readonly regionCode?: string | undefined;
  readonly deliverAt?: string | undefined;
  readonly maxResults: number;
}

export type OnDemandQuery = FoodQuery | GroceryQuery | RideQuery;

/** The route an order goes by, best first (research 2026-11-14: about 85%, 55 to 70%, a tap). */
export type OnDemandRoute = "partner" | "site" | "link";

/** What one provider can do from here. A provider that cannot cancel says so. */
export interface OnDemandAbilities {
  readonly search: boolean;
  /** Reads a store's items and prices, or a ride's types and fares. */
  readonly menu: boolean;
  /** Prices a cart with every fee, tax, tip, promotion and surge named. */
  readonly quote: boolean;
  readonly place: boolean;
  readonly track: boolean;
  readonly cancel: boolean;
  /** Says what a cancel would cost now, before one is asked. */
  readonly cancelQuote: boolean;
  /** Takes a missing item, a wrong item or a late order to the provider. */
  readonly issue: boolean;
  readonly scheduled: boolean;
  readonly tip: boolean;
  /** Honours our idempotency key, so a place whose answer was lost may be sent again. */
  readonly idempotentPlace: boolean;
}

/** A restaurant, a store, a dark store, or a ride's pick-up area. */
export interface Store {
  readonly storeId: string;
  readonly name: string;
  readonly open: boolean;
  readonly etaMinutes?: number | undefined;
  readonly deliveryFee?: Money | undefined;
  readonly minimumOrder?: Money | undefined;
  readonly rating?: number | undefined;
  /** Opens the store in the provider's app or site. */
  readonly link?: string | undefined;
}

/** A dish, a grocery item, or a ride type ("UberX", "Auto"), as the provider prices it. */
export interface CatalogItem {
  readonly itemId: string;
  readonly name: string;
  readonly price: Money;
  readonly available: boolean;
  /** A grocery item's size or unit: "1 L", "per kg". */
  readonly unit?: string | undefined;
}

export interface CartLine {
  readonly itemId: string;
  readonly name: string;
  readonly quantity: number;
  /** For a grocery: may the shopper swap it for something like it? */
  readonly substitution?: "allow" | "none" | undefined;
  readonly note?: string | undefined;
}

export interface Cart {
  readonly vertical: OnDemandVertical;
  readonly storeId: string;
  readonly lines: readonly CartLine[];
  readonly to: DropOff;
  /** A ride's pick-up; left out, where the phone is. */
  readonly from?: DropOff | undefined;
  readonly tip?: Money | undefined;
  readonly promoCode?: string | undefined;
  readonly deliverAt?: string | undefined;
}

export interface QuotedLine extends CartLine {
  readonly unitPrice: Money;
  readonly lineTotal: Money;
}

/** What a cancel costs, and until when it is free. */
export interface CancelTerms {
  readonly possible: boolean;
  /** ISO 8601. Before it, a cancel is free. */
  readonly freeUntil?: string | undefined;
  /** What a cancel costs after `freeUntil`, where the provider says. */
  readonly feeAfter?: Money | undefined;
  /** The provider's own words, briefly. Untrusted. */
  readonly terms?: string | undefined;
}

/**
 * The honest price before a yes: every line the person pays named, so nothing appears after. A
 * promotion is a positive amount taken off. `total` is what is charged, all of it.
 */
export interface Quote {
  readonly quoteId: string;
  readonly provider: string;
  readonly vertical: OnDemandVertical;
  readonly storeId: string;
  readonly storeName: string;
  readonly lines: readonly QuotedLine[];
  readonly subtotal: Money;
  /** Delivery, service, small order, packaging, booking fee. */
  readonly fees: readonly FeeLine[];
  readonly taxes: readonly FeeLine[];
  readonly tip?: Money | undefined;
  readonly promotions: readonly FeeLine[];
  /** A busy-time price, named and counted in `fees` already; shown on its own line. */
  readonly surge?:
    | { readonly multiplier: number; readonly amount: Money }
    | undefined;
  readonly total: Money;
  readonly etaMinutes?: number | undefined;
  /** The price holds until then. */
  readonly expiresAt?: string | undefined;
  readonly cancel: CancelTerms;
  /** Items the provider dropped from the cart, with why, so the quote says so. */
  readonly dropped?:
    | readonly { readonly itemId: string; readonly why: string }[]
    | undefined;
}

export interface PlaceRequest {
  readonly quote: Quote;
  /** What the person said yes to. A provider that would charge anything else must refuse. */
  readonly approved: Money;
  /** One per approved action, so a retry never orders twice. */
  readonly idempotencyKey: string;
  /** PY's saved payment method, by the processor's token id; never a card number. */
  readonly paymentRef?: string | undefined;
}

/** Where an order is, in the provider's terms mapped to these. */
export type ProviderOrderState =
  | "placed"
  | "accepted"
  | "preparing"
  | "driver_assigned"
  | "picked_up"
  | "on_the_way"
  | "arriving"
  | "delivered"
  | "completed"
  | "cancelled"
  | "failed";

export interface ProviderOrder {
  /** The provider's own order id: the proof it exists. */
  readonly orderId: string;
  /** What the person quotes to support, where it differs. */
  readonly reference: string;
  readonly state: ProviderOrderState;
  readonly total: Money;
  readonly etaMinutes?: number | undefined;
  /** A courier's or driver's first name and vehicle, as the provider shows it. */
  readonly courier?:
    | {
        readonly name?: string | undefined;
        readonly vehicle?: string | undefined;
      }
    | undefined;
  readonly trackLink?: string | undefined;
  readonly receiptLink?: string | undefined;
  readonly cancel: CancelTerms;
}

export interface CancelQuote {
  readonly possible: boolean;
  /** What a cancel costs now. Zero or absent is free. */
  readonly fee?: Money | undefined;
  readonly why?: string | undefined;
}

export type IssueKind =
  | "missing_item"
  | "wrong_item"
  | "damaged"
  | "late"
  | "never_arrived"
  | "overcharged"
  | "driver"
  | "other";

export interface IssueReport {
  readonly orderId: string;
  readonly kind: IssueKind;
  /** The cart lines it is about, by item id. */
  readonly itemIds?: readonly string[] | undefined;
  /** Their words, short. Untrusted on the other side. */
  readonly note?: string | undefined;
  readonly idempotencyKey: string;
}

export interface IssueOutcome {
  readonly status: "refunded" | "credited" | "open" | "refused" | "handed_back";
  readonly amount?: Money | undefined;
  /** The provider's case or ticket id, to chase it. */
  readonly caseId?: string | undefined;
  /** Where the person finishes it themselves, when the provider takes issues only in its app. */
  readonly link?: string | undefined;
}

/**
 * Why a provider said no, as data: the lifecycle answers each differently. A transport fault is a
 * thrown `PortError`, after which the order is read back before anything is sent again.
 */
export type OrderRefusal =
  | "item_unavailable"
  | "price_changed"
  | "store_closed"
  | "out_of_range"
  | "payment_declined"
  | "duplicate"
  | "quote_expired"
  | "too_late"
  | "not_allowed"
  | "not_found"
  // A delivery slot taken since it was offered, or full (round 2b, GR-2): other slots are offered.
  | "slot_gone";

export class OrderRefusedError extends Error {
  readonly refusal: OrderRefusal;
  constructor(refusal: OrderRefusal, message: string) {
    super(message);
    this.name = "OrderRefusedError";
    this.refusal = refusal;
  }
}

/** What a link takes the person to. Every provider builds at least one. */
export type LinkTarget =
  | {
      readonly kind: "search";
      readonly text: string;
      readonly to?: DropOff | undefined;
    }
  | { readonly kind: "store"; readonly storeId: string }
  | {
      readonly kind: "ride";
      readonly query: RideQuery;
      readonly product?: string | undefined;
    }
  | { readonly kind: "order"; readonly orderId: string }
  | { readonly kind: "reorder"; readonly storeId: string };

export interface OnDemandPort {
  /** The adapter id, for the record and the doctor. */
  readonly provider: string;
  /** How the provider names itself, for the receipt and its attribution. */
  readonly supplier: string;
  readonly vertical: OnDemandVertical;
  readonly route: OnDemandRoute;
  readonly can: OnDemandAbilities;
  search(query: OnDemandQuery, ctl: Ctl): Promise<readonly Store[]>;
  menu(storeId: string, ctl: Ctl): Promise<readonly CatalogItem[]>;
  quote(cart: Cart, ctl: Ctl): Promise<Quote>;
  place(request: PlaceRequest, ctl: Ctl): Promise<ProviderOrder>;
  /** Null when the provider has no such order. */
  track(orderId: string, ctl: Ctl): Promise<ProviderOrder | null>;
  cancelQuote(orderId: string, ctl: Ctl): Promise<CancelQuote>;
  cancel(
    orderId: string,
    idempotencyKey: string,
    ctl: Ctl
  ): Promise<ProviderOrder>;
  reportIssue(report: IssueReport, ctl: Ctl): Promise<IssueOutcome>;
  /**
   * After a lost place: the order this quote became, if the provider made one, found again from
   * its own active orders; null when it made none (FD-4). A provider that cannot look has none,
   * and a lost place there is handed back, never resent.
   */
  readBack?(quote: Quote, ctl: Ctl): Promise<ProviderOrder | null>;
  /** A link to the provider's own app or site, or null when it has none for that target. */
  link(target: LinkTarget): string | null;
}

/** Every ability off: a link-only provider starts here and turns on nothing. */
export const linkOnly = Object.freeze({
  search: false,
  menu: false,
  quote: false,
  place: false,
  track: false,
  cancel: false,
  cancelQuote: false,
  issue: false,
  scheduled: false,
  tip: false,
  idempotentPlace: false,
} satisfies OnDemandAbilities);

/**
 * The port each vertical's chain is (decision MKI1): one chain per vertical, so a market lists its
 * food, grocery and ride partners apart, each in its own order.
 */
export const onDemandPortOf = {
  food: "food",
  grocery: "groceries",
  ride: "ride-orders",
} as const satisfies Readonly<Record<OnDemandVertical, string>>;
export type OnDemandPortId = (typeof onDemandPortOf)[OnDemandVertical];

export type OnDemandAdapterDefinition<
  TVertical extends OnDemandVertical = OnDemandVertical,
  TPort extends OnDemandPort = OnDemandPort,
> = OffChainAdapterDefinition<(typeof onDemandPortOf)[TVertical], TPort> & {
  readonly vertical: TVertical;
  readonly route: OnDemandRoute;
};

/**
 * Defines an on-demand provider on its vertical's port (ODC-1, landed by the integrate stage):
 * an ordinary `defineAdapter` definition, with the vertical and the route beside it.
 */
export function defineOnDemandAdapter<
  TVertical extends OnDemandVertical,
  TPort extends OnDemandPort = OnDemandPort,
>(options: {
  readonly vertical: TVertical;
  readonly route: OnDemandRoute;
  /** Dev market only: the simulated provider. A live provider ships off by its chain instead. */
  readonly devOnly?: boolean;
  /** The adapter's folder, where its id is not its folder's name. */
  readonly family?: string;
  readonly handling: Omit<DataHandlingInput, "port">;
  readonly requiredEnv: readonly string[];
  readonly optionalEnv?: readonly string[];
  readonly create: (deps: AdapterDeps) => TPort;
}): OnDemandAdapterDefinition<TVertical, TPort> {
  const { vertical, route, handling, ...rest } = options;
  const port: (typeof onDemandPortOf)[TVertical] = onDemandPortOf[vertical];
  return {
    ...defineOffChainAdapter<(typeof onDemandPortOf)[TVertical], TPort>({
      ...rest,
      port,
      handling: { ...handling, port },
    }),
    vertical,
    route,
  };
}
