import { describe, expect, it } from "vitest";
import { shortOfTheCart } from "../report";
import type { EvidenceItem } from "../report";

const stageItem = (stage: string): EvidenceItem => ({
  id: `stage-${stage}`,
  kind: "stage",
  source: "browser",
  text: JSON.stringify({
    stage,
    merchant: "croma.com",
    total: stage === "search" ? null : "₹19,989",
    currency: stage === "search" ? null : "INR",
    what_is_left: "the checkout",
  }),
});
const page = (text: string): EvidenceItem => ({
  id: "page-1",
  kind: "page",
  source: "browser",
  url: "https://www.croma.com/sony-wh-1000xm5/p/123",
  text,
});
const pass = { kind: "checkout" as const, site: "croma.com" };

describe("a yes's job that fell short of the cart (shop6, XD12)", () => {
  it("says where it stopped, and asks the PIN a location box wants", () => {
    const modal = page(
      "SONY WH-1000XM5 ₹19,989\nSELECT YOUR LOCATION\nEnter Pincode\nApply"
    );
    expect(shortOfTheCart([modal], pass)).toEqual({
      site: "croma.com",
      needsPin: true,
    });
    expect(
      shortOfTheCart(
        [page("SONY WH-1000XM5 ₹19,989"), stageItem("search")],
        pass
      )
    ).toEqual({ site: "croma.com", needsPin: false });
  });

  it("is nothing once it reached the cart or past it, or with no yes of that kind", () => {
    expect(shortOfTheCart([stageItem("cart")], pass)).toBeUndefined();
    expect(shortOfTheCart([stageItem("details")], pass)).toBeUndefined();
    expect(shortOfTheCart([stageItem("search")], undefined)).toBeUndefined();
    // A fare has no cart to fall short of.
    expect(
      shortOfTheCart([stageItem("search")], { ...pass, kind: "flight" })
    ).toBeUndefined();
  });
});
