/**
 * A site that would not let the browser in (decisions IX1 and MS10). The worker hears it in words,
 * and the job keeps it as code read it, so the person's result names the site and its link in
 * fixed words whatever the worker's own summary says. The refusal here comes the way the browser
 * service's wire carries it: a plain port error with the code and its words.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { BrowserPacedError } from "@core/ports/browser";
import type { BrowserPort, PageSnapshot } from "@core/ports/browser";
import { PortError } from "@core/ports/common";
import type * as EveContext from "eve/context";
import controlPlane from "@config/control-plane";
import { pacedSites, refusedSites } from "@core/orchestration/report";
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

const snapshot: PageSnapshot = {
  url: "https://www.google.com/travel/flights/booking",
  title: "Booking options",
  text: "Book with Cathay Pacific",
  elements: [],
  signals: {
    captcha: false,
    twoFactor: false,
    login: false,
    blocked: false,
    legalNotice: false,
    canvas: false,
  },
  fingerprint: "booking",
};

const refusal = () =>
  new PortError(
    "browser.site_refused",
    "www.cathaypacific.com would not let the browser in: it dropped or refused the connection. Nothing was done there. Tell them the site refused the browser and give them the link to open themselves."
  );

const port: Partial<BrowserPort> = {
  observe: () => Promise.resolve(snapshot),
  target: () => Promise.resolve(null),
  act: () => Promise.reject(refusal()),
};

interface KeptEvidence {
  readonly kind: string;
  readonly source: string;
  readonly url?: string | undefined;
  readonly text: string;
  readonly id?: string | undefined;
}

const kept = vi.hoisted((): KeptEvidence[] => []);

vi.mock("@agent/lib/turn-stack", () => ({
  turnStack: () =>
    Promise.resolve({
      stack: {
        browser: port,
        llm: { decide: () => Promise.resolve({ answers: [] }) },
        authorize: () => Promise.resolve({ outcome: "allow", reasons: [] }),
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
  requireOwnedBrowserSession: () =>
    Promise.resolve({ sessionId: "b1", createdAt: "2026-11-06T00:00:00Z" }),
}));
vi.mock("@agent/subagents/browser-agent/lib/sites", () => ({
  // A search opened in their market (RR8): left as it was in these tests.
  inTheirMarketFor: (address: string) => Promise.resolve(address),
  siteVerdict: () => Promise.resolve({ policy: "allow" }),
  verdictWords: () => undefined,
  holdSite: () => Promise.resolve(),
  commitRefusalOn: () => Promise.resolve(undefined),
}));
vi.mock("@agent/lib/orchestration/worker", () => ({
  recordEvidence: (
    _context: { readonly session: object },
    evidence: KeptEvidence
  ) => {
    kept.push(evidence);
    return Promise.resolve(evidence.id);
  },
  noteWorkerRead: () => Promise.resolve(),
}));
vi.mock("@agent/lib/messaging/taint", () => ({
  notePageRead: () => Promise.resolve(),
}));
vi.mock("@agent/subagents/browser-agent/lib/proof", () => ({
  sayStatus: () => undefined,
  sendPicture: () => undefined,
}));

const { default: browserAct } =
  await import("@agent/subagents/browser-agent/tools/browser_act");
const { endRun } = await import("@agent/subagents/browser-agent/lib/session");

const context = toolContextFor({ parentSessionId: "root-1" });

beforeEach(() => {
  kept.length = 0;
  endRun("b1");
});

describe("a site that refuses the browser", () => {
  it("tells the worker in words, and keeps the site and its front page on the job", async () => {
    // From a browser already open, the worker opens the page once more in a new one, which is
    // where a hosted browser is tried (BR2); from that one, the refusal is final.
    await expect(
      browserAct.execute(
        {
          session_id: "b1",
          action: "navigate",
          url: "https://www.cathaypacific.com/cx/en_IN/book-a-trip.html",
        },
        context
      )
    ).rejects.toThrow(
      "www.cathaypacific.com dropped this browser's connection, so nothing was done there. Open a new browser on that page once, with manage_browsers create"
    );
    expect(kept).toEqual([
      {
        id: "refused-www.cathaypacific.com",
        kind: "refused",
        source: "browser_refused",
        url: "https://www.cathaypacific.com/",
        text: "www.cathaypacific.com",
      },
    ]);
  });

  it("keeps nothing for any other failure", async () => {
    port.act = () =>
      Promise.reject(new PortError("browser.pod_failed", "It failed."));
    await expect(
      browserAct.execute(
        {
          session_id: "b1",
          action: "navigate",
          url: "https://www.cathaypacific.com/",
        },
        context
      )
    ).rejects.toThrow("It failed.");
    expect(kept).toEqual([]);
    port.act = () => Promise.reject(refusal());
  });

  it("names each failure for the call's span, its words left as they were (BW23)", async () => {
    const act = (url: string) =>
      browserAct.execute(
        { session_id: "b1", action: "navigate", url },
        context
      );
    await expect(
      act("https://www.cathaypacific.com/cx/en_IN/book-a-trip.html")
    ).rejects.toMatchObject({ name: "stop.site_refused" });
    // The browser service's own failure (`browser.pod_failed`), and one it never answered.
    port.act = () =>
      Promise.reject(new PortError("browser.pod_failed", "It failed."));
    await expect(act("https://www.cathaypacific.com/")).rejects.toMatchObject({
      name: "stop.service_failed",
      message: "It failed.",
    });
    port.act = () =>
      Promise.reject(
        new PortError("browser.pod_unreachable", "It did not answer.")
      );
    await expect(act("https://www.cathaypacific.com/")).rejects.toMatchObject({
      name: "stop.service_unreachable",
    });
    port.act = () =>
      Promise.reject(
        new BrowserPacedError("site", 4 * 60_000, "store.example")
      );
    await expect(act("https://store.example/cart")).rejects.toMatchObject({
      name: "stop.paced",
    });
    port.act = () => Promise.reject(refusal());
  });

  it("keeps a site's budget refusal on the job, whose limit it was and the minutes (CO-1, CO-4)", async () => {
    port.act = () =>
      Promise.reject(
        new BrowserPacedError("site", 4 * 60_000, "store.example")
      );
    await expect(
      browserAct.execute(
        {
          session_id: "b1",
          action: "navigate",
          url: "https://store.example/cart",
        },
        context
      )
    ).rejects.toThrow(
      "store.example asked for fewer visits a moment ago, so the browser leaves it alone for about 4 more minutes"
    );
    const paced = {
      id: "paced-store.example-site",
      kind: "refused" as const,
      source: "browser_paced",
      url: "https://store.example/",
      text: JSON.stringify({ site: "store.example", by: "site", minutes: 4 }),
    };
    expect(kept).toEqual([paced]);
    expect(pacedSites([paced])).toEqual([
      {
        site: "store.example",
        url: "https://store.example/",
        by: "site",
        minutes: 4,
      },
    ]);
    // Not a site that turned the browser away: no "wouldn't let my browser in" for it.
    expect(refusedSites([paced])).toEqual([]);
    port.act = () => Promise.reject(refusal());
  });

  it("is said once per site, in the config's own words with the link", () => {
    const sites = refusedSites([
      {
        id: "refused-www.cathaypacific.com",
        kind: "refused",
        source: "browser_refused",
        url: "https://www.cathaypacific.com/",
        text: "www.cathaypacific.com",
      },
      {
        id: "refused-www.cathaypacific.com-2",
        kind: "refused",
        source: "browser_refused",
        url: "https://www.cathaypacific.com/",
        text: "www.cathaypacific.com",
      },
      {
        id: "page-1",
        kind: "page",
        source: "browser_snapshot",
        url: "https://www.google.com/travel/flights",
        text: "Flights",
      },
    ]);
    expect(sites).toEqual([
      {
        site: "www.cathaypacific.com",
        url: "https://www.cathaypacific.com/",
      },
    ]);
    // A page of that site the browser read afterwards takes the refusal back off (BR2).
    expect(
      refusedSites([
        {
          id: "refused-www.cathaypacific.com",
          kind: "refused",
          source: "browser_refused",
          url: "https://www.cathaypacific.com/",
          text: "www.cathaypacific.com",
        },
        {
          id: "page-2",
          kind: "page",
          source: "browser_snapshot",
          url: "https://book.cathaypacific.com/CathayPacificV3/dyn/air/booking/availability",
          text: "Select flights",
        },
      ])
    ).toEqual([]);
    const line = controlPlane.copy.tasks.siteRefused
      .replaceAll("{{site}}", "cathaypacific.com")
      .replaceAll("{{url}}", "https://www.cathaypacific.com/");
    expect(line).toBe(
      "cathaypacific.com wouldn't let my browser in, so I couldn't check there. You can open it yourself: https://www.cathaypacific.com/"
    );
  });
});
