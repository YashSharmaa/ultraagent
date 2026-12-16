/**
 * A payment whose answer was lost may have paid (ONP9, its cold check): the rail's call that acts
 * reads as `connector.outcome_unknown`, and `buy` never tells the model "Nothing was paid" for it,
 * nor offers it again. A refusal before acting still says nothing was paid. Made-up store and ids.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { db } from "@db";
import type { PurchaseRow } from "@db/services/purchases";
import { createLinkPort } from "@adapters/payments/link/port";
import { fakeRails, merchants } from "@adapters/payments/link/tests/wire";
import { actingMarked, notedFetch } from "@compose/acting-calls";
import { PortError } from "@core/ports/common";
import type { Ctl } from "@core/ports/common";
import type { PaymentsPort, Purchase } from "@core/ports/payments";
import { toolContextFor } from "@tests/helpers/tool-context";

interface RailState {
  starts: number;
  failure: Error;
  cancels: number;
  /** Each status the purchase's row was set to. */
  readonly set: string[];
  /** The real Link adapter, as the composition marks it, that a finish reaches (LAH4). */
  link: PaymentsPort | undefined;
}
const rail = vi.hoisted((): RailState => ({
  starts: 0,
  failure: new Error("unset"),
  cancels: 0,
  set: [],
  link: undefined,
}));

vi.mock("@agent/lib/commerce/buyer", async (original) => ({
  ...(await original<object>()),
  buyerOf: () => ({ turn: {}, userId: "person-1" }),
  featureOn: () => false,
  marketNow: () => undefined,
}));
vi.mock("@db/services/purchases", async (original) => ({
  ...(await original<object>()),
  readSpendLimits: () => Promise.resolve(undefined),
  spentSince: () => Promise.resolve(0),
  travelBooked: () => Promise.resolve([]),
  recordPurchase: (...[, row]: [typeof db, PurchaseRow]) =>
    Promise.resolve({ ...row }),
  claimPurchaseStart: () => Promise.resolve(true),
  updatePurchase: (
    ...[, , , change]: [unknown, unknown, unknown, { status?: string }]
  ) => {
    if (change.status !== undefined) rail.set.push(change.status);
    return Promise.resolve(undefined);
  },
  // One waiting on their wallet, to call off.
  readPurchase: () =>
    Promise.resolve({
      id: "purchase-1",
      status: "awaiting_wallet",
      rail: "card",
      railRef: rail.link === undefined ? "ref-1" : "lsrq_1|cs_1",
      merchantName: "Shoe Shop",
      merchantOrigin:
        rail.link === undefined
          ? "https://shoes.example"
          : "https://store.example",
      items: [],
      amountMinor: 8900,
      currency: "USD",
      approvalHash: "a".repeat(64),
      buyer: null,
    }),
}));
vi.mock("@db/services/circles", async (original) => ({
  ...(await original<object>()),
  liveScopesOfSubject: () => Promise.resolve([]),
}));
vi.mock("@agent/lib/orchestration/worker", () => ({
  recordEvidence: () => Promise.resolve(undefined),
}));
vi.mock("@agent/lib/turn-stack", () => ({
  turnStack: () =>
    Promise.resolve({
      stack: {
        payments: {
          railFor: () => Promise.resolve({ rail: "card", mode: "partner" }),
          start: () => {
            rail.starts += 1;
            return Promise.reject(rail.failure);
          },
          cancel: () => {
            rail.cancels += 1;
            return Promise.reject(rail.failure);
          },
          status: (_rail: string, ref: string, purchase: Purchase, ctl: Ctl) =>
            rail.link?.status(ref, purchase, ctl) ??
            Promise.reject(rail.failure),
          finish: (_rail: string, ref: string, purchase: Purchase, ctl: Ctl) =>
            rail.link?.finish(ref, purchase, ctl) ??
            Promise.reject(rail.failure),
        },
      },
      ctl: () => ({ market: "us", signal: new AbortController().signal }),
      routing: { market: "us" },
    }),
}));

const { buy, cancelPurchase, finishPurchase } =
  await import("@agent/tools/purchases");
const context = toolContextFor({ parentSessionId: "root-1" });
const shoes = {
  merchant_name: "Shoe Shop",
  merchant_origin: "https://shoes.example",
  items: [{ name: "Trail shoes", quantity: 1, unit_minor: 8900 }],
  total_minor: 8900,
  currency: "USD",
  why: "the trail shoes they chose",
};

beforeEach(async () => {
  rail.link = undefined;
  rail.starts = 0;
  rail.cancels = 0;
  rail.set.length = 0;
  const approval = z
    .looseObject({
      request: z.custom<(context: never) => Promise<string | object>>(
        (value) => value instanceof Function
      ),
      prompt: z.custom<
        (call: {
          readonly callId: string;
          readonly input: typeof shoes;
        }) => string
      >((value) => value instanceof Function),
    })
    .parse(buy.approval);
  // SAFETY: the policy reads `session`, `toolInput` and `callId`, and nothing else of it.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The fields a gate reads.
  await approval.request({
    session: context.session,
    toolInput: shoes,
    callId: context.callId,
  } as never);
  approval.prompt({ callId: context.callId, input: shoes });
});

describe("a payment whose answer was lost (ONP9)", () => {
  it("is never said as nothing paid, nor offered again", async () => {
    rail.failure = new PortError(
      "connector.outcome_unknown",
      "The answer to a call that acts was lost: it may have gone through.",
      { retryable: true }
    );
    const result = await buy.execute(shoes, context);
    expect(rail.starts).toBe(1);
    expect(result).toMatchObject({ paid: false });
    const message = z.object({ message: z.string() }).parse(result).message;
    expect(message).toMatch(/may already be paid/u);
    expect(message).toMatch(/never try this payment again unless they ask/u);
    expect(message).not.toMatch(/Nothing was paid/u);
    // Its row is never written as failed (LAH4): it stays started, counted against their limits.
    expect(rail.set).toEqual([]);
  });

  it("a refusal before acting still says nothing was paid", async () => {
    rail.failure = new PortError("connector.bad_request", "Refused.");
    const result = await buy.execute(shoes, context);
    const message = z.object({ message: z.string() }).parse(result).message;
    expect(message).toMatch(/Nothing was paid/u);
    expect(rail.set).toEqual(["failed"]);
  });
});

describe("a cancel whose answer was lost (ONP10)", () => {
  // Their wallet's connection, as a cancel takes it.
  const withWallet = { ...context, getToken: async () => ({ token: "t" }) };
  it("is never said as not called off, leaves the row as it was, and is not tried again", async () => {
    rail.failure = new PortError(
      "connector.outcome_unknown",
      "The answer to a call that acts was lost: it may have gone through.",
      { retryable: true }
    );
    const result = await cancelPurchase.execute(
      { purchase_id: "00000000-0000-4000-8000-000000000001" },
      withWallet
    );
    expect(rail.cancels).toBe(1);
    expect(rail.set).toEqual([]);
    const message = z.object({ message: z.string() }).parse(result).message;
    expect(message).toMatch(/may already be/u);
    expect(message).toMatch(/never try to call it off again unless they ask/u);
    expect(message).not.toMatch(/could not be called off/u);
  });

  it("a refusal keeps its own words", async () => {
    rail.failure = new PortError("connector.bad_request", "Refused.");
    const result = await cancelPurchase.execute(
      { purchase_id: "00000000-0000-4000-8000-000000000001" },
      withWallet
    );
    expect(rail.cancels).toBe(1);
    expect(result).toEqual({
      cancelled: false,
      message: "That could not be called off just now.",
    });
  });
});

describe("a finish the store answered without saying it is complete (LAH4)", () => {
  // Their wallet's connection, as a finish takes it: the fake wallet's own token.
  const withWallet = {
    ...context,
    getToken: async () => ({ token: "wallet-token" }),
  };
  const finishWith = async (
    answer: Partial<Parameters<typeof fakeRails>[0]>
  ) => {
    const rails = fakeRails({
      storeTotal: 8900,
      walletStatus: "approved",
      ...answer,
    });
    rail.link = actingMarked(
      "payments",
      createLinkPort({
        env: { LINK_CLIENT_ID: "x", ACP_MERCHANTS: merchants },
        fetch: notedFetch(rails.fetch),
        now: () => 0,
        routeFor: () => ({ model: "unused" }),
      })
    );
    const result = await finishPurchase.execute(
      { purchase_id: "00000000-0000-4000-8000-000000000001" },
      withWallet
    );
    return {
      message: z.object({ message: z.string() }).parse(result).message,
      completes: rails.calls.filter((call) =>
        call.url.pathname.endsWith("/complete")
      ).length,
    };
  };

  it.each([
    [{ completeStatus: "processing" }],
    [{ completeWithoutTotal: true }],
  ])(
    "%o may already be paid, never 'nothing was paid', and is sent once",
    async (answer) => {
      const { message, completes } = await finishWith(answer);
      expect(completes).toBe(1);
      expect(message).toMatch(/may already be paid/u);
      expect(message).not.toMatch(/Nothing was paid/u);
      // The row is left waiting on their wallet, as any finish that may have paid leaves it.
      expect(rail.set).toEqual([]);
    }
  );

  it("the store's own word that it took no payment still says nothing was paid", async () => {
    const { message } = await finishWith({ completed: false });
    expect(message).toBe(
      "The store did not complete the order. Nothing was paid."
    );
  });
});
