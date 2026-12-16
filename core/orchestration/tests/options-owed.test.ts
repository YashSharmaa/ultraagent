/**
 * Cards are back (decisions CBK1, CBK2, CBK4). A job that is not a product search, and that compared
 * options it read on their own pages, hands them back as a card first, once: read off its own
 * structured output (`compared`, and the claims each row rests on), never its words. A browser job
 * holds the card tools as research does. A stay's or a place's row shows its own page's photo,
 * and a row with none shows its badge, never a broken picture. Made-up places and prices only.
 */
import { describe, expect, it } from "vitest";
import { cardModel, optionOfOffer } from "@core/cards/options";
import { optionsCardHtml } from "@core/cards/template";
import { handBackAskedIds, optionsOwed } from "@core/orchestration/hand-back";
import { workerKinds } from "@core/orchestration/kinds";
import type { EvidenceItem, KeptOptions } from "@core/orchestration/report";
import type { Offer } from "@core/ports/booking/offers";

const page = (id: string, url: string, text: string): EvidenceItem => ({
  id,
  kind: "page",
  source: "web_fetch",
  url,
  text,
});

const search: EvidenceItem = {
  id: "esearch",
  kind: "search",
  source: "web_search",
  text: "https://bluegrid.example/day-pass\nBluegrid Commons\nDay pass ₹650",
};

const pages = [
  page("ebluegrid", "https://bluegrid.example/day-pass", "Day pass ₹650"),
  page("ekiln", "https://kilnhouse.example/passes", "Day pass ₹720"),
];

/**
 * A coworking comparison as a worker hands it back: two rows, each stated by a claim, and what they
 * are as its own `compared.kind` says (CBK10).
 */
const compared = (
  evidence: readonly (readonly string[])[],
  kind: "place" | "stay" | "event" | "product" | "other" | "none" = "place"
) => ({
  claims: evidence.map((ids) => ({ evidence: ids })),
  compared: {
    kind: kind === "none" ? undefined : kind,
    rows: evidence.map((_, claim) => ({ claim })),
  },
});

const room = {
  stepsUsed: 6,
  stepLimit: 16,
  spentMicros: 120_000,
  budgetMicros: 420_000,
};

/** A send-back of some kind on a job's record, by its own id. */
const sentBack = (id: string): EvidenceItem => ({
  id,
  kind: "tool_result",
  source: "finish_task",
  text: "sent back",
});

const owed = (
  input: Partial<Parameters<typeof optionsOwed>[0]> &
    Pick<Parameters<typeof optionsOwed>[0], "report">
) =>
  optionsOwed({
    kind: "research",
    granted: workerKinds.research.tools,
    evidence: pages,
    room,
    ...input,
  });

const card: EvidenceItem = {
  id: "ecard",
  kind: "options",
  source: "report_options",
  text: JSON.stringify({
    heading: "Coworking day passes",
    vertical: "place",
    offers: [
      {
        id: "1",
        title: "Bluegrid Commons",
        supplier: "bluegrid.example",
        price: { amountMinor: 65_000, currency: "INR" },
      },
      {
        id: "2",
        title: "Kiln House Desks",
        supplier: "kilnhouse.example",
        price: { amountMinor: 72_000, currency: "INR" },
      },
    ],
  } satisfies KeptOptions),
};

describe("a comparison of options read on their own pages comes back as a card (CBK2)", () => {
  it("is owed for research and for a browser job, from the rows' own claims", () => {
    const report = compared([["ebluegrid"], ["ekiln"]]);
    expect(owed({ report })).toBe(true);
    expect(
      owed({
        report,
        kind: "browser",
        granted: workerKinds.browser.tools,
      })
    ).toBe(true);
  });

  it("is not owed for one option, for rows that rest on a search alone, or with no rows", () => {
    expect(owed({ report: compared([["ebluegrid"]]) })).toBe(false);
    expect(
      owed({
        report: compared([["esearch"], ["esearch"]]),
        evidence: [...pages, search],
      })
    ).toBe(false);
    expect(owed({ report: { claims: [{ evidence: ["ebluegrid"] }] } })).toBe(
      false
    );
  });

  it("is not owed once a card is kept, once it was sent back, or with no room for it", () => {
    const report = compared([["ebluegrid"], ["ekiln"]]);
    expect(owed({ report, evidence: [...pages, card] })).toBe(false);
    expect(
      owed({
        report,
        evidence: [
          ...pages,
          {
            id: handBackAskedIds.options,
            kind: "tool_result",
            source: "finish_task",
            text: "sent back",
          },
        ],
      })
    ).toBe(false);
    expect(owed({ report, room: { ...room, stepsUsed: 15 } })).toBe(false);
  });

  it("is still owed after a send-back of another kind: each send-back checks only its own (JN2)", () => {
    // A worker turned away everywhere, sent back once to read elsewhere (DDD8), then sent back
    // for its rows (SXSY2-14), reads two stays on their own pages and compares them.
    const report = compared([["ebluegrid"], ["ekiln"]], "stay");
    expect(
      owed({
        report,
        evidence: [
          ...pages,
          sentBack(handBackAskedIds.elsewhere),
          sentBack(handBackAskedIds.rows),
        ],
      })
    ).toBe(true);
  });

  it("is never owed without report_options, nor for a shopping or a flight job, which have their own", () => {
    const report = compared([["ebluegrid"], ["ekiln"]]);
    expect(
      owed({
        report,
        granted: workerKinds.research.tools.filter(
          (tool) => tool !== "report_options"
        ),
      })
    ).toBe(false);
    expect(owed({ report, kind: "shopping" })).toBe(false);
    expect(owed({ report, kind: "flight" })).toBe(false);
  });
});

describe("a card only where they choose between things with a look (CBK10)", () => {
  it("is owed for places, stays, events and products, as the worker's own compared.kind says", () => {
    for (const kind of ["place", "stay", "event", "product"] as const) {
      expect(owed({ report: compared([["ebluegrid"], ["ekiln"]], kind) })).toBe(
        true
      );
    }
  });

  it("is never owed for an informational comparison, nor for rows whose kind is not given", () => {
    // Two states' rules, read on their own pages: facts, not things with a look.
    const rules = [
      page(
        "env",
        "https://rules.example/nevada",
        "Nevada: no state income tax"
      ),
      page("etx", "https://rules.example/texas", "Texas: no state income tax"),
    ];
    expect(
      owed({
        report: compared([["env"], ["etx"]], "other"),
        evidence: rules,
      })
    ).toBe(false);
    expect(
      owed({
        report: compared([["env"], ["etx"]], "none"),
        evidence: rules,
      })
    ).toBe(false);
  });
});

describe("a browser job holds the card tools (CBK1)", () => {
  it("has report_options and show_photo, as research does", () => {
    expect(workerKinds.browser.tools).toEqual(
      expect.arrayContaining(["report_options", "show_photo"])
    );
    expect(workerKinds.research.tools).toEqual(
      expect.arrayContaining(["report_options", "show_photo"])
    );
  });
});

const stay = (photo: string | undefined, logo?: string): Offer => ({
  id: "e1:1",
  vertical: "stay",
  title: "Casa Palmeira",
  supplier: "casapalmeira.example",
  price: { amountMinor: 420_000, currency: "INR" },
  photo,
  logo,
  link: "https://casapalmeira.example/rooms",
  completion: "link",
});

describe("a stay's or a place's row shows its own page's photo, or its badge (CBK4)", () => {
  it("takes the page's own photo for a stay and a place, before its mark", () => {
    const photo = "https://img.casapalmeira.example/room.jpg";
    expect(optionOfOffer(stay(photo, "https://x.example/i.png")).picture).toBe(
      photo
    );
    expect(optionOfOffer({ ...stay(photo), vertical: "place" }).picture).toBe(
      photo
    );
    // A flight keeps its carrier's mark.
    expect(
      optionOfOffer({
        ...stay(photo, "https://x.example/i.png"),
        vertical: "flight",
      }).picture
    ).toBe("https://x.example/i.png");
  });

  it("draws a row with no photo as its badge, never a broken picture", () => {
    const model = cardModel({
      kind: "stay",
      heading: "Goa stays for two",
      options: [
        stay(undefined),
        { ...stay(undefined), id: "e2:1", title: "Sal Mar Cottages" },
      ].map(optionOfOffer),
    });
    const html = optionsCardHtml(model);
    expect(html).not.toContain("<img");
    expect(html.match(/class="visual badge"/gu)).toHaveLength(2);
    // A picture someone else serves is never drawn, only one we encoded.
    const drawn = optionsCardHtml(
      model,
      new Map([
        [1, "data:image/jpeg;base64,AAAA"],
        [2, "https://img.salmar.example/x.jpg"],
      ])
    );
    expect(drawn).toContain(
      '<div class="visual photo"><img alt="" src="data:image/jpeg;base64,AAAA">'
    );
    expect(drawn).not.toContain("salmar.example/x.jpg");
  });
});
