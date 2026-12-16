import { describe, expect, it } from "vitest";
import { dataHandlingSchema } from "@core/control-plane/types";
import type { AdapterDeps } from "@core/ports/common";
import type { MandatePaymentsPort } from "@core/ports/mandate-payments";
import {
  describeMandatePassLines,
  testCtl,
} from "@tests/helpers/mandate-rails";
import { cashfreeReservePayDefinition } from "../definition";
import { createCashfreeReservePayPort } from "../port";
import { fakeCashfree } from "./wire";

function deps(
  fetch: typeof globalThis.fetch,
  clock: { now: number }
): AdapterDeps {
  return {
    env: {
      CASHFREE_CLIENT_ID: "TEST-sample-app-id",
      CASHFREE_CLIENT_SECRET: "cashfree-sandbox-secret-for-tests",
    },
    fetch,
    routeFor: () => {
      throw new Error("No model here.");
    },
    now: () => clock.now,
  };
}

const smallMinor = 50_000;

/** Stands for integration request PZ-3: the desk passes the mandate's budget as the block. */
function withBudget(port: MandatePaymentsPort): MandatePaymentsPort {
  return {
    ...port,
    startSetup: async (request, ctl) => {
      const withIt = {
        ...request,
        budget: { amountMinor: smallMinor * 10, currency: "INR" },
      };
      return port.startSetup(withIt, ctl);
    },
  };
}

describe("UPI Reserve Pay through Cashfree, behind the mandate payments port", () => {
  describeMandatePassLines({
    name: "cashfree-reserve-pay",
    country: "IN",
    market: "in",
    currency: "INR",
    smallMinor,
    payer: { phone: "9999999999" },
    build: () => {
      const clock = { now: Date.parse("2026-11-14T10:00:00Z") };
      const wire = fakeCashfree();
      return {
        port: withBudget(createCashfreeReservePayPort(deps(wire.fetch, clock))),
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
        ...cashfreeReservePayDefinition.handling,
        port: "mandate-payments",
      })
    ).not.toThrow();
  });

  it("asks for an SBMD block of the budget, hands their phone the UPI link through our https page, and sends only the phone they gave", async () => {
    const wire = fakeCashfree();
    const port = createCashfreeReservePayPort(deps(wire.fetch, { now: 0 }));
    const setup = {
      setupId: "12ab".repeat(16),
      maxAmount: { amountMinor: 100_000, currency: "INR" },
      budget: { amountMinor: 500_000, currency: "INR" },
      expiresAt: "2027-01-01T00:00:00+05:30",
      description: "Food delivery",
      returnUrl: "https://agent.example/back",
      payer: { phone: "9999999999" },
    };
    const started = await port.startSetup(setup, testCtl("in"));
    expect(wire.seen[0]?.body).toMatchObject({
      subscription_meta: { category: "SBMD" },
      plan_details: { plan_type: "ON_DEMAND", plan_max_amount: 5000 },
      customer_details: { customer_phone: "9999999999" },
    });
    expect(JSON.stringify(wire.seen[0]?.body)).not.toMatch(
      /customer_name|customer_email/u
    );
    const page = new URL(started.url);
    expect(page.protocol).toBe("https:");
    expect(page.searchParams.get("link")).toMatch(/^upi:\/\/mandate/u);
  });

  it("will not start without the phone Cashfree's form needs, and asks nothing else", async () => {
    const wire = fakeCashfree();
    const port = createCashfreeReservePayPort(deps(wire.fetch, { now: 0 }));
    await expect(
      port.startSetup(
        {
          setupId: "34cd".repeat(16),
          maxAmount: { amountMinor: 100_000, currency: "INR" },
          expiresAt: "2027-01-01T00:00:00+05:30",
          description: "Food delivery",
          returnUrl: "https://agent.example/back",
        },
        testCtl("in")
      )
    ).rejects.toThrow(/phone/u);
    expect(wire.seen).toHaveLength(0);
  });
});
