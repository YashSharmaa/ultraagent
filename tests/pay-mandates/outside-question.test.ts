/**
 * A payment outside every mandate asks the desk's own question, with its reasons, and pays on that
 * yes only while the reasons are still those asked (the founders' answer F11, finding 248, C3F11).
 * A debit the bank must authenticate itself is refused, at the question and again before paying,
 * and no rail hears of it (ruling R1). The tool as the framework runs it: its approval's policy,
 * then its question, then `execute`, over the real desk on the in-memory book and a real adapter on
 * its processor's fake. Every live switch stays off: nothing real is charged.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { razorpayMandatesDefinition } from "@adapters/mandate-payments/razorpay/definition";
import { stripeMandatesDefinition } from "@adapters/mandate-payments/stripe/definition";
import { outsideQuestion, payWords } from "@core/pay-mandates/copy";
import type { PaymentDesk } from "@core/pay-mandates/desk";
import type { PaymentRequest } from "@core/pay-mandates/types";
import type { MandatePaymentsPort } from "@core/ports/mandate-payments";
import { FakeRazorpay } from "@tests/helpers/pay-fakes/india";
import { FakeStripeMandates } from "@tests/helpers/pay-fakes/stripe";
import { toolContextFor } from "@tests/helpers/tool-context";
import { ctlFor, deskWith, person, start, table } from "./kit";

interface State {
  desk?: PaymentDesk;
  /** Every spend the cap and limits were asked about, in order. */
  stops: { readonly amountMinor: number }[];
  /** Runs while the limits and the cap are read: after the desk's read, before its payment. */
  between?: () => Promise<void>;
}
const state = vi.hoisted((): State => ({ stops: [] }));

/** What a tool declares it asks, as `slotApproval` takes it. */
interface Asking {
  readonly ask: (
    input: never,
    notes: string,
    holds: readonly never[]
  ) => string;
}

vi.mock("@db", () => ({ db: {} }));
vi.mock("@db/services/purchases", () => ({
  readSpendLimits: async () => undefined,
}));
vi.mock("@agent/lib/commerce/buyer", () => ({
  buyerOf: () => ({
    turn: {
      conversationId: "c-1",
      subjectHash: "abcdefabcdefabcd",
      market: "in",
    },
    userId: person,
  }),
}));
vi.mock("@agent/lib/commerce/limits", () => ({
  spendLimitStop: async () => undefined,
  spendStops: async (input: {
    readonly amount: { readonly amountMinor: number };
  }) => {
    state.stops.push({ amountMinor: input.amount.amountMinor });
    await state.between?.();
    return undefined;
  },
}));
// The gate's own judgement is `slotApproval`'s, tested where it lives; here it always asks, and
// the question is the tool's, as the framework builds it.
vi.mock("@agent/lib/messaging/taint", () => ({
  slotApproval: (_tool: string, asking: Asking) => ({
    request: async () => "user-approval",
    prompt: ({ input }: { readonly input: never }) => asking.ask(input, "", []),
  }),
}));
vi.mock("@agent/lib/turn-stack", () => ({
  turnStack: async () => ({
    stack: {},
    ctl: () => ctlFor("in"),
  }),
}));
vi.mock("@compose/production", () => ({
  paymentDeskFor: async () => state.desk,
}));

const { payUnderMandate } = await import("@agent/tools/pay_mandates");

beforeEach(() => {
  state.desk = undefined;
  state.stops = [];
  state.between = undefined;
});

/** Card on file with Stripe, for dinners at Le Petit: $150.00 a payment, $400.00 a month. */
async function dinnersMandate() {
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
  const kit = await active(new Map([["stripe", stripe]]), {
    country: "US",
    currency: "USD",
    payee: table,
    perPaymentMaxMinor: 15_000,
    budgetMinor: 40_000,
    approve: (ref) => {
      fake.completeSetup(ref);
    },
  });
  return { ...kit, charges: () => fake.charges };
}

const grocer = { id: "https://grocer.example.test", name: "Corner Grocer" };

/** A UPI AutoPay mandate with Razorpay, whose debits are not instant: up to ₹50,000 a payment. */
async function groceriesMandate() {
  const fake = new FakeRazorpay();
  const razorpay = razorpayMandatesDefinition.create({
    // Made up at run time, in the test-mode shape; never a real key.
    env: {
      RAZORPAY_KEY_ID: `rzp_test_${"x".repeat(14)}`,
      RAZORPAY_KEY_SECRET: "x".repeat(24),
    },
    fetch: fake.wire.fetch,
    routeFor: () => {
      throw new Error("no routes here");
    },
    now: () => start,
  });
  const kit = await active(new Map([["razorpay", razorpay]]), {
    country: "IN",
    currency: "INR",
    payee: grocer,
    perPaymentMaxMinor: 5_000_000,
    budgetMinor: 10_000_000,
    approve: (ref) => {
      fake.approveRegistration(ref);
    },
  });
  return { ...kit, requests: () => fake.wire.requests.length };
}

async function active(
  providers: ReadonlyMap<string, MandatePaymentsPort>,
  input: {
    readonly country: string;
    readonly currency: string;
    readonly payee: { readonly id: string; readonly name: string };
    readonly perPaymentMaxMinor: number;
    readonly budgetMinor: number;
    readonly approve: (setupRef: string) => void;
  }
) {
  const kit = deskWith(providers);
  const proposed = await kit.desk.proposeMandate({
    personRef: person,
    proposal: {
      description: `Payments to ${input.payee.name}`,
      payees: [input.payee],
      currency: input.currency,
      perPaymentMaxMinor: input.perPaymentMaxMinor,
      budgetMinor: input.budgetMinor,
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
      country: input.country,
      returnUrl: "https://agent.example.test/pay/back",
      payer: {
        name: "Test Payer",
        email: "payer@example.test",
        phone: "+919999900000",
      },
    },
    ctlFor(input.country.toLowerCase())
  );
  if (setup.kind !== "setup") throw new Error(JSON.stringify(setup));
  input.approve(setup.setupRef);
  const withMethod = await kit.desk.finishSetup(
    {
      personRef: person,
      mandateId: proposed.mandateId,
      provider: setup.provider,
      setupRef: setup.setupRef,
    },
    ctlFor(input.country.toLowerCase())
  );
  if (withMethod.kind !== "confirm") throw new Error("no method");
  const confirmed = await kit.desk.confirmMandate({
    personRef: person,
    mandateId: withMethod.mandateId,
    termsHash: withMethod.termsHash,
  });
  if (confirmed.kind !== "active") throw new Error("not active");
  state.desk = kit.desk;
  return { ...kit, mandate: confirmed.mandate };
}

interface PayCall {
  readonly payee_id: string;
  readonly payee_name: string;
  readonly amount_minor: number;
  readonly currency: string;
  readonly purpose: string;
  readonly request_id: string;
}

const approval = () => {
  const gate = payUnderMandate.approval;
  if (!gate || !("request" in gate) || !("prompt" in gate)) {
    throw new Error("pay_under_mandate has no question.");
  }
  return gate;
};

/** The framework's two steps before a yes: the policy, then the question. */
async function asked(input: PayCall, callId: string) {
  const gate = approval();
  const status = await gate.request(
    // SAFETY: this policy reads `session.auth`, `toolInput` and `callId`, and nothing else of it.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The fields a gate reads.
    {
      session: { auth: { current: null, initiator: null } },
      toolInput: input,
      callId,
    } as never
  );
  const words =
    status === "user-approval"
      ? // SAFETY: the question reads the call's id and its input, and nothing else of it.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The fields a prompt reads.
        gate.prompt?.({ callId, input } as never)
      : undefined;
  return { status, words };
}

/**
 * eve runs the policy once more just before a yes is acted on (its recheck), with no question
 * shown. Here it is the same call to `request`, as the framework makes it.
 */
async function rechecked(input: PayCall, callId: string) {
  return approval().request(
    // SAFETY: as in `asked`: the fields this policy reads.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The fields a gate reads.
    {
      session: { auth: { current: null, initiator: null } },
      toolInput: input,
      callId,
    } as never
  );
}

const paid = (input: PayCall, callId: string) =>
  payUnderMandate.execute(input, toolContextFor({ callId }));

const dinner = (overrides: Partial<PayCall> = {}): PayCall => ({
  payee_id: table.id,
  payee_name: table.name,
  amount_minor: 20_000,
  currency: "USD",
  purpose: "dinner for two, Saturday 8pm",
  request_id: "booking-0001",
  ...overrides,
});

const asRequest = (input: PayCall): PaymentRequest => ({
  personRef: person,
  payee: { id: input.payee_id, name: input.payee_name },
  amount: { amountMinor: input.amount_minor, currency: input.currency },
  purpose: input.purpose,
  requestId: input.request_id,
});

describe("a payment outside every mandate", () => {
  it("asks the desk's question with its reasons, and pays once on that yes", async () => {
    const kit = await dinnersMandate();
    const call = dinner();
    const { status, words } = await asked(call, "pay-1");
    expect(status).toBe("user-approval");
    expect(words).toBe(outsideQuestion(asRequest(call), ["over_per_payment"]));
    expect(words).toContain(
      "I'm checking first because it's over your limit for one payment. Shall I pay it?"
    );
    expect(kit.charges()).toBe(0);
    expect(await paid(call, "pay-1")).toMatchObject({ done: true });
    expect(kit.charges()).toBe(1);
    // The same payment again is the same payment: nothing more is charged.
    await paid(call, "pay-1");
    expect(kit.charges()).toBe(1);
  });

  it("pays nothing when the reasons widened after the yes, and says the new question", async () => {
    const kit = await dinnersMandate();
    const call = dinner();
    await asked(call, "pay-2");
    // The permission ends before the yes is acted on: a reason they were never asked about.
    kit.clock.now = Date.parse("2027-03-01T00:00:00Z");
    const result = await paid(call, "pay-2");
    expect(result).toMatchObject({ done: false });
    expect(JSON.stringify(result)).toContain(
      "your permission for this has ended"
    );
    expect(kit.charges()).toBe(0);
    expect(state.stops).toEqual([]);
  });

  // C3V7 (cold verifier c4): the recheck before execute reads the reasons as they are then. It
  // must never stand in for the question shown: the reasons asked are those the person read.
  it("pays nothing when a reason appeared after the question, though the recheck read it", async () => {
    const kit = await dinnersMandate();
    const call = dinner();
    await asked(call, "pay-5");
    kit.clock.now = Date.parse("2027-03-01T00:00:00Z");
    expect(await rechecked(call, "pay-5")).toBe("user-approval");
    const result = await paid(call, "pay-5");
    expect(result).toMatchObject({ done: false, why: "asked_otherwise" });
    expect(kit.charges()).toBe(0);
  });

  it("pays nothing outside a mandate on a yes to a question this process never showed", async () => {
    // A question asked before the deploy, or in another process: only the recheck runs here.
    const kit = await dinnersMandate();
    const call = dinner();
    expect(await rechecked(call, "pay-6")).toBe("user-approval");
    const result = await paid(call, "pay-6");
    expect(result).toMatchObject({ done: false, why: "asked_otherwise" });
    expect(kit.charges()).toBe(0);
  });

  it("pays nothing on a yes to a payment inside a mandate that is outside it by the time it runs", async () => {
    const kit = await dinnersMandate();
    const call = dinner({ amount_minor: 12_000 });
    const { words } = await asked(call, "pay-3");
    expect(words).toBe(
      "Pay $120.00 to Le Petit for dinner for two, Saturday 8pm?"
    );
    kit.clock.now = Date.parse("2027-03-01T00:00:00Z");
    expect(await paid(call, "pay-3")).toMatchObject({ done: false });
    expect(kit.charges()).toBe(0);
  });

  it("asks as before inside a mandate, and pays on the yes", async () => {
    const kit = await dinnersMandate();
    const call = dinner({ amount_minor: 12_000 });
    const { status, words } = await asked(call, "pay-4");
    expect(status).toBe("user-approval");
    expect(words).toBe(
      "Pay $120.00 to Le Petit for dinner for two, Saturday 8pm?"
    );
    expect(await paid(call, "pay-4")).toMatchObject({ done: true });
    expect(kit.charges()).toBe(1);
    expect(state.stops).toEqual([{ amountMinor: 12_000 }]);
  });
});

describe("a debit the bank must authenticate itself (ruling R1)", () => {
  const groceries = (overrides: Partial<PayCall> = {}): PayCall => ({
    payee_id: grocer.id,
    payee_name: grocer.name,
    // ₹20,000.00: inside the mandate, over the limit RBI lets go without the payer's own step.
    amount_minor: 2_000_000,
    currency: "INR",
    purpose: "this week's groceries",
    request_id: "order-0001",
    ...overrides,
  });

  it("is refused at the question, with no question and no rail call", async () => {
    const kit = await groceriesMandate();
    const before = kit.requests();
    const { status } = await asked(groceries(), "upi-1");
    const refused: unknown = expect.stringContaining(
      payWords.ownAuthentication
    );
    expect(status).toEqual({ type: "denied", reason: refused });
    expect(kit.requests()).toBe(before);
  });

  it("is refused before paying when the reason first appears after the yes", async () => {
    const kit = await groceriesMandate();
    const { mandate } = kit;
    if (!mandate.token) throw new Error("no token");
    // Asked while its saved method could debit at once, so no step of the bank's was needed.
    await kit.book.putMandate({
      ...mandate,
      token: { ...mandate.token, instant: true },
    });
    const { status } = await asked(groceries(), "upi-2");
    expect(status).toBe("user-approval");
    // The method changes before the yes is acted on: now the bank must authenticate it.
    await kit.book.putMandate(mandate);
    const before = kit.requests();
    const result = await paid(groceries(), "upi-2");
    const refused: unknown = expect.stringContaining(
      payWords.ownAuthentication
    );
    expect(result).toMatchObject({ done: false, say: refused });
    expect(kit.requests()).toBe(before);
    expect(state.stops).toEqual([]);
  });
});

// C3V20 (cold verifier c2): the desk's own read at payment, after the yes's read, is checked too.
// A reason that appears between the two pays nothing, and a debit the bank must now authenticate
// itself gets the R1 line, never a question.
describe("a reason that appears between the read and the payment", () => {
  it("pays nothing when the reasons widen at the payment itself", async () => {
    const kit = await dinnersMandate();
    const call = dinner();
    await asked(call, "pay-7");
    state.between = () => {
      kit.clock.now = Date.parse("2027-03-01T00:00:00Z");
      return Promise.resolve();
    };
    const result = await paid(call, "pay-7");
    expect(result).toMatchObject({ done: false, why: "asked_otherwise" });
    expect(kit.charges()).toBe(0);
  });

  it("refuses with the R1 line when the bank must authenticate it by the time it pays", async () => {
    const kit = await groceriesMandate();
    const { mandate } = kit;
    if (!mandate.token) throw new Error("no token");
    await kit.book.putMandate({
      ...mandate,
      token: { ...mandate.token, instant: true },
    });
    const call: PayCall = {
      payee_id: grocer.id,
      payee_name: grocer.name,
      amount_minor: 2_000_000,
      currency: "INR",
      purpose: "this week's groceries",
      request_id: "order-0007",
    };
    expect((await asked(call, "upi-7")).status).toBe("user-approval");
    state.between = () => kit.book.putMandate(mandate);
    const before = kit.requests();
    const result = await paid(call, "upi-7");
    const refused: unknown = expect.stringContaining(
      payWords.ownAuthentication
    );
    expect(result).toMatchObject({ done: false, say: refused });
    expect(kit.requests()).toBe(before);
  });
});
