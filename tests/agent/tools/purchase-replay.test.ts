/**
 * A yes is spent once. The approval hash takes in the person and the approved call's id, and a
 * vendor can send one call id twice: the recheck (2026-11-07) found the same person and cart then
 * found the old, paid row and buy started payment on it again. Neither buy nor book_travel starts
 * anything on a row that has moved past approved.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { db } from "@db";
import type { PurchaseRow } from "@db/services/purchases";
import { toolContextFor } from "@tests/helpers/tool-context";

interface RailState {
  starts: number;
  books: number;
  found: PurchaseRow["status"];
}
const rail = vi.hoisted((): RailState => ({
  starts: 0,
  books: 0,
  found: "paid",
}));

vi.mock("@agent/lib/commerce/buyer", async (original) => ({
  ...(await original<object>()),
  buyerOf: () => ({ turn: {}, userId: "person-1" }),
  // Booking through a vendor is on for these, so what is under test is the used yes (BK10).
  featureOn: (_market: string, feature: string) => feature === "bookingOrders",
  marketNow: () => undefined,
}));
vi.mock("@db/services/purchases", async (original) => ({
  ...(await original<object>()),
  readSpendLimits: () => Promise.resolve(undefined),
  spentSince: () => Promise.resolve(0),
  travelBooked: () => Promise.resolve([]),
  recordPurchase: (...[, row]: [typeof db, PurchaseRow]) =>
    Promise.resolve({ ...row, status: rail.found, reference: "REF-1" }),
  updatePurchase: () => Promise.resolve(undefined),
}));
// Nobody in a circle holds a spend cap over this person, so no second yes is waited for: what is
// under test is the used yes. The second yes itself is `tests/agent/circles` (9A, CR10).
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
            return Promise.resolve({
              kind: "wallet_approval",
              railRef: "r",
              approvalUrl: "https://wallet.example/approve",
            });
          },
        },
        flights: {
          book: () => {
            rail.books += 1;
            return Promise.reject(new Error("not reached"));
          },
        },
        stays: {
          book: () => {
            rail.books += 1;
            return Promise.reject(new Error("not reached"));
          },
        },
      },
      ctl: () => ({ market: "us", signal: new AbortController().signal }),
      routing: { market: "us" },
    }),
}));

const { buy } = await import("@agent/tools/purchases");
const { bookTravel } = await import("@agent/tools/booking");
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
  rail.starts = 0;
  rail.books = 0;
  // Their question, asked and shown as the framework asks it, before the yes (SAF32).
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

describe("a yes found already used", () => {
  it.each([
    "paid",
    "awaiting_wallet",
    "handed_off",
    "failed",
    "cancelled",
  ] as const)("starts no payment on a row that is %s", async (status) => {
    rail.found = status;
    const result = await buy.execute(shoes, context);
    expect(rail.starts).toBe(0);
    expect(result).toMatchObject({ already: true, status });
  });
});

describe("a booking's yes found already used", () => {
  it.each(["failed", "cancelled", "awaiting_wallet"] as const)(
    "books nothing again on a row that is %s",
    async (status) => {
      rail.found = status;
      const result = await bookTravel.execute(
        {
          kind: "stay",
          offer_id: "off-1",
          what: "Hotel Lindqvist, two nights",
          supplier: "Lindqvist",
          amount_minor: 30_000,
          currency: "EUR",
          first_day: "2026-12-01",
          last_day: "2026-12-03",
          terms: "Free to cancel until a day before",
          travellers: [{ given_name: "Asha", family_name: "Rao" }],
        },
        context
      );
      expect(rail.books).toBe(0);
      expect(result).toMatchObject({ booked: false, already: true, status });
    }
  );
});
