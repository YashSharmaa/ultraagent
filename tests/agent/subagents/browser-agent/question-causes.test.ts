/**
 * Every question a booking asks has a named cause (BA-QUESTION-CAUSE; the browser-agent review's
 * improvement 6; decisions PJ). The three bench flows that asked more than once, every run, on
 * both recorded benches (the lazy list 2, the long page 2, the fixed bars and cookie banner 3),
 * replayed through the worker's own gates on the real pages in real Chromium, at $0: each press a
 * run makes on the flow's own pages, sent back with its commit fields and sent again with them, as
 * eve asks, and the one details question on the review page every flow ends on. Each asks, and
 * each question is counted once, by its cause. Made-up places and people.
 */
import type { Server } from "node:http";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { z } from "zod";
import type * as EveContext from "eve/context";
import type { BrowserPort } from "@core/ports/browser";
import type { Ctl } from "@core/ports/common";
import type { AccessScope } from "@shared/identity/access-scope";
import type { ActRequest } from "@agent/subagents/browser-agent/lib/commit";
import { createLocalChromiumPort } from "@adapters/browser/local-chromium/port";
import { chromiumForSuite } from "@tests/helpers/chromium";
import {
  newSiteState,
  siteEgress,
  startSite,
} from "@tests/helpers/browser-sites";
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
}
const world = vi.hoisted((): World => ({ port: undefined }));

vi.mock("@agent/lib/turn-stack", () => ({
  turnStack: () =>
    Promise.resolve({
      stack: {
        browser: world.port,
        // The bench runs the code floor alone: the model's question is never asked here.
        llm: { decide: () => Promise.resolve({ answers: [] }) },
        authorize: (action: { readonly browserAddress?: string }) =>
          Promise.resolve({
            outcome: action.browserAddress === undefined ? "deny" : "allow",
            reasons: [],
          }),
      },
      ctl: () => ({ market: "us", signal: new AbortController().signal }),
      routing: { market: "us" },
    }),
}));
vi.mock("@agent/subagents/browser-agent/lib/access", () => ({
  requireWorkerScope: () =>
    Promise.resolve({ userId: "user-1", workspaceId: "workspace-1" }),
}));
vi.mock("@agent/subagents/browser-agent/lib/owned-browser", () => ({
  requireOwnedBrowserSession: (_scope: AccessScope, sessionId: string) =>
    Promise.resolve({ sessionId, createdAt: "2026-11-13T00:00:00Z" }),
}));
vi.mock("@agent/subagents/browser-agent/lib/sites", () => ({
  inTheirMarketFor: (address: string) => Promise.resolve(address),
  siteVerdict: () => Promise.resolve({ policy: "allow" }),
  verdictWords: () => undefined,
  holdSite: () => Promise.resolve(),
  commitRefusalOn: () => Promise.resolve(undefined),
  moneyLastMileOpen: () => Promise.resolve(false),
}));
vi.mock("@agent/subagents/browser-agent/lib/signin", () => ({
  keptSignIn: () => Promise.resolve(undefined),
}));
vi.mock("@agent/lib/orchestration/worker", () => ({
  recordEvidence: () => Promise.resolve("ev-1"),
  noteWorkerRead: () => Promise.resolve(),
}));
vi.mock("@agent/lib/circles/approvals", () => ({
  secondYesForPress: () => Promise.resolve(undefined),
}));

const { listGate, questionsOf } =
  await import("@agent/subagents/browser-agent/lib/commit");
const { default: shareDetails } =
  await import("@agent/subagents/browser-agent/tools/share_details");
const { startRun } = await import("@agent/subagents/browser-agent/lib/session");

const chromiumPath = chromiumForSuite("a question's cause") ?? "";
const ctl: Ctl = { market: "us", signal: new AbortController().signal };
let calls = 0;
/** Each question its own call, as eve gives each tool call its own id. */
const contextOfCall = () => {
  calls += 1;
  return toolContextFor({
    parentSessionId: "root-1",
    callId: `call-${String(calls)}`,
  });
};

let site: { server: Server; port: number };
let port: BrowserPort;
const open: string[] = [];

beforeAll(async () => {
  site = await startSite(() => newSiteState());
  port = createLocalChromiumPort({
    env: { CHROMIUM_PATH: chromiumPath },
    fetch,
    routeFor: () => ({ model: "none" }),
    now: () => Date.now(),
    pinnedEgress: siteEgress(site.port),
  });
  world.port = port;
});

afterAll(() => {
  site.server.close();
});

afterEach(async () => {
  await Promise.all(
    open.splice(0).map((id) => port.destroy(id, ctl).catch(() => undefined))
  );
});

async function openOn(path: string) {
  const session = await port.create(
    {
      workspaceId: "workspace-1",
      persistProfile: false,
      takeoverExpected: false,
      startUrl: `http://book.example${path}`,
    },
    ctl
  );
  open.push(session.id);
  startRun(session.id, "book.example");
  return session.id;
}

/** The ref of the element called this, scrolling until the page shows it. */
async function refOf(id: string, name: string) {
  /* oxlint-disable eslint/no-await-in-loop -- A long page is read a screenful at a time. */
  for (let tries = 0; tries < 30; tries += 1) {
    const reading = await port.observe(id, ctl);
    const found = reading.elements.find((element) => element.name === name);
    if (found) return found.ref;
    await port.act(id, { type: "scroll", pages: 2 }, ctl);
  }
  /* oxlint-enable eslint/no-await-in-loop */
  throw new Error(`no ${name}`);
}

const gate = (input: ActRequest) =>
  listGate({
    ...contextOfCall(),
    abortSignal: new AbortController().signal,
    toolName: "browser_act",
    toolInput: { action: "click", ...input },
  });

/** The fields a press is asked about by, as `browser_act` sends them back. */
const commitSchema = z.object({
  site: z.string(),
  button: z.string(),
  total: z.string(),
  check: z.string(),
  fees: z.string().optional(),
  booked: z.array(z.string()).optional(),
});

/** The commit fields a gate sent a press back with, or none. */
function fieldsIn(sentBack: Awaited<ReturnType<typeof listGate>>) {
  const reason = z.object({ reason: z.string() }).safeParse(sentBack)
    .data?.reason;
  const fields = /commit: (\{[^{}]*\}), copied exactly/u.exec(
    reason ?? ""
  )?.[1];
  return fields === undefined
    ? undefined
    : commitSchema.parse(JSON.parse(fields));
}

/** A press the run makes: sent back with its fields, then sent with them. Says what it was. */
async function press(id: string, name: string) {
  const ref = await refOf(id, name);
  const sentBack = await gate({ session_id: id, ref });
  const commit = fieldsIn(sentBack);
  if (commit === undefined) return sentBack;
  return gate({ session_id: id, ref, commit });
}

/** The one question every flow ends on: their details and the final press, on the review page. */
async function detailsOnReview() {
  const id = await openOn(
    "/review?place=Umber&slot=2000&party=2&mail=asha%40example.com"
  );
  const approval = shareDetails.approval;
  if (!approval || !("request" in approval)) throw new Error("no gate");
  const asked = await approval.request({
    ...contextOfCall(),
    abortSignal: new AbortController().signal,
    toolName: "share_details",
    toolInput: {
      session_id: id,
      site: "book.example",
      details: ["name", "email"],
      book_total: "$84.00",
    },
  });
  return { id, asked };
}

const causesOf = (id: string) => Object.fromEntries(questionsOf(id));

describe.skipIf(chromiumPath === "")(
  "every question the three flows ask has a named cause",
  { timeout: 60_000 },
  () => {
    it("the lazy list: its 'Book Umber' link, by its own words, then the details", async () => {
      const id = await openOn("/lazy");
      expect(await press(id, "Book Umber")).toBe("user-approval");
      expect(causesOf(id)).toEqual({ commit: 1 });
      const tail = await detailsOnReview();
      expect(tail.asked).toBe("user-approval");
      expect(causesOf(tail.id)).toEqual({ details: 1 });
    });

    it("the long page: its 'Book Verde' link, by its own words", async () => {
      const id = await openOn("/tall");
      expect(await press(id, "Book Verde")).toBe("user-approval");
      expect(causesOf(id)).toEqual({ commit: 1 });
    });

    it("fixed bars and a cookie banner: the banner is settled when read and asked about never, the 'Book now' bar by its own words", async () => {
      // W19 (ruling R3 of the first fixes round): the cookie box, which offers only its accept, is
      // accepted inside that box when the page is read, and a press in it is never a commitment.
      const id = await openOn("/overlays");
      const reading = await port.observe(id, ctl);
      expect(reading.cookieChoices).toEqual(["accepted"]);
      expect(
        reading.elements.some(
          (element) => element.name === "Accept all cookies"
        )
      ).toBe(false);
      expect(await press(id, "Book now")).toBe("user-approval");
      expect(causesOf(id)).toEqual({ commit: 1 });
    });

    it("counts a question once, whatever eve checks again after the answer", async () => {
      const id = await openOn("/tall");
      const ref = await refOf(id, "Book Verde");
      const context = contextOfCall();
      const sentBack = await listGate({
        ...context,
        abortSignal: new AbortController().signal,
        toolName: "browser_act",
        toolInput: { action: "click", session_id: id, ref },
      });
      const asked = {
        ...context,
        abortSignal: new AbortController().signal,
        toolName: "browser_act",
        toolInput: {
          action: "click",
          session_id: id,
          ref,
          commit: fieldsIn(sentBack),
        },
      };
      expect(await listGate(asked)).toBe("user-approval");
      expect(await listGate(asked)).toBe("user-approval");
      expect(causesOf(id)).toEqual({ commit: 1 });
    });
  }
);
