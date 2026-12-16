/**
 * A payments processor's payouts to the person's own bank account, read only (wave 9, 9B; WS-34;
 * decision MO13): each payout in a window with its own figures worked out from the processor's own
 * ledger lines: what customers paid (gross), the processor's fees, refunds and disputes taken back,
 * and what reached the bank (net). Stripe first, by a restricted key the person makes there and
 * types on our own page (the connector's `key` kind). Numbers, days and ids only: no customer's
 * name, email, card or words ever crosses this port.
 */
import type { Ctl } from "./common";
import type { ConnectorAccess } from "./connector";

export const payoutStatuses = [
  "paid",
  "pending",
  "in_transit",
  "failed",
  "canceled",
] as const;
export type PayoutStatus = (typeof payoutStatuses)[number];

export interface Payout {
  /** The processor's own id, as `po_…`. */
  readonly id: string;
  /** The day it reached, or was due to reach, the bank, as `2026-11-02` (UTC). */
  readonly arrival: string;
  readonly status: PayoutStatus;
  /** ISO 4217, upper case. */
  readonly currency: string;
  /** What customers paid that went into it, in minor units. */
  readonly grossMinor: number;
  /** The processor's fees on it, a dispute's fee among them. */
  readonly feesMinor: number;
  /** Refunds taken out of it. */
  readonly refundsMinor: number;
  /** Disputed amounts taken back out of it. */
  readonly disputesMinor: number;
  /** What reached the bank: the payout's own amount. */
  readonly netMinor: number;
  /** The processor's ids of the disputes in it, as `dp_…`. */
  readonly disputes: readonly string[];
  /** Why a failed payout failed, as the processor's own code: `account_closed`. */
  readonly failure?: string | undefined;
}

export interface PayoutsPort {
  /**
   * Every payout whose arrival falls in `[from, to)`, oldest first, each with its figures from its
   * own ledger lines. Throws a `PortError` with a `payouts.*` code; a key the processor refuses is
   * `payouts.unauthorized`, which only a new key mends, and more payouts in the range than an
   * adapter reads at once is `payouts.too_many` (cold audit 185), never a short list.
   */
  listPayouts(
    request: {
      readonly access: ConnectorAccess;
      readonly from: string;
      readonly to: string;
    },
    ctl: Ctl
  ): Promise<readonly Payout[]>;
}
