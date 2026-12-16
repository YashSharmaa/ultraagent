/**
 * What the browser worker does with a page that is not a result (decision RR1), through its real
 * page reading (`presentPage`): Google Flights' error page is reloaded once and, seen again, kept
 * as the site not serving the browser, with its link and a picture kept for the job's result, never
 * sent as it happens (SXS2-P3b-3, amending RR1); BookMyShow's Cloudflare block stops the job, is
 * kept the same way and is held by its status; a hotel search near wherever the browser runs is
 * never a milestone (RR8); and none of these is a stage. Pages are made up from the live audit's
 * own words.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { newRun } from "@core/browser/steps";
import type { PageSnapshot } from "@core/ports/browser";
import type { RunState } from "@agent/subagents/browser-agent/lib/session";
import { toolContextFor } from "@tests/helpers/tool-context";

/** Evidence as the worker keeps it, by what kind it is and where it came from. */
interface Kept {
  readonly kind: string;
  readonly source: string;
  readonly url?: string | undefined;
  readonly id?: string | undefined;
}

/** What the reading did, case by case. */
interface Seen {
  readonly runs: Map<string, RunState>;
  readonly evidence: Kept[];
  readonly pictures: string[];
  /** Pictures kept with the job for its result, never sent as they are taken (SXS2-P3b-3). */
  readonly kept: { readonly caption: string; readonly links?: unknown }[];
  readonly held: string[];
}

const seen = vi.hoisted((): Seen => ({
  runs: new Map(),
  evidence: [],
  pictures: [],
  kept: [],
  held: [],
}));

vi.mock("@agent/subagents/browser-agent/lib/session", () => {
  const runOf = (id: string): RunState => {
    const found = seen.runs.get(id);
    if (found) return found;
    const fresh: RunState = {
      ...newRun(0),
      shared: {},
      confirms: {},
      memory: [],
    };
    seen.runs.set(id, fresh);
    return fresh;
  };
  return {
    runOf,
    updateRun: (id: string, change: (run: RunState) => RunState) => {
      seen.runs.set(id, change(runOf(id)));
    },
  };
});
vi.mock("@agent/subagents/browser-agent/lib/sites", () => ({
  inTheirMarketFor: (address: string) => Promise.resolve(address),
  holdSite: (host: string) => {
    seen.held.push(host);
    return Promise.resolve();
  },
}));
vi.mock("@agent/subagents/browser-agent/lib/proof", () => ({
  sendPicture: (
    _auth: ReturnType<typeof toolContextFor>["session"]["auth"],
    picture: { readonly caption: string }
  ) => {
    seen.pictures.push(picture.caption);
  },
  keepPictureForResult: (
    _context: ReturnType<typeof toolContextFor>,
    picture: { readonly caption: string; readonly links?: unknown }
  ) => {
    seen.kept.push({ caption: picture.caption, links: picture.links });
    return Promise.resolve();
  },
}));
vi.mock("@agent/lib/messaging/taint", () => ({
  notePageRead: () => Promise.resolve(),
}));
vi.mock("@agent/lib/orchestration/worker", () => ({
  recordEvidence: (_context: ReturnType<typeof toolContextFor>, item: Kept) => {
    seen.evidence.push(item);
    return Promise.resolve(item.id ?? "ev");
  },
}));

const { presentPage } =
  await import("@agent/subagents/browser-agent/lib/reading");

const context = toolContextFor({ parentSessionId: "root-1" });
const capture = { capture: () => Promise.resolve(new Uint8Array([1])) };

function reading(
  url: string,
  title: string,
  text: string,
  signals: Partial<PageSnapshot["signals"]> = {}
): PageSnapshot {
  return {
    url,
    title,
    text,
    elements: [{ ref: "e1", role: "button", name: "Reload" }],
    signals: {
      captcha: false,
      twoFactor: false,
      login: false,
      blocked: false,
      legalNotice: false,
      canvas: false,
      ...signals,
    },
    fingerprint: `${url}|${text}`,
  };
}

/** Let a picture's capture, which goes in the background, land. */
const settle = () =>
  new Promise((resolve) => {
    setTimeout(resolve, 10);
  });

beforeEach(() => {
  seen.runs.clear();
  seen.evidence.length = 0;
  seen.pictures.length = 0;
  seen.kept.length = 0;
  seen.held.length = 0;
});

const oops = reading(
  "https://www.google.com/travel/flights/search?tfs=x&hl=en&gl=IN&curr=INR",
  "Google Flights - Find Cheap Flight Options & Track Prices",
  "Explore\nFlights\nHotels\nOne way\n1\nEconomy\nOops, something went wrong.\nReload"
);

describe("a page that is not a result (RR1)", () => {
  it("reloads an error page once, then keeps the site as not serving the browser, with a picture", async () => {
    const first = await presentPage(context, "b1", oops, false, capture);
    expect(first.verdict).toBe("error");
    expect(first.milestone).toBe(false);
    expect(first.note).toContain(
      "Press its own Reload or Try again button once"
    );
    expect(seen.evidence.filter(({ kind }) => kind === "refused")).toEqual([]);
    expect(seen.evidence.some(({ kind }) => kind === "stage")).toBe(false);

    const again = await presentPage(
      context,
      "b1",
      { ...oops, fingerprint: "second" },
      false,
      capture
    );
    await settle();
    expect(again.note).toContain("try the next cheapest day that fits");
    // A second flight search the assignment names comes first, before more days here (W26).
    expect(again.note).toContain(
      "If the assignment names another site to search after this one, go there now"
    );
    expect(
      seen.evidence.filter(({ kind }) => kind === "refused")
    ).toMatchObject([
      {
        source: "browser_refused",
        url: "https://www.google.com/travel/flights/search",
      },
    ]);
    // The refusal is kept after the page's own reading, so a later page of the site takes it back.
    expect(seen.evidence.map(({ kind }) => kind).slice(-2)).toEqual([
      "page",
      "refused",
    ]);
    // Kept for the result with its link beside it, and never sent as it happens.
    expect(seen.kept).toEqual([
      {
        caption: "What google.com showed my browser instead of the page.",
        links: [
          {
            label: "Open google.com",
            url: "https://www.google.com/travel/flights/search",
          },
        ],
      },
    ]);
    expect(seen.pictures).toEqual([]);
    expect(seen.held).toEqual([]);
  });

  it("stops at BookMyShow's block, keeps it with its link and a picture, and holds it by its status", async () => {
    const block = reading(
      "https://in.bookmyshow.com/explore/movies-bengaluru",
      "Attention Required! | Cloudflare",
      "Sorry, you have been blocked\nYou are unable to access bookmyshow.com",
      { blocked: true }
    );
    const read = await presentPage(context, "b2", block, false, capture);
    await settle();
    expect(read.verdict).toBe("blocked");
    expect(read.milestone).toBe(false);
    expect(read.stop).toContain("bookmyshow.com refused the browser");
    expect(read.stop).toContain(
      "https://in.bookmyshow.com/explore/movies-bengaluru"
    );
    expect(seen.held).toEqual(["in.bookmyshow.com"]);
    expect(seen.evidence.some(({ kind }) => kind === "refused")).toBe(true);
    expect(seen.kept).toHaveLength(1);
    expect(seen.pictures).toEqual([]);
  });

  it("never shows a hotel search near wherever the browser runs as a milestone (RR8)", async () => {
    const near = reading(
      "https://www.google.com/travel/hotels?q=near%20122018%2C%20Gurugram%2C%20Haryana",
      "Hotels near 122018 - Google Hotels",
      "Hotels near 122018, Gurugram\nThe Mirra ₹9,500\nLarkmont ₹8,200"
    );
    const read = await presentPage(context, "b3", near, false, capture);
    expect(read.verdict).toBe("ok");
    expect(read.milestone).toBe(false);
    expect(read.note).toContain("near wherever the browser is");
  });
});
