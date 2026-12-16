/**
 * Our link card (CD1): every word from the page's own markup or visible text, escaped into one
 * fixed template, a picture only as bytes we encoded, chips only as the page states them, and our
 * mark from config.
 */
import { describe, expect, it } from "vitest";
import {
  deliveryShownIn,
  domainOf,
  linkCardHtml,
  linkCardOf,
  linkCardWords,
  openLabel,
  priceShownIn,
} from "@core/cards/link-card";
import { neutralTone, toneOf } from "@core/cards/palette";

/** Our mark as `core/brand/mark.ts` makes it; `tests/brand` checks it comes from config. */
const mark = { name: "Zephyr", line: "Made by Zephyr, an AI agent" };
import type { PageMedia } from "@core/ports/page-media";

const photo = "data:image/jpeg;base64,/9j/AAAA";
const favicon = "data:image/png;base64,iVBORw0KGgo=";

const station: PageMedia = {
  kind: "product",
  url: "https://www.decathlon.in/p/8574209/roman-chair-training-station-900?utm_source=ig&gclid=x",
  name: "Roman Weight Training Chair - Training Station 900 | Buy online",
  price: { amount: 19_999, currency: "INR" },
  store: "Decathlon",
  images: ["https://contents.mediadecathlon.com/ts900.jpg"],
  logos: [],
  rating: 4.8,
  reviews: 512,
};

const look = {
  photo,
  photoWidth: 1200,
  photoHeight: 1200,
  favicon,
  tone: toneOf({ r: 40, g: 70, b: 190 }),
};

describe("what the card says", () => {
  it("names the thing, its site, and chips for price and rating as the page states them", () => {
    const card = linkCardOf(station);
    expect(card).toEqual({
      title: "Roman Weight Training Chair - Training Station 900",
      domain: "decathlon.in",
      chips: [
        { kind: "price", text: "₹19,999" },
        { kind: "rating", text: "4.8", count: "(512)" },
      ],
      link: "https://www.decathlon.in/p/8574209/roman-chair-training-station-900",
    });
    expect(linkCardWords(card ?? { title: "", domain: "", chips: [] })).toBe(
      [
        "Roman Weight Training Chair - Training Station 900",
        "decathlon.in · ₹19,999 · ★ 4.8 (512)",
      ].join("\n")
    );
    expect(openLabel("decathlon.in")).toBe("Open on decathlon.in");
    expect(domainOf("https://shop.example.co.uk/a")).toBe("example.co.uk");
  });

  it("shows the markup's price only where the page's own words show it too", () => {
    // The live Calineo page: markup ₹34,999, the page itself ₹23,999, and the reader's words none.
    const kinds = (pageText: string) =>
      linkCardOf(station, { pageText })?.chips.map(({ kind }) => kind);
    expect(kinds("Roman chair ₹ 19,999 MRP ₹29,999")).toContain("price");
    expect(kinds("Roman chair ₹23,999 MRP ₹29,999")).not.toContain("price");
    expect(kinds("Add to cart")).not.toContain("price");
    expect(priceShownIn(34_999, "Price: 34999.00")).toBe(true);
    expect(priceShownIn(129_999, "₹1,29,999")).toBe(true);
    expect(priceShownIn(9990, "Rs.9,990")).toBe(true);
    expect(priceShownIn(9356.4, "₹9356.4")).toBe(true);
    expect(priceShownIn(34_999, "₹23,999")).toBe(false);
    expect(priceShownIn(34_999, "")).toBe(false);
  });

  it("shows no price the page gave no currency for, and none for a hotel", () => {
    expect(
      linkCardOf({ ...station, price: { amount: 19_999 } })?.chips.map(
        ({ kind }) => kind
      )
    ).toEqual(["rating"]);
    expect(
      linkCardOf({ ...station, kind: "hotel", name: "Kai Palace" })?.chips.map(
        ({ kind }) => kind
      )
    ).toEqual(["rating"]);
  });

  it("takes a rating from the page's words only for a product with none in its markup", () => {
    const text =
      "Training Station 900\n4.6 out of 5 stars\n1,204 ratings\nAdd to cart";
    expect(
      linkCardOf(
        { ...station, rating: undefined, reviews: undefined },
        { pageText: text }
      )?.chips
    ).toContainEqual({ kind: "rating", text: "4.6", count: "(1,204)" });
    expect(
      linkCardOf(
        {
          ...station,
          kind: "hotel",
          name: "Kai",
          rating: undefined,
          reviews: undefined,
        },
        { pageText: text }
      )?.chips
    ).toEqual([]);
  });

  it("chips a delivery line as written, and never one with a condition or a postcode", () => {
    expect(
      deliveryShownIn("Price\nFree delivery by Tue, 12 Nov\nReturns")
    ).toBe("Free delivery by Tue, 12 Nov");
    expect(deliveryShownIn("Ships in 2-3 days")).toBe("Ships in 2-3 days");
    expect(deliveryShownIn("Get it by Friday")).toBeUndefined();
    expect(
      deliveryShownIn("Free delivery on orders above ₹999")
    ).toBeUndefined();
    expect(deliveryShownIn("Free shipping over $50*")).toBeUndefined();
    expect(deliveryShownIn("Delivery by 12 Nov to 560034")).toBeUndefined();
    expect(deliveryShownIn("Delivery")).toBeUndefined();
    expect(deliveryShownIn(undefined)).toBeUndefined();
    const card = linkCardOf(station, {
      pageText: "Free delivery by Tue, 12 Nov",
    });
    expect(card?.chips.at(-1)).toEqual({
      kind: "delivery",
      text: "Free delivery by Tue, 12 Nov",
    });
  });

  it("says out of stock where the page does and no delivery line is shown", () => {
    expect(linkCardOf({ ...station, inStock: false })?.chips.at(-1)).toEqual({
      kind: "stock",
      text: "Out of stock",
    });
  });

  it("is no card for a page that names no thing", () => {
    expect(linkCardOf({ ...station, name: undefined })).toBeUndefined();
  });

  it("leaves anyone's details off it, as every card does", () => {
    const card = linkCardOf({
      ...station,
      name: "Order for priya@example.com",
    });
    expect(card).toBeUndefined();
  });
});

describe("the card's page", () => {
  it("escapes every word, and the photo and icon go in only as bytes we encoded", () => {
    const hostile = linkCardOf({
      ...station,
      name: `"><script>fetch('//evil')</script><img src=x onerror=alert(1)>`,
      url: "https://shop.example/p/1",
    });
    expect(hostile).toBeDefined();
    const html =
      linkCardHtml(
        hostile ?? { title: "", domain: "", chips: [] },
        { ...look, favicon: "https://evil.example/favicon.png" },
        mark
      ) ?? "";
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<img src=x");
    // The words are still there, as words: inside the title, with no tag of their own.
    expect(html).toMatch(/<h1>[^<]*script[^<]*<\/h1>/u);
    expect(html).not.toContain("evil.example");
    // No icon of ours, so the site's first letter stands in.
    expect(html).toContain('<span class="favicon letter">S</span>');
    expect(html).toContain(`content="default-src 'none'; img-src data:;`);
    expect(
      linkCardHtml(hostile ?? { title: "", domain: "", chips: [] }, {
        ...look,
        photo: "https://evil.example/photo.jpg",
      })
    ).toBeUndefined();
  });

  it("writes only our palette's colours into its stylesheet", () => {
    const html =
      linkCardHtml(
        linkCardOf(station) ?? { title: "", domain: "", chips: [] },
        {
          ...look,
          tone: { ...neutralTone(), band: "red;}body{background:url(//x)" },
        }
      ) ?? "";
    expect(html).not.toContain("url(//x)");
    expect(html).toContain(`--ink:${neutralTone().ink}`);
    expect(html).not.toContain("--band:");
  });

  it("carries the site's icon, chips and our mark", () => {
    const html =
      linkCardHtml(
        linkCardOf(station) ?? { title: "", domain: "", chips: [] },
        look,
        mark
      ) ?? "";
    expect(html).toContain(
      `<span class="favicon"><img alt="" src="${favicon}">`
    );
    expect(html).toContain('<span class="chip price">₹19,999</span>');
    expect(html).toContain('<span class="count">(512)</span>');
    expect(html).toContain(
      '<div class="brand"><i></i><span>Made by <b>Zephyr</b>, an AI agent</span></div>'
    );
    // The link is a button or a bare link beside the card, never words in it.
    expect(html).not.toContain("https://www.decathlon.in");
  });

  it("fills its plate with a photo that fits, and shows a tall one whole, its bars its own edges", () => {
    const card = linkCardOf(station) ?? { title: "", domain: "", chips: [] };
    expect(linkCardHtml(card, look)).toContain('<div class="plate fill">');
    const edges = {
      left: ["#d1b9a2", "#e3d4c2"],
      right: ["#dbc6b1", "#e1d2c0"],
      top: ["#d9c8b5"],
      bottom: ["#eadfd2"],
    };
    expect(
      linkCardHtml(card, {
        ...look,
        photoWidth: 600,
        photoHeight: 1400,
        tone: { ...look.tone, edges },
      })
    ).toContain(
      '<div class="plate whole" style="background:linear-gradient(to bottom,#d1b9a2,#e3d4c2) left/50% 100% no-repeat,linear-gradient(to bottom,#dbc6b1,#e1d2c0) right/50% 100% no-repeat">'
    );
    // A wide one shown whole has its bars above and below; a colour we did not write goes nowhere.
    const wide = linkCardHtml(card, {
      ...look,
      photoWidth: 1400,
      photoHeight: 600,
      tone: { ...look.tone, plain: true, edges: { ...edges, bottom: ["red"] } },
    });
    expect(wide).toContain('<div class="plate whole">');
    expect(wide).not.toContain("red");
  });
});
