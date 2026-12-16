/**
 * book_travel when the partner's answer is lost on the way back (a retryable error): the order may
 * have gone through, so the row stays where it was claimed and the words never say "Nothing was
 * booked" (cold audit 243). A refusal the partner gave is still a plain "nothing was booked".
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PortError } from "@core/ports/common";
import type { db } from "@db";
import type { PurchaseRow } from "@db/services/purchases";
import { toolContextFor } from "@tests/helpers/tool-context";

const world = vi.hoisted(() => ({
  updates: new Array<object>(),
  failure: new Error("Not set by this test."),
}));

vi.mock("@agent/lib/commerce/buyer", async (original) => ({
  ...(await original<object>()),
  buyerOf: () => ({ turn: {}, userId: "person-1" }),
  featureOn: (_market: string, feature: string) => feature === "bookingOrders",
  marketNow: () => undefined,
}));
vi.mock("@db/services/purchases", async (original) => ({
  ...(await original<object>()),
  readSpendLimits: () => Promise.resolve(undefined),
  spentSince: () => Promise.resolve(0),
  travelBooked: () => Promise.resolve([]),
  recordPurchase: (...[, row]: [typeof db, PurchaseRow]) =>
    Promise.resolve({ ...row, id: "row-1", status: "approved" }),
  claimPurchaseStart: () => Promise.resolve({ id: "row-1" }),
  updatePurchase: (...[, , , change]: [object, string, string, object]) => {
    world.updates.push(change);
    return Promise.resolve(undefined);
  },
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
        flights: { book: () => Promise.reject(world.failure) },
        stays: { book: () => Promise.reject(world.failure) },
      },
      ctl: () => ({ market: "us", signal: new AbortController().signal }),
      routing: { market: "us" },
    }),
}));

const { bookTravel } = await import("@agent/tools/booking");
const context = toolContextFor({ parentSessionId: "root-1" });

const stay = {
  kind: "stay" as const,
  offer_id: "off-1",
  what: "Hotel Lindqvist, two nights",
  supplier: "Lindqvist",
  amount_minor: 30_000,
  currency: "EUR",
  first_day: "2026-12-01",
  last_day: "2026-12-03",
  terms: "Free to cancel until a day before",
  travellers: [{ given_name: "Asha", family_name: "Rao" }],
};

beforeEach(() => {
  world.updates.length = 0;
});

describe("book_travel when the answer is lost", () => {
  it("leaves the row claimed and never says nothing was booked", async () => {
    world.failure = new PortError("stays.unreachable", "No answer.", {
      retryable: true,
    });
    const result = await bookTravel.execute(stay, context);
    expect(world.updates).not.toContainEqual(
      expect.objectContaining({ status: "failed" })
    );
    expect(JSON.stringify(result)).not.toContain("Nothing was booked");
    expect(result).toMatchObject({ booked: false, unclear: true });
  });

  it("still says nothing was booked when the partner refused", async () => {
    world.failure = new PortError("stays.refused", "No.");
    const result = await bookTravel.execute(stay, context);
    expect(world.updates).toContainEqual(
      expect.objectContaining({ status: "failed" })
    );
    expect(result).toMatchObject({ booked: false });
  });
});
