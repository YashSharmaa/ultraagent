/**
 * The later hello asks about a moment that just happened (the EQ round, section 4.3): "How did the
 * interview go?" in place of XB9's "What's on your plate today?", by the occasion's noun and never
 * their words; a wish in US markets above `internal` until gate 7 is signed off; and the plain
 * question while unasked warmth waits (EQ19), with no moment, or where the read is off. Made-up.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { KeptMoment } from "@db/services/moments";
import type * as Circles from "@db/services/circles";
import type * as MemoryPage from "@db/services/memory-page";
import type * as ProactiveHelp from "@db/services/proactive-help";
import type * as Messaging from "@db/services/messaging";

interface HelloState {
  status: "internal" | "beta";
  held: boolean;
  passed: KeptMoment | undefined;
  /** `characterVoice` in the market (the persona round, R2). */
  character: boolean;
  /** What is remembered about them, for the tone dial (R5). */
  remembered: string[];
  /** What we said lately, newest last, where the last hello's question is found. */
  said: string[];
}

const state = vi.hoisted((): HelloState => ({
  status: "internal",
  held: false,
  passed: undefined,
  character: true,
  remembered: [],
  said: [],
}));

// The person in these turns is a founder at `internal`, as INTERNAL_SUBJECTS would list them: a
// closed-beta tester there is told and guarded as everyone else is (CBT2), which its own tests hold.
vi.mock("@agent/lib/founders", () => ({
  isFounder: () => true,
  isFounderAccount: () => Promise.resolve(true),
}));
vi.mock("@compose/production", async () => {
  const { default: base } = await import("@config/control-plane");
  return {
    productionComposition: {
      source: {
        effective: async () => {
          const us = base.markets.us;
          return {
            plane: {
              ...base,
              markets: {
                ...base.markets,
                us: us && {
                  ...us,
                  status: state.status,
                  features: { ...us.features, characterVoice: state.character },
                },
              },
            },
          };
        },
      },
      stackFor: () => ({}),
    },
  };
});
vi.mock("@agent/lib/memory/moments", () => ({
  momentJustPassedFor: async () => state.passed,
}));
vi.mock("@db/services/warmth-hold", () => ({
  warmthHeldFor: async () =>
    state.held ? { held: true, until: Date.now() + 1000 } : { held: false },
}));
vi.mock("@db/services/circles", async (importOriginal) => ({
  ...(await importOriginal<typeof Circles>()),
  careSettingsOf: async () => ({ simpleMode: false }),
}));
vi.mock("@db/services/memory-page", async (importOriginal) => ({
  ...(await importOriginal<typeof MemoryPage>()),
  memoryDayOf: async () => "2026-11-17",
  memoryOfPerson: async () => state.remembered.map((text) => ({ text })),
}));
vi.mock("@db/services/proactive-help", async (importOriginal) => ({
  ...(await importOriginal<typeof ProactiveHelp>()),
  latestDirectConversationOf: async () => "conversation-1",
}));
vi.mock("@db/services/messaging", async (importOriginal) => ({
  ...(await importOriginal<typeof Messaging>()),
  recentTranscript: async () =>
    state.said.map((body) => ({ direction: "out", body })),
}));
vi.mock("@agent/lib/messaging/trace", () => ({
  logFailure: () => undefined,
  auditLater: () => undefined,
  currentTrace: () => undefined,
  traceSpan: () => undefined,
  traceMetric: () => undefined,
}));

const { askOnLaterHello } = await import("@agent/lib/messaging/intro");
const { default: controlPlane } = await import("@config/control-plane");
const { learnedPreferences } = await import("@core/memory/learned");

/** The later hello's question set, in English, Hindi or Hinglish. */
const helloAsks = controlPlane.copy.greetings.helloAsk;
const inEnglish = helloAsks.map(({ en }) => en);

const interview: KeptMoment = {
  index: 3,
  day: "2026-11-11",
  time: "10:00",
  kind: "interview",
  asked: false,
  done: false,
  words: "job interview at Northwind",
  until: "2026-11-13",
  documentKey: "profile",
};

const moments = { userId: "user-1", market: "us", zone: "America/New_York" };

beforeEach(() => {
  state.status = "internal";
  state.held = false;
  state.passed = interview;
  state.character = true;
  state.remembered = [];
  state.said = [];
});

describe("the later hello after a moment", () => {
  it("asks how it went, by the occasion's noun and never their words", async () => {
    const ask = await askOnLaterHello({
      firstMessage: false,
      words: "hi",
      carrying: false,
      moments,
    });
    expect(ask).toBe("How did the interview go?");
    expect(ask).not.toContain("Northwind");
  });

  it("wishes them well instead in a US market above internal (gate 7)", async () => {
    state.status = "beta";
    expect(
      await askOnLaterHello({
        firstMessage: false,
        words: "hey",
        carrying: false,
        moments,
      })
    ).toBe("Hope the interview went well!");
  });

  it("keeps the plain question while unasked warmth waits, and with no moment asks one of the set", async () => {
    state.held = true;
    const held = await askOnLaterHello({
      firstMessage: false,
      words: "hi",
      carrying: false,
      moments,
    });
    state.held = false;
    state.passed = undefined;
    const none = await askOnLaterHello({
      firstMessage: false,
      words: "hi",
      carrying: false,
      moments,
    });
    expect(held).toBe("What's on your plate today?");
    // Today's single question was pinned here; with no moment it is now one of the set (PSB4).
    expect(inEnglish).toContain(none);
    // With the switch off, today's exact question.
    state.character = false;
    expect(
      await askOnLaterHello({
        firstMessage: false,
        words: "hi",
        carrying: false,
        moments,
      })
    ).toBe("What's on your plate today?");
  });

  it("never asks the question it asked last, ten hellos in a row (R2)", async () => {
    state.passed = undefined;
    const asked: string[] = [];
    for (let hello = 0; hello < 10; hello += 1) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Each hello reads what the last one said.
      const ask = await askOnLaterHello({
        firstMessage: false,
        words: "hey",
        carrying: false,
        moments,
      });
      expect(inEnglish).toContain(ask);
      asked.push(ask ?? "");
      // The model's hello, then the question word for word, as the note asks.
      state.said.push("Got it, moved.", `Hey! ${ask ?? ""}`);
    }
    expect(asked.filter((ask, at) => at > 0 && ask === asked[at - 1])).toEqual(
      []
    );
  });

  it("keeps the plain question once they asked for it plain, and the set once they ask for fun (R5)", async () => {
    state.passed = undefined;
    state.remembered = [learnedPreferences.plain.text];
    const plain = await askOnLaterHello({
      firstMessage: false,
      words: "hi",
      carrying: false,
      moments,
    });
    state.remembered = [learnedPreferences.playful.text];
    const playful = await askOnLaterHello({
      firstMessage: false,
      words: "hi",
      carrying: false,
      moments,
    });
    expect(plain).toBe("What's on your plate today?");
    expect(inEnglish).toContain(playful);
  });

  it("asks in the language of their hello: Hinglish and Hindi hellos get their own lines (PSB7)", async () => {
    state.passed = undefined;
    const set = controlPlane.copy.greetings.helloAsk;
    const hinglish = await askOnLaterHello({
      firstMessage: false,
      words: "kaise ho",
      carrying: false,
      moments,
    });
    const hindi = await askOnLaterHello({
      firstMessage: false,
      words: "नमस्ते",
      carrying: false,
      moments,
    });
    expect(set.map((line) => line.hinglish)).toContain(hinglish);
    expect(set.map((line) => line.hindi)).toContain(hindi);
  });

  it("asks nothing about it where the read is off, or for anything but a bare hello", async () => {
    expect(
      await askOnLaterHello({
        firstMessage: false,
        words: "hi",
        carrying: false,
      })
    ).toBe("What's on your plate today?");
    expect(
      await askOnLaterHello({
        firstMessage: false,
        words: "hi, can you move my 3pm?",
        carrying: false,
        moments,
      })
    ).toBeUndefined();
    expect(
      await askOnLaterHello({
        firstMessage: false,
        words: "hi",
        carrying: true,
        moments,
      })
    ).toBeUndefined();
  });
});
