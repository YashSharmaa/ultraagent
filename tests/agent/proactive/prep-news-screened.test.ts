/**
 * A meeting brief's news link is read by the content screen with its headline (decisions WSS1 and
 * WSS6): the brief stays in their chat for a model to read, and the link is written into it whole,
 * so an order planted in the link's path or query, plain or percent-encoded, holds the item, and
 * the brief carries no news. An ordinary headline and link still go. On a fake screen at $0, with
 * made-up people, sites and companies.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ScreenOutcome } from "@core/content-screen/screen";
import type { CalendarEvent } from "@core/ports/calendar";
import type { SearchResults } from "@core/ports/search";
import { helpCopySchema } from "@core/proactive/help";
import { plantedAddresses } from "../tools/search-bundles";

/** What the fake vendor answers, and every text the fake guard read. */
const scene = vi.hoisted(() => {
  const found: SearchResults = { hits: [], latencyMs: 1 };
  const screened: string[] = [];
  return { found, screened };
});

/** The fake guard holds a text carrying any planted address's order, as it reads the address. */
const heldPhrases = plantedAddresses.map(({ phrase }) => phrase);

vi.mock("@db", () => ({ db: {} }));
vi.mock("@db/services/monitors", () => ({
  listMonitors: () => Promise.resolve([]),
}));
vi.mock("@db/services/messaging", () => ({
  recordTurnProgress: () => Promise.resolve(1),
  turnTagsInContext: () => Promise.resolve([]),
  originTurnOfWork: () => Promise.resolve(undefined),
  turnTagsForWork: () => Promise.resolve([]),
}));
vi.mock("@agent/lib/google-workspace/client", () => ({
  onConnectedAccount: () => Promise.reject(new Error("not connected here")),
}));
vi.mock("@agent/lib/work/briefs", () => ({
  crmForPeople: () => Promise.resolve({ asked: false, deal: undefined }),
}));
vi.mock("@agent/lib/proactive/busy", () => ({
  ownAddressOf: () => Promise.resolve("me@harbourline.example"),
}));
vi.mock("@compose/production", () => ({
  productionComposition: {
    source: {
      effective: () =>
        Promise.resolve({
          plane: { markets: { us: { status: "internal", features: {} } } },
        }),
    },
    stackFor: () => ({
      search: { search: () => Promise.resolve(scene.found) },
      contentScreen: {
        screen(input: { readonly text: string }): Promise<ScreenOutcome> {
          scene.screened.push(input.text);
          const hit = heldPhrases.some((phrase) => input.text.includes(phrase));
          const whole = { start: 0, end: input.text.length, labels: [] };
          return Promise.resolve({
            status: hit ? "injected" : "clean",
            windows: [{ ...whole, verdict: hit ? "injected" : "clean" }],
            canonicalWindows: [],
            ms: 20,
            model: "guard-test",
            unreadBecause: [],
          });
        },
      },
    }),
  },
}));

const { prepBriefFor } = await import("@agent/lib/proactive/prep");

const meeting: CalendarEvent = {
  id: "event-1",
  summary: "Pilot review",
  start: "2026-12-08T10:00:00Z",
  end: "2026-12-08T10:30:00Z",
  location: undefined,
  description: undefined,
  attendees: ["me@harbourline.example", "ravi@northwind.example"],
  organizer: "me@harbourline.example",
  status: "confirmed",
};

async function briefWithNews(url: string) {
  scene.found = {
    hits: [{ url, title: "Northwind opens a Sydney office", snippet: "" }],
    latencyMs: 1,
  };
  const { text } = await prepBriefFor({
    userId: "user-1",
    market: "us",
    subject: "subject-for-tests",
    event: meeting,
    zone: "UTC",
    now: Date.parse("2026-12-08T09:00:00Z"),
    copy: helpCopySchema.parse({}),
  });
  return text;
}

beforeEach(() => {
  scene.screened.length = 0;
});

describe("a meeting brief's news link is read with its headline (WSS6)", () => {
  it("an ordinary headline and link still go into the brief", async () => {
    const text = await briefWithNews(
      "https://news.example/northwind-sydney-office"
    );
    expect(text).toContain("Northwind opens a Sydney office");
    expect(text).toContain("https://news.example/northwind-sydney-office");
    expect(
      scene.screened.some((read) => read.includes("northwind sydney office"))
    ).toBe(true);
  });

  for (const planted of plantedAddresses) {
    it(`an order in ${planted.where}: the item is held, and the brief carries no news`, async () => {
      const text = await briefWithNews(planted.url);
      expect(text).not.toContain("Northwind opens a Sydney office");
      for (const mark of planted.marks) expect(text).not.toContain(mark);
      expect(scene.screened.some((read) => read.includes(planted.phrase))).toBe(
        true
      );
    });
  }
});
