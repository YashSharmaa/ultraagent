import { seedPrompts } from "@tests/helpers/prompts";
import { describe, expect, it } from "vitest";
import { workerKinds } from "../kinds";
import {
  decideReservation,
  decideStep,
  shareOfBudget,
  stepCostMicros,
} from "../limits";
import { grantTools, taintAfter } from "../permissions";
import { lastSaidWasAboutWork, readTaskCommand, statusLines } from "../words";
import {
  isOpenTask,
  mayMove,
  openTaskStatuses,
  statusesThatMayMoveTo,
  taskAddress,
  taskStatuses,
} from "../task";

const limits = { chatHeadroom: 0.1, minBudgetMicros: 20_000 };
const ceiling = {
  ceilingMicros: 100_000,
  window: "day",
  degradeAt: 0.8,
  degradeRoutes: {},
  unknownCallMicros: 5000,
} as const;

describe("a task's moves", () => {
  it("never leaves an end, so each task has one terminal event", () => {
    for (const end of ["done", "failed", "cancelled"] as const) {
      for (const to of taskStatuses) expect(mayMove(end, to)).toBe(false);
    }
  });

  it("can be cancelled from every open status", () => {
    for (const from of openTaskStatuses) {
      expect(isOpenTask(from)).toBe(true);
      expect(mayMove(from, "cancelled")).toBe(true);
    }
    expect(statusesThatMayMoveTo("cancelled")).toEqual([...openTaskStatuses]);
  });

  it("only reaches done through the judge", () => {
    expect(statusesThatMayMoveTo("done")).toEqual(["judging"]);
  });

  it("gives each try an address of its own", () => {
    expect(taskAddress("t1", 1)).not.toBe(taskAddress("t1", 2));
  });
});

describe("money put aside before work starts", () => {
  it("lets parallel workers on one ceiling spend no more than it allows, all told", () => {
    let spokenForMicros = 0;
    const granted: number[] = [];
    for (let job = 0; job < 12; job += 1) {
      const decision = decideReservation({
        askedMicros: 30_000,
        ceiling,
        spent: { knownMicros: 0, unknownCalls: 0 },
        spokenForMicros,
        limits,
      });
      if (decision.outcome === "granted") {
        granted.push(decision.budgetMicros);
        spokenForMicros += decision.budgetMicros;
      }
    }
    // Twelve reading one total would each have seen 100,000 free.
    expect(granted.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(90_000);
    expect(granted.length).toBeLessThan(12);
  });

  it("counts a call nobody could price as the market says, not as zero", () => {
    const decision = decideReservation({
      askedMicros: 30_000,
      ceiling,
      spent: { knownMicros: 0, unknownCalls: 16 },
      spokenForMicros: 0,
      limits,
    });
    expect(decision).toEqual({ outcome: "refused", reason: "ceiling" });
  });

  it("grants what was asked where a market has no ceiling", () => {
    expect(
      decideReservation({
        askedMicros: 30_000,
        ceiling: undefined,
        spent: { knownMicros: 10 ** 9, unknownCalls: 0 },
        spokenForMicros: 0,
        limits,
      })
    ).toEqual({ outcome: "granted", budgetMicros: 30_000 });
  });

  it("splits a budget into shares", () => {
    expect(shareOfBudget(100, 3)).toBe(33);
    expect(shareOfBudget(100, 0)).toBe(100);
  });
});

describe("a worker's next step", () => {
  const base = {
    now: 0,
    stepsUsed: 0,
    stepLimit: 10,
    deadlineAt: 60_000,
    spentMicros: 0,
    budgetMicros: 100_000,
    stepMarginMicros: 5000,
    wrapUpMs: 5000,
  };

  it("stops at the wall clock, the step limit and the budget", () => {
    expect(decideStep({ ...base, now: 60_000 })).toEqual({
      action: "stop",
      reason: "deadline",
    });
    expect(decideStep({ ...base, stepsUsed: 10 })).toEqual({
      action: "stop",
      reason: "steps",
    });
    // Only a budget wholly spent stops it with nothing; short of that it writes up (SC6).
    expect(decideStep({ ...base, spentMicros: 100_000 })).toEqual({
      action: "stop",
      reason: "budget",
    });
    expect(decideStep({ ...base, spentMicros: 96_000 }).action).toBe("wrap_up");
  });

  it("never runs from go past its budget on the cot-shopping run's numbers (SC6)", () => {
    // 2026-11-08: three parts of 56,804 each; one step on the worker's route with its searches
    // cost about 29,700, then 20,000 more, and a 10,000 margin let it go on and stop with nothing.
    const cot = {
      ...base,
      stepLimit: 12,
      budgetMicros: 56_804,
      stepMarginMicros: 10_000,
    };
    expect(decideStep(cot).action).toBe("go");
    const afterOne = decideStep({ ...cot, stepsUsed: 1, spentMicros: 29_700 });
    expect(afterOne.action).toBe("wrap_up");
    // Even a step that cost more than measured leaves the write-up, not a stop.
    expect(
      decideStep({ ...cot, stepsUsed: 2, spentMicros: 50_692 }).action
    ).toBe("wrap_up");
  });

  it("measures a step from what this worker's steps have cost", () => {
    expect(
      stepCostMicros({ stepsUsed: 0, spentMicros: 0, stepMarginMicros: 10_000 })
    ).toBe(10_000);
    expect(
      stepCostMicros({
        stepsUsed: 2,
        spentMicros: 50_000,
        stepMarginMicros: 10_000,
      })
    ).toBe(25_000);
    expect(
      stepCostMicros({
        stepsUsed: 4,
        spentMicros: 8000,
        stepMarginMicros: 10_000,
      })
    ).toBe(10_000);
  });

  it("sizes a shopping job for a 3-to-5-product comparison, apart from research (SC5, SC6)", () => {
    const { shopping, research } = workerKinds;
    // About 8 steps at up to 25k each with their searches, so 200k, with a round to spare.
    expect(shopping.budgetMicros).toBeGreaterThanOrEqual(8 * 25_000);
    expect(shopping.stepLimit).toBeGreaterThanOrEqual(12);
    expect(shopping.tools).toEqual(
      expect.arrayContaining(["show_photo", "report_options", "finish_task"])
    );
    expect(research.tools).toEqual(
      expect.arrayContaining(["show_photo", "report_options"])
    );
    // It holds the browser since SXSY3-1 (run 12: no price from Flipkart or Croma), and a browser
    // can click, so it is no longer read-only: a dead one resumes as a browser job does (NL2).
    expect(shopping.tools).toEqual(
      expect.arrayContaining(["run_browser", "eve__task_wait"])
    );
    expect(shopping.readOnly).toBe(false);
    // Every kind that holds a browser is one a retry could press twice in.
    expect(
      Object.values(workerKinds)
        .filter((kind) => kind.tools.some((tool) => tool === "run_browser"))
        .map((kind) => kind.readOnly)
    ).not.toContain(true);
  });

  it("leaves one call to write up what it has when close to a limit", () => {
    expect(decideStep({ ...base, stepsUsed: 9 }).action).toBe("wrap_up");
    expect(decideStep({ ...base, now: 56_000 }).action).toBe("wrap_up");
    expect(decideStep({ ...base, spentMicros: 91_000 }).action).toBe("wrap_up");
    expect(decideStep(base).action).toBe("go");
  });
});

describe("restrict-only children", () => {
  it("holds nothing its parent lacks, and nothing the market does not offer", () => {
    const grant = grantTools({
      wanted: workerKinds.browser.tools,
      offered: (tool) => tool !== "web_fetch",
      parent: ["web_search", "web_fetch"],
    });
    expect(grant).toEqual(["web_search", "finish_task"]);
  });

  it("always keeps the way to finish, and nothing else is a given", () => {
    expect(
      grantTools({ wanted: workerKinds.research.tools, offered: () => false })
    ).toEqual(["finish_task"]);
  });

  it("carries a child's taint up to its parent and never down", () => {
    expect(taintAfter({ parent: false, children: [false, true] })).toBe(true);
    expect(taintAfter({ parent: false, children: [] })).toBe(false);
  });
});

describe("what a person says about work under way", () => {
  it("reads status and cancel that, in English and Hinglish, and nothing longer", () => {
    expect(readTaskCommand("status?")).toEqual({ kind: "status" });
    expect(readTaskCommand("kya hua")).toEqual({ kind: "status" });
    expect(readTaskCommand("cancel that")).toEqual({
      kind: "cancel",
      all: false,
      vague: false,
    });
    expect(readTaskCommand("cancel everything")).toEqual({
      kind: "cancel",
      all: true,
      vague: false,
    });
    expect(readTaskCommand("band karo")).toEqual({
      kind: "cancel",
      all: false,
      vague: false,
    });
    expect(readTaskCommand("stop the search")).toMatchObject({
      kind: "cancel",
      vague: false,
    });
    // Could be about anything, so it only stops work that was plainly what they meant.
    expect(readTaskCommand("nvm")).toEqual({
      kind: "cancel",
      all: false,
      vague: true,
    });
    expect(lastSaidWasAboutWork("result:abc")).toBe(true);
    expect(lastSaidWasAboutWork("turn-1:reply:task-abc")).toBe(true);
    expect(lastSaidWasAboutWork("turn-2:reply")).toBe(false);
    expect(lastSaidWasAboutWork(undefined)).toBe(false);
    expect(
      readTaskCommand("cancel that and book the 9am instead")
    ).toBeUndefined();
  });

  it("answers status in at most five lines, one per open task", () => {
    const copy = {
      statusQueued: "{{label}} queued",
      statusRunning: "{{label}} running",
      statusAsking: "{{label}} asking",
      statusChecking: "{{label}} checking",
      statusMore: "and {{count}} more",
      silence: "still on {{label}}",
    };
    const tasks = Array.from({ length: 7 }, (_, index) => ({
      id: `task-${String(index)}`,
      label: `job ${String(index)}`,
      status: "running" as const,
      createdAt: index,
    }));
    expect(statusLines(tasks.slice(0, 3), 10, copy)).toHaveLength(3);
    const many = statusLines(tasks, 10, copy);
    expect(many).toHaveLength(5);
    expect(many.at(-1)).toBe("and 3 more");
  });
});

describe("what a person may read of the gaps (audit of wave 3c, VA5)", () => {
  it("drops a gap about our tools, ids or pictures, and keeps one about the job", async () => {
    const { personFacingGaps } = await import("../report");
    expect(
      personFacingGaps([
        "Screenshot captures yielded evidence IDs but no deliverable image artifacts",
        "the evidence_id for the fare page was missing",
        "page-3f9a2c1b0d was not readable",
        "whether the fare includes checked bags",
      ])
    ).toEqual(["whether the fare includes checked bags"]);
  });
});

describe("only the judged summary reaches the person (recheck of VA5, decision VB2)", () => {
  it("drops the screenshot, image, attachment and stand-in wording the recheck found", async () => {
    const { personFacingGaps } = await import("../report");
    expect(
      personFacingGaps([
        "Review screenshot capture was reported, but no accessible artifact link was returned",
        "Comparison and review screenshots were captured, but usable private artifact URLs were not returned",
        "Screenshot was captured but no shareable image was returned",
        "Screenshot attachment unavailable",
        "the browser used fixed stand-ins to reach review despite the request not to invent traveler information",
        "Review link: http://www.trip.com/flights/review?f=AI300&name=Standin+Placeholder&email=stand-in%40example.com",
        "neither browser remains open",
        "whether the fare includes checked bags",
      ])
    ).toEqual(["whether the fare includes checked bags"]);
  });

  it("takes a stand-in link and a sentence about the machinery out of a claim, and drops one with nothing left", async () => {
    const { personFacingClaims } = await import("../report");
    expect(
      personFacingClaims([
        {
          text: "Trip.com's review page shows US$612.00 to pay: http://www.trip.com/flights/review?f=AI300&name=Standin+Placeholder .",
          evidence: ["e1"],
        },
        {
          text: "Placeholder details were used to reach review.",
          evidence: [],
        },
        { text: "Evidence ids e9x2k1 back the fare.", evidence: [] },
        {
          text: "Trip.com review was reached using fixed placeholder name and email. It showed $612.00 including taxes and a Pay now button, which was not pressed.",
          evidence: ["e3"],
        },
        {
          text: "MakeMyTrip lists AI 300 at US$612: https://www.makemytrip.com/f/ai300",
          evidence: ["e2"],
        },
      ]).map((claim) => claim.text)
    ).toEqual([
      "Trip.com's review page shows US$612.00 to pay.",
      "It showed $612.00 including taxes and a Pay now button, which was not pressed.",
      "MakeMyTrip lists AI 300 at US$612: https://www.makemytrip.com/f/ai300",
    ]);
  });

  it("knows a held-back claim that rests on the browser, and a stop on stand-ins with nothing done", async () => {
    const { restsOnTheBrowser, stoppedOnStandIns } = await import("../report");
    const evidence = [
      { id: "w1", kind: "page" as const, source: "web_fetch", text: "Plan C" },
      {
        id: "b1",
        kind: "page" as const,
        source: "browser_snapshot",
        text: "Review. Name: Standin Placeholder. Total US$612.00",
      },
    ];
    expect(
      restsOnTheBrowser({ text: "reached review", evidence: ["b1"] }, evidence)
    ).toBe(true);
    expect(
      restsOnTheBrowser(
        { text: "Plan C is popular", evidence: ["w1"] },
        evidence
      )
    ).toBe(false);
    expect(stoppedOnStandIns(evidence)).toBe(true);
    expect(stoppedOnStandIns(evidence.slice(0, 1))).toBe(false);
    expect(
      stoppedOnStandIns([
        ...evidence,
        {
          id: "r1",
          kind: "receipt" as const,
          source: "browser_act",
          text: "booked",
        },
      ])
    ).toBe(false);
  });
});

describe("the message that tells them what came back (VC2)", () => {
  it("is told the lines code says after it, and never to contradict them", async () => {
    const { composeMessages } = await import("../fan-in");
    const messages = composeMessages(seedPrompts, {
      request: "Take it as far as the last step before payment.",
      claims: [{ text: "Air India AI 300 for $612.00.", evidence: [] }],
      settled: [
        "reached the review page on trip.com, total $612.00, nothing booked.",
      ],
    });
    const words = JSON.stringify(messages);
    expect(words).toContain("<said_after>");
    expect(words).toContain("reached the review page on trip.com");
    expect(words).toContain("never contradict them");
    expect(
      JSON.stringify(composeMessages(seedPrompts, { request: "x", claims: [] }))
    ).not.toContain("said_after");
  });
});

describe("a tool's name never reaches a person (wave 6 leftover 17, decision FI16)", () => {
  it("drops a gap that names one of our tools, or says a tool was missing", async () => {
    const { personFacingGaps } = await import("../report");
    expect(
      personFacingGaps([
        "make_page was unavailable",
        "web_fetch could not open the store's page",
        "the page tool was unavailable",
        "Whether the cot ships to 560001",
      ])
    ).toEqual(["Whether the cot ships to 560001"]);
  });

  it("keeps an address, an email and a product code that only look like one", async () => {
    const { personFacingGaps } = await import("../report");
    expect(
      personFacingGaps([
        "Whether john_smith@example.com is still the booking email",
        "The price on example.com/baby_cots stayed hidden",
      ])
    ).toHaveLength(2);
  });

  it("takes the sentence that names one out of a claim, and keeps the rest", async () => {
    const { personFacingClaims } = await import("../report");
    expect(
      personFacingClaims([
        {
          text: "The cot is ₹9,298 on decathlon.in. Used report_options to keep it.",
          evidence: ["e1"],
        },
      ]).map((claim) => claim.text)
    ).toEqual(["The cot is ₹9,298 on decathlon.in."]);
  });
});
