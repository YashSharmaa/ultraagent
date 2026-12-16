/**
 * Payment rails. Each rail is one adapter that declares one payment mode, a market lists the
 * modes it allows, and the chain runs the first rail that can serve this purchase. So a new rail
 * is one adapter and one line of config, and nothing here changes for it.
 *
 * We hold no card, no funds and no keys. A rail either hands the person a place to pay on their
 * own device, or uses a one-purchase token their wallet issued after they approved it there.
 */
import type { Ctl } from "./common";
import type { Money } from "./booking/offers";

export interface PurchaseItem {
  readonly name: string;
  readonly quantity: number;
  readonly unitMinor: number;
  /** The store's own id for what is bought, such as a product variant. */
  readonly sku?: string | undefined;
}

/** What a rail may need to reach the store. A rail with nothing it can use passes it on. */
export interface CheckoutHints {
  /** The store's own checkout page, reached in a browser, for the person to finish. */
  readonly checkoutUrl?: string | undefined;
  /** The store's variant ids, for a store that takes a prefilled cart in its address. */
  readonly cartVariants?:
    | readonly { readonly id: string; readonly quantity: number }[]
    | undefined;
  /** A payee's UPI address and name, as the store gave them. */
  readonly upi?:
    | { readonly payeeAddress: string; readonly payeeName: string }
    | undefined;
}

export interface Purchase {
  readonly merchant: { readonly name: string; readonly origin: string };
  readonly items: readonly PurchaseItem[];
  /** What the person approved. A rail that would charge anything else refuses. */
  readonly total: Money;
  /** What is bought and why, for a wallet that shows it when it asks the person itself. */
  readonly context: string;
  /** Binds this to the exact yes it came from: merchant, items, amount, currency and rail. */
  readonly approvalHash: string;
  readonly idempotencyKey: string;
  readonly checkout: CheckoutHints;
  /**
   * Who is buying, as they approved it: their name, email and address where it ships. A rail
   * gives it to the store at checkout and never before, so a search or a priced cart carries
   * nothing of them (the chosen-seller rule, decision BK3, and the card networks' rules for a
   * token purchase).
   */
  readonly buyer?:
    | {
        readonly name: string;
        readonly email: string;
        readonly address?: string | undefined;
      }
    | undefined;
  /** The person's own wallet connection. It never reaches a model, a log or a row. */
  readonly wallet?: { readonly accessToken: string } | undefined;
}

/** What starting a purchase came to. */
export type RailStart =
  /** Their wallet asks them itself, at this address, before anything is paid. */
  | {
      readonly kind: "awaiting_approval";
      readonly railRef: string;
      readonly approvalUrl: string;
      readonly expiresAt?: string | undefined;
    }
  /** They pay on their own device, by whatever the store offers. Nothing is paid yet. */
  | {
      readonly kind: "pay_on_device";
      readonly url: string;
      readonly what: "cart" | "checkout" | "upi";
    };

export type RailState =
  | "awaiting_approval"
  | "approved"
  | "denied"
  | "expired"
  | "failed"
  | "cancelled";

/** What the store or rail says happened. Nothing is called paid without one. */
export interface RailReceipt {
  readonly orderId: string;
  readonly total: Money;
  readonly merchantOrigin: string;
  /** The store's own page for the order, where they can see it and start a return. */
  readonly orderUrl?: string | undefined;
  readonly returnsUrl?: string | undefined;
}

/**
 * A payment handed to the person's own app, as a rail's link format says it (decisions FN5, FN6):
 * who is paid, how much, and what for. Read off a store's page, or written for a payee they named.
 */
export interface HandOffPayment {
  readonly payeeAddress: string;
  readonly payeeName: string;
  readonly amountMinor: number;
  readonly currency: string;
  readonly note?: string | undefined;
  /** The payee's own reference for it, such as a store's order id. */
  readonly reference?: string | undefined;
}

export interface PaymentsPort {
  /**
   * Whether this rail can take this purchase at all, from what is in it and with no call made:
   * a store it has a way to pay, a cart it can build, a payee it can link to.
   */
  accepts(purchase: Omit<Purchase, "approvalHash" | "idempotencyKey">): boolean;
  start(purchase: Purchase, ctl: Ctl): Promise<RailStart>;
  /** Where a rail that waits on the person has got to. */
  status(railRef: string, purchase: Purchase, ctl: Ctl): Promise<RailState>;
  /** Pay with what the person approved, and come back with the store's receipt. */
  finish(railRef: string, purchase: Purchase, ctl: Ctl): Promise<RailReceipt>;
  cancel(railRef: string, purchase: Purchase, ctl: Ctl): Promise<void>;
  /**
   * A payment link a store's own page offers, in this rail's format, read into its parts only when
   * it names a payee and an amount and nothing else (FN5). A rail with no such links leaves it out.
   */
  readHandOff?(link: string): HandOffPayment | undefined;
  /** The link that opens the person's own app on exactly this payment, in this rail's format (FN6). */
  handOffLink?(payment: HandOffPayment): string | undefined;
}
