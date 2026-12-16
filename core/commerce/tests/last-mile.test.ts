/**
 * The money last mile in code (N5, not decided; decisions FN5 to FN8): a store's own UPI link read
 * only when it names a payee and an amount, NPCI's deep link written back, PayID and BPAY read as a
 * bill prints them, and the narrower gate the wave 6 leftover 12 asked for, with every commit word
 * still read first.
 */
import { describe, expect, it } from "vitest";
import { commitsOnThisPage, plainNavigation } from "../../browser/commit";
import {
  cartForPhoneWords,
  isPayeeAddress,
  readBpay,
  readPayId,
  rupees,
} from "../last-mile";

describe("rupees and a payee's address", () => {
  it("says rupees in Indian grouping, and knows a UPI ID", () => {
    expect(rupees(800_000)).toBe("₹8,000");
    expect(rupees(1_299_650)).toBe("₹12,996.50");
    expect(isPayeeAddress("sunita@okhdfc")).toBe(true);
    expect(isPayeeAddress("not an address")).toBe(false);
  });
});

describe("PayID and BPAY as a bill prints them", () => {
  it("reads an email, a mobile, an ABN that checks, and refuses one that does not", () => {
    expect(readPayId("Bills@Example.com.au")).toEqual({
      kind: "email",
      id: "bills@example.com.au",
    });
    expect(readPayId("0412 345 678")).toEqual({
      kind: "phone",
      id: "+61412345678",
    });
    // The ATO's own example ABN.
    expect(readPayId("51 824 753 556")).toEqual({
      kind: "abn",
      id: "51824753556",
    });
    expect(readPayId("51 824 753 557")).toBeUndefined();
  });

  it("reads a biller code and a reference, digits only", () => {
    expect(readBpay("23796", "1234 5678 9012")).toEqual({
      billerCode: "23796",
      reference: "123456789012",
    });
    expect(readBpay("23A96", "1234")).toBeUndefined();
  });
});

const checkout =
  "Checkout\nOrder summary\nSubtotal ₹9,298\nDelivery ₹1,199\nTotal ₹10,497";
const asked = (name: string, role: string, pageText = checkout) =>
  commitsOnThisPage({ name, role, pageText });

describe("the narrower gate, wave 6 leftover 12 (FN8)", () => {
  it("a link or button that only opens the cart is plain navigation", () => {
    expect(plainNavigation("Cart", "link")).toBe(true);
    expect(plainNavigation("View cart (2)", "button")).toBe(true);
    expect(asked("Cart", "link")).toBe(false);
    // Adding to one and checking out from one are still read first.
    expect(asked("Add to cart", "button")).toBe(true);
    expect(asked("Cart checkout", "button")).toBe(true);
  });

  it("Refresh and Try again on an error page are plain navigation", () => {
    expect(asked("Refresh", "button")).toBe(false);
    expect(asked("Try again", "button")).toBe(false);
  });

  it("a city's name alone on a city picker is plain navigation, and nowhere else", () => {
    const picker = "Select your city\nPopular Cities\nMumbai\nBengaluru\nPune";
    expect(asked("Bengaluru", "button", picker)).toBe(false);
    expect(asked("Bengaluru", "button", checkout)).toBe(true);
    expect(asked("Pay now", "button", picker)).toBe(true);
  });

  it("Enter in a box that suggests picks a suggestion, and Enter in a plain field still asks", () => {
    expect(asked("Enter in Marina Bay, Singapore", "combobox")).toBe(false);
    expect(asked("Enter in Marina Bay, Singapore", "textbox")).toBe(true);
  });
});

describe("a cart's total, line by line (wave 6 leftover 11)", () => {
  it("names each item and charge the page says, and leaves out the total and the savings", async () => {
    const { priceLinesIn } = await import("../../browser/commit");
    const { stageOfPage, stageWords } = await import("../../browser/stage");
    const text =
      "(2) Items in your cart\nLullabies Plus cradle ₹9,298\nMRP ₹11,999 You save ₹2,701\nCradle mattress ₹2,499\nDelivery ₹1,199\nEstimated Total ₹12,996\nCheck Out";
    expect(priceLinesIn(text, "₹12,996")).toEqual([
      "Lullabies Plus cradle ₹9,298",
      "Cradle mattress ₹2,499",
      "Delivery ₹1,199",
    ]);
    const stage = stageOfPage({
      url: "https://cradleworks.example/cart",
      text,
      elements: [{ ref: "e1", role: "button", name: "Check Out" }],
    });
    expect(stage?.stage).toBe("cart");
    const words = stage
      ? stageWords(
          {
            stageSearch: "",
            stageCart:
              "Got it into the cart on {{merchant}}, total {{total}}, nothing bought.",
            stageCartNoTotal: "",
            stageDetails: "",
            stageReview: "",
            stageReviewNoTotal: "",
            pressUnconfirmed: "",
            pressUnconfirmedNoQuote: "",
            stageSlots: "Open times there: {{slots}}.",
          },
          stage
        )
      : undefined;
    expect(words?.template).toContain(
      "It's made of: Lullabies Plus cradle ₹9,298; Cradle mattress ₹2,499; Delivery ₹1,199."
    );
  });
});

describe("Australia's finish-on-your-phone card (FS7)", () => {
  const copy = {
    finishOnPhone:
      "To finish on your phone, here's the cart on {{site}}, as its checkout showed it:",
    finishTotal: "Total {{total}}. Nothing is bought yet.",
  };

  it("says the cart item by item, then its total, in the copy's words", () => {
    expect(
      cartForPhoneWords(copy, {
        site: "shop-au.test",
        lines: ["Cabin Pro suitcase A$249.00", "Shipping A$12.00"],
        total: "A$261.00",
      })
    ).toBe(
      [
        "To finish on your phone, here's the cart on shop-au.test, as its checkout showed it:",
        "• Cabin Pro suitcase A$249.00",
        "• Shipping A$12.00",
        "Total A$261.00. Nothing is bought yet.",
      ].join("\n")
    );
  });

  it("keeps a page's braces from filling a template, and says the total alone with no lines", () => {
    const words = cartForPhoneWords(copy, {
      site: "shop-au.test",
      lines: ["{{total}} gift A$1.00"],
      total: "A$1.00",
    });
    expect(words).toContain("• { {total}} gift A$1.00");
    expect(
      cartForPhoneWords(copy, {
        site: "shop-au.test",
        lines: [],
        total: "A$9.00",
      })
    ).toBe(
      "To finish on your phone, here's the cart on shop-au.test, as its checkout showed it:\nTotal A$9.00. Nothing is bought yet."
    );
  });
});
