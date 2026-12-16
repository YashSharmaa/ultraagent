/**
 * A booking a partner makes is paid from our own balance only where both the deployment's setting
 * (`travelPartners.payFromBalance`, off) and the market's switch (`bookingFromBalance`) say so, as
 * the travel desk has it in `compose/production.ts` (BK4; the audit of 2026-11-18, control-plane-12).
 * The real `book_travel` tool, with the switch on and the setting as shipped, off.
 */
import { describe, expect, it, vi } from "vitest";
import { travelPartners } from "@config/settings";
import { toolContextFor } from "@tests/helpers/tool-context";

interface Booked {
  readonly payFromBalance: boolean;
}

/** What each port was asked to book. */
interface Asked {
  readonly flights: Booked[];
  readonly stays: Booked[];
}

const world = vi.hoisted((): Asked => ({ flights: [], stays: [] }));

const receipt = {
  status: "confirmed",
  orderId: "order-1",
  reference: "REF123",
  supplier: "A Partner",
  total: { amountMinor: 30_000, currency: "AUD" },
};

vi.mock("@db", () => ({ db: {} }));
vi.mock("@db/services/purchases", () => ({
  readSpendLimits: () => Promise.resolve(undefined),
  spentSince: () => Promise.resolve(0),
  travelBooked: () => Promise.resolve([]),
  recordPurchase: () =>
    Promise.resolve({ id: "purchase-1", status: "approved" }),
  claimPurchaseStart: () => Promise.resolve(true),
  updatePurchase: () => Promise.resolve(undefined),
}));
vi.mock("@agent/lib/commerce/buyer", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  buyerOf: () => ({
    userId: "user-1",
    turn: {
      conversationId: "conversation-1",
      subjectHash: "a".repeat(32),
      market: "au",
    },
  }),
  // Every switch on, the market's `bookingFromBalance` among them.
  featureOn: () => true,
  marketNow: () => ({
    travel: { oneServicePerTrip: false, flightsBy: "any" },
    payments: { modes: ["partner", "handoff"] },
  }),
}));
vi.mock("@agent/lib/travel/trips", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  // Not the partner desk's own question: the vendor path below books it.
  travelTurn: () => Promise.resolve(undefined),
}));
vi.mock("@agent/lib/circles/approvals", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  secondYesFor: () => Promise.resolve({ outcome: "not_needed" }),
}));
vi.mock("@agent/lib/commerce/confirm", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  sendOrderConfirmation: () => Promise.resolve(),
}));
vi.mock("@agent/lib/orchestration/worker", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  recordEvidence: () => Promise.resolve("evidence-1"),
}));
vi.mock("@agent/lib/turn-stack", () => ({
  turnStack: () =>
    Promise.resolve({
      stack: {
        flights: {
          book: (request: Booked) => {
            world.flights.push(request);
            return Promise.resolve(receipt);
          },
        },
        stays: {
          book: (request: Booked) => {
            world.stays.push(request);
            return Promise.resolve(receipt);
          },
        },
      },
      ctl: (signal?: AbortSignal) => ({
        market: "au",
        signal: signal ?? new AbortController().signal,
      }),
      routing: { market: "au" },
    }),
}));

const { bookTravel } = await import("@agent/tools/booking");

function asked(kind: "flight" | "stay") {
  return {
    kind,
    offer_id: `offer-${kind}`,
    what: kind === "flight" ? "QF1 SYD to MEL" : "Two nights in Melbourne",
    supplier: "A Partner",
    amount_minor: 30_000,
    currency: "AUD",
    first_day: "2026-12-01",
    last_day: "2026-12-03",
    terms: "No refunds.",
    travellers: [{ given_name: "Asha", family_name: "Rao" }],
  };
}

describe("a partner booking with the market's balance switch on", () => {
  it.each(["flight", "stay"] as const)(
    "pays the %s from no balance while the deployment's setting is off",
    async (kind) => {
      expect(travelPartners.payFromBalance).toBe(false);
      const answer = await bookTravel.execute(
        asked(kind),
        toolContextFor({ callId: `call-${kind}`, toolName: "book_travel" })
      );
      expect(answer).toMatchObject({ booked: true, reference: "REF123" });
      const requests = kind === "flight" ? world.flights : world.stays;
      expect(requests.map((request) => request.payFromBalance)).toEqual([
        false,
      ]);
    }
  );
});
