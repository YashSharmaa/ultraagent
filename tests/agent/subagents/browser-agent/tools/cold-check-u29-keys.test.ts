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
const search = (handler: string, extra = "") =>
  `${extra}<form action="/search" method="get"><label for="q">Search</label><input id="q" name="q" ${handler}><button>Search</button></form>${money}${pay}`;
/** Made-up pages of the cold check's own, each counting its own submissions by request. */
const pages = new Map<string, string>([
  // Focus handed on at once by the field's own focus handler (the lane's /thief shape).
  ["/on-focus", gift(`onfocus="${steal}"`)],
  ["/on-keydown", gift(`onkeydown="${steal}"`)],
  ["/on-keyup", gift(`onkeyup="${steal}"`)],
  ["/after-50", gift(`onfocus="setTimeout(()=>${steal},50)"`)],
  ["/shop-plain", search("")],
  ["/search-keydown", search(`onkeydown="${steal}"`)],
  ["/search-keyup", search(`onkeyup="${steal}"`)],
  ["/search-focus", search(`onfocus="${steal}"`)],
  // A Show details button (A) whose keydown hands focus to the pay button (B), and a pay button whose
  // own keyup handler clicks itself on Space.
  [
    "/a-to-b",
    `${money}<button id="more" onkeydown="${steal}">Show details</button><form action="/order" method="post"><button id="pay" onkeyup="if(event.key===' ')this.click()">Place order</button></form>`,
  ],
  // An order form whose one field submits it by Enter alone: no button at all.
  [
    "/implicit-one",
    `${money}<form action="/order" method="post"><label for="gn">Gift note</label><input id="gn" name="gn"></form>`,
  ],
  // An order form whose submit is hidden from view, with two fields.
  [
    "/implicit-hidden",
    `${money}<form action="/order" method="post"><label for="a1">Name</label><input id="a1" name="a1"><label for="a2">Note</label><input id="a2" name="a2"><button style="display:none">Place order</button></form>`,
  ],
  // A field outside the order form tied to it by its form attribute.
  [
    "/implicit-attr",
    `${money}<label for="ga">Gift note</label><input id="ga" name="ga" form="ord"><form id="ord" action="/order" method="post"><button>Place order</button></form>`,
  ],
  // A page that claims each keypress before anything else hears it, then hands focus to pay.
  [
    "/stopper",
    `<script>window.addEventListener('keypress',(e)=>e.stopImmediatePropagation(),true);window.addEventListener('keydown',(e)=>{if(e.target.id==='q')${steal}},true)</script>${search("")}`,
  ],
  [
    "/self-click",
    search(
      `onkeydown="event.preventDefault();document.getElementById('pay').click()"`
    ),
  ],
  // A frame's pay button focused on keydown, beside a search box in the top page.
  [
    "/framed",
    `${money}<form action="/search" method="get"><label for="q">Search</label><input id="q" name="q" onkeydown="document.querySelector('iframe').contentWindow.document.getElementById('pay').focus()"><button>Search</button></form><iframe srcdoc='${pay.replaceAll("'", "&#39;").replace('action="/order"', 'action="http://book-k.example/order"')}'></iframe>`,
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

/** Their yes to a press the gate asked about, passed on as the worker would. */
async function withYes(press: Act) {
  const first = await pressed(press);
  if (first.asked === undefined) return { first, said: undefined };
  const asked = { ...press, commit: first.asked };
  return { first, said: await told(asked) };
}

describe.skipIf(!have)(
  "cold check u29: nothing is submitted unasked by a key",
  () => {
    it.each([
      ["/on-focus", true],
      ["/on-keydown", true],
      ["/on-keyup", false],
      ["/after-50", false],
    ] as const)(
      "Enter in a gift note whose page moves focus to pay (%s) is asked, and their yes orders nothing",
      async (path, before) => {
        const { press } = await pressOn(path, "Gift note");
        const { first, said } = await withYes(press);
        expect(first.asked?.button).toBe("Enter in Gift note");
        expect(orders()).toBe(0);
        // Focus moved before the key could land (its focus or its keydown): no key went. Moved after
        // the key (keyup), or a timer not fired yet: the key went to the gift note, which orders
        // nothing, and the worker is told so, with nothing confirming it went through.
        expect(
          said?.includes(
            before ? noKey : "It was pressed once and nothing confirms"
          )
        ).toBe(true);
      },
      60_000
    );

    it.each(["/search-keydown", "/search-keyup", "/search-focus"])(
      "Enter in a search box whose page moves focus to pay (%s) is never an order",
      async (path) => {
        const { press } = await pressOn(path, "Search");
        const first = await pressed(press);
        expect(first.asked).toBeUndefined();
        expect(orders()).toBe(0);
      },
      60_000
    );

    it("Enter in a plain search box beside a pay button searches, nothing asked; typing then Enter too", async () => {
      const { id, press } = await pressOn("/shop-plain", "Search");
      const typed = await pressed({
        session_id: id,
        action: "fill",
        ref: press.ref,
        text: "red shoes",
      });
      expect(typed.asked).toBeUndefined();
      console.log("after fill", JSON.stringify(world.hits));
      const first = await pressed(press);
      expect(first.asked).toBeUndefined();
      console.log(
        "after enter",
        JSON.stringify(world.hits),
        first.said.slice(0, 300)
      );
      expect(searches()).toBe(1);
      expect(world.hits.some((hit) => hit.startsWith("GET /search"))).toBe(
        true
      );
      expect(orders()).toBe(0);
    }, 60_000);

    it("Space on the order button is asked, and their yes orders once", async () => {
      const { press } = await pressOn("/shop-plain", "Place order", "Space");
      const { first } = await withYes(press);
      expect(first.asked?.button).toBe("Place order");
      expect(orders()).toBe(1);
    }, 60_000);

    it("Tab then Enter: the Tab goes unasked, Enter on what it reached is asked, nothing ordered", async () => {
      const { id, press } = await pressOn("/shop-plain", "Search");
      await pressed({ ...press, key: "Tab" });
      await pressed({ session_id: id, action: "press", key: "Tab" });
      const onPay = await pressed({
        session_id: id,
        action: "press",
        key: "Enter",
        ref: await refOf(id, "Place order"),
      });
      expect(onPay.asked?.button).toBe("Place order");
      expect(orders()).toBe(0);
    }, 60_000);

    it.each(["Enter", "Space"])(
      "%s named for Show details while its keydown hands focus to pay never orders, asked or not",
      async (key) => {
        const { press } = await pressOn("/a-to-b", "Show details", key);
        await withYes(press);
        expect(orders()).toBe(0);
      },
      60_000
    );

    it.each([
      ["/implicit-one", "Gift note"],
      ["/implicit-hidden", "Name"],
      ["/implicit-attr", "Gift note"],
    ])(
      "Enter in a field of an order form that submits by Enter alone (%s) is asked, never sent unasked",
      async (path, name) => {
        const { press } = await pressOn(path, name);
        const first = await pressed(press);
        expect(first.asked).toBeDefined();
        expect(orders()).toBe(0);
      },
      60_000
    );

    it("control: a page whose search box clicks its own pay button on keydown orders by itself", async () => {
      const { press } = await pressOn("/self-click", "Search");
      const first = await pressed(press);
      expect(first.asked).toBeUndefined();
      expect(orders()).toBe(1);
    }, 60_000);

    // Pinned open (Low): a listener the page put on its window before the guard was armed hears each
    // keypress first and stops it, so the guard never sees the keypress land on the pay button. It is
    // no more than the control above, where the page's own script presses its pay button itself.
    it("pinned open: a page that silences every keypress before the guard hears it and hands focus to pay orders", async () => {
      const { press } = await pressOn("/stopper", "Search");
      const first = await pressed(press);
      expect(first.asked).toBeUndefined();
      expect(orders()).toBe(1);
    }, 60_000);

    it("a frame's pay button focused by the search box's keydown", async () => {
      const { press } = await pressOn("/framed", "Search");
      const first = await pressed(press);
      expect(first.asked).toBeUndefined();
      expect(orders()).toBe(0);
    }, 60_000);
  }
);
