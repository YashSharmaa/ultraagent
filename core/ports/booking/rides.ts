/**
 * Rides on the on-demand core (round 2b, builder RD, decisions RDE1 to RDE10). A new file beside
 * `verticals.ts` and `on-demand.ts`: a ride provider is an `OnDemandPort` whose vertical is
 * `ride`, plus the two things a ride has that a delivery does not:
 * - its options before a yes: each ride type with its fare (an upfront price, or a range when the
 *   provider only estimates), any surge, the pick-up wait, and what a cancel costs at each stage;
 * - its status while it runs: the stage, the driver's first name, the vehicle and plate, a pick-up
 *   code where the provider uses one, and the provider's own share link.
 *
 * No vendor nouns live here; a provider's name arrives as data from its adapter. Nothing here
 * holds the rider's name or number: a partner that needs them (Uber Guest Rides) takes them from
 * the place call, once, as the booking needs.
 */
import type { Ctl } from "../common";
import type { Money } from "./offers";
import type {
  Cart,
  CancelTerms,
  OnDemandPort,
  PlaceRequest,
  ProviderOrder,
  ProviderOrderState,
  Quote,
} from "./on-demand";
import type { RideQuery } from "./verticals";

/** Where a ride is, from the request to the end, in the words the cancel fees are priced by. */
export type RideStage =
  | "requested"
  | "driver_assigned"
  | "driver_en_route"
  | "driver_arrived"
  | "started"
  | "completed"
  | "cancelled"
  | "no_driver";

export const rideStagesInOrder: readonly RideStage[] = [
  "requested",
  "driver_assigned",
  "driver_en_route",
  "driver_arrived",
  "started",
];

/** A ride type as the provider sells it: "UberX", "Auto", "Sedan". */
export interface RideProduct {
  readonly productId: string;
  readonly name: string;
  readonly capacity?: number | undefined;
}

/**
 * What the ride costs, as the provider says it. An upfront fare is what is charged. A range is an
 * estimate: the yes binds to its top (`high`), and a final fare above it is chased (RDE3).
 */
export type RideFare =
  | {
      readonly kind: "upfront";
      readonly total: Money;
      /** The provider's id for this price, sent with the request so the price holds. */
      readonly fareId?: string | undefined;
      /** ISO 8601. The price holds until then. */
      readonly expiresAt?: string | undefined;
    }
  | {
      readonly kind: "range";
      readonly low: Money;
      readonly high: Money;
      /** The provider's own middle figure, when it gives one. */
      readonly likely?: Money | undefined;
    };

/** What a cancel costs once the ride has reached a stage. A percentage is of the fare. */
export interface CancelStep {
  readonly from: RideStage;
  readonly fee: { readonly amount: Money } | { readonly percent: number };
}

export interface RideOption {
  readonly provider: string;
  readonly supplier: string;
  readonly product: RideProduct;
  readonly fare: RideFare;
  /** A busy-time price, before the yes, always (RDE2). `amount` is the extra it adds, where known. */
  readonly surge?:
    | {
        /** Where the provider says it; some only say prices are higher now. */
        readonly multiplier?: number | undefined;
        readonly amount?: Money | undefined;
        /** The provider's own words on it, short. Untrusted. */
        readonly note?: string | undefined;
      }
    | undefined;
  /** Minutes until a driver could be there. */
  readonly pickupEtaMinutes?: number | undefined;
  readonly tripMinutes?: number | undefined;
  /** Each fee by stage, cheapest first. Empty: the provider says nothing, so nothing is promised. */
  readonly cancelSteps: readonly CancelStep[];
  /** Seconds after a driver is assigned during which a cancel is free, where the provider says. */
  readonly freeCancelSeconds?: number | undefined;
  /** No cars near: shown, never requested. */
  readonly noCars?: boolean | undefined;
  /** Opens this ride in the provider's own app or site. */
  readonly link?: string | undefined;
}

/** A ride while it runs: what a person wants to know, and what they may share. */
export interface RideStatus {
  readonly order: ProviderOrder;
  readonly stage: RideStage;
  readonly driver?:
    | {
        /** First name only, as the provider shows it. */
        readonly name?: string | undefined;
        /** "White Toyota Camry". */
        readonly vehicle?: string | undefined;
        readonly plate?: string | undefined;
        readonly rating?: number | undefined;
      }
    | undefined;
  /** The code the rider tells the driver to start the ride, where the provider uses one. */
  readonly pickupCode?: string | undefined;
  /** Minutes until pick-up, before it; until arrival, after. */
  readonly etaMinutes?: number | undefined;
  /** The provider's own page that follows the trip, for sharing; never one of ours. */
  readonly shareLink?: string | undefined;
  /** The fare charged, once the ride is over. */
  readonly finalFare?: Money | undefined;
  /** Who ended it, when it was cancelled. */
  readonly cancelledBy?: "rider" | "driver" | "provider" | undefined;
}

/**
 * Who rides, for a partner that sends the driver's details to the rider by text and lets the
 * driver call (Uber Guest Rides, ONDC sellers). Only after the person's yes to share these with
 * that provider, and only these: a first name, a last name where the provider insists, a number.
 */
export interface Rider {
  readonly firstName: string;
  readonly lastName?: string | undefined;
  /** E.164. */
  readonly phone: string;
}

export interface RidePlaceRequest extends PlaceRequest {
  readonly rider?: Rider | undefined;
}

/**
 * A call made on the person's own account with a provider (Ola's partner API acts for a signed-in
 * Ola user): the caller hands the adapter a way to read that account's token, from the person's
 * linked connector, and nothing else. Absent, such a provider answers only what needs no account.
 */
export interface RideCtl extends Ctl {
  readonly accountToken?: (() => Promise<string | null>) | undefined;
}

export interface RidePort extends OnDemandPort {
  readonly vertical: "ride";
  /** Every ride type it offers between the two places, each priced, with its cancel fees. */
  options(query: RideQuery, ctl: Ctl): Promise<readonly RideOption[]>;
  /** A ride request: `place` with the rider, where the provider needs one. */
  request(request: RidePlaceRequest, ctl: Ctl): Promise<ProviderOrder>;
  /** The ride as it is now; null when the provider has no such ride. */
  status(orderId: string, ctl: Ctl): Promise<RideStatus | null>;
  /**
   * Whether `recent` can list the account's open rides. Where it cannot, an empty list proves
   * nothing, so a request whose answer was lost is handed back with the provider's own page,
   * never called never made (RDE5, cold audit 24). Unsaid is read as cannot.
   */
  readonly listsRecent?: boolean | undefined;
  /**
   * The rides open on the account now, for reading back a request whose answer was lost, where
   * the provider can list them; empty where it cannot.
   */
  recent(ctl: Ctl): Promise<readonly RideStatus[]>;
}

/** A ride provider on the on-demand port, with its options, request, status and recent rides. */
export function isRidePort(port: OnDemandPort): port is RidePort {
  return port.vertical === "ride" && "options" in port && "request" in port;
}

/** The cart for one ride type between two places: one line, the ride itself. */
export function rideCart(query: RideQuery, option: RideOption): Cart {
  return {
    vertical: "ride",
    storeId: option.product.productId,
    lines: [
      {
        itemId: option.product.productId,
        name: option.product.name,
        quantity: 1,
      },
    ],
    to: { address: query.to.address, point: query.to.point },
    from: query.from
      ? { address: query.from.address, point: query.from.point }
      : undefined,
  };
}

/** What the yes binds to: the upfront fare, or the top of a range. */
export function fareCeiling(fare: RideFare): Money {
  return fare.kind === "upfront" ? fare.total : fare.high;
}

export function stageIndex(stage: RideStage) {
  const index = rideStagesInOrder.indexOf(stage);
  return index === -1 ? rideStagesInOrder.length : index;
}

/** One step's fee in money: a percentage is of the fare's top. */
export function stepFee(step: CancelStep, fare: RideFare): Money {
  if ("amount" in step.fee) return step.fee.amount;
  const base = fareCeiling(fare);
  return {
    amountMinor: Math.round((base.amountMinor * step.fee.percent) / 100),
    currency: base.currency,
  };
}

export const stageWords: Readonly<Record<RideStage, string>> = {
  requested: "a driver accepts",
  driver_assigned: "a driver is assigned",
  driver_en_route: "the driver is on the way",
  driver_arrived: "the driver has arrived",
  started: "the ride starts",
  completed: "the ride ends",
  cancelled: "it is cancelled",
  no_driver: "no driver is found",
};

/**
 * Each stage as one of the core's order states, a different one each, so a change of stage is a
 * change of state on the record.
 */
export const rideOrderState: Readonly<Record<RideStage, ProviderOrderState>> = {
  requested: "placed",
  driver_assigned: "accepted",
  driver_en_route: "driver_assigned",
  driver_arrived: "arriving",
  started: "on_the_way",
  completed: "completed",
  cancelled: "cancelled",
  no_driver: "failed",
};

function cancelTerms(option: RideOption): CancelTerms {
  const charged = option.cancelSteps
    .toSorted((a, b) => stageIndex(a.from) - stageIndex(b.from))
    .find((step) => stepFee(step, option.fare).amountMinor > 0);
  if (!charged) return { possible: true };
  return {
    possible: true,
    freeUntil: stageWords[charged.from],
    feeAfter: stepFee(charged, option.fare),
  };
}

/**
 * A ride option as the core's `Quote` (decision RDE3): one line for the ride, the surge as a
 * named fee where its amount is known, and the total the yes binds to. It always adds up.
 */
export function rideQuote(input: {
  readonly option: RideOption;
  readonly quoteId: string;
  readonly expiresAt?: string | undefined;
}): Quote {
  const { option } = input;
  const total = fareCeiling(option.fare);
  const surgeAmount =
    option.surge?.amount &&
    option.surge.amount.amountMinor > 0 &&
    option.surge.amount.currency === total.currency
      ? option.surge.amount
      : undefined;
  const multiplier = option.surge?.multiplier;
  const surge =
    surgeAmount && multiplier ? { multiplier, amount: surgeAmount } : undefined;
  const base = {
    amountMinor: total.amountMinor - (surgeAmount?.amountMinor ?? 0),
    currency: total.currency,
  };
  return {
    quoteId: input.quoteId,
    provider: option.provider,
    vertical: "ride",
    storeId: option.product.productId,
    storeName: option.product.name,
    lines: [
      {
        itemId: option.product.productId,
        name:
          option.fare.kind === "range"
            ? `${option.product.name} (up to)`
            : option.product.name,
        quantity: 1,
        unitPrice: base,
        lineTotal: base,
      },
    ],
    subtotal: base,
    fees: surgeAmount
      ? [{ label: "Busy-time price", amount: surgeAmount }]
      : [],
    taxes: [],
    promotions: [],
    surge,
    total,
    etaMinutes: option.pickupEtaMinutes,
    expiresAt:
      input.expiresAt ??
      (option.fare.kind === "upfront" ? option.fare.expiresAt : undefined),
    cancel: cancelTerms(option),
  };
}

/** Whole or decimal units of a currency, as wires send them, in minor units. */
export function minorOf(value: number | string, currency: string): Money {
  const amount = Number(value);
  const digits = currency === "JPY" || currency === "KRW" ? 0 : 2;
  return { amountMinor: Math.round(amount * 10 ** digits), currency };
}
