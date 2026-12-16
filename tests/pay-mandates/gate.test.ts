/**
 * Paying at the commit gate (round 3b, W5; PY-6, PY-7, decisions WTP7 and WTP8), on the real
 * Stripe adapter in test mode over a fake of Stripe's documented API. A payment inside a mandate
 * completes with a receipt and a signed record; outside it the person is asked, and only their yes
 * to that exact payment pays it, once; eight runs of one step at once charge once; the person's
 * own spend limits stay the outer limit. Every live switch stays off: nothing real is charged.
 */
import { describe, expect, it } from "vitest";
import { stripeMandatesDefinition } from "@adapters/mandate-payments/stripe/definition";
import { stripeKeyUsable } from "@adapters/mandate-payments/stripe/port";
import { payMandates } from "@config/settings";
import {
  mandateOverLimits,
  payAtGate,
  settleAtGate,
} from "@core/pay-mandates/gate";
import { verifyRecords } from "@core/pay-mandates/records";
import { allowedPayments } from "@core/pay-mandates/allowed";
import { moneyCard } from "@core/money/week";
import type { PaymentRequest } from "@core/pay-mandates/types";
import { FakeStripeMandates } from "@tests/helpers/pay-fakes/stripe";
import { ctlFor, deskWith, person, start, table } from "./kit";

const ctl = ctlFor();

async function activeMandate() {
  const fake = new FakeStripeMandates();
  const stripe = stripeMandatesDefinition.create({
    // Made up at run time: Stripe's test-mode shape, never a real key.
    env: { STRIPE_MANDATE_SECRET_KEY: `sk_test_${"x".repeat(19)}` },
    fetch: fake.wire.fetch,
    routeFor: () => {
      throw new Error("no routes here");
    },
    now: () => start,
  });
  const kit = deskWith(new Map([["stripe", stripe]]));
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
    },
  });
  if (proposed.kind !== "confirm") throw new Error("no draft");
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
  fake.completeSetup(setup.setupRef);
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
  return { ...kit, fake };
}

/** The booking's own id is the request id, so the gate's retry is the same payment. */
function atTheGate(overrides: Partial<PaymentRequest> = {}): PaymentRequest {
  return {
    personRef: person,
    payee: table,
    amount: { amountMinor: 12_000, currency: "USD" },
    purpose: "dinner for two, Saturday 8pm",
    requestId: "booking-trv-0001",
    ...overrides,
  };
}

describe("a payment at the commit gate", () => {
  it("inside a mandate completes in test mode, with its receipt and a signed record", async () => {
    const { desk, book, crypto, fake } = await activeMandate();
    const paid = await payAtGate(desk, { request: atTheGate() }, ctl);
    expect(paid.kind).toBe("paid");
    if (paid.kind !== "paid") return;
    expect(paid.text).toContain(
      "Paid $120 to Le Petit for dinner for two, Saturday 8pm."
    );
    expect(paid.text).toContain("within the limit you set");
    expect(fake.charges).toBe(1);
    const records = await book.recordsOf(person);
    expect(records.at(-1)?.record).toMatchObject({
      kind: "paid_under_mandate",
      outcome: "succeeded",
    });
    expect(records.at(-1)?.hash).toBe(paid.recordHash);
    expect(verifyRecords(crypto, records)).toEqual([]);
  });

  it("outside a mandate asks, charges nothing, and pays only on the yes to that payment, once", async () => {
    const { desk, book, crypto, fake } = await activeMandate();
    const request = atTheGate({
      amount: { amountMinor: 20_000, currency: "USD" },
    });
    const asked = await payAtGate(desk, { request }, ctl);
    expect(asked.kind).toBe("ask");
    if (asked.kind !== "ask") return;
    expect(asked.question).toMatch(
      /over your limit for one payment.*Shall I pay it\?$/u
    );
    expect(fake.charges).toBe(0);

    // A yes kept for another payment pays nothing.
    const other = await payAtGate(
      desk,
      {
        request: atTheGate({
          amount: { amountMinor: 25_000, currency: "USD" },
        }),
        yes: asked.pending,
      },
      ctl
    );
    expect(other).toMatchObject({ kind: "stopped", why: "yes_mismatch" });
    expect(fake.charges).toBe(0);

    const paid = await payAtGate(desk, { request, yes: asked.pending }, ctl);
    expect(paid.kind).toBe("paid");
    // The same yes again is the same payment, never a second charge.
    const again = await payAtGate(desk, { request, yes: asked.pending }, ctl);
    expect(again.kind).toBe("paid");
    expect(fake.charges).toBe(1);
    const records = await book.recordsOf(person);
    expect(records.at(-1)?.record).toMatchObject({
      kind: "paid_with_yes",
      yesHash: asked.pending.yesHash,
    });
    expect(verifyRecords(crypto, records)).toEqual([]);
  });

  it("refuses a yes past the desk's 15 minutes", async () => {
    const { desk, fake, clock } = await activeMandate();
    const request = atTheGate({
      amount: { amountMinor: 20_000, currency: "USD" },
    });
    const asked = await payAtGate(desk, { request }, ctl);
    if (asked.kind !== "ask") throw new Error("expected a question");
    clock.now += 16 * 60_000;
    expect(
      await payAtGate(desk, { request, yes: asked.pending }, ctl)
    ).toMatchObject({
      kind: "stopped",
      why: "yes_expired",
    });
    expect(fake.charges).toBe(0);
  });

  it("run eight times at once, charges once", async () => {
    const { desk, fake } = await activeMandate();
    const runs = await Promise.all(
      Array.from({ length: 8 }, () =>
        payAtGate(desk, { request: atTheGate() }, ctl)
      )
    );
    expect(runs.every((run) => run.kind === "paid")).toBe(true);
    expect(
      new Set(
        runs.map((run) => (run.kind === "paid" ? run.idempotencyKey : ""))
      ).size
    ).toBe(1);
    expect(fake.charges).toBe(1);
  });

  it("over the person's own spend limits charges nothing", async () => {
    const { desk, fake } = await activeMandate();
    const stopped = await payAtGate(
      desk,
      {
        request: atTheGate(),
        overLimit: "that's over the most you set for one purchase",
      },
      ctl
    );
    expect(stopped).toMatchObject({ kind: "stopped", why: "spend_limit" });
    expect(fake.charges).toBe(0);
  });

  it("settles a payment by its key, and says a finished one as it stands", async () => {
    const { desk } = await activeMandate();
    const paid = await payAtGate(desk, { request: atTheGate() }, ctl);
    if (paid.kind !== "paid") throw new Error("expected a payment");
    expect(
      await settleAtGate(
        desk,
        { personRef: person, idempotencyKey: paid.idempotencyKey },
        ctl
      )
    ).toMatchObject({ kind: "paid" });
    expect(
      await settleAtGate(
        desk,
        { personRef: "someone-else", idempotencyKey: paid.idempotencyKey },
        ctl
      )
    ).toMatchObject({ kind: "stopped" });
  });
});

describe("money stays in test mode", () => {
  it("ships every processor's live switch off, and the desk off", () => {
    expect(payMandates.enabled).toBe(false);
    expect(Object.values(payMandates.live).every((live) => !live)).toBe(true);
  });
  it("refuses a live key while the live switch is off, so only test mode can charge", () => {
    expect(stripeKeyUsable(`sk_test_${"x".repeat(19)}`, false)).toBe(true);
    expect(stripeKeyUsable(`sk_live_${"x".repeat(19)}`, false)).toBe(false);
  });
});

describe("a mandate against the person's own spend limits (PY-7)", () => {
  const proposal = {
    currency: "USD",
    perPaymentMaxMinor: 15_000,
    budgetMinor: 40_000,
  };
  it("fits when none is set, or within them", () => {
    expect(mandateOverLimits(undefined, proposal)).toBeUndefined();
    expect(mandateOverLimits({ currency: "USD" }, proposal)).toBeUndefined();
    expect(
      mandateOverLimits(
        {
          currency: "USD",
          perPurchaseMinor: 20_000,
          dailyMinor: 30_000,
          thirtyDayMinor: 50_000,
        },
        proposal
      )
    ).toBeUndefined();
  });
  it("is refused past any of them, or in another currency", () => {
    expect(
      mandateOverLimits({ currency: "USD", perPurchaseMinor: 10_000 }, proposal)
    ).toBe("per_purchase");
    expect(
      mandateOverLimits({ currency: "USD", dailyMinor: 10_000 }, proposal)
    ).toBe("daily");
    expect(
      mandateOverLimits({ currency: "USD", thirtyDayMinor: 30_000 }, proposal)
    ).toBe("thirty_day");
    expect(
      mandateOverLimits({ currency: "INR", perPurchaseMinor: 1 }, proposal)
    ).toBe("currency");
  });
});

// Finding 37 (cold audit, 2026-11-18): a recurring mandate's budget renews each period, so it was
// held against a day and 30 days as if it were spent once.
describe("a recurring mandate's budget against the person's own limits", () => {
  it("is scaled by how often it renews", () => {
    expect(
      mandateOverLimits(
        { currency: "USD", dailyMinor: 5000 },
        {
          currency: "USD",
          perPaymentMaxMinor: 5000,
          budgetMinor: 50_000,
          frequency: "DAILY",
        }
      )
    ).toBe("daily");
    expect(
      mandateOverLimits(
        { currency: "USD", thirtyDayMinor: 30_000 },
        {
          currency: "USD",
          perPaymentMaxMinor: 5000,
          budgetMinor: 10_000,
          frequency: "WEEKLY",
        }
      )
    ).toBe("thirty_day");
    expect(
      mandateOverLimits(
        { currency: "USD", thirtyDayMinor: 30_000 },
        {
          currency: "USD",
          perPaymentMaxMinor: 5000,
          budgetMinor: 10_000,
          frequency: "MONTHLY",
        }
      )
    ).toBeUndefined();
  });
});

describe("payments you allowed, on the money card (PY-7)", () => {
  it("shows each active mandate, what it used this period, and its last receipt", async () => {
    const { desk, book, clock } = await activeMandate();
    await payAtGate(desk, { request: atTheGate() }, ctl);
    const mandates = await book.mandatesOf(person);
    const entries = new Map(
      await Promise.all(
        mandates.map(
          async (mandate) =>
            [mandate.id, await book.entriesUnder(mandate.id)] as const
        )
      )
    );
    const allowed = allowedPayments({
      mandates,
      entriesOf: (id) => entries.get(id) ?? [],
      now: clock.now,
    });
    expect(allowed?.heading).toBe("Payments you allowed");
    expect(allowed?.lines.join("\n")).toContain(
      "I can pay Le Petit up to $150 each time"
    );
    expect(allowed?.lines.join("\n")).toContain("$120 of $400 used so far.");
    expect(allowed?.lines.join("\n")).toMatch(/2026-11-14: \$120 to Le Petit/u);
    const card = moneyCard({
      items: [],
      invoices: [],
      today: "2026-11-14",
      mode: "now",
      buttons: false,
      payButtons: false,
      allowed,
    });
    expect(card.empty).toBe(false);
    expect(card.text).toContain("Payments you allowed");
    // Nothing allowed leaves an empty card empty.
    expect(
      allowedPayments({ mandates: [], entriesOf: () => [], now: clock.now })
    ).toBeUndefined();
  });
});
