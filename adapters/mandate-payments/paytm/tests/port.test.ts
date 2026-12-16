import { describe, expect, it } from "vitest";
import { z } from "zod";
import { dataHandlingSchema } from "@core/control-plane/types";
import type { AdapterDeps } from "@core/ports/common";
import {
  describeMandatePassLines,
  testCtl,
} from "@tests/helpers/mandate-rails";
import { paytmDefinition } from "../definition";
import { createPaytmPort } from "../port";
import { fakePaytm, merchantKey } from "./wire";

function deps(
  fetch: typeof globalThis.fetch,
  clock: { now: number }
): AdapterDeps {
  return {
    env: { PAYTM_MID: "SampleStagingMid01", PAYTM_MERCHANT_KEY: merchantKey },
    fetch,
    routeFor: () => {
      throw new Error("No model here.");
    },
    now: () => clock.now,
  };
}

describe("Paytm UPI AutoPay, behind the mandate payments port", () => {
  describeMandatePassLines({
    name: "paytm",
    country: "IN",
    market: "in",
    currency: "INR",
    smallMinor: 50_000,
    bankEnforcesCap: true,
    build: () => {
      const clock = { now: Date.parse("2026-11-14T10:00:00Z") };
      const wire = fakePaytm();
      return {
        port: createPaytmPort(deps(wire.fetch, clock)),
        fake: wire.fake,
        clock,
        completeSetup: async (start) => {
          wire.approve(start.setupRef);
        },
        settleAll: () => {
          wire.settleAll();
        },
      };
    },
  });

  it("declares its data handling, in India", () => {
    expect(() =>
      dataHandlingSchema.parse({
        ...paytmDefinition.handling,
        port: "mandate-payments",
      })
    ).not.toThrow();
  });

  it("signs every request so Paytm's own checksum check passes, and sends no key in the clear", async () => {
    const clock = { now: Date.parse("2026-11-14T10:00:00Z") };
    const wire = fakePaytm();
    const port = createPaytmPort(deps(wire.fetch, clock));
    const started = await port.startSetup(
      {
        setupId: "ab".repeat(32),
        maxAmount: { amountMinor: 200_000, currency: "INR" },
        expiresAt: "2027-01-01T00:00:00Z",
        description: "Rides",
        returnUrl: "https://agent.example/back",
      },
      testCtl("in")
    );
    wire.approve(started.setupRef);
    const ready = await port.finishSetup(started.setupRef, testCtl("in"));
    expect(wire.badSignatures()).toBe(0);
    for (const each of wire.seen) expect(each.text).not.toContain(merchantKey);
    // The status answer's email, phone and VPA stop at the boundary.
    expect(JSON.stringify(ready)).not.toMatch(
      /payer@example|9876543210|sa\*\*\*\*er/u
    );
    const created = z
      .looseObject({ body: z.looseObject({}) })
      .parse(JSON.parse(wire.seen[0]?.text ?? "{}"));
    expect(created.body).toMatchObject({
      subscriptionAmountType: "VARIABLE",
      subscriptionMaxAmount: "2000.00",
      subscriptionFrequencyUnit: "ONDEMAND",
    });
    expect(JSON.stringify(created.body)).not.toMatch(/email|mobile/u);
  });

  it("dates the pre-debit notice and the collection at least a day ahead, in India's time", async () => {
    const clock = { now: Date.parse("2026-11-14T20:00:00Z") };
    const wire = fakePaytm();
    const port = createPaytmPort(deps(wire.fetch, clock));
    const started = await port.startSetup(
      {
        setupId: "cd".repeat(32),
        maxAmount: { amountMinor: 200_000, currency: "INR" },
        expiresAt: "2027-01-01T00:00:00Z",
        description: "Rides",
        returnUrl: "https://agent.example/back",
      },
      testCtl("in")
    );
    wire.approve(started.setupRef);
    const result = await port.charge(
      {
        token: {
          provider: "paytm",
          tokenRef: started.setupRef.split("|")[0] ?? "",
          display: "UPI AutoPay (Paytm)",
          kind: "upi_autopay",
          instant: false,
        },
        amount: { amountMinor: 10_000, currency: "INR" },
        description: "Ride",
        idempotencyKey: "ef".repeat(32),
        destination: { kind: "platform" },
      },
      testCtl("in")
    );
    expect(result.status).toBe("scheduled");
    const notice = wire.seen.find(
      (each) => each.path === "/subscription/preNotify"
    );
    // 20:00 UTC is 01:30 the next day in India; a day and an hour later is the 16th there.
    expect(notice?.text).toContain('"txnDate":"16-11-2026"');
    expect(Date.parse(result.debitOn ?? "") - clock.now).toBeGreaterThanOrEqual(
      86_400_000
    );
  });

  // Cold audit 116: a mandate revoked here is stopped at Paytm, so a collection it accepted and
  // would make on its own on the debit date is never made.
  it("cancels the subscription, and an accepted collection is then never made", async () => {
    const clock = { now: Date.parse("2026-11-14T10:00:00Z") };
    const wire = fakePaytm();
    const port = createPaytmPort(deps(wire.fetch, clock));
    const ctl = testCtl("in");
    const started = await port.startSetup(
      {
        setupId: "d4".repeat(32),
        maxAmount: { amountMinor: 200_000, currency: "INR" },
        expiresAt: "2027-01-01T00:00:00Z",
        description: "Rides",
        returnUrl: "https://agent.example/back",
      },
      ctl
    );
    wire.approve(started.setupRef);
    const ready = await port.finishSetup(started.setupRef, ctl);
    if (ready.state !== "ready") throw new Error("no mandate");
    const result = await port.charge(
      {
        token: ready.token,
        amount: { amountMinor: 10_000, currency: "INR" },
        description: "Ride",
        idempotencyKey: "e5".repeat(32),
        destination: { kind: "platform" },
      },
      ctl
    );
    expect(result.status).toBe("scheduled");
    await port.cancelMandate(ready.token, ctl);
    const cancels = wire.seen.filter(
      ({ path }) => path === "/subscription/cancel"
    );
    expect(cancels).toHaveLength(1);
    expect(cancels[0]?.text).toContain(`"subsId":"${ready.token.tokenRef}"`);
    // Already closed there: a second cancel is no error.
    await port.cancelMandate(ready.token, ctl);
    wire.settleAll();
    expect((await port.status(result.providerPaymentId, ctl)).status).toBe(
      "failed"
    );
  });
});
