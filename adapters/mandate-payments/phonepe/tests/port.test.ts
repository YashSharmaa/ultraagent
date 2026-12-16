import { describe, expect, it } from "vitest";
import { dataHandlingSchema } from "@core/control-plane/types";
import type { AdapterDeps } from "@core/ports/common";
import {
  describeMandatePassLines,
  testCtl,
} from "@tests/helpers/mandate-rails";
import { phonepeDefinition, phonepeRail } from "../definition";
import { createPhonepePort } from "../port";
import { fakePhonepe } from "./wire";

function deps(
  fetch: typeof globalThis.fetch,
  clock: { now: number }
): AdapterDeps {
  return {
    env: {
      PHONEPE_CLIENT_ID: "SAMPLE_UAT_CLIENT",
      PHONEPE_CLIENT_SECRET: "phonepe-uat-secret-for-tests",
      PHONEPE_CLIENT_VERSION: "1",
    },
    fetch,
    routeFor: () => {
      throw new Error("No model here.");
    },
    now: () => clock.now,
  };
}

describe("PhonePe UPI AutoPay, behind the mandate payments port", () => {
  describeMandatePassLines({
    name: "phonepe",
    country: "IN",
    market: "in",
    currency: "INR",
    smallMinor: 50_000,
    bankEnforcesCap: true,
    build: () => {
      const clock = { now: Date.parse("2026-11-14T10:00:00Z") };
      const wire = fakePhonepe(clock);
      return {
        port: createPhonepePort(deps(wire.fetch, clock)),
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

  it("declares its data handling, in India", () => {
    expect(() =>
      dataHandlingSchema.parse({
        ...phonepeDefinition.handling,
        port: "mandate-payments",
      })
    ).not.toThrow();
    expect(phonepeRail.countries).toEqual(["IN"]);
  });

  it("registers the mandate's cap, at most ₹15,000, and charges nothing for it but the penny drop", async () => {
    const clock = { now: Date.parse("2026-11-14T10:00:00Z") };
    const wire = fakePhonepe(clock);
    const port = createPhonepePort(deps(wire.fetch, clock));
    await port.startSetup(
      {
        setupId: "a1".repeat(32),
        maxAmount: { amountMinor: 5_000_000, currency: "INR" },
        expiresAt: "2027-01-01T00:00:00Z",
        frequency: "MONTHLY",
        description: "Groceries",
        returnUrl: "https://agent.example/back",
      },
      testCtl("in")
    );
    const setup = wire.seen.find((each) =>
      each.path.endsWith("/checkout/v2/pay")
    );
    expect(setup?.body).toMatchObject({
      amount: 200,
      paymentFlow: {
        type: "SUBSCRIPTION_CHECKOUT_SETUP",
        subscriptionDetails: {
          authWorkflowType: "PENNY_DROP",
          maxAmount: 1_500_000,
          frequency: "MONTHLY",
        },
      },
    });
    expect(JSON.stringify(setup?.body)).not.toMatch(
      /customerDetails|phone|email/u
    );
  });

  // Cold audit 116: a mandate revoked here is stopped at PhonePe, so a debit it was notified of
  // and would make on its own after the notice is never made.
  it("cancels the subscription, and a notified debit is then never made", async () => {
    const clock = { now: Date.parse("2026-11-14T10:00:00Z") };
    const wire = fakePhonepe(clock);
    const port = createPhonepePort(deps(wire.fetch, clock));
    const ctl = testCtl("in");
    const start = await port.startSetup(
      {
        setupId: "b2".repeat(32),
        maxAmount: { amountMinor: 500_000, currency: "INR" },
        expiresAt: "2027-01-01T00:00:00Z",
        frequency: "MONTHLY",
        description: "Groceries",
        returnUrl: "https://agent.example/back",
      },
      ctl
    );
    wire.approve(start.url);
    const ready = await port.finishSetup(start.setupRef, ctl);
    if (ready.state !== "ready") throw new Error("no mandate");
    const charged = await port.charge(
      {
        token: ready.token,
        amount: { amountMinor: 50_000, currency: "INR" },
        description: "groceries",
        idempotencyKey: "c3".repeat(32),
        destination: { kind: "platform" },
      },
      ctl
    );
    expect(charged.status).toBe("scheduled");
    await port.cancelMandate(ready.token, ctl);
    expect(
      wire.seen.filter(({ path }) =>
        path.endsWith(`/subscriptions/v2/${ready.token.tokenRef}/cancel`)
      )
    ).toHaveLength(1);
    // Already stopped there: a second cancel is no error.
    await port.cancelMandate(ready.token, ctl);
    wire.settleAll();
    clock.now += 2 * 86_400_000;
    expect((await port.status(charged.providerPaymentId, ctl)).status).toBe(
      "failed"
    );
  });

  it("reuses its access token until it nears expiry, and keeps the secret out of every URL", async () => {
    const clock = { now: Date.parse("2026-11-14T10:00:00Z") };
    const wire = fakePhonepe(clock);
    const port = createPhonepePort(deps(wire.fetch, clock));
    await port.status("Pnone", testCtl("in")).catch(() => undefined);
    await port.status("Pnone", testCtl("in")).catch(() => undefined);
    expect(wire.tokensIssued()).toBe(1);
    clock.now += 3_600_000;
    await port.status("Pnone", testCtl("in")).catch(() => undefined);
    expect(wire.tokensIssued()).toBe(2);
    for (const each of wire.seen)
      expect(each.path).not.toContain("phonepe-uat-secret-for-tests");
  });
});
