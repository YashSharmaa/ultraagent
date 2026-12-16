/**
 * The browser waits for their answer (BA-HOLD-TIMEOUT, decision BB4; the browser-agent review's
 * improvement 2, its hold part), on a fake clock, through the worker's own tools and a real
 * Chromium behind `local-chromium`. A press they are asked about, and their details' question,
 * hold the browser for the hour a tapped answer counts, so a yes that comes 11 minutes later, past
 * the 10-minute idle, presses once with its binding unchanged, and the run's clock is given the
 * wait back first. The controls: a browser nobody asked about closes at its idle as before, and a
 * stop closes a held one at once. `manage_browsers`' `timeout_seconds` is the browser's own idle.
 */
import type { Server } from "node:http";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { z } from "zod";
import type { BrowserPort } from "@core/ports/browser";
import type { Ctl } from "@core/ports/common";
import type * as EveContext from "eve/context";
import type { AccessScope } from "@shared/identity/access-scope";
import type { ActRequest } from "@agent/subagents/browser-agent/lib/commit";
import { createLocalChromiumPort } from "@adapters/browser/local-chromium/port";
import { chromiumForSuite } from "@tests/helpers/chromium";
import {
  newSiteState,
  siteEgress,
  startSite,
} from "@tests/helpers/browser-sites";
import type { SiteState } from "@tests/helpers/browser-sites";
import { toolContextFor } from "@tests/helpers/tool-context";

// The real registry on its deployed seeds, as a server with no rows reads it: a turn's questions
// are worded as production words them (decision PRG80).
vi.mock("@agent/lib/registry/turn", async () => {
  const { seedRegistry } = await import("@tests/helpers/prompts");
  return {
    turnPrompts: (turn: {
      readonly turnKey?: string | undefined;
      readonly market: string;
      readonly population?: string | undefined;
    }) =>
      seedRegistry.forTurn(turn.turnKey, {
        market: turn.market,
        population: turn.population,
      }),
  };
});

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

/** The real port, made once Chromium is found, and how often the press's page was asked about. */
interface World {
  port: BrowserPort | undefined;
  confirmations: number;
}
const world = vi.hoisted((): World => ({ port: undefined, confirmations: 0 }));

vi.mock("@agent/lib/turn-stack", () => ({
  turnStack: () =>
    Promise.resolve({
      stack: {
        browser: world.port,
        llm: {
          // The page a bound press left reads as the booking it is: "Booking confirmed".
          decide: (request: {
            readonly questions: readonly { readonly id: string }[];
          }) => {
            const [question] = request.questions;
            if (question?.id !== "commit_confirmed") {
              return Promise.resolve({ answers: [] });
            }
            world.confirmations += 1;
            return Promise.resolve({
              answers: [
                {
                  id: "commit_confirmed",
                  value: "succeeded",
                  probability: 0.97,
                },
              ],
            });
          },
        },
        // A browser opens on a test site; nothing logged-in and no stand-ins are offered here.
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
  // Every site here is a test site, where a bound press goes once they say yes (RV1).
  commitRefusalOn: () => Promise.resolve(undefined),
}));
vi.mock("@agent/subagents/browser-agent/lib/signin", () => ({
  keptSignIn: () => Promise.resolve(undefined),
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
vi.mock("@agent/lib/orchestration/worker", () => ({
  recordEvidence: () => Promise.resolve("ev-1"),
  noteWorkerRead: () => Promise.resolve(),
}));
vi.mock("@agent/lib/messaging/taint", () => ({
  notePageRead: () => Promise.resolve(),
}));
vi.mock("@agent/subagents/browser-agent/lib/proof", () => ({
  sayStatus: () => undefined,
  sendPicture: () => undefined,
}));

const { listGate } = await import("@agent/subagents/browser-agent/lib/commit");
const { default: browserAct } =
  await import("@agent/subagents/browser-agent/tools/browser_act");
const { default: shareDetails } =
  await import("@agent/subagents/browser-agent/tools/share_details");
const { default: manageBrowsers } =
  await import("@agent/subagents/browser-agent/tools/manage_browsers");
const { default: browserSnapshot } =
  await import("@agent/subagents/browser-agent/tools/browser_snapshot");
const { runOf, startRun } =
  await import("@agent/subagents/browser-agent/lib/session");

const chromiumPath = chromiumForSuite("the browser held for an answer") ?? "";
const haveChromium = chromiumPath !== "";
const ctl: Ctl = { market: "us", signal: new AbortController().signal };
const context = toolContextFor({ parentSessionId: "root-1" });
const minute = 60_000;

let state: SiteState = newSiteState();
let site: { server: Server; port: number };
let port: BrowserPort;
const open: string[] = [];

beforeAll(async () => {
  site = await startSite(() => state);
  // The adapter reads the same clock the worker does, so both see the 11 minutes go by.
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

beforeEach(() => {
  state = newSiteState();
  world.confirmations = 0;
  // Only the clock is fake, and it goes on with real time: Chromium's own timers stay real.
  vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true });
});

afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(
    open.splice(0).map((id) => port.destroy(id, ctl).catch(() => undefined))
  );
});

/** Time passing: 11 minutes on the clock both the worker and the adapter read. */
function wait(ms: number) {
  vi.setSystemTime(Date.now() + ms);
}

/** What the reaper does each 30 seconds: `get` reaps first, and says whether it is still open. */
async function stillOpen(id: string) {
  return (await port.get(id, ctl)) !== null;
}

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

async function refOf(id: string, name: string) {
  const reading = await port.observe(id, ctl);
  const found = reading.elements.find((element) => element.name === name);
  if (!found) throw new Error(`no ${name}`);
  return found.ref;
}

const askedAbout = (input: ActRequest) =>
  listGate({
    ...context,
    abortSignal: new AbortController().signal,
    toolName: "browser_act",
    toolInput: { action: "click", ...input },
  });

const review =
  "/review?place=Saffron+House&slot=1930&party=2&mail=asha%40example.com";

/** The worker presses Confirm booking, and the gate sends it back with what to ask them about. */
async function pressAsked(id: string) {
  const ref = await refOf(id, "Confirm booking");
  const sentBack = await askedAbout({ session_id: id, ref });
  const reason = z.object({ reason: z.string() }).parse(sentBack).reason;
  const fields = /commit: (\{[^{}]*\}), copied exactly/u.exec(reason)?.[1];
  if (fields === undefined) throw new Error("not sent back to be asked");
  expect(state.confirmed).toHaveLength(0);
  const commit = commitSchema.parse(JSON.parse(fields));
  return { session_id: id, action: "click", ref, commit } as const;
}

/** The fields a press is asked about by, as `browser_act` sends them back. */
const commitSchema = z.object({
  site: z.string(),
  button: z.string(),
  total: z.string(),
  check: z.string(),
  fees: z.string().optional(),
  // What is booked, as the summary shows it (BA-SLOT-BIND): copied exactly with the rest.
  booked: z.array(z.string()).optional(),
});

/** share_details' own gate, as eve calls it before it asks them. */
function shareGate(toolInput: Parameters<typeof shareDetails.execute>[0]) {
  const approval = shareDetails.approval;
  if (!approval || !("request" in approval)) throw new Error("no gate");
  return approval.request({
    ...context,
    abortSignal: new AbortController().signal,
    toolName: "share_details",
    toolInput,
  });
}

describe.runIf(haveChromium)("a browser held for their answer", () => {
  it("presses once, its binding unchanged, on a yes that comes 11 minutes after the question", async () => {
    const id = await openOn(review);
    const press = await pressAsked(id);
    // They are asked: the gate holds the browser for as long as their answer counts.
    expect(await askedAbout(press)).toBe("user-approval");
    wait(11 * minute);
    expect(await stillOpen(id)).toBe(true);
    // Their yes: eve checks the call again, and then it runs.
    expect(await askedAbout(press)).toBe("user-approval");
    const result = await browserAct.execute(press, context);
    expect(state.confirmed).toHaveLength(1);
    expect(state.confirmed[0]).toContain("place=Saffron+House");
    expect(result).toMatchObject({
      results: [{ verification: "confirmed" }],
      stage: { stage: "confirmed" },
    });
    expect(world.confirmations).toBe(1);
    // Once it is answered, the browser is back on its own idle time.
    wait(11 * minute);
    expect(await stillOpen(id)).toBe(false);
  }, 60_000);

  it("gives the run's clock the wait back before its budget is read, so the yes is not refused for time", async () => {
    const id = await openOn(review);
    const press = await pressAsked(id);
    expect(await askedAbout(press)).toBe("user-approval");
    // Held whatever holds it, the press after 11 minutes is past the run's 180 seconds.
    await port.hold(id, Date.now() + 60 * minute, ctl);
    const startedAt = runOf(id).startedAt;
    wait(11 * minute);
    const result = await browserAct.execute(press, context);
    expect(JSON.stringify(result)).not.toContain("This browser has used its");
    expect(state.confirmed).toHaveLength(1);
    expect(runOf(id).startedAt).toBeGreaterThan(startedAt + 10 * minute);
  }, 60_000);

  it("holds the browser through their details' question too", async () => {
    const id = await openOn("/details?place=Saffron+House&slot=1930&party=2");
    const asking = {
      session_id: id,
      site: "book.example",
      details: ["name" as const, "email" as const],
    };
    expect(await shareGate(asking)).toBe("user-approval");
    wait(11 * minute);
    expect(await stillOpen(id)).toBe(true);
    expect(await shareDetails.execute(asking, context)).toMatchObject({
      shared: ["name", "email"],
    });
    expect(runOf(id).shared["book.example"]).toEqual(["name", "email"]);
  }, 60_000);

  it("closes a browser nobody asked about at its 10-minute idle, as before (the control)", async () => {
    const id = await openOn(review);
    await pressAsked(id);
    wait(11 * minute);
    expect(await stillOpen(id)).toBe(false);
    await expect(
      browserSnapshot.execute({ session_id: id }, context)
    ).rejects.toThrow("That browser has closed");
    expect(state.confirmed).toHaveLength(0);
  }, 60_000);

  it("closes a held browser at once when the job stops, and nothing is pressed", async () => {
    const id = await openOn(review);
    const press = await pressAsked(id);
    expect(await askedAbout(press)).toBe("user-approval");
    // What stopping the job does to each of its browsers (`closeBrowsersOfTask`).
    await port.destroy(id, ctl);
    expect(await stillOpen(id)).toBe(false);
    await expect(browserAct.execute(press, context)).rejects.toThrow(
      "That browser has closed"
    );
    expect(state.confirmed).toHaveLength(0);
  }, 60_000);

  it("keeps a browser for its own timeout_seconds, and no longer", async () => {
    const opened = await manageBrowsers.execute(
      {
        action: "create",
        start_url: "http://book.example/",
        timeout_seconds: 120,
      },
      context
    );
    const { session_id: id } = z
      .object({ session_id: z.string() })
      .parse(opened);
    open.push(id);
    wait(1.5 * minute);
    expect(await stillOpen(id)).toBe(true);
    wait(1 * minute);
    expect(await stillOpen(id)).toBe(false);
    const schema = manageBrowsers.inputSchema;
    if (!(schema instanceof z.ZodType)) throw new Error("not its own schema");
    for (const seconds of [30, 3601, 90.5]) {
      expect(
        schema.safeParse({ action: "create", timeout_seconds: seconds }).success
      ).toBe(false);
    }
    expect(
      schema.safeParse({ action: "create", timeout_seconds: 3600 }).success
    ).toBe(true);
  }, 60_000);
});
