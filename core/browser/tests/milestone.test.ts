/**
 * Browsing a person can see (decision VS1): which page is a milestone, read by code, and the
 * words and link under its picture, with nothing personal in either.
 */
import { describe, expect, it } from "vitest";
import {
  chosenMilestoneCaption,
  milestoneCaption,
  milestoneLinks,
  milestoneOfPage,
  pageName,
} from "@core/browser/milestone";
import { totalIn } from "@core/browser/commit";
import type { PageElement } from "@core/ports/browser";

function must<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("expected a milestone");
  return value;
}

let refs = 0;
function element(
  role: string,
  name: string,
  extra: Partial<PageElement> = {}
): PageElement {
  refs += 1;
  return { ref: `e${String(refs)}`, role, name, ...extra };
}

function page(
  url: string,
  title: string,
  text: string,
  elements: readonly PageElement[] = []
) {
  return { url, title, text, elements };
}

describe("which page is a milestone", () => {
  it("names a store's search results, with the page's own words and its link", () => {
    const found = milestoneOfPage(
      page(
        "https://www.valisetta.example/search?q=cabin&utm_source=x",
        'Search: 12 results found for "cabin" – Valisetta',
        "Cabin Pro ₹14,999 Cabin Lite ₹9,999",
        [element("button", "Add to cart"), element("button", "Add to cart")]
      )
    );
    expect(found).toMatchObject({
      kind: "results",
      group: "results",
      site: "valisetta.example",
      line: 'On valisetta.example, the results for "cabin".',
      link: "https://www.valisetta.example/search?q=cabin",
    });
  });

  it("calls a listing with many add-to-cart buttons results, never one product", () => {
    const tiles = Array.from({ length: 5 }, () =>
      element("button", "Add to cart")
    );
    expect(
      milestoneOfPage(
        page(
          "https://shop.example.com/luggage",
          "Luggage | Shop",
          "In stock ₹1,999 ₹2,999",
          tiles
        )
      )?.kind
    ).toBe("results");
  });

  it("names a product page for the product, from its title without the store's name", () => {
    const found = milestoneOfPage(
      page(
        "https://www.valisetta.example/products/cabin-pro?variant=4411&fbclid=abc",
        "Cabin Pro – Valisetta",
        "Cabin Pro ₹14,999 MRP ₹21,000 In stock",
        [element("button", "ADD TO CART"), element("button", "Buy it now")]
      )
    );
    expect(found).toMatchObject({
      kind: "product",
      group: "item",
      name: "Cabin Pro",
      line: "On valisetta.example, the product page for Cabin Pro.",
      link: "https://www.valisetta.example/products/cabin-pro?variant=4411",
    });
    // Its link goes beside the picture as a button, never in its words (SXS2-P3-3).
    expect(milestoneCaption(must(found), false)).toBe(
      [
        "On valisetta.example, the product page for Cabin Pro.",
        "Nothing is confirmed yet.",
      ].join("\n")
    );
    expect(milestoneLinks(must(found), "Open on {{site}}")).toEqual([
      {
        label: "Open on valisetta.example",
        url: "https://www.valisetta.example/products/cabin-pro?variant=4411",
      },
    ]);
  });

  it("gives a link with underscore runs as a button, byte for byte, never as words (19, SXS2-P3-3)", () => {
    // The acceptance run's 19: a Google Flights search, its 300-character link printed in the
    // caption, where a chat app can read a run of underscores as marks and break the link.
    const search =
      "https://www.google.com/travel/flights/search?tfs=CBwQAhoeEgoyMDI2LTEyLTE4agcIARIDQkxScgcIARIDR09JGh4SCjIwMjYtMTItMjFqBwgBEgNHT0lyBwgBEgNCTFJAAUABSAFwAYIBCwj___________8BmAEB&tfu=EgYIABAAGAA&hl=en&curr=INR";
    const found = must(
      milestoneOfPage(
        page(
          search,
          "Bengaluru to Goa | Google Flights",
          "Search Bengaluru Goa Fri, Dec 18 Mon, Dec 21 Best departing flights IndiGo 3:30 PM ₹19,176 round trip Nonstop IndiGo 9:15 PM ₹20,820 round trip",
          [element("combobox", "Where from?"), element("button", "Search")]
        )
      )
    );
    expect(found.group).toBe("results");
    const caption = milestoneCaption(found, false);
    expect(caption).not.toContain("https://");
    expect(caption).not.toContain("___");
    const [link] = milestoneLinks(found, "Open on {{site}}");
    expect(link?.label).toBe("Open on google.com");
    // Byte for byte what code read, less only what `shownLink` takes off any link (trackers).
    expect(link?.url).toBe(found.link);
    expect(link?.url).toContain("CBwQAhoeEgoyMDI2LTEyLTE4agcIARIDQkxS");
    expect(link?.url).toContain("Cwj___________8BmAEB");
  });

  // C3's cold check: a results or item page's link over about 950 characters (Google Hotels', a
  // booking site's label links, a shop's tracked product links) pushed the caption past the 1,024 a
  // picture's caption holds, so it went as a second message, and the screen's last frame, cut at
  // 1,000, cut the link and lost "Nothing is confirmed yet.".
  it("puts a link too long for the words whole on a button under the picture, never in its caption (C3)", () => {
    const link = `https://www.google.com/travel/search?q=hotels+in+goa&ts=${"CAEaHAoSEhAKCC9tLzAyaDZ0NRIEZ29hIBoGEgQSAggB".repeat(24)}&ap=MAA`;
    expect(link.length).toBeGreaterThan(1024);
    const found = must(
      milestoneOfPage(
        page(link, "hotels in goa - Google Hotels", "Hotels in Goa ₹4,523", [])
      )
    );
    expect(found).toMatchObject({ kind: "results", link });
    expect(milestoneCaption(found, false)).toBe(
      'On google.com, the results for "hotels in goa".\nNothing is confirmed yet.'
    );
    // The screen's last frame says the same with nothing pressed yet, and never a cut address.
    expect(milestoneCaption(found, true)).toBe(
      'On google.com, the results for "hotels in goa".'
    );
    expect(milestoneLinks(found, "Open on {{site}}")).toEqual([
      { label: "Open on google.com", url: link },
    ]);
    // A short link goes the same way, a button and never words, as every milestone's link does
    // since round 2's lanes merged (SXS2-P3-3, SXR2I-2).
    const short = must(
      milestoneOfPage(
        page(
          "https://www.valisetta.example/search?q=cabin",
          "Search: cabin – Valisetta",
          "Cabin Pro ₹14,999",
          [element("button", "Add to cart")]
        )
      )
    );
    expect(milestoneCaption(short, false)).not.toContain("https://");
    expect(milestoneLinks(short, "Open on {{site}}")).toEqual([
      {
        label: "Open on valisetta.example",
        url: "https://www.valisetta.example/search?q=cabin",
      },
    ]);
  });

  it("names a fare page", () => {
    expect(
      milestoneOfPage(
        page(
          "https://www.google.com/travel/flights/booking?tfs=abc",
          "Delhi to Sydney | Google Flights",
          "Booking options Book with Cathay Pacific ₹43,279",
          [element("button", "Continue")]
        )
      )
    ).toMatchObject({
      kind: "fare",
      group: "item",
      line: "On google.com, the fare page: Delhi to Sydney.",
    });
  });

  it("says the cart and the checkout without their titles or links", () => {
    const cart = milestoneOfPage(
      page(
        "https://www.valisetta.example/cart",
        "Hi Sam, your cart – Valisetta",
        "Cabin Pro ₹14,999 Subtotal ₹14,999",
        [element("button", "Check out")]
      )
    );
    expect(cart).toMatchObject({
      kind: "cart",
      group: "cart",
      line: "On valisetta.example, the cart.",
    });
    expect(cart?.link).toBeUndefined();
    expect(cart?.name).toBeUndefined();
    const checkout = milestoneOfPage(
      page(
        "https://www.valisetta.example/checkouts/cn/z9Y8x7?key=secret-session",
        "Checkout - Valisetta",
        "Contact Email Shipping address Subtotal ₹14,999",
        [element("textbox", "Email", { fieldKind: "email" })]
      )
    );
    expect(checkout).toMatchObject({
      kind: "checkout",
      group: "cart",
      line: "On valisetta.example, the checkout page.",
    });
    expect(checkout?.link).toBeUndefined();
  });

  it("calls a cart drawer open over a product page the cart, never the results for its search box (FS3)", () => {
    // Cradleworks's product page with its drawer open, as the live cot run left it: the search
    // box still holds what was searched, and the page under the drawer has tiles with Add to cart.
    const drawer = page(
      "https://cradleworks.example/products/lullabies-plus-auto-swing-baby-cradle",
      "Lullabies Plus Auto Swing Baby Cradle - Grey – Cradleworks",
      "(1) Item in your cart Close cart Lullabies Plus Auto Swing Baby Cradle - Grey ₹ 8,498 ₹ 12,596 Check Pin Code Estimated Total ₹8,498 Check Out 0 Your Cart Home Baby Gear You may also like Cradle Lite ₹ 4,999 Add to cart Cradle Max ₹ 9,999 Add to cart Rocker ₹ 3,499 Add to cart",
      [
        element("searchbox", "Search", { value: "cradle" }),
        element("button", "Check Out"),
        element("button", "Close cart"),
        element("button", "Add to cart"),
        element("button", "Add to cart"),
        element("button", "Add to cart"),
      ]
    );
    const found = milestoneOfPage(drawer);
    expect(found).toMatchObject({
      kind: "cart",
      group: "cart",
      line: "On cradleworks.example, the cart.",
    });
    expect(found?.link).toBeUndefined();
    expect(milestoneCaption(must(found), false)).not.toMatch(/results for/u);
    // The same page with its drawer shut, and a header that says "0 Your Cart", is no cart (XB8).
    const shut = milestoneOfPage(
      page(
        drawer.url,
        drawer.title,
        "0 Your Cart Home Baby Gear Lullabies Plus Auto Swing Baby Cradle - Grey ₹ 8,498 Add to cart You may also like Cradle Lite ₹ 4,999 Add to cart Cradle Max ₹ 9,999 Add to cart Rocker ₹ 3,499 Add to cart",
        drawer.elements.filter(({ name }) => name === "Add to cart")
      )
    );
    expect(shut?.kind).not.toBe("cart");
  });

  it("names the last step before payment with the page's total, and never says it paid", () => {
    const found = milestoneOfPage(
      page(
        "https://www.valisetta.example/checkouts/cn/z9Y8x7/payment",
        "Payment - Valisetta",
        "Payment method Card UPI Total ₹14,999",
        [element("button", "Pay now")]
      )
    );
    expect(found).toMatchObject({
      kind: "payment",
      group: "payment",
      total: "₹14,999",
      line: "On valisetta.example, the last step before payment, total ₹14,999.",
    });
    expect(milestoneCaption(must(found), false)).toBe(
      [
        "On valisetta.example, the last step before payment, total ₹14,999.",
        "Nothing is paid or confirmed yet.",
      ].join("\n")
    );
  });

  it("calls a one-page checkout with its details still empty the details form, at its own total (a live one-page checkout, XD18)", () => {
    const checkout =
      "Acme Audio India Online Store Checkout Contact Sign in Email Delivery Country/Region India First name Last name Address City Pay now ₹17,990.00 Order summary Shopping cart Description Quantity Price Quantity 1 Accentum Plus Wireless Black 1 ₹17,990.00 Cost summary Item Value Subtotal ₹17,990.00 Shipping Enter shipping address Total INR ₹17,990.00";
    const found = milestoneOfPage(
      page(
        "https://shop.acme-audio.example/checkouts/cn/hWN5/en-in",
        "Checkout - Acme Audio India Online Store",
        checkout,
        [
          element("textbox", "Email", { fieldKind: "email", value: "" }),
          element("textbox", "First name", { fieldKind: "name", value: "" }),
          element("button", "Pay now"),
        ]
      )
    );
    expect(found?.kind).toBe("checkout");
    expect(found?.line).not.toContain("1₹");
    // A quantity before a price is no amount: the total is the page's own.
    expect(totalIn(checkout)).toBe("₹17,990.00");
  });

  it("is no milestone on a store's front page, whatever it shows", () => {
    const tiles = Array.from({ length: 6 }, () =>
      element("button", "Add to cart")
    );
    expect(
      milestoneOfPage(
        page(
          "https://valisetta.example/",
          "Valisetta: Luggage Suitcase & Trolley Bags",
          "Cabin Pro ₹14,999 In stock",
          tiles
        )
      )
    ).toBeUndefined();
    // Its own search, opened over the same page, is the results.
    expect(
      milestoneOfPage(
        page(
          "https://valisetta.example/",
          "Valisetta: Luggage Suitcase & Trolley Bags",
          "Products Cabin Pro ₹14,999 ₹21,999",
          [...tiles, element("combobox", "Search", { value: "cabin pro" })]
        )
      )
    ).toMatchObject({
      kind: "results",
      line: 'On valisetta.example, the results for "cabin pro".',
      // The front page opens none of what was found.
      link: undefined,
    });
  });

  it("is no milestone when it cannot tell what the page is", () => {
    expect(
      milestoneOfPage(
        page("https://news.example.com/story", "A story", "Words, no price")
      )
    ).toBeUndefined();
    expect(milestoneOfPage(page("about:blank", "", "", []))).toBeUndefined();
  });
});

describe("nothing personal on a milestone's words", () => {
  it.each([
    ["an email address", "Cabin Pro for sam.lee@example.com – Valisetta"],
    ["a phone number", "Cabin Pro, call 98765 43217 67 – Valisetta"],
    ["a stand-in", "Cabin Pro for Standin Placeholder – Valisetta"],
  ])("leaves a title off whole when it carries %s", (_what, title) => {
    const found = milestoneOfPage(
      page(
        "https://www.valisetta.example/products/cabin-pro",
        title,
        "Cabin Pro ₹14,999 In stock",
        [element("button", "Add to cart")]
      )
    );
    expect(found?.kind).toBe("product");
    expect(found?.line).toBe("On valisetta.example, a product's page.");
    expect(found?.line).not.toMatch(/@|98450|Placeholder/u);
  });

  it("takes an email address out of a link, and drops one that still carries one (HP11)", () => {
    const linkOf = (url: string) =>
      milestoneOfPage(
        page(url, "Search – Valisetta", "Cabin Pro ₹14,999", [
          element("button", "Add to cart"),
        ])
      )?.link;
    // The key naming their details goes, and the page anyone could open stays.
    expect(
      linkOf(
        "https://www.valisetta.example/search?q=cabin&email=sam%40example.com"
      )
    ).toBe("https://www.valisetta.example/search?q=cabin");
    // An address left in the path cannot be taken out, so the link is not shown at all.
    expect(
      linkOf("https://www.valisetta.example/u/sam%40example.com/search?q=cabin")
    ).toBeUndefined();
  });

  it("names a product by its page's markup over a shop's search-word title", () => {
    const shop = page(
      "https://valisetta.example/products/the-cabin-pro",
      "Buy The Cabin Pro Online in India- Valisetta",
      "The Cabin Pro ₹14,999 In stock",
      [element("button", "Add to cart")]
    );
    expect(milestoneOfPage(shop)?.name).toBe(
      "Buy The Cabin Pro Online in India"
    );
    expect(milestoneOfPage(shop, "The Cabin Pro | Valisetta")?.line).toBe(
      "On valisetta.example, the product page for The Cabin Pro."
    );
    // A markup name with someone's address in it is left off, and the title's words stand.
    expect(milestoneOfPage(shop, "Cabin Pro for sam@example.com")?.name).toBe(
      "Buy The Cabin Pro Online in India"
    );
  });

  it("takes the store's own name off a title, wherever it sits", () => {
    expect(pageName("Amazon.in : cabin suitcase", "amazon.in")).toBe(
      "cabin suitcase"
    );
    expect(
      pageName("Valisetta Cabin Pro | Valisetta", "valisetta.example")
    ).toBe("Valisetta Cabin Pro");
  });
});

describe("the caption of a picture a worker asked for (decision PO3)", () => {
  it("says a review page only where code read one off the page, else where the browser is", () => {
    expect(
      chosenMilestoneCaption({
        milestone: "review",
        site: "acme-audio.example",
        pressed: false,
        stage: "details",
      })
    ).toBe("Where I am on acme-audio.example. Nothing is confirmed yet.");
    expect(
      chosenMilestoneCaption({
        milestone: "review",
        site: "trip.com",
        pressed: false,
        stage: undefined,
      })
    ).toBe("Where I am on trip.com. Nothing is confirmed yet.");
    expect(
      chosenMilestoneCaption({
        milestone: "review",
        site: "trip.com",
        pressed: false,
        stage: "review",
      })
    ).toBe("trip.com's review page. Nothing is confirmed yet.");
    expect(
      chosenMilestoneCaption({
        milestone: "stopped",
        site: "trip.com",
        pressed: true,
        stage: "search",
      })
    ).toBe("Where it stopped on trip.com.");
  });
});

describe("a product page is never the last step before payment (F03, the live cot run)", () => {
  it("reads Amazon's product page with its wallet link and EMI words as the product, not the payment", () => {
    const found = milestoneOfPage(
      page(
        "https://www.amazon.in/Rabbit-Lullabies-Electric-Automatic-Bluetooth/dp/B0CZHLT4LJ?th=1",
        "Cradleworks Lullabies Woodsy 2 in 1 Electric Baby Cradle : Amazon.in: Baby",
        [
          "Amazon Pay Mobiles Prime Today's Deals",
          "Cradleworks Lullabies Woodsy 2 in 1 Electric Baby Cradle",
          "₹9,298.00",
          "Includes selected options. Includes initial monthly payment and selected options.",
          "Initial payment breakdown",
          "Shipping cost, delivery date and order total (including tax) shown at checkout.",
          "Total ₹6,760.04",
          "In stock",
        ].join("\n"),
        [
          element("link", "Amazon Pay"),
          element("button", "Add to cart"),
          element("button", "Buy Now"),
        ]
      )
    );
    expect(found?.kind).not.toBe("payment");
    expect(found?.line ?? "").not.toMatch(/before payment/u);
  });

  it("still names a real payment step whose button is Pay alone", () => {
    const found = milestoneOfPage(
      page(
        "https://www.shop.example/checkout/payment",
        "Payment",
        "Choose a payment method\nTotal ₹2,499",
        [element("button", "Pay")]
      )
    );
    expect(found?.kind).toBe("payment");
  });
});
