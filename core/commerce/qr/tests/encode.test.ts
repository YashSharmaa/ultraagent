/**
 * Making a QR code for an invoice's UPI payment (decision MO6): every code made here is read back
 * by our own reader (`decode.ts`), which Core Image's codes already hold to, at the sizes a PDF
 * page and a phone's camera see it, across the versions a UPI link and longer text need.
 */
import { describe, expect, it } from "vitest";
import { readQrCode } from "../decode";
import { makeQrCode, pixelsOfCode } from "../encode";

const upi =
  "upi://pay?pa=asha.design%40okhdfc&pn=Asha+Design+Studio&am=53100.00&cu=INR&tn=INV-2627-0007";

describe("making a QR code", () => {
  it("reads back as the UPI link it was made from, at several sizes", () => {
    const code = makeQrCode(upi);
    expect(code).toBeDefined();
    if (!code) return;
    expect(code.size).toBe(17 + code.version * 4);
    for (const scale of [2, 3, 5]) {
      expect(readQrCode(pixelsOfCode(code, scale))).toBe(upi);
    }
  });

  it("holds short and long texts, across versions with one block and with several", () => {
    const texts = [
      "hi",
      "upi://pay?pa=a@b",
      "x".repeat(120),
      `${upi}&tr=${"7".repeat(30)}`,
      "The quick brown fox jumps over the lazy dog. ".repeat(8),
      "ü₹ unicode text, as UTF-8 bytes ".repeat(4),
    ];
    const versions = new Set<number>();
    for (const text of texts) {
      const code = makeQrCode(text);
      expect(code).toBeDefined();
      if (!code) continue;
      versions.add(code.version);
      expect(readQrCode(pixelsOfCode(code, 3))).toBe(text);
    }
    // Version 7 and on carry version information; the long texts reach it.
    expect([...versions].some((version) => version >= 7)).toBe(true);
    expect([...versions].some((version) => version <= 2)).toBe(true);
  });

  it("is the same code for the same text, every time", () => {
    expect(makeQrCode(upi)?.modules).toEqual(makeQrCode(upi)?.modules);
  });

  it("has no code for a text past version 40", () => {
    expect(makeQrCode("y".repeat(3000))).toBeUndefined();
  });
});
