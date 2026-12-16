/** The words around a purchase that no model writes, in config's own wording. Made-up orders. */
import { describe, expect, it } from "vitest";
import controlPlane from "@config/control-plane";
import {
  approvalTermsText,
  momentText,
  orderConfirmationText,
} from "@core/commerce/confirmation";

const copy = controlPlane.copy.commerce;

describe("what a yes covers beyond the price", () => {
  it("names the fees, the refund terms, the cancel-by, the chosen seller and when the yes lapses", () => {
    const text = approvalTermsText(
      {
        fees: [
          {
            label: "resort fee, paid at the hotel",
            amount: { amountMinor: 4500, currency: "USD" },
          },
        ],
        refundTerms: "Free cancellation until 1 December, then no refund.",
        cancelBy: "2026-12-01T23:59:00Z",
        expiresAt: "2026-11-07T12:30:00Z",
        seller: "Harbour Hotel",
      },
      copy
    );
    expect(text).toContain(
      "That total includes resort fee, paid at the hotel $45.00."
    );
    expect(text).toContain(
      "Refunds and cancelling: Free cancellation until 1 December, then no refund."
    );
    expect(text).toContain("Free cancellation until 2026-12-01 23:59 UTC.");
    expect(text).toContain(
      "Only Harbour Hotel gets your details, and only at checkout."
    );
    expect(text).toContain("This yes holds until 2026-11-07 12:30 UTC");
  });

  it("says plainly when the seller showed no refund terms", () => {
    expect(approvalTermsText({ seller: "Sample Store" }, copy)).toContain(
      "didn't show refund or cancellation terms"
    );
  });

  it("leaves a moment it cannot read as it was", () => {
    expect(momentText("soon")).toBe("soon");
  });
});

describe("the order confirmation", () => {
  const order = {
    items: [{ name: "Sample mug", quantity: 2, unitMinor: 1200 }],
    merchantName: "Sample Store",
    merchantOrigin: "https://store.example",
    total: { amountMinor: 2400, currency: "USD" },
    reference: "ord_1",
    refundTerms: "Returns within 30 days.",
  };

  it("holds the item, the merchant and how to reach them, the total, its currency, where it stands and the terms", () => {
    const text = orderConfirmationText({ ...order, status: "paid" }, copy);
    expect(text).toContain("2 × Sample mug from Sample Store");
    expect(text).toContain("(https://store.example)");
    expect(text).toContain("$24.00 USD");
    expect(text).toContain("Paid, order ord_1.");
    expect(text).toContain("Refunds and cancelling: Returns within 30 days.");
    expect(text).toContain('comes with "export my data"');
  });

  it("never says a handed-off order is paid, and says what a hold lapses at", () => {
    expect(
      orderConfirmationText({ ...order, status: "handed_off" }, copy)
    ).toContain("Nothing is paid until you finish it on their page");
    expect(
      orderConfirmationText(
        {
          ...order,
          status: "held",
          reference: "HLD1",
          payBy: "2026-11-08T10:00:00Z",
        },
        copy
      )
    ).toContain("Held, not paid, reference HLD1");
  });

  it("is nothing at all for an order that failed or was refused", () => {
    for (const status of ["failed", "denied", "cancelled", "approved"]) {
      expect(orderConfirmationText({ ...order, status }, copy)).toBeUndefined();
    }
  });
});
