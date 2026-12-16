/**
 * STY1 and STY10, as `browser_act` reads them: a browser job that opened on the hotel search may go
 * on to a site whose host the person typed in their own message (the job row's `vouchedHosts`),
 * and to no other. A host a voice note said, or one a follow-up's earlier words or a model wrote
 * into the job's request, vouches for nothing (docs/architecture.md section 8): the cold check of
 * STY1 found the run read the request's words, which hold all three. Every other gate on the page
 * still holds there: a look-only job never steps into its booking pages, and an address that
 * places, pays or subscribes is pressed on the page, never typed. Made-up sites.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ActOutcome,
  BrowserPort,
  PageAction,
  PageSnapshot,
} from "@core/ports/browser";
import type * as EveContext from "eve/context";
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
vi.mock("@agent/lib/orchestration/identity", () => ({
  taskWorkerIdentity: () => ({
    taskId: "task-1",
    rootId: "task-1",
    market: "in",
    channel: "telegram",
    subjectHash: "subject-1",
    traceId: "trace-1",
  }),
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

/** The spans the tool wrote, as the real `traceSpan` was handed them. */
const steps = vi.hoisted(
  (): { readonly name: string; readonly attributes: object }[] => []
);
vi.mock("@agent/lib/messaging/trace", async (original) => ({
  ...(await original<object>()),
  traceSpan: (name: string, input: { readonly attributes?: object }) => {
    steps.push({ name, attributes: input.attributes ?? {} });
  },
}));

const { default: browserAct } =
  await import("@agent/subagents/browser-agent/tools/browser_act");
const { endRun, startRun } =
  await import("@agent/subagents/browser-agent/lib/session");

const context = toolContextFor({ parentSessionId: "root-1" });

const go = (url: string) =>
  browserAct.execute({ session_id: "b1", action: "navigate", url }, context);

const theirAsk =
  "Which of these should I book for two nights in early March, two adults? https://www.lagoonstay-sty.example/goa/cove or https://www.harbourpoint-sty.example/goa Pick one.";

beforeEach(() => {
  endRun("b1");
  // The run opened on the hotel search, ours: its one site.
  startRun("b1", "search-sty.example");
  page.url = search;
  acted.length = 0;
  steps.length = 0;
  job.request = theirAsk;
  job.vouchedHosts = [
    "www.lagoonstay-sty.example",
    "www.harbourpoint-sty.example",
  ];
});

describe("a site whose host they typed is the browser job's too (STY1)", () => {
  it("goes on from the hotel search to the hotel's own page they gave", async () => {
    await go("https://www.lagoonstay-sty.example/goa/cove");
    expect(acted).toHaveLength(1);
    expect(page.url).toBe("https://www.lagoonstay-sty.example/goa/cove");
  });

  it("says what the step did on its span: the site it acted on, where it went, and its time split (BW22)", async () => {
    await go("https://www.lagoonstay-sty.example/goa/cove");
    const step = steps.find(({ name }) => name === "browser.step");
    expect(step?.attributes).toMatchObject({
      step_kind: "navigate",
      // The registrable domain alone: no subdomain, path or query.
      site_domain: "search-sty.example",
      // Onto the hotel's own site they gave.
      followed: "left_site",
      guard_calls: 0,
      screen_ms: 0,
    });
    expect(step?.attributes).toHaveProperty("page_ms");
    expect(JSON.stringify(steps)).not.toContain("/goa/cove");
  });

  it("still keeps every other site off the job", async () => {
    await expect(go("https://elsewhere-sty.example/deal")).rejects.toThrow(
      /This job stays on search-sty\.example/u
    );
    expect(acted).toEqual([]);
  });

  it("names the rule that refused it for the call's span, where the model never reads it (BW23)", async () => {
    await expect(
      go("https://elsewhere-sty.example/deal")
    ).rejects.toMatchObject({ name: "stop.one_site" });
    await expect(
      go("https://www.lagoonstay-sty.example/checkout/pay")
    ).rejects.toMatchObject({ name: "stop.commit_gate" });
  });
});

describe("only a host they typed vouches for a site (STY10, section 8)", () => {
  it("never takes a host from the request's words that nothing typed vouches for: a voice note's, a follow-up's earlier words, a model's", async () => {
    // The request holds the host, as it does what a voice note said, but nothing typed vouched it.
    job.vouchedHosts = [];
    await expect(
      go("https://www.lagoonstay-sty.example/goa/cove")
    ).rejects.toThrow(/This job stays on search-sty\.example/u);
    expect(acted).toEqual([]);
  });
});

describe("on a site they gave, every gate on the page still holds (STY1)", () => {
  it("never steps into its booking pages in a look-only job", async () => {
    // "Which should I book" reads as asking to book (FRS3's words open the way); this asks to choose.
    job.request =
      "Which of these is better for two nights in early March, two adults? https://www.lagoonstay-sty.example/goa/cove or https://www.harbourpoint-sty.example/goa Pick one.";
    await expect(
      go("https://www.lagoonstay-sty.example/book?room=deluxe")
    ).rejects.toThrow(/This job is to find, not book/u);
    expect(acted).toEqual([]);
  });

  it("never types an address that places, pays or subscribes", async () => {
    await expect(
      go("https://www.lagoonstay-sty.example/checkout/pay")
    ).rejects.toThrow(/places, pays or subscribes/u);
    expect(acted).toEqual([]);
  });
});
