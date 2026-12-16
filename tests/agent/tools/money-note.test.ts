/**
 * Finding 246 (cold audit, 2026-11-18): the money note's question showed ₹ when no currency was
 * given, while the row kept the person's market's currency, so an Australian founder said yes to
 * "₹2,000" and A$2,000 was kept. The currency is now always named, so the two cannot differ.
 */
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

vi.mock("@compose/production", () => ({
  productionComposition: { source: { latest: undefined } },
}));
vi.mock("@db", () => ({ db: {} }));

const { moneyNoteTool } = await import("@agent/tools/money");

const rent = {
  kind: "bill",
  title: "Rent",
  amount_minor: 200_000,
  on: "2026-12-05",
};

describe("a money note", () => {
  it("always names its currency, so the question and the row agree", () => {
    const schema = moneyNoteTool.inputSchema;
    if (!(schema instanceof z.ZodType)) throw new Error("Not a zod schema.");
    expect(schema.safeParse(rent).success).toBe(false);
    expect(schema.safeParse({ ...rent, currency: "AUD" }).success).toBe(true);
  });
});
