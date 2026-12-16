import { describe, expect, it } from "vitest";
import { dataHandlingSchema } from "@core/control-plane/types";
import type { AdapterDeps } from "@core/ports/common";
import {
  describeMandatePassLines,
  testCtl,
} from "@tests/helpers/mandate-rails";
import { azupayPaytoDefinition } from "../definition";
import { createAzupayPaytoPort } from "../port";
import { fakeAzupay } from "./wire";

function deps(
  fetch: typeof globalThis.fetch,
  clock: { now: number }
): AdapterDeps {
  return {
    env: {
      AZUPAY_CLIENT_ID: "SAMPLEBIZ",
      AZUPAY_API_KEY: "azupay-uat-key-for-tests",
    },
    fetch,
    routeFor: () => {
      throw new Error("No model here.");
    },
    now: () => clock.now,
  };
}

describe("PayTo through Azupay, behind the mandate payments port", () => {
  describeMandatePassLines({
    name: "azupay-payto",
    country: "AU",
    market: "au",
    currency: "AUD",
    smallMinor: 8_000,
    bankEnforcesCap: true,
    build: () => {
      const clock = { now: Date.parse("2026-11-14T10:00:00Z") };
      const wire = fakeAzupay();
      return {
        port: createAzupayPaytoPort(deps(wire.fetch, clock)),
        fake: wire.fake,
        clock,
        completeSetup: async (start) => {
          wire.approve(start.url);
        },
        settleAll: () => {
          wire.settleAll();
        },
      };
    },
  });

  it("declares its data handling", () => {
    expect(() =>
      dataHandlingSchema.parse({
        ...azupayPaytoDefinition.handling,
        port: "mandate-payments",
      })
    ).not.toThrow();
  });

  it("asks the bank for an agreement capped at the mandate's per-payment maximum, and sends them back to us", async () => {
    const wire = fakeAzupay();
    const port = createAzupayPaytoPort(deps(wire.fetch, { now: 0 }));
    const started = await port.startSetup(
      {
        setupId: "d".repeat(64),
        maxAmount: { amountMinor: 25_050, currency: "AUD" },
        expiresAt: "2027-01-01T00:00:00Z",
        description: "Dinners",
        returnUrl: "https://agent.example/back",
      },
      testCtl("au")
    );
    expect(wire.seen[0]?.body).toEqual({
      PaymentAgreementRequest: {
        clientTransactionId: "d".repeat(64),
        agreementMaximumAmount: "250.50",
        agreementExpiryMinutes: 60,
      },
    });
    expect(new URL(started.url).searchParams.get("redirectURL")).toBe(
      "https://agent.example/back"
    );
    expect(await port.finishSetup(started.setupRef, testCtl("au"))).toEqual({
      state: "pending",
    });
    await expect(
      port.startSetup(
        {
          setupId: "e".repeat(64),
          maxAmount: { amountMinor: 100, currency: "USD" },
          expiresAt: "2027-01-01T00:00:00Z",
          description: "x",
          returnUrl: "https://agent.example/back",
        },
        testCtl("au")
      )
    ).rejects.toThrow(/Australian dollars/u);
  });

  it("reports a bank's refusal over the agreement's limit as a failed payment, not a crash", async () => {
    const wire = fakeAzupay();
    const port = createAzupayPaytoPort(deps(wire.fetch, { now: 0 }));
    const started = await port.startSetup(
      {
        setupId: "f".repeat(64),
        maxAmount: { amountMinor: 1_000, currency: "AUD" },
        expiresAt: "2027-01-01T00:00:00Z",
        description: "Small",
        returnUrl: "https://agent.example/back",
      },
      testCtl("au")
    );
    wire.approve(started.url);
    const result = await port.charge(
      {
        token: {
          provider: "azupay-payto",
          tokenRef: started.setupRef,
          display: "PayTo agreement",
          kind: "emandate",
          instant: true,
        },
        amount: { amountMinor: 5_000, currency: "AUD" },
        description: "Too much",
        idempotencyKey: "9".repeat(64),
        destination: { kind: "platform" },
      },
      testCtl("au")
    );
    expect(result).toMatchObject({ status: "failed", failureCode: "AZP5.18" });
    expect(wire.fake.charges()).toBe(0);
  });
});
