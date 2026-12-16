/**
 * A page once they asked to forget something it says (decision PR12): its words go wherever they
 * stand, a source, a link or a picture of something that named it goes whole, the rest stays, and
 * what is left reads back through the stored page's own schema. Made-up page and trip.
 */
import { describe, expect, it } from "vitest";
import { pageWithoutTerms } from "../forget";
import { storedPageSchema } from "../model";
import type { StoredPage } from "../model";
import { samplePage, tinyPng } from "@tests/fixtures/pages/sample";

const terms = ["Goa trip", "Goa"];

/** Its words, without its pictures' bytes, whose base64 can spell anything. */
function wordsOf(page: StoredPage | undefined) {
  return JSON.stringify(page).replaceAll(/data:image\/[^"]+/gu, "");
}

/** The sample page, with a section and a source that say it in passing. */
function inPassing(): StoredPage {
  const page = samplePage();
  return {
    ...page,
    hero: { uri: tinyPng, generated: true, caption: "A beach in Goa" },
    sections: [
      ...page.sections,
      {
        heading: "On the Goa trip",
        blocks: [
          { type: "text", text: "Ride it on the goa coast road in December." },
          {
            type: "cards",
            cards: [
              {
                title: "Coast road tours",
                why: "The best ride on the Goa trip.",
                picture: { uri: tinyPng, from: "tours.example" },
                facts: { link: "https://tours.example/coast", store: "Tours" },
              },
              {
                title: "Helmet hire",
                picture: { uri: tinyPng, from: "helmets.example" },
                facts: { link: "https://helmets.example/hire" },
              },
            ],
          },
          {
            type: "image",
            caption: "Baga beach, Goa",
            picture: { uri: tinyPng, from: "photos.example" },
          },
        ],
      },
    ],
    sources: [
      ...page.sources,
      { title: "Goa coast road", url: "https://roads.example/coast" },
      { url: "https://goa.example/rides" },
    ],
  };
}

describe("a page once they asked to forget something on it", () => {
  it("comes back the same where it never said it", () => {
    const page = samplePage();
    expect(pageWithoutTerms(page, terms)).toEqual(page);
    // Read back from its bytes, as a forget reads it: the same bytes, so nothing is written.
    const read = storedPageSchema.parse(JSON.parse(JSON.stringify(page)));
    expect(JSON.stringify(pageWithoutTerms(read, terms))).toBe(
      JSON.stringify(read)
    );
  });

  it("says it nowhere, and keeps the rest, reading back as a stored page", () => {
    const left = pageWithoutTerms(inPassing(), terms);
    expect(left).toBeDefined();
    expect(storedPageSchema.safeParse(left).success).toBe(true);
    expect(wordsOf(left).toLowerCase()).not.toContain("goa");
    expect(left?.title).toBe(samplePage().title);
    expect(left?.sections.at(-1)?.heading).toBe("On the [forgotten]");
    expect(JSON.stringify(left)).toContain("Volta City");
    expect(JSON.stringify(left)).toContain("Helmet hire");
  });

  it("drops a source, a link and a picture of what named it, and nothing else's", () => {
    const left = pageWithoutTerms(inPassing(), terms);
    const blocks = left?.sections.at(-1)?.blocks ?? [];
    const cards = blocks.find((block) => block.type === "cards");
    expect(cards?.type === "cards" ? cards.cards[0] : undefined).toEqual({
      title: "Coast road tours",
      why: "The best ride on the [forgotten].",
      facts: { store: "Tours" },
    });
    expect(
      cards?.type === "cards" ? cards.cards[1]?.facts?.link : undefined
    ).toBe("https://helmets.example/hire");
    // The picture block was its picture of what they forgot, so it went with it.
    expect(blocks.map((block) => block.type)).toEqual(["text", "cards"]);
    expect(left?.hero).toBeUndefined();
    expect(left?.sources).toEqual(samplePage().sources);
  });

  it("comes back undefined where what is left no longer reads back, for the caller to end", () => {
    const page = { ...samplePage(), title: "Goa ".repeat(40).trim() };
    expect(storedPageSchema.safeParse(page).success).toBe(true);
    expect(pageWithoutTerms(page, terms)).toBeUndefined();
  });
});

describe("a contact block whose WhatsApp number they forgot (finding 115)", () => {
  it("goes whole, though its address and message never say it", () => {
    const number = "+919876543210";
    const page: StoredPage = {
      ...samplePage(),
      sections: [
        {
          heading: "Where to order",
          blocks: [
            {
              type: "contact",
              hours: ["Daily, 9 am to 9 pm"],
              map: { address: "12 Harbour Street", label: "Open in Maps" },
              whatsapp: {
                number,
                label: "Order on WhatsApp",
                message: "Hello, I'd like to order",
              },
            },
          ],
        },
      ],
    };
    const left = pageWithoutTerms(page, [number]);
    expect(
      wordsOf(left),
      "the forgotten number still reaches them"
    ).not.toContain(number);
  });
});
