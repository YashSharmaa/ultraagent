/**
 * The payment desk's own words, held to what the code does (cold audit, 2026-11-18). Finding 301:
 * an amount in a currency without two decimals read a hundred times smaller than what is charged.
 * Finding 302: no line promises a link, since nothing here sends one.
 */
import { describe, expect, it } from "vitest";
import {
  amountText,
  mandateSummary,
  offText,
  payWords,
} from "@core/pay-mandates/copy";
import type { Mandate } from "@core/pay-mandates/types";

describe("the payment desk's words", () => {
  it("read an amount in its own currency's digits", () => {
    expect(amountText({ amountMinor: 10_000, currency: "JPY" })).toContain(
      "10,000"
    );
    expect(amountText({ amountMinor: 10_000, currency: "JPY" })).not.toContain(
      "100.00"
    );
    expect(amountText({ amountMinor: 1500, currency: "KWD" })).toContain(
      "1.500"
    );
  });

  it("say when no card is saved for a permission, so it cannot pay yet", () => {
    const mandate: Mandate = {
      id: "m1",
      personRef: "p",
      description: "Dinners",
      payees: [{ id: "https://bistro.example", name: "Sample Bistro" }],
      currency: "USD",
      perPaymentMaxMinor: 5000,
      budgetMinor: 20_000,
      kind: "recurring",
      frequency: "MONTHLY",
      notBefore: "2026-11-14T09:00:00Z",
      expiresAt: "2027-02-14T00:00:00Z",
      status: "draft",
      createdAt: "2026-11-14T09:00:00Z",
      termsHash: "t".repeat(64),
    };
    expect(mandateSummary(mandate)).toContain(
      "No card is saved for this yet, so it can't pay until one is."
    );
  });

  it("promise no link, since nothing here sends one", () => {
    for (const line of [offText, ...Object.values(payWords)]) {
      expect(line).not.toMatch(/link/iu);
    }
  });
});
