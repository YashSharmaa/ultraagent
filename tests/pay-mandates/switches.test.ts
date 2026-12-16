/**
 * Every live switch ships off, a live key is refused while its switch is off, and the seams for the
 * agent-commerce schemes carry the mandate's own limits.
 */
import { describe, expect, it } from "vitest";
import { cashfreeMandatesDefinition } from "@adapters/mandate-payments/cashfree/definition";
import { paypalMandatesDefinition } from "@adapters/mandate-payments/paypal/definition";
import { payuMandatesDefinition } from "@adapters/mandate-payments/payu/definition";
import { razorpayMandatesDefinition } from "@adapters/mandate-payments/razorpay/definition";
import { stripeMandatesDefinition } from "@adapters/mandate-payments/stripe/definition";
import { stripeSharedTokensDefinition } from "@adapters/mandate-payments/stripe-shared-tokens/definition";
import { upiReserveDefinition } from "@adapters/mandate-payments/upi-reserve/definition";
import {
  availableMandateProviders,
  composePaymentDesk,
  payMandatesSettings,
  providerEnv,
} from "@compose/pay-mandates";
import { MemoryPaymentBook } from "@core/pay-mandates/ledger";
import { checkAgainstMandates, windowStart } from "@core/pay-mandates/evaluate";
import { draftMandate } from "@core/pay-mandates/mandate";
import type { MandateInput } from "@core/pay-mandates/mandate";
import {
  categoryCodes,
  limitsFor,
  upiReserveFor,
} from "@core/pay-mandates/schemes";
import type { Mandate } from "@core/pay-mandates/types";
import { person, start, testCrypto, testSettings } from "./kit";

function liveLookingEnv(name: string) {
  return name.endsWith("_LIVE") ? "on" : `sk_live_${"x".repeat(11)}`;
}

function nothingSpent() {
  return { amountMinor: 0, count: 0 };
}

function draft(proposal: Partial<MandateInput>) {
  return draftMandate({
    crypto: testCrypto(),
    personRef: person,
    proposal,
    now: start,
  }).ok;
}

describe("the switches as shipped", () => {
  it("leave the desk and every provider's live mode off", () => {
    const settings = payMandatesSettings();
    expect(settings.enabled).toBe(false);
    expect(Object.values(settings.live).every((on) => !on)).toBe(true);
    // PY's five, round 2b's six (PZ-8) and P6's shared payment tokens (AGB-p6-p7-4), every one off.
    expect(Object.keys(settings.live).toSorted()).toEqual([
      "adyen",
      "azupay-payto",
      "cashfree",
      "cashfree-reserve-pay",
      "paypal",
      "paytm",
      "payu",
      "phonepe",
      "razorpay",
      "square",
      "stripe",
      "stripe-shared-tokens",
    ]);
  });

  it("compose a desk that says it cannot pay yet", async () => {
    const desk = composePaymentDesk({
      book: new MemoryPaymentBook(),
      providers: new Map(),
      crypto: testCrypto(),
      now: () => start,
    });
    const outcome = await desk.pay(
      {
        personRef: person,
        payee: { id: "https://shop.example.test", name: "Shop" },
        amount: { amountMinor: 100, currency: "USD" },
        purpose: "a test",
        requestId: "r",
      },
      { market: "us", signal: new AbortController().signal }
    );
    expect(outcome.kind).toBe("off");
  });

  it("never pass a live switch from the environment, only from the settings file", () => {
    const env = providerEnv("stripe", liveLookingEnv, payMandatesSettings());
    expect(env.PAY_MANDATES_STRIPE_LIVE).toBeUndefined();
    expect(stripeMandatesDefinition.availability(env).available).toBe(false);
  });

  it("refuse a live key while the switch is off, and take it once it is on", () => {
    const live = { STRIPE_MANDATE_SECRET_KEY: `sk_live_${"x".repeat(15)}` };
    expect(stripeMandatesDefinition.availability(live)).toMatchObject({
      available: false,
      missingEnv: ["STRIPE_MANDATE_SECRET_KEY"],
    });
    expect(
      stripeMandatesDefinition.availability({
        ...live,
        PAY_MANDATES_STRIPE_LIVE: "on",
      }).available
    ).toBe(true);
    expect(
      stripeMandatesDefinition.availability({
        STRIPE_MANDATE_SECRET_KEY: "sk_test_ok0001",
      }).available
    ).toBe(true);
    const razor = {
      RAZORPAY_KEY_ID: "rzp_live_realLooking",
      RAZORPAY_KEY_SECRET: "x",
    };
    expect(razorpayMandatesDefinition.availability(razor).available).toBe(
      false
    );
    expect(
      razorpayMandatesDefinition.availability({
        ...razor,
        PAY_MANDATES_RAZORPAY_LIVE: "on",
      }).available
    ).toBe(true);
  });

  it("send Cashfree, PayU and PayPal to their sandboxes while the switch is off", async () => {
    const hosts: string[] = [];
    const fetch: typeof globalThis.fetch = async (input) => {
      hosts.push(new URL(input instanceof Request ? input.url : input).host);
      return new Response("{}", { status: 500 });
    };
    const deps = {
      fetch,
      now: () => start,
      routeFor: () => {
        throw new Error("no routes");
      },
    };
    const ctl = { market: "in", signal: new AbortController().signal };
    const ports = [
      cashfreeMandatesDefinition.create({
        ...deps,
        env: { CASHFREE_CLIENT_ID: "a", CASHFREE_CLIENT_SECRET: "b" },
      }),
      payuMandatesDefinition.create({
        ...deps,
        env: { PAYU_MERCHANT_KEY: "a", PAYU_MERCHANT_SALT: "b" },
      }),
      paypalMandatesDefinition.create({
        ...deps,
        env: { PAYPAL_CLIENT_ID: "a", PAYPAL_CLIENT_SECRET: "b" },
      }),
    ];
    for (const port of ports) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- one after another, so the hosts come in the order listed.
      await port.status("x|y|1|2026-01-01", ctl).catch(() => undefined);
    }
    expect(hosts).toEqual([
      "sandbox.cashfree.com",
      "test.payu.in",
      "api-m.sandbox.paypal.com",
    ]);
  });

  it("build only providers the market allows and whose keys are set", () => {
    const built = availableMandateProviders({
      read: (name) =>
        ({
          STRIPE_MANDATE_SECRET_KEY: "sk_test_ok0001",
          RAZORPAY_KEY_ID: "rzp_test_ok",
        })[name],
      settings: payMandatesSettings(),
      deps: {
        fetch: globalThis.fetch,
        now: () => start,
        routeFor: () => {
          throw new Error("no routes");
        },
      },
      allowed: new Set(["stripe", "razorpay", "paypal"]),
    });
    expect([...built.keys()]).toEqual(["stripe"]);
  });

  it("keep UPI Reserve's seam planned, and build shared payment tokens for test keys alone (AGB-p6-p7-4)", () => {
    expect(upiReserveDefinition.status).toBe("planned");
    expect(upiReserveDefinition.availability({}).available).toBe(false);
    // Built in P6, and still serving nothing without a key, or on a live one while its switch is off.
    expect(stripeSharedTokensDefinition.status).toBe("built");
    expect(stripeSharedTokensDefinition.availability({}).available).toBe(false);
    expect(
      stripeSharedTokensDefinition.availability({
        STRIPE_MANDATE_SECRET_KEY: `sk_live_${"x".repeat(11)}`,
      }).available
    ).toBe(false);
  });
});

function mandate(proposal: MandateInput): Mandate {
  const drafted = draftMandate({
    crypto: testCrypto(),
    personRef: person,
    proposal,
    now: start,
  });
  if (!drafted.ok) throw new Error(drafted.problems.join("; "));
  return {
    ...drafted.mandate,
    status: "active",
    token: {
      provider: "stripe",
      tokenRef: "pm_x",
      display: "Visa ending 4242",
      kind: "card",
      instant: true,
    },
  };
}

describe("a category mandate", () => {
  const food = mandate({
    description: "Food delivery, up to $40 a time",
    category: "food_delivery",
    currency: "USD",
    perPaymentMaxMinor: 4_000,
    budgetMinor: 20_000,
    kind: "recurring",
    frequency: "WEEKLY",
    expiresAt: "2027-01-01T00:00:00Z",
  });
  const request = {
    personRef: person,
    payee: { id: "https://eats.example.test", name: "Eats" },
    category: "food_delivery" as const,
    amount: { amountMinor: 3_500, currency: "USD" },
    purpose: "lunch",
    requestId: "r",
  };

  it("covers any payee in the category, and nothing outside it", () => {
    const check = (category?: typeof request.category) =>
      checkAgainstMandates({
        mandates: [food],
        request: { ...request, category },
        spentFor: nothingSpent,
        now: start,
        indiaAfaFreeLimitMinor: testSettings().indiaAfaFreeLimitMinor,
      }).verdict;
    expect(check("food_delivery")).toBe("inside");
    expect(check(undefined)).toBe("outside");
  });

  it("renews weekly from its start", () => {
    expect(windowStart(food, start + 9 * 24 * 60 * 60 * 1000)).toBe(
      start + 7 * 24 * 60 * 60 * 1000
    );
  });

  it("gives a network token the category's merchant codes, and one payment's amount at most", () => {
    const limits = limitsFor(food, request);
    expect(limits).toMatchObject({
      maxAmountMinor: 3_500,
      maxUses: 1,
      merchantCategoryCodes: categoryCodes.food_delivery,
    });
  });

  it("is never a UPI Reserve Pay block, which names one merchant in rupees", () => {
    expect(upiReserveFor(food)).toBeUndefined();
  });
});

describe("a mandate draft", () => {
  it("refuses one with no end, one past a year, and one naming both merchants and a category", () => {
    const base = {
      description: "Groceries",
      currency: "INR",
      perPaymentMaxMinor: 100,
      budgetMinor: 100,
      kind: "one_off",
      category: "groceries",
    } satisfies Partial<MandateInput>;
    expect(draft({ ...base, expiresAt: "2026-12-01T00:00:00Z" })).toBe(true);
    expect(draft(base)).toBe(false);
    expect(draft({ ...base, expiresAt: "2028-12-01T00:00:00Z" })).toBe(false);
    expect(
      draft({
        ...base,
        expiresAt: "2026-12-01T00:00:00Z",
        payees: [{ id: "a", name: "A" }],
      })
    ).toBe(false);
    expect(
      draft({ ...base, expiresAt: "2026-12-01T00:00:00Z", budgetMinor: 50 })
    ).toBe(false);
  });
});
