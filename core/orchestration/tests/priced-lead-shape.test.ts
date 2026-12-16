/**
 * STY13, the cold check of STY11: a priced ask's lead, as our code composes it (`priceLines`, then
 * `withWeighed`, then the message's lead), held to the founders' shape (FRS1). The lines it leads
 * with are said whole, never composed shorter, so where they run past two bubbles the page holds
 * them; counted as findings were, a dated stay with both hotels priced put both price lines, and
 * their dates, behind "Want the rest?" with no page. Each shape the gate's scenario did not try:
 * three options with two priced, the pick the one nothing priced, a price kept for other dates, a
 * worker's ranking with no table and a table with no ranking, and options that are never priced.
 * Made-up hotels, sites and prices.
 */
import { describe, expect, it } from "vitest";
import { taskCopySchema } from "@core/control-plane/types";
import { wantsAResultFile } from "@core/documents/report";
import { handBackBubbles, leadOutrunsMessage } from "../fan-in";
import { jobLeadForMessage } from "../pick";
import type { SettledLead } from "../pick";
import {
  optionsWeighed,
  priceLines,
  staySearchEvidence,
  withWeighed,
} from "../priced";
import type { EvidenceItem, WorkerClaim, WorkerReport } from "../report";
import { leadWordsFor } from "@tests/helpers/lead-words";

const copy = taskCopySchema.parse({});
const words = { priceNotFound: copy.priceNotFound, pricedAs: copy.pricedAs };
const leadWords = leadWordsFor();
/** The founders' numbers, as `bubbleCap` in config/settings.ts sets them. */
const cap = { bubbleWords: 30, bubbles: 2 } as const;
const capWords = cap.bubbles * cap.bubbleWords;

const search: EvidenceItem = {
  id: "search",
  kind: "tool_result",
  source: "hotel_search",
  text: staySearchEvidence({
    place: "Goa",
    checkIn: "2027-03-04",
    checkOut: "2027-03-06",
    adults: 2,
  }),
};

interface Listed {
  readonly title: string;
  readonly amountMinor: number;
  readonly startsAt?: string;
  readonly endsAt?: string;
}

const listing = (
  vertical: string,
  offers: readonly Listed[]
): EvidenceItem => ({
  id: `${vertical}-options`,
  kind: "options",
  source: "report_options",
  url: `https://${vertical}-sty.example/search`,
  text: JSON.stringify({
    heading: "Goa, 4 to 6 Mar",
    vertical,
    offers: offers.map((offer, at) => ({
      id: `o:${String(at + 1)}`,
      title: offer.title,
      supplier: "Search",
      link: `https://${vertical}-sty.example/search`,
      price: { amountMinor: offer.amountMinor, currency: "INR" },
      startsAt: offer.startsAt,
      endsAt: offer.endsAt,
    })),
  }),
});

const names = (option: string, text: string) =>
  text.toLowerCase().includes(option.toLowerCase());

/** One ranking item per option, best first, each with a short reason a finding states. */
function ranked(items: readonly (readonly [string, string])[]): SettledLead {
  return {
    ranking: {
      items: items.map(([option, reason]) => ({ option, reason })),
    },
  };
}

/** The lead our code composes for a priced ask, and what the message and the page make of it. */
function composed(input: {
  readonly lead: SettledLead | undefined;
  readonly report?: WorkerReport;
  readonly claims: readonly WorkerClaim[];
  readonly evidence: readonly EvidenceItem[];
}) {
  const options = optionsWeighed(
    input.lead,
    input.report ?? { claims: [...input.claims], could_not_check: [] },
    (option) => input.claims.some(({ text }) => names(option, text))
  );
  const prices = priceLines({
    options,
    kept: input.claims,
    evidence: input.evidence,
    names,
    words,
  });
  const lead = withWeighed(input.lead, { options, prices });
  const lines = jobLeadForMessage([lead], leadWords, []).lines;
  const delivered = handBackBubbles({
    why: lines.join("\n"),
    notes: [],
    cap,
    answerFirst: true,
  });
  return {
    options,
    prices,
    lines,
    // A page is made where the findings or the lead run past the message (`prepareResultFile`).
    page:
      wantsAResultFile(input.claims, 1, capWords) ||
      leadOutrunsMessage(lines, cap),
    overflow: delivered.overflow,
  };
}

const harbour = "Harbour Point Hotel";
const lagoon = "Lagoon Cove Resort";
const claim = (text: string): WorkerClaim => ({ text, evidence: ["e1"] });

describe("a priced ask's lead is said whole or held by a page (STY13)", () => {
  it("the gate's dated stay: one priced, one not, past the message, so the page holds both lines", () => {
    const result = composed({
      lead: ranked([
        [harbour, "₹18,500 a night, taxes included, for the dates"],
        [lagoon, "on Benaulim beach with an outdoor pool"],
      ]),
      claims: [
        claim(
          "Harbour Point Hotel, Miramar waterfront: ₹18,500 a night, taxes included, 4 Mar 2027 to 6 Mar 2027, 2 adults."
        ),
        claim(
          "Lagoon Cove Resort is on Benaulim beach and has an outdoor pool."
        ),
      ],
      evidence: [
        search,
        listing("stay", [{ title: harbour, amountMinor: 1_850_000 }]),
      ],
    });
    expect(result.prices).toEqual([
      "I couldn't get a price for Lagoon Cove Resort for 4 to 6 March 2027: no page I could open without signing in or booking showed one under its name.",
      "Harbour Point Hotel: ₹18,500.00 for 4 to 6 March 2027, as stay-sty.example showed it.",
    ]);
    // Two short findings made no page on their own; the lead runs past two bubbles.
    expect(
      wantsAResultFile(
        [claim("a short finding."), claim("another short finding.")],
        1,
        capWords
      )
    ).toBe(false);
    expect(result.overflow).toContain("4 to 6 March 2027");
    expect(result.page).toBe(true);
  });

  it('both priced: neither price line goes behind "Want the rest?" with no page', () => {
    const result = composed({
      lead: ranked([
        [harbour, "₹18,500 a night, the lower price for the dates"],
        [lagoon, "₹21,000 a night, on the beach with a pool"],
      ]),
      claims: [
        claim("Harbour Point Hotel: ₹18,500 a night."),
        claim("Lagoon Cove Resort: ₹21,000 a night, on the beach."),
      ],
      evidence: [
        search,
        listing("stay", [
          { title: harbour, amountMinor: 1_850_000 },
          { title: lagoon, amountMinor: 2_100_000 },
        ]),
      ],
    });
    expect(result.prices).toHaveLength(2);
    expect(result.prices.join("\n")).not.toContain("I couldn't get a price");
    // Failed on STY11's measure: the findings and price lines came to under 60 words.
    expect(result.overflow).toBeDefined();
    expect(result.page).toBe(true);
  });

  it("three options, two priced: one line for the third, the page holds all three", () => {
    const sea = "Sea Breeze Inn";
    const result = composed({
      lead: ranked([
        [harbour, "₹18,500 a night"],
        [sea, "₹12,000 a night, further from the beach"],
        [lagoon, "on the beach"],
      ]),
      claims: [
        claim("Harbour Point Hotel: ₹18,500 a night."),
        claim("Sea Breeze Inn: ₹12,000 a night."),
        claim("Lagoon Cove Resort is on the beach."),
      ],
      evidence: [
        search,
        listing("stay", [
          { title: harbour, amountMinor: 1_850_000 },
          { title: sea, amountMinor: 1_200_000 },
        ]),
      ],
    });
    expect(
      result.prices.filter((line) => line.startsWith("I couldn't"))
    ).toEqual([
      "I couldn't get a price for Lagoon Cove Resort for 4 to 6 March 2027: no page I could open without signing in or booking showed one under its name.",
    ]);
    expect(result.prices.filter((line) => /₹/u.test(line))).toHaveLength(2);
    expect(result.page).toBe(true);
  });

  it("the pick the one nothing priced: named first, its own line that it has no price, no price said for it", () => {
    const result = composed({
      lead: ranked([
        [lagoon, "on the beach with an outdoor pool"],
        [harbour, "₹18,500 a night, in town"],
      ]),
      claims: [
        claim(
          "Lagoon Cove Resort is on Benaulim beach and has an outdoor pool."
        ),
        claim("Harbour Point Hotel: ₹18,500 a night, in town."),
      ],
      evidence: [
        search,
        listing("stay", [{ title: harbour, amountMinor: 1_850_000 }]),
      ],
    });
    const said = result.lines.join("\n");
    expect(said.indexOf(lagoon)).toBeLessThan(said.indexOf(harbour));
    expect(said).toContain(
      "I couldn't get a price for Lagoon Cove Resort for 4 to 6 March 2027"
    );
    expect(said).not.toMatch(/Lagoon Cove Resort: ₹/u);
    expect(result.page).toBe(true);
  });

  it("a price kept for other dates is said for none, and that option gets its one line", () => {
    const result = composed({
      lead: ranked([
        [harbour, "₹18,500 a night"],
        [lagoon, "on the beach"],
      ]),
      claims: [
        claim("Harbour Point Hotel: ₹18,500 a night."),
        claim("Lagoon Cove Resort is on the beach."),
      ],
      evidence: [
        search,
        listing("stay", [
          {
            title: harbour,
            amountMinor: 1_850_000,
            startsAt: "2027-03-04",
            endsAt: "2027-03-06",
          },
          {
            title: lagoon,
            amountMinor: 2_400_000,
            startsAt: "2027-02-01",
            endsAt: "2027-02-03",
          },
        ]),
      ],
    });
    expect(result.prices.join("\n")).not.toContain("₹24,000");
    expect(result.prices).toContain(
      "I couldn't get a price for Lagoon Cove Resort for 4 to 6 March 2027: no page I could open without signing in or booking showed one under its name."
    );
  });

  it("a worker's ranking with no table, and a table with no ranking, weigh the same two options", () => {
    const claims = [
      claim("Harbour Point Hotel: ₹18,500 a night."),
      claim("Lagoon Cove Resort is on the beach."),
    ];
    const evidence = [
      search,
      listing("stay", [{ title: harbour, amountMinor: 1_850_000 }]),
    ];
    const rankingOnly = composed({
      lead: { pick: "unsettled" },
      report: {
        claims,
        could_not_check: [],
        ranking: {
          items: [
            { option: harbour, reason: "price", rests_on: [0] },
            { option: lagoon, reason: "beach", rests_on: [1] },
          ],
        },
      },
      claims,
      evidence,
    });
    const tableOnly = composed({
      lead: { pick: "unsettled" },
      report: {
        claims,
        could_not_check: [],
        compared: {
          columns: ["Hotel", "Where"],
          rows: [
            { cells: [harbour, "Miramar"], claim: 0 },
            { cells: [lagoon, "Benaulim"], claim: 1 },
          ],
        },
      },
      claims,
      evidence,
    });
    expect(rankingOnly.options).toEqual([harbour, lagoon]);
    expect(tableOnly.options).toEqual([harbour, lagoon]);
    expect(tableOnly.prices).toEqual(rankingOnly.prices);
    expect(rankingOnly.prices).toHaveLength(2);
  });

  it("owes no price line to restaurants, and their short lead goes whole with no page", () => {
    const fig = "Fig Tree Kitchen";
    const salt = "Salt House";
    const result = composed({
      lead: ranked([
        [fig, "quiet, with a garden"],
        [salt, "seafood, busier"],
      ]),
      claims: [
        claim("Fig Tree Kitchen is quiet and has a garden."),
        claim("Salt House serves seafood."),
      ],
      evidence: [
        listing("table", [
          { title: fig, amountMinor: 0 },
          { title: salt, amountMinor: 0 },
        ]),
      ],
    });
    expect(result.prices).toEqual([]);
    expect(result.lines.join("\n")).not.toContain("I couldn't get a price");
    expect(result.overflow).toBeUndefined();
    expect(result.page).toBe(false);
  });

  it("a flight's price is said for its day, and the one nothing priced gets its line with no dates", () => {
    const result = composed({
      lead: ranked([
        ["Skyline Air SA 204", "₹6,400, leaves at 9:10"],
        ["Coastal Jet CJ 18", "leaves later"],
      ]),
      claims: [
        claim("Skyline Air SA 204: ₹6,400, leaves at 9:10."),
        claim("Coastal Jet CJ 18 leaves later."),
      ],
      evidence: [
        listing("flight", [
          {
            title: "Skyline Air SA 204",
            amountMinor: 640_000,
            startsAt: "2027-03-06T09:10",
          },
        ]),
      ],
    });
    expect(result.prices).toEqual([
      "I couldn't get a price for Coastal Jet CJ 18: no page I could open without signing in or booking showed one under its name.",
      "Skyline Air SA 204: ₹6,400.00 for 6 March 2027, as flight-sty.example showed it.",
    ]);
  });
});
