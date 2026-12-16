/**
 * A payment processor that charges a payment method the person saved on its own hosted page, under
 * a mandate they set (round 2, PY; decisions PM1 to PM14). One adapter per processor in
 * `adapters/mandate-payments/<vendor>/`. Each runs in its documented test mode until its live
 * switch is on, and the switch ships off.
 *
 * What crosses this port is a token id, an amount, a currency, a short purpose and the operator's
 * own reference. Never card data, or a person's name beyond what the processor's own form
 * already took from them.
 */
import type { Ctl } from "./common";
/** Money in minor units, ISO 4217 upper case. */
export interface Amount {
  readonly amountMinor: number;
  readonly currency: string;
}

/** A processor's saved payment method. Never a card number: an id and what the person sees. */
export interface PaymentToken {
  readonly provider: string;
  /** The processor's id of the saved method: `pm_…`, `token_…`, a vault id, an `authpayuid`. */
  readonly tokenRef: string;
  /** The processor's customer id the token belongs to, where it has one. */
  readonly customerRef?: string | undefined;
  /** What the person sees: "Visa ending 4242", "UPI AutoPay". At most a last four. */
  readonly display: string;
  /** `upi_reserve`: money already blocked in their account (UPI Reserve Pay, round 2b PZ-2). */
  readonly kind:
    | "card"
    | "upi_autopay"
    | "upi_reserve"
    | "emandate"
    | "paypal_wallet";
  /** Indian e-mandates debit only after a pre-debit notice (RBI), so they are never instant. */
  readonly instant: boolean;
}

/**
 * Who receives the money at the processor. `platform` is the operator's own account. `partner` is a
 * booking partner onboarded to it (Stripe Connect, Razorpay Route, PayPal's partner payee).
 */
export type Destination =
  | { readonly kind: "platform" }
  | {
      readonly kind: "partner";
      readonly accountRef: string;
      readonly platformFeeMinor?: number | undefined;
    };

export type ChargeStatus =
  | "succeeded"
  | "pending"
  | "scheduled"
  | "requires_action"
  | "failed";

export interface ChargeResult {
  readonly status: ChargeStatus;
  readonly providerPaymentId: string;
  /** A processor's own receipt page, where it has one. */
  readonly receiptUrl?: string | undefined;
  /** For `requires_action`: where the person finishes it (3-D Secure, a UPI app). */
  readonly actionUrl?: string | undefined;
  /** For `scheduled`: when the processor will debit (RBI pre-debit notice). */
  readonly debitOn?: string | undefined;
  /** The processor's own code for a failure: `card_declined`. */
  readonly failureCode?: string | undefined;
  /** The processor's capture id where refunds go against it rather than the payment (PayPal). */
  readonly captureRef?: string | undefined;
}

export interface RefundResult {
  readonly status: "succeeded" | "pending" | "failed";
  readonly providerRefundId: string;
  readonly amount: Amount;
}

export interface SetupRequest {
  /** Our own id for the setup, stable across retries. */
  readonly setupId: string;
  /** The processor's customer, when one exists already. */
  readonly customerRef?: string | undefined;
  /** The mandate's limits, which an Indian e-mandate registers with the bank. */
  readonly maxAmount: Amount;
  /**
   * The mandate's whole budget, for a rail that blocks the money up front (UPI Reserve Pay,
   * round 2b PZ-3). Others register `maxAmount` per payment and ignore it.
   */
  readonly budget?: Amount | undefined;
  readonly expiresAt: string;
  readonly frequency?: string | undefined;
  readonly description: string;
  /** Where the processor sends them back to, on our own domain. */
  readonly returnUrl: string;
  /** What a processor needs of the payer to register a mandate, as the person gave it. */
  readonly payer?:
    | {
        readonly name?: string | undefined;
        readonly email?: string | undefined;
        readonly phone?: string | undefined;
      }
    | undefined;
}

export interface SetupStart {
  /** The processor's own page where they save a method. Card details are typed there, never here. */
  readonly url: string;
  /**
   * For a processor whose hosted page is reached by a form post rather than a link (PayU): what our
   * own page posts there from the person's browser. `url` is then the processor's form action.
   */
  readonly post?:
    | { readonly fields: Readonly<Record<string, string>> }
    | undefined;
  readonly setupRef: string;
  readonly customerRef?: string | undefined;
}

export type SetupOutcome =
  | { readonly state: "pending" }
  | { readonly state: "failed"; readonly reason: string }
  | { readonly state: "ready"; readonly token: PaymentToken };

export interface ChargeRequest {
  readonly token: PaymentToken;
  readonly amount: Amount;
  /** The provider sees this. A line, no personal detail. */
  readonly description: string;
  /**
   * Ours, stable across retries, and sent to the processor's own idempotency mechanism, so a
   * retry after a lost response gets the same payment back and never a second one.
   */
  readonly idempotencyKey: string;
  readonly destination: Destination;
  /** For an Indian e-mandate: what the payer gave the bank, as the processor asks for it again. */
  readonly payer?:
    | {
        readonly name?: string | undefined;
        readonly email?: string | undefined;
        readonly phone?: string | undefined;
      }
    | undefined;
}

export interface RefundRequest {
  readonly providerPaymentId: string;
  readonly captureRef?: string | undefined;
  readonly amount: Amount;
  readonly idempotencyKey: string;
  readonly reason?: string | undefined;
}

export interface MandatePaymentsPort {
  /** The adapter id, as its declaration says it. */
  readonly provider: string;
  /** Currencies it can charge in, upper case. */
  readonly currencies: readonly string[];
  /** Whether it can pay a partner onboarded to the operator's account. */
  readonly partnerPayouts: boolean;
  startSetup(request: SetupRequest, ctl: Ctl): Promise<SetupStart>;
  finishSetup(setupRef: string, ctl: Ctl): Promise<SetupOutcome>;
  /** Charge a saved method. A retry with the same key returns the first payment, never a second. */
  charge(request: ChargeRequest, ctl: Ctl): Promise<ChargeResult>;
  /**
   * The payment an earlier charge with this key made, or undefined when none was made. Asked
   * before charging again after a crash between the processor's answer and our ledger.
   */
  findByKey(
    lookup: {
      readonly idempotencyKey: string;
      readonly amount: Amount;
      /** The method it would have been charged to, where a processor files payments under it. */
      readonly token?: PaymentToken | undefined;
    },
    ctl: Ctl
  ): Promise<ChargeResult | undefined>;
  /** Where a payment has got to: a scheduled e-mandate debit settles a day or more later. */
  status(providerPaymentId: string, ctl: Ctl): Promise<ChargeResult>;
  refund(request: RefundRequest, ctl: Ctl): Promise<RefundResult>;
  /**
   * Stop the mandate behind this saved method at the processor, so a debit already asked for and
   * waiting out the pre-debit notice is never made (cold audit 116). A mandate already stopped
   * there counts as stopped. A processor that makes a debit we asked for on its own, after our
   * call returns, stops it there; one where nothing runs without a call from us (an instant charge,
   * or PayU, whose debit is our own `status` call on the debit day) has nothing to stop and says so.
   * Required, so no wrapper of the port can leave it out and a revoke read as stopped.
   */
  cancelMandate(token: PaymentToken, ctl: Ctl): Promise<void>;
}

// Agent-commerce schemes (decision PM9) --------------------------------------

/** The limits a scheme credential carries, from the mandate and the one payment. */
export interface CredentialLimits {
  readonly currency: string;
  readonly maxAmountMinor: number;
  readonly expiresAt: string;
  /** The one seller it is for, where the scheme scopes a credential to a seller. */
  readonly sellerId?: string | undefined;
  /** Card networks' merchant category codes, for a category mandate. */
  readonly merchantCategoryCodes?: readonly string[] | undefined;
  readonly maxUses: number;
}

/**
 * Where a credential stands at its scheme: usable by its seller, waiting on the person (3-D Secure
 * or a bank's own page), or spent, lapsed or revoked, which is final.
 */
export type CredentialState = "active" | "requires_action" | "deactivated";

export interface SchemeCredential {
  readonly scheme: string;
  /** The scheme's own id for the credential: a shared payment token, a network token reference. */
  readonly credentialRef: string;
  readonly limits: CredentialLimits;
  readonly state: CredentialState;
}

/** One adapter per scheme, once its programme agreement exists. */
export interface AgentCommerceScheme {
  readonly scheme: string;
  issue(
    input: {
      /** The saved method the credential is issued from. */
      readonly token: PaymentToken;
      readonly limits: CredentialLimits;
      /** The seller's own id at the scheme (a Stripe profile), as the seller gave it to us. */
      readonly sellerRef: string;
      /** Ours, stable across retries, so a retried issue is the same credential. */
      readonly idempotencyKey: string;
      /** Where the person comes back to after a step the scheme asks of them, on our own domain. */
      readonly returnUrl?: string | undefined;
    },
    ctl: Ctl
  ): Promise<SchemeCredential>;
  /** Where the credential stands now. */
  status(credentialRef: string, ctl: Ctl): Promise<CredentialState>;
  revoke(credentialRef: string, ctl: Ctl): Promise<void>;
}
