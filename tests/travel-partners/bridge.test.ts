/**
 * A travel booking read as the shared booking record (decision TV2-10), and its rules in words.
 */
import { describe, expect, it } from "vitest";
import { asBookingRecord } from "@core/travel-partners/bridge";
import type { TravelBooking } from "@core/travel-partners/record";
import { feeAt, rulesLines } from "@core/travel-partners/rules";

const usd = (amountMinor: number) => ({ amountMinor, currency: "USD" });

const held: TravelBooking = {
  id: "trv_1",
  ownerRef: "owner-1",
  partner: "duffel-orders",
  vertical: "flight",
  mode: "test",
  title: "Duffel Airways ZZ 101",
  supplier: "Duffel Airways",
  order: { orderId: "ord_1" },
  reference: "ZZ0001",
  status: "held",
  total: usd(19_900),
  rules: {
    refund: { allowed: true, fee: usd(5_000), until: "2026-12-04T08:00:00Z" },
    change: { allowed: true, fee: usd(2_500), until: "2026-12-04T08:00:00Z" },
    payment: "hold",
    holdUntil: "2026-11-20T18:00:00Z",
  },
  payBy: "2026-11-20T18:00:00Z",
  startsAt: "2026-12-04T08:00:00Z",
  travellers: 1,
  keys: ["yes-1"],
  history: [
    { kind: "asked", at: 1 },
    { kind: "held", at: 2 },
    { kind: "proved", at: 3 },
  ],
  receipts: [{ kind: "held", at: 3, reference: "ZZ0001", text: "Held: ..." }],
  createdAt: 1,
  updatedAt: 3,
};

describe("a travel booking in the shared booking record", () => {
  it("is pending while held, with its code, its terms and how to change it", () => {
    const record = asBookingRecord(held, true);
    expect(record.policy.terms).toContain("Cancelling costs $50.00");
    expect(record).toMatchObject({
      vertical: "flight",
      status: "pending",
      route: "partner",
      via: "duffel-orders",
      externalId: "ord_1",
      confirmationCode: "ZZ0001",
      at: "2026-12-04T08:00",
      policy: { changeBy: "2026-12-04T08:00:00Z" },
      howToChange: { route: "partner", changeInPlace: true },
      receipts: [{ kind: "booked", code: "ZZ0001" }],
      history: [
        { kind: "asked" },
        { kind: "pressed", reason: "held" },
        { kind: "proved" },
      ],
    });
  });

  it("is failed with the reason hold_expired once the hold lapses", () => {
    const lapsed = asBookingRecord(
      {
        ...held,
        status: "expired",
        history: [...held.history, { kind: "expired", at: 4 }],
      },
      true
    );
    expect(lapsed.status).toBe("failed");
    expect(lapsed.history.at(-1)).toEqual({
      kind: "failed",
      at: 4,
      reason: "hold_expired",
    });
  });
});

describe("rules in words", () => {
  it("says unknown terms are unknown, and to treat them as the strictest", () => {
    expect(
      rulesLines(
        {
          refund: { allowed: "unknown" },
          change: { allowed: "unknown" },
          payment: "now",
        },
        "Air Test"
      )
    ).toEqual([
      "Air Test hasn't said whether it can be cancelled, so treat it as non-refundable",
      "Air Test hasn't said whether it can be changed, so treat it as unchangeable",
      "Paid now",
    ]);
    expect(
      rulesLines(
        {
          refund: { allowed: false },
          change: { allowed: false },
          payment: "now",
        },
        "Air Test"
      ).slice(0, 2)
    ).toEqual([
      "Non-refundable: cancelling gets nothing back",
      "No changes allowed",
    ]);
  });

  it("reads what cancelling costs at a moment from a schedule", () => {
    const steps = [
      { from: "2026-12-01T00:00:00Z", fee: usd(0) },
      { from: "2026-12-08T00:00:00Z", fee: usd(19_000) },
    ];
    expect(feeAt(steps, Date.parse("2026-11-30T00:00:00Z"))).toBeUndefined();
    expect(feeAt(steps, Date.parse("2026-12-02T00:00:00Z"))).toEqual(usd(0));
    expect(feeAt(steps, Date.parse("2026-12-09T00:00:00Z"))).toEqual(
      usd(19_000)
    );
  });
});
