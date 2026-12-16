/**
 * Finding 208 (cold audit, 2026-11-18): "cheapest" compared raw minor units across currencies, so
 * ₹500 read as cheaper than $10. A pick is made only where every priced option is in one currency.
 */
import { describe, expect, it, vi } from "vitest";
import type { Offer } from "@core/ports/booking/offers";

vi.mock("@agent/lib/messaging/taint", () => ({
  noteConnectorRead: async () => undefined,
}));
vi.mock("@agent/lib/messaging/attributes", () => ({
  turnAttributes: () => undefined,
}));
vi.mock("@agent/lib/messaging/delivery", () => ({ sendOwed: async () => "" }));
vi.mock("@agent/lib/turn-stack", () => ({ turnStack: async () => ({}) }));
vi.mock("@agent/lib/cards/options", () => ({
  drawOffersCard: async () => ({}),
}));

const { showOptions } = await import("@agent/lib/commerce/options");

const offer = (id: string, amountMinor: number, currency: string): Offer => ({
  id,
  vertical: "stay",
  title: `Sample stay ${id}`,
  supplier: "Sample Stays",
  completion: "link",
  price: { amountMinor, currency },
});

const shown = (offers: readonly Offer[]) =>
  showOptions(
    // SAFETY: with no turn on the session nothing is sent; only the pick is read here.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- no turn, nothing sent.
    { session: { auth: {} } } as never,
    {
      heading: "Stays",
      found: { offers, partial: false, attributions: [] },
      prefer: "cheapest",
    }
  );

describe("the cheapest of a list", () => {
  it("is no pick across two currencies", async () => {
    const mixed = await shown([
      offer("a", 50_000, "INR"),
      offer("b", 1000, "USD"),
    ]);
    expect(mixed.view.pick).toBeUndefined();
  });

  it("is the cheapest in one currency", async () => {
    const one = await shown([
      offer("a", 50_000, "INR"),
      offer("b", 40_000, "INR"),
    ]);
    expect(one.view.pick).toBe(2);
  });
});
