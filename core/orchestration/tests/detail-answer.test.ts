/**
 * OWN43 to OWN48, the cofounder's test of 2026-11-30: a strategy asked about their own product
 * came back as three thin parts, each labelled "(my suggestion)", one holding a bracket slot, one
 * cut to a clause, under a list of the worker's own research gaps, with no document. An ask that
 * needs detail is read from the brief's shape and what code settled, never from their words; a
 * judgment is said as ours once; a slot with no value never goes; a part cut to a clause is
 * dropped; and a plan may rest on what they told us. A made-up product, people and figures.
 */
import { describe, expect, it } from "vitest";
import { answerModeOf, madeThingOwed } from "../answer-mode";
import {
  cutMidSentence,
  leadLines,
  leadOfJob,
  withoutFragments,
} from "../pick";
import type { EvidenceItem, WorkerReport } from "../report";
import { personFacingClaims, personFacingGaps } from "../report";
import { holdsOpenSlot, withoutOpenSlots } from "../slots";
import { settleCarefully } from "./careful-reader";
import { leadWordsFor } from "@tests/helpers/lead-words";

const words = leadWordsFor({
  pickLead: "My pick: {{choice}}.",
  pickDoubt: "I couldn't double-check this part a second way: {{doubt}}",
  pickUnsettled:
    "I haven't named a pick, because nothing I found backs one over the others.",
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
  adviceLead:
    "These are my own suggestions, from what I read and what you told me:",
  planSteps: "The plan, step by step:",
  planStep: "{{n}}. {{step}}",
});

/** What they told us of their product, then what they asked, as a job's request holds both. */
const told =
  "We're building Loomhand, a booking assistant that pottery studios message on WhatsApp. It fills cancelled wheel slots from a waitlist. Our site is loomhand.example and 3 studios in Leeds use it.";
const ask =
  "Let's build one outreach strategy to get our first closed beta studios from a waitlist. Where is the best place to start? What is our value prop? Who do we target, where do we find testers, and how do we get our first paying studio?";
const request = `${told}\n${ask}`;

const site: EvidenceItem = {
  id: "p1",
  kind: "page",
  source: "web_fetch",
  url: "https://loomhand.example/",
  text: "Loomhand fills cancelled wheel slots from your waitlist, over WhatsApp. Join the waitlist. Studios in Leeds pay £29 a month.",
};
const forum: EvidenceItem = {
  id: "p2",
  kind: "page",
  source: "web_fetch",
  url: "https://claytalk.example/threads/no-shows",
  text: "Clay Talk forum. Studio owners in this thread say a no-show on a wheel costs them a paid slot, and that they chase waitlists by hand.",
};

const claims = [
  {
    text: "Loomhand fills cancelled wheel slots from a waitlist over WhatsApp.",
    evidence: ["p1"],
  },
  {
    text: "Studios in Leeds pay £29 a month for Loomhand.",
    evidence: ["p1"],
  },
  {
    text: "Studio owners on the Clay Talk forum say they chase waitlists by hand.",
    evidence: ["p2"],
  },
];

/** The case's shape: five questions, each a suggestion, a plan with steps, and the worker's gaps. */
function strategyReport(over: Partial<WorkerReport> = {}): WorkerReport {
  return {
    claims,
    could_not_check: [
      "Live waitlist fields, churn, demand, willingness to pay, and forum posting rules.",
    ],
    plan: {
      recommendation:
        "Start with the 3 studios in Leeds that already use Loomhand and ask each for two introductions. Aim for 40 studios by March.",
      steps: [
        "Ask the 3 studios in Leeds for a short quote on wheel slots filled.",
        "Post in the Clay Talk forum thread on no-shows with that quote.",
        "Message owners as: Saw you run classes at [studio], want your waitlist filled?",
        "Offer the first paying studio the £29 a month price for a year.",
      ],
    },
    parts: [
      {
        asked: "Where is the best place to start?",
        answer: "With the studios in Leeds that already use it.",
        detail:
          "They already pay £29 a month, so they can say what a filled slot is worth. Their word carries with other owners. A referral bonus of £50 would speed it up.",
        rests_on: [1],
        advice: true,
      },
      {
        asked: "What is our value prop?",
        answer:
          "Cancelled wheel slots filled from the waitlist, with no chasing by hand.",
        rests_on: [0, 2],
        advice: true,
      },
      {
        asked: "Who do we target?",
        answer:
          "Studio owners who run a waitlist and lose paid slots to no-shows.",
        rests_on: [],
        advice: true,
      },
      {
        asked: "Today's first move",
        answer:
          "Taking the forum first, send 10 notes to studio owners by 5pm.",
        rests_on: [2],
        advice: true,
      },
    ],
    ...over,
  };
}

function settle(report: WorkerReport, advice: readonly number[]) {
  return settleCarefully({
    report,
    stood: new Set(report.claims.map(({ text }) => text)),
    evidence: [site, forum],
    request,
    advice: new Set(advice),
  });
}

describe("a slot with no value never reaches a person (OWN45)", () => {
  it.each([
    "Saw you lead client delivery at [agency].",
    "Hi {{first_name}}, quick one.",
    "Hi {name}, quick one.",
    "Write to <owner name> first.",
    "Their price is ____ a month.",
  ])("reads %s as holding one", (line) => {
    expect(holdsOpenSlot(line)).toBe(true);
  });

  it.each([
    "See the [Clay Talk thread](https://claytalk.example/threads/no-shows) first.",
    "Studios pay £29 a month [1].",
    "Fewer than 5% cancel, and x < y.",
  ])("reads %s as holding none", (line) => {
    expect(holdsOpenSlot(line)).toBe(false);
  });

  it("drops the sentence that holds one and keeps the rest, or nothing", () => {
    expect(
      withoutOpenSlots(
        "Open with their own words. Saw you run classes at [studio]. Then ask one question."
      )
    ).toBe("Open with their own words. Then ask one question.");
    expect(withoutOpenSlots("Hi [name], saw you at [studio]")).toBe("");
  });

  it("takes it out of a finding and a gap a person reads", () => {
    expect(
      personFacingClaims([
        {
          text: "The form asks for an email. Its thanks page reads Welcome [first name].",
          evidence: ["p1"],
        },
      ])
    ).toEqual([{ text: "The form asks for an email.", evidence: ["p1"] }]);
    expect(
      personFacingGaps(["Pricing for [plan]", "Pricing outside Leeds"])
    ).toEqual(["Pricing outside Leeds"]);
  });
});

describe("a plan of ours, held to what was read and what they told us (OWN46, OWN47)", () => {
  const lead = settle(strategyReport(), [0, 1, 2, 3]);

  it("keeps each whole sentence of the recommendation that states only what stood, and drops one with a figure nobody gave", () => {
    expect(lead?.plan?.recommendation).toBe(
      "Start with the 3 studios in Leeds that already use Loomhand and ask each for two introductions."
    );
  });

  it("keeps a step whole or not at all: never one holding a slot", () => {
    expect(lead?.plan?.steps).toEqual([
      "Ask the 3 studios in Leeds for a short quote on wheel slots filled.",
      "Post in the Clay Talk forum thread on no-shows with that quote.",
      "Offer the first paying studio the £29 a month price for a year.",
    ]);
  });

  it("answers a part that rests on what they told us alone, and holds its detail sentence by sentence", () => {
    expect(lead?.parts?.[2]).toEqual({
      asked: "Who do we target?",
      answer:
        "Studio owners who run a waitlist and lose paid slots to no-shows.",
      advice: true,
    });
    expect(lead?.parts?.[0]?.detail).toBe(
      "They already pay £29 a month, so they can say what a filled slot is worth. Their word carries with other owners."
    );
  });

  it("still leaves out a suggestion whose facts were all found wrong", () => {
    const report = strategyReport();
    const wrong = settleCarefully({
      report,
      stood: new Set<string>(),
      unconfirmed: new Set<string>(),
      evidence: [site, forum],
      request,
      advice: new Set([0, 1, 2, 3]),
    });
    expect((wrong?.parts ?? []).map(({ asked }) => asked)).toEqual([
      "Who do we target?",
    ]);
  });

  it("says a name nobody gave in no sentence of a plan", () => {
    const named = settle(
      strategyReport({
        plan: {
          recommendation:
            "Ask Priya at Kiln Row to introduce you. Start with the studios in Leeds.",
        },
      }),
      [0, 1, 2, 3]
    );
    expect(named?.plan?.recommendation).toBe(
      "Start with the studios in Leeds."
    );
  });

  it("says no name opening a sentence, nor an address written bare, that nobody gave (d30-check, OWN54)", () => {
    // A plan rests on no claim, so a name its form marks (a capital inside a word) or a bare
    // address would otherwise open a sentence there unheld. Made-up names and addresses.
    const named = settle(
      strategyReport({
        plan: {
          recommendation:
            "KilnBase runs a beta list you could join. Write to hello@kilnrow.example for an intro. Start with the studios in Leeds. See loomhand.example for the price.",
          steps: [
            "Post on StudioHub where owners talk.",
            "Ask the 3 studios in Leeds for a short quote on wheel slots filled.",
          ],
        },
      }),
      [0, 1, 2, 3]
    );
    expect(named?.plan?.recommendation).toBe(
      "Start with the studios in Leeds. See loomhand.example for the price."
    );
    expect(named?.plan?.steps).toEqual([
      "Ask the 3 studios in Leeds for a short quote on wheel slots filled.",
    ]);
  });
});

describe("a plan for their own work is grounded on what they keep with us (OWN47)", () => {
  const report = strategyReport({
    plan: {
      recommendation:
        "Pitch Loomhand to the Harrogate studios Tess already knows. Start with the studios in Leeds.",
    },
  });

  it("says a sentence naming what they keep with us only where it was kept", () => {
    const kept = settleCarefully({
      report,
      stood: new Set(report.claims.map(({ text }) => text)),
      evidence: [site, forum],
      request,
      advice: new Set([0, 1, 2, 3]),
      told: ["their cofounder Tess knows the potters in Harrogate"],
    });
    expect(kept?.plan?.recommendation).toBe(
      "Pitch Loomhand to the Harrogate studios Tess already knows. Start with the studios in Leeds."
    );
    expect(settle(report, [0, 1, 2, 3])?.plan?.recommendation).toBe(
      "Start with the studios in Leeds."
    );
  });

  it("drops a sentence with a slot from a suggestion that rests on claims, keeping the rest whole", () => {
    const slotted = settle(
      strategyReport({
        parts: [
          {
            asked: "Who do we target?",
            answer:
              "Studio owners who run a waitlist. Saw you teach at [studio].",
            rests_on: [],
            advice: true,
          },
          {
            asked: "Where do we find testers?",
            answer:
              "Post in the Clay Talk forum thread on no-shows. Mention [your name] there.",
            rests_on: [1],
            advice: true,
          },
        ],
      }),
      [0, 1]
    );
    expect(slotted?.parts?.map(({ answer }) => answer)).toEqual([
      "Studio owners who run a waitlist.",
      "Post in the Clay Talk forum thread on no-shows.",
    ]);
  });
});

describe("a part cut to a clause is never sent as a fragment (OWN46)", () => {
  const report = strategyReport();
  const lead = settle(report, [0, 1, 2, 3]);

  it("knows a suggestion the hold cut inside its sentence", () => {
    expect(lead?.parts?.[3]?.answer).toBe("Taking the forum first");
    expect(
      cutMidSentence(report.parts?.[3]?.answer ?? "", "Taking the forum first")
    ).toBe(true);
    expect(
      cutMidSentence(
        "With the studios in Leeds that already use it.",
        "With the studios in Leeds that already use it."
      )
    ).toBe(false);
  });

  it("drops the part whole where nothing reads it as a whole sentence, and keeps one read as whole", () => {
    const dropped = withoutFragments(lead, report, new Set());
    expect((dropped?.parts ?? []).map(({ asked }) => asked)).toEqual([
      "Where is the best place to start?",
      "What is our value prop?",
      "Who do we target?",
    ]);
    const kept = withoutFragments(lead, report, new Set([3]));
    expect(kept?.parts?.[3]?.answer).toBe("Taking the forum first");
  });

  it("keeps the whole sentences before the cut, where there are some", () => {
    const two = strategyReport({
      parts: [
        ...(strategyReport().parts ?? []).slice(0, 3),
        {
          asked: "Today's first move",
          answer:
            "Write to the studios in Leeds. Taking the forum first, send 10 notes by 5pm.",
          rests_on: [2],
          advice: true,
        },
      ],
    });
    const settled = withoutFragments(settle(two, [0, 1, 2, 3]), two, new Set());
    expect(settled?.parts?.[3]?.answer).toBe("Write to the studios in Leeds.");
  });
});

describe("a judgment is said as ours once (OWN48)", () => {
  const report = strategyReport();
  const lead = withoutFragments(
    settle(report, [0, 1, 2, 3]),
    report,
    new Set()
  );
  const lines = leadLines(lead ?? {}, words);

  it("leads with the recommendation, then each question answered plainly, then the steps", () => {
    expect(lines).toEqual([
      "Here's what I'd do: Start with the 3 studios in Leeds that already use Loomhand and ask each for two introductions.",
      "Where is the best place to start: With the studios in Leeds that already use it.",
      "What is our value prop: Cancelled wheel slots filled from the waitlist, with no chasing by hand.",
      "Who do we target: Studio owners who run a waitlist and lose paid slots to no-shows.",
      "The plan, step by step:",
      "1. Ask the 3 studios in Leeds for a short quote on wheel slots filled.",
      "2. Post in the Clay Talk forum thread on no-shows with that quote.",
      "3. Offer the first paying studio the £29 a month price for a year.",
    ]);
  });

  it("carries no label on a line, no slot and no fragment", () => {
    const text = lines.join("\n");
    expect(text).not.toContain("(my suggestion)");
    expect(holdsOpenSlot(text)).toBe(false);
    expect(text).not.toContain("Taking the forum first");
  });

  it("says it once ahead of several suggestions where no recommendation stood, and keeps the label on one alone", () => {
    const bare = strategyReport({ plan: undefined });
    const several = withoutFragments(
      settle(bare, [0, 1, 2, 3]),
      bare,
      new Set()
    );
    const said = leadLines(several ?? {}, words);
    expect(said[0]).toBe(words.adviceLead);
    expect(said.filter((line) => line.includes("suggestion"))).toHaveLength(1);
    const one = strategyReport({
      plan: undefined,
      parts: [
        {
          asked: "What does it do?",
          answer: "It fills slots.",
          rests_on: [0],
        },
        ...(strategyReport().parts ?? []).slice(1, 2),
      ],
    });
    expect(leadLines(settle(one, [1]) ?? {}, words)[1]).toBe(
      "What is our value prop (my suggestion): Cancelled wheel slots filled from the waitlist, with no chasing by hand."
    );
  });

  it("keeps one worker's plan as the job's", () => {
    expect(leadOfJob([lead, undefined])?.plan).toEqual(lead?.plan);
  });
});

describe("which asks need detail, from the brief and what code settled (OWN43, OWN44)", () => {
  const report = strategyReport();
  const lead = withoutFragments(
    settle(report, [0, 1, 2, 3]),
    report,
    new Set()
  );
  const job = {
    rootKind: "research",
    workerKinds: ["research"],
    recordsRows: 0,
  };

  it("answers a plan in full, whether the brief read it so or the worker handed one back", () => {
    expect(answerModeOf({ ...job, leads: [undefined], answer: "plan" })).toBe(
      "full"
    );
    expect(answerModeOf({ ...job, leads: [lead] })).toBe("full");
    expect(answerModeOf({ ...job, leads: [undefined] })).toBe("short");
  });

  it("owes a document to a plan, to several deep questions at once and to a brief read as a plan", () => {
    expect(
      madeThingOwed({ ...job, leads: [lead], askedDepth: "analysis" })
    ).toBe("document");
    expect(
      madeThingOwed({
        ...job,
        leads: [undefined],
        answer: "plan",
        depth: "analysis",
        askedDepth: "analysis",
      })
    ).toBe("document");
    expect(
      madeThingOwed({
        ...job,
        depth: "analysis",
        leads: [
          {
            parts: lead?.parts?.map((part) => ({ ...part, advice: undefined })),
          },
        ],
      })
    ).toBe("document");
  });

  // The held-out check (p4): a quick ask where two suggestions stood, or an evening plan, got a PDF,
  // since OWN53 gated only several parts and OWN52 raised every plan's depth (OWN66).
  it("owes no document to a plan or two suggestions read at the everyday depth", () => {
    expect(madeThingOwed({ ...job, leads: [lead], askedDepth: "quick" })).toBe(
      "none"
    );
    expect(madeThingOwed({ ...job, leads: [lead], depth: "quick" })).toBe(
      "none"
    );
    // A plan's brief, whose depth OWN52 raised to an analysis, as it was asked: quick.
    expect(
      madeThingOwed({
        ...job,
        leads: [undefined],
        answer: "plan",
        depth: "analysis",
        askedDepth: "quick",
      })
    ).toBe("none");
    // The words still come complete, in the full shape; and with no brief, nothing read it as
    // quick, so a plan that stood still gets its document.
    expect(answerModeOf({ ...job, leads: [lead] })).toBe("full");
    expect(madeThingOwed({ ...job, leads: [lead] })).toBe("document");
  });

  it("owes no document to two quick facts asked together (d30-check, OWN53)", () => {
    // "When does it open, and is there parking?": several parts, each a fact, at the everyday
    // depth. A small ask keeps its words alone, or the file a long answer gets as before.
    const facts = {
      parts: [
        { asked: "When does it open?", answer: "It opens at 9am." },
        { asked: "Is there parking?", answer: "There is a car park." },
      ],
    };
    expect(madeThingOwed({ ...job, leads: [facts] })).toBe("none");
    expect(madeThingOwed({ ...job, leads: [facts], depth: "quick" })).toBe(
      "none"
    );
    expect(madeThingOwed({ ...job, leads: [facts], depth: "analysis" })).toBe(
      "document"
    );
  });

  it("owes a deep dive and a comparison their page, or a document where none can be made", () => {
    expect(
      madeThingOwed({ ...job, leads: [undefined], depth: "analysis" })
    ).toBe("page");
    expect(madeThingOwed({ ...job, leads: [undefined], answer: "table" })).toBe(
      "page"
    );
  });

  it("owes none to a quick single answer, a card's job or a read of their own records", () => {
    expect(madeThingOwed({ ...job, leads: [undefined] })).toBe("none");
    expect(
      madeThingOwed({
        rootKind: "shopping",
        workerKinds: ["shopping"],
        leads: [lead],
      })
    ).toBe("none");
    expect(
      madeThingOwed({
        rootKind: "connector",
        workerKinds: ["connector"],
        leads: [lead],
        answer: "plan",
      })
    ).toBe("none");
  });
});
