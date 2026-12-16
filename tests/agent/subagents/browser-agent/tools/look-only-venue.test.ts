/**
 * A look-only ask on a made-up venue's site with a booking form (FRS3, the cofounder's test of
 * 2026-11-15: "good spots for a meeting" walked the browser to a café's details form). The real
 * `browser_act` and `fill_stand_ins` against a fake page: a recommendation ask makes no visit to
 * the form, by its button or its address, and fills nothing; a booking ask still reaches it; their
 * yes to our offer still opens the way. The job's row and evidence are as code writes them.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ActOutcome,
  BrowserPort,
  ElementTarget,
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

const venue = "https://brewlab.example/";
const form = "https://brewlab.example/book";

interface Job {
  request: string;
  pass: boolean;
}
const job = vi.hoisted((): Job => ({ request: "", pass: false }));

const page = { url: venue };
const acted: PageAction[] = [];
/** What a picture's click pressed (F3Y7). */
const clicked: unknown[] = [];
const visits: string[] = [];
const typed: string[] = [];

const targets = {
  e1: {
    role: "button",
    name: "Book a table",
    origin: "https://brewlab.example",
    enabled: true,
    pageText: "Brew Lab. Quiet tables, fast wifi. Open 7 am to 5 pm.",
  },
  e2: {
    role: "link",
    name: "Menu",
    origin: "https://brewlab.example",
    enabled: true,
    pageText: "Brew Lab. Quiet tables, fast wifi. Open 7 am to 5 pm.",
  },
  // A time slot: a link whose words say nothing of booking, and whose address is the form (F3Y7).
  e4: {
    role: "link",
    name: "7:00 PM",
    origin: "https://brewlab.example",
    enabled: true,
    goesTo: "/book?time=19:00",
    pageText: "Brew Lab. Quiet tables, fast wifi. Open 7 am to 5 pm.",
  },
  e3: {
    role: "textbox",
    name: "Your name",
    origin: "https://brewlab.example",
    enabled: true,
    field: "text",
    fieldKind: "name",
    pageText: "Your details. Name. Email. Phone.",
  },
} satisfies Readonly<Record<string, ElementTarget>>;
type Ref = keyof typeof targets;
const isRef = (ref: string): ref is Ref => ref in targets;

function snapshotOf(): PageSnapshot {
  visits.push(page.url);
  const onForm = page.url === form;
  const text = onForm
    ? "Your details. Name. Email. Phone. Continue."
    : "Brew Lab. Quiet tables, fast wifi. Open 7 am to 5 pm. Book a table. Menu.";
  return {
    url: page.url,
    title: onForm ? "Book: Brew Lab" : "Brew Lab",
    text,
    lines: text,
    whole: true,
    elements: (onForm ? (["e3"] as const) : (["e1", "e2", "e4"] as const)).map(
      (ref) => ({ ref, role: targets[ref].role, name: targets[ref].name })
    ),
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
  // A picture's point at (10, 10) is the Book a table button (F3Y7).
  target: (_id, pointer) =>
    Promise.resolve(
      "ref" in pointer && isRef(pointer.ref)
        ? targets[pointer.ref]
        : "x" in pointer && pointer.x === 10
          ? targets.e1
          : null
    ),
  input: (_id, actions) => {
    for (const action of actions) {
      if (action.type === "click") page.url = form;
    }
    clicked.push(...actions);
    return Promise.resolve();
  },
  act: (_id, action): Promise<ActOutcome> => {
    acted.push(action);
    if (action.type === "click" && (action.ref === "e1" || action.ref === "e4"))
      page.url = form;
    if (action.type === "navigate") page.url = action.url;
    if (action.type === "fill") typed.push(action.text);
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
      ctl: () => ({ market: "us", signal: new AbortController().signal }),
      routing: { market: "us" },
    }),
}));
vi.mock("@db", () => ({ db: {} }));
vi.mock("@db/services/tasks", () => ({
  readTask: () =>
    Promise.resolve({ id: "task-1", rootId: "task-1", request: job.request }),
  evidenceOfTask: () =>
    Promise.resolve(
      job.pass
        ? [
            {
              id: "offer-pass",
              kind: "tool_result",
              source: "offer_pass",
              text: `Their yes to the offer: ${JSON.stringify({
                kind: "checkout",
                number: 1,
                title: "Brew Lab",
                site: "brewlab.example",
              })}`,
            },
          ]
        : []
    ),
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
    market: "us",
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
    Promise.resolve({ sessionId: "b1", createdAt: "2026-11-16T00:00:00Z" }),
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

const { default: browserAct } =
  await import("@agent/subagents/browser-agent/tools/browser_act");
const { default: fillStandIns } =
  await import("@agent/subagents/browser-agent/tools/fill_stand_ins");
const { default: computerAction } =
  await import("@agent/subagents/browser-agent/tools/computer_action");
const { endRun, updateRun } =
  await import("@agent/subagents/browser-agent/lib/session");

const context = toolContextFor({ parentSessionId: "root-1" });

function act(
  step:
    | { readonly action: "click"; readonly ref: Ref }
    | { readonly action: "navigate"; readonly url: string }
) {
  return browserAct.execute({ session_id: "b1", ...step }, context);
}

/** A click by a picture's point, on a page drawn as a canvas so pictures are allowed. */
function clickByPicture() {
  updateRun("b1", (run) => ({ ...run, canvasSeen: true }));
  return computerAction.execute(
    { session_id: "b1", actions: [{ type: "click", x: 10, y: 10 }] },
    context
  );
}

function standIns() {
  return fillStandIns.execute(
    { session_id: "b1", fields: [{ ref: "e3", detail: "name" }] },
    context
  );
}

const formVisits = () => visits.filter((url) => url === form).length;

beforeEach(() => {
  endRun("b1");
  page.url = venue;
  acted.length = 0;
  clicked.length = 0;
  visits.length = 0;
  typed.length = 0;
  job.pass = false;
});

describe("a recommendation ask on a venue with a booking form (FRS3)", () => {
  beforeEach(() => {
    job.request = "good spots for a meeting in the city centre";
  });

  it("never presses Book a table: no visit to the form", async () => {
    await expect(act({ action: "click", ref: "e1" })).rejects.toThrow(
      /This job is to find, not book/u
    );
    expect(acted).toEqual([]);
    expect(formVisits()).toBe(0);
  });

  it("never goes to the form by its address either", async () => {
    await expect(act({ action: "navigate", url: form })).rejects.toThrow(
      /This job is to find, not book/u
    );
    expect(acted).toEqual([]);
    expect(formVisits()).toBe(0);
  });

  it("still reads the venue: the menu is a look", async () => {
    await act({ action: "click", ref: "e2" });
    expect(acted).toHaveLength(1);
    expect(formVisits()).toBe(0);
  });

  it("never fills stand-ins", async () => {
    await expect(standIns()).rejects.toThrow(/This job is to find, not book/u);
    expect(typed).toEqual([]);
  });

  it("never follows a time slot whose address is the form, whatever its words (F3Y7)", async () => {
    await expect(act({ action: "click", ref: "e4" })).rejects.toThrow(
      /This job is to find, not book/u
    );
    expect(acted).toEqual([]);
    expect(formVisits()).toBe(0);
  });

  it("never presses Book a table by a picture's point either (F3Y7)", async () => {
    await expect(clickByPicture()).rejects.toThrow(
      /This job is to find, not book/u
    );
    expect(clicked).toEqual([]);
    expect(page.url).toBe(venue);
  });
});

describe("a booking ask on the same venue (FRS3)", () => {
  it("still reaches the form", async () => {
    job.request = "book a table at Brew Lab for two at 7 tonight";
    await act({ action: "navigate", url: form });
    expect(acted).toHaveLength(1);
    expect(formVisits()).toBeGreaterThan(0);
  });

  it("leaves Book a table to the commit gate as before: asked about, never refused as a look", async () => {
    job.request = "book a table at Brew Lab for two at 7 tonight";
    await expect(act({ action: "click", ref: "e1" })).rejects.toThrow(
      /commits them and was not asked about/u
    );
  });

  it("reaches it after their yes to our offer, whatever the first ask said", async () => {
    job.request = "good spots for a meeting in the city centre";
    job.pass = true;
    await act({ action: "navigate", url: form });
    expect(acted).toHaveLength(1);
    expect(formVisits()).toBeGreaterThan(0);
  });
});
