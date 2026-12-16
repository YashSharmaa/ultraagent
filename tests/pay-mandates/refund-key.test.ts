/**
 * Finding 77 (cold audit, 2026-11-18): pay_under_mandate never handed back the payment's key, and
 * refund_payment needs exactly that key, so a payment made here could never be refunded from chat.
 */
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type * as Gate from "@core/pay-mandates/gate";
import { toolContextFor } from "@tests/helpers/tool-context";

interface State {
  refundedKeys: string[];
}
const state = vi.hoisted((): State => ({ refundedKeys: [] }));

vi.mock("@db", () => ({ db: {} }));
vi.mock("@db/services/purchases", () => ({
  readSpendLimits: async () => undefined,
}));
vi.mock("@agent/lib/commerce/buyer", () => ({
  buyerOf: () => ({ turn: {}, userId: "person-1" }),
}));
vi.mock("@agent/lib/commerce/limits", () => ({
  spendLimitStop: async () => undefined,
  spendStops: async () => undefined,
}));
vi.mock("@agent/lib/messaging/taint", () => ({
  slotApproval: () => ({}),
}));
vi.mock("@agent/lib/turn-stack", () => ({
  turnStack: async () => ({
    stack: {},
    ctl: () => ({ market: "us", signal: new AbortController().signal }),
  }),
}));
vi.mock("@compose/production", () => ({
  paymentDeskFor: async () => ({
    // Inside a mandate, as the payment `payAtGate` stands in for below.
    assess: async () => ({ kind: "inside" }),
    refund: async (input: { paymentKey: string }) => {
      state.refundedKeys.push(input.paymentKey);
      return { kind: "refunded", text: "Refunded." };
    },
  }),
}));
vi.mock("@core/pay-mandates/gate", async (original) => ({
  ...(await original<typeof Gate>()),
  payAtGate: async () => ({
    kind: "paid",
    text: "Paid $20.00 to Sample Bistro.",
    idempotencyKey: "pay-key-0001",
  }),
}));

const { payUnderMandate, refundPayment } =
  await import("@agent/tools/pay_mandates");

describe("a payment made here", () => {
  it("can be refunded with what paying it handed back", async () => {
    const paid = await payUnderMandate.execute(
      {
        payee_id: "https://bistro.example",
        payee_name: "Sample Bistro",
        amount_minor: 2000,
        currency: "USD",
        purpose: "Deposit for Saturday",
        request_id: "booking-1",
      },
      toolContextFor({ callId: "pay-1" })
    );
    const { payment_key: key } = z
      .object({ done: z.literal(true), payment_key: z.string() })
      .parse(paid);
    expect(key).toBe("pay-key-0001");
    const refunded = await refundPayment.execute(
      { payment_key: key, currency: "USD", request_id: "refund-1" },
      toolContextFor({ callId: "refund-1" })
    );
    expect(refunded).toMatchObject({ done: true });
    expect(state.refundedKeys).toEqual(["pay-key-0001"]);
  });
});
