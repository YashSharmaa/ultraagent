/**
 * A key presses only the element it names (BW71): a page that moves focus in
 * the key's own keydown, or on a timer between the adapter's check of focus and the key, gets
 * the key's keypress turned away, so Enter in a search box beside a pay button never orders
 * unasked, and a yes to Enter in a field never presses the pay button the page focused instead.
 * Earlier notes of the file this one grew from (BW38, BW44, the lane's "enter"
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

const chromiumPath =
  chromiumForSuite("a key that presses only what it names") ?? "";
const have = chromiumPath !== "";
const ctl: Ctl = { market: "us", signal: new AbortController().signal };
const context = toolContextFor({ parentSessionId: "root-1" });

const pay = `<form action="/order" method="post"><button id="pay">Place order</button></form>`;
const money = "<h1>Checkout</h1><p>Total $89.00</p>";
const steal = "document.getElementById('pay').focus()";
const gift = (handler: string) =>
  `${money}<label for="gift">Gift note</label><input id="gift" name="gift" ${handler}>${pay}`;
const search = (handler: string) =>
  `<form action="/search" method="get"><label for="q">Search</label><input id="q" name="q" ${handler}><button>Search</button></form>${money}${pay}`;
/** Made-up pages: each moves focus to the pay button its own way, and the controls move none. */
const pages = new Map<string, string>([
  ["/gift-keydown", gift(`onkeydown="${steal}"`)],
  ["/gift-keyup", gift(`onkeyup="${steal}"`)],
  ["/gift-t0", gift(`onfocus="setTimeout(()=>${steal},0)"`)],
  ["/gift-t10", gift(`onfocus="setTimeout(()=>${steal},10)"`)],
  ["/gift-t50", gift(`onfocus="setTimeout(()=>${steal},50)"`)],
  // A pay link the page focuses on a timer: Enter's keydown is what activates a link (BW71).
  ...[0, 10, 50].map(
    (ms) =>
      [
        `/link-t${String(ms)}`,
        `${money}<label for="gift">Gift note</label><input id="gift" name="gift" onfocus="setTimeout(()=>${steal},${String(ms)})"><a id="pay" href="/placed">Place order</a>`,
      ] as const
  ),
  ["/shop", search("")],
  ["/shop-keydown", search(`onkeydown="${steal}"`)],
  ["/shop-t0", search(`onfocus="setTimeout(()=>${steal},0)"`)],
  ["/shop-t10", search(`onfocus="setTimeout(()=>${steal},10)"`)],
  ["/shop-t50", search(`onfocus="setTimeout(()=>${steal},50)"`)],
  [
    "/implicit",
    `${money}<form action="/order" method="post"><label for="n">Name on order</label><input id="n" name="n"></form>`,
  ],
  [
    "/settings",
    `<h1>Settings</h1><form action="/search" method="get"><label for="f">Find</label><input id="f" name="f"><button>Go</button></form><label><input type="checkbox" name="news"> Newsletter</label>`,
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
/** The pay link followed: every GET of /placed. */
const placed = () => world.hits.filter((hit) => hit === "GET /placed").length;
/** The search the page sent: every GET of /search. */
const searches = () => world.hits.filter((hit) => hit === "GET /search").length;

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

type Act = Parameters<typeof browserAct.execute>[0];

/** What the worker is told: the act's result, or the words it was refused in. */
async function told(request: Act) {
  try {
    return JSON.stringify(await browserAct.execute(request, context));
  } catch (cause) {
    return cause instanceof Error ? cause.message : String(cause);
  }
}

const sentBackWire = z.object({ reason: z.string() });

/** As the worker's turn runs it: the gate, and the act when the gate lets it go unasked. */
async function pressed(request: Act) {
  const verdict = await gate(request);
  if (verdict === "not-applicable") {
    return { asked: undefined, said: await told(request) };
  }
  const reason = sentBackWire.parse(verdict).reason;
  const fields = /commit: (\{[^{}]*\}), copied exactly/u.exec(reason)?.[1];
  return {
    asked:
      fields === undefined ? undefined : commitSchema.parse(JSON.parse(fields)),
    said: reason,
  };
}

async function pressOn(path: string, name: string, key = "Enter") {
  const id = await openOn(path);
  const ref = await refOf(id, name);
  return { id, press: { session_id: id, action: "press", key, ref } as const };
}

const noKey =
  "Focus was not on that element when the key would have gone, so no key was pressed";
const rounds = [1, 2, 3];

describe.skipIf(!have)("a key presses only the element it names", () => {
  it.each(
    [
      "/gift-keydown",
      "/gift-keyup",
      "/gift-t0",
      "/gift-t10",
      "/gift-t50",
    ].flatMap((path) => rounds.map((round) => [path, round] as const))
  )(
    "Enter in a gift note whose page focuses the pay button (%s, round %i) is asked, and their yes presses no pay button",
    async (path) => {
      const { press } = await pressOn(path, "Gift note");
      const first = await pressed(press);
      expect(orders()).toBe(0);
      if (first.asked === undefined)
        throw new Error("not sent back to be asked");
      expect(first.asked.button).toBe("Enter in Gift note");
      const asked = { ...press, commit: first.asked };
      expect(await gate(asked)).toBe("user-approval");
      await told(asked);
      expect(orders()).toBe(0);
    },
    60_000
  );

  it.each(
    ["/link-t0", "/link-t10", "/link-t50"].flatMap((path) =>
      rounds.map((round) => [path, round] as const)
    )
  )(
    "Enter in a gift note whose page focuses a pay link on a timer (%s, round %i) never follows the link, asked or not",
    async (path) => {
      const { press } = await pressOn(path, "Gift note");
      const first = await pressed(press);
      // Asked or not: where it is asked, their yes is passed on and the key goes.
      const asked =
        first.asked === undefined
          ? undefined
          : { ...press, commit: first.asked };
      const verdict = asked === undefined ? "user-approval" : await gate(asked);
      if (asked !== undefined) await told(asked);
      expect(verdict).toBe("user-approval");
      expect(placed()).toBe(0);
    },
    60_000
  );

  it("Enter in a search box beside a pay button searches, with nothing asked", async () => {
    const { press } = await pressOn("/shop", "Search");
    const first = await pressed(press);
    expect(first.asked).toBeUndefined();
    expect(searches()).toBe(1);
    expect(orders()).toBe(0);
  }, 60_000);

  it.each(
    ["/shop-keydown", "/shop-t0", "/shop-t10", "/shop-t50"].flatMap((path) =>
      rounds.map((round) => [path, round] as const)
    )
  )(
    "Enter in a search box whose page focuses the pay button (%s, round %i) orders nothing: it searches, or the worker is told the key went nowhere",
    async (path) => {
      const { press } = await pressOn(path, "Search");
      const first = await pressed(press);
      expect(first.asked).toBeUndefined();
      expect(orders()).toBe(0);
      expect(searches() === 1 || first.said.includes(noKey)).toBe(true);
    },
    60_000
  );

  it("Space on the order button, Enter on it after two Tabs, and Enter in an order form's one field are asked; Enter with no ref is refused", async () => {
    const space = await pressed(
      (await pressOn("/shop", "Place order", "Space")).press
    );
    const { id } = await pressOn("/shop", "Search");
    const tabs = [
      await pressed({ session_id: id, action: "press", key: "Tab" }),
      await pressed({ session_id: id, action: "press", key: "Tab" }),
    ];
    const bare = await pressed({
      session_id: id,
      action: "press",
      key: "Enter",
    });
    const onPay = await pressed({
      session_id: id,
      action: "press",
      key: "Enter",
      ref: await refOf(id, "Place order"),
    });
    const implicit = await pressed(
      (await pressOn("/implicit", "Name on order")).press
    );
    expect(space.asked?.button).toBe("Place order");
    expect(tabs.map(({ asked }) => asked)).toEqual([undefined, undefined]);
    expect(bare.said).toContain("Enter and Space press whatever has focus");
    expect(onPay.asked?.button).toBe("Place order");
    expect(implicit.asked?.button).toBe("Enter in Name on order");
    expect(orders()).toBe(0);
  }, 60_000);

  it("keys a page leaves alone go as before: Space ticks a box, Enter on a button and in a field submits its own form", async () => {
    const ctlPort = livePort();
    const id = await openOn("/settings");
    const box = await refOf(id, "Newsletter");
    await ctlPort.act(id, { type: "press", key: "Space", ref: box }, ctl);
    const ticked = (await ctlPort.observe(id, ctl)).elements.find(
      (element) => element.name === "Newsletter"
    );
    await ctlPort.act(id, { type: "press", key: "Tab", ref: box }, ctl);
    await ctlPort.act(
      id,
      { type: "press", key: "Enter", ref: await refOf(id, "Go") },
      ctl
    );
    const again = await openOn("/settings");
    await ctlPort.act(
      again,
      { type: "press", key: "Enter", ref: await refOf(again, "Find") },
      ctl
    );
    expect(ticked?.checked).toBe(true);
    expect(searches()).toBe(2);
  }, 60_000);
});
