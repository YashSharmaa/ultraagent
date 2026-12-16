import { describe, expect, it } from "vitest";
import { heldBackNotice } from "../../content-screen/screen";
import { heldNumberLine } from "../../compute/figures";
import type { EvidenceItem } from "../../orchestration/report";
import { assemblePage } from "../assemble";
import { cardPictureOf } from "../card";
import {
  asksForAFile,
  asksForAPage,
  citedPages,
  researchPageRequest,
} from "../research";
import { pageHtml } from "../render";
import { pageCopy, tinyPng } from "@tests/fixtures/pages/sample";
import { leadWordsFor } from "@tests/helpers/lead-words";
import type { ResearchGrid } from "../../research/grid/plan";
import type { SettledGridRow } from "../../research/grid/rows";
import { gridLead } from "../../research/grid/tables";

const evidence: EvidenceItem[] = [
  {
    id: "e1",
    kind: "page",
    source: "web_fetch",
    url: "https://north.example/savings",
    text: "North Bank savings\n4.25%",
  },
  {
    id: "e2",
    kind: "page",
    source: "web_fetch",
    url: "https://south.example/savings",
    text: "South Bank savings\n3.80%",
  },
  { id: "e3", kind: "search", source: "web_search", text: "results" },
  {
    id: "e4",
    kind: "page",
    source: "web_fetch",
    url: "https://never-cited.example/",
    text: "x",
  },
];

const words = {
  found: "What I found",
  compared: "What I compared",
  doubted:
    "I couldn't double-check these a second way, so take them as my best reading:",
  gap: "I couldn't find out: {{gap}}.",
  asked: "What you asked",
  checkedNote: "Checked against the sources listed.",
  uncheckedNote: "This couldn't be checked.",
};

const input = {
  title: "Two savings accounts",
  request: "compare the savings accounts at north and south",
  kept: [
    { text: "North Bank pays 4.25% a year.", evidence: ["e1"] },
    { text: "South Bank pays 3.80% a year.", evidence: ["e2", "e3"] },
  ],
  hedged: [{ text: "South Bank may waive its fee.", evidence: ["e2"] }],
  // Only the first gap is said, as one line (DDD3); a second is never a list.
  couldNotCheck: ["North Bank's overdraft rate", "South Bank's card fees"],
  evidence,
  unchecked: false,
  words,
};

describe("background research as a page", () => {
  it("cards only the pages the kept claims cite, each once, with the claim that cites it", () => {
    expect(citedPages(input.kept, evidence).map((page) => page.url)).toEqual([
      "https://north.example/savings",
      "https://south.example/savings",
    ]);
    const request = researchPageRequest(
      input,
      new Map([["https://north.example/savings", "North Bank Easy Saver"]])
    );
    const [compared] = request.sections;
    expect(compared?.heading).toBe("What I compared");
    expect(compared?.blocks?.[0]).toMatchObject({
      type: "cards",
      cards: [
        {
          title: "North Bank Easy Saver",
          page_url: "https://north.example/savings",
          why: "North Bank pays 4.25% a year.",
        },
        { title: "south.example", page_url: "https://south.example/savings" },
      ],
    });
  });

  it("holds what stood, what could not be confirmed, what was asked, and only the sources cited", () => {
    const request = researchPageRequest(input);
    // No list headed "What I couldn't confirm" (DDD3, the founders' ruling of 2026-11-20): what
    // nothing read confirmed goes with what was found under its one marker, and the one gap is one
    // line.
    expect(request.sections.map((section) => section.heading)).toEqual([
      "What I compared",
      "What I found",
      "What you asked",
    ]);
    const found = request.sections.find(
      (section) => section.heading === "What I found"
    );
    expect(found?.blocks).toEqual([
      {
        type: "list",
        items: [
          "North Bank pays 4.25% a year.",
          "South Bank pays 3.80% a year.",
        ],
      },
      { type: "callout", tone: "note", text: words.doubted },
      { type: "list", items: ["South Bank may waive its fee."] },
      {
        type: "callout",
        tone: "note",
        text: "I couldn't find out: North Bank's overdraft rate.",
      },
    ]);
    expect(request.sources.map((source) => source.url)).toEqual([
      "https://north.example/savings",
      "https://south.example/savings",
    ]);
    expect(request.summary).toBe("North Bank pays 4.25% a year.");
  });

  it("says the gap the message says, never our own figure check's line ahead of it (CNX1)", () => {
    // The chat says the first gap of their ask (`gapsToSay`); the page said the first raw entry,
    // often the figures check's own line, and dropped the gap the message named.
    const request = researchPageRequest({
      ...input,
      couldNotCheck: [
        heldNumberLine,
        "Whether Show HN allows waitlist launches",
      ],
    });
    const found = request.sections.find(
      (section) => section.heading === "What I found"
    );
    const said = JSON.stringify(found?.blocks);
    expect(said).toContain(
      "I couldn't find out: Whether Show HN allows waitlist launches."
    );
    expect(said).not.toContain("our own code worked out again");
  });

  it("titles a source the screen held by the page's own name or its host, never by the hold's notice (C3)", () => {
    // The acceptance run's first source read "[Held back: ...] axis.bank.in" (42).
    const held: EvidenceItem[] = [
      ...evidence,
      {
        id: "e5",
        kind: "page",
        source: "web_fetch",
        url: "https://www.axis.example/business/current-account",
        text: `${heldBackNotice}\nBusiness current account\nNil average balance.`,
      },
      {
        id: "e6",
        kind: "page",
        source: "web_fetch",
        url: "https://www.hdfc.example/ascent",
        text: `${heldBackNotice}\nHDFC Ascent\nQuarterly balance of 50,000.`,
      },
    ];
    const request = researchPageRequest(
      {
        ...input,
        kept: [
          ...input.kept,
          { text: "Axis has a nil average balance.", evidence: ["e5"] },
          { text: "HDFC Ascent asks 50,000 a quarter.", evidence: ["e6"] },
        ],
        evidence: held,
      },
      new Map([["https://www.hdfc.example/ascent", "HDFC Ascent account"]])
    );
    const titles = new Map(
      request.sources.map((source) => [source.url, source.title])
    );
    expect(
      titles.get("https://www.axis.example/business/current-account")
    ).toBe("axis.example");
    expect(titles.get("https://www.hdfc.example/ascent")).toBe(
      "HDFC Ascent account"
    );
    expect(titles.get("https://north.example/savings")).toBe(
      "North Bank savings"
    );
    expect(JSON.stringify(request.sources)).not.toContain("Held back");
  });

  it("says plainly when the judge could not be asked", () => {
    const request = researchPageRequest({ ...input, unchecked: true });
    const asked = request.sections.at(-1)?.blocks?.[1];
    expect(asked).toMatchObject({ type: "callout", tone: "warning" });
  });

  it("has no cards for one page, and renders with the photo code fetched", () => {
    const one = researchPageRequest({ ...input, kept: input.kept.slice(0, 1) });
    expect(one.sections[0]?.heading).toBe("What I found");
    const page = assemblePage(researchPageRequest(input), {
      checkedAt: 0,
      until: 1,
      madeBy: "m",
      seen: new Map([
        [
          "https://north.example/savings",
          {
            picture: { uri: tinyPng, from: "north.example" },
            facts: { link: "https://north.example/savings" },
          },
        ],
      ]),
      leftOff: { email: "[email left off]", number: "[number left off]" },
    });
    const html = pageHtml(page, { mode: "owner", copy: pageCopy });
    expect(html).toContain(`<img src="${tinyPng}"`);
    expect(html).toContain("View on north.example");
    expect(html).not.toContain("never-cited.example");
  });
});

describe("a page they asked for (PR9)", () => {
  it("is read in their own words, however the ask puts it", () => {
    expect(asksForAPage("make it a page I can share with my team")).toBe(true);
    expect(asksForAPage("Put the comparison on a one-page summary")).toBe(true);
    expect(asksForAPage("make a webpage of this")).toBe(true);
    expect(asksForAPage("compare these two banks' savings rates")).toBe(false);
    expect(asksForAPage("which pager is best")).toBe(false);
  });
});

describe("a file's form they named (OWN5)", () => {
  // A job with no parts has its assignment cleared as it ends, before its answer is made, so a
  // file they asked for is read in their own words too (the step's cold check).
  it("is read in their own words or the job's own, never in a word that only looks like one", () => {
    expect(asksForAFile("Send me the market scan as a PDF")).toBe(true);
    expect(asksForAFile("put it in a spreadsheet")).toBe(true);
    expect(asksForAFile("make a deck for the board")).toBe(true);
    expect(
      asksForAFile("Which sectors in Australia should we go after first?")
    ).toBe(false);
    expect(asksForAFile("check the deckhand roster")).toBe(false);
  });
});

// PCM7: a hotel page read two hotels' sites and its Sources listed one.
// A page the answer rests on whose own address cannot be shown is listed by its site.
describe("every site the answer rests on is in its sources (PCM7)", () => {
  it("lists a cited page whose own address cannot be shown by its site's front page", () => {
    const read: EvidenceItem[] = [
      {
        id: "m1",
        kind: "page",
        source: "web_fetch",
        url: "https://www.tidewell.example/hotels/gtw/overview",
        text: "Goa Tidewell Resort & Spa",
      },
      {
        id: "t1",
        kind: "page",
        source: "browser_snapshot",
        // A booking engine's address that carries someone's email in its path: never shown.
        url: "https://www.kaistay.example/booking/asha.rao@example.com/dates",
        text: "Kai Lumiera Resort & Spa, Goa",
      },
    ];
    const page = assemblePage(
      researchPageRequest({
        ...input,
        title: "Goa hotel for two",
        kept: [
          {
            text: "The Tidewell is on the Miramar waterfront.",
            evidence: ["m1"],
          },
          { text: "Kai Lumiera lists an outdoor pool.", evidence: ["t1"] },
        ],
        hedged: [],
        couldNotCheck: [],
        evidence: read,
      }),
      {
        checkedAt: 0,
        until: 1,
        madeBy: "m",
        seen: new Map(),
        leftOff: { email: "[email left off]", number: "[number left off]" },
      }
    );
    expect(page.sources.map(({ url }) => url)).toEqual([
      "https://www.tidewell.example/hotels/gtw/overview",
      "https://www.kaistay.example/",
    ]);
    expect(JSON.stringify(page.sources)).not.toContain("asha");
    expect(page.sources[1]?.title).toBe("kaistay.example");
  });
});

// A cold check (PCM22): a hotel ask picked the Goa Tidewell, and the
// made page carded both hotels' pages in the order its facts cited them, the Kai's first. Its own
// card, the picture an iMessage link draws and the one that follows the words where the page goes
// as its card, took the first card's photo: the Kai's, under "My pick: Goa Tidewell".
describe("a research page's own card under a pick (PCM22)", () => {
  const leadWords = {
    pickLead: "My pick: {{choice}}.",
    pickDoubt: "I couldn't double-check this part a second way: {{doubt}}",
    pickUnsettled:
      "None of the options could be confirmed well enough to pick.",
    partNotFound: "{{part}}: I couldn't find this in what I read.",
    partDoubt:
      "{{part}} (I couldn't double-check this one a second way): {{answer}}",
    partAdvice: "{{part}} (my suggestion): {{answer}}",
    rankingLead: "Where I'd start, best first:",
    rankingItem: "{{n}}. {{option}}: {{reason}}",
    rankingItemDoubt:
      "{{n}}. {{option}} (I couldn't double-check this one a second way): {{reason}}",
    rankingRow: "{{n}}. {{line}} {{reason}}",
    rankingSkip: "I'd skip {{option}}: {{reason}}",
    rankingSkipDoubt:
      "I'd skip {{option}} (I couldn't double-check this one a second way): {{reason}}",
    caveatLine: "One thing I couldn't see: {{caveat}}",
    planLead: "Here's what I'd do: {{recommendation}}",
    planSteps: "The plan, step by step:",
    planStep: "{{n}}. {{step}}",
    adviceLead:
      "These are my own suggestions, from what I read and what you told me:",
  };
  const kai = "https://www.kaihotels.example/en-in/hotels/kai-lumiera-goa";
  const tidewell = "https://www.tidewell.example/hotels/gtw/overview";
  const read: EvidenceItem[] = [
    { id: "t1", kind: "page", source: "web_fetch", url: kai, text: "Kai" },
    {
      id: "m1",
      kind: "page",
      source: "web_fetch",
      url: tidewell,
      text: "Tidewell",
    },
  ];
  const kaiPhoto = "data:image/png;base64,AAAA";
  const built = (lead: Parameters<typeof researchPageRequest>[0]["lead"]) =>
    assemblePage(
      researchPageRequest({
        ...input,
        title: "Goa hotel for two",
        kept: [
          { text: "Kai Lumiera lists an outdoor pool.", evidence: ["t1"] },
          {
            text: "The Goa Tidewell is on the Miramar waterfront.",
            evidence: ["m1"],
          },
        ],
        hedged: [],
        couldNotCheck: [],
        evidence: read,
        lead,
        leadWords,
      }),
      {
        checkedAt: 0,
        until: 1,
        madeBy: "m",
        seen: new Map([
          [kai, { picture: { uri: kaiPhoto, from: "kaihotels.example" } }],
          [tidewell, { picture: { uri: tinyPng, from: "tidewell.example" } }],
        ]),
        leftOff: { email: "[email left off]", number: "[number left off]" },
      }
    );

  it("never takes the other option's photo for the page's card", () => {
    const page = built({
      pick: {
        choice: "Goa Tidewell",
        facts: ["The Goa Tidewell is on the Miramar waterfront."],
        doubts: [],
      },
    });
    // The page still shows both hotels side by side, each with its own photo.
    expect(JSON.stringify(page)).toContain(kaiPhoto);
    expect(cardPictureOf(page)?.uri).not.toBe(kaiPhoto);
    expect(cardPictureOf(page)).toBeUndefined();
  });

  it("nor where the answer chooses and no pick settled", () => {
    expect(cardPictureOf(built({ pick: "unsettled" }))).toBeUndefined();
  });
});

/**
 * A planned comparison's lead line under its title (PBU9): the private copy of 2026-12-10 opened
 * "Pipedrive's billing currency table puts India under All other locations, charged in USD" over its
 * tables, the first finding, which answers nothing they asked. The line is the pick's, or a table's
 * cells, each a fact that answers an item of the plan, or none. Made-up options and facts.
 */
/** One option's rate row. */
const rate = (cells: string[]): SettledGridRow[] => [
  { item: 0, cells, doubted: false, reason: "", doubts: [] },
];
const fee = (cells: string[]): SettledGridRow[] => [
  { item: 1, cells, doubted: false, reason: "", doubts: [] },
];

describe("a planned comparison's lead line (PBU9)", () => {
  const plan: ResearchGrid = {
    options: ["North Bank", "South Bank"],
    items: [{ name: "Interest rate", columns: [] }],
  };
  const tableWords = { option: "Option", notFound: "Not found" };
  const kept = [
    { text: "North Bank bills in USD outside India.", evidence: ["e1"] },
    { text: "North Bank pays 4.25% a year.", evidence: ["e1"] },
    { text: "South Bank pays 3.80% a year.", evidence: ["e2"] },
  ];
  const leadOf = (rows: SettledGridRow[][]) =>
    gridLead({ grid: plan, rows, words: tableWords });
  const page = (
    lead: ReturnType<typeof leadOf>,
    planned: boolean | undefined
  ) => {
    const request = researchPageRequest({
      ...input,
      kept,
      lead,
      leadWords: leadWordsFor({ pickLead: "My pick: {{choice}}." }),
      planned,
    });
    return {
      request,
      html: pageHtml(
        assemblePage(request, {
          checkedAt: 0,
          until: 1,
          madeBy: "m",
          seen: new Map(),
          leftOff: { email: "[email left off]", number: "[number left off]" },
        }),
        { mode: "owner", copy: pageCopy }
      ),
    };
  };

  it("leads with a table's cells, never the first finding, where no pick was made", () => {
    const { request, html } = page(
      leadOf([rate(["4.25% a year"]), rate(["3.80% a year"])]),
      true
    );
    expect(request.summary).toBe(
      "• North Bank · 4.25% a year\n• South Bank · 3.80% a year"
    );
    expect(html).not.toContain('<p class="lead">North Bank bills in USD');
  });

  it("has no lead line where no table is drawn and no pick was made", () => {
    // South Bank has nothing in any table, so none is drawn (PBU6), and gridLead gives no lead.
    const lead = leadOf([rate(["4.25% a year"]), []]);
    expect(lead).toBe(undefined);
    const { request, html } = page(lead, true);
    expect(request.summary).toBe(undefined);
    expect(html).not.toContain('<p class="lead">');
    // Every finding is still on the page, under what was found.
    expect(html).toContain("North Bank bills in USD outside India.");
  });

  it("leads with the pick's own line where a pick was made", () => {
    const lead = gridLead({
      grid: plan,
      rows: [rate(["4.25% a year"]), []],
      reasons: ["North Bank pays 4.25% a year.", ""],
      words: tableWords,
      pick: { option: 0, item: 0 },
    });
    expect(page(lead, true).request.summary).toBe(
      "My pick: North Bank. North Bank pays 4.25% a year."
    );
  });

  it("keeps the first finding as the lead of a job with no plan", () => {
    expect(page(undefined, undefined).request.summary).toBe(
      "North Bank bills in USD outside India."
    );
  });

  // The third pass's cold check: '• Microsoft 365 · Not found' and '• Freshsales · Not found' led
  // the live private copies of 2026-12-10 under their titles. Cold case 9, kept.
  it("leaves a row with nothing in it out of the line under the title, and keeps it in the table", () => {
    const lead = gridLead({
      grid: {
        options: ["North Bank", "South Bank"],
        items: [
          { name: "Interest rate", columns: [] },
          { name: "Fees", columns: [] },
        ],
      },
      rows: [
        rate(["4.25% a year"]),
        [
          {
            item: 1,
            cells: ["No monthly fee"],
            doubted: false,
            reason: "",
            doubts: [],
          },
        ],
      ],
      words: tableWords,
    });
    const { request, html } = page(lead, true);
    expect(request.summary).toBe("• North Bank · 4.25% a year");
    expect(html).not.toMatch(/<p class="lead">[^<]*Not found/u);
    // Under what was compared, South Bank's rate still reads not found.
    const table = request.sections
      .flatMap(({ blocks }) => blocks ?? [])
      .find((block) => block.type === "table");
    expect(table?.type === "table" ? table.rows : []).toEqual([
      ["North Bank", "4.25% a year"],
      ["South Bank", "Not found"],
    ]);
  });

  // The fourth pass's cold check: three options, the middle one's first row empty, its rows' places
  // kept as the table's.
  it("leaves out the middle of three options where only its row says nothing", () => {
    const lead = gridLead({
      grid: {
        options: ["North Bank", "Middle Bank", "South Bank"],
        items: [
          { name: "Interest rate", columns: [] },
          { name: "Fees", columns: [] },
        ],
      },
      rows: [
        rate(["4.25% a year"]),
        // A worker's own not-found wording, another casing and spacing, says nothing either.
        [...rate(["NOT  FOUND."]), ...fee(["No monthly fee"])],
        rate(["3.80% a year"]),
      ],
      words: tableWords,
    });
    expect(page(lead, true).request.summary).toBe(
      "• North Bank · 4.25% a year\n• South Bank · 3.80% a year"
    );
    expect(lead?.table?.saysNothing).toEqual([1]);
  });

  it("leads with the pick's line alone where its table's only other row says nothing", () => {
    const lead = gridLead({
      grid: {
        options: ["North Bank", "South Bank"],
        items: [
          { name: "Interest rate", columns: [] },
          { name: "Fees", columns: [] },
        ],
      },
      rows: [
        [
          {
            item: 1,
            cells: ["No monthly fee"],
            doubted: false,
            reason: "",
            doubts: [],
          },
        ],
        rate(["3.80% a year"]),
      ],
      reasons: ["", "South Bank pays 3.80% a year."],
      words: tableWords,
      pick: { option: 1, item: 0 },
    });
    expect(page(lead, true).request.summary).toBe(
      "My pick: South Bank. South Bank pays 3.80% a year.\n• South Bank · 3.80% a year"
    );
  });
});

/**
 * A derived plan's line, "so I compared them on what this kind of choice usually turns on", is said
 * only over a table or a pick's reason (PBU11): the third pass's cold case 8 led a page with it and
 * nothing compared under it. Made-up options and facts.
 */
describe("a derived plan with nothing compared shown (PBU11)", () => {
  const plan: ResearchGrid = {
    options: ["North Bank", "South Bank"],
    items: [{ name: "Interest rate", columns: [] }],
    derived: true,
  };
  const leadWords = leadWordsFor({ pickLead: "My pick: {{choice}}." });
  const requestOf = (lead: ReturnType<typeof gridLead>) =>
    researchPageRequest({
      ...input,
      kept: [{ text: "North Bank pays 4.25% a year.", evidence: ["e1"] }],
      lead,
      leadWords,
      planned: true,
    });

  it("has no line under the title and lists no such line under what was found, where the pick was held and no table drawn", () => {
    const lead = gridLead({
      grid: plan,
      rows: [rate(["4.25% a year"]), []],
      held: true,
      words: { option: "Option", notFound: "Not found" },
    });
    expect(lead?.derived).toBe(true);
    const request = requestOf(lead);
    expect(request.summary).toBe(undefined);
    expect(JSON.stringify(request)).not.toContain(leadWords.pickDerived);
    expect(JSON.stringify(request.sections)).toContain(
      "North Bank pays 4.25% a year."
    );
  });

  it("says it over a table drawn", () => {
    const lead = gridLead({
      grid: plan,
      rows: [rate(["4.25% a year"]), rate(["3.80% a year"])],
      held: true,
      words: { option: "Option", notFound: "Not found" },
    });
    expect(requestOf(lead).summary).toBe(
      `${leadWords.pickDerived}\n• North Bank · 4.25% a year\n• South Bank · 3.80% a year`
    );
  });
});

describe("a table's cell past its room (PBU10)", () => {
  it("is held to the cell's room and marked as cut, and the page is still made, the fact whole under what was found", () => {
    const fact =
      "Zoho Books Manage Clients gives Accountant-role users a pending review list for separate client organisations; the client is Admin of their own organisation, so budget for each organisation separately.";
    expect(fact.length).toBeGreaterThan(200);
    const lead = gridLead({
      grid: {
        options: ["Zoho Books", "Xero"],
        items: [{ name: "Firm features", columns: [] }],
      },
      rows: [
        [{ item: 0, cells: [fact], doubted: false, reason: "", doubts: [] }],
        [
          {
            item: 0,
            cells: ["Xero HQ lists every client in one place."],
            doubted: false,
            reason: "",
            doubts: [],
          },
        ],
      ],
      words: { option: "Option", notFound: "Not found" },
    });
    const request = researchPageRequest({
      ...input,
      kept: [{ text: fact, evidence: ["e1"] }],
      lead,
      leadWords: leadWordsFor({}),
      planned: true,
    });
    const table = request.sections
      .flatMap(({ blocks }) => blocks ?? [])
      .find((block) => block.type === "table");
    const cell = String(table?.type === "table" ? table.rows[0]?.[1] : "");
    expect(cell.length).toBeLessThanOrEqual(200);
    expect(cell).toMatch(/…$/u);
    expect(fact.startsWith(cell.slice(0, -1))).toBe(true);
    expect(JSON.stringify(request.sections)).toContain(fact);
  });
});
