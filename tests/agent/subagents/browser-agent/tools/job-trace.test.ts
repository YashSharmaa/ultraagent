/**
 * A job's browser story (BW21 to BW23): a made-up background job's browser child presses, is refused
 * by the one-site rule and fails on the browser service, through the real registry wrapper and
 * the real `traceSpan`, with no trace entered by anyone and only a stand-in telemetry sink: every
 * step lands on the JOB's trace, under its call, and every refusal and failure carries its code by
 * the error's name.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ActOutcome,
  BrowserPort,
  PageAction,
  PageSnapshot,
} from "@core/ports/browser";
import type * as EveContext from "eve/context";
import type { SpanRecord } from "@core/ports/telemetry";
import { toolContextFor } from "@tests/helpers/tool-context";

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

interface Job {
  request: string;
  vouchedHosts: readonly string[];
}
const job = vi.hoisted((): Job => ({ request: "", vouchedHosts: [] }));

const search = "https://www.search-sty.example/travel/hotels?q=goa";
const page = { url: search };
const acted: PageAction[] = [];

function snapshotOf(): PageSnapshot {
  const text = "Hotels in Goa. 4 Mar to 6 Mar, 2 adults.";
  return {
    url: page.url,
    title: "Hotels",
    text,
    lines: text,
    whole: true,
    elements: [],
    signals: {
      captcha: false,
      twoFactor: false,
      login: false,
      blocked: false,
      legalNotice: false,
      canvas: false,
    },
    fingerprint: `${page.url}|${text}`,
    tree: text,
  };
}

const port: Partial<BrowserPort> = {
  observe: () => Promise.resolve(snapshotOf()),
  target: () => Promise.resolve(null),
  input: () => Promise.resolve(),
  act: (_id, action): Promise<ActOutcome> => {
    acted.push(action);
    if (action.type === "navigate") page.url = action.url;
    return Promise.resolve({ url: page.url, navigated: true });
  },
};

vi.mock("@agent/lib/turn-stack", () => ({
  turnStack: () =>
    Promise.resolve({
      stack: {
        browser: port,
        llm: { decide: () => Promise.resolve({ answers: [] }) },
        authorize: () => Promise.resolve({ outcome: "allow" }),
      },
      ctl: () => ({ market: "in", signal: new AbortController().signal }),
      routing: { market: "in" },
    }),
}));
vi.mock("@db", () => ({ db: {} }));
vi.mock("@db/services/tasks", () => ({
  readTask: () =>
    Promise.resolve({
      id: "task-1",
      rootId: "task-1",
      request: job.request,
      vouchedHosts: job.vouchedHosts,
    }),
  evidenceOfTask: () => Promise.resolve([]),
  saveEvidence: () => Promise.resolve(),
}));
vi.mock("@db/services/messaging", async (original) => ({
  ...(await original<object>()),
  originTurnOfWork: () => Promise.resolve(undefined),
  turnTagsForWork: () => Promise.resolve([]),
}));
vi.mock("@agent/subagents/browser-agent/lib/access", () => ({
  requireWorkerScope: () =>
    Promise.resolve({ userId: "user-1", workspaceId: "workspace-1" }),
}));
vi.mock("@agent/subagents/browser-agent/lib/owned-browser", () => ({
  requireOwnedBrowserSession: () =>
    Promise.resolve({ sessionId: "b1", createdAt: "2026-12-02T00:00:00Z" }),
}));
vi.mock("@agent/subagents/browser-agent/lib/sites", () => ({
  inTheirMarketFor: (address: string) => Promise.resolve(address),
  siteVerdict: () => Promise.resolve({ policy: "allow" }),
  verdictWords: () => undefined,
  holdSite: () => Promise.resolve(),
  commitRefusalOn: () => Promise.resolve(undefined),
}));
vi.mock("@agent/lib/orchestration/worker", () => ({
  recordEvidence: () => Promise.resolve("ev-1"),
  noteWorkerRead: () => Promise.resolve(),
}));
vi.mock("@agent/lib/messaging/taint", () => ({
  notePageRead: () => Promise.resolve(),
}));
vi.mock("@agent/lib/messaging/screen", async (original) => ({
  ...(await original<object>()),
  sessionScreenHolds: () => Promise.resolve({ askBeforeCommit: false }),
}));
vi.mock("@agent/subagents/browser-agent/lib/proof", () => ({
  sayStatus: () => undefined,
  sendPicture: () => undefined,
}));

const written = vi.hoisted((): SpanRecord[] => []);
vi.mock("@compose/production", () => ({
  productionComposition: {
    telemetry: {
      span: (record: SpanRecord) => {
        written.push(record);
      },
      metric: () => undefined,
      newTraceId: () => "f".repeat(32),
    },
    ledger: { record: () => Promise.resolve() },
  },
}));

const { PortError } = await import("@core/ports/common");
const { default: browserAct } =
  await import("@agent/subagents/browser-agent/tools/browser_act");
const { endRun, startRun } =
  await import("@agent/subagents/browser-agent/lib/session");
const { currentTrace, toolSpanId } =
  await import("@agent/lib/messaging/trace-scope");

const jobTrace = "c".repeat(32);
const taskId = "22222222-2222-4222-8222-222222222222";

/** The browser child of a background job: its initiator is the job's worker. */
const inJob = (callId: string) =>
  toolContextFor({
    callId,
    parentSessionId: "worker-session",
    auth: {
      current: null,
      initiator: {
        authenticator: "task-worker",
        principalId: "better-auth:user-1",
        principalType: "user",
        attributes: {
          taskId,
          rootId: taskId,
          attempt: "1",
          market: "in",
          channel: "telegram",
          subjectHash: "s".repeat(64),
          traceId: jobTrace,
          grantedTools: "run_browser",
          kind: "browser",
        },
      },
    },
  });

const go = (url: string, callId: string) =>
  browserAct.execute(
    { session_id: "b1", action: "navigate", url },
    inJob(callId)
  );

beforeEach(() => {
  endRun("b1");
  startRun("b1", "search-sty.example");
  page.url = search;
  acted.length = 0;
  written.length = 0;
  job.request = "Which is better? https://www.lagoonstay-sty.example/goa/cove";
  job.vouchedHosts = ["www.lagoonstay-sty.example"];
});

describe("a job's browser story, on the job's trace", () => {
  it("has no trace entered outside a call", () => {
    expect(currentTrace()).toBeUndefined();
  });

  it("puts a press on the job's trace under its call, and names each stop", async () => {
    await go("https://www.lagoonstay-sty.example/goa/cove", "call-press");
    await expect(
      go("https://elsewhere-sty.example/deal?q=my+secret", "call-away")
    ).rejects.toMatchObject({ name: "stop.one_site" });
    port.act = () =>
      Promise.reject(new PortError("browser.pod_failed", "It failed."));
    await expect(
      go("https://www.lagoonstay-sty.example/goa", "call-pod")
    ).rejects.toMatchObject({ name: "stop.service_failed" });
    const steps = written.filter(({ name }) => name === "browser.step");
    expect(steps.length).toBeGreaterThan(0);
    for (const step of steps) {
      expect(step.traceId).toBe(jobTrace);
      expect(step.parentSpanId).toBe(toolSpanId("call-press"));
      expect(step.attributes).toMatchObject({
        turn_key: `task:${taskId}`,
        tool_call_id: "call-press",
        site_domain: "search-sty.example",
      });
    }
    expect(written.every(({ traceId }) => traceId === jobTrace)).toBe(true);
    const text = JSON.stringify(written);
    for (const leak of ["/goa", "secret", "elsewhere", "It failed"]) {
      expect(text).not.toContain(leak);
    }
  });
});
