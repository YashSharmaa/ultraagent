/**
 * The counters that prove the rest (OR-INSTRUMENTS and BA-COUNTS; decisions IN17 and IN18), on
 * fakes: a task's queue before its first claim, its time from created to ended, and every model
 * call on its trace by route, the browser child included; and one count for each browser run that
 * ends, with what it used. Codes and counts only: the closed lists are checked as the hub checks
 * them, so a label off its list fails here before it could reach a row.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as EveContext from "eve/context";
import type { MetricLabels } from "@core/ports/telemetry";
import { closeCounterLabels } from "@core/telemetry/counters";
import type { TaskRow } from "@db/services/tasks";

interface Written {
  readonly name: string;
  readonly value: number;
  readonly labels: MetricLabels;
}

/** What the fake ledger says a trace's model calls were, by route. */
interface TraceCalls {
  rows: { readonly route: string | null; readonly calls: number }[];
}

const metrics = vi.hoisted((): Written[] => []);
const spansWritten = vi.hoisted(
  (): { readonly name: string; readonly attributes: object }[] => []
);
const callsOnTrace = vi.hoisted((): TraceCalls => ({ rows: [] }));

vi.mock("@agent/lib/messaging/trace", () => ({
  traceMetric: (name: string, value: number, labels: MetricLabels = {}) => {
    metrics.push({ name, value, labels });
  },
  traceSpan: (
    name: string,
    input: { readonly attributes?: object | undefined }
  ) => {
    spansWritten.push({ name, attributes: input.attributes ?? {} });
  },
  auditLater: () => undefined,
  logFailure: () => undefined,
  withTrace: <T>(_trace: { readonly traceId: string }, work: () => T) => work(),
}));
vi.mock("@agent/lib/usage/count", () => ({ countUsage: () => undefined }));
vi.mock("@agent/lib/orchestration/status", () => ({
  settleJobCardSoon: () => undefined,
}));
vi.mock("@agent/lib/errands/settle", () => ({
  settleErrandOfTask: () => undefined,
}));
vi.mock("@db", () => ({ db: {} }));
vi.mock("@db/services/tasks", () => ({
  modelCallsOnTrace: () => Promise.resolve(callsOnTrace.rows),
}));
vi.mock("eve/context", async (original) => ({
  ...(await original<typeof EveContext>()),
  defineState: <T>(_name: string, initial: () => T) => {
    let value = initial();
    return {
      get: () => value,
      update: (change: (current: T) => T) => {
        value = change(value);
      },
    };
  },
}));
vi.mock("@agent/lib/turn-stack", () => ({ turnStack: () => undefined }));
vi.mock("@agent/lib/orchestration/worker", () => ({
  recordEvidence: () => Promise.resolve(),
}));
vi.mock("@db/services/browsers", () => ({
  setBrowserHolder: () => Promise.resolve(),
}));
vi.mock("@agent/lib/live/watch", () => ({ takeOverWaited: () => false }));

const { noteTaskEnded, noteTaskStarted } =
  await import("@agent/lib/orchestration/terminal");
const { endRun, startRun, updateRun } =
  await import("@agent/subagents/browser-agent/lib/session");

const createdAt = new Date("2026-11-12T09:00:00.000Z");

function task(overrides: Partial<TaskRow>): TaskRow {
  // SAFETY: only the fields these notes read are set; the rest are never read here.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A partial row for a pure note.
  return {
    id: "task-1",
    kind: "browser",
    market: "in",
    channel: "telegram",
    subjectHash: "a".repeat(32),
    traceId: "b".repeat(32),
    status: "done",
    attempts: 1,
    createdAt,
    startedAt: new Date(createdAt.getTime() + 2500),
    finishedAt: new Date(createdAt.getTime() + 61_000),
    stepsUsed: 7,
    stopReason: null,
    verdict: null,
    ...overrides,
  } as TaskRow;
}

const named = (name: string) => metrics.filter((point) => point.name === name);

/** Every label is on its name's list, as the hub would leave it. */
function closedAsWritten() {
  for (const point of metrics) {
    const closed = closeCounterLabels(point.name, point.labels);
    expect({
      name: point.name,
      labels: point.labels,
      notAllowed: closed.notAllowed,
      offList: closed.offList,
    }).toEqual({
      name: point.name,
      labels: point.labels,
      notAllowed: 0,
      offList: 0,
    });
  }
}

beforeEach(() => {
  metrics.length = 0;
  spansWritten.length = 0;
  callsOnTrace.rows = [];
});

afterEach(() => {
  vi.useRealTimers();
});

describe("a task's instruments", () => {
  it("say how every job ended on its span: its stop reason, a result, or none recorded (BW24)", () => {
    noteTaskEnded(task({ status: "failed", stopReason: "no_report" }));
    noteTaskEnded(task({ status: "failed", stopReason: "steps" }));
    noteTaskEnded(task({ status: "done", verdict: "partial" }));
    noteTaskEnded(task({ status: "cancelled", stopReason: "stopped" }));
    expect(
      spansWritten
        .filter(({ name }) => name === "job.background")
        .map(({ attributes }) => attributes)
    ).toMatchObject([
      { stop_reason: "no_report" },
      { stop_reason: "steps" },
      { stop_reason: "finished" },
      { stop_reason: "stopped" },
    ]);
  });

  it("count the queue before the first claim, and only then", () => {
    noteTaskStarted(task({ attempts: 1 }));
    noteTaskStarted(task({ attempts: 2 }));
    expect(named("task.queue_ms")).toEqual([
      {
        name: "task.queue_ms",
        value: 2500,
        labels: { market: "in", kind: "browser" },
      },
    ]);
    closedAsWritten();
  });

  it("count from created to ended, and every call on its trace by route once its rows are in", async () => {
    vi.useFakeTimers();
    callsOnTrace.rows = [
      { route: "deep", calls: 7 },
      { route: "browserWorker", calls: 23 },
      { route: "judge", calls: 2 },
      // The content screen's own calls, on its own route (BW25), where they had none.
      { route: "screen", calls: 1749 },
    ];
    noteTaskEnded(task({}));
    expect(named("task.e2e_ms")).toEqual([
      {
        name: "task.e2e_ms",
        value: 61_000,
        labels: { market: "in", kind: "browser", outcome: "done" },
      },
    ]);
    // Nothing is read until the meter has had time to write the last rows.
    expect(named("task.calls")).toEqual([]);
    await vi.advanceTimersByTimeAsync(5000);
    expect(
      named("task.calls").map(({ value, labels }) => [labels.route, value])
    ).toEqual([
      ["deep", 7],
      ["browserWorker", 23],
      ["judge", 2],
      ["screen", 1749],
    ]);
    // The worker's own steps stay what `task.ended` says; the child's 23 are counted beside them.
    expect(named("task.ended")[0]?.labels).toMatchObject({ kind: "browser" });
    closedAsWritten();
  });
});

describe("a browser run's end", () => {
  it("is one count with why it ended, how far it got and its budget, and what it used", () => {
    startRun("b1", "book.example");
    updateRun("b1", (run) => ({
      ...run,
      steps: 9,
      refuted: 1,
      loop: { ...run.loop, calls: 12, booking: true },
      stopped: "stall",
      stage: {
        stage: "review",
        merchant: "book.example",
        total: null,
        currency: null,
        what_is_left: "the final press",
      },
    }));
    endRun("b1", "us");
    expect(named("browser.run")).toEqual([
      {
        name: "browser.run",
        value: 1,
        labels: {
          market: "us",
          outcome: "stall",
          stage: "review",
          state: "booking",
          kind: undefined,
        },
      },
    ]);
    expect(
      named("browser.run_steps").map(({ value, labels }) => [
        labels.kind,
        value,
      ])
    ).toEqual([
      ["model_calls", 12],
      ["actions", 9],
      ["refuted", 1],
    ]);
    // Ended again, it has nothing left to count.
    endRun("b1", "us");
    expect(named("browser.run")).toHaveLength(1);
    closedAsWritten();
  });

  it("that stopped for nothing the loop said is finished, with no stage it never reached", () => {
    startRun("b2", undefined);
    endRun("b2", "in");
    expect(named("browser.run")[0]?.labels).toMatchObject({
      outcome: "finished",
      stage: "none",
      state: "browsing",
    });
    closedAsWritten();
  });
});
