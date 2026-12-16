/**
 * What the payments-under-a-mandate tests share: a real Ed25519 key, the desk on the in-memory
 * book, and a provider made from a real adapter over its processor's fake. Nothing real is paid.
 */
import { createPublicKey, generateKeyPairSync } from "node:crypto";
import { paymentCrypto } from "@compose/pay-mandates";
import { payMandatesConfigSchema } from "@core/pay-mandates/config";
import type { PayMandatesConfig } from "@core/pay-mandates/config";
import { PaymentDesk } from "@core/pay-mandates/desk";
import { MemoryPaymentBook } from "@core/pay-mandates/ledger";
import type { Ctl } from "@core/ports/common";
import type { MandatePaymentsPort } from "@core/ports/mandate-payments";

export function testCrypto() {
  const { privateKey } = generateKeyPairSync("ed25519");
  const keyId = "test-key";
  return paymentCrypto({
    signingKey: privateKey,
    verifyKeys: new Map([[keyId, createPublicKey(privateKey)]]),
    keyId,
  });
}

/** The settings with the desk on, as only a test may have it; every live switch stays off. */
export function testSettings(
  overrides: Partial<PayMandatesConfig> = {}
): PayMandatesConfig {
  return payMandatesConfigSchema.parse({
    enabled: true,
    live: {
      stripe: false,
      razorpay: false,
      cashfree: false,
      payu: false,
      paypal: false,
    },
    providersByCountry: {
      US: ["stripe", "paypal"],
      AU: ["stripe"],
      IN: ["razorpay", "cashfree", "payu"],
    },
    fallbackProviders: ["paypal"],
    indiaAfaFreeLimitMinor: 1_500_000,
    yesValidMinutes: 15,
    ...overrides,
  });
}

export const start = Date.parse("2026-11-14T09:00:00Z");

export function deskWith(
  providers: ReadonlyMap<string, MandatePaymentsPort>,
  options: {
    readonly settings?: PayMandatesConfig;
    readonly clock?: { now: number };
  } = {}
) {
  const clock = options.clock ?? { now: start };
  const book = new MemoryPaymentBook();
  const crypto = testCrypto();
  const desk = new PaymentDesk({
    book,
    providers,
    crypto,
    config: options.settings ?? testSettings(),
    now: () => clock.now,
    payerOf: async () => ({
      name: "Test Payer",
      email: "payer@example.test",
      phone: "+919999900000",
    }),
  });
  return { desk, book, crypto, clock };
}

export function ctlFor(market = "us"): Ctl {
  return { market, signal: new AbortController().signal };
}

export const person = "person-ref-0001";

export const table = {
  id: "https://www.theforkexample.test/le-petit",
  name: "Le Petit",
};
