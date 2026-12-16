/**
 * The one reader finds a claim's figure where its page writes it in another form (JDG9, JDG10): a
 * range's bare end with its other end's mark, a token it cannot class written the very same, and a
 * small number in words written in digits, never by form. Each is from a claim of the replays of 3
 * December, beside a wrong figure of the same shape that is still not found.
 */
import { describe, expect, it } from "vitest";
import { statedAmong, statedByFormAlone, tokensOf } from "../amounts";
import type { Token } from "../amounts";

/** Each token of the claim with whether the source states it, and whether by form alone. */
function readings(claim: string, source: string) {
  const stated = tokensOf(source);
  return tokensOf(claim).map((token: Token) => {
    const found = statedAmong(token, stated, (each) => each);
    return {
      written:
        token.class === "figure" || token.class === "range_end"
          ? token.figure.written
          : token.written,
      found: found.length > 0,
      byForm: found.some((each) => statedByFormAlone(token, each)),
    };
  });
}

describe("a range's bare end takes its other end's mark (JDG9)", () => {
  const page =
    "Withdraw to your local bank account | 1% - 4% | Currency conversion";

  it("finds 1–4% where the page writes 1% - 4%", () => {
    expect(readings("Payoneer lists 1–4% for withdrawal.", page)[0]).toEqual({
      written: "1",
      found: true,
      byForm: true,
    });
  });

  it.each([
    ["off by a digit", "Payoneer lists 2–4% for withdrawal."],
    ["in money, not a per cent", "Payoneer lists 1–4 USD for withdrawal."],
  ])("never finds a range %s", (_, claim) => {
    expect(readings(claim, page)[0]?.found).toBe(false);
  });

  it("gives a bare second end the first end's currency", () => {
    const [low, high] = tokensOf("Fees run ₹250–400 a quarter.");
    expect(low?.class).toBe("range_end");
    expect(
      high?.class === "range_end"
        ? [high.figure.kind, high.figure.currency]
        : []
    ).toEqual(["money", "INR"]);
  });
});

describe("a token the reader could not class (JDG10)", () => {
  it("finds a table its page names the very same, never by form (JDG14)", () => {
    expect(
      readings(
        "It identifies Table 6A of GSTR-1.",
        "(Table 6A of Form GSTR-1)"
      )[0]
    ).toEqual({ written: "6A", found: true, byForm: false });
  });

  it("finds a price written with a decimal comma the very same, never by form (JDG14)", () => {
    // The cold check's neighbouring row: Starter's EU price said as Business's.
    expect(
      readings(
        "In the EU, Business costs 11,50 € per user per month.",
        "EU prices: Starter 11,50 € per user/month; Business 46,90 € per user/month."
      ).find((each) => each.written.startsWith("11,50"))
    ).toMatchObject({ found: true, byForm: false });
  });

  it("never finds another table", () => {
    expect(
      readings(
        "It identifies Table 6B of GSTR-1.",
        "(Table 6A of Form GSTR-1)"
      )[0]?.found
    ).toBe(false);
  });

  it("finds a small number in words where its page writes it in digits, never by form", () => {
    expect(
      readings(
        "The form asks for two witnesses.",
        "enter the name and address of 2 witnesses."
      )[0]
    ).toEqual({ written: "two", found: true, byForm: false });
    expect(
      readings(
        "It waives charges for the first twelve months.",
        "Waiver for the first twelve months."
      )[0]
    ).toEqual({ written: "twelve", found: true, byForm: false });
  });

  it.each([
    [
      "another count",
      "The form asks for three witnesses.",
      "enter the name and address of 2 witnesses.",
    ],
    [
      "a scale word, never valued",
      "about two thousand dollars",
      "2 and 1,000 more",
    ],
    [
      "money in digits",
      "The form asks for two witnesses.",
      "a fee of $2 per witness",
    ],
  ])("never finds %s", (_, claim, source) => {
    const found = readings(claim, source).filter((each) => each.found);
    expect(found.map((each) => each.written)).not.toContain(
      claim.includes("thousand")
        ? "thousand"
        : claim.includes("three")
          ? "three"
          : "two"
    );
  });
});
