/**
 * A hotel search opens on its own results for their dates (decision FS1, wave 6 leftover 13): the
 * worker's `manage_browsers` create takes the place, the days and the adults, and code asks the
 * market's stays port for the search's own address, so the browser never spends its calls on the
 * search's calendar. The stays port here is the real link adapter; the browser port only records
 * where it was asked to open.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as EveContext from "eve/context";
import type * as Browsers from "@db/services/browsers";
import type { StaysPort } from "@core/ports/booking/verticals";
import { createGoogleHotelsLinkPort } from "@adapters/stays/google-hotels-link/port";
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

interface Recorded {
  readonly opened: (string | undefined)[];
  stays: StaysPort | undefined;
}

const recorded = vi.hoisted((): Recorded => ({ opened: [], stays: undefined }));

vi.mock("@agent/lib/turn-stack", () => ({
  turnStack: () =>
    Promise.resolve({
      stack: {
        browser: {
          create: (request: { readonly startUrl?: string }) => {
            recorded.opened.push(request.startUrl);
            return Promise.resolve({
              id: "b1",
              createdAt: "2026-11-10T00:00:00Z",
            });
          },
          destroy: () => Promise.resolve(),
        },
        get stays() {
          return recorded.stays;
        },
        authorize: () => Promise.resolve({ outcome: "allow", reasons: [] }),
      },
      ctl: () => ({ market: "in", signal: new AbortController().signal }),
      routing: { market: "in" },
    }),
}));
vi.mock("@agent/subagents/browser-agent/lib/access", () => ({
  requireWorkerScope: () =>
    Promise.resolve({ userId: "user-1", workspaceId: "workspace-1" }),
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
vi.mock("@agent/lib/live/watch", () => ({
  takeOverWaited: () => Promise.resolve(undefined),
}));
vi.mock("@agent/subagents/browser-agent/lib/sites", () => ({
  // A search opened in their market (RR8): the link already says it.
  inTheirMarketFor: (address: string) => Promise.resolve(address),
  siteVerdict: () => Promise.resolve({ policy: "allow" }),
  verdictWords: () => undefined,
}));

const { default: manageBrowsers } =
  await import("@agent/subagents/browser-agent/tools/manage_browsers");

const context = toolContextFor({ parentSessionId: "root-1" });
const inAMonth = new Date(Date.now() + 30 * 86_400_000)
  .toISOString()
  .slice(0, 10);
const twoNightsOn = new Date(
  Date.parse(`${inAMonth}T00:00:00Z`) + 2 * 86_400_000
)
  .toISOString()
  .slice(0, 10);

beforeEach(() => {
  recorded.opened.length = 0;
  recorded.stays = createGoogleHotelsLinkPort();
});

describe("a hotel search on their dates (FS1)", () => {
  it("opens the search's own results with the place, the days and the adults in its address", async () => {
    const result = await manageBrowsers.execute(
      {
        action: "create",
        hotel_search: {
          place: "Marina Bay, Singapore",
          check_in: inAMonth,
          check_out: twoNightsOn,
          adults: 2,
        },
      },
      context
    );
    expect(result).toMatchObject({ opened: true, session_id: "b1" });
    expect(JSON.stringify(result)).toMatch(/Never set the dates again/u);
    const opened = new URL(recorded.opened[0] ?? "");
    expect(opened.origin + opened.pathname).toBe(
      "https://www.google.com/travel/search"
    );
    expect(opened.searchParams.get("q")).toBe(
      "hotels near Marina Bay, Singapore"
    );
    expect(opened.searchParams.get("gl")).toBe("IN");
    expect(opened.searchParams.get("curr")).toBe("INR");
    // The days and the two adults are in the address, so no calendar is needed.
    const ts = Buffer.from(
      opened.searchParams.get("ts") ?? "",
      "base64url"
    ).toString("hex");
    expect(ts).toContain("0a0208030a020803");
    // Two nights, then the market's currency, which Google Hotels prices in.
    expect(ts).toContain("1802");
    expect(ts.endsWith(Buffer.from("INR").toString("hex"))).toBe(true);
  });

  it("searches in the currency their limit is in, where they named one", async () => {
    await manageBrowsers.execute(
      {
        action: "create",
        hotel_search: {
          place: "Marina Bay, Singapore",
          check_in: inAMonth,
          check_out: twoNightsOn,
          adults: 1,
          currency: "SGD",
        },
      },
      context
    );
    const opened = new URL(recorded.opened[0] ?? "");
    expect(opened.searchParams.get("curr")).toBe("SGD");
    expect(opened.searchParams.get("gl")).toBe("IN");
    expect(
      Buffer.from(opened.searchParams.get("ts") ?? "", "base64url")
        .toString("hex")
        .endsWith(Buffer.from("SGD").toString("hex"))
    ).toBe(true);
  });

  it("refuses days it cannot search, and opens nothing", async () => {
    for (const [checkIn, checkOut] of [
      [twoNightsOn, inAMonth],
      ["2020-01-01", "2020-01-03"],
      [
        inAMonth,
        new Date(Date.parse(`${inAMonth}T00:00:00Z`) + 40 * 86_400_000)
          .toISOString()
          .slice(0, 10),
      ],
    ] as const) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Each case on its own.
      const result = await manageBrowsers.execute(
        {
          action: "create",
          hotel_search: {
            place: "Baga, Goa",
            check_in: checkIn,
            check_out: checkOut,
            adults: 1,
          },
        },
        context
      );
      expect(result).toMatchObject({ opened: false });
    }
    expect(recorded.opened).toEqual([]);
  });

  it("says to type the place and the dates where the market's stays port gives no link", async () => {
    recorded.stays = {
      books: true,
      search: () =>
        Promise.resolve({ offers: [], partial: false, attributions: [] }),
      book: () => Promise.reject(new Error("not here")),
    };
    const result = await manageBrowsers.execute(
      {
        action: "create",
        hotel_search: {
          place: "Baga, Goa",
          check_in: inAMonth,
          check_out: twoNightsOn,
          adults: 1,
        },
      },
      context
    );
    expect(result).toMatchObject({ opened: false });
    expect(JSON.stringify(result)).toMatch(/type the place and the dates/u);
    expect(recorded.opened).toEqual([]);
  });
});
