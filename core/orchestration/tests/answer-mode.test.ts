/**
 * OWN5: a deep dive or a research answer is complete in the chat, in one fixed shape, held to one
 * message and not to the everyday two bubbles. The shape is decided by the job's kinds and what code
 * settled, never by their words. Made-up sectors and figures.
 */
import { describe, expect, it } from "vitest";
import { fullAnswer, openerHolds } from "../fan-in";
import { answerModeOf } from "../answer-mode";

const part = {
  basis:
    "Ranked by how clearly the value proposition fits and how few rivals serve them.",
  ranked: [
    "Where I'd start, best first:",
    "1. Disability support providers: 21,400 registered, up 14% in 2025.",
    "2. Aged care: 2,700 approved providers, most with no booking system.",
    "3. Not-for-profits: 60,000 charities employ staff.",
    "4. Childcare operators: 9,100 services.",
  ],
  skip: "I'd skip Allied health: Brightside already sells there.",
  table: ["• should not show beside a ranking"],
  facts: ["Fees for providers are set by the scheme each July."],
  doubted: [
    "I couldn't double-check this part a second way: Most use paper rosters.",
  ],
};

/** The line for lines past the room that are on no page, by how many. */
function leftOut(count: number) {
  return `${String(count)} more lower down didn't fit in this one message.`;
}

describe("a full answer, in one message (OWN5)", () => {
  it("keeps what tells of a kept health need under the opener, whole, past any room, and says it once (OWN26)", () => {
    const need = part.facts[0] ?? "";
    const many = {
      ...part,
      facts: [
        need,
        ...Array.from(
          { length: 30 },
          (_, at) => `Fact ${String(at)}: ${"x".repeat(90)}.`
        ),
      ],
    };
    const told =
      "I couldn't find out: Peanut cross-contact cannot be ruled out.";
    const { text, cut } = fullAnswer({
      opener: "Four groups stand out, disability support first.",
      pinned: [told, need],
      openerStays: true,
      parts: [many],
      readLines: [],
      most: 900,
      restOnPage: "The rest is on the page.",
      leftOut,
    });
    expect(cut).toBe(true);
    const lines = text.split("\n");
    expect(lines.slice(0, 3)).toEqual([
      "Four groups stand out, disability support first.",
      told,
      need,
    ]);
    expect(lines.filter((line) => line === need)).toHaveLength(1);
    expect(text.length).toBeLessThanOrEqual(900);
  });

  it("says its lines in a fixed order, complete, with no 'Want the rest?'", () => {
    const { text, cut } = fullAnswer({
      opener: "Four groups stand out, disability support first.",
      parts: [part],
      caveat:
        "One thing I couldn't see: whether you already have clients there.",
      readLines: [],
      sources: "Sources: https://a.example/1 https://b.example/2",
      next: "Want me to build a target list next: 20 to 30 named providers?",
      most: 3800,
      restOnPage: "The rest is on the page.",
    });
    expect(cut).toBe(false);
    expect(text.split("\n")).toEqual([
      "Four groups stand out, disability support first.",
      part.basis,
      ...part.ranked,
      part.skip,
      ...part.facts,
      ...part.doubted,
      "One thing I couldn't see: whether you already have clients there.",
      "Sources: https://a.example/1 https://b.example/2",
      "Want me to build a target list next: 20 to 30 named providers?",
    ]);
    expect(text).not.toContain("Want the rest?");
    expect(text).not.toContain("should not show");
  });

  it("heads each part of a plan, and moves the other facts to the page past one message's room", () => {
    const long = {
      ...part,
      facts: Array.from(
        { length: 40 },
        (_, at) => `Fact ${String(at)}: ${"x".repeat(90)}.`
      ),
    };
    const { text, cut } = fullAnswer({
      parts: [
        { ...long, heading: "Company", onPage: true },
        { ...part, heading: "People" },
      ],
      readLines: [
        "From your Outlook: 640 messages you wrote and 862 that came in, 3 March 2025 to today.",
      ],
      next: "Want me to draft short notes to the top 3 in your Outlook? Nothing goes until you say so.",
      most: 3800,
      restOnPage: "The rest is on the page.",
    });
    expect(cut).toBe(true);
    expect(text.length).toBeLessThanOrEqual(3800);
    expect(text).toContain("Company:");
    expect(text).toContain("People:");
    expect(text).toContain("The rest is on the page.");
    expect(text.split("\n").at(-1)).toBe(
      "Want me to draft short notes to the top 3 in your Outlook? Nothing goes until you say so."
    );
    expect(text).toContain("From your Outlook: 640 messages");
  });

  // The step's cold check (full.mts): past the room once the facts had gone, the text was cut at
  // 3,800 characters mid-figure, and the caveat, the read's line, the sources and the next step
  // went with it; and a connector part's facts were said to be on a page made without them.
  it("never cuts a line: the lowest-ranked items leave whole, and the read's line, the sources and the next step stay", () => {
    const people = {
      heading: "People",
      ranked: [
        "Where I'd start, best first:",
        ...Array.from(
          { length: 10 },
          (_, k) =>
            `${String(k + 1)}. Person Number${String.fromCharCode(65 + k)} (company${String(k)}.example): their mail of 12 August 2026 still has no answer from you; 14 email threads before 1 June 2026 and 2 since; your last mail to them is dated 3 July 2026. One of your warmest two-way relationships before June, and the thread they started is still open, so a short note reads naturally.`
        ),
      ],
      items: 10,
      table: [],
      facts: [],
      doubted: [],
    };
    const segments = {
      heading: "Segments",
      ranked: [
        "Where I'd start, best first:",
        ...Array.from(
          { length: 4 },
          (_, k) =>
            `${String(k + 1)}. Segment ${String(k)}: about 12,400 businesses in 2024-25 by the official count, and no provider in the first pages lists a plan for them, so it is the clearest gap to start with.`
        ),
      ],
      items: 4,
      table: [],
      facts: Array.from(
        { length: 6 },
        (_, k) =>
          `Company fact ${String(k)}: it was founded in 2019 and lists 40 staff on its own site, serving clinics in three states.`
      ),
      doubted: [],
      onPage: true,
    };
    const tail = {
      caveat: "One thing I couldn't see: mail filed outside your inbox.",
      readLines: [
        "From your Outlook: 1000 messages you wrote and 1000 that came in, 4 September 2026 to today. That is as far back as the read reached.",
      ],
      sources: "Sources: https://example.com/a https://example.com/b",
      next: "Want me to draft short notes to the top 3 in your Outlook? Nothing goes until you say so.",
    };
    const { text, cut } = fullAnswer({
      opener:
        "Here is who has gone quiet, best first, and what your company does.",
      parts: [people, segments],
      ...tail,
      most: 3800,
      restOnPage: "The rest is on the page.",
      leftOut,
    });
    expect(cut).toBe(true);
    expect(text.length).toBeLessThanOrEqual(3800);
    const every = new Set([
      "Here is who has gone quiet, best first, and what your company does.",
      "People:",
      "Segments:",
      ...people.ranked,
      ...segments.ranked,
      ...segments.facts,
      tail.caveat,
      ...tail.readLines,
      tail.sources,
      tail.next,
      "The rest is on the page.",
    ]);
    const lines = text.split("\n");
    // Every line said is a whole line, or the one that says how many did not fit.
    expect(
      lines.filter(
        (line) => !every.has(line) && !/^\d+ more lower down/u.test(line)
      )
    ).toEqual([]);
    for (const kept of [
      tail.caveat,
      ...tail.readLines,
      tail.sources,
      tail.next,
    ]) {
      expect(lines).toContain(kept);
    }
    // The top of each ranking stays, and what left lowest first.
    expect(lines).toContain(people.ranked[1]);
    expect(lines).toContain(segments.ranked[1]);
    // People's rows are on no page: they are said as not fitting, never as on the page.
    expect(lines.some((line) => /^\d+ more lower down/u.test(line))).toBe(true);
  });

  it("says nothing of a page for a part of their own records whose facts did not fit", () => {
    const { text } = fullAnswer({
      parts: [
        {
          ...part,
          heading: "People",
          facts: Array.from(
            { length: 40 },
            (_, at) => `Fact ${String(at)}: ${"x".repeat(90)}.`
          ),
        },
      ],
      readLines: [],
      most: 1500,
      restOnPage: "The rest is on the page.",
      leftOut: (count) => `${String(count)} more didn't fit.`,
    });
    expect(text).not.toContain("The rest is on the page.");
    expect(text).toMatch(/^\d+ more didn't fit\.$/mu);
    expect(text.length).toBeLessThanOrEqual(1500);
  });

  it("holds an opener to the lines' own figures and names", () => {
    const lines = [...part.ranked, part.skip];
    const request = "Which sectors in Australia should we go after first?";
    // A count in words is held by form (sc-fix): one of the counts our code told the opener, or
    // stated with the same word after it.
    const counts = {
      ranked: 4,
      listed: 0,
      skipped: 1,
      rows: 0,
      facts: 1,
      parts: 0,
      from: "what was read for them",
    } as const;
    // What changed (fd-close, OWN197): a count of ours stands only named by our opener's own word
    // for it or by a noun of their request, so "Four sectors" and "Four options" stand, and "Four
    // groups", a noun nothing proves names the options ranked, is held as any other plural noun
    // ("4 stars", "2 beds") is.
    for (const opener of [
      "Four sectors stand out, disability support first.",
      "Four options stand out, disability support first.",
    ]) {
      expect(
        openerHolds({ opener, lines, request, mostWords: 35, counts })
      ).toBe(true);
    }
    expect(
      openerHolds({
        opener: "Four groups stand out, disability support first.",
        lines,
        request,
        mostWords: 35,
        counts,
      })
    ).toBe(false);
    expect(
      openerHolds({
        opener: "Four groups stand out, disability support first.",
        lines,
        request,
        mostWords: 35,
      })
    ).toBe(false);
    expect(
      openerHolds({
        opener: "Six groups stand out, disability support first.",
        lines,
        request,
        mostWords: 35,
        counts,
      })
    ).toBe(false);
    // The one reader (sc-fix): a figure the lines write with another word after it never stands.
    expect(
      openerHolds({
        opener: "Here are your 3 picks under $50.",
        lines: ["Plan A is $500 a year."],
        request: "rank 3 plans",
        mostWords: 35,
      })
    ).toBe(false);
    expect(
      openerHolds({
        opener: "Plan A is the cheapest at $50 a month.",
        lines: ["Plan A is $50 a year."],
        request: "rank 3 plans",
        mostWords: 35,
      })
    ).toBe(false);
    expect(
      openerHolds({
        opener: "Plan A saves ninety a month.",
        lines: ["Plan A is $500 a year."],
        request: "rank 3 plans",
        mostWords: 35,
      })
    ).toBe(false);
    expect(
      openerHolds({
        opener: "Five groups stand out, 30% of them in Queensland.",
        lines,
        request,
        mostWords: 35,
      })
    ).toBe(false);
    expect(
      openerHolds({
        opener: "Start with Harbourview Care, then the rest.",
        lines,
        request,
        mostWords: 35,
      })
    ).toBe(false);
    expect(
      openerHolds({
        opener: "I've emailed the top four for you.",
        lines,
        request,
        mostWords: 35,
      })
    ).toBe(false);
    expect(
      openerHolds({
        opener: Array.from({ length: 36 }, () => "word").join(" "),
        lines,
        request,
        mostWords: 35,
      })
    ).toBe(false);
  });
});

describe("which shape an answer takes (OWN5)", () => {
  it("says a comparison planned across options whole, so every option is in the chat (DDD2)", () => {
    const compared = { pick: "unsettled" as const, compared: true as const };
    expect(
      answerModeOf({
        rootKind: "research",
        workerKinds: ["research", "research"],
        leads: [compared, undefined],
        recordsRows: 0,
      })
    ).toBe("full");
    expect(
      answerModeOf({
        rootKind: "research",
        workerKinds: ["research", "research"],
        leads: [{ pick: "unsettled" as const }, undefined],
        recordsRows: 0,
      })
    ).toBe("short");
  });

  it("is full for ranked research, an analysis, a long answer and a plan reading their records, and short for shopping, flights, browsers and code", () => {
    const research = {
      rootKind: "research",
      workerKinds: ["research"],
      recordsRows: 0,
    };
    const ranked = { ranking: { items: [{ option: "A", reason: "B" }] } };
    expect(answerModeOf({ ...research, leads: [ranked] })).toBe("full");
    expect(answerModeOf({ ...research, leads: [], depth: "analysis" })).toBe(
      "full"
    );
    expect(answerModeOf({ ...research, leads: [], answer: "table" })).toBe(
      "full"
    );
    expect(
      answerModeOf({
        ...research,
        workerKinds: ["connector", "research"],
        leads: [],
      })
    ).toBe("full");
    // A plain lookup keeps its pick, its composed sentences and its page (SXS1-4).
    expect(answerModeOf({ ...research, leads: [{ pick: "unsettled" }] })).toBe(
      "short"
    );
    for (const kind of ["shopping", "flight", "browser"]) {
      expect(
        answerModeOf({
          rootKind: kind,
          workerKinds: [kind],
          leads: [ranked],
          recordsRows: 0,
        })
      ).toBe("short");
    }
    // A code job that ranked what its code worked out is full (OWN63, the held-out check's H17).
    expect(
      answerModeOf({
        rootKind: "code",
        workerKinds: ["code"],
        leads: [ranked],
        recordsRows: 0,
      })
    ).toBe("full");
    expect(
      answerModeOf({
        rootKind: "code",
        workerKinds: ["code"],
        leads: [undefined],
        recordsRows: 0,
      })
    ).toBe("short");
    // A plan with a card's part keeps its cards.
    expect(
      answerModeOf({
        ...research,
        workerKinds: ["flight", "research"],
        leads: [ranked],
      })
    ).toBe("short");
  });

  it("is full for a connector job with a ranking, three rows of their records, or a brief read as a list", () => {
    const connector = { rootKind: "connector", workerKinds: ["connector"] };
    expect(answerModeOf({ ...connector, leads: [], recordsRows: 2 })).toBe(
      "short"
    );
    expect(answerModeOf({ ...connector, leads: [], recordsRows: 3 })).toBe(
      "full"
    );
    expect(
      answerModeOf({
        ...connector,
        leads: [{ ranking: { items: [{ option: "A", reason: "B" }] } }],
        recordsRows: 0,
      })
    ).toBe("full");
    expect(
      answerModeOf({ ...connector, leads: [], recordsRows: 0, answer: "list" })
    ).toBe("full");
    expect(
      answerModeOf({
        ...connector,
        leads: [],
        recordsRows: 0,
        answer: "one_answer",
      })
    ).toBe("short");
  });
});
