/**
 * NPCI's link format, in the adapter that owns it (decisions FN5, FN6): a store's own UPI link read
 * only when it names a payee and an amount in rupees, Android's intent form too, and the deep link
 * written back for exactly one payment.
 */
import { describe, expect, it } from "vitest";
import { createUpiLinkPort } from "../port";

const port = createUpiLinkPort();
const read = (link: string) => port.readHandOff?.(link);

describe("a store's own UPI payment link", () => {
  it("is read into its payee, amount, note and reference", () => {
    expect(
      read(
        "upi://pay?pa=fixturestore@okaxis&pn=Fixture%20Store&am=1299.00&cu=INR&tn=Order%20FX-1042&tr=FX1042"
      )
    ).toEqual({
      payeeAddress: "fixturestore@okaxis",
      payeeName: "Fixture Store",
      amountMinor: 129_900,
      currency: "INR",
      note: "Order FX-1042",
      reference: "FX1042",
    });
  });

  it("is read from Android's intent link with the upi scheme", () => {
    expect(
      read(
        "intent://pay?pa=shop@ybl&pn=Shop&am=499&cu=INR#Intent;scheme=upi;package=com.phonepe.app;end"
      )?.amountMinor
    ).toBe(49_900);
  });

  it("is never one that leaves the amount to be typed, is not in rupees, or names no payee", () => {
    expect(read("upi://pay?pa=shop@ybl&pn=Shop")).toBeUndefined();
    expect(read("upi://pay?pa=shop@ybl&pn=Shop&am=10&cu=USD")).toBeUndefined();
    expect(read("upi://pay?pn=Shop&am=10")).toBeUndefined();
    expect(read("upi://pay?pa=shop@ybl&pn=Shop&am=1.234")).toBeUndefined();
    expect(read("https://shop.test/?pa=evil@ybl&pn=X&am=1")).toBeUndefined();
    expect(read("upi://pay?pa=shop@ybl&pn=Shop&am=200000.00")).toBeUndefined();
  });
});

describe("the deep link for one payment", () => {
  it("is NPCI's, and reads back as the same payment", () => {
    const link = port.handOffLink?.({
      payeeAddress: "sunita@okhdfc",
      payeeName: "Sunita",
      amountMinor: 800_000,
      currency: "INR",
      note: "November",
    });
    expect(link).toBe(
      "upi://pay?pa=sunita%40okhdfc&pn=Sunita&am=8000.00&cu=INR&tn=November"
    );
    expect(read(link ?? "")?.amountMinor).toBe(800_000);
  });

  // Finding 184 (cold audit, 2026-11-18): NPCI's ₹1 lakh held for a payee's link, not for a
  // store's checkout, so a link for more than any UPI app will pay went to their phone.
  it("is none for a purchase over NPCI's ₹1 lakh", () => {
    const purchase = {
      merchant: { name: "Sample Store", origin: "https://store.example" },
      items: [{ name: "Sample sofa", quantity: 1, unitMinor: 10_000_001 }],
      context: "A sample sofa the person chose.",
      total: { amountMinor: 10_000_001, currency: "INR" },
      checkout: {
        upi: { payeeAddress: "samplestore@okbank", payeeName: "Sample Store" },
      },
      approvalHash: "h",
      idempotencyKey: "k",
    };
    expect(port.accepts(purchase)).toBe(false);
    expect(
      port.accepts({
        ...purchase,
        total: { amountMinor: 10_000_000, currency: "INR" },
      })
    ).toBe(true);
  });

  it("is none for a payment it cannot carry", () => {
    expect(
      port.handOffLink?.({
        payeeAddress: "sunita@okhdfc",
        payeeName: "Sunita",
        amountMinor: 800_000,
        currency: "AUD",
      })
    ).toBeUndefined();
  });
});
