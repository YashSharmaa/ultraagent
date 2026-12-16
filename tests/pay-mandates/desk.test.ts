/**
 * The pass lines for payments under a mandate (round 2, PY), on the real Stripe adapter over a fake
 * of Stripe's documented API: a payment inside a mandate completes with a receipt and a signed
 * record; outside it the person is asked; a retry never double-charges; nothing stores a card number.
 */
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { stripeMandatesDefinition } from "@adapters/mandate-payments/stripe/definition";
import {
  fromAp2OpenPaymentMandate,
  toAp2OpenPaymentMandate,
  toAp2PaymentMandate,
} from "@core/pay-mandates/ap2";
import { CardDataRefused } from "@core/pay-mandates/card-check";
import { verifyRecords } from "@core/pay-mandates/records";
import { scanForCards } from "@core/safety/card-guard";
import type { MandateInput } from "@core/pay-mandates/mandate";
import type { PaymentRequest } from "@core/pay-mandates/types";
import { FakeStripeMandates } from "@tests/helpers/pay-fakes/stripe";
import { ctlFor, deskWith, person, start, table, testSettings } from "./kit";

const ctl = ctlFor();

function stripeOver(fake: FakeStripeMandates) {
  return stripeMandatesDefinition.create({
    env: { STRIPE_MANDATE_SECRET_KEY: `sk_test_${"x".repeat(19)}` },
    fetch: fake.wire.fetch,
    routeFor: () => {
      throw new Error("no routes here");
    },
    now: () => start,
  });
}

/** A mandate set in chat, a card saved on Stripe's page, and the person's yes. */
async function activeMandate(
  options: {
    readonly fake?: FakeStripeMandates;
    readonly proposal?: Partial<MandateInput>;
    readonly card?: string;
    /** Stands between the desk and the processor, to change one answer. */
    readonly wrap?: (
      port: ReturnType<typeof stripeOver>
    ) => ReturnType<typeof stripeOver>;
  } = {}
) {
  const fake = options.fake ?? new FakeStripeMandates();
  const port = stripeOver(fake);
  const kit = deskWith(
    new Map([["stripe", options.wrap ? options.wrap(port) : port]])
  );
  const proposed = await kit.desk.proposeMandate({
    personRef: person,
    proposal: {
      description: "Dinners at Le Petit",
      payees: [table],
      currency: "USD",
      perPaymentMaxMinor: 15_000,
      budgetMinor: 40_000,
      kind: "recurring",
      frequency: "MONTHLY",
      expiresAt: "2027-02-14T00:00:00Z",
      ...options.proposal,
    },
  });
  if (proposed.kind !== "confirm")
    throw new Error(`no draft: ${JSON.stringify(proposed)}`);
  const setup = await kit.desk.startSetup(
    {
      personRef: person,
      mandateId: proposed.mandateId,
      country: "US",
      returnUrl: "https://agent.example.test/pay/back",
    },
    ctl
  );
  if (setup.kind !== "setup") throw new Error("no setup");
  fake.completeSetup(setup.setupRef, options.card);
  const withCard = await kit.desk.finishSetup(
    {
      personRef: person,
      mandateId: proposed.mandateId,
      provider: setup.provider,
      setupRef: setup.setupRef,
    },
    ctl
  );
  if (withCard.kind !== "confirm") throw new Error("no card");
  const active = await kit.desk.confirmMandate({
    personRef: person,
    mandateId: withCard.mandateId,
    termsHash: withCard.termsHash,
  });
  if (active.kind !== "active") throw new Error("not active");
  return {
    ...kit,
    fake,
    mandate: active.mandate,
    setup,
    summary: withCard.text,
  };
}

function dinner(overrides: Partial<PaymentRequest> = {}): PaymentRequest {
  return {
    personRef: person,
    payee: table,
    amount: { amountMinor: 12_000, currency: "USD" },
    purpose: "dinner for two, Saturday 8pm",
    requestId: "booking-0001",
    ...overrides,
  };
}

describe("a payment inside a mandate", () => {
  it("completes, with a receipt and a signed record", async () => {
    const { desk, book, crypto, fake, mandate } = await activeMandate();
    const paid = await desk.pay(dinner(), ctl);
    expect(paid.kind).toBe("paid");
    if (paid.kind !== "paid") return;
    expect(fake.charges).toBe(1);
    expect(paid.text).toContain(
      "Paid $120 to Le Petit for dinner for two, Saturday 8pm."
    );
    expect(paid.text).toContain("Visa ending 4242");
    expect(paid.text).toContain("within the limit you set");
    expect(paid.text).toContain("https://pay.stripe.com/receipts/");
    const record = paid.record?.record;
    expect(record).toMatchObject({
      kind: "paid_under_mandate",
      personRef: person,
      mandateId: mandate.id,
      mandateTermsHash: mandate.termsHash,
      tokenRef: "pm_card_visa",
      outcome: "succeeded",
      amount: { amountMinor: 12_000, currency: "USD" },
    });
    const records = await book.recordsOf(person);
    expect(records.map(({ record: { kind } }) => kind)).toEqual([
      "mandate_confirmed",
      "paid_under_mandate",
    ]);
    expect(verifyRecords(crypto, records)).toEqual([]);
  });

  it("reads the mandate back in plain words before the yes", async () => {
    const { summary } = await activeMandate();
    expect(summary).toContain(
      "I can pay Le Petit up to $150 each time with Visa ending 4242."
    );
    expect(summary).toContain("Up to $400 a month, until 2027-02-14.");
    expect(summary).toContain("Shall I set this up?");
  });

  it("goes to a booking partner by a destination charge", async () => {
    const { desk, fake } = await activeMandate();
    await desk.pay(
      dinner({
        destination: {
          kind: "partner",
          accountRef: "acct_partner01",
          platformFeeMinor: 300,
        },
      }),
      ctl
    );
    expect([...fake.intents.values()][0]?.transfer_destination).toBe(
      "acct_partner01"
    );
  });

  it("renews a monthly budget, and asks once it is spent", async () => {
    const { desk, fake, clock } = await activeMandate();
    expect((await desk.pay(dinner({ requestId: "a" }), ctl)).kind).toBe("paid");
    expect((await desk.pay(dinner({ requestId: "b" }), ctl)).kind).toBe("paid");
    expect((await desk.pay(dinner({ requestId: "c" }), ctl)).kind).toBe("paid");
    // $360 of $400 gone: another $120 would go over.
    const fourth = await desk.pay(dinner({ requestId: "d" }), ctl);
    expect(fourth).toMatchObject({ kind: "ask", reasons: ["over_budget"] });
    clock.now = Date.parse("2026-12-15T09:00:00Z");
    expect((await desk.pay(dinner({ requestId: "e" }), ctl)).kind).toBe("paid");
    expect(fake.charges).toBe(4);
  });
});

describe("a payment outside every mandate", () => {
  const outside = [
    [
      "over the cap for one payment",
      dinner({ amount: { amountMinor: 20_000, currency: "USD" } }),
      ["over_per_payment"],
    ],
    [
      "to a payee not named",
      dinner({
        payee: { id: "https://other.example.test", name: "Other Place" },
      }),
      ["no_mandate"],
    ],
    [
      "in another currency",
      dinner({ amount: { amountMinor: 12_000, currency: "AUD" } }),
      ["currency"],
    ],
  ] as const;

  it.each(outside)(
    "asks, and charges nothing, when it is %s",
    async (_name, request, reasons) => {
      const { desk, fake } = await activeMandate();
      const asked = await desk.pay(request, ctl);
      expect(asked.kind).toBe("ask");
      if (asked.kind !== "ask") return;
      expect(asked.reasons).toEqual(reasons);
      expect(asked.text).toMatch(/Shall I pay it\?$/u);
      expect(fake.charges).toBe(0);
    }
  );

  it("asks once the mandate has ended, and after it is revoked", async () => {
    const { desk, fake, clock, mandate } = await activeMandate();
    clock.now = Date.parse("2027-03-01T00:00:00Z");
    const late = await desk.pay(dinner(), ctl);
    expect(late.kind === "ask" && late.reasons).toEqual(["expired"]);
    clock.now = start;
    await desk.revokeMandate({ personRef: person, mandateId: mandate.id }, ctl);
    const revoked = await desk.pay(dinner({ requestId: "after-revoke" }), ctl);
    expect(revoked.kind === "ask" && revoked.reasons).toEqual(["not_active"]);
    expect(fake.charges).toBe(0);
  });

  it("pays on the person's yes to exactly that payment, and signs that yes", async () => {
    const { desk, book, crypto, fake } = await activeMandate();
    const request = dinner({
      amount: { amountMinor: 20_000, currency: "USD" },
    });
    const asked = await desk.pay(request, ctl);
    if (asked.kind !== "ask") throw new Error("expected a question");
    expect(asked.method).toBe("Visa ending 4242");
    const paid = await desk.payWithYes(
      { request, yesHash: asked.yesHash, askedAt: asked.askedAt },
      ctl
    );
    expect(paid.kind).toBe("paid");
    if (paid.kind !== "paid") return;
    expect(paid.text).toContain("the one you said yes to");
    expect(paid.record?.record).toMatchObject({
      kind: "paid_with_yes",
      yesHash: asked.yesHash,
      mandateId: undefined,
    });
    expect(fake.charges).toBe(1);
    expect(verifyRecords(crypto, await book.recordsOf(person))).toEqual([]);
  });

  it("refuses a yes for a different amount, or one that has gone stale", async () => {
    const { desk, fake, clock } = await activeMandate();
    const request = dinner({
      amount: { amountMinor: 20_000, currency: "USD" },
    });
    const asked = await desk.pay(request, ctl);
    if (asked.kind !== "ask") throw new Error("expected a question");
    const more = {
      ...request,
      amount: { amountMinor: 90_000, currency: "USD" },
    };
    expect(
      await desk.payWithYes(
        { request: more, yesHash: asked.yesHash, askedAt: asked.askedAt },
        ctl
      )
    ).toEqual({
      kind: "refused",
      why: "yes_mismatch",
    });
    clock.now += 16 * 60_000;
    expect(
      await desk.payWithYes(
        { request, yesHash: asked.yesHash, askedAt: asked.askedAt },
        ctl
      )
    ).toEqual({
      kind: "refused",
      why: "yes_expired",
    });
    expect(fake.charges).toBe(0);
  });

  it("never pays under a draft the person has not said yes to, or with changed terms", async () => {
    const fake = new FakeStripeMandates();
    const { desk } = deskWith(new Map([["stripe", stripeOver(fake)]]));
    const proposed = await desk.proposeMandate({
      personRef: person,
      proposal: {
        description: "Dinners",
        payees: [table],
        currency: "USD",
        perPaymentMaxMinor: 15_000,
        budgetMinor: 15_000,
        kind: "one_off",
        expiresAt: "2027-01-01T00:00:00Z",
      },
    });
    if (proposed.kind !== "confirm") throw new Error("no draft");
    expect((await desk.pay(dinner(), ctl)).kind).toBe("ask");
    expect(
      await desk.confirmMandate({
        personRef: person,
        mandateId: proposed.mandateId,
        termsHash: "0".repeat(64),
      })
    ).toEqual({ kind: "refused", why: "terms_changed" });
    expect(
      await desk.confirmMandate({
        personRef: "someone-else",
        mandateId: proposed.mandateId,
        termsHash: proposed.termsHash,
      })
    ).toEqual({ kind: "refused", why: "no_draft" });
    expect(fake.charges).toBe(0);
  });
});

describe("a retry", () => {
  it("with the same request id returns the first payment", async () => {
    const { desk, fake } = await activeMandate();
    const first = await desk.pay(dinner(), ctl);
    const again = await desk.pay(dinner(), ctl);
    expect(again.kind).toBe("paid");
    expect(
      again.kind === "paid" && first.kind === "paid" && again.providerPaymentId
    ).toBe(first.kind === "paid" && first.providerPaymentId);
    expect(fake.charges).toBe(1);
  });

  it("after a lost answer finds the payment instead of making another", async () => {
    const { desk, fake } = await activeMandate();
    fake.wire.dropAnswers = 1;
    const lost = await desk.pay(dinner(), ctl);
    expect(lost.kind).toBe("unknown");
    expect(fake.charges).toBe(1);
    const again = await desk.pay(dinner(), ctl);
    expect(again.kind).toBe("paid");
    expect(fake.charges).toBe(1);
  });

  it("after a lost answer, with Stripe's search behind, gets the first payment back by its key", async () => {
    const { desk, fake } = await activeMandate();
    fake.wire.dropAnswers = 1;
    fake.searchLags = true;
    expect((await desk.pay(dinner(), ctl)).kind).toBe("unknown");
    const again = await desk.pay(dinner(), ctl);
    expect(again.kind).toBe("paid");
    expect(fake.charges).toBe(1);
    expect(fake.intents.size).toBe(1);
  });

  // R2Y2: the tool takes its request id from the model, so a model that tries again after "unknown"
  // with a fresh id (and the person's fresh yes) must not charge a second time.
  it("after a lost answer, under a new request id, charges nothing more until the first is known", async () => {
    const { desk, fake, clock } = await activeMandate();
    fake.wire.dropAnswers = 1;
    expect((await desk.pay(dinner(), ctl)).kind).toBe("unknown");
    expect(fake.charges).toBe(1);
    const again = await desk.pay(dinner({ requestId: "booking-0002" }), ctl);
    expect(again).toMatchObject({ kind: "refused", why: "earlier_unsettled" });
    expect(fake.charges).toBe(1);
    // Outside the mandate, on a yes, the same: nothing more is charged.
    const bigger = { amountMinor: 20_000, currency: "USD" };
    fake.wire.dropAnswers = 1;
    const asked = await desk.pay(
      dinner({ requestId: "big-0001", amount: bigger }),
      ctl
    );
    if (asked.kind !== "ask")
      throw new Error(`expected ask, got ${asked.kind}`);
    const lost = await desk.payWithYes(
      {
        request: dinner({ requestId: "big-0001", amount: bigger }),
        yesHash: asked.yesHash,
        askedAt: asked.askedAt,
      },
      ctl
    );
    expect(lost.kind).toBe("unknown");
    const asked2 = await desk.pay(
      dinner({ requestId: "big-0002", amount: bigger }),
      ctl
    );
    expect(asked2).toMatchObject({ kind: "refused", why: "earlier_unsettled" });
    expect(fake.charges).toBe(2);
    // Once the first is read back, a new payment to them is a new payment.
    expect((await desk.pay(dinner(), ctl)).kind).toBe("paid");
    clock.now += 60_000;
    expect(
      (await desk.pay(dinner({ requestId: "booking-0003" }), ctl)).kind
    ).toBe("paid");
    expect(fake.charges).toBe(3);
  });

  it("from many callers at once charges once", async () => {
    const { desk, fake } = await activeMandate();
    const outcomes = await Promise.all(
      Array.from({ length: 8 }, () => desk.pay(dinner(), ctl))
    );
    expect(outcomes.every(({ kind }) => kind === "paid")).toBe(true);
    expect(fake.charges).toBe(1);
  });

  it("refuses the same request id for a different payment", async () => {
    const { desk, fake } = await activeMandate();
    await desk.pay(dinner(), ctl);
    expect(
      await desk.pay(
        dinner({ amount: { amountMinor: 13_000, currency: "USD" } }),
        ctl
      )
    ).toEqual({
      kind: "refused",
      why: "request_id_reused",
    });
    expect(fake.charges).toBe(1);
  });

  it("of a refund whose answer was lost, under a new request id, refunds no more than was paid (R2Y2)", async () => {
    const { desk, fake } = await activeMandate();
    const paid = await desk.pay(dinner(), ctl);
    if (paid.kind !== "paid") throw new Error("not paid");
    fake.wire.dropAnswers = 1;
    // The refund went through at Stripe, and its answer never came back.
    await expect(
      desk.refund(
        { personRef: person, paymentKey: paid.idempotencyKey, requestId: "r1" },
        ctl
      )
    ).rejects.toThrow(/did not answer/u);
    expect(fake.refunds).toBe(1);
    const again = await desk.refund(
      { personRef: person, paymentKey: paid.idempotencyKey, requestId: "r2" },
      ctl
    );
    expect(again).toEqual({ kind: "refused", why: "over_refund" });
    expect(fake.refunds).toBe(1);
  });

  it("of a refund refunds once", async () => {
    const { desk, fake, book, crypto } = await activeMandate();
    const paid = await desk.pay(dinner(), ctl);
    if (paid.kind !== "paid") throw new Error("not paid");
    const first = await desk.refund(
      {
        personRef: person,
        paymentKey: paid.idempotencyKey,
        amountMinor: 5_000,
        requestId: "r1",
      },
      ctl
    );
    const again = await desk.refund(
      {
        personRef: person,
        paymentKey: paid.idempotencyKey,
        amountMinor: 5_000,
        requestId: "r1",
      },
      ctl
    );
    expect(first.kind).toBe("refunded");
    expect(again.kind).toBe("refunded");
    expect(fake.refunds).toBe(1);
    expect(first.kind === "refunded" && first.text).toBe(
      "$50 is on its way back from Le Petit."
    );
    const rest = await desk.refund(
      { personRef: person, paymentKey: paid.idempotencyKey, requestId: "r2" },
      ctl
    );
    expect(rest.kind).toBe("refunded");
    expect(
      await desk.refund(
        {
          personRef: person,
          paymentKey: paid.idempotencyKey,
          amountMinor: 1,
          requestId: "r3",
        },
        ctl
      )
    ).toEqual({
      kind: "refused",
      why: "over_refund",
    });
    expect(fake.refunds).toBe(2);
    const records = await book.recordsOf(person);
    expect(
      records.filter(({ record }) => record.kind === "refund")
    ).toHaveLength(2);
    expect(verifyRecords(crypto, records)).toEqual([]);
  });
});

describe("one refund yes run eight times at once (F2Y7d, CRT1)", () => {
  it("refunds once, and counts it once against what was paid", async () => {
    const { desk, fake, book } = await activeMandate();
    const paid = await desk.pay(dinner(), ctl);
    if (paid.kind !== "paid") throw new Error("not paid");
    const outcomes = await Promise.all(
      Array.from({ length: 8 }, () =>
        desk.refund(
          {
            personRef: person,
            paymentKey: paid.idempotencyKey,
            amountMinor: 5_000,
            requestId: "r1",
          },
          ctl
        )
      )
    );
    expect(outcomes.every(({ kind }) => kind === "refunded")).toBe(true);
    expect(fake.refunds).toBe(1);
    expect((await book.entry(paid.idempotencyKey))?.refundedMinor).toBe(5_000);
    const refunds = (await book.recordsOf(person)).filter(
      ({ record }) => record.kind === "refund"
    );
    expect(refunds).toHaveLength(1);
  });
});

describe("card numbers", () => {
  const card = "4242 4242 4242 4242";

  it("are refused in a mandate and in a payment, before anything is kept or sent", async () => {
    const { desk, fake } = await activeMandate();
    await expect(
      desk.proposeMandate({
        personRef: person,
        proposal: {
          description: `Use my card ${card}`,
          payees: [table],
          currency: "USD",
          perPaymentMaxMinor: 100,
          budgetMinor: 100,
          kind: "one_off",
          expiresAt: "2027-01-01T00:00:00Z",
        },
      })
    ).rejects.toBeInstanceOf(CardDataRefused);
    await expect(
      desk.pay(dinner({ purpose: `pay with ${card}`, requestId: "x" }), ctl)
    ).rejects.toBeInstanceOf(CardDataRefused);
    expect(
      fake.wire.requests.some(({ body }) => body.includes("4242424242424242"))
    ).toBe(false);
  });

  it("are nowhere in what the book holds after setting, paying, asking and refunding", async () => {
    const { desk, book } = await activeMandate();
    const paid = await desk.pay(dinner(), ctl);
    await desk.pay(
      dinner({
        amount: { amountMinor: 99_000, currency: "USD" },
        requestId: "big",
      }),
      ctl
    );
    if (paid.kind === "paid") {
      await desk.refund(
        { personRef: person, paymentKey: paid.idempotencyKey, requestId: "r" },
        ctl
      );
    }
    const held = JSON.stringify(book.dump());
    const strings = held.match(/"(?:[^"\\]|\\.)*"/gu) ?? [];
    const cards = strings.filter(
      (text) =>
        scanForCards(z.string().parse(JSON.parse(text))).verdict === "card"
    );
    expect(cards).toEqual([]);
    expect(held).not.toMatch(/"(?:number|cvc|cvv|exp_month|exp_year)"/u);
  });
});

describe("the mandate in AP2's format", () => {
  it("exports as an Open Payment Mandate and reads back to the same terms", async () => {
    const { mandate } = await activeMandate();
    const ap2 = toAp2OpenPaymentMandate(mandate, "test-key");
    expect(ap2.vct).toBe("mandate.payment.open.1");
    expect(ap2.constraints.map(({ type }) => type)).toEqual([
      "payment.allowed_payees",
      "payment.amount_range",
      "payment.budget",
      "payment.agent_recurrence",
      "payment.execution_date",
      "payment.allowed_payment_instruments",
    ]);
    const back = fromAp2OpenPaymentMandate(ap2, mandate.description);
    expect(back).toMatchObject({
      payees: [{ id: table.id, name: table.name }],
      currency: "USD",
      perPaymentMaxMinor: 15_000,
      budgetMinor: 40_000,
      kind: "recurring",
      frequency: "MONTHLY",
      expiresAt: mandate.expiresAt,
    });
  });
  it("writes each payment's closed Payment Mandate against what was approved", async () => {
    const { mandate } = await activeMandate();
    const closed = toAp2PaymentMandate({
      request: dinner(),
      token: mandate.token ?? {
        provider: "stripe",
        tokenRef: "pm_x",
        display: "x",
        kind: "card",
        instant: true,
      },
      transactionId: mandate.termsHash,
      at: "2026-11-14T09:00:00.000Z",
    });
    expect(closed).toEqual({
      vct: "mandate.payment.1",
      transaction_id: mandate.termsHash,
      payee: { id: table.id, name: table.name },
      payment_amount: { amount: 12_000, currency: "USD" },
      payment_instrument: {
        id: "stripe:pm_card_visa",
        type: "card",
        description: "Visa ending 4242",
      },
      iat: Math.floor(start / 1000),
    });
  });
});

describe("the switches", () => {
  it("leave the desk saying it cannot pay when it is off", async () => {
    const fake = new FakeStripeMandates();
    const { desk } = deskWith(new Map([["stripe", stripeOver(fake)]]), {
      settings: testSettings({ enabled: false }),
    });
    expect((await desk.pay(dinner(), ctl)).kind).toBe("off");
    expect(
      (await desk.proposeMandate({ personRef: person, proposal: {} })).kind
    ).toBe("off");
    expect(fake.wire.requests).toHaveLength(0);
  });
});

// Cold audit, 2026-11-18: the money desk's own sums and checks.
describe("the desk's sums and checks (cold audit)", () => {
  // Finding 117: a pending refund was counted twice, once as refunded and once as in flight, so
  // "the rest" came to less than the rest.
  it("asks the rest after a pending refund, and counts the pending one once", async () => {
    const asked: number[] = [];
    let first = true;
    const { desk } = await activeMandate({
      wrap: (stripe) => ({
        ...stripe,
        refund: async (request, at) => {
          asked.push(request.amount.amountMinor);
          const result = await stripe.refund(request, at);
          if (!first) return result;
          first = false;
          return { ...result, status: "pending" as const };
        },
      }),
    });
    const paid = await desk.pay(
      dinner({ amount: { amountMinor: 10_000, currency: "USD" } }),
      ctl
    );
    if (paid.kind !== "paid") throw new Error("not paid");
    await desk.refund(
      {
        personRef: person,
        paymentKey: paid.idempotencyKey,
        amountMinor: 3000,
        requestId: "r1",
      },
      ctl
    );
    const rest = await desk.refund(
      { personRef: person, paymentKey: paid.idempotencyKey, requestId: "r2" },
      ctl
    );
    expect(asked).toEqual([3000, 7000]);
    expect(rest.kind).toBe("refunded");
  });

  // Finding 249: a refund asked in one currency of a payment made in another is refused.
  it("refuses a refund in a currency the payment was not made in", async () => {
    const { desk, fake } = await activeMandate();
    const paid = await desk.pay(dinner(), ctl);
    if (paid.kind !== "paid") throw new Error("not paid");
    const refused = await desk.refund(
      {
        personRef: person,
        paymentKey: paid.idempotencyKey,
        currency: "INR",
        requestId: "r-currency",
      },
      ctl
    );
    expect(refused).toMatchObject({ kind: "refused", why: "currency" });
    expect(fake.refunds).toBe(0);
  });

  // Finding 303: a yes to a payment outside a mandate was asked with the nearest mandate's card and
  // paid with the newest one's, so with two mandates on two cards the yes never matched.
  it("pays a yes with the card it was asked with, the nearest mandate's", async () => {
    const fake = new FakeStripeMandates();
    const { desk, clock } = await activeMandate({ fake, card: "pm_card_visa" });
    clock.now += 60_000;
    const other = { id: "https://bistro.example", name: "Sample Bistro" };
    const proposed = await desk.proposeMandate({
      personRef: person,
      proposal: {
        description: "Lunches at Sample Bistro",
        payees: [other],
        currency: "USD",
        perPaymentMaxMinor: 5000,
        budgetMinor: 20_000,
        kind: "recurring",
        frequency: "MONTHLY",
        expiresAt: "2027-02-14T00:00:00Z",
      },
    });
    if (proposed.kind !== "confirm") throw new Error("no second draft");
    const setup = await desk.startSetup(
      {
        personRef: person,
        mandateId: proposed.mandateId,
        country: "US",
        returnUrl: "https://agent.example.test/pay/back",
      },
      ctl
    );
    if (setup.kind !== "setup") throw new Error("no second setup");
    fake.completeSetup(setup.setupRef, "pm_card_mastercard");
    const withCard = await desk.finishSetup(
      {
        personRef: person,
        mandateId: proposed.mandateId,
        provider: setup.provider,
        setupRef: setup.setupRef,
      },
      ctl
    );
    if (withCard.kind !== "confirm") throw new Error("no second card");
    await desk.confirmMandate({
      personRef: person,
      mandateId: withCard.mandateId,
      termsHash: withCard.termsHash,
    });
    // Over the first mandate's cap for its own payee: asked, on the first mandate's card.
    const request = dinner({
      amount: { amountMinor: 16_000, currency: "USD" },
      requestId: "booking-over",
    });
    const asked = await desk.pay(request, ctl);
    if (asked.kind !== "ask") throw new Error(`not asked: ${asked.kind}`);
    const paid = await desk.payWithYes(
      { request, yesHash: asked.yesHash, askedAt: asked.askedAt },
      ctl
    );
    expect(paid.kind).toBe("paid");
  });

  // Finding 304: "Nothing more is paid under it": a payment whose answer was lost is never charged
  // again once its mandate is revoked.
  it("asks the processor for no charge again under a mandate revoked after a lost answer", async () => {
    let chargeCalls = 0;
    const { desk, fake, mandate } = await activeMandate({
      wrap: (stripe) => ({
        ...stripe,
        charge: async (request, at) => {
          chargeCalls += 1;
          return stripe.charge(request, at);
        },
      }),
    });
    fake.wire.dropAnswers = 1;
    fake.searchLags = true;
    expect((await desk.pay(dinner(), ctl)).kind).toBe("unknown");
    expect(chargeCalls).toBe(1);
    await desk.revokeMandate({ personRef: person, mandateId: mandate.id }, ctl);
    await desk.pay(dinner(), ctl);
    expect(chargeCalls).toBe(1);
  });
});
