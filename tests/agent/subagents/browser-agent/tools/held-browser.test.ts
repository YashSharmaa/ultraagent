/**
 * Requirement R2 of the wave 3b recheck (decision RC2), the agent's side: when the database says
 * the person holds the browser, every browser tool the worker has refuses before it asks the port
 * anything (the third of the three stops, `ownedBrowser` in
 * `agent/subagents/browser-agent/lib/session.ts`), and `manage_browsers` will not close it under
 * them. Every call that reaches the browser port is counted, and must stay at none. The control:
 * with the agent holding it, the same tool reaches the port.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as EveContext from "eve/context";
import type * as Browsers from "@db/services/browsers";
import browserAct from "@agent/subagents/browser-agent/tools/browser_act";
import browserSnapshot from "@agent/subagents/browser-agent/tools/browser_snapshot";
import captureBrowserImage from "@agent/subagents/browser-agent/tools/capture_browser_image";
import computerAction from "@agent/subagents/browser-agent/tools/computer_action";
import fillFromLink from "@agent/subagents/browser-agent/tools/fill_from_link";
import fillFromVault from "@agent/subagents/browser-agent/tools/fill_from_vault";
import manageBrowsers from "@agent/subagents/browser-agent/tools/manage_browsers";
import shareDetails from "@agent/subagents/browser-agent/tools/share_details";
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

/** Who the database says holds the browser now. */
interface Holder {
  by: "person" | null;
}

const recorded = vi.hoisted(() => {
  const touched: string[] = [];
  const held: Holder = { by: "person" };
  return { touched, held };
});

vi.mock("@agent/lib/turn-stack", () => {
  const spy =
    <T>(name: string, value: T) =>
    () => {
      recorded.touched.push(name);
      return Promise.resolve(value);
    };
  const browser = {
    observe: spy("observe", {
      url: "http://shop.example/",
      title: "",
      text: "",
      elements: [],
      fingerprint: "0",
      signals: {
        captcha: false,
        twoFactor: false,
        login: false,
        blocked: false,
        legalNotice: false,
        canvas: false,
      },
    }),
    target: spy("target", null),
    act: spy("act", { url: "http://shop.example/", navigated: false }),
    input: spy("input", undefined),
    capture: spy("capture", new Uint8Array([1])),
    debugEndpoint: spy("debugEndpoint", "ws://x"),
    get: spy("get", { id: "b1" }),
    destroy: spy("destroy", undefined),
    fill: spy("fill", undefined),
    create: spy("create", { id: "b1" }),
  };
  return {
    requireFeature: () => Promise.resolve(),
    requirePort: () => Promise.resolve(),
    turnStack: () =>
      Promise.resolve({
        stack: {
          browser,
          llm: { decide: () => Promise.resolve({ answers: [] }) },
          authorize: () => Promise.resolve({ outcome: "deny" }),
        },
        ctl: () => ({ market: "us", signal: new AbortController().signal }),
        routing: { market: "us" },
      }),
  };
});
vi.mock("@agent/subagents/browser-agent/lib/access", () => ({
  requireWorkerScope: () =>
    Promise.resolve({ userId: "user-1", workspaceId: "workspace-1" }),
}));
// The record the database holds for the browser: this is where the person's hold shows.
vi.mock("@db/services/browsers", async (original) => ({
  ...(await original<typeof Browsers>()),
  readBrowserSession: () =>
    Promise.resolve({
      sessionId: "b1",
      createdAt: "2026-11-06T00:00:00Z",
      heldBy: recorded.held.by,
    }),
}));
vi.mock("@agent/subagents/browser-agent/lib/sites", () => ({
  // A search opened in their market (RR8): left as it was in these tests.
  inTheirMarketFor: (address: string) => Promise.resolve(address),
  siteVerdict: () => Promise.resolve({ policy: "allow" }),
  verdictWords: () => undefined,
  holdSite: () => Promise.resolve(),
  // Every site in these tests is a test site, where a bound press goes as before (RV1).
  commitRefusalOn: () => Promise.resolve(undefined),
}));
vi.mock("@agent/lib/orchestration/worker", () => ({
  recordEvidence: () => Promise.resolve(undefined),
  noteWorkerRead: () => Promise.resolve(),
}));
vi.mock("@agent/lib/messaging/taint", () => ({
  notePageRead: () => Promise.resolve(),
}));
vi.mock("@agent/subagents/browser-agent/lib/proof", () => ({
  sayStatus: () => undefined,
  sendPicture: () => undefined,
}));
// The hold here is a hand-over's, not a take-over from a watch (decision SW3): nothing to wait out.
vi.mock("@agent/lib/live/watch", () => ({
  takeOverWaited: () => Promise.resolve(undefined),
}));

const context = toolContextFor({ parentSessionId: "root-1" });

/** Each worker tool that reaches the browser, called the way a model would call it. */
const calls = {
  browser_act: async () => {
    await browserAct.execute(
      { session_id: "b1", action: "scroll", pages: 1 },
      context
    );
  },
  browser_snapshot: async () => {
    await browserSnapshot.execute({ session_id: "b1" }, context);
  },
  capture_browser_image: async () => {
    await captureBrowserImage.execute(
      { session_id: "b1", milestone: "review" },
      context
    );
  },
  computer_action: async () => {
    await computerAction.execute(
      { session_id: "b1", actions: [{ type: "scroll", dx: 0, dy: 100 }] },
      context
    );
  },
  share_details: async () => {
    await shareDetails.execute(
      { session_id: "b1", site: "shop.example", details: ["email"] },
      context
    );
  },
  fill_from_vault: async () => {
    await fillFromVault.execute(
      { browserSessionId: "b1", candidateId: "c1" },
      context
    );
  },
  fill_from_link: async () => {
    await fillFromLink.execute(
      {
        browserSessionId: "b1",
        spendRequestId: "sr1",
        amount: 100,
        currency: "usd",
      },
      context
    );
  },
} satisfies Readonly<Record<string, () => Promise<void>>>;

beforeEach(() => {
  recorded.touched.length = 0;
  recorded.held.by = "person";
});

describe("the worker's tools while the person holds the browser", () => {
  it.each(Object.entries(calls))(
    "%s refuses and never reaches the browser port",
    async (_name, call) => {
      await expect(call()).rejects.toThrow(/They have this browser now/u);
      expect(recorded.touched).toEqual([]);
    }
  );

  it("browser_act's gate refuses a press without asking them, and the port is not asked", async () => {
    const approval = browserAct.approval;
    if (!approval || !("request" in approval)) throw new Error("no gate");
    const said = await approval.request({
      ...context,
      abortSignal: new AbortController().signal,
      toolName: "browser_act",
      toolInput: { session_id: "b1", action: "click", ref: "e1" },
    });
    expect(said).toMatchObject({ type: "denied" });
    expect(said).toHaveProperty(
      "reason",
      expect.stringMatching(/They have this browser now/u)
    );
    expect(recorded.touched).toEqual([]);
  });

  it("manage_browsers will not close a browser they are driving, and the port is not asked", async () => {
    const said = await manageBrowsers.execute(
      { action: "delete", session_id: "b1" },
      context
    );
    expect(JSON.stringify(said)).toMatch(/They have this browser now/u);
    expect(recorded.touched).toEqual([]);
  });

  it("the control: the same snapshot tool reaches the port once the agent holds it again", async () => {
    recorded.held.by = null;
    await calls.browser_snapshot().catch(() => undefined);
    expect(recorded.touched).toContain("observe");
  });
});
