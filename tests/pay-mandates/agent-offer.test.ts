/**
 * An offer another AI agent sent, paid only on a yes bound to exactly it, in test mode (agents
 * round 2, s2; AGR-s2-4; R2X8). The offer's amount, currency, payee
 * and purpose arrive as named slots (`core/agent-protocols/a2a.ts`); `pay_under_mandate` pays one
 * only by its own request id, with the question saying the figures are the agent's, and refuses,
 * before the question and again before paying, a call that differs from the offer in anything, one
 * that is not theirs, one they declined, and any while a processor's live switch is on. The tool
 * as the framework runs it, over the real desk on the in-memory book and Stripe's fake in test
 * mode; the offer's record and the person are stood in for at their owning modules. Made up.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { stripeMandatesDefinition } from "@adapters/mandate-payments/stripe/definition";
import type * as Settings from "@config/settings";
import type { PaymentDesk } from "@core/pay-mandates/desk";
import { FakeStripeMandates } from "@tests/helpers/pay-fakes/stripe";
import { toolContextFor } from "@tests/helpers/tool-context";
import { ctlFor, deskWith, person, start, table } from "./kit";

const taskId = "0f0e0d0c-0b0a-4908-8706-050403020100";
const origin = "https://agents.plumber.example";

interface State {
  desk?: PaymentDesk;
  /** The offer's record as `agent-requests` keeps it, or none. */
  request?: {
    readonly taskId: string;
    readonly peerOrigin: string;
    readonly skill: string | null;
    readonly state: "submitted" | "completed" | "rejected" | "canceled";
    readonly offer?: {
      readonly amount_minor: number;
      readonly currency: string;
      readonly payee: string;
      readonly purpose: string;
    };
  };
  /** Whose the person is: the offer is read only as them. */
  owner?: { readonly userId: string } | undefined;
  liveStripe: boolean;
}
const state = vi.hoisted((): State => ({ liveStripe: false }));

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
vi.mock("@db/services/agent-peers", () => ({
  requestOf: async (...call: readonly [never, { readonly userId: string }]) =>
    call[1].userId === person ? state.request : undefined,
}));
vi.mock("@agent/lib/a2a/turn", () => ({
  peerTurnOwner: async () => state.owner,
}));
vi.mock("@config/settings", async (importOriginal) => {
  const original = await importOriginal<typeof Settings>();
  return {
    ...original,
    payMandates: {
      ...original.payMandates,
      get live() {
        return { ...original.payMandates.live, stripe: state.liveStripe };
      },
    },
  };
});
vi.mock("@agent/lib/commerce/buyer", () => ({
  buyerOf: () => ({
    turn: {
      conversationId: "c-1",
      subjectHash: "abcdefabcdefabcd",
      market: "us",
    },
    userId: person,
  }),
}));
vi.mock("@agent/lib/commerce/limits", () => ({
  spendLimitStop: async () => undefined,
  spendStops: async () => undefined,
}));
// `slotApproval`'s own judgement is tested where it lives; here it always asks, and the question
// is the tool's, as the framework builds it.
vi.mock("@agent/lib/messaging/taint", () => ({
  slotApproval: (_tool: string, asking: Asking) => ({
    request: async () => "user-approval",
    prompt: ({ input }: { readonly input: never }) => asking.ask(input, "", []),
  }),
}));
vi.mock("@agent/lib/turn-stack", () => ({
  turnStack: async () => ({ stack: {}, ctl: () => ctlFor("us") }),
}));
vi.mock("@compose/production", () => ({
  paymentDeskFor: async () => state.desk,
}));

const { payUnderMandate } = await import("@agent/tools/pay_mandates");
const { offerPayeeId, offerRequestId } = await import("@agent/lib/a2a/offers");

/** A card on file with Stripe's fake, in test mode, for dinners at one table: none for plumbing. */
async function cardOnFile() {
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
      description: `Payments to ${table.name}`,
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
      payer: { name: "Test Payer", email: "payer@example.test" },
    },
    ctlFor("us")
  );
  if (setup.kind !== "setup") throw new Error(JSON.stringify(setup));
  fake.completeSetup(setup.setupRef);
  const withMethod = await kit.desk.finishSetup(
    {
      personRef: person,
      mandateId: proposed.mandateId,
      provider: setup.provider,
      setupRef: setup.setupRef,
    },
    ctlFor("us")
  );
  if (withMethod.kind !== "confirm") throw new Error("no method");
  const confirmed = await kit.desk.confirmMandate({
    personRef: person,
    mandateId: withMethod.mandateId,
    termsHash: withMethod.termsHash,
  });
  if (confirmed.kind !== "active") throw new Error("not active");
  state.desk = kit.desk;
  return { charges: () => fake.charges };
}

const offer = {
  amount_minor: 12_000,
  currency: "USD",
  payee: "Ace Plumbing",
  purpose: "fixing the water heater",
};

/** The call the model makes from `agent-requests`' offer, as given, with these in its place. */
const offerCall = (overrides: Record<string, string | number> = {}) => ({
  payee_id: offerPayeeId(origin),
  payee_name: offer.payee,
  amount_minor: offer.amount_minor,
  currency: offer.currency,
  purpose: offer.purpose,
  request_id: offerRequestId(taskId),
  ...overrides,
});
type OfferCall = ReturnType<typeof offerCall>;

/** The offer's record as it waits for their answer. */
const waitingOffer = (): NonNullable<State["request"]> => ({
  taskId,
  peerOrigin: origin,
  skill: "send-offer",
  state: "submitted",
  offer,
});

const approval = () => {
  const gate = payUnderMandate.approval;
  if (!gate || !("request" in gate) || !("prompt" in gate)) {
    throw new Error("pay_under_mandate has no question.");
  }
  return gate;
};

async function asked(input: OfferCall, callId: string) {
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

const paid = (input: OfferCall, callId: string) =>
  payUnderMandate.execute(input, toolContextFor({ callId }));

beforeEach(() => {
  state.desk = undefined;
  state.owner = { userId: person };
  state.liveStripe = false;
  state.request = waitingOffer();
});

describe("an agent's offer, paid only on a yes bound to it (AGR-s2-4)", () => {
  it("asks with the figures named as the agent's, and pays exactly the offer once, in test mode", async () => {
    const kit = await cardOnFile();
    const call = offerCall();
    const { status, words } = await asked(call, "offer-1");
    expect(status).toBe("user-approval");
    expect(words).toMatch(
      /^The AI agent at agents\.plumber\.example sent this offer: the payee and the amount are its figures, not yours\./u
    );
    expect(words).toContain("Ace Plumbing");
    expect(words).toContain("$120 for fixing the water heater");
    expect(kit.charges()).toBe(0);
    expect(await paid(call, "offer-1")).toMatchObject({ done: true });
    expect(kit.charges()).toBe(1);
  });

  it("refuses a call that differs from the offer in anything, before the question and again before paying", async () => {
    const kit = await cardOnFile();
    for (const [field, value] of [
      ["amount_minor", 11_999],
      ["currency", "EUR"],
      ["payee_name", "Ace Plumbing Ltd"],
      ["payee_id", "a2a:agents.other.example"],
      ["purpose", "fixing the heater and a tip"],
    ] as const) {
      const call = offerCall({ [field]: value });
      // oxlint-disable-next-line eslint/no-await-in-loop -- One field at a time, as one call.
      const { status } = await asked(call, `differs-${field}`);
      expect(status).toMatchObject({ type: "denied" });
      // oxlint-disable-next-line eslint/no-await-in-loop -- The same call, as the framework runs it.
      expect(await paid(call, `differs-${field}`)).toMatchObject({
        done: false,
        why: "offer_differs",
      });
    }
    expect(kit.charges()).toBe(0);
  });

  it("pays nothing for an offer that is not theirs, not an offer, declined, or with nobody to ask as", async () => {
    const kit = await cardOnFile();
    const cases: (() => void)[] = [
      () => {
        state.request = undefined;
      },
      () => {
        state.request = { ...waitingOffer(), skill: "request-meeting" };
      },
      () => {
        state.request = { ...waitingOffer(), state: "rejected" };
      },
      () => {
        state.owner = undefined;
      },
    ];
    for (const [index, change] of cases.entries()) {
      change();
      const call = offerCall();
      // oxlint-disable-next-line eslint/no-await-in-loop -- One state at a time.
      const { status } = await asked(call, `not-${String(index)}`);
      expect(status).toMatchObject({ type: "denied" });
      // oxlint-disable-next-line eslint/no-await-in-loop -- The same state, the same call.
      expect(await paid(call, `not-${String(index)}`)).toMatchObject({
        done: false,
      });
      state.owner = { userId: person };
      state.request = waitingOffer();
    }
    // An id that only looks like an offer's names none.
    expect(
      (await asked(offerCall({ request_id: "a2a-offer:not-a-task" }), "bad"))
        .status
    ).toMatchObject({ type: "denied" });
    expect(kit.charges()).toBe(0);
  });

  it("never pays an agent's offer from chat while any processor's live switch is on", async () => {
    const kit = await cardOnFile();
    state.liveStripe = true;
    const call = offerCall();
    const { status } = await asked(call, "live-1");
    expect(
      z
        .looseObject({ type: z.literal("denied"), reason: z.string() })
        .parse(status).reason
    ).toContain("only while payments are in test mode");
    expect(await paid(call, "live-1")).toMatchObject({ done: false });
    expect(kit.charges()).toBe(0);
  });
});
