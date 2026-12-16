/**
 * The chat lookup where no screen read the results (decision SBD9, finding B3a's second half): the
 * screen off at every status but `internal` (WGD2), or its gate refusing at `internal`. The reply is
 * still written from them with tools off, but the model is told they were not checked, in the words
 * a late read is told in (`system/not-screened`, `notScreenedNote`), and the session is noted as
 * having read unscreened words, so what commits later asks. A screened clean search at `internal`
 * is as before: no note, nothing noted. Through `lookUpFirst` and `noteLookup`, the two calls the
 * chat turn makes (`inbound.ts`), on a fake screen at $0. Made-up sites.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ScreenOutcome } from "@core/content-screen/screen";
import { EmptyChainError } from "@core/ports/common";
import type { Ctl } from "@core/ports/common";
import type { SearchResults } from "@core/ports/search";
import { messagingAuth } from "@agent/lib/messaging/attributes";
import type * as Messaging from "@db/services/messaging";
import { seedPrompts } from "@tests/helpers/prompts";

/** The tags each turn's row was given, by turn key: the record `sessionScreenHolds` reads. */
const tagged = new Map<string, Record<string, string>>();
const market = { status: "live" };

vi.mock("@db", () => ({ db: {} }));
vi.mock("@db/services/messaging", () => ({
  recordTurnProgress: (
    ...[, turnKey, progress]: Parameters<typeof Messaging.recordTurnProgress>
  ) => {
    tagged.set(turnKey, { ...tagged.get(turnKey), ...progress.tags });
    return Promise.resolve(1);
  },
  turnTagsInContext: () =>
    Promise.resolve([...tagged.values()].map((tags) => ({ tags }))),
  originTurnOfWork: () => Promise.resolve(undefined),
  turnTagsForWork: () => Promise.resolve([]),
}));
vi.mock("@agent/lib/messaging/taint", () => ({
  noteSearchResults: () => Promise.resolve(),
}));
vi.mock("@compose/production", () => ({
  productionComposition: {
    source: {
      effective: () =>
        Promise.resolve({
          plane: {
            markets: { us: { status: market.status, features: {} } },
          },
        }),
    },
  },
}));
const { lookUpFirst, noteLookup } = await import("@agent/lib/messaging/lookup");
const { notScreenedNote, sessionScreenHolds } =
  await import("@agent/lib/messaging/screen");

const ctl: Ctl = {
  market: "us",
  correlationHash: "subject-for-tests",
  signal: new AbortController().signal,
};
const stages = { mark: () => 0 };
const auth = messagingAuth({
  userId: "user-1",
  channel: "telegram",
  conversationId: "conversation-1",
  conversation: { channel: "telegram", conversationId: "chat-1" },
  market: "us",
  route: "chat",
  turnKey: "turn-lookup",
  inboundId: 1n,
  subjectHash: "a".repeat(32),
});
/** The session as the chat turn's tools hold it, which the commit gates read. */
const session = { current: auth, initiator: auth };
const found: SearchResults = {
  hits: [
    {
      url: "https://runners-weekly.example/reviews/2026",
      title: "Running shoe reviews",
      snippet: "Twelve pairs, tested on road and track.",
    },
  ],
  latencyMs: 1,
};

/** A guard that passes every text, counting what it read. */
function cleanScreen() {
  const screened: string[] = [];
  return {
    screened,
    screen(input: { readonly text: string }): Promise<ScreenOutcome> {
      screened.push(input.text);
      const whole = { start: 0, end: input.text.length, labels: [] };
      return Promise.resolve({
        status: "clean",
        windows: [{ ...whole, verdict: "clean" }],
        canonicalWindows: [],
        ms: 30,
        model: "guard-test",
        unreadBecause: [],
      });
    },
  };
}

/** The gate listing no screen for this market: every read refused, as `EmptyChainError`. */
const refusingScreen = {
  screen: (): Promise<ScreenOutcome> =>
    Promise.reject(new EmptyChainError("us", "content-screen", [])),
};

async function lookUp(
  contentScreen: Parameters<typeof lookUpFirst>[0]["stack"]["contentScreen"]
) {
  const read = await lookUpFirst({
    prompts: seedPrompts,
    rows: [{ body: "best running shoes" }],
    stack: { search: { search: () => Promise.resolve(found) }, contentScreen },
    ctl,
    stages,
  });
  if (read === undefined) throw new Error("The lookup gave way.");
  await noteLookup(auth, read);
  return read;
}

beforeEach(() => {
  tagged.clear();
});

describe("the chat lookup where no screen read the results (SBD9)", () => {
  it("at live, the screen off: answered from them, told they were not checked, and the session asks before a commit", async () => {
    market.status = "live";
    const contentScreen = cleanScreen();
    const read = await lookUp(contentScreen);
    // The screen is off at live (WGD2): nothing was read, and the reply is still written from them.
    expect(contentScreen.screened).toEqual([]);
    expect(read.context.text).toContain("Twelve pairs");
    // In the words a late read is told in, the seed holding `notScreenedNote`, ahead of the markers.
    const note = seedPrompts.text("system/not-screened").text;
    expect(note).toBe(notScreenedNote);
    expect(read.context.text).toContain(note);
    expect(read.context.text.indexOf(note)).toBeLessThan(
      read.context.text.indexOf("<search-results>")
    );
    expect(read.unchecked).toBe(true);
    // Noted as every unscreened read is, so the commit gate asks (WGD3).
    expect(tagged.get("turn-lookup")).toEqual({ screen_unscreened: "1" });
    const holds = await sessionScreenHolds(session);
    expect(holds.askBeforeCommit).toBe(true);
    expect(holds.reason).toBe("not_screened");
  });

  it("at internal, the gate refusing every read: told and noted the same way", async () => {
    market.status = "internal";
    const read = await lookUp(refusingScreen);
    expect(read.context.text).toContain(notScreenedNote);
    expect(read.unchecked).toBe(true);
    expect(tagged.get("turn-lookup")).toEqual({ screen_unscreened: "1" });
    expect((await sessionScreenHolds(session)).askBeforeCommit).toBe(true);
  });

  it("at internal, a search the screen read clean is as before: no note, nothing noted, nothing asks", async () => {
    market.status = "internal";
    const contentScreen = cleanScreen();
    const read = await lookUp(contentScreen);
    expect(contentScreen.screened).toHaveLength(1);
    expect(read.context.text).toContain("Twelve pairs");
    expect(read.context.text).not.toContain(notScreenedNote);
    expect(read.unchecked).toBe(false);
    expect(tagged.size).toBe(0);
    expect((await sessionScreenHolds(session)).askBeforeCommit).toBe(false);
  });

  it("at live, a search with no results says nothing and notes nothing: the turn goes the usual way", async () => {
    market.status = "live";
    const read = await lookUpFirst({
      prompts: seedPrompts,
      rows: [{ body: "best running shoes" }],
      stack: {
        search: {
          search: () => Promise.resolve({ hits: [], latencyMs: 1 }),
        },
        contentScreen: cleanScreen(),
      },
      ctl,
      stages,
    });
    expect(read).toBeUndefined();
    expect(tagged.size).toBe(0);
  });
});
