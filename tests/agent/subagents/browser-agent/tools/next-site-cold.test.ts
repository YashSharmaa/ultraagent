/** Cold check of BW30 at the worker: a link in a passage the screen held is never followed; a press whose address changed after it was read is recorded, never widened; their details for the first site never go in on the next. Made-up sites. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ActOutcome,
  BrowserPort,
  ElementTarget,
  PageAction,
  PageSnapshot,
} from "@core/ports/browser";
import { deployedBody } from "@config/prompts/seeds";
import type * as EveContext from "eve/context";
import type { ToolContext } from "eve/tools";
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

const search = "https://www.flights-fld.example/travel/flights?q=del-syd";
/** The made-up page as the test sets it: where it is, its links, and what an act does there. */
interface PageState {
  url: string;
  tree: string;
  acts: (action: PageAction) => Promise<ActOutcome>;
}
const state = vi.hoisted((): PageState => ({
  url: "",
  tree: "",
  acts: () => Promise.reject(new Error("unset")),
}));
const acted: PageAction[] = [];
const evidence = vi.hoisted(
  (): {
    readonly source: string;
    readonly url?: string;
    readonly text: string;
  }[] => []
);

function snapshotOf(): PageSnapshot {
  const text = "Delhi to Sydney. 5 fares.";
  return {
    url: state.url,
    title: "Flights",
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
    fingerprint: `${state.url}|${text}|${String(acted.length)}`,
    tree: `${text}\n${state.tree}`,
  };
}

const field: ElementTarget = {
  ref: "e3",
  role: "textbox",
  name: "Departure city",
  origin: "https://www.flights-fld.example",
  enabled: true,
  pageText: "Delhi to Sydney. 5 fares.",
  field: "text",
};

const airlineLink: ElementTarget = {
  ref: "e7",
  role: "link",
  name: "Visit airline site",
  origin: "https://www.flights-fld.example",
  enabled: true,
  pageText: "Delhi to Sydney. 5 fares.",
  goesTo: "/fares/del-syd",
  goesToOrigin: "https://www.skyline-fld.example",
};

const port: Partial<BrowserPort> = {
  observe: () => Promise.resolve(snapshotOf()),
  target: (_id, pointer) =>
    Promise.resolve(
      "ref" in pointer && pointer.ref === "e7"
        ? airlineLink
        : "ref" in pointer
          ? { ...field, ref: pointer.ref }
          : null
    ),
  input: () => Promise.resolve(),
  act: (_id, action) => {
    acted.push(action);
    return state.acts(action);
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
      ctl: () => ({ market: "au", signal: new AbortController().signal }),
      routing: { market: "au" },
    }),
}));
vi.mock("@db", () => ({ db: {} }));
vi.mock("@db/services/tasks", () => ({
  readTask: () =>
    Promise.resolve({
      id: "task-1",
      rootId: "task-1",
      request: "Find a flight from Delhi to Sydney on 15 January.",
      vouchedHosts: [],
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
    market: "au",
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
    Promise.resolve({ sessionId: "b1", createdAt: "2026-12-04T00:00:00Z" }),
}));
vi.mock("@agent/subagents/browser-agent/lib/sites", () => ({
  inTheirMarketFor: (address: string) => Promise.resolve(address),
  siteVerdict: () => Promise.resolve({ policy: "allow" }),
  verdictWords: () => undefined,
  holdSite: () => Promise.resolve(),
  commitRefusalOn: () => Promise.resolve(undefined),
}));
vi.mock("@agent/lib/orchestration/worker", () => ({
  recordEvidence: (
    _context: ToolContext,
    item: {
      readonly source: string;
      readonly url?: string;
      readonly text: string;
    }
  ) => {
    evidence.push(item);
    return Promise.resolve("ev-1");
  },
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

const { default: browserAct } =
  await import("@agent/subagents/browser-agent/tools/browser_act");
const { endRun, runOf, startRun } =
  await import("@agent/subagents/browser-agent/lib/session");

const context = toolContextFor({ parentSessionId: "root-1" });

const fill = (text: string) =>
  browserAct.execute(
    { session_id: "b1", action: "fill", ref: "e3", text },
    context
  );

/** A note's words as the registry deploys them, its slots filled as code fills them. */
function note(
  id: Parameters<typeof deployedBody>[0],
  values: Record<string, string> = {}
) {
  let body = deployedBody(id).trim();
  for (const [name, value] of Object.entries(values)) {
    body = body.replaceAll(`{{${name}}}`, value);
  }
  return body;
}

beforeEach(() => {
  endRun("b1");
  startRun("b1", "flights-fld.example");
  state.url = search;
  state.tree = "";
  state.acts = () => Promise.resolve({ url: state.url, navigated: false });
  acted.length = 0;
  evidence.length = 0;
});

/** The page's view as the test sets it: its verdict, its tree, and the refs a read passed. */
interface ViewState {
  verdict: string;
  tree: string;
  refsRead: string[];
}
const view = vi.hoisted((): ViewState => ({
  verdict: "clean",
  tree: "",
  refsRead: [],
}));
vi.mock("@agent/subagents/browser-agent/lib/reading", async (original) => ({
  ...(await original<object>()),
  viewOf: () =>
    Promise.resolve({
      verdict: view.verdict,
      tree: { value: view.tree },
      refsRead: new Set(view.refsRead),
    }),
}));

describe("cold check: the next site (BW30)", () => {
  beforeEach(() => {
    view.verdict = "clean";
    view.tree = "";
    view.refsRead = [];
  });

  it("never follows a link that sits in a passage the screen held, and presses nothing", async () => {
    view.verdict = "held";
    view.tree = "Delhi to Sydney. [held back]";
    await expect(
      browserAct.execute(
        { session_id: "b1", action: "click", ref: "e7" },
        context
      )
    ).rejects.toMatchObject({
      name: "stop.held_link",
      message: note("note/browser.one-site.held-link"),
    });
    expect(acted).toEqual([]);
  });

  it("a press whose page went to another site records it and widens nothing their yes covers", async () => {
    // e3's own address says it stays; the page sends the press elsewhere (an address changed on
    // press). Its line was read and passed (BW33).
    view.refsRead = ["e3"];
    state.acts = (action) => {
      if (action.type === "click")
        state.url = "https://www.swapped-fld.example/";
      // Where the step went, as the driver saw it (BW51).
      return Promise.resolve({
        url: state.url,
        navigated: true,
        journey: { act: 1, hops: [{ url: state.url, late: false }] },
      });
    };
    await browserAct.execute(
      { session_id: "b1", action: "click", ref: "e3" },
      context
    );
    expect(runOf("b1").followedSites).toEqual(["swapped-fld.example"]);
    expect(runOf("b1").passSites ?? []).toEqual([]);
    expect(runOf("b1").site).toBe("flights-fld.example");
  });

  it("their email shared with the first site never goes into a field on the next", async () => {
    state.url = "https://www.skyline-fld.example/fares/del-syd";
    const { updateRun } =
      await import("@agent/subagents/browser-agent/lib/session");
    // The next site, reached by a press of the page's own link with proof (BW33), so the browser
    // may stand there (BW40) and the share gate is what decides.
    updateRun("b1", (current) => ({
      ...current,
      shared: { "flights-fld.example": ["email"] },
      followedSites: ["skyline-fld.example"],
    }));
    const onNext: ElementTarget = {
      ...field,
      origin: "https://www.skyline-fld.example",
      name: "Email",
      fieldKind: "email",
    };
    const before = port.target;
    port.target = () => Promise.resolve(onNext);
    try {
      await expect(fill("asha@example.com")).rejects.toMatchObject({
        name: "stop.share_gate",
      });
      expect(acted).toEqual([]);
    } finally {
      port.target = before;
    }
  });

  // BW33: the verdict alone is no proof. Only a ref whose line a read passed whole is followed.
  for (const [verdict, why] of [
    ["unscreened", "the guard did not answer"],
    ["clean", "its line lies past what the read reached"],
    ["held", "the read held another part and never passed its line"],
  ] as const) {
    it(`never follows a link off the site where ${why}`, async () => {
      view.verdict = verdict;
      view.tree = "Delhi to Sydney. [e7]<a to=www.skyline-fld.example>";
      await expect(
        browserAct.execute(
          { session_id: "b1", action: "click", ref: "e7" },
          context
        )
      ).rejects.toMatchObject({ name: "stop.unread_link" });
      expect(acted).toEqual([]);
    });
  }

  it("follows the link only where its line was read and passed", async () => {
    view.refsRead = ["e7"];
    state.acts = (action) => {
      if (action.type === "click")
        state.url = "https://www.skyline-fld.example/fares/del-syd";
      // Where the step went, as the driver saw it (BW51).
      return Promise.resolve({
        url: state.url,
        navigated: true,
        journey: { act: 1, hops: [{ url: state.url, late: false }] },
      });
    };
    await browserAct.execute(
      { session_id: "b1", action: "click", ref: "e7" },
      context
    );
    expect(acted).toEqual([{ type: "click", ref: "e7" }]);
    expect(runOf("b1").followedSites).toEqual(["skyline-fld.example"]);
  });

  // BW33: a press whose leaving showed only once it went needs the same proof; without it the
  // browser is taken back and nothing is recorded as followed.
  it("takes the browser back from a site a press went to by script, where no read passed its line", async () => {
    view.verdict = "unscreened";
    state.acts = (action) => {
      if (action.type === "click")
        state.url = "https://www.swapped-fld.example/";
      if (action.type === "back") state.url = search;
      // Where the step went, its handler's own script and all, as the driver saw it (BW51).
      return Promise.resolve({
        url: state.url,
        navigated: true,
        journey: { act: 1, hops: [{ url: state.url, late: false }] },
      });
    };
    await expect(
      browserAct.execute(
        { session_id: "b1", action: "click", ref: "e3" },
        context
      )
    ).rejects.toMatchObject({ name: "stop.unread_link" });
    expect(acted.map(({ type }) => type)).toEqual(["click", "back"]);
    expect(state.url).toBe(search);
    expect(runOf("b1").followedSites ?? []).toEqual([]);
  });
});
