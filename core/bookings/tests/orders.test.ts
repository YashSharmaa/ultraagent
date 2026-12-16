/** The on-demand states, as pure transitions (ODC2 to ODC8). Made-up amounts. */
import { describe, expect, it } from "vitest";
import type { Quote } from "../../ports/booking/on-demand";
import { linkOnly } from "../../ports/booking/on-demand";
import {
  afterRefusal,
  applyPlaced,
  applyTracked,
  checkQuote,
  formatMoney,
  markApproved,
  mayPlace,
  planCancel,
  startOrder,
} from "../orders";

const usd = (amountMinor: number) => ({ amountMinor, currency: "USD" });
const now = Date.parse("2026-11-14T12:00:00Z");

const quote: Quote = {
  quoteId: "q1",
  provider: "p",
  vertical: "ride",
  storeId: "area-1",
  storeName: "Ride to 1 Sample Street",
  lines: [
    {
      itemId: "standard",
      name: "Standard",
      quantity: 1,
      unitPrice: usd(1800),
      lineTotal: usd(1800),
    },
  ],
  subtotal: usd(1800),
  fees: [
    { label: "Booking fee", amount: usd(250) },
    { label: "Busy-time fee", amount: usd(400) },
  ],
  taxes: [],
  promotions: [{ label: "Promo", amount: usd(200) }],
  surge: { multiplier: 1.2, amount: usd(400) },
  total: usd(2250),
  expiresAt: "2026-11-14T12:05:00Z",
  cancel: {
    possible: true,
    freeUntil: "2026-11-14T12:02:00Z",
    feeAfter: usd(500),
  },
};

const all = { ...linkOnly, place: true, cancel: true };

describe("a quote", () => {
  it("adds up, or names each way it does not", () => {
    expect(checkQuote(quote)).toEqual([]);
    expect(checkQuote({ ...quote, total: usd(2000) })).toEqual(["total"]);
    expect(
      checkQuote({
        ...quote,
        fees: [{ label: "Booking fee", amount: usd(250) }],
        total: usd(1850),
      })
    ).toEqual(["surge_unpriced"]);
    expect(
      checkQuote({ ...quote, tip: { amountMinor: 100, currency: "EUR" } })
    ).toContain("mixed_currency");
    expect(checkQuote({ ...quote, lines: [] })).toEqual(
      expect.arrayContaining(["empty", "subtotal"])
    );
  });

  it("formats minor units, whole for a currency without cents", () => {
    expect(formatMoney(usd(1234))).toBe("USD 12.34");
    expect(formatMoney({ amountMinor: 1500, currency: "JPY" })).toBe(
      "JPY 1500"
    );
    expect(formatMoney({ amountMinor: 45000, currency: "INR" })).toBe(
      "INR 450.00"
    );
  });
});

describe("placing", () => {
  const record = startOrder({
    id: "o",
    ownerRef: "r",
    supplier: "S",
    route: "partner",
    quote,
    now,
  });

  it("needs the exact total, a live quote and a provider that places", () => {
    expect(mayPlace(record, usd(2250), all, now)).toEqual({ ok: true });
    expect(mayPlace(record, usd(2250), linkOnly, now)).toMatchObject({
      reason: "cannot_place",
    });
    expect(
      mayPlace(record, usd(2250), all, Date.parse("2026-11-14T12:06:00Z"))
    ).toMatchObject({ reason: "quote_expired" });
    expect(
      mayPlace(
        { ...record, quote: { ...quote, total: usd(1) } },
        usd(1),
        all,
        now
      )
    ).toMatchObject({ reason: "quote_faulty" });
  });

  it("a total other than the yes is an issue at once, never placed", () => {
    const approved = markApproved(record, usd(2250), "k", now);
    const after = applyPlaced(
      approved,
      {
        orderId: "x",
        reference: "X",
        state: "placed",
        total: usd(2600),
        cancel: { possible: true },
      },
      now
    );
    expect(after.status).toBe("issue");
    expect(after.issue?.kind).toBe("overcharged");
  });

  it("an empty order id is no proof: it is unclear", () => {
    const after = applyPlaced(
      record,
      {
        orderId: " ",
        reference: "",
        state: "placed",
        total: usd(2250),
        cancel: { possible: true },
      },
      now
    );
    expect(after.status).toBe("unclear");
  });

  it("answers every refusal with its own next step", () => {
    expect(afterRefusal("price_changed")).toBe("requote");
    expect(afterRefusal("store_closed")).toBe("other_store");
    expect(afterRefusal("slot_gone")).toBe("reslot");
    expect(afterRefusal("payment_declined")).toBe("payment");
    expect(afterRefusal("duplicate")).toBe("read_back");
    expect(afterRefusal("not_allowed")).toBe("hand_back");
  });
});

describe("a ride", () => {
  it("ends completed, and a cancel with no word on the fee assumes the quoted fee", () => {
    const placed = applyPlaced(
      markApproved(
        startOrder({
          id: "o",
          ownerRef: "r",
          supplier: "S",
          route: "partner",
          quote,
          now,
        }),
        usd(2250),
        "k",
        now
      ),
      {
        orderId: "r1",
        reference: "R1",
        state: "driver_assigned",
        total: usd(2250),
        cancel: { possible: true },
      },
      now
    );
    expect(planCancel(placed, all, null)).toEqual({
      kind: "fee",
      fee: usd(500),
    });
    const done = applyTracked(
      placed,
      {
        orderId: "r1",
        reference: "R1",
        state: "completed",
        total: usd(2250),
        cancel: { possible: false },
      },
      now
    );
    expect(done.record.status).toBe("completed");
    expect(done.update).toBe("You've arrived");
    expect(planCancel(done.record, all, null)).toMatchObject({
      kind: "too_late",
    });
  });

  it("a lost place the provider has no record of was never placed", () => {
    const lost = {
      ...startOrder({
        id: "o",
        ownerRef: "r",
        supplier: "S",
        route: "partner",
        quote,
        now,
      }),
      status: "unclear" as const,
    };
    expect(applyTracked(lost, null, now).record.status).toBe("failed");
  });
});
