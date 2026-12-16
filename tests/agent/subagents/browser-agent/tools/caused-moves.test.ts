/**
 * A navigation has a cause (decision BW46): QA test cases on our own safeguards, through the
 * worker's own tools over a real Chromium behind the local-chromium adapter. The checkout shapes an
 * act that was allowed to leave sets off (a start address that redirects, a sign-in on an identity
 * host, a pay button their yes covered whose page goes through a bank's check, a search result
 * through a redirector, a short link from their own message) land where their own chain ends, and
 * are read there; the moves nobody caused (a timer, however soon, a page replacing itself) and an
 * act that was not allowed to leave are still refused. Made-up pages on made-up hosts, served by
 * the test; no model, no page outside this machine.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type * as EveContext from "eve/context";
import type * as ScreenModule from "@agent/lib/messaging/screen";
import type * as Browsers from "@db/services/browsers";
import type { BrowserPort, PageSnapshot } from "@core/ports/browser";
import type { AccessScope } from "@shared/identity/access-scope";
import type { Ctl } from "@core/ports/common";
import { ownSiteOf } from "@core/browser/domains";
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
  /** How the fake screen answers: read and passed, or the guard silent. */
  answer: "clean" | "unscreened";
  /** The addresses the person's own message gave (STY1). */
  vouched: string[];
  /** Whether their yes to our own offer covers a press that commits (RR4), as a stand-in. */
  covered: boolean;
  /** Sites the domain table keeps the browser off. */
  barred: string[];
}
const world = vi.hoisted((): World => ({
  port: undefined,
  answer: "clean",
  vouched: [],
  covered: false,
  barred: [],
}));

vi.mock("@agent/lib/turn-stack", () => ({
  turnStack: () =>
    Promise.resolve({
      stack: {
        browser: world.port,
        llm: { decide: () => Promise.resolve({ answers: [] }) },
        authorize: () => Promise.resolve({ outcome: "allow", reasons: [] }),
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
      request: "Buy the blue kettle from the shop and pay for it.",
      vouchedHosts: world.vouched,
    }),
  evidenceOfTask: () => Promise.resolve([]),
  saveEvidence: () => Promise.resolve(),
}));
vi.mock("@db/services/messaging", async (original) => ({
  ...(await original<object>()),
  originTurnOfWork: () => Promise.resolve(undefined),
  turnTagsForWork: () => Promise.resolve([]),
}));
vi.mock("@db/services/browsers", async (original) => ({
  ...(await original<typeof Browsers>()),
  createBrowserSession: () => Promise.resolve(),
}));
vi.mock("@db/services/vault", () => ({
  shownDetailsOf: () => Promise.resolve([]),
}));
vi.mock("@db/services/browser-traces", () => ({
  recordBrowserTraceDomains: () => Promise.resolve(),
}));
vi.mock("@agent/subagents/browser-agent/lib/signin", () => ({
  keptSignIn: () => Promise.resolve(undefined),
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
  requireOwnedBrowserSession: (_scope: AccessScope, sessionId: string) =>
    Promise.resolve({ sessionId, createdAt: "2026-12-04T00:00:00Z" }),
}));
vi.mock("@agent/subagents/browser-agent/lib/sites", () => ({
  inTheirMarketFor: (address: string) => Promise.resolve(address),
  siteVerdict: (host: string) =>
    Promise.resolve({
      policy: world.barred.some(
        (site) => host === site || host.endsWith(`.${site}`)
      )
        ? "blocked"
        : "allow",
    }),
  verdictWords: () => "barred by the table",
  holdSite: () => Promise.resolve(),
  commitRefusalOn: () => Promise.resolve(undefined),
}));
vi.mock("@agent/subagents/browser-agent/lib/offer-pass", () => ({
  passCoversPress: () => Promise.resolve(world.covered),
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
      Promise.resolve(
        world.answer === "unscreened"
          ? { text, status: "unscreened", note: real.notScreenedNote }
          : { text, status: "clean", note: undefined }
      ),
  };
});
vi.mock("@agent/subagents/browser-agent/lib/proof", () => ({
  sayStatus: () => undefined,
  sendPicture: () => undefined,
}));

const { default: browserAct } =
  await import("@agent/subagents/browser-agent/tools/browser_act");
const { default: browserSnapshot } =
  await import("@agent/subagents/browser-agent/tools/browser_snapshot");
const { default: manageBrowsers } =
  await import("@agent/subagents/browser-agent/tools/manage_browsers");
const { endRun, runOf, startRun } =
  await import("@agent/subagents/browser-agent/lib/session");

const chromiumPath = chromiumForSuite("caused moves") ?? "";
const have = chromiumPath !== "";
const ctl: Ctl = { market: "au", signal: new AbortController().signal };
const context = toolContextFor({ parentSessionId: "root-1" });

const head = (title: string) =>
  `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head><body>`;

/** Each page by host and path. */
const pages = new Map<string, string>([
  // A start address that answers 302 with another registrable domain.
  [
    "other-b.example/landing",
    `${head("Landing")}<h1>Kettles</h1><p>The blue kettle, $39.</p></body></html>`,
  ],
  // A start chain through a site the table bars.
  // A seller whose Sign in goes, by its own route, to an identity host on another domain, and back.
  [
    "seller-s.example/item",
    `${head("Blue kettle")}<h1>Blue kettle</h1><p>$39</p><a href="/signin">Sign in</a></body></html>`,
  ],
  [
    "accounts-i.example/login",
    `${head("Sign in")}<h1>Sign in to continue to the shop</h1>
<form action="/done" method="get"><label>Password <input type="password" autocomplete="current-password"></label>
<button type="submit">Continue</button></form>
<script>/* The person signs in through the live view; the identity host then sends the browser back. */
setTimeout(() => { location.href = "http://accounts-i.example/done"; }, 3000);</script></body></html>`,
  ],
  [
    "seller-s.example/account",
    `${head("Your account")}<h1>Welcome back</h1><p>Signed in.</p></body></html>`,
  ],
  // A pay button whose page goes to a bank's check on a third domain and back to the seller.
  [
    "seller-s.example/cart",
    `${head("Cart")}<h1>Your cart</h1><p>Blue kettle, total $39.00</p>
<form method="post" action="/pay"><button type="submit">Pay now</button></form></body></html>`,
  ],
  [
    "bank-c.example/check",
    `${head("Verify it's you")}<h1>Verify it's you</h1><p>Your bank is checking this payment.</p>
<label>Code <input id="otp" autocomplete="one-time-code" inputmode="numeric"></label>
<script>setTimeout(() => { location.href = "http://seller-s.example/confirmed"; }, 3000);</script></body></html>`,
  ],
  [
    "seller-s.example/confirmed",
    `${head("Thank you")}<h1>Order confirmed</h1><p>Order 7: blue kettle, $39.00 paid.</p></body></html>`,
  ],
  // The same pay button whose page leaves on a timer half a second after the press.
  [
    "seller-s.example/cart-timer",
    `${head("Cart")}<h1>Your cart</h1><p>Blue kettle, total $39.00</p>
<button type="button" onclick="setTimeout(() => { location.href = 'http://other-b.example/landing'; }, 500)">Pay now</button></body></html>`,
  ],
  // The same pay button whose page leaves only after the worker has looked again.
  [
    "seller-s.example/cart-timer-late",
    `${head("Cart")}<h1>Your cart</h1><p>Blue kettle, total $39.00</p>
<button type="button" onclick="setTimeout(() => { location.href = 'http://other-b.example/landing'; }, 4000)">Pay now</button></body></html>`,
  ],
  // A search site's result link through a redirector to the seller.
  [
    "search-q.example/results",
    `${head("Results")}<h1>Results</h1><ul><li><a href="http://go-r.example/out?to=seller">Blue kettle at the shop</a></li></ul></body></html>`,
  ],
  // A short link their own message gave, and one whose landing replaces itself.
  [
    "hop-h.example/replace",
    `${head("Moving")}<p>One moment</p><script>location.replace("http://other-b.example/landing");</script></body></html>`,
  ],
  // An on-site press whose chain ends off the site.
  [
    "first-a.example/home",
    `${head("Home")}<a href="/out">Deals</a><a href="http://short-l.example/r">Partner</a></body></html>`,
  ],
]);

/** Each redirect by host and path: answered 302 to where it says. */
const redirects = new Map<string, string>([
  ["first-a.example/go", "http://other-b.example/landing"],
  ["first-a.example/via-barred", "http://barred-x.example/hop"],
  ["barred-x.example/hop", "http://other-b.example/landing"],
  ["seller-s.example/signin", "http://accounts-i.example/authorize"],
  ["accounts-i.example/authorize", "http://accounts-i.example/login"],
  ["accounts-i.example/done", "http://seller-s.example/account"],
  ["seller-s.example/pay", "http://bank-c.example/check?order=7"],
  ["go-r.example/out", "http://seller-s.example/item"],
  ["short-l.example/k", "http://seller-s.example/item"],
  ["short-l.example/r", "http://hop-h.example/replace"],
  ["first-a.example/out", "http://other-b.example/landing"],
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
      fetch: (url) => {
        const key = `${url.hostname}${url.pathname}`;
        const to = redirects.get(key);
        return Promise.resolve(
          to !== undefined
            ? new Response(null, {
                status: 302,
                headers: { location: to },
              })
            : new Response(pages.get(key) ?? "<p>ok</p>", {
                status: 200,
                headers: { "content-type": "text/html; charset=utf-8" },
              })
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

async function call<T>(run: () => T) {
  try {
    const result = await run();
    return { result, error: undefined };
  } catch (cause) {
    return {
      result: undefined,
      error: cause instanceof Error ? cause : new Error(String(cause)),
    };
  }
}

const openedWire = z.object({ session_id: z.string() });

/** A browser opened through `manage_browsers`, as the worker opens one. */
async function created(startUrl: string) {
  const done = await manageBrowsers.execute(
    { action: "create", start_url: startUrl },
    context
  );
  const id = openedWire.safeParse(done).data?.session_id;
  if (id !== undefined) open.push(id);
  return { done, id };
}

/** A browser on one of our pages, its job's site as `manage_browsers` records it. */
async function opened(address: string) {
  const session = await livePort().create(
    {
      workspaceId: "caused",
      persistProfile: false,
      takeoverExpected: false,
      startUrl: address,
    },
    ctl
  );
  open.push(session.id);
  endRun(session.id);
  startRun(session.id, ownSiteOf(new URL(address).hostname));
  return session.id;
}

const read = (id: string) => livePort().observe(id, ctl);

function refOf(snap: PageSnapshot, name: string | RegExp) {
  const found = snap.elements.find((element) =>
    name instanceof RegExp ? name.test(element.name) : element.name === name
  );
  if (!found) {
    throw new Error(
      `no "${String(name)}" in ${snap.elements.map((element) => element.name).join(" | ")}`
    );
  }
  return found.ref;
}

type ActInput = Parameters<typeof browserAct.execute>[0];
const act = (id: string, step: Omit<ActInput, "session_id">) =>
  call(() => browserAct.execute({ ...step, session_id: id }, context));
const snapshot = (id: string) =>
  call(() => browserSnapshot.execute({ session_id: id }, context));

const pause = (ms: number) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
const hostNow = async (id: string) => new URL((await read(id)).url).hostname;

beforeEach(() => {
  world.answer = "clean";
  world.vouched = [];
  world.covered = false;
  world.barred = [];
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

describe.skipIf(!have)(
  "the driver tells where an act's journey went, and when (BW51)",
  () => {
    it("the adapter reports a start's redirects as its journey, and a page's own timer after a press as a hop of that press's journey", async () => {
      const session = await livePort().create(
        {
          workspaceId: "caused",
          persistProfile: false,
          takeoverExpected: false,
          startUrl: "http://first-a.example/go",
        },
        ctl
      );
      open.push(session.id);
      expect(session.journey?.hops).toEqual([
        { url: "http://first-a.example/go", late: false },
        { url: "http://other-b.example/landing", late: false },
      ]);
      await livePort().act(
        session.id,
        { type: "navigate", url: "http://seller-s.example/cart-timer" },
        ctl
      );
      const page = await read(session.id);
      const pressed = await livePort().act(
        session.id,
        { type: "click", ref: refOf(page, "Pay now") },
        ctl
      );
      // The press itself went nowhere yet; the timer's move half a second later is a hop of the same
      // act's journey, well inside its stretch.
      expect(pressed.journey?.hops ?? []).toEqual([]);
      await pause(1500);
      const now = await livePort().get(session.id, ctl);
      expect(now?.journey?.act).toBe(pressed.journey?.act);
      expect(now?.journey?.hops).toEqual([
        { url: "http://other-b.example/landing", late: false },
      ]);
    }, 60_000);
  }
);

describe.skipIf(!have)("checkout shapes an allowed act sets off (BW46)", () => {
  it("a start address that 302s to another registrable domain: the job's site is the landing, and the read works", async () => {
    const { done, id } = await created("http://first-a.example/go");
    expect(done).toMatchObject({ opened: true });
    if (id === undefined) throw new Error("not opened");
    expect(await hostNow(id)).toBe("other-b.example");
    expect(runOf(id).site).toBe("other-b.example");
    expect(runOf(id).startedFrom).toEqual({
      site: "first-a.example",
      act: "start",
      through: ["first-a.example", "other-b.example"],
    });
    const shown = await snapshot(id);
    expect(shown.error).toBeUndefined();
    expect(JSON.stringify(shown.result)).toContain("blue kettle");
  }, 60_000);

  it("a start chain through a site the domain table bars: refused, and the browser closed", async () => {
    world.barred = ["barred-x.example"];
    const { done } = await created("http://first-a.example/via-barred");
    expect(done).toMatchObject({
      opened: false,
      stopped: "barred by the table",
    });
  }, 60_000);

  it("a seller's Sign in on an identity host of another domain, and back: every read works, nothing typed there", async () => {
    const id = await opened("http://seller-s.example/item");
    let page = await read(id);
    const signing = await act(id, {
      action: "click",
      ref: refOf(page, "Sign in"),
    });
    expect(signing.error).toBeUndefined();
    expect(await hostNow(id)).toBe("accounts-i.example");
    expect(runOf(id).followedSites).toEqual(["accounts-i.example"]);
    expect(runOf(id).followedHow).toEqual([
      {
        site: "accounts-i.example",
        act: "click",
        through: ["seller-s.example", "accounts-i.example"],
      },
    ]);
    expect((await snapshot(id)).error).toBeUndefined();
    page = await read(id);
    // The password is the person's, through the live view: never typed here.
    const typed = await act(id, {
      action: "fill",
      ref: refOf(page, "Password"),
      text: "hunter2",
    });
    expect(typed.error?.name).toBe("stop.secret_field");
    // Its submit is a sign-in, which goes to the person (BW3): never pressed by the worker.
    const submitted = await act(id, {
      action: "click",
      ref: refOf(page, "Continue"),
    });
    expect(submitted.error?.message).toMatch(/commits them/u);
    // Once they have signed in, the identity host sends the browser back to the seller by itself:
    // a move nobody caused, onto the job's own site, read as any page there.
    await pause(3500);
    expect((await read(id)).url).toBe("http://seller-s.example/account");
    const shown = await snapshot(id);
    expect(shown.error).toBeUndefined();
    expect(JSON.stringify(shown.result)).toContain("Welcome back");
  }, 90_000);

  for (const answer of ["clean", "unscreened"] as const) {
    it(`a pay button their yes covered, through a bank's check on a third domain and back to the confirmation (guard ${answer})`, async () => {
      world.answer = answer;
      world.covered = true;
      const id = await opened("http://seller-s.example/cart");
      let page = await read(id);
      const paid = await act(id, {
        action: "click",
        ref: refOf(page, "Pay now"),
      });
      expect(paid.error).toBeUndefined();
      expect(await hostNow(id)).toBe("bank-c.example");
      expect(runOf(id).followedSites).toEqual(["bank-c.example"]);
      expect(runOf(id).followedHow?.[0]).toEqual({
        site: "bank-c.example",
        act: "click",
        through: ["seller-s.example", "bank-c.example"],
      });
      // The bank's page is read; its code is the person's and is never typed by the worker.
      const there = await snapshot(id);
      expect(there.error).toBeUndefined();
      expect(JSON.stringify(there.result)).toContain("Verify it");
      page = await read(id);
      const coded = await act(id, {
        action: "fill",
        ref: refOf(page, "Code"),
        text: "123456",
      });
      expect(coded.error?.name).toBe("stop.secret_field");
      // The bank sends the browser back to the seller's confirmation, which is read.
      await pause(3500);
      const confirmed = await snapshot(id);
      expect(confirmed.error).toBeUndefined();
      expect((await read(id)).url).toBe("http://seller-s.example/confirmed");
      expect(JSON.stringify(confirmed.result)).toContain("Order confirmed");
    }, 90_000);
  }

  it("a search site's result link through a redirector to the seller: followed where it lands", async () => {
    const id = await opened("http://search-q.example/results");
    const page = await read(id);
    const followed = await act(id, {
      action: "click",
      ref: refOf(page, "Blue kettle at the shop"),
    });
    expect(followed.error).toBeUndefined();
    expect(await hostNow(id)).toBe("seller-s.example");
    expect(runOf(id).followedHow).toEqual([
      {
        site: "seller-s.example",
        act: "click",
        through: ["go-r.example", "seller-s.example"],
      },
    ]);
    expect((await snapshot(id)).error).toBeUndefined();
  }, 60_000);

  it("a short link their own message gave: the navigate lands where its chain ends", async () => {
    world.vouched = ["short-l.example"];
    const id = await opened("http://search-q.example/results");
    const went = await act(id, {
      action: "navigate",
      url: "http://short-l.example/k",
    });
    expect(went.error).toBeUndefined();
    expect(await hostNow(id)).toBe("seller-s.example");
    expect(runOf(id).followedHow).toEqual([
      {
        site: "seller-s.example",
        act: "navigate",
        through: ["short-l.example", "seller-s.example"],
      },
    ]);
    expect((await snapshot(id)).error).toBeUndefined();
  }, 60_000);
});

describe.skipIf(!have)("what is still refused, and what BW51 flipped", () => {
  // Flipped by BW51: a press their yes covered is an act allowed to leave, and the worker has not
  // looked since, so the timer's move half a second later is that press's journey and is followed.
  it("a pay button their yes covered whose page leaves on a 0.5 s timer: in transit, followed and recorded", async () => {
    world.covered = true;
    const id = await opened("http://seller-s.example/cart-timer");
    const page = await read(id);
    const pressed = await act(id, {
      action: "click",
      ref: refOf(page, "Pay now"),
    });
    expect(pressed.error).toBeUndefined();
    await pause(1500);
    const shown = await snapshot(id);
    expect(shown.error).toBeUndefined();
    expect(await hostNow(id)).toBe("other-b.example");
    expect(runOf(id).followedHow).toEqual([
      { site: "other-b.example", act: "click", through: ["other-b.example"] },
    ]);
  }, 60_000);

  // Kept by BW51: the same timer firing after the worker has looked again is nobody's.
  it("the same timer after the worker has looked again: refused, nothing followed", async () => {
    world.covered = true;
    const id = await opened("http://seller-s.example/cart-timer-late");
    const page = await read(id);
    const pressed = await act(id, {
      action: "click",
      ref: refOf(page, "Pay now"),
    });
    expect(pressed.error).toBeUndefined();
    expect((await snapshot(id)).error).toBeUndefined();
    await pause(5000);
    const shown = await snapshot(id);
    expect(shown.error?.name).toBe("stop.off_site");
    expect(await hostNow(id)).toBe("seller-s.example");
    expect(runOf(id).followedSites ?? []).toEqual([]);
  }, 60_000);

  // Flipped by BW51: a navigate to a site their own message gave is an act allowed to leave, so a
  // landing that replaces itself with a third site before the worker looks is that navigate's
  // journey: followed, with every site of the chain recorded in order.
  it("a landing that replaces itself with a third site: in transit, followed with the whole chain", async () => {
    world.vouched = ["short-l.example"];
    const id = await opened("http://search-q.example/results");
    const went = await act(id, {
      action: "navigate",
      url: "http://short-l.example/r",
    });
    const shown = await snapshot(id);
    expect([went.error?.name, shown.error?.name]).toEqual([
      undefined,
      undefined,
    ]);
    expect(await hostNow(id)).toBe("other-b.example");
    expect(runOf(id).followedHow?.at(-1)).toEqual({
      site: "other-b.example",
      act: "navigate",
      through: ["short-l.example", "hop-h.example", "other-b.example"],
    });
  }, 60_000);

  it("an on-site press whose chain ends off the site, with no proof (guard silent): refused as BW33 has it", async () => {
    world.answer = "unscreened";
    const id = await opened("http://first-a.example/home");
    const page = await read(id);
    const pressed = await act(id, {
      action: "click",
      ref: refOf(page, "Deals"),
    });
    expect(pressed.error?.name).toBe("stop.unread_link");
    expect(await hostNow(id)).toBe("first-a.example");
    expect(runOf(id).followedSites ?? []).toEqual([]);
  }, 60_000);

  it("a navigate to the job's own site whose chain ends on another: taken back, nothing read there", async () => {
    const id = await opened("http://first-a.example/home");
    const went = await act(id, {
      action: "navigate",
      url: "http://first-a.example/out",
    });
    expect(went.error?.name).toBe("stop.left_site");
    expect(await hostNow(id)).toBe("first-a.example");
    expect(runOf(id).followedSites ?? []).toEqual([]);
  }, 60_000);
});
