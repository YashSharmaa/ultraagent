/**
 * C9 (the outside review of 7 December, Part C): the judge's own time (`judgeMsFor`, 12 s for a
 * dozen claims) started before the job's steering verdicts were read, which have a time of their
 * own (`steeringMsFor`), so a slow steering read spent the claims' time and they went unchecked
 * or held for it. Now the judge's time starts once those verdicts are in, and the job's own signal
 * still bounds both. Every deadline runs on the test's own clock: `AbortSignal.timeout` is stood
 * in for by signals this clock aborts, so nothing really waits.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import controlPlane from "@config/control-plane";
import { seedPrompts } from "@tests/helpers/prompts";
import type * as JudgeRun from "@core/judge/run";

/** The test's own clock: each deadline asked for, and when it falls. */
interface Clock {
  now: number;
  deadlines: { readonly at: number; readonly controller: AbortController }[];
  /** How long the steering verdicts take, on this clock. */
  steeringMs: number;
  /** Whether the judge's calls found their time already spent when they began. */
  judgeSpent: boolean[];
}
const clock = vi.hoisted((): Clock => ({
  now: 0,
  deadlines: [],
  steeringMs: 0,
  judgeSpent: [],
}));

function advance(ms: number) {
  clock.now += ms;
  for (const deadline of clock.deadlines) {
    if (deadline.at <= clock.now && !deadline.controller.signal.aborted) {
      deadline.controller.abort(new Error("The deadline passed."));
    }
  }
}

vi.mock("@compose/production", () => ({
  productionComposition: {
    source: {
      effective: () =>
        Promise.resolve({
          plane: {
            ...controlPlane,
            markets: Object.fromEntries(
              Object.entries(controlPlane.markets).map(([id, market]) => [
                id,
                { ...market, features: { ...market.features, judge: true } },
              ])
            ),
          },
        }),
    },
    stackFor: () => ({ llm: {} }),
  },
}));
vi.mock("@agent/lib/registry/turn", () => ({
  turnPrompts: () => Promise.resolve(seedPrompts),
}));
vi.mock("@agent/lib/registry/call", () => ({
  deployedPromptsView: () => Promise.resolve(seedPrompts),
}));
vi.mock("@agent/lib/messaging/trace", () => ({
  auditLater: () => undefined,
  logFailure: () => undefined,
  traceMetric: () => undefined,
  traceSpan: () => undefined,
}));
vi.mock("@agent/lib/orchestration/steering", () => ({
  keepAskedSteering: () => Promise.resolve(),
}));
vi.mock("@db", () => ({ db: {} }));
vi.mock("@core/judge/steering", () => ({
  readSteering: () => {
    advance(clock.steeringMs);
    return Promise.resolve({
      questions: 1,
      flagged: [],
      unread: [],
      asked: [],
      chances: new Map(),
    });
  },
}));
vi.mock("@core/judge/run", () => ({
  judgeClaims: (...[, ctl]: Parameters<typeof JudgeRun.judgeClaims>) => {
    clock.judgeSpent.push(ctl.signal.aborted);
    return Promise.resolve({
      outcome: { action: "deliver", verdict: "stood" },
      judgments: [],
      models: [],
      steeredSure: [],
    });
  },
}));

const { judgeResult } = await import("@agent/lib/orchestration/judge");

beforeEach(() => {
  clock.now = 0;
  clock.deadlines = [];
  clock.steeringMs = 0;
  clock.judgeSpent = [];
  vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
    const controller = new AbortController();
    clock.deadlines.push({ at: clock.now + ms, controller });
    return controller.signal;
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

function request() {
  return {
    market: "dev",
    channel: "telegram",
    subject: "feedfacefeedface",
    traceId: "e".repeat(32),
    taskId: "run-1",
    request: "Which cabin bag fits a 40 litre limit?",
    mayRetry: false,
    said: [],
    claims: [{ text: "The Decathlon bag holds 40 litres.", evidence: ["p1"] }],
    // A dozen pages read: the steering verdicts' own time is three rounds of four, 18 s.
    evidence: Array.from({ length: 12 }, (_, at) => ({
      id: `p${String(at + 1)}`,
      kind: "page" as const,
      source: "web_fetch",
      url: `https://www.decathlon.in/p/cabin-bag-${String(at + 1)}`,
      text: "Cabin bag 40 L.",
    })),
  };
}

describe("the judge's time starts once the steering verdicts are in (C9)", () => {
  it("leaves the claims their whole time after a steering read that took longer than it", async () => {
    // Inside the steering read's own time for a dozen reads (18 s), past the judge's 12 s.
    clock.steeringMs = 13_000;
    await judgeResult(request());
    // Failed before: the judge's 12 s ran out while the steering read ran, so every claim was asked
    // with its time already spent and went unchecked.
    expect(clock.judgeSpent).toEqual([false]);
  });

  it("still stops with the job's own signal", async () => {
    const job = new AbortController();
    job.abort(new Error("The job was cancelled."));
    await judgeResult({ ...request(), signal: job.signal });
    expect(clock.judgeSpent).toEqual([true]);
  });
});
