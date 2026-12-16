/**
 * STY17, from a hotel ask on v0.33.24: two hotels typed by link,
 * a dated stay, "Pick one.", and the worker could read only one hotel's own side. The answer said
 * "I haven't named a pick", gave no price line for either and made no page. The message and the
 * hotels' facts, pages and ids are made up.
 */
import { describe, expect, it } from "vitest";
import { madeThingOwed } from "../answer-mode";
import {
  aboutKey,
  carriedByTheirLink,
  leadLines,
  pickOnWhatWasRead,
  settleLead,
  theirLinks,
} from "../pick";
import {
  optionsWeighed,
  priceLines,
  staySearchEvidence,
  withWeighed,
} from "../priced";
import type { EvidenceItem, WorkerReport } from "../report";
import { researchPageRequest } from "../../pages/research";
import { leadWordsFor } from "@tests/helpers/lead-words";

const message =
  "Which of these should I book for two nights in early March, two adults? https://www.tidewell.example/en-us/hotels/gtw-goa-tidewell-resort-and-spa/overview/ or https://www.kaihotels.example/en-in/hotels/kai-lumiera-goa Pick one.";

const kai = "Kai Lumiera Resort & Spa, Goa";
const tidewell = "Goa Tidewell Resort & Spa";

const evidence: readonly EvidenceItem[] = [
  {
    id: "search",
    kind: "tool_result",
    source: "hotel_search",
    text: staySearchEvidence({
      place: "Goa",
      checkIn: "2027-03-04",
      checkOut: "2027-03-06",
      adults: 2,
    }),
  },
  {
    id: "kai-page",
    kind: "page",
    source: "browser",
    url: "https://www.kaihotels.example/en-in/hotels/kai-lumiera-goa",
    text: "Kai Lumiera Resort & Spa, Goa sits on Benaulim beach, with an outdoor pool and a spa.",
  },
];

const kaiFact =
  "Kai Lumiera Resort & Spa, Goa sits on Benaulim beach, with an outdoor pool and a spa.";

/** What the worker handed back, in shape: the two side by side, the Tidewell unread, no pick. */
const report: WorkerReport = {
  claims: [{ text: kaiFact, evidence: ["kai-page"] }],
  could_not_check: ["Tidewell's beach access and amenities"],
  compared: {
    kind: "stay",
    columns: ["Hotel", "Beach"],
    rows: [
      { cells: [kai, "Benaulim beach"], claim: 0 },
      { cells: [tidewell, "Not read"], claim: 0 },
    ],
  },
};

const words = leadWordsFor();

const stood = new Set([kaiFact]);
/** The decision layer's clear yes that the Kai's finding is about the Kai (OWN74). */
const about = new Set([aboutKey(kai, kaiFact)]);
const priceWords = {
  priceNotFound:
    "I couldn't get a price for {{option}}{{when}}: no page I could open without signing in or booking showed one under its name.",
  pricedAs: "{{option}}: {{price}}{{when}}, as {{site}} showed it.",
};

describe("a pick asked between two hotels given by link (STY17)", () => {
  it("reads both typed links, one for each site, and ties each hotel to its own link", () => {
    expect(theirLinks(message).map(({ site }) => site)).toEqual([
      "tidewell.example",
      "kaihotels.example",
    ]);
    expect(carriedByTheirLink(tidewell, message)).toBe(true);
    expect(carriedByTheirLink(kai, message)).toBe(true);
    // A name only a worker wrote is no option of theirs.
    expect(carriedByTheirLink("The Mirra Goa", message)).toBe(false);
  });

  it("before: its shape settles to no pick, which is what the ask got", () => {
    const lead = settleLead({ report, stood, evidence, request: message });
    expect(lead?.pick).toBe("unsettled");
  });

  it("makes the pick on what was read of the one hotel whose own page was read, and says what it could not read", () => {
    const leaning = pickOnWhatWasRead({
      report,
      request: message,
      stood,
      unconfirmed: new Set(),
      evidence,
    });
    expect(leaning?.unread).toEqual([tidewell]);
    expect(leaning?.report.pick?.choice).toBe(kai);
    const lead = settleLead({
      report: leaning?.report ?? report,
      stood,
      evidence,
      request: message,
      about,
    });
    const pick = lead?.pick;
    expect(pick !== undefined && pick !== "unsettled").toBe(true);
    if (lead === undefined || pick === undefined || pick === "unsettled") {
      return;
    }
    const [line] = leadLines(
      { ...lead, pick: { ...pick, unread: leaning?.unread } },
      words
    );
    // What it could not read is said in the pick's first words, which a cut message keeps.
    expect(
      line?.startsWith(
        `My pick: ${kai}, though I couldn't read enough about ${tidewell} to compare.`
      )
    ).toBe(true);
    expect(line).toContain("Benaulim beach");
  });

  it("picks nothing where nothing was read of either, or both were read", () => {
    const none = { ...report, claims: [{ text: kaiFact, evidence: [] }] };
    expect(
      pickOnWhatWasRead({
        report: none,
        request: message,
        stood,
        unconfirmed: new Set(),
        evidence,
      })
    ).toBeUndefined();
    const both: WorkerReport = {
      ...report,
      claims: [
        ...report.claims,
        {
          text: "Goa Tidewell Resort & Spa has a pool facing Vainguinim beach.",
          evidence: ["kai-page"],
        },
      ],
    };
    expect(
      pickOnWhatWasRead({
        report: both,
        request: message,
        stood: new Set([...stood, both.claims[1]?.text ?? ""]),
        unconfirmed: new Set(),
        evidence,
      })
    ).toBeUndefined();
  });

  it("says the next thing we can do after no pick where one was asked", () => {
    const [line] = leadLines({ pick: "unsettled", pickDemanded: true }, words);
    expect(line).toBe(
      "I haven't named a pick, because nothing I found backs one over the others. Tell me what matters most to you, or where else to read about them, and I'll choose."
    );
  });

  it("a worker that set nothing side by side still owes the pick or its line, by their links", () => {
    const bare: WorkerReport = { claims: report.claims, could_not_check: [] };
    expect(
      settleLead({ report: bare, stood, evidence, request: message })?.pick
    ).toBe("unsettled");
  });

  it("weighs both hotels they named, so each gets its price line or the line it has none", () => {
    const lead = settleLead({ report, stood, evidence, request: message });
    const named = (option: string) => option === kai;
    // Before: only the hotel a finding names was weighed, so no price line went at all.
    expect(optionsWeighed(lead, report, named)).toEqual([kai]);
    const options = optionsWeighed(lead, report, named, message);
    expect(options).toEqual([kai, tidewell]);
    const lines = priceLines({
      options,
      kept: report.claims,
      evidence,
      names: (option, text) => text.includes(option.split(",")[0] ?? ""),
      words: priceWords,
    });
    expect(lines).toEqual([
      `I couldn't get a price for ${kai} for 4 to 6 March 2027: no page I could open without signing in or booking showed one under its name.`,
      `I couldn't get a price for ${tidewell} for 4 to 6 March 2027: no page I could open without signing in or booking showed one under its name.`,
    ]);
  });

  it("names a linked hotel the worker never named by its site", () => {
    const lead = settleLead({
      report: { ...report, compared: undefined },
      stood,
      evidence,
      request: message,
    });
    expect(
      optionsWeighed(
        lead,
        { ...report, compared: undefined },
        (option) => option === kai,
        message
      )
    ).toEqual(["tidewell.example", "kaihotels.example"]);
  });

  it("owes the page, a card for each hotel, however short, of a browser job too", () => {
    const lead = withWeighed(
      settleLead({ report, stood, evidence, request: message }),
      {
        options: [kai, tidewell],
        prices: [
          `I couldn't get a price for ${tidewell} for 4 to 6 March 2027: no page I could open without signing in or booking showed one under its name.`,
        ],
      }
    );
    expect(
      madeThingOwed({
        rootKind: "browser",
        workerKinds: ["browser"],
        leads: [lead],
      })
    ).toBe("choice");
    // Before STY17 a browser job's ask was owed nothing made; a pick with no price asked keeps
    // its own form (PCM1).
    expect(
      madeThingOwed({
        rootKind: "browser",
        workerKinds: ["browser"],
        leads: [{ ...lead, options: undefined }],
      })
    ).toBe("none");
    expect(
      madeThingOwed({
        rootKind: "browser",
        workerKinds: ["browser"],
        leads: [{ ...lead, prices: undefined }],
      })
    ).toBe("none");
    const page = researchPageRequest({
      title: "Goa hotel for two",
      request: message,
      kept: report.claims,
      hedged: [],
      couldNotCheck: report.could_not_check,
      evidence,
      unchecked: false,
      lead,
      leadWords: words,
      words: {
        found: "What I found",
        compared: "What I compared",
        doubted: "Not double-checked:",
        gap: "I couldn't find out: {{gap}}.",
        asked: "What you asked",
        checkedNote: "Checked",
        uncheckedNote: "Unchecked",
      },
    });
    const cards = page.sections
      .flatMap(({ blocks }) => blocks ?? [])
      .flatMap((block) => (block.type === "cards" ? block.cards : []))
      .map(({ title }) => title);
    expect(cards).toEqual([kai, tidewell]);
  });
});

/** Shapes a real person hits beside this one, through the same code (the cold check of STY17). */
describe("a pick asked between linked options, other shapes (STY17)", () => {
  const mirra = "The Mirra Goa";
  const three = `${message.replace(" Pick one.", "")} or https://www.themirra.example/goa/the-mirra-goa Pick one.`;

  it("three hotels by link, one read: the pick names both it could not read", () => {
    const threeWay: WorkerReport = {
      ...report,
      compared: {
        kind: "stay",
        columns: ["Hotel", "Beach"],
        rows: [
          { cells: [kai, "Benaulim beach"], claim: 0 },
          { cells: [tidewell, "Not read"], claim: 0 },
          { cells: [mirra, "Not read"], claim: 0 },
        ],
      },
    };
    const leaning = pickOnWhatWasRead({
      report: threeWay,
      request: three,
      stood,
      unconfirmed: new Set(),
      evidence,
    });
    expect(leaning?.report.pick?.choice).toBe(kai);
    expect(leaning?.unread).toEqual([tidewell, mirra]);
  });

  it("an unread option only the worker named is no option of theirs: no pick on one side's read", () => {
    const own: WorkerReport = {
      ...report,
      compared: {
        kind: "stay",
        columns: ["Hotel", "Beach"],
        rows: [
          { cells: [kai, "Benaulim beach"], claim: 0 },
          { cells: [mirra, "Not read"], claim: 0 },
        ],
      },
    };
    expect(
      pickOnWhatWasRead({
        report: own,
        request: message,
        stood,
        unconfirmed: new Set(),
        evidence,
      })
    ).toBeUndefined();
  });

  it("an unread option said with its marker is no option nothing was read of", () => {
    const marked = "Goa Tidewell Resort & Spa is on Vainguinim beach.";
    const hedged: WorkerReport = {
      ...report,
      claims: [...report.claims, { text: marked, evidence: [] }],
    };
    expect(
      pickOnWhatWasRead({
        report: hedged,
        request: message,
        stood,
        unconfirmed: new Set([marked]),
        evidence,
      })
    ).toBeUndefined();
  });

  it("a fact that stood on nothing read makes no pick", () => {
    expect(
      pickOnWhatWasRead({
        report: {
          ...report,
          claims: [{ text: kaiFact, evidence: ["search"] }],
        },
        request: message,
        stood,
        unconfirmed: new Set(),
        evidence: [
          {
            id: "search",
            kind: "tool_result",
            source: "hotel_search",
            text: "",
          },
          ...evidence.slice(1),
        ],
      })
    ).toBeUndefined();
  });

  it("a worker's own pick is kept as it named it", () => {
    const picked: WorkerReport = {
      ...report,
      pick: { choice: tidewell, reason: "beach", rests_on: [0] },
    };
    expect(
      pickOnWhatWasRead({
        report: picked,
        request: message,
        stood,
        unconfirmed: new Set(),
        evidence,
      })
    ).toBeUndefined();
  });

  it("an ask with no links of theirs makes no pick on one side's read", () => {
    expect(
      pickOnWhatWasRead({
        report,
        request:
          "Which of the Goa Tidewell Resort & Spa or the Kai Lumiera should I book in early March? Pick one.",
        stood,
        unconfirmed: new Set(),
        evidence,
      })
    ).toBeUndefined();
  });
});
