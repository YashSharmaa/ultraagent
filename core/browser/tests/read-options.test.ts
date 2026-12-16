import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  amountOf,
  checkReadOptions,
  clockOf,
  cutAtWord,
  readOptionAddedFields,
  readOptionSchemaWith,
  shownLimit,
  deliveryLineOf,
  minutesOf,
  ratingOf,
  stopsOf,
  linkRefsOf,
  rowLinkOf,
  sameName,
  withoutRepeats,
} from "../read-options";
import type { ReadOption, ReadPage } from "../read-options";

/** The fields past this module's own, described as a caller describes them with the registry's words. */
const readOptionSchema = readOptionSchemaWith({
  priceBasis: readOptionAddedFields.priceBasis.describe(
    "What the price is for."
  ),
  endsOn: readOptionAddedFields.endsOn.describe("The date it ends."),
});

const results: ReadPage = {
  id: "e1",
  url: "https://www.google.com/travel/flights/search?tfs=abc",
  text: "Delhi to Sydney\nTop departing flights\n9:40 PM – 9:55 PM+1\nQantas\n13 hr 45 min\nDEL–SYD\n1 stop\n₹62,410\n10:25 AM – 6:40 AM+1\nAir India\n15 hr 45 min\nNonstop\n₹71,903 round trip",
};
const pages = new Map([[results.id, results]]);

const qantas: ReadOption = {
  evidence_id: "e1",
  title: "Qantas",
  price_shown: "₹62,410",
  currency: "INR",
  departs_shown: "9:40 PM",
  arrives_shown: "9:55 PM",
  departs_on: "2026-12-05",
  duration_shown: "13 hr 45 min",
  stops_shown: "1 stop",
};

describe("reading what a page writes", () => {
  it("reads one price as written, in minor units", () => {
    expect(amountOf("₹62,410", "INR")).toBe(6_241_000);
    expect(amountOf("A$1,204.50", "AUD")).toBe(120_450);
    expect(amountOf("1.204,50 €", "EUR")).toBe(120_450);
    expect(amountOf("¥98,000", "JPY")).toBe(98_000);
    expect(amountOf("from ₹40,000 to ₹60,000", "INR")).toBeUndefined();
    expect(amountOf("free", "INR")).toBeUndefined();
  });

  it("reads durations, stops and times", () => {
    expect(minutesOf("13 hr 45 min")).toBe(825);
    expect(minutesOf("13h 05m")).toBe(785);
    expect(minutesOf("soon")).toBeUndefined();
    expect(stopsOf("Nonstop")).toBe(0);
    expect(stopsOf("2 stops")).toBe(2);
    expect(stopsOf("a while")).toBeUndefined();
    expect(clockOf("9:40 PM")).toBe("21:40");
    expect(clockOf("12:05 am")).toBe("00:05");
    expect(clockOf("06:10")).toBe("06:10");
  });
});

describe("options the browser read", () => {
  it("keeps what the page shows, with the page as the link", () => {
    const { offers, dropped } = checkReadOptions("flight", [qantas], pages);
    expect(dropped).toEqual([]);
    expect(offers).toEqual([
      expect.objectContaining({
        title: "Qantas",
        price: { amountMinor: 6_241_000, currency: "INR" },
        startsAt: "2026-12-05T21:40",
        durationMinutes: 825,
        stops: 1,
        link: results.url,
        supplier: "Qantas",
        completion: "link",
      }),
    ]);
  });

  it("drops a field the page does not show, and an option whose name or price it does not", () => {
    const { offers, dropped } = checkReadOptions(
      "flight",
      [
        { ...qantas, duration_shown: "11 hr", stops_shown: "Nonstop" },
        { ...qantas, price_shown: "₹52,410" },
        { ...qantas, title: "Emirates" },
        { ...qantas, evidence_id: "e9" },
        // The next row's price, with this row's name.
        { ...qantas, price_shown: "₹71,903" },
      ],
      pages
    );
    expect(offers).toHaveLength(1);
    expect(offers[0]?.durationMinutes).toBeUndefined();
    expect(offers[0]?.stops).toBeUndefined();
    expect(dropped.map(({ number }) => number)).toEqual([2, 3, 4, 5]);
  });

  it("takes six at most", () => {
    const { offers } = checkReadOptions(
      "flight",
      Array.from({ length: 8 }, () => qantas),
      pages
    );
    expect(offers).toHaveLength(6);
  });
});

describe("products read off a store's pages (decision SC1)", () => {
  const product: ReadPage = {
    id: "e9",
    url: "https://www.firstcry.example/cradleworks-cuddle-up-cot/123",
    text: "Home > Baby Gear > Cots\nCradleworks Cuddle Up Wooden Cot - Natural\n4.4 out of 5 (1,234 ratings)\nMRP ₹19,999\n₹12,999\nInclusive of all taxes\nIn stock\nDelivery by Tue, 12 Nov\nDeliver to Bengaluru 560034\nProduct details: solid pine, three heights, fits a 52 x 104 cm mattress, for 0 to 3 years.",
  };
  const listing: ReadPage = {
    id: "e10",
    url: "https://www.amazon.example/s?k=baby+cot",
    text: "Nestlo Comfy Baby Crib\n4.1 out of 5 stars 812\n₹8,999\nGet it by Thursday\nBub Hub Wooden Cradle\n3.9 out of 5 stars 95\n₹14,500",
  };
  const storePages = new Map([
    [product.id, product],
    [listing.id, listing],
  ]);

  it("reads a store's prices however it spaces them, a one-digit decimal included", () => {
    expect(amountOf("9356.4", "INR")).toBe(935_640);
    expect(amountOf("₹ 7,298", "INR")).toBe(729_800);
    const spaced: ReadPage = {
      id: "e11",
      url: "https://cradleworks-store.example/collections/baby-cots",
      text: "Peek N Play Bliss Baby Cot\nRegular price ₹ 7,298\nAdd to Cart\nBabyhug Visby Wooden Cot\nRs. 9,356.4",
    };
    const { offers } = checkReadOptions(
      "product",
      [
        {
          evidence_id: "e11",
          title: "Peek N Play Bliss Baby Cot",
          price_shown: "₹7,298",
          currency: "INR",
        },
        {
          evidence_id: "e11",
          title: "Babyhug Visby Wooden Cot",
          price_shown: "Rs.9,356.4",
          currency: "INR",
        },
      ],
      new Map([[spaced.id, spaced]])
    );
    expect(offers.map(({ price }) => price?.amountMinor)).toEqual([
      729_800, 935_640,
    ]);
  });

  it("drops a price whose own mark names another currency than the one claimed (cold audit 101)", () => {
    const { offers, dropped } = checkReadOptions(
      "flight",
      [{ ...qantas, currency: "USD" }],
      pages
    );
    expect(offers).toEqual([]);
    expect(dropped[0]?.why).toMatch(/currency/u);
    // A bare dollar is a dollar currency's, so it stands for Australian dollars.
    const dollars: ReadPage = {
      id: "e12",
      url: "https://flights.example/syd-mel",
      text: "Qantas\n$212",
    };
    expect(
      checkReadOptions(
        "flight",
        [
          {
            evidence_id: "e12",
            title: "Qantas",
            price_shown: "$212",
            currency: "AUD",
          },
        ],
        new Map([[dollars.id, dollars]])
      ).offers
    ).toHaveLength(1);
  });

  it("reads a rating as written, out of five, with its count", () => {
    expect(ratingOf("4.4 out of 5 (1,234 ratings)")).toEqual({
      rating: 4.4,
      reviews: 1234,
    });
    expect(ratingOf("4.3★ (2.1k)")).toEqual({ rating: 4.3, reviews: 2100 });
    expect(ratingOf("8.6/10")).toEqual({ rating: 4.3, reviews: undefined });
    expect(ratingOf("4.1 out of 5 stars")).toEqual({
      rating: 4.1,
      reviews: undefined,
    });
    expect(ratingOf("no ratings yet")).toBeUndefined();
    expect(ratingOf("6 out of 5")).toBeUndefined();
  });

  it("keeps a delivery line, and never one that names where it goes", () => {
    expect(deliveryLineOf("Delivery by Tue, 12 Nov")).toBe(
      "Delivery by Tue, 12 Nov"
    );
    expect(deliveryLineOf("Deliver to Bengaluru 560034")).toBeUndefined();
    expect(deliveryLineOf("Delivering to Priya, Bengaluru")).toBeUndefined();
  });

  it("keeps the name, price, rating and delivery the product's page shows, sold by its store", () => {
    const { offers, dropped } = checkReadOptions(
      "product",
      [
        {
          evidence_id: "e9",
          title: "Cradleworks Cuddle Up Wooden Cot",
          price_shown: "₹12,999",
          currency: "INR",
          rating_shown: "4.4 out of 5 (1,234 ratings)",
          delivery_shown: "Delivery by Tue, 12 Nov",
        },
      ],
      storePages
    );
    expect(dropped).toEqual([]);
    expect(offers).toEqual([
      expect.objectContaining({
        vertical: "product",
        title: "Cradleworks Cuddle Up Wooden Cot",
        supplier: "firstcry.example",
        price: { amountMinor: 1_299_900, currency: "INR" },
        rating: 4.4,
        reviews: 1234,
        delivery: "Delivery by Tue, 12 Nov",
        link: product.url,
      }),
    ]);
  });

  it("keeps a listing's products row by row, and leaves off what the row does not show", () => {
    const { offers } = checkReadOptions(
      "product",
      [
        {
          evidence_id: "e10",
          title: "Nestlo Comfy Baby Crib",
          price_shown: "₹8,999",
          currency: "INR",
          rating_shown: "4.1 out of 5 stars",
        },
        {
          evidence_id: "e10",
          title: "Bub Hub Wooden Cradle",
          price_shown: "₹14,500",
          currency: "INR",
          // The page shows this rating for the crib above, not for the cradle.
          rating_shown: "4.1 out of 5 stars",
          // A delivery line the page never wrote is left off.
          delivery_shown: "Free delivery tomorrow",
        },
      ],
      storePages
    );
    expect(
      offers.map(({ rating, delivery }) => ({ rating, delivery }))
    ).toEqual([
      { rating: 4.1, delivery: undefined },
      { rating: undefined, delivery: undefined },
    ]);
  });

  it("drops a product whose price the page does not show beside its name", () => {
    const { offers, dropped } = checkReadOptions(
      "product",
      [
        {
          evidence_id: "e9",
          title: "Cradleworks Cuddle Up Wooden Cot",
          price_shown: "₹11,499",
          currency: "INR",
        },
      ],
      storePages
    );
    expect(offers).toEqual([]);
    expect(dropped).toEqual([
      { number: 1, why: "the page does not show that price beside that name" },
    ]);
  });
});

/** A link on valisetta's front page, as `target` reads one. */
const target = (name: string, goesTo: string, nearText?: string) => ({
  role: "link",
  name,
  origin: "https://valisetta.example",
  path: "/",
  goesTo,
  nearText,
});

// Decision BR7: valisetta's search overlay gave every option its front page as the link.
describe("each option's own link, from the listing it was read on (BR7)", () => {
  const listing = "https://valisetta.example/";

  it("reads the refs of links among find_text's matches", () => {
    expect(
      linkRefsOf([
        '[e12]<a>Cabin Pro (in "Cabin Pro ₹14,999")',
        "[e13]<button>Cabin Pro",
        "[f2:e4]<a>Cabin Pro",
      ])
    ).toEqual(["e12", "f2:e4"]);
  });

  it("takes the link by the option's name that opens its page, the one priced beside it first", () => {
    expect(
      rowLinkOf({
        pageUrl: listing,
        title: "Cabin Pro",
        priceShown: "₹14,999",
        targets: [
          target("Cabin Pro", "/collections/cabin"),
          target(
            "Cabin Pro",
            "/products/cabin-pro?variant=4471",
            "Cabin Pro Forest Sunray ₹14,999"
          ),
        ],
      })
    ).toBe("https://valisetta.example/products/cabin-pro?variant=4471");
  });

  it("keeps the page's own when no link opens the option, or one would add it to a cart", () => {
    const none = (targets: ReturnType<typeof target>[]) =>
      rowLinkOf({
        pageUrl: listing,
        title: "Cabin Pro",
        priceShown: "₹14,999",
        targets,
      });
    expect(none([])).toBeUndefined();
    expect(
      none([target("Add to cart", "/cart/add?id=4471", "Cabin Pro")])
    ).toBe(undefined);
    // Another site, the page itself, or a link that names something else.
    expect(
      none([
        { ...target("Cabin Pro", "/p/1"), origin: "https://elsewhere.example" },
        target("Cabin Pro", "/"),
        target("Backpacks", "/collections/backpacks"),
      ])
    ).toBeUndefined();
  });
});

describe("a store's long product name (cot3, 2026-11-19, decision BOD6)", () => {
  // The shape that failed live: one Amazon option whose name ran past 160 characters, so the whole
  // report_options call failed type validation and no card was made. A long name is cut at a word
  // to the stated limit and kept; it never refuses the call.
  const name =
    "Lullby Electric Swing Cradle for New Born Baby | Automatic Cradle for Babies with 5 Adjustable Swings Speed & Safety Belt | Remote Control, Music & Mosquito Net | Swing Cradle for 0-12 Months (Grey)";
  const page: ReadPage = {
    id: "e9",
    url: "https://www.amazon.in/dp/B0TEST0001",
    text: `${name}\n4.1 out of 5 stars (212 ratings)\n₹6,799.00\nFREE delivery Tuesday, 25 November on orders dispatched by Amazon over ₹499. Order within 3 hrs 20 mins to get it by then, with the details and the returns policy shown at checkout.`,
  };
  const option = {
    evidence_id: "e9",
    title: name,
    price_shown: "₹6,799.00",
    currency: "INR",
    supplier: "Amazon.in",
    delivery_shown: "In stock",
  };

  it("parses, with the name cut at a word to the limit, and the option is kept", () => {
    expect(name.length).toBeGreaterThan(shownLimit);
    const read = readOptionSchema.safeParse(option);
    expect(read.success).toBe(true);
    if (!read.success) return;
    const title = read.data.title;
    expect(title.length).toBeLessThanOrEqual(shownLimit);
    expect(name.startsWith(title)).toBe(true);
    // At a word: what follows the cut in the whole name is a space, and no separator is left over.
    expect(name.charAt(title.length)).toBe(" ");
    expect(title).not.toMatch(/[\s|,&-]$/u);
    const { offers, dropped } = checkReadOptions(
      "product",
      [read.data],
      new Map([[page.id, page]])
    );
    expect(dropped).toEqual([]);
    expect(offers).toHaveLength(1);
    // The page shows the whole name beside the price, so the card keeps how it ends (BOG1).
    const shownTitle = offers[0]?.title ?? "";
    expect(shownTitle.length).toBeLessThanOrEqual(shownLimit);
    expect(shownTitle.startsWith(title.slice(0, 60))).toBe(true);
    expect(shownTitle).toContain(" … ");
    expect(shownTitle.endsWith("0-12 Months (Grey)")).toBe(true);
    expect(shownTitle).not.toContain("… |");
    expect(offers[0]?.price?.amountMinor).toBe(679_900);
  });

  it("states the limit to the model, and no length of a page's words refuses the call", () => {
    const { properties } = z
      .looseObject({
        properties: z.record(
          z.string(),
          z.looseObject({
            description: z.string().optional(),
            maxLength: z.number().optional(),
          })
        ),
      })
      .parse(z.toJSONSchema(readOptionSchema, { io: "input" }));
    expect(properties.title?.description).toContain(String(shownLimit));
    // Only our own reading's id has a length rule: every field copied from a page is cut, not refused.
    expect(
      Object.entries(properties)
        .filter(([, field]) => field.maxLength !== undefined)
        .map(([key]) => key)
    ).toEqual(["evidence_id"]);
  });

  it("takes a long line the page writes without refusing the call, and leaves it out whole (BOG1)", () => {
    const line =
      "FREE delivery Tuesday, 25 November on orders dispatched by Amazon over ₹499. Order within 3 hrs 20 mins to get it by then, with the details and the returns policy shown at checkout.";
    expect(line.length).toBeGreaterThan(shownLimit);
    const read = readOptionSchema.safeParse({
      ...option,
      delivery_shown: line,
    });
    expect(read.success).toBe(true);
    if (!read.success) return;
    // Never a cut of it, which could hide how it ends.
    expect(read.data.delivery_shown).toBeUndefined();
    const within = readOptionSchema.safeParse({
      ...option,
      delivery_shown: "FREE delivery Tuesday, 25 November",
    });
    expect(within.success && within.data.delivery_shown).toBe(
      "FREE delivery Tuesday, 25 November"
    );
  });

  it("drops an option whose price is longer than a price is written, and keeps the rest", () => {
    const read = z
      .array(readOptionSchema)
      .safeParse([
        { ...option, price_shown: `₹6,799.00 ${"with offers ".repeat(20)}` },
        option,
      ]);
    expect(read.success).toBe(true);
    if (!read.success) return;
    const { offers, dropped } = checkReadOptions(
      "product",
      read.data,
      new Map([[page.id, page]])
    );
    expect(dropped.map(({ number }) => number)).toEqual([1]);
    expect(offers).toHaveLength(1);
  });

  it("cuts a name with no space in reach at the limit itself", () => {
    expect(cutAtWord("x".repeat(400), shownLimit)).toBe("x".repeat(shownLimit));
    expect(cutAtWord("Cabin Pro", shownLimit)).toBe("Cabin Pro");
  });
});

/** One product option on reading e9, by its name and price as the model reported them. */
const option = (title: string, price: string) => ({
  evidence_id: "e9",
  title,
  price_shown: price,
  currency: "INR",
});

describe("what a cut name and an empty field do (decision BOV8)", () => {
  const base =
    "Lullby Electric Swing Cradle for New Born Baby | Automatic Cradle for Babies with 5 Adjustable Swings Speed & Safety Belt | Remote Control, Music & Mosquito Net | Swing Cradle for 0-12 Months";
  const grey = `${base} (Grey)`;
  const pink = `${base} (Pink)`;
  const delivery =
    "FREE delivery Tuesday, 25 November on orders dispatched by Amazon over ₹499.";
  const page: ReadPage = {
    id: "e9",
    url: "https://www.amazon.in/dp/B0TEST0001",
    text: `${grey}\n₹6,799.00\n${delivery}\n${pink}\n₹8,299.00\n${delivery}`,
  };
  const checked = (options: readonly Record<string, string>[]) => {
    const read = z.array(readOptionSchema).safeParse(options);
    expect(read.success).toBe(true);
    if (!read.success) throw new Error("unparsed");
    return checkReadOptions("product", read.data, new Map([[page.id, page]]));
  };

  it("never cuts through a character: a name of emoji with no space is cut whole characters only", () => {
    const name = `a${"\u{1f476}".repeat(100)}`;
    const cut = cutAtWord(name, shownLimit);
    expect(cut.length).toBeLessThanOrEqual(shownLimit);
    expect(cut.isWellFormed()).toBe(true);
    expect(name.startsWith(cut)).toBe(true);
  });

  it("never cuts between the parts of one emoji a person sees as one: a family stays whole (BOV13)", () => {
    const family = "\u{1f468}\u200d\u{1f469}\u200d\u{1f467}";
    const name = `a${family.repeat(40)}`;
    const cut = cutAtWord(name, shownLimit);
    expect(cut.length).toBeLessThanOrEqual(shownLimit);
    expect(name.startsWith(cut)).toBe(true);
    // What is left after the "a" is whole families only.
    expect(cut.slice(1).replaceAll(family, "")).toBe("");
    expect(cut.length).toBeGreaterThan(shownLimit - family.length);
  });

  it("two variants the cut makes one name are told apart by the end the page shows beside each price", () => {
    const { offers, dropped } = checked([
      option(grey, "₹6,799.00"),
      option(pink, "₹8,299.00"),
    ]);
    expect(dropped).toEqual([]);
    expect(offers.map(({ title }) => title.endsWith("(Grey)"))).toEqual([
      true,
      false,
    ]);
    expect(offers[1]?.title.endsWith("(Pink)")).toBe(true);
    expect(offers.every(({ title }) => title.length <= shownLimit)).toBe(true);
  });

  it("a name paired with another variant's price never shows the variant it does not have", () => {
    const { offers } = checked([
      option(grey, "₹6,799.00"),
      option(pink, "₹6,799.00"),
    ]);
    // The page shows Pink's whole name beside no ₹6,799: that option keeps the cut name alone.
    expect(offers.some(({ title }) => title.includes("Pink"))).toBe(false);
  });

  it("an empty or blank name drops only that option, and the rest of the call stands", () => {
    const { offers, dropped } = checked([
      option("", "₹6,799.00"),
      option("   ", "₹6,799.00"),
      option(grey, "₹6,799.00"),
    ]);
    expect(dropped.map(({ number }) => number)).toEqual([1, 2]);
    expect(offers).toHaveLength(1);
  });

  it("an empty price drops only that option", () => {
    const { offers, dropped } = checked([
      option(grey, ""),
      option(grey, "₹6,799.00"),
    ]);
    expect(dropped.map(({ number }) => number)).toEqual([1]);
    expect(offers).toHaveLength(1);
  });

  it("an empty supplier or line reads as not given, never refusing the call", () => {
    const { offers } = checked([
      { ...option(grey, "₹6,799.00"), supplier: "", delivery_shown: " " },
    ]);
    expect(offers).toHaveLength(1);
    expect(offers[0]?.supplier).toBe("amazon.in");
  });

  it("a long price that the page does show beside the name is still dropped, as not one price (BOD6)", () => {
    const tail = `₹6,799.00 ${"M.R.P. and offers shown ".repeat(8)}`.trim();
    const longPage: ReadPage = { ...page, text: `${grey}\n${tail}\n` };
    const read = z.array(readOptionSchema).safeParse([option(grey, tail)]);
    expect(read.success).toBe(true);
    if (!read.success) return;
    expect(tail.length).toBeGreaterThan(shownLimit);
    const { dropped } = checkReadOptions(
      "product",
      read.data,
      new Map([[longPage.id, longPage]])
    );
    expect(dropped).toEqual([
      { number: 1, why: "that is not one price as a page writes it" },
    ]);
  });

  it("cuts at the last word, never through one, and takes off a separator the cut leaves", () => {
    // A hard cut at the limit lands inside "Swings" here.
    const name = `${"Cradle ".repeat(20)}Swings Speed | Safety Belt`;
    expect(name.charAt(shownLimit - 1)).not.toBe(" ");
    const cut = cutAtWord(name, shownLimit);
    expect(name.charAt(cut.length)).toBe(" ");
    const separated = `${"Cradle ".repeat(21).trimEnd()} | Safety Belt and more words`;
    expect(cutAtWord(separated, 150)).not.toMatch(/[\s|]$/u);
  });
});

describe("what a cut never hides (gate stage, cold verifier, decision BOG1)", () => {
  // A cut keeps how a field begins, so what a field says at its end could go unseen: a delivery
  // line ending in the PIN it is unavailable for, which `deliveryLineOf` drops when it reads the
  // whole line, or a product name ending in "(Renewed)".
  const renewed =
    "Apple iPhone 13 (128GB) - Midnight | 6.1-inch Super Retina XDR display | A15 Bionic chip | Advanced dual-camera system with Night mode and Cinematic mode in Dolby Vision (Renewed)";
  const unavailable =
    "Delivery by Tuesday, 25 November for orders placed before noon today, with free returns within seven days on most items sold by this store, currently unavailable for 560001";
  const page: ReadPage = {
    id: "e9",
    url: "https://www.amazon.in/dp/B0TEST0002",
    text: `${renewed}\n₹38,999.00\n${unavailable}`,
  };
  const checked = (options: readonly Record<string, string>[]) => {
    const read = z.array(readOptionSchema).safeParse(options);
    expect(read.success).toBe(true);
    if (!read.success) throw new Error("unparsed");
    return checkReadOptions("product", read.data, new Map([[page.id, page]]));
  };

  it("a line past the limit is left out whole, never shown cut, so its end is never hidden", () => {
    expect(unavailable.length).toBeGreaterThan(shownLimit);
    // Read whole, the line names a PIN and is not shown (the existing rule).
    expect(deliveryLineOf(unavailable)).toBeUndefined();
    const { offers } = checked([
      {
        ...option(renewed, "₹38,999.00"),
        delivery_shown: unavailable,
        supplier: `Sold by ${"a store with a very long name ".repeat(6)}`,
      },
    ]);
    expect(offers).toHaveLength(1);
    expect(offers[0]?.delivery).toBeUndefined();
    expect(offers[0]?.supplier).toBe("amazon.in");
  });

  it("a cut name keeps how it ends where the page shows it whole beside that price", () => {
    expect(renewed.length).toBeGreaterThan(shownLimit);
    const { offers } = checked([option(renewed, "₹38,999.00")]);
    expect(offers).toHaveLength(1);
    const title = offers[0]?.title ?? "";
    expect(title.length).toBeLessThanOrEqual(shownLimit);
    expect(title.endsWith("(Renewed)")).toBe(true);
    expect(title).toContain(" … ");
  });

  it("a cut name the page does not show whole beside that price is marked as cut", () => {
    const cutPage: ReadPage = {
      ...page,
      text: `${renewed}\n₹41,000.00\nOther sellers\n${renewed.slice(0, 170)}\n₹38,999.00`,
    };
    const read = z
      .array(readOptionSchema)
      .safeParse([option(renewed, "₹38,999.00")]);
    expect(read.success).toBe(true);
    if (!read.success) return;
    const { offers } = checkReadOptions(
      "product",
      read.data,
      new Map([[cutPage.id, cutPage]])
    );
    expect(offers).toHaveLength(1);
    const title = offers[0]?.title ?? "";
    expect(title.endsWith(" …")).toBe(true);
    expect(title.length).toBeLessThanOrEqual(shownLimit);
    expect(renewed.startsWith(title.slice(0, -2))).toBe(true);
  });

  it("a name within the limit is shown as the page writes it, unmarked", () => {
    const short: ReadPage = {
      ...page,
      text: "Cabin Pro 40L\n₹6,799.00",
    };
    const read = z
      .array(readOptionSchema)
      .safeParse([option("Cabin Pro 40L", "₹6,799.00")]);
    expect(read.success).toBe(true);
    if (!read.success) return;
    const { offers } = checkReadOptions(
      "product",
      read.data,
      new Map([[short.id, short]])
    );
    expect(offers[0]?.title).toBe("Cabin Pro 40L");
  });
});

describe("one name, exactly (CBK23)", () => {
  it("is equal once case, Unicode form, punctuation and spaces are set aside, and nothing less", () => {
    expect(sameName("Sony WH-1000XM5", "Sony WH1000XM5")).toBe(true);
    expect(sameName("SONY wh 1000 xm5", "Sony WH-1000XM5")).toBe(true);
    expect(sameName("Levi's 511", "Levis 511")).toBe(true);
    // Full width letters and a ligature are the same letters in NFKC; ß folds to ss.
    expect(sameName("ＩＰＨＯＮＥ 15", "iPhone 15")).toBe(true);
    expect(sameName("Oﬃce Loft", "Office Loft")).toBe(true);
    expect(sameName("STRASSE CAFÉ", "Straße Café")).toBe(true);
    expect(sameName("iPhone 15", "Apple iPhone 15 Pro Max")).toBe(false);
    expect(sameName("Apple iPhone 15 Pro Max", "iPhone 15")).toBe(false);
    expect(sameName("iPhone 15", "iPhone 15 Pro")).toBe(false);
    expect(sameName("iPhone 15+", "iPhone 15")).toBe(false);
    expect(sameName("Sony WH-1000XM5", "Sony WH-1000XM4")).toBe(false);
  });

  it("keeps accents and Devanagari vowel signs, in either Unicode form", () => {
    expect(sameName("Café Lumière", "Café Lumière")).toBe(true);
    expect(sameName("Cafe Lumiere", "Café Lumière")).toBe(false);
    expect(sameName("होटल सागर तट", "होटल सागर-तट।")).toBe(true);
    expect(sameName("होटल सागर तट", "होटल सागरी तट")).toBe(false);
    expect(sameName("होटल सागर", "होटल सागर तट")).toBe(false);
  });

  // Decision CBK26: a mark between two digits is part of the number, so a size or a fraction is
  // never another one; a hyphen between a letter and a digit still drops.
  it("keeps a mark between two digits, and a decimal point before one", () => {
    expect(sameName("Bottle 1.5L", "Bottle 15L")).toBe(false);
    expect(sameName("Pan 1/2 kg", "Pan 12 kg")).toBe(false);
    expect(sameName("Pan 1 / 2 kg", "Pan 12 kg")).toBe(false);
    expect(sameName("Atta 2,5 kg", "Atta 25 kg")).toBe(false);
    expect(sameName("Cup .5L", "Cup 5L")).toBe(false);
    expect(sameName("Bottle 1.5L", "BOTTLE 1.5 L")).toBe(true);
    expect(sameName("Pan 1 / 2 kg", "Pan 1/2 kg")).toBe(true);
    expect(sameName("Sony WH-1000XM5", "Sony WH1000XM5")).toBe(true);
    expect(sameName("Levi's 511", "Levis 511")).toBe(true);
  });

  it("is no one's name when nothing is left, or one side is missing", () => {
    expect(sameName("", "")).toBe(false);
    expect(sameName(" - ", "—")).toBe(false);
    expect(sameName(undefined, "iPhone 15")).toBe(false);
    expect(sameName("iPhone 15", undefined)).toBe(false);
  });
});

describe("a row's own link only by its exact name with its price, and no fallback (CBK23)", () => {
  const listing = "https://valisetta.example/";
  const linkOf = (targets: ReturnType<typeof target>[]) =>
    rowLinkOf({
      pageUrl: listing,
      title: "Cabin Pro",
      priceShown: "₹14,999",
      targets,
    });

  it("a near name gives none, priced or not", () => {
    expect(
      linkOf([
        target(
          "Cabin Pro Max",
          "/products/cabin-pro-max",
          "Cabin Pro Max ₹14,999"
        ),
        target("The Cabin Pro", "/products/the-cabin-pro", "₹14,999"),
        target("Cabin", "/products/cabin", "Cabin Pro ₹14,999"),
      ])
    ).toBeUndefined();
  });

  it("the name only in the box around a link gives none", () => {
    expect(
      linkOf([target("View", "/products/cabin-pro", "Cabin Pro ₹14,999")])
    ).toBeUndefined();
  });

  it("the exact name without the price beside it gives none: no first-link fallback", () => {
    expect(
      linkOf([
        target("Cabin Pro", "/products/cabin-pro", "Cabin Pro ₹12,999"),
        target("Cabin Pro", "/products/cabin-pro-2"),
      ])
    ).toBeUndefined();
  });

  // Decision CBK27: two different links with the exact name and the price are two variants the
  // code cannot tell apart, so neither is the row's; one link twice (its picture and its name) is
  // still that link.
  it("two different links with the exact name and its price give none; one link twice gives it", () => {
    expect(
      linkOf([
        target(
          "Cabin Pro",
          "/products/cabin-pro?variant=1",
          "Cabin Pro ₹14,999"
        ),
        target(
          "Cabin Pro",
          "/products/cabin-pro?variant=2",
          "Cabin Pro ₹14,999"
        ),
      ])
    ).toBeUndefined();
    expect(
      linkOf([
        target("Cabin Pro", "/products/cabin-pro", "Cabin Pro ₹14,999"),
        target("Cabin Pro", "/products/cabin-pro", "Cabin Pro ₹14,999"),
      ])
    ).toBe("https://valisetta.example/products/cabin-pro");
  });

  it("the exact name, written another way, with its price: that link", () => {
    expect(
      linkOf([
        target("Cabin Pro Max", "/products/cabin-pro-max", "₹14,999"),
        target("CABIN-PRO", "/products/cabin-pro", "Cabin-Pro ₹14,999"),
      ])
    ).toBe("https://valisetta.example/products/cabin-pro");
  });
});

describe("the same row read twice (C3)", () => {
  it("draws two identical rows once, the first kept, and two that differ in anything both", () => {
    // The acceptance run's card listed the same Air India nonstop at $547 twice (28).
    const twice = new Map([
      [
        "e1",
        {
          ...results,
          text: `${results.text}\n1:30 AM – 7:45 PM+1\nAir India\n13 hr 45 min\nNonstop\n$547`,
        },
      ],
    ]);
    const airIndia: ReadOption = {
      evidence_id: "e1",
      title: "Air India",
      price_shown: "$547",
      currency: "USD",
      departs_shown: "1:30 AM",
      arrives_shown: "7:45 PM",
      departs_on: "2026-12-25",
      stops_shown: "Nonstop",
    };
    const read = checkReadOptions(
      "flight",
      [qantas, airIndia, airIndia],
      twice
    );
    expect(read.offers).toHaveLength(3);
    const once = withoutRepeats(read.offers);
    expect(once.map((offer) => offer.title)).toEqual(["Qantas", "Air India"]);
    expect(once[1]?.id).toBe(read.offers[1]?.id);
    // A row that differs in any one thing it shows is a row of its own.
    const [first, second, third] = read.offers;
    if (!first || !second || !third) throw new Error("three rows were read");
    expect(
      withoutRepeats([first, second, { ...third, id: "e1:9", stops: 1 }])
    ).toHaveLength(3);
  });
});

describe("what each price is for, checked on the page (SXS2-P3b-2)", () => {
  const listing: ReadPage = {
    id: "e9",
    url: "https://tables.example/bengaluru/indiranagar",
    text: "Indiranagar dinner\nRangi Rangi - Indiranagar\nBurmese, vegetarian\n₹2,000 for two\nThe Plump Dumpling\nAsian\n₹2,500 for two",
  };
  const stays: ReadPage = {
    id: "e10",
    url: "https://stays.example/north-goa?in=2026-12-18&out=2026-12-21",
    text: "North Goa stays, 18 to 21 December\nLa Baga Beach Hotel\nBaga\n₹5,040 per night, taxes extra\nLotus Sutra\nCalangute\n₹4,483",
  };

  it("keeps a basis every piece of which the page writes, and a for-two price is never a head's (18)", () => {
    const read = checkReadOptions(
      "table",
      [
        {
          evidence_id: "e9",
          title: "Rangi Rangi - Indiranagar",
          price_shown: "₹2,000",
          currency: "INR",
          price_basis_shown: "for two",
        },
        {
          evidence_id: "e9",
          title: "The Plump Dumpling",
          price_shown: "₹2,500",
          currency: "INR",
          // The page never says a head's price: the basis goes, and the option stays.
          price_basis_shown: "per person",
        },
      ],
      new Map([[listing.id, listing]])
    );
    expect(read.offers.map(({ title }) => title)).toEqual([
      "Rangi Rangi - Indiranagar",
      "The Plump Dumpling",
    ]);
    expect(read.offers[0]?.priceBasis).toMatchObject({
      shown: "for two",
      people: 2,
    });
    expect(read.offers[1]?.priceBasis).toBeUndefined();
  });

  it("reads what a row's price is for and a stay's last day from the search (19)", () => {
    const read = checkReadOptions(
      "stay",
      [
        {
          evidence_id: "e10",
          title: "La Baga Beach Hotel",
          price_shown: "₹5,040",
          currency: "INR",
          departs_on: "2026-12-18",
          ends_on: "2026-12-21",
          price_basis_shown: "per night, taxes extra",
        },
        {
          evidence_id: "e10",
          title: "Lotus Sutra",
          price_shown: "₹4,483",
          currency: "INR",
          departs_on: "2026-12-18",
          // A last day before the first is no stay's.
          ends_on: "2026-12-17",
        },
      ],
      new Map([[stays.id, stays]])
    );
    expect(read.offers[0]).toMatchObject({
      startsAt: "2026-12-18",
      endsAt: "2026-12-21",
      priceBasis: { per: "night", taxes: "excluded" },
    });
    expect(read.offers[1]?.endsAt).toBeUndefined();
    expect(read.offers[1]?.priceBasis).toBeUndefined();
  });

  it("states the basis's words to the model as the caller handed them in", () => {
    const { properties } = z
      .looseObject({
        properties: z.record(
          z.string(),
          z.looseObject({ description: z.string().optional() })
        ),
      })
      .parse(z.toJSONSchema(readOptionSchema, { io: "input" }));
    expect(properties.price_basis_shown?.description).toBe(
      "What the price is for."
    );
    expect(properties.ends_on?.description).toBe("The date it ends.");
    // After the fields this module words itself, in their order.
    expect(Object.keys(properties).slice(-2)).toEqual([
      "price_basis_shown",
      "ends_on",
    ]);
  });
});

/** An option as the model read it off the one page `readOne` reads: in rupees, on that page. */
function onThePage(
  read: Omit<ReadOption, "evidence_id" | "currency">
): ReadOption {
  return Object.assign({ evidence_id: "e11", currency: "INR" }, read);
}

/** What the first option's price is for, read off one page beside the others read there. */
function readOne(
  text: string,
  first: Omit<ReadOption, "evidence_id" | "currency">,
  vertical: Parameters<typeof checkReadOptions>[0] = "table",
  others: readonly Omit<ReadOption, "evidence_id" | "currency">[] = []
) {
  return checkReadOptions(
    vertical,
    [first, ...others].map((read) => onThePage(read)),
    new Map([["e11", { id: "e11", url: "https://fares.example/a", text }]])
  ).offers[0]?.priceBasis;
}

describe("what a price is for, read from its own row and nowhere else (the step's cold checks)", () => {
  it("never finds a basis inside another word: 'pp' in an app's name is no price per person", () => {
    expect(
      readOne(
        "Get the app for deals\nIndiGo 15:30 nonstop ₹9,588",
        {
          title: "IndiGo",
          price_shown: "₹9,588",
          price_basis_shown: "pp",
        },
        "flight"
      )
    ).toBeUndefined();
    expect(
      readOne(
        "IndiGo 15:30 nonstop ₹9,588 pp",
        {
          title: "IndiGo",
          price_shown: "₹9,588",
          price_basis_shown: "pp",
        },
        "flight"
      )
    ).toMatchObject({ per: "person" });
  });

  it("never takes a heading's words, a filter's or another row's as this price's", () => {
    // A heading above a row whose own price is a head's.
    expect(
      readOne(
        "Dinner for two in Indiranagar\nTavo\nBrewpub\n₹2,000 per person",
        {
          title: "Tavo",
          price_shown: "₹2,000",
          price_basis_shown: "for two",
        }
      )
    ).toBeUndefined();
    // A filter's label, and the next row's basis, beside a price for a whole stay.
    const page =
      "Sort by price per night\nLa Baga Beach Hotel ₹15,120 for 3 nights\nLotus Sutra per night ₹4,483";
    expect(
      readOne(
        page,
        {
          title: "La Baga Beach Hotel",
          price_shown: "₹15,120",
          price_basis_shown: "per night",
        },
        "stay",
        [{ title: "Lotus Sutra", price_shown: "₹4,483" }]
      )
    ).toBeUndefined();
    expect(
      readOne(
        page,
        {
          title: "La Baga Beach Hotel",
          price_shown: "₹15,120",
          price_basis_shown: "for 3 nights",
        },
        "stay",
        [{ title: "Lotus Sutra", price_shown: "₹4,483" }]
      )
    ).toMatchObject({ nights: 3 });
    // A note on every price, above the rows, is no row's own: the basis is not kept.
    expect(
      readOne(
        "Prices are per night, taxes extra\nLa Baga Beach Hotel\nBaga\n₹5,040",
        {
          title: "La Baga Beach Hotel",
          price_shown: "₹5,040",
          price_basis_shown: "per night, taxes extra",
        },
        "stay"
      )
    ).toBeUndefined();
  });

  it("keeps a note just under the price, with no other price between", () => {
    expect(
      readOne(
        "La Baga Beach Hotel\n₹5,040 per night\n+ ₹605 taxes & fees\nLotus Sutra\n₹4,483",
        {
          title: "La Baga Beach Hotel",
          price_shown: "₹5,040",
          price_basis_shown: "per night, + ₹605 taxes & fees",
        },
        "stay",
        [{ title: "Lotus Sutra", price_shown: "₹4,483" }]
      )
    ).toMatchObject({ per: "night", taxes: "excluded" });
  });
});
