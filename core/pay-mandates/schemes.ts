/**
 * The seams for agent-commerce schemes (decision PM9). Each scheme issues a credential that carries
 * the mandate's own limits to the network or the seller, so the limits hold even outside our code:
 *
 * - Stripe's shared payment tokens (Agentic Commerce Protocol): a token scoped to one seller, with
 *   a currency, a maximum amount and an expiry.
 * - Visa Intelligent Commerce and Mastercard Agent Pay: an agentic network token with spend
 *   controls (amount, expiry, merchant or merchant category codes), issued to a registered agent.
 * - UPI Reserve Pay (NPCI, through Razorpay's agentic payments, in private beta): an amount the
 *   person blocks in their own UPI app for one merchant, debited without a PIN each time.
 * - AP2: the mandate itself, exported by `ap2.ts`.
 *
 * Each needs a programme agreement before it can be called, so each adapter is declared and
 * planned, and this file holds the part that does not depend on one: what the credential must say,
 * worked out from the mandate, so the adapter that lands later only puts it on the wire.
 */
import type { CredentialLimits } from "../ports/mandate-payments";
import type { Mandate, MandateCategory, PaymentRequest } from "./types";

/**
 * Merchant category codes by mandate category (ISO 18245, as the card networks publish them).
 * A category mandate's network token is limited to these.
 */
export const categoryCodes: Readonly<
  Record<MandateCategory, readonly string[]>
> = {
  food_delivery: ["5812", "5814", "5499"],
  groceries: ["5411", "5422", "5441", "5451", "5462"],
  restaurants: ["5812", "5813", "5814"],
  rides: ["4121", "4111", "4131"],
  travel: ["4511", "4722", "4112", "7512"],
  stays: ["7011", "7033"],
  tickets: ["7922", "7929", "7941", "7991"],
  subscriptions: ["5968", "4899", "5815", "5816", "5817", "5818"],
  utilities: ["4900"],
  telecom: ["4812", "4814"],
};

/**
 * What one payment's credential may allow: never more than this payment, never past the mandate's
 * end, one use. A credential for the whole mandate would let a seller charge again without us.
 */
export function limitsFor(
  mandate: Mandate,
  request: PaymentRequest
): CredentialLimits {
  return {
    currency: request.amount.currency,
    maxAmountMinor: Math.min(
      request.amount.amountMinor,
      mandate.perPaymentMaxMinor
    ),
    expiresAt: mandate.expiresAt,
    sellerId: request.payee.id,
    merchantCategoryCodes: mandate.category
      ? categoryCodes[mandate.category]
      : undefined,
    maxUses: 1,
  };
}

/**
 * What a UPI Reserve Pay block would be for this mandate: one merchant, the mandate's budget, its
 * end. The person blocks it in their own UPI app; we only ever ask for it. Undefined where the
 * mandate cannot be one: not in rupees, or a category rather than a named merchant.
 */
export function upiReserveFor(mandate: Mandate) {
  const [payee, ...others] = mandate.payees ?? [];
  if (mandate.currency !== "INR" || !payee || others.length > 0)
    return undefined;
  return {
    merchantId: payee.id,
    blockAmountMinor: mandate.budgetMinor,
    perDebitMaxMinor: mandate.perPaymentMaxMinor,
    validUntil: mandate.expiresAt,
  };
}
