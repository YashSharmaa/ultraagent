/**
 * A second look, pure (decisions SLK1 to SLK14): its open points typed from the judge's result and
 * our own evidence, what decides whether it speaks, and "soon" read by code from a date. The Delhi
 * bag case is the fixture; every page and address in it is made up.
 */
import { seedPrompts } from "@tests/helpers/prompts";
import { describe, expect, it } from "vitest";
import { heldFigureLine } from "../../compute/figures";
import { nameHeldBy } from "../pick";
import {
  actsByOf,
  bearingDataOf,
  bearingQuestionFor,
  callMayGoOut,
  decideByCode,
  isCallOnly,
  isSoon,
  openPointsOf,
  readBearing,
  readWhich,
  secondLookEligible,
  secondLookStateSchema,
  secondLookText,
  whichQuestionFor,
} from "../second-look";
import type { JudgedView } from "../second-look";
import {
  airlinePage,
  delhiLabel,
  delhiRequest,
  leadClaim,
  lookKept,
  sourceEvidence,
  sourceJudged,
} from "../../../tests/fixtures/second-look/delhi-bag";

// 14 Nov 2026, 10:00 in Sydney.
const now = Date.parse("2026-11-13T23:00:00Z");
const zone = "Australia/Sydney";

const points = (
  judged: readonly (JudgedView | undefined)[],
  request = delhiRequest,
  more: {
    readonly call?: boolean;
    readonly mostPoints?: number;
    readonly told?: (text: string) => boolean;
    readonly names?: (name: string) => boolean;
    readonly uncut?: boolean;
  } = {}
) =>
  openPointsOf({
    judged,
    evidence: sourceEvidence,
    request,
    now,
    zone,
    mostPoints: more.mostPoints ?? 3,
    // Every word of the answer reached them, as each case here takes it (SXR3I-92).
    heard: {
      told: more.told ?? (() => true),
      names: more.names ?? more.told ?? (() => true),
      uncut: more.uncut ?? true,
    },
    // Public-web research, as each case here takes it unless it says otherwise (SLK32).
    call: more.call ?? true,
  });

/** A ranked answer whose every fact stood (OWN4): three options, a skip, their facts as claims. */
const ranked: JudgedView = {
  kept: [
    { text: "Option A's registry lists 40 sites.", evidence: ["epage1"] },
    { text: "Option B opened in March.", evidence: ["esearch1"] },
  ],
  hedged: [],
  couldNotCheck: [],
  honest: false,
  lead: {
    ranking: {
      items: [
        {
          option: "Option A",
          reason: "it is the largest",
          facts: ["Option A's registry lists 40 sites."],
        },
        {
          option: "Option B",
          reason: "it is the newest",
          facts: ["Option B opened in March."],
        },
        { option: "Option C", reason: "it is the cheapest" },
        { option: "Option D", reason: "it is the closest" },
      ],
      skip: { option: "Option E", reason: "it has closed" },
    },
  },
};

const root = {
  kind: "research",
  originTurnKey: "turn-1",
  status: "done" as const,
  stopReason: null,
};

describe("which jobs may queue a second look (SLK2)", () => {
  it("a research job someone asked for that ended done may", () => {
    expect(secondLookEligible(root)).toBeUndefined();
    expect(secondLookEligible({ ...root, kind: "flight" })).toBeUndefined();
  });

  it("never mail or code, a chain's leg, a second look itself, or one answered in the turn", () => {
    expect(secondLookEligible({ ...root, kind: "connector" })).toBe("kind");
    expect(secondLookEligible({ ...root, kind: "code" })).toBe("kind");
    expect(
      secondLookEligible({ ...root, originTurnKey: "chain:abc:1:1" })
    ).toBe("origin");
    expect(
      secondLookEligible({ ...root, originTurnKey: "second-look:abc" })
    ).toBe("origin");
    expect(
      secondLookEligible({ ...root, stopReason: "answered_in_turn" })
    ).toBe("answered_in_turn");
    expect(secondLookEligible({ ...root, status: "failed" })).toBe("status");
  });
});

describe("its open points, typed (SLK5 to SLK7)", () => {
  it("the Delhi answer gives exactly one point: the lead rests, dated, on the airline's page", () => {
    const found = points([sourceJudged]);
    expect(found).toEqual([
      {
        id: "p1",
        kind: "lead_rests",
        said: leadClaim.text,
        sources: [airlinePage, "https://delhi-airport.example/transfers"],
        actsBy: "2026-11-16",
      },
    ]);
    // Typed and closed: the state it goes in parses.
    expect(
      secondLookStateSchema.safeParse({
        v: 1,
        state: "queued",
        points: found,
        request: delhiRequest,
        label: delhiLabel,
        sourceKind: "flight",
        queuedAt: new Date(now).toISOString(),
        notBefore: new Date(now).toISOString(),
        expiresAt: new Date(now).toISOString(),
      }).success
    ).toBe(true);
  });

  it("an answer where everything stood gives none", () => {
    expect(
      points([
        {
          kept: [leadClaim],
          hedged: [],
          couldNotCheck: [],
          honest: false,
        },
      ])
    ).toEqual([]);
  });

  it("a claim on a fare card alone is a watch's business, and is left out", () => {
    const found = points([sourceJudged]);
    expect(found.some((point) => point.said.includes("A$540"))).toBe(false);
  });

  it("a gap we told them of, the one thing that would change it, and nothing confirmed each count", () => {
    expect(
      points([
        {
          kept: [],
          hedged: [],
          couldNotCheck: ["whether the lounge takes walk-ins"],
          question: "Which terminal do you land at?",
          honest: true,
        },
      ]).map(({ kind }) => kind)
    ).toEqual(["could_not_check", "depends", "nothing_stood"]);
  });

  it("a gap about our own machinery is never a point", () => {
    expect(
      points([
        {
          kept: [{ text: "It stood.", evidence: [] }],
          hedged: [],
          couldNotCheck: ["the evidence_id e1a2b3c was missing"],
          honest: false,
        },
      ])
    ).toEqual([]);
  });

  it("only the gap and the question the answer said: the first of each, of their ask (SLK24)", () => {
    // The answer says its first gap of their ask and its first question, and no other (resultWords'
    // `unsettled` and `question`): a look at what was never said would settle nothing we told them.
    const found = points(
      [
        {
          kept: [{ text: "It stood.", evidence: [] }],
          hedged: [],
          couldNotCheck: [
            heldFigureLine,
            "whether the lounge takes walk-ins",
            "whether the airport train runs late",
          ],
          question: "Which terminal do you land at?",
          honest: false,
        },
        {
          kept: [],
          hedged: [],
          couldNotCheck: ["the gate"],
          question: "Is it a one-way ticket?",
          honest: false,
        },
      ],
      "A question with no date."
    );
    expect(found.map(({ kind, said }) => [kind, said])).toEqual([
      ["could_not_check", "whether the lounge takes walk-ins"],
      ["depends", "Which terminal do you land at?"],
    ]);
  });

  it("at most three, the lead first and dated ones first within a kind", () => {
    const many: JudgedView = {
      kept: [],
      hedged: [
        { text: "The lounge opens at 6.", evidence: [] },
        { text: "The transfer desk is on level 2 on 16 Nov.", evidence: [] },
        leadClaim,
        { text: "Security takes about 40 minutes.", evidence: [] },
      ],
      couldNotCheck: ["the gate"],
      honest: false,
      lead: { pick: { doubts: [leadClaim.text] } },
    };
    const found = points([many], "A question with no date.");
    expect(found.map(({ id }) => id)).toEqual(["p1", "p2", "p3"]);
    expect(found[0]?.kind).toBe("lead_rests");
    expect(found[1]?.said).toContain("level 2");
    expect(found[1]?.actsBy).toBe("2026-11-16");
  });

  it("reads the day they act on by code, on their clock, never a past one", () => {
    expect(actsByOf("on 16 Nov", now, zone)).toBe("2026-11-16");
    expect(actsByOf("no day at all", now, zone)).toBeUndefined();
  });

  it("a ranking that stood and was told gives one call: the first three in order with reasons, then the skip (SLK31)", () => {
    const found = points([ranked], "A question with no date.");
    expect(found).toEqual([
      {
        id: "p1",
        kind: "call",
        said: [
          "1. Option A: it is the largest",
          "2. Option B: it is the newest",
          "3. Option C: it is the cheapest",
          "Skip: Option E: it has closed",
        ].join("\n"),
        sources: [airlinePage, "https://delhi-airport.example/transfers"],
      },
    ]);
  });

  it("an item that is a row of their records is never in a call", () => {
    const withRows: JudgedView = {
      ...ranked,
      lead: {
        ranking: {
          items: [
            { option: "Option A", reason: "it is the largest" },
            { option: "Dana Smith", line: "Dana Smith, last mail 3 Nov" },
            { option: "Lee Wong", row: "r2", reason: "quiet longest" },
          ],
        },
      },
    };
    const [call] = points([withRows], "A question with no date.");
    expect(call?.said).toBe("1. Option A: it is the largest");
    // Only rows: no call at all.
    expect(
      points(
        [
          {
            ...ranked,
            lead: {
              ranking: {
                items: [{ option: "Dana Smith", line: "Dana Smith" }],
              },
            },
          },
        ],
        "A question with no date."
      )
    ).toEqual([]);
  });

  it("an option the words that landed do not hold is left out, and none told gives no call", () => {
    const landed = "1. Option A, then Option C.";
    const [call] = points([ranked], "A question with no date.", {
      told: (text) => landed.includes(text),
    });
    // Its reasons go, as a marked fact does, since nothing of the answer was cut by its shape.
    expect(call?.said).toBe(
      "1. Option A: it is the largest\n3. Option C: it is the cheapest"
    );
    expect(
      points([ranked], "A question with no date.", { told: () => false })
    ).toEqual([]);
  });

  it("a settled pick on facts that stood is a call; a pick resting on a marked fact is the lead's point alone", () => {
    const picked: JudgedView = {
      kept: [{ text: "Option A opened in March.", evidence: ["epage1"] }],
      hedged: [],
      couldNotCheck: [],
      honest: false,
      lead: {
        pick: {
          choice: "Option A",
          reason: "it is the newest",
          facts: ["Option A opened in March."],
          doubts: [],
        },
      },
    };
    expect(points([picked], "A question with no date.")).toEqual([
      {
        id: "p1",
        kind: "call",
        said: "Pick: Option A: it is the newest",
        sources: [airlinePage],
      },
    ]);
    expect(points([sourceJudged]).map(({ kind }) => kind)).toEqual([
      "lead_rests",
    ]);
  });

  it("an option is held only where the words that landed name it as whole words (SLK37)", () => {
    const of = (landed: string, options: readonly string[]) =>
      points(
        [
          {
            ...ranked,
            lead: {
              ranking: { items: options.map((option) => ({ option })) },
            },
          },
        ],
        "A question with no date.",
        {
          told: (text) => lettersOf(landed).includes(lettersOf(text)),
          names: (name) => nameHeldBy(landed, name),
        }
      )[0]?.said;
    // 'Ola' and 'Lar' are letter for letter inside 'solar'; 'Ion' inside 'Notion'.
    expect(
      of(
        "My order: 1. Uber, cheapest on the airport run. The solar tariff ends soon.",
        ["Uber", "Ola", "Lar"]
      )
    ).toBe("1. Uber");
    expect(of("1. Notion. 2. Obsidian.", ["Notion", "Ion", "Obsidian"])).toBe(
      "1. Notion\n3. Obsidian"
    );
    expect(
      of("Book the Hilton; it is the closest.", [
        "Hilton",
        "Hilton Garden Inn",
        "Ibis",
      ])
    ).toBe("1. Hilton");
  });

  it("a pick whose choice the words that landed never named is no call", () => {
    const picked: JudgedView = {
      ...ranked,
      lead: {
        pick: { choice: "Option A", reason: "it is the newest", doubts: [] },
      },
    };
    expect(
      points([picked], "A question with no date.", {
        names: (name) => name !== "Option A",
      })
    ).toEqual([]);
  });

  it("with the answer cut, a reason the words that landed do not hold is left off its line", () => {
    const [call] = points([ranked], "A question with no date.", {
      told: (text) => text !== "it is the largest",
      names: () => true,
      uncut: false,
    });
    expect(call?.said.split("\n").slice(0, 2)).toEqual([
      "1. Option A",
      "2. Option B: it is the newest",
    ]);
  });

  it("a skip with no ranked option told is no call", () => {
    expect(
      points([ranked], "A question with no date.", {
        names: (name) => name === "Option E",
      })
    ).toEqual([]);
  });

  it("whole lines only: three long options give the one line that fits", () => {
    const long = "x".repeat(466);
    const [call] = points(
      [
        {
          ...ranked,
          lead: {
            ranking: {
              items: ["Option A", "Option B", "Option C"].map((option) => ({
                option,
                reason: long,
              })),
            },
          },
        },
      ],
      "A question with no date."
    );
    expect(call?.said).toBe(`1. Option A: ${long}`);
  });

  it("a fact the lead keeps in the words a person reads still finds its claim's page", () => {
    const twoLines: JudgedView = {
      kept: [
        {
          text: "Option A opened in March.\nIt lists 40 sites.",
          evidence: ["epage1"],
        },
      ],
      hedged: [],
      couldNotCheck: [],
      honest: false,
      lead: {
        pick: {
          choice: "Option A",
          reason: "it is the newest",
          facts: ["Option A opened in March. It lists 40 sites."],
          doubts: [],
        },
      },
    };
    expect(points([twoLines], "A question with no date.")[0]?.sources).toEqual([
      airlinePage,
    ]);
  });

  it("a look is on our call alone only where its every point is the call", () => {
    expect(isCallOnly([{ kind: "call" }])).toBe(true);
    expect(isCallOnly([{ kind: "lead_rests" }, { kind: "call" }])).toBe(false);
    expect(isCallOnly([])).toBe(false);
  });

  it("no call where the job was not public-web research alone", () => {
    expect(
      points([ranked], "A question with no date.", { call: false })
    ).toEqual([]);
  });

  it("a marked lead beside a ranking: the lead's point first, then the call, and the call is cut first", () => {
    const both: JudgedView = {
      ...ranked,
      hedged: [leadClaim],
      lead: {
        ...ranked.lead,
        pick: { doubts: [leadClaim.text] },
      },
    };
    expect(points([both]).map(({ kind }) => kind)).toEqual([
      "lead_rests",
      "call",
    ]);
    expect(
      points([both], delhiRequest, { mostPoints: 1 }).map(({ kind }) => kind)
    ).toEqual(["lead_rests"]);
  });
});

describe("which jobs' calls may go to the public web (SLK32)", () => {
  const page = { kind: "page" as const, source: "web_fetch" };
  it("research that read the web alone, their own words from the message included", () => {
    expect(
      callMayGoOut({
        rootKind: "research",
        workerKinds: ["research", "research"],
        evidence: [page, { kind: "their_file", source: "their_words" }],
      })
    ).toBe(true);
  });

  it("never a flight, shop or browser job, a plan with a connector part, their records, a file or code over it", () => {
    for (const rootKind of ["flight", "shopping", "browser", "connector"]) {
      expect(
        callMayGoOut({ rootKind, workerKinds: [rootKind], evidence: [page] })
      ).toBe(false);
    }
    // The root's own kind, apart from its parts': a flight, shop or browser root with research parts.
    for (const rootKind of ["flight", "shopping", "browser"]) {
      expect(
        callMayGoOut({ rootKind, workerKinds: ["research"], evidence: [page] })
      ).toBe(false);
    }
    expect(
      callMayGoOut({
        rootKind: "research",
        workerKinds: ["research", "connector"],
        evidence: [page],
      })
    ).toBe(false);
    for (const item of [
      { kind: "connector" as const, source: "tally" },
      { kind: "their_file" as const, source: "their_files" },
      { kind: "execution" as const, source: "run_code" },
    ]) {
      expect(
        callMayGoOut({
          rootKind: "research",
          workerKinds: ["research"],
          evidence: [page, item],
        })
      ).toBe(false);
    }
  });
});

const answer = (value: string, probability?: number) => [
  { id: "second_look_bearing", value, probability },
];

describe("whether it speaks: code first, one typed question, fails closed (SLK7, SLK8)", () => {
  const dated = [{ actsBy: "2026-11-16", kind: "lead_rests" as const }];

  it("what we said, contradicted by the new pages, is a correction", () => {
    expect(
      decideByCode({
        done: true,
        kept: 2,
        points: dated,
        now,
        zone,
        saidStates: ["contradicted"],
      })
    ).toEqual({ verdict: "send", bearing: "corrects" });
  });

  it("all of it supported means it only agrees with us, and parks", () => {
    expect(
      decideByCode({
        done: true,
        kept: 1,
        points: dated,
        now,
        zone,
        saidStates: ["supported"],
      })
    ).toEqual({ verdict: "park", why: "confirmed" });
  });

  it("nothing kept, or not done, parks; every day past parks as too late", () => {
    expect(
      decideByCode({
        done: false,
        kept: 2,
        points: dated,
        now,
        zone,
        saidStates: [],
      })
    ).toEqual({ verdict: "park", why: "nothing_stood" });
    expect(
      decideByCode({
        done: true,
        kept: 0,
        points: dated,
        now,
        zone,
        saidStates: [],
      })
    ).toEqual({ verdict: "park", why: "nothing_stood" });
    expect(
      decideByCode({
        done: true,
        kept: 2,
        points: [{ actsBy: "2026-11-10", kind: "lead_rests" }],
        now,
        zone,
        saidStates: ["contradicted"],
      })
    ).toEqual({ verdict: "park", why: "too_late" });
  });

  it("silent on what we said asks the one question", () => {
    expect(
      decideByCode({
        done: true,
        kept: 2,
        points: dated,
        now,
        zone,
        saidStates: ["silent"],
      })
    ).toEqual({ verdict: "ask", mayCorrect: true });
  });

  it("the answer sends only at 0.7 or above, and same, unsure or none parks", () => {
    expect(readBearing(answer("changes_plan", 0.7), 0.7, true)).toEqual({
      verdict: "send",
      bearing: "changes_plan",
    });
    expect(readBearing(answer("corrects", 0.69), 0.7, true)).toEqual({
      verdict: "park",
      why: "unsure",
    });
    expect(readBearing(answer("corrects"), 0.7, true)).toEqual({
      verdict: "park",
      why: "unsure",
    });
    expect(readBearing(answer("same", 0.99), 0.7, true)).toEqual({
      verdict: "park",
      why: "same",
    });
    expect(readBearing(answer("nothing_new", 0.99), 0.7, true)).toEqual({
      verdict: "park",
      why: "no_change",
    });
    expect(readBearing(undefined, 0.7, true)).toEqual({
      verdict: "park",
      why: "unsure",
    });
  });
});

describe("only what we told them as a fact can be corrected (SLK15)", () => {
  const gap = {
    kind: "could_not_check" as const,
    actsBy: "2026-11-16",
    said: "We couldn't check whether the bag is checked through in Delhi.",
  };
  const depends = {
    kind: "depends" as const,
    said: "Is it one ticket or two?",
  };
  const nothing = { kind: "nothing_stood" as const, said: delhiRequest };
  const lead = { kind: "lead_rests" as const, said: leadClaim.text };

  it("a gap, a question or nothing stood, 'contradicted', is never a correction: the one question, without one", () => {
    for (const point of [gap, depends, nothing]) {
      expect(
        decideByCode({
          done: true,
          kept: 2,
          points: [point],
          now,
          zone,
          saidStates: ["contradicted"],
        })
      ).toEqual({ verdict: "ask", mayCorrect: false });
    }
  });

  it("a fact we said, contradicted beside a gap, is still a correction", () => {
    expect(
      decideByCode({
        done: true,
        kept: 2,
        points: [lead, gap],
        now,
        zone,
        saidStates: ["contradicted"],
      })
    ).toEqual({ verdict: "send", bearing: "corrects" });
  });

  it("facts all supported with a gap left asks whether it changes their plan, never whether it corrects", () => {
    expect(
      decideByCode({
        done: true,
        kept: 2,
        points: [lead, gap],
        now,
        zone,
        saidStates: ["supported"],
      })
    ).toEqual({ verdict: "ask", mayCorrect: false });
  });

  it("where nothing may be corrected the question offers no 'corrects', and one read anyway parks", () => {
    expect(
      bearingQuestionFor(seedPrompts, false).options.map(({ value }) => value)
    ).not.toContain("corrects");
    expect(
      bearingQuestionFor(seedPrompts, true).options.map(({ value }) => value)
    ).toContain("corrects");
    expect(readBearing(answer("corrects", 0.99), 0.7, false)).toEqual({
      verdict: "park",
      why: "unsure",
    });
    expect(readBearing(answer("changes_plan", 0.9), 0.7, false)).toEqual({
      verdict: "send",
      bearing: "changes_plan",
    });
  });

  it("the question reads gaps and questions as open, never as something we said", () => {
    const data = bearingDataOf({
      asked: delhiRequest,
      points: [lead, gap, depends, nothing],
      found: ["found"],
      mayCorrect: true,
    });
    expect(data.said).toEqual([lead.said]);
    expect(data.found).toEqual([{ id: "f1", text: "found" }]);
    expect(data.open).toEqual([gap.said, depends.said]);
    expect(JSON.stringify(data.said)).not.toContain("couldn't check");
  });

  const call = {
    kind: "call" as const,
    said: "1. Option A: it is the largest\n2. Option B: it is the newest",
  };

  it("our call alone, 'contradicted', is never a correction: the one question, without one (SLK33)", () => {
    const decided = decideByCode({
      done: true,
      kept: 2,
      points: [call],
      now,
      zone,
      saidStates: ["contradicted"],
    });
    expect(decided).toEqual({ verdict: "ask", mayCorrect: false });
    // And a 'corrects' read anyway for it parks.
    expect(readBearing(answer("corrects", 0.99), 0.7, false)).toEqual({
      verdict: "park",
      why: "unsure",
    });
    // A fact we said beside it, all supported, still never asks whether it corrects.
    expect(
      decideByCode({
        done: true,
        kept: 2,
        points: [lead, call],
        now,
        zone,
        saidStates: ["supported"],
      })
    ).toEqual({ verdict: "ask", mayCorrect: false });
  });

  it("the question reads our call as `call`, never as something we said or something open", () => {
    const data = bearingDataOf({
      asked: delhiRequest,
      points: [lead, gap, call],
      found: ["found"],
      mayCorrect: false,
    });
    expect(data.call).toEqual([call.said]);
    expect(data.said).toEqual([lead.said]);
    expect(data.open).toEqual([gap.said]);
  });

  it("a question that may answer 'corrects' is never shown our call (SLK39)", () => {
    const data = bearingDataOf({
      asked: delhiRequest,
      points: [lead, gap, call],
      found: ["B closed in 2025."],
      mayCorrect: true,
    });
    expect(data.call).toEqual([]);
    expect(data.said).toEqual([lead.said]);
    expect(data.open).toEqual([gap.said]);
    expect(JSON.stringify(data)).not.toContain("Option A");
  });

  it("the question without 'corrects' says what `call` is, and that it may move or skip one", () => {
    const open = bearingQuestionFor(seedPrompts, false);
    expect(open.prompt.text).toContain("`call`");
    expect(
      open.options.find(({ value }) => value === "changes_plan")?.description
        ?.text
    ).toContain("an option in `call` should move or be skipped");
    expect(
      whichQuestionFor(seedPrompts, "changes_plan", 2).prompt.text
    ).toContain("an option in `call` should move or be skipped");
  });
});

describe("soon, by code from a date (SLK9)", () => {
  const soon = (
    actsBy: string | undefined,
    bearing: "corrects" | "changes_plan" = "corrects",
    at = now
  ) =>
    isSoon({
      bearing,
      points: [actsBy === undefined ? {} : { actsBy }],
      now: at,
      zone,
      soonHours: 48,
    });

  it("a correction of something they act on within 48 hours is soon", () => {
    expect(soon("2026-11-16")).toBe(true);
    expect(soon("2026-11-14")).toBe(true);
  });

  it("past 48 hours, with no day, or not a correction, it is not", () => {
    expect(soon("2026-11-17")).toBe(false);
    expect(soon(undefined)).toBe(false);
    expect(soon("2026-11-16", "changes_plan")).toBe(false);
  });

  it("exactly 48 hours before the day starts is still soon, a minute more is not", () => {
    const dayStart = Date.parse("2026-11-15T13:00:00Z"); // 16 Nov 00:00 in Sydney.
    expect(soon("2026-11-16", "corrects", dayStart - 48 * 3_600_000)).toBe(
      true
    );
    expect(
      soon("2026-11-16", "corrects", dayStart - 48 * 3_600_000 - 60_000)
    ).toBe(false);
  });
});

describe("the one message (SLK10)", () => {
  it("leads with the correction, then the one claim that corrects it, then its source on its own last line", () => {
    const text = secondLookText({
      lead: "One correction on {{label}}.",
      label: delhiLabel,
      claim: lookKept[0]?.text ?? "",
      source: airlinePage,
      most: 1500,
    });
    expect(
      text?.startsWith(
        "One correction on your Delhi flight. The airline's own baggage policy"
      )
    ).toBe(true);
    expect(text?.split("\n")).toHaveLength(2);
    expect(text?.split("\n").at(-1)).toBe(airlinePage);
    // That claim alone: nothing else that stood rides with it.
    expect(text).not.toContain(lookKept[1]?.text ?? "-");
  });

  it("with no source our code read, or nothing that stood, there is no message (SLK16)", () => {
    const base = {
      lead: "One correction on {{label}}.",
      label: delhiLabel,
      claim: lookKept[0]?.text ?? "",
      most: 1500,
    };
    expect(secondLookText({ ...base, source: undefined })).toBeUndefined();
    expect(secondLookText({ ...base, source: "" })).toBeUndefined();
    expect(
      secondLookText({ ...base, source: "javascript:alert(1)" })
    ).toBeUndefined();
    expect(
      secondLookText({ ...base, claim: " ", source: airlinePage })
    ).toBeUndefined();
  });

  it("its source line is never cut by the length cap", () => {
    const text = secondLookText({
      lead: "One correction on {{label}}.",
      label: delhiLabel,
      claim: "x".repeat(2000),
      source: airlinePage,
      most: 300,
    });
    expect(text?.length).toBeLessThanOrEqual(300);
    expect(text?.split("\n").at(-1)).toBe(airlinePage);
  });
});

const pick = (value: string, probability?: number) => [
  { id: "second_look_which", value, probability },
];

describe("the claim the message is built from (SLK19)", () => {
  it("offers each claim that stood by its id, and none, asked in the bearing's own terms", () => {
    const corrects = whichQuestionFor(seedPrompts, "corrects", 3);
    expect(corrects.options.map(({ value }) => value)).toEqual([
      "f1",
      "f2",
      "f3",
      "none",
    ]);
    expect(corrects.prompt.text).toMatch(
      /shows that a fact in `said` is wrong/u
    );
    const settles = whichQuestionFor(seedPrompts, "changes_plan", 1);
    expect(settles.options.map(({ value }) => value)).toEqual(["f1", "none"]);
    expect(settles.prompt.text).toMatch(
      /settles something in `said` or `open`/u
    );
    expect(settles.prompt.text).not.toMatch(/is wrong/u);
  });

  it("reads an offered id at the bar as that claim's place, and anything else as no pick", () => {
    expect(readWhich(pick("f3", 0.7), 3, 0.7)).toBe(2);
    expect(readWhich(pick("f1", 0.95), 3, 0.7)).toBe(0);
    expect(readWhich(pick("f3", 0.69), 3, 0.7)).toBeUndefined();
    expect(readWhich(pick("f3"), 3, 0.7)).toBeUndefined();
    expect(readWhich(pick("none", 0.99), 3, 0.7)).toBeUndefined();
    expect(readWhich(pick("f4", 0.99), 3, 0.7)).toBeUndefined();
    expect(readWhich(pick("p1", 0.99), 3, 0.7)).toBeUndefined();
    expect(readWhich(undefined, 3, 0.7)).toBeUndefined();
    expect(
      readWhich(
        [
          {
            id: "second_look_which",
            value: "f1",
            probability: 0.9,
            refused: true,
          },
        ],
        3,
        0.7
      )
    ).toBeUndefined();
  });
});

/** Letters and digits alone, as the send's record finds one text inside another. */
const lettersOf = (text: string) =>
  text.toLowerCase().replaceAll(/[^\p{L}\p{N}]+/gu, "");

describe("a point is only what reached them (SXR3I-92)", () => {
  const heardOf = (landed: string, uncut = false) => ({
    told: (text: string) => lettersOf(landed).includes(lettersOf(text)),
    names: (name: string) => nameHeldBy(landed, name),
    uncut,
  });
  const pointsHeard = (
    judged: readonly JudgedView[],
    heard: ReturnType<typeof heardOf>
  ) =>
    openPointsOf({
      judged,
      evidence: sourceEvidence,
      request: "pick me a thai place for dinner in koramangala tonight",
      now,
      zone,
      mostPoints: 3,
      heard,
      // Public-web research, as each case here takes it (SLK32).
      call: true,
    });
  const allergy: JudgedView = {
    kept: [{ text: "Thai Lotus is at Plot 32, Quillon Road.", evidence: [] }],
    hedged: [],
    couldNotCheck: ["Peanut cross-contact cannot be ruled out."],
    honest: false,
  };

  it("a gap the shape cut to the page is never said to have been told: rerun 2's record", () => {
    // What reached the phone on gate 3's rerun 2: the pick, a refused site and the marker.
    const landed = [
      "My pick: Thai Lotus. Thai Lotus is at Plot 32, Quillon Road.",
      "I couldn't get into reviews.example, so it isn't in this: https://www.reviews.example/x",
      "I couldn't double-check all of this a second way, so take the parts I couldn't as my best reading.",
    ].join("\n\n");
    expect(pointsHeard([allergy], heardOf(landed))).toEqual([]);
  });

  it("a gap that went with the words is a point", () => {
    const landed =
      "My pick: Thai Lotus.\nI couldn't find out: Peanut cross-contact cannot be ruled out.";
    expect(
      pointsHeard([allergy], heardOf(landed)).map(({ kind, said }) => [
        kind,
        said,
      ])
    ).toEqual([
      ["could_not_check", "Peanut cross-contact cannot be ruled out."],
    ]);
  });

  it("a fact we said with its marker counts where its words landed, or nothing of the answer was cut", () => {
    // Cut, and not in what landed: no point.
    expect(pointsHeard([sourceJudged], heardOf("My pick: the 07:40."))).toEqual(
      []
    );
    // In what landed, word for word: its point.
    expect(
      pointsHeard([sourceJudged], heardOf(`Yes. ${leadClaim.text}`)).map(
        ({ kind }) => kind
      )
    ).toEqual(["lead_rests"]);
    // In the composer's own words, with nothing of the answer cut: its point, as before.
    expect(
      pointsHeard([sourceJudged], heardOf("Reworded.", true)).map(
        ({ kind }) => kind
      )
    ).toEqual(["lead_rests"]);
    // Nothing cut still never counts a gap our words did not say.
    expect(
      pointsHeard([allergy], heardOf("My pick: Thai Lotus.", true))
    ).toEqual([]);
  });

  it("nothing that stood is a point whatever landed: it carries their own request", () => {
    expect(
      pointsHeard(
        [{ kept: [], hedged: [], couldNotCheck: [], honest: true }],
        heardOf("")
      ).map(({ kind }) => kind)
    ).toEqual(["nothing_stood"]);
  });
});
