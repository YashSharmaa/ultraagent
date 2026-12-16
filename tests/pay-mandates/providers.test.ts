/**
 * The same pass lines on each other provider's adapter over a fake of its documented API: Razorpay,
 * Cashfree and PayU in India (where RBI's pre-debit notice makes every debit scheduled, settled
 * later), and PayPal anywhere. A payment inside a mandate completes with a receipt and a signed
 * record, outside it the person is asked, a retry never moves money twice, and a refund goes once.
 */
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { cashfreeMandatesDefinition } from "@adapters/mandate-payments/cashfree/definition";
import { paypalMandatesDefinition } from "@adapters/mandate-payments/paypal/definition";
import { payuMandatesDefinition } from "@adapters/mandate-payments/payu/definition";
import { razorpayMandatesDefinition } from "@adapters/mandate-payments/razorpay/definition";
import { verifyRecords } from "@core/pay-mandates/records";
import type { PaymentRequest } from "@core/pay-mandates/types";
import type { AdapterEnv } from "@core/ports/common";
import type { MandatePaymentsPort } from "@core/ports/mandate-payments";
import {
  FakeCashfree,
  FakePayu,
  FakeRazorpay,
} from "@tests/helpers/pay-fakes/india";
import { FakePaypal } from "@tests/helpers/pay-fakes/paypal";
import { ctlFor, deskWith, person, start } from "./kit";

const shop = { id: "https://grocer.example.test", name: "Corner Grocer" };

interface Case {
  readonly name: string;
  readonly provider: string;
  readonly country: string;
  readonly currency: string;
  readonly instant: boolean;
  /**
   * The request that stops its mandate at the processor, where the processor debits a payment we
   * asked for on its own once the notice period ends. Absent: nothing runs there without our call.
   */
  readonly cancel?: (request: Request, url: URL) => Promise<boolean> | boolean;
  readonly make: () => {
    readonly fake: {
      charges: number;
      refunds: number;
      wire: { fetch: typeof globalThis.fetch; dropAnswers: number };
    };
    readonly env: AdapterEnv;
    readonly create: (
      env: AdapterEnv,
      fetch: typeof globalThis.fetch,
      now: () => number
    ) => MandatePaymentsPort;
    /** The person finishes the processor's own page. */
    readonly approve: (setupRef: string) => void;
    /** The debit day comes. */
    readonly settle: () => void;
  };
}

const deps = (
  env: AdapterEnv,
  fetch: typeof globalThis.fetch,
  now: () => number
) => ({
  env,
  fetch,
  now,
  routeFor: () => {
    throw new Error("no routes here");
  },
});

const cases: readonly Case[] = [
  {
    name: "Razorpay",
    provider: "razorpay",
    country: "IN",
    currency: "INR",
    instant: false,
    // UPI AutoPay's own cancel (Razorpay: "Cancel a token"), not the delete that keeps the mandate.
    cancel: (request, url) =>
      request.method === "PUT" &&
      url.pathname === "/v1/customers/cust_T0001/tokens/token_TUPI0001/cancel",
    make() {
      const fake = new FakeRazorpay();
      return {
        fake,
        env: {
          RAZORPAY_KEY_ID: "rzp_test_fakeKey0001",
          RAZORPAY_KEY_SECRET: "fake-secret",
        },
        create: (env, fetch, now) =>
          razorpayMandatesDefinition.create(deps(env, fetch, now)),
        approve: (ref) => {
          fake.approveRegistration(ref);
        },
        settle: () => {
          fake.settleAll();
        },
      };
    },
  },
  {
    name: "Cashfree",
    provider: "cashfree",
    country: "IN",
    currency: "INR",
    instant: false,
    // Cashfree's "Manage Subscription" with the CANCEL action.
    cancel: async (request, url) => {
      const match = /^\/pg\/subscriptions\/([^/]+)\/manage$/u.exec(
        url.pathname
      );
      if (request.method !== "POST" || !match) return false;
      const body = z
        .object({ subscription_id: z.string(), action: z.string() })
        .parse(await request.clone().json());
      return body.subscription_id === match[1] && body.action === "CANCEL";
    },
    make() {
      const fake = new FakeCashfree();
      return {
        fake,
        env: {
          CASHFREE_CLIENT_ID: "TEST-fake-app",
          CASHFREE_CLIENT_SECRET: "cfsk_ma_test_fake",
        },
        create: (env, fetch, now) =>
          cashfreeMandatesDefinition.create(deps(env, fetch, now)),
        approve: (ref) => {
          fake.activate(ref);
        },
        settle: () => {
          fake.settleAll();
        },
      };
    },
  },
  {
    name: "PayU",
    provider: "payu",
    country: "IN",
    currency: "INR",
    instant: false,
    make() {
      const fake = new FakePayu("fakeKey", "fakeSalt");
      return {
        fake,
        env: { PAYU_MERCHANT_KEY: "fakeKey", PAYU_MERCHANT_SALT: "fakeSalt" },
        create: (env, fetch, now) =>
          payuMandatesDefinition.create(deps(env, fetch, now)),
        approve: (ref) => {
          fake.register(ref);
        },
        // PayU's debit is made by `status` on the debit day, so the clock moves instead.
        settle: () => undefined,
      };
    },
  },
  {
    name: "PayPal",
    provider: "paypal",
    country: "SG",
    currency: "SGD",
    instant: true,
    make() {
      const fake = new FakePaypal();
      return {
        fake,
        env: {
          PAYPAL_CLIENT_ID: "fake-client",
          PAYPAL_CLIENT_SECRET: "fake-secret",
        },
        create: (env, fetch, now) =>
          paypalMandatesDefinition.create(deps(env, fetch, now)),
        approve: (ref) => {
          fake.approve(ref);
        },
        settle: () => undefined,
      };
    },
  },
];

async function setUp(
  item: Case,
  budgetMinor = 1_000_000,
  /** Stands in front of the processor's fake for one request, to answer it or see it. */
  front?: (request: Request) => Promise<Response | undefined>
) {
  const made = item.make();
  const clock = { now: start };
  const fetch: typeof globalThis.fetch = front
    ? async (input, init) =>
        (await front(new Request(input, init))) ??
        made.fake.wire.fetch(input, init)
    : made.fake.wire.fetch;
  const port = made.create(made.env, fetch, () => clock.now);
  const kit = deskWith(new Map([[item.provider, port]]), { clock });
  const ctl = ctlFor(item.country.toLowerCase());
  const proposed = await kit.desk.proposeMandate({
    personRef: person,
    proposal: {
      description: "Weekly groceries",
      payees: [shop],
      currency: item.currency,
      perPaymentMaxMinor: 500_000,
      budgetMinor,
      kind: "recurring",
      frequency: "MONTHLY",
      expiresAt: "2027-05-01T00:00:00Z",
    },
  });
  if (proposed.kind !== "confirm") throw new Error(JSON.stringify(proposed));
  const setup = await kit.desk.startSetup(
    {
      personRef: person,
      mandateId: proposed.mandateId,
      country: item.country,
      returnUrl: "https://agent.example.test/pay/back",
      payer: {
        name: "Test Payer",
        email: "payer@example.test",
        phone: "+919999900000",
      },
    },
    ctl
  );
  if (setup.kind !== "setup") throw new Error(JSON.stringify(setup));
  made.approve(setup.setupRef);
  const ready = await kit.desk.finishSetup(
    {
      personRef: person,
      mandateId: proposed.mandateId,
      provider: setup.provider,
      setupRef: setup.setupRef,
    },
    ctl
  );
  if (ready.kind !== "confirm") throw new Error(JSON.stringify(ready));
  const active = await kit.desk.confirmMandate({
    personRef: person,
    mandateId: ready.mandateId,
    termsHash: ready.termsHash,
  });
  if (active.kind !== "active") throw new Error(JSON.stringify(active));
  return {
    ...kit,
    ...made,
    clock,
    ctl,
    mandate: active.mandate,
    setupUrl: setup.url,
  };
}

const groceries = (
  currency: string,
  overrides: Partial<PaymentRequest> = {}
): PaymentRequest => ({
  personRef: person,
  payee: shop,
  amount: { amountMinor: 250_000, currency },
  purpose: "this week's groceries",
  requestId: "order-0001",
  ...overrides,
});

describe.each(cases)("$name under a mandate", (item) => {
  it("completes a payment inside the mandate with a receipt and a signed record", async () => {
    const kit = await setUp(item);
    expect(kit.mandate.token?.instant).toBe(item.instant);
    const first = await kit.desk.pay(groceries(item.currency), kit.ctl);
    expect(first.kind).toBe(item.instant ? "paid" : "scheduled");
    const notice = first.kind === "scheduled" ? first.text : "";
    expect(
      item.instant || notice.includes("Your bank sends you a notice first.")
    ).toBe(true);
    expect(kit.fake.charges).toBe(item.instant ? 1 : 0);
    kit.settle();
    kit.clock.now += 3 * 24 * 60 * 60 * 1000;
    const settled = item.instant
      ? first
      : await kit.desk.settle(
          person,
          first.kind === "scheduled" ? first.idempotencyKey : "",
          kit.ctl
        );
    expect(settled.kind).toBe("paid");
    if (settled.kind !== "paid") return;
    expect(settled.text).toContain("Corner Grocer");
    expect(settled.text).toContain("within the limit you set");
    expect(kit.fake.charges).toBe(1);
    const records = await kit.book.recordsOf(person);
    expect(records.at(-1)?.record).toMatchObject({
      kind: "paid_under_mandate",
      outcome: "succeeded",
      mandateId: kit.mandate.id,
    });
    expect(verifyRecords(kit.crypto, records)).toEqual([]);
    // Settling again, or the same payment asked for again, moves nothing.
    await kit.desk.settle(person, settled.idempotencyKey, kit.ctl);
    expect((await kit.desk.pay(groceries(item.currency), kit.ctl)).kind).toBe(
      "paid"
    );
    expect(kit.fake.charges).toBe(1);
  });

  it("asks outside the mandate, and charges nothing", async () => {
    const kit = await setUp(item);
    const asked = await kit.desk.pay(
      groceries(item.currency, {
        amount: { amountMinor: 600_000, currency: item.currency },
      }),
      kit.ctl
    );
    expect(asked.kind).toBe("ask");
    expect(kit.fake.wire.fetch).toBeDefined();
    expect(kit.fake.charges).toBe(0);
  });

  it("never charges twice after a lost answer", async () => {
    const kit = await setUp(item);
    kit.fake.wire.dropAnswers = 1;
    const lost = await kit.desk.pay(groceries(item.currency), kit.ctl);
    expect(lost.kind).toBe("unknown");
    const again = await kit.desk.pay(groceries(item.currency), kit.ctl);
    expect(["paid", "scheduled", "unknown"]).toContain(again.kind);
    kit.settle();
    kit.clock.now += 3 * 24 * 60 * 60 * 1000;
    const key = kit.desk.keyFor(groceries(item.currency));
    await kit.desk.settle(person, key, kit.ctl);
    await kit.desk.settle(person, key, kit.ctl);
    expect(kit.fake.charges).toBe(1);
  });

  it("refunds once, whatever the retries", async () => {
    const kit = await setUp(item);
    const first = await kit.desk.pay(groceries(item.currency), kit.ctl);
    kit.settle();
    kit.clock.now += 3 * 24 * 60 * 60 * 1000;
    const key = "idempotencyKey" in first ? first.idempotencyKey : "";
    const paid = await kit.desk.settle(person, key, kit.ctl);
    expect(paid.kind).toBe("paid");
    const refund = {
      personRef: person,
      paymentKey: key,
      amountMinor: 50_000,
      requestId: "return-1",
    };
    const one = await kit.desk.refund(refund, kit.ctl);
    const two = await kit.desk.refund(refund, kit.ctl);
    expect(one.kind).toBe("refunded");
    expect(two.kind).toBe("refunded");
    expect(kit.fake.refunds).toBe(1);
  });
});

describe("India's e-mandate limit", () => {
  it("asks for any debit over ₹15,000, since the bank needs the payer's own approval", async () => {
    const [razorpay] = cases;
    if (!razorpay) throw new Error("no case");
    const kit = await setUp(razorpay, 5_000_000);
    const big = await kit.desk.pay(
      groceries("INR", {
        amount: { amountMinor: 1_600_000, currency: "INR" },
        requestId: "big",
      }),
      kit.ctl
    );
    // ₹16,000 is also over this mandate's ₹5,000 cap for one payment.
    expect(big.kind === "ask" && big.reasons).toContain(
      "needs_own_authentication"
    );
    expect(kit.fake.charges).toBe(0);
  });
});

// Cold audit 116: "Stopped. Nothing more is paid under it." A debit already scheduled under the
// mandate is never made by us after it is revoked, and a processor that debits on its own is told
// to stop. If it does not take the stop, the desk says so, never that nothing more is paid.
describe.each(cases.filter(({ instant }) => !instant))(
  "$name, after its mandate is revoked",
  (item) => {
    async function revokedWith(answer: number) {
      const cancels: string[] = [];
      const kit = await setUp(item, 1_000_000, async (request) => {
        const url = new URL(request.url);
        if (!(await item.cancel?.(request, url))) return undefined;
        cancels.push(`${request.method} ${url.pathname}`);
        return answer === 204
          ? new Response(null, { status: 204 })
          : Response.json({}, { status: answer });
      });
      const first = await kit.desk.pay(groceries(item.currency), kit.ctl);
      expect(first.kind).toBe("scheduled");
      const revoked = await kit.desk.revokeMandate(
        { personRef: person, mandateId: kit.mandate.id },
        kit.ctl
      );
      return {
        kit,
        cancels,
        revoked,
        key: kit.desk.keyFor(groceries(item.currency)),
      };
    }

    it("makes no debit, and stops the mandate at the processor where it debits on its own", async () => {
      const { kit, cancels, revoked, key } = await revokedWith(200);
      expect(revoked).toMatchObject({ kind: "revoked", stopped: true });
      expect(cancels).toHaveLength(item.cancel ? 1 : 0);
      // The debit day comes and the desk is asked where the payment got to: it debits nothing.
      kit.clock.now += 3 * 24 * 60 * 60 * 1000;
      const settled = await kit.desk.settle(person, key, kit.ctl);
      expect(kit.fake.charges).toBe(0);
      expect(["scheduled", "failed"]).toContain(settled.kind);
    });

    it.runIf(item.cancel !== undefined)(
      "says the stop is not confirmed when the processor does not take it",
      async () => {
        const { cancels, revoked } = await revokedWith(500);
        expect(cancels.length).toBeGreaterThan(0);
        expect(revoked).toMatchObject({ kind: "revoked", stopped: false });
      }
    );
  }
);
