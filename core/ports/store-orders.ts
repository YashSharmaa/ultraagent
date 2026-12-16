/**
 * A store's own interface for an order the person already placed (round 2b, builder PU, decision
 * PUX3): cancel it, start a return, and read a refund back. Only a store that opens such an
 * interface to third-party apps with the buyer's own consent has an adapter here (eBay's
 * Post-Order API, checked 2026-11-14); every other store is followed up through the person's own
 * account in our browser, or a link to its own order page.
 *
 * Every write carries an idempotency key, one per approved action, and every answer that says a
 * cancel or a return was taken carries the store's own id for it: the positive proof
 * `core/commerce/after-sale/proof.ts` checks before anything is called done.
 */
import type { Money } from "./booking/offers";
import type { Ctl } from "./common";
import { defineOffChainAdapter } from "./parcels";
import type { OffChainAdapterDefinition } from "./parcels";

/** The person's own grant at the store, never ours. */
export interface StoreAccess {
  readonly accessToken: string;
}

export interface StoreOrderRef {
  readonly orderId: string;
  /** The store's id for one item in the order, where it acts per item. */
  readonly itemId?: string | undefined;
  readonly transactionId?: string | undefined;
}

export type StoreActionState =
  /** The store took the request and still has to accept it (a seller's approval). */
  | "requested"
  /** The store says it is done. */
  | "done"
  /** The store said no, with its reason in `says`. */
  | "refused";

export interface StoreActionResult {
  readonly state: StoreActionState;
  /** The store's own id for the cancel or return: the proof. Absent means nothing is proven. */
  readonly storeRef?: string | undefined;
  /** What it will cost them, as the store states it: a restocking fee or return postage. */
  readonly fee?: Money | undefined;
  /** The last day to send it back, ISO 8601, where the store says. */
  readonly sendBy?: string | undefined;
  /** The store's own words, briefly. Untrusted. */
  readonly says?: string | undefined;
}

export type RefundState = "none" | "pending" | "issued" | "refused";

export interface RefundReading {
  readonly state: RefundState;
  readonly amount?: Money | undefined;
  /** When the store says it issued it, ISO 8601. */
  readonly issuedAt?: string | undefined;
  readonly storeRef?: string | undefined;
}

export interface StoreOrdersPort {
  /** Which store, by its id in `core/commerce/after-sale/stores.ts`. */
  readonly store: string;
  readonly abilities: {
    readonly cancel: boolean;
    readonly startReturn: boolean;
    readonly refund: boolean;
  };
  cancel(
    request: {
      readonly access: StoreAccess;
      readonly order: StoreOrderRef;
      readonly reason: string;
      readonly idempotencyKey: string;
    },
    ctl: Ctl
  ): Promise<StoreActionResult>;
  startReturn(
    request: {
      readonly access: StoreAccess;
      readonly order: StoreOrderRef;
      readonly reason: string;
      readonly quantity: number;
      readonly idempotencyKey: string;
    },
    ctl: Ctl
  ): Promise<StoreActionResult>;
  refund(
    request: {
      readonly access: StoreAccess;
      readonly order: StoreOrderRef;
      /** The return's id, where the refund follows one. */
      readonly returnId?: string | undefined;
    },
    ctl: Ctl
  ): Promise<RefundReading>;
}

export type StoreOrdersAdapterDefinition = OffChainAdapterDefinition<
  "store-orders",
  StoreOrdersPort
>;

export function defineStoreOrdersAdapter(
  options: Omit<
    Parameters<
      typeof defineOffChainAdapter<"store-orders", StoreOrdersPort>
    >[0],
    "port"
  >
): StoreOrdersAdapterDefinition {
  return defineOffChainAdapter({ ...options, port: "store-orders" });
}
