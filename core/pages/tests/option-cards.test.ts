/**
 * STY4: a page's cards are the options compared, not the pages a search route stood on. A
 * hotel ask on v0.33.23 made a page whose "What I compared" held two cards
 * both titled "Google Travel", site google.com, text "The search was for two adults, 4–6 March
 * 2027.": the cards were every page the kept findings cite, titled by the page's own name, under the
 * first finding citing it, and the first finding cited both searches. Where the answer weighs two
 * options or more, each card is now one option's: its own name, the page a finding naming it was
 * read on (a page at a site the person gave first), and that finding. Made-up hotels and sites.
 */
import { describe, expect, it } from "vitest";
import type { EvidenceItem } from "../../orchestration/report";
import { researchPageRequest } from "../research";
import { assemblePage } from "../assemble";
import { pageHtml } from "../render";
import { pageCopy, tinyPng } from "@tests/fixtures/pages/sample";

const page = (id: string, url: string, text: string): EvidenceItem => ({
  id,
  kind: "page",
  source: "browser",
  url,
  text,
});

const evidence: readonly EvidenceItem[] = [
  page(
    "s1",
    "https://travel-sty.example/search?q=Lagoon+Cove",
    "Travel search\nThe search was for two adults, 4 to 6 March 2027."
  ),
  page(
    "s2",
    "https://travel-sty.example/search?q=Harbour+Point",
    "Travel search\nThe search was for two adults, 4 to 6 March 2027."
  ),
  page(
    "own",
    "https://www.lagoonstay-sty.example/goa/cove",
    "Lagoon Cove Resort\nLagoon Cove Resort is on Benaulim beach."
  ),
];

const words = {
  found: "What I found",
  compared: "What I compared",
  doubted: "I couldn't double-check these:",
  gap: "I couldn't find out: {{gap}}.",
  asked: "What you asked",
  checkedNote: "Checked.",
  uncheckedNote: "Unchecked.",
};

const input = {
  title: "Pick a Goa hotel",
  request:
    "Which of these should I book? https://www.lagoonstay-sty.example/goa/cove or https://www.harbourpoint-sty.example/goa/overview Pick one.",
  kept: [
    {
      text: "The search was for two adults, 4 to 6 March 2027.",
      evidence: ["s1", "s2"],
    },
    {
      text: "Lagoon Cove Resort has an outdoor pool, by the search.",
      evidence: ["s1"],
    },
    { text: "Lagoon Cove Resort is on Benaulim beach.", evidence: ["own"] },
    {
      text: "Harbour Point Hotel is on the Miramar waterfront.",
      evidence: ["s2"],
    },
  ],
  hedged: [],
  couldNotCheck: [],
  evidence,
  unchecked: false,
  words,
  lead: {
    pick: "unsettled" as const,
    options: ["Lagoon Cove Resort, Goa", "Harbour Point Hotel"],
  },
};

const cardsOf = (request: ReturnType<typeof researchPageRequest>) =>
  request.sections
    .flatMap(({ blocks }) => blocks)
    .flatMap((block) => (block?.type === "cards" ? block.cards : []));

describe("a page's cards are the options it compared (STY4)", () => {
  it("titles each card by its option, on a page a finding naming it was read on, theirs first", () => {
    const cards = cardsOf(
      researchPageRequest(
        input,
        new Map([
          ["https://travel-sty.example/search?q=Lagoon+Cove", "Travel search"],
          [
            "https://travel-sty.example/search?q=Harbour+Point",
            "Travel search",
          ],
        ])
      )
    );
    expect(
      cards.map(({ title, page_url, why }) => [title, page_url, why])
    ).toEqual([
      [
        "Lagoon Cove Resort, Goa",
        "https://www.lagoonstay-sty.example/goa/cove",
        "Lagoon Cove Resort is on Benaulim beach.",
      ],
      // Read only on the search's page, which is no hotel's own: carded with no page (STY10).
      [
        "Harbour Point Hotel",
        undefined,
        "Harbour Point Hotel is on the Miramar waterfront.",
      ],
    ]);
  });

  it("never shows a search page's photo or price under an option's name (STY10)", () => {
    const search = "https://travel-sty.example/search?q=Harbour+Point";
    const request = researchPageRequest(
      input,
      new Map([[search, "Travel search"]])
    );
    const made = assemblePage(request, {
      checkedAt: 0,
      until: 1,
      madeBy: "m",
      seen: new Map([
        [
          search,
          {
            name: "Travel search",
            picture: { uri: tinyPng, from: "travel-sty.example" },
            facts: { link: search, price: "₹7,900" },
          },
        ],
      ]),
      leftOff: { email: "[email left off]", number: "[number left off]" },
    });
    const html = pageHtml(made, { mode: "owner", copy: pageCopy });
    expect(html).toContain("Harbour Point Hotel");
    expect(html).not.toContain(tinyPng);
    expect(html).not.toContain("₹7,900");
  });

  it("never takes another option's own page for an option's card", () => {
    const harbourOwn = "https://www.lagoonstay-sty.example/goa/harbour-deal";
    const cards = cardsOf(
      researchPageRequest(
        {
          ...input,
          evidence: [
            ...evidence,
            page("deal", harbourOwn, "Lagoon Cove Resort deal page."),
          ],
          kept: [
            ...input.kept.filter(({ text }) => !text.startsWith("Harbour")),
            {
              text: "Harbour Point Hotel is on the Miramar waterfront.",
              evidence: ["deal"],
            },
          ],
        },
        new Map([[harbourOwn, "Lagoon Cove Resort"]])
      )
    );
    expect(cards.find(({ title }) => title === "Harbour Point Hotel")).toEqual({
      title: "Harbour Point Hotel",
      why: "Harbour Point Hotel is on the Miramar waterfront.",
    });
  });

  it("draws no card of a search page where the options cannot each be bound to one", () => {
    const cards = cardsOf(
      researchPageRequest({
        ...input,
        kept: input.kept.filter(({ text }) => !text.startsWith("Harbour")),
      })
    );
    expect(cards).toEqual([]);
  });
});
