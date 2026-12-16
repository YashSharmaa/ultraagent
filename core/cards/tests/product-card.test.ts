/**
 * A card of products across stores (decision SC1 to SC3): each row the product's own photo, the
 * store's mark or badge beside its name, the price as the page states it, the rating and the
 * delivery line, with cheapest and best rated from the numbers alone, and the numbered list
 * that goes as its caption.
 */
import { describe, expect, it } from "vitest";
import { photoCaption, photoFacts } from "@core/cards/caption";
import { cardModel, optionOfOffer, pickListText } from "@core/cards/options";
import { optionsCardHtml } from "@core/cards/template";
import type { Offer } from "@core/ports/booking/offers";
import { pageMediaOf } from "@core/ports/page-media";
import type { RawPageMedia } from "@core/ports/page-media";

const cot: Offer = {
  id: "e1:1",
  vertical: "product",
  title: "Cradleworks Cuddle Up Wooden Cot",
  supplier: "firstcry.com",
  price: { amountMinor: 1_299_900, currency: "INR" },
  rating: 4.4,
  reviews: 1_234,
  delivery: "Delivery by Tue, 12 Nov",
  photo: "https://cdn.firstcry.example/cot.jpg",
  logo: "https://www.firstcry.example/apple-touch-icon.png",
  link: "https://www.firstcry.example/cradleworks-cot",
  completion: "link",
};
const crib: Offer = {
  id: "e2:1",
  vertical: "product",
  title: "Nestlo Comfy Baby Crib",
  supplier: "amazon.in",
  price: { amountMinor: 899_900, currency: "INR" },
  rating: 4.1,
  delivery: "In stock",
  link: "https://www.amazon.example/luvlap-crib",
  completion: "link",
};
const cradle: Offer = {
  id: "e3:1",
  vertical: "product",
  title: "Bub Hub Wooden Cradle",
  supplier: "amazon.in",
  price: { amountMinor: 1_450_000, currency: "INR" },
  rating: 3.9,
  link: "https://www.amazon.example/mee-mee-cradle",
  completion: "link",
};
const cots: readonly Offer[] = [cot, crib, cradle];

function productCard(offers: readonly Offer[] = cots) {
  return cardModel({
    kind: "product",
    heading: "Baby cots under ₹15,000",
    options: offers.map(optionOfOffer),
  });
}

describe("a product card", () => {
  it("shows the product's own photo, and the store's mark beside the store's name", () => {
    const [first, second] = productCard().rows;
    expect(first).toMatchObject({
      title: "Cradleworks Cuddle Up Wooden Cot",
      supplier: "firstcry.com",
      picture: "https://cdn.firstcry.example/cot.jpg",
      mark: "https://www.firstcry.example/apple-touch-icon.png",
      markCode: "FI",
      price: "₹12,999",
    });
    // Without a mark the store gets a badge of its initials, never a hole.
    expect(second).toMatchObject({ mark: undefined, markCode: "AM" });
  });

  it("works out cheapest and best rated from the numbers alone", () => {
    expect(productCard().rows.map((row) => row.chips)).toEqual([
      ["Best rated"],
      ["Cheapest"],
      [],
    ]);
    // A tie names neither, and one rating alone is nothing to compare.
    const tied = productCard([{ ...cot, rating: 4.1 }, crib]);
    expect(tied.rows.flatMap((row) => row.chips)).toEqual(["Cheapest"]);
    const oneRated = productCard([cot, { ...crib, rating: undefined }]);
    expect(oneRated.rows.flatMap((row) => row.chips)).toEqual(["Cheapest"]);
  });

  it("carries the rating with its count and the delivery line", () => {
    expect(productCard().rows[0]?.facts).toEqual([
      "★ 4.4 (1,234)",
      "Delivery by Tue, 12 Nov",
    ]);
    expect(productCard().rows[2]?.facts).toEqual(["★ 3.9"]);
  });

  it("comes with a numbered list someone can answer by number, each with its link (VS2)", () => {
    expect(pickListText(productCard())).toBe(
      [
        "1. Cradleworks Cuddle Up Wooden Cot · ₹12,999 · firstcry.com · ★ 4.4 (1,234) · Delivery by Tue, 12 Nov (best rated)",
        "https://www.firstcry.example/cradleworks-cot",
        "2. Nestlo Comfy Baby Crib · ₹8,999 · amazon.in · ★ 4.1 · In stock (cheapest)",
        "https://www.amazon.example/luvlap-crib",
        "3. Bub Hub Wooden Cradle · ₹14,500 · amazon.in · ★ 3.9",
        "https://www.amazon.example/mee-mee-cradle",
      ].join("\n")
    );
  });

  it("draws the photo and the mark only as pictures we encoded, and a badge otherwise", () => {
    const model = productCard();
    const photo = "data:image/jpeg;base64,AAAA";
    const mark = "data:image/png;base64,BBBB";
    const html = optionsCardHtml(
      model,
      new Map([[1, photo]]),
      new Map([
        [1, mark],
        [2, "https://www.amazon.example/favicon.png"],
      ])
    );
    expect(html).toContain(
      `<div class="visual photo"><img alt="" src="${photo}">`
    );
    expect(html).toContain(
      `<span class="mark"><img alt="" src="${mark}"></span>firstcry.com`
    );
    // An address someone else serves is never drawn: the row gets the badge.
    expect(html).not.toContain("amazon.example");
    expect(html).toMatch(/<span class="mark badge"[^>]*>AM<\/span>amazon\.in/u);
    expect(html).toContain('<span class="chip rated">Best rated</span>');
    expect(html).toContain('<span class="chip cheap">Cheapest</span>');
  });

  it("puts nothing personal on a card, a postcode in a delivery line included", () => {
    const card = productCard([
      {
        ...cot,
        title: "Cot for priya@example.com",
        delivery: "Call 9876543210 to deliver",
      },
      crib,
    ]);
    expect(card.rows[0]?.title).toBe("Option 1");
    expect(card.rows[0]?.facts).toEqual(["★ 4.4 (1,234)"]);
  });
});

describe("a store's mark and a product photo from the page's markup", () => {
  const raw: RawPageMedia = {
    url: "https://www.firstcry.example/cradleworks-cot",
    title: "Cradleworks Cuddle Up Wooden Cot | Buy Online",
    meta: [
      ["og:type", "product"],
      ["og:site_name", "FirstCry"],
      ["og:image", "https://cdn.firstcry.example/cot.jpg"],
      ["product:price:amount", "12999"],
      ["product:price:currency", "INR"],
    ],
    jsonLd: [],
    images: [],
    links: [
      { rel: "icon", href: "/favicon.ico", sizes: "" },
      { rel: "icon", href: "/icon-32.png", sizes: "32x32" },
      { rel: "icon", href: "/icon-192.png", sizes: "192x192" },
      {
        rel: "apple-touch-icon",
        href: "/apple-touch-icon.png",
        sizes: "180x180",
      },
      { rel: "mask-icon", href: "/mask.svg", sizes: "" },
    ],
  };

  it("takes the touch icon first, then the largest raster icon, never an SVG or ICO", () => {
    expect(pageMediaOf(raw).icon).toBe(
      "https://www.firstcry.example/apple-touch-icon.png"
    );
    const noTouch = {
      ...raw,
      links: raw.links.filter(({ rel }) => rel !== "apple-touch-icon"),
    };
    expect(pageMediaOf(noTouch).icon).toBe(
      "https://www.firstcry.example/icon-192.png"
    );
    const onlyVector = {
      ...raw,
      links: [
        { rel: "icon", href: "/favicon.ico", sizes: "" },
        { rel: "icon", href: "/logo.svg", sizes: "any" },
      ],
    };
    expect(pageMediaOf(onlyVector).icon).toBeUndefined();
  });

  it("captions the store's photo with name, price as stated and store", () => {
    const media = pageMediaOf(raw);
    expect(media.kind).toBe("product");
    expect(media.images[0]).toBe("https://cdn.firstcry.example/cot.jpg");
    expect(photoCaption(photoFacts(media))).toBe(
      [
        "Cradleworks Cuddle Up Wooden Cot",
        "₹12,999 · FirstCry",
        "https://www.firstcry.example/cradleworks-cot",
      ].join("\n")
    );
  });
});
