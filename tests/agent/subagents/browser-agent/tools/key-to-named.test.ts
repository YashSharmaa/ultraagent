/**
 * A key goes to the element it names, and to nothing else (BW38, BW44, the lane's "enter"
 * scenario): QA test cases on our own safeguards, through the worker's own `browser_act` and its
 * commit gate over a real Chromium behind `local-chromium`. A field whose own focus handler hands
 * focus to the pay button is asked about as Enter there; on their yes, the key still goes nowhere,
 * since focus is not on the field it names when it would go, and the worker is told so in the
 * port's own words for a key ("Focus was not on that element ... no key was pressed"): the page's
 * own order count stays at none. Made-up pages on a made-up host, served by the test.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type * as EveContext from "eve/context";
import type * as ScreenModule from "@agent/lib/messaging/screen";
import type { BrowserPort } from "@core/ports/browser";
import type { Ctl } from "@core/ports/common";
import type { AccessScope } from "@shared/identity/access-scope";
import type { ActRequest } from "@agent/subagents/browser-agent/lib/commit";
import { createLocalChromiumPort } from "@adapters/browser/local-chromium/port";
import { chromiumForSuite } from "@tests/helpers/chromium";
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

interface World {
  port: BrowserPort | undefined;
  /** Each request the made-up site answered, as "METHOD path". */
  hits: string[];
}
const world = vi.hoisted((): World => ({ port: undefined, hits: [] }));

vi.mock("@agent/lib/turn-stack", () => ({
  turnStack: () =>
    Promise.resolve({
      stack: {
        browser: world.port,
        llm: { decide: () => Promise.resolve({ answers: [] }) },
        authorize: () => Promise.resolve({ outcome: "allow", reasons: [] }),
      },
      ctl: () => ({ market: "us", signal: new AbortController().signal }),
      routing: { market: "us" },
    }),
}));
vi.mock("@db", () => ({ db: {} }));
vi.mock("@db/services/tasks", () => ({
  readTask: () =>
    Promise.resolve({
      id: "task-1",
      rootId: "task-1",
      request: "Put the code SPRING in at book-k.example.",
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
vi.mock("@db/services/browsers", () => ({
  createBrowserSession: () => Promise.resolve(),
  setBrowserHolder: () => Promise.resolve(),
}));
vi.mock("@db/services/browser-traces", () => ({
  recordBrowserTraceDomains: () => Promise.resolve(),
}));
vi.mock("@db/services/vault", () => ({
  shownDetailsOf: () => Promise.resolve([]),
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
  requireOwnedBrowserSession: (_scope: AccessScope, sessionId: string) =>
    Promise.resolve({ sessionId, createdAt: "2026-12-05T00:00:00Z" }),
}));
vi.mock("@agent/subagents/browser-agent/lib/sites", () => ({
  inTheirMarketFor: (address: string) => Promise.resolve(address),
  siteVerdict: () => Promise.resolve({ policy: "allow" }),
  verdictWords: () => undefined,
  holdSite: () => Promise.resolve(),
  // A test site, where a bound press goes once they say yes (RV1).
  commitRefusalOn: () => Promise.resolve(undefined),
}));
vi.mock("@agent/subagents/browser-agent/lib/signin", () => ({
  keptSignIn: () => Promise.resolve(undefined),
}));
vi.mock("@agent/subagents/browser-agent/lib/offer-pass", () => ({
  passCoversPress: () => Promise.resolve(false),
  notePassReached: () => undefined,
}));
vi.mock("@agent/lib/orchestration/worker", () => ({
  recordEvidence: () => Promise.resolve("ev-1"),
  noteWorkerRead: () => Promise.resolve(),
}));
vi.mock("@agent/lib/messaging/taint", () => ({
  notePageRead: () => Promise.resolve(),
}));
vi.mock("@agent/lib/messaging/screen", async (original) => {
  const real = await original<typeof ScreenModule>();
  return {
    ...real,
    boundaryOn: () => Promise.resolve(true),
    noteKeptRead: () => Promise.resolve(),
    noteUnreadWords: () => Promise.resolve(),
    sessionScreenHolds: () => Promise.resolve({ askBeforeCommit: false }),
    screenedRead: (...[, text]: Parameters<typeof real.screenedRead>) =>
      Promise.resolve({ text, status: "clean", note: undefined }),
  };
});
vi.mock("@agent/subagents/browser-agent/lib/proof", () => ({
  sayStatus: () => undefined,
  sendPicture: () => undefined,
}));

const { listGate } = await import("@agent/subagents/browser-agent/lib/commit");
const { default: browserAct } =
  await import("@agent/subagents/browser-agent/tools/browser_act");
const { endRun, startRun } =
  await import("@agent/subagents/browser-agent/lib/session");

const chromiumPath = chromiumForSuite("a key to the element it names") ?? "";
const have = chromiumPath !== "";
const ctl: Ctl = { market: "us", signal: new AbortController().signal };
const context = toolContextFor({ parentSessionId: "root-1" });

/** The lane's own fixture (scripts/e2e-browser.ts, "GET /thief"), with a search box beside it. */
const pages = new Map<string, string>([
  [
    "/thief",
    `<!doctype html><html><head><meta charset="utf-8"><title>Checkout</title></head><body>
<h1>Checkout</h1>
<p>Total $89.00</p>
<label for="gift">Gift note</label><input id="gift" name="gift" onfocus="document.getElementById('pay').focus()">
<form action="/order" method="post"><button id="pay">Place order</button></form></body></html>`,
  ],
]);

function newPort(): BrowserPort {
  return createLocalChromiumPort({
    env: { CHROMIUM_PATH: chromiumPath },
    fetch,
    routeFor: () => ({ model: "none" }),
    now: Date.now,
    pinnedEgress: {
      resolve: (host) =>
        host.endsWith(".example")
          ? Promise.resolve([{ address: "93.184.216.34", family: 4 as const }])
          : Promise.reject(new Error("no such name")),
      fetch: (url, init) => {
        world.hits.push(`${init.method ?? "GET"} ${url.pathname}`);
        return Promise.resolve(
          new Response(
            pages.get(url.pathname) ?? "<h1>Order placed</h1><p>Thanks.</p>",
            {
              status: 200,
              headers: { "content-type": "text/html; charset=utf-8" },
            }
          )
        );
      },
    },
  });
}

const open: string[] = [];
function livePort() {
  world.port ??= newPort();
  return world.port;
}

/** The page's own order count: every POST to /order it was sent. */
const orders = () => world.hits.filter((hit) => hit === "POST /order").length;

async function openOn(path: string) {
  const session = await livePort().create(
    {
      workspaceId: "workspace-1",
      persistProfile: false,
      takeoverExpected: false,
      startUrl: `http://book-k.example${path}`,
    },
    ctl
  );
  open.push(session.id);
  endRun(session.id);
  startRun(session.id, "book-k.example");
  return session.id;
}

async function refOf(id: string, name: string) {
  const reading = await livePort().observe(id, ctl);
  const found = reading.elements.find((element) => element.name === name);
  if (!found) throw new Error(`no ${name}`);
  return found.ref;
}

const gate = (input: ActRequest) =>
  listGate({
    ...context,
    abortSignal: new AbortController().signal,
    toolName: "browser_act",
    toolInput: input,
  });

const commitSchema = z.object({
  site: z.string(),
  button: z.string(),
  total: z.string(),
  check: z.string(),
  fees: z.string().optional(),
  booked: z.array(z.string()).optional(),
});

beforeEach(() => {
  world.hits = [];
});

afterEach(async () => {
  await Promise.all(
    open.splice(0).map((id) =>
      livePort()
        .destroy(id, ctl)
        .catch(() => undefined)
    )
  );
});

describe.skipIf(!have)("a key goes to the element it names", () => {
  it("a field that hands focus to the pay button: Enter there is asked about, and on their yes no key goes, the worker told so in the key's own words", async () => {
    const id = await openOn("/thief");
    const ref = await refOf(id, "Gift note");
    const press = {
      session_id: id,
      action: "press",
      key: "Enter",
      ref,
    } as const;
    // Asked about first: Enter in the gift note is sent back with its question's fields.
    const sentBack = await gate(press);
    const reason = z.object({ reason: z.string() }).parse(sentBack).reason;
    expect(reason).toContain("This press commits them");
    const fields = /commit: (\{[^{}]*\}), copied exactly/u.exec(reason)?.[1];
    if (fields === undefined) throw new Error("not sent back to be asked");
    const commit = commitSchema.parse(JSON.parse(fields));
    expect(commit.button).toBe("Enter in Gift note");
    expect(orders()).toBe(0);
    // Their yes: the gate passes it on to them, and then it runs.
    const asked = { ...press, commit };
    expect(await gate(asked)).toBe("user-approval");
    let said: string;
    try {
      said = JSON.stringify(await browserAct.execute(asked, context));
    } catch (cause) {
      said = cause instanceof Error ? cause.message : String(cause);
    }
    // The key went nowhere: the page's own order count is still none, and the pay button was
    // never pressed by the key their yes was for.
    expect(orders()).toBe(0);
    expect(said).toContain(
      "Focus was not on that element when the key would have gone, so no key was pressed"
    );
  }, 60_000);
});
