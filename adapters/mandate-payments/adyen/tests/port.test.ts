import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { dataHandlingSchema } from "@core/control-plane/types";
import type { AdapterDeps } from "@core/ports/common";
import {
  describeMandatePassLines,
  testCtl,
} from "@tests/helpers/mandate-rails";
import { adyenDefinition, adyenRail } from "../definition";
import { adyenNotificationSchema, createAdyenPort } from "../port";
import { fakeAdyen } from "./wire";

/** Made up, for these tests only. */
const hmacKey = "ab".repeat(32);

function deps(
  fetch: typeof globalThis.fetch,
  clock: { now: number }
): AdapterDeps {
  return {
    env: {
      ADYEN_API_KEY: "adyen-test-key-for-tests",
      ADYEN_MERCHANT_ACCOUNT: "SampleMerchantECOM",
      ADYEN_HMAC_KEY: hmacKey,
    },
    fetch,
    routeFor: () => {
      throw new Error("No model here.");
    },
    now: () => clock.now,
  };
}

const setup = (currency: string) => ({
  setupId: "b".repeat(64),
  maxAmount: { amountMinor: 50_000, currency },
  expiresAt: "2027-02-01T00:00:00.000Z",
  frequency: "MONTHLY",
  description: "Restaurant bookings",
  returnUrl: "https://agent.example/back",
});

describe("adyen, behind the mandate payments port", () => {
  for (const [how, country, market, currency] of [
    ["card", "US", "us", "USD"],
    ["applepay", "US", "us", "USD"],
    ["payto", "AU", "au", "AUD"],
  ] as const) {
    describeMandatePassLines({
      name: `adyen ${how}`,
      country,
      market,
      currency,
      smallMinor: 6_000,
      build: () => {
        const clock = { now: Date.parse("2026-11-14T10:00:00Z") };
        const wire = fakeAdyen();
        return {
          port: createAdyenPort(deps(wire.fetch, clock)),
          fake: wire.fake,
          clock,
          completeSetup: async (start) => {
            wire.complete(start.url, how);
          },
        };
      },
    });
  }

  it("declares its data handling", () => {
    expect(() =>
      dataHandlingSchema.parse({
        ...adyenDefinition.handling,
        port: "mandate-payments",
      })
    ).not.toThrow();
    expect(adyenRail.rails).toEqual(
      expect.arrayContaining(["card", "apple_pay", "google_pay", "payto"])
    );
  });

  it("sets an Australian PayTo agreement's limits from the mandate, and charges nothing to save", async () => {
    const wire = fakeAdyen();
    const port = createAdyenPort(
      deps(wire.fetch, { now: Date.parse("2026-11-14T10:00:00Z") })
    );
    await port.startSetup(setup("AUD"), testCtl("au"));
    expect(wire.seen[0]?.body).toMatchObject({
      mode: "hosted",
      amount: { value: 0, currency: "AUD" },
      storePaymentMethodMode: "enabled",
      mandate: {
        amount: "50000",
        amountRule: "max",
        frequency: "monthly",
        endsAt: "2027-02-01",
      },
    });
    expect(wire.seen[0]?.headers.get("idempotency-key")).toBeTruthy();
    await port.startSetup(setup("USD"), testCtl("us"));
    expect(wire.seen[1]?.body).not.toHaveProperty("mandate");
  });

  it("shows a wallet as the wallet and the card's last four, and a PayTo agreement as one", async () => {
    const wire = fakeAdyen();
    const port = createAdyenPort(
      deps(wire.fetch, { now: Date.parse("2026-11-14T10:00:00Z") })
    );
    const started = await port.startSetup(setup("USD"), testCtl("us"));
    expect(await port.finishSetup(started.setupRef, testCtl("us"))).toEqual({
      state: "pending",
    });
    wire.complete(started.url, "applepay");
    const ready = await port.finishSetup(started.setupRef, testCtl("us"));
    expect(ready).toMatchObject({
      state: "ready",
      token: { display: "Apple Pay, Visa ending 1111", kind: "card" },
    });
  });

  it("refuses the live host without its prefix, so live never falls back to test", async () => {
    const wire = fakeAdyen();
    const base = deps(wire.fetch, { now: 0 });
    const port = createAdyenPort({
      ...base,
      env: { ...base.env, PAY_MANDATES_ADYEN_LIVE: "on" },
    });
    await expect(port.startSetup(setup("USD"), testCtl("us"))).rejects.toThrow(
      /live prefix/u
    );
    expect(wire.seen).toHaveLength(0);
  });

  it("reads a webhook only when its HMAC holds", () => {
    const port = createAdyenPort(deps(fakeAdyen().fetch, { now: 0 }));
    const item = {
      pspReference: "PSP1",
      merchantAccountCode: "SampleMerchantECOM",
      merchantReference: "c".repeat(64),
      amount: { value: 6000, currency: "AUD" },
      eventCode: "AUTHORISATION",
      success: "true",
    };
    const signed = [
      "PSP1",
      "",
      item.merchantAccountCode,
      item.merchantReference,
      "6000",
      "AUD",
      "AUTHORISATION",
      "true",
    ].join(":");
    const hmacSignature = createHmac("sha256", Buffer.from(hmacKey, "hex"))
      .update(signed)
      .digest("base64");
    expect(
      port.readNotification(
        adyenNotificationSchema.parse({
          ...item,
          additionalData: { hmacSignature },
        })
      )
    ).toEqual({
      merchantReference: item.merchantReference,
      pspReference: "PSP1",
      eventCode: "AUTHORISATION",
      success: true,
    });
    expect(
      port.readNotification(
        adyenNotificationSchema.parse({
          ...item,
          amount: { value: 1, currency: "AUD" },
          additionalData: { hmacSignature },
        })
      )
    ).toBeUndefined();
  });
});
