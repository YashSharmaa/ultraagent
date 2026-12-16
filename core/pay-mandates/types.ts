/**
 * Payments under a mandate (round 2, builder PY, decisions PM1 to PM14).
 *
 * A person sets a mandate in chat: who may be paid (a merchant or a category), how much each time,
 * how much in all, until when, and whether it is one-off or recurring. Under it the agent may pay
 * and sends a receipt; above it or outside it, it asks. Every payment, refund and mandate leaves a
 * signed approval record: what was approved, by whom, when, against which mandate.
 *
 * Nothing here holds a card number. A payment method is a processor's token (`pm_…`, `token_…`,
 * a PayPal vault id), saved on the processor's own hosted page, so our runtime stays out of PCI DSS
 * scope beyond SAQ A (decision 21 stands: no stored cards). The mandate's shape follows AP2's
 * Open Payment Mandate (`mandate.payment.open.1`), so it exports to that format without loss.
 */

import type {
  Amount,
  ChargeStatus,
  Destination,
  PaymentToken,
} from "../ports/mandate-payments";

import type { mandateTerms } from "./mandate";

export type {
  Amount,
  ChargeResult,
  PaymentToken,
} from "../ports/mandate-payments";

/** A provider behind the mandate payments port, by its adapter id. Core names no vendor. */
type ProviderId = string;

/** A payee as the mandate names it. `id` is the merchant's own stable id: an origin or a partner id. */
interface Payee {
  readonly id: string;
  readonly name: string;
  readonly website?: string | undefined;
}

/**
 * Categories a mandate can name instead of a merchant. Closed, so a model cannot invent a wide
 * one ("anything"), and each maps to card networks' merchant category codes where a processor
 * reports one.
 */
export const mandateCategories = [
  "food_delivery",
  "groceries",
  "restaurants",
  "rides",
  "travel",
  "stays",
  "tickets",
  "subscriptions",
  "utilities",
  "telecom",
] as const;
export type MandateCategory = (typeof mandateCategories)[number];

type Frequency =
  | "ON_DEMAND"
  | "DAILY"
  | "WEEKLY"
  | "BIWEEKLY"
  | "MONTHLY"
  | "QUARTERLY"
  | "ANNUALLY";

type MandateStatus = "draft" | "active" | "used" | "revoked" | "expired";

export interface Mandate {
  readonly id: string;
  /** Who set it, as the hash the rest of the product uses for a person. Never a phone number. */
  readonly personRef: string;
  readonly status: MandateStatus;
  /** The person's own words for it, as they agreed them. */
  readonly description: string;
  /** Exactly one of payees or category. */
  readonly payees?: readonly Payee[] | undefined;
  readonly category?: MandateCategory | undefined;
  readonly currency: string;
  /** The most for any one payment, minor units (AP2 `payment.amount_range.max`). */
  readonly perPaymentMaxMinor: number;
  /** The most in all while it lasts, or per period when recurring (AP2 `payment.budget`). */
  readonly budgetMinor: number;
  readonly kind: "one_off" | "recurring";
  /** Recurring only: how often the budget renews (AP2 `payment.agent_recurrence`). */
  readonly frequency?: Frequency | undefined;
  readonly maxOccurrences?: number | undefined;
  /** ISO timestamps (AP2 `payment.execution_date`). */
  readonly notBefore: string;
  readonly expiresAt: string;
  /** The saved method it may use (AP2 `payment.allowed_payment_instruments`). */
  readonly token?: PaymentToken | undefined;
  readonly createdAt: string;
  readonly confirmedAt?: string | undefined;
  readonly revokedAt?: string | undefined;
  /** sha256 of the canonical terms the person said yes to. */
  readonly termsHash: string;
}

/** A payment the agent wants to make. */
export interface PaymentRequest {
  readonly personRef: string;
  readonly payee: Payee;
  /** The payee's category, as the booking or store reported it. */
  readonly category?: MandateCategory | undefined;
  readonly amount: Amount;
  /** What it is for, in a line: "Table for 2, Saturday 8pm". */
  readonly purpose: string;
  /**
   * The caller's own id for this payment, stable across retries: a booking id, a turn's tool call.
   * Two calls with the same one are the same payment.
   */
  readonly requestId: string;
  /** Where the money goes: our own account, or a partner onboarded to it. */
  readonly destination?: Destination | undefined;
}

/** What one signed record says happened. */
export type ApprovalKind =
  /** The person set a mandate, in their own words, and said yes to its terms. */
  | "mandate_confirmed"
  | "mandate_revoked"
  /** A payment the agent made under a mandate, without asking. */
  | "paid_under_mandate"
  /** A payment the person said yes to, one time, because it fell outside every mandate. */
  | "paid_with_yes"
  /**
   * A one-payment credential issued to one seller under a mandate (P6, AGB-p6-p7-4): a shared
   * payment token the seller charges itself, within the mandate's limits.
   */
  | "credential_issued"
  | "refund";

/**
 * The signed record (the AP2 idea: what was approved, by whom, when, against which mandate).
 * Tokens only: a token id, never a card number, and that is checked before anything is signed.
 */
export interface ApprovalRecord {
  readonly v: 1;
  readonly id: string;
  readonly kind: ApprovalKind;
  readonly personRef: string;
  readonly at: string;
  readonly mandateId?: string | undefined;
  readonly mandateTermsHash?: string | undefined;
  /** For `paid_with_yes`: the hash of the exact question the person said yes to. */
  readonly yesHash?: string | undefined;
  readonly payee?: Payee | undefined;
  readonly amount?: Amount | undefined;
  readonly purpose?: string | undefined;
  readonly provider?: ProviderId | undefined;
  readonly tokenRef?: string | undefined;
  readonly providerPaymentId?: string | undefined;
  readonly providerRefundId?: string | undefined;
  readonly idempotencyKey?: string | undefined;
  readonly outcome?: ChargeStatus | "refunded" | undefined;
  /** The previous record's hash for this person, so a removed record shows. */
  readonly prevHash: string | null;
}

export interface SignedRecord {
  readonly record: ApprovalRecord;
  /** sha256 of the canonical record, hex. */
  readonly hash: string;
  readonly keyId: string;
  /** Ed25519 over the canonical record, base64url. */
  readonly signature: string;
  /**
   * The same approval in AP2's own form (P6, AGB-p6-p7-2): a mandate's open Payment Mandate when it
   * was confirmed, or one payment's closed Payment Mandate, as an SD-JWT signed with the same key.
   * Outside `record`, since it is signed by itself; a record from before P6 has none.
   */
  readonly ap2?: string | undefined;
}

/** Exactly what a person said yes to, for a payment outside every mandate. */
interface YesTerms {
  readonly personRef: string;
  readonly requestId: string;
  readonly payee: { readonly id: string; readonly name: string };
  readonly amount: Amount;
  readonly purpose: string;
  readonly destination?: Destination | undefined;
  readonly token: {
    readonly provider: string;
    readonly tokenRef: string;
  } | null;
  readonly askedAt: string;
}

/** The terms of a mandate a person says yes to, as `mandateTerms` writes them. */
type MandateTerms = ReturnType<typeof mandateTerms>;

/** Everything the payments book keeps or signs: each passes the card check first. */
export type KeptValue =
  | Mandate
  | MandateTerms
  | LedgerEntry
  | ApprovalRecord
  | SignedRecord
  | PaymentRequest
  | YesTerms;

/** A row of the payments ledger: one per idempotency key. */
export interface LedgerEntry {
  readonly idempotencyKey: string;
  readonly personRef: string;
  readonly requestId: string;
  readonly mandateId?: string | undefined;
  readonly yesHash?: string | undefined;
  readonly provider: ProviderId;
  readonly payee: Payee;
  readonly amount: Amount;
  readonly purpose: string;
  readonly state: "claimed" | ChargeStatus;
  readonly providerPaymentId?: string | undefined;
  readonly captureRef?: string | undefined;
  readonly receiptUrl?: string | undefined;
  readonly debitOn?: string | undefined;
  readonly refundedMinor: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly recordId?: string | undefined;
  /** Set on a refund's row: the payment it gives money back from. */
  readonly refundOf?: string | undefined;
  /** The method it was charged to, so a resumed payment uses the same one. */
  readonly tokenRef?: string | undefined;
  /** What the person sees of that method: "Visa ending 4242". */
  readonly method?: string | undefined;
}
