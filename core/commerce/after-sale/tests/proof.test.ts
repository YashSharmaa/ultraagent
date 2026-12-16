/**
 * Proof from a store's own interface (eBay's), and pages that are not the store's own: a seller's
 * pending cancellation is only requested, a return is started by its id, a refund needs an amount,
 * and a lookalike site proves nothing.
 */
import { describe, expect, it } from "vitest";
import type { OrderRecord } from "../follow-ups";
import { proves } from "../proof";

const order: OrderRecord = {
  store: "ebay",
  country: "AU",
  orderId: "23-45678-90123",
  stage: "delivered",
  mailIds: [],
  chases: 0,
};

describe("proof from a store's interface", () => {
  it("a cancellation the seller must accept is requested, not done", () => {
    expect(
      proves("cancel", order, {
        kind: "store_api",
        result: { state: "requested", storeRef: "5000000001" },
      })
    ).toEqual({
      proven: "requested",
      proof: "request 5000000001, waiting for the seller",
    });
    expect(
      proves("cancel", order, {
        kind: "store_api",
        result: { state: "done", storeRef: "5000000001" },
      })
    ).toMatchObject({ proven: "done" });
  });

  it("a return is started by the store's id, and nothing without one", () => {
    expect(
      proves("return", order, {
        kind: "store_api",
        result: { state: "requested", storeRef: "5000123456" },
      })
    ).toMatchObject({ proven: "done" });
    expect(
      proves("return", order, {
        kind: "store_api",
        result: { state: "requested" },
      })
    ).toMatchObject({ proven: "no" });
    expect(
      proves("return", order, {
        kind: "store_api",
        result: { state: "refused", storeRef: "x", says: "Not eligible" },
      })
    ).toMatchObject({ proven: "no" });
  });

  it("a refund is proven only when issued with an amount", () => {
    expect(
      proves("refund", order, {
        kind: "refund_api",
        reading: {
          state: "issued",
          amount: { amountMinor: 4200, currency: "AUD" },
        },
      })
    ).toMatchObject({ proven: "done" });
    expect(
      proves("refund", order, {
        kind: "refund_api",
        reading: { state: "pending" },
      })
    ).toMatchObject({ proven: "no" });
  });

  it("a page on a lookalike site proves nothing", () => {
    expect(
      proves("cancel", order, {
        kind: "page",
        url: "https://ebay.com.au.order-help.example/done",
        text: `Your order ${order.orderId} has been cancelled.`,
      })
    ).toEqual({ proven: "no", why: "not the store's own site" });
    expect(
      proves("cancel", order, {
        kind: "page",
        url: "https://www.ebay.com.au/vod/done",
        text: `Your order ${order.orderId} has been cancelled.`,
      })
    ).toMatchObject({ proven: "done" });
  });
});
