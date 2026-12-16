/**
 * Finding 35 (cold audit, 2026-11-18): the purchases ledger read a page's total with its own
 * parser, which stopped at three digits, so "₹1500" was kept as ₹150. It now reads the total as
 * the commit gate does (`moneyOfTotal` in `core/browser/commit.ts`).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { db } from "@db";

interface Kept {
  readonly amountMinor: number;
  readonly currency: string;
}
interface State {
  market: string;
  kept: Kept[];
}
const state = vi.hoisted((): State => ({ market: "in", kept: [] }));

vi.mock("@db", () => ({ db: {} }));
vi.mock("@db/services/tasks", () => ({
  readTask: async () => ({ userId: "user-1", market: state.market }),
}));
vi.mock("@db/services/purchases", () => ({
  latestOrderOn: async () => undefined,
  updatePurchase: async () => undefined,
  recordPurchase: async (_database: typeof db, row: Kept) => {
    state.kept.push({ amountMinor: row.amountMinor, currency: row.currency });
    return row;
  },
}));
vi.mock("@agent/lib/money/subscriptions", () => ({
  noteCancelPressed: async () => undefined,
}));

const { ledgerOfPress } = await import("@agent/lib/commerce/browser-orders");

const worker: Parameters<typeof ledgerOfPress>[0] = {
  taskId: "task-1",
  // SAFETY: the ledger reads only the task id of the worker; the rest is never read here.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- unread by ledgerOfPress.
  ...({} as Omit<Parameters<typeof ledgerOfPress>[0], "taskId">),
};

function pressed(total: string) {
  return ledgerOfPress(worker, {
    done: "paid",
    site: "store.example",
    origin: "https://store.example",
    button: "Place order",
    total,
    url: "https://store.example/orders/1",
    hash: "h",
  });
}

beforeEach(() => {
  state.kept = [];
});

describe("an order the browser placed, on the ledger", () => {
  it("keeps the total the page showed, digits and currency", async () => {
    state.market = "in";
    await pressed("₹1500");
    await pressed("₹1,50,000.50");
    state.market = "us";
    await pressed("$1234.56");
    state.market = "au";
    await pressed("$80");
    // A total with no mark is in the market's currency, as before.
    await pressed("Total 45.50");
    expect(state.kept).toEqual([
      { amountMinor: 150_000, currency: "INR" },
      { amountMinor: 15_000_050, currency: "INR" },
      { amountMinor: 123_456, currency: "USD" },
      { amountMinor: 8000, currency: "AUD" },
      { amountMinor: 4550, currency: "AUD" },
    ]);
  });
});
