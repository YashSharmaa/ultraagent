/**
 * The two OR-INSTRUMENTS counters that were emitted with no test (decision IN17; the fix stage's
 * BY2): a dead read-only worker taken up again (`task.requeue`), and a browser refused at the gate
 * because none was free (`browser.busy`), by who asked. Each is held to its closed lists as the hub
 * holds it, so a label off its list fails here before it could reach a row.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Ctl } from "@core/ports/common";
import { BrowserBusyError } from "@core/ports/browser";
import type { CreateBrowser } from "@core/ports/browser";
import type { MetricLabels } from "@core/ports/telemetry";
import { closeCounterLabels } from "@core/telemetry/counters";
import type { TaskRow, requeueWorker } from "@db/services/tasks";

interface Written {
  readonly name: string;
  readonly value: number;
  readonly labels: MetricLabels;
}

interface Sweep {
  stale: TaskRow[];
  requeued: string[];
}

const metrics = vi.hoisted((): Written[] => []);
const tasks = vi.hoisted((): Sweep => ({ stale: [], requeued: [] }));

vi.mock("@agent/lib/messaging/trace", () => ({
  traceMetric: (name: string, value: number, labels: MetricLabels = {}) => {
    metrics.push({ name, value, labels });
  },
  logFailure: () => undefined,
  withTrace: <T>(_trace: { readonly traceId: string }, work: () => T) => work(),
}));
vi.mock("@db", () => ({ db: {} }));
vi.mock("@db/services/tasks", () => ({
  deleteEvidenceOfEnded: () => Promise.resolve(),
  evidenceOfTask: () => Promise.resolve([]),
  listPastDeadline: () => Promise.resolve([]),
  listSessionsToRetire: () => Promise.resolve([]),
  listSilentTasks: () => Promise.resolve([]),
  listStaleWorkers: () => Promise.resolve(tasks.stale),
  listUndelivered: () => Promise.resolve([]),
  requeueWorker: (...[, input]: Parameters<typeof requeueWorker>) => {
    tasks.requeued.push(input.taskId);
    return Promise.resolve({ id: input.taskId });
  },
}));
vi.mock("@agent/lib/orchestration/control", () => ({
  closeBrowsersOfTask: () => Promise.resolve(),
  noteTo: () => undefined,
  retireWorker: () => Promise.resolve(),
  startQueued: () => Promise.resolve(0),
}));
vi.mock("@agent/lib/orchestration/fan-in", () => ({
  deliverIfFinished: () => Promise.resolve(),
}));
vi.mock("@agent/lib/orchestration/outcome", () => ({
  concludeWorker: () => Promise.resolve(),
  stopWorker: () => Promise.resolve(true),
}));
vi.mock("@agent/lib/orchestration/status", () => ({
  mostStatusLines: 3,
  saySilence: () => Promise.resolve(),
  silenceMs: 60_000,
}));

const { sweepTasks } = await import("@agent/lib/orchestration/sweep");
const { gatedBrowserPort } = await import("@compose/gated-ports/browser");

/** Every label is on its name's list, as the hub would leave it. */
function closedAsWritten(points: readonly Written[]) {
  for (const point of points) {
    const closed = closeCounterLabels(point.name, point.labels);
    expect({ name: point.name, notAllowed: closed.notAllowed }).toEqual({
      name: point.name,
      notAllowed: 0,
    });
    expect(closed.offList).toBe(0);
  }
}

/** A founder's call, its work named by its code where it has one: all the busy count reads. */
function ctl(work?: string): Ctl {
  return {
    market: "in",
    signal: AbortSignal.timeout(5000),
    trace:
      work === undefined
        ? undefined
        : { traceId: "c".repeat(32), work, population: "founder" },
  };
}

/** A browser job's own work code, which the count reads as its class. */
const browserJob = "job.browser";

function deadWorker(overrides: Partial<TaskRow>): TaskRow {
  // SAFETY: only the fields the sweep's recovery reads are set; the rest are never read here.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A partial row for a recovery.
  return {
    id: "task-1",
    kind: "research",
    market: "in",
    traceId: "b".repeat(32),
    status: "running",
    readOnly: true,
    attempts: 1,
    pauses: 0,
    progressAt: new Date(0),
    createdAt: new Date(0),
    deadlineAt: new Date(Date.now() + 60_000),
    ...overrides,
  } as TaskRow;
}

beforeEach(() => {
  metrics.length = 0;
  tasks.stale = [];
  tasks.requeued = [];
});

describe("a dead read-only worker taken up again", () => {
  it("is one task.requeue, by kind and why, on its lists", async () => {
    tasks.stale = [deadWorker({})];
    // SAFETY: the sweep only hands `to` on to the mocked control; it is never called here.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The framework's schedule function.
    await sweepTasks((() => undefined) as never, { staleAfterMs: 1000 });
    expect(tasks.requeued).toEqual(["task-1"]);
    const requeues = metrics.filter(({ name }) => name === "task.requeue");
    expect(requeues).toEqual([
      {
        name: "task.requeue",
        value: 1,
        labels: { market: "in", kind: "research", outcome: "died" },
      },
    ]);
    closedAsWritten(requeues);
  });

  it("is not counted once it has had its second try, or when it writes", async () => {
    tasks.stale = [
      deadWorker({ id: "task-2", attempts: 2 }),
      deadWorker({ id: "task-3", readOnly: false }),
    ];
    // SAFETY: as above.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The framework's schedule function.
    await sweepTasks((() => undefined) as never, { staleAfterMs: 1000 });
    expect(tasks.requeued).toEqual([]);
    expect(metrics.filter(({ name }) => name === "task.requeue")).toEqual([]);
  });
});

describe("a browser refused at the gate because none is free", () => {
  const request: CreateBrowser = {
    workspaceId: "workspace-1",
    persistProfile: false,
  };
  function busyGate() {
    const points: Written[] = [];
    const gate = {
      testSites: () => Promise.resolve([]),
      realSitesOpen: () => Promise.resolve(false),
      browserEgress: () => Promise.resolve(undefined),
      // A tester's status, so the request policy stays off as FD1 has it there (F95, CGE4).
      marketStatus: () => Promise.resolve("beta"),
      runsElsewhere: () => false,
      // Web Bot Auth's switch (P7): off here, so the request goes unsigned and reads no key.
      featureOn: () => Promise.resolve(false),
      call: () => Promise.reject(new BrowserBusyError()),
      telemetry: {
        metric: (name: string, value: number, labels: MetricLabels = {}) => {
          points.push({ name, value, labels });
        },
      },
    };
    // SAFETY: the members `create` reads on its way to a busy pool; nothing else is called.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A partial gate for one path.
    return { port: gatedBrowserPort(gate as never), points };
  }

  it("is one browser.busy, by who asked, and the refusal still reaches the caller", async () => {
    const { port, points } = busyGate();
    await expect(port.create(request, ctl(browserJob))).rejects.toBeInstanceOf(
      BrowserBusyError
    );
    expect(points).toHaveLength(1);
    expect(points[0]).toMatchObject({
      name: "browser.busy",
      value: 1,
      labels: { market: "in", population: "founder", class: "job" },
    });
    closedAsWritten(points);
  });

  it("is counted with no class when nothing says who asked", async () => {
    const { port, points } = busyGate();
    await expect(port.create(request, ctl())).rejects.toBeInstanceOf(
      BrowserBusyError
    );
    expect(points).toEqual([
      {
        name: "browser.busy",
        value: 1,
        labels: { market: "in", population: undefined, class: undefined },
      },
    ]);
  });
});
