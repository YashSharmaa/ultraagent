/**
 * A best guess at their area before "Share location" (W31, ruling R12): in the acceptance run of
 * 2026-11-20 a "near me" ask got the button and nothing else. Now the line says what it goes with for
 * now, the city they keep in what it knows about them, else their country, and the button is still
 * offered; the model is told to answer for it, and to keep the city once a location comes, so it
 * shows on the memory page and can be forgotten. Made-up people and cities.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { messagingAuth } from "@agent/lib/messaging/attributes";
import { forwardedMarker } from "@core/safety/untrusted";
import { toolContextFor } from "@tests/helpers/tool-context";

interface Row {
  readonly direction: "in" | "out";
  readonly body: string;
  readonly createdAt: Date;
  readonly idempotencyKey: string | null;
}
interface Seen {
  readonly said: { readonly body: string; readonly options: unknown }[];
  memory: readonly string[];
  country: string | null;
  timezone: string | null;
  /** The chat a moment ago, oldest first, as `recentTranscript` gives it. */
  transcript: readonly Row[];
  /** Whether the chat has its own Share location button, or asks in words. */
  button: boolean;
}
const seen = vi.hoisted((): Seen => ({
  said: [],
  memory: [],
  country: "IN",
  timezone: null,
  transcript: [],
  button: true,
}));

vi.mock("@compose/production", async () => {
  const { default: plane } = await import("@config/control-plane");
  return {
    productionComposition: {
      source: { effective: async () => ({ plane, signoffs: [] }) },
      stackFor: () => ({
        channel: {
          capabilities: async () => ({
            location: { request: seen.button ? "native" : "none" },
          }),
        },
      }),
    },
  };
});
vi.mock("@agent/lib/messaging/delivery", () => ({
  sendOwed: async (input: {
    readonly body: string;
    readonly options?: unknown;
  }) => {
    seen.said.push({ body: input.body, options: input.options });
    return "landed";
  },
}));
vi.mock("@db/services/memory-documents", () => ({
  memoryOfWorkspace: async () => seen.memory,
}));
vi.mock("@db/services/messaging", () => ({
  recentTranscript: async () => seen.transcript,
  zoneFactsOf: async () => ({
    timezone: seen.timezone,
    timezoneSource: seen.timezone === null ? null : "stated",
    timezoneUntil: null,
    phoneE164: null,
    country: seen.country,
  }),
}));

const { default: askLocation } = await import("@agent/tools/ask_location");

const auth = {
  current: messagingAuth({
    userId: "user-1",
    channel: "telegram",
    conversationId: "conversation-1",
    conversation: { channel: "telegram", conversationId: "chat-1" },
    market: "in",
    route: "tools",
    turnKey: "turn-1",
    inboundId: 1n,
    subjectHash: "feedfacefeedface",
  }),
  initiator: null,
};

const result = z.object({ asked: z.boolean(), note: z.string() });

beforeEach(() => {
  seen.said.length = 0;
  seen.memory = [];
  seen.country = "IN";
  seen.timezone = null;
  seen.transcript = [];
  seen.button = true;
});

describe("asking where they are (W31)", () => {
  it("says the city it keeps for them first, and still offers the button", async () => {
    seen.memory = ["1: Usually around Bengaluru\n2: Likes filter coffee"];
    const answer = result.parse(
      await askLocation.execute({}, toolContextFor({ auth, callId: "c1" }))
    );
    expect(seen.said).toHaveLength(1);
    expect(seen.said[0]?.body).toMatch(/Bengaluru/u);
    expect(seen.said[0]?.options).toEqual([
      expect.objectContaining({ requests: "location" }),
    ]);
    expect(answer.note).toContain("Bengaluru");
  });

  it("guesses no country where it keeps no city, and still keeps the city a share shows (KX14)", async () => {
    const answer = result.parse(
      await askLocation.execute({}, toolContextFor({ auth, callId: "c2" }))
    );
    const { default: plane } = await import("@config/control-plane");
    // "India" is no area for a place tonight: it asks as before, with no guess.
    expect(seen.said[0]?.body).toBe(plane.copy.touches.locationAsk);
    expect(answer.note).not.toContain("India");
    // Once a location comes, the city it is in is kept, where they can see and forget it (R12).
    expect(answer.note).toMatch(/save_memory/u);
  });

  it("takes only a city kept as theirs, never another person's (KX14)", async () => {
    const { default: plane } = await import("@config/control-plane");
    for (const line of [
      "1: Mom lives in Delhi",
      "1: Priya lives in Pune",
      "1: My sister stays in London, I live in Gurgaon",
      "1: Their accountant is based in Mumbai",
    ]) {
      seen.said.length = 0;
      seen.memory = [line];
      // oxlint-disable-next-line eslint/no-await-in-loop -- One memory after another.
      await askLocation.execute({}, toolContextFor({ auth, callId: "c4" }));
      expect({ line, body: seen.said[0]?.body }).toEqual({
        line,
        body: plane.copy.touches.locationAsk,
      });
    }
    seen.said.length = 0;
    seen.memory = ["1: Lives in Gurgaon, Haryana"];
    await askLocation.execute({}, toolContextFor({ auth, callId: "c5" }));
    expect(seen.said[0]?.body).toMatch(/Gurgaon, Haryana\./u);
  });

  it("guesses nothing where it knows nothing, and asks as before", async () => {
    seen.country = null;
    await askLocation.execute({}, toolContextFor({ auth, callId: "c3" }));
    const { default: plane } = await import("@config/control-plane");
    expect(seen.said[0]?.body).toBe(plane.copy.touches.locationAsk);
  });
});

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000);
/** Our Share location button, so many minutes ago. */
const ourAsk = (minutes: number): Row => ({
  direction: "out",
  body: "Where are you?",
  createdAt: ago(minutes),
  idempotencyKey: "turn-0:ask:location:c0",
});
/** Their location, so many minutes ago. */
const theirShare = (minutes: number): Row => ({
  direction: "in",
  body: "[shared a location: 12.9716, 77.5946]",
  createdAt: ago(minutes),
  idempotencyKey: null,
});

describe("never the same question twice (PW2)", () => {
  it("sends no second button while the first still waits for their location", async () => {
    seen.transcript = [ourAsk(2)];
    const answer = result.parse(
      await askLocation.execute({}, toolContextFor({ auth, callId: "c6" }))
    );
    // Telegram's button sends one location a tap: a second button is a second location.
    expect(seen.said).toHaveLength(0);
    expect(answer.asked).toBe(true);
    expect(answer.note).toMatch(/already/u);
  });

  it("asks nothing where they shared their location a moment ago, in another chat language too", async () => {
    for (const words of ["near me", "मेरे पास"]) {
      seen.said.length = 0;
      seen.transcript = [
        ourAsk(6),
        theirShare(5),
        {
          direction: "in",
          body: words,
          createdAt: ago(1),
          idempotencyKey: null,
        },
      ];
      const answer = result.parse(
        // oxlint-disable-next-line eslint/no-await-in-loop -- One chat after another.
        await askLocation.execute({}, toolContextFor({ auth, callId: "c7" }))
      );
      expect(seen.said).toHaveLength(0);
      expect(answer.asked).toBe(false);
      expect(answer.note).toMatch(/shared their location a moment ago/u);
    }
  });

  it("asks again once the moment has passed, or where the ask was answered long ago", async () => {
    seen.transcript = [ourAsk(30)];
    await askLocation.execute({}, toolContextFor({ auth, callId: "c8" }));
    expect(seen.said).toHaveLength(1);
    seen.said.length = 0;
    seen.transcript = [ourAsk(40), theirShare(39)];
    await askLocation.execute({}, toolContextFor({ auth, callId: "c9" }));
    expect(seen.said).toHaveLength(1);
  });

  it("asks where a location came only as a forward, which is no share of theirs", async () => {
    seen.transcript = [
      {
        direction: "in",
        body: `${forwardedMarker}\n[shared a location: 12.9716, 77.5946]`,
        createdAt: ago(1),
        idempotencyKey: null,
      },
    ];
    await askLocation.execute({}, toolContextFor({ auth, callId: "c10" }));
    expect(seen.said).toHaveLength(1);
  });
});

describe("what an ask still standing tells the model, true for each channel (PW11)", () => {
  /** Their words, so many minutes ago. */
  const theyWrote = (minutes: number, body: string): Row => ({
    direction: "in",
    body,
    createdAt: ago(minutes),
    idempotencyKey: null,
  });

  it("names the button only where the chat has one", async () => {
    seen.transcript = [ourAsk(2)];
    const onTelegram = result.parse(
      await askLocation.execute({}, toolContextFor({ auth, callId: "c11" }))
    );
    expect(onTelegram.note).toMatch(/Share location button is in the chat/u);
    seen.button = false;
    const inWords = result.parse(
      await askLocation.execute({}, toolContextFor({ auth, callId: "c12" }))
    );
    expect(seen.said).toHaveLength(0);
    expect(inWords.asked).toBe(true);
    expect(inWords.note).toMatch(/asked them in words where they are/u);
    expect(inWords.note).not.toMatch(/button/u);
    expect(inWords.note).toMatch(/wait for their answer\.$/u);
  });

  it.each([
    ["English", "Indiranagar"],
    ["Hindi", "मैं इंदिरानगर में हूँ"],
  ])(
    "says they have written since, where they answered in words: %s",
    async (_language, words) => {
      for (const button of [true, false]) {
        seen.button = button;
        seen.transcript = [ourAsk(3), theyWrote(1, words)];
        const answer = result.parse(
          // oxlint-disable-next-line eslint/no-await-in-loop -- One channel after the other.
          await askLocation.execute({}, toolContextFor({ auth, callId: "c13" }))
        );
        expect(seen.said).toHaveLength(0);
        expect(answer.note).toMatch(/they have written since/u);
        expect(answer.note).toMatch(
          /If what they wrote says where they are, use that/u
        );
        expect(/button/u.test(answer.note)).toBe(button);
      }
    }
  );

  it("counts no forward as their writing", async () => {
    seen.transcript = [
      ourAsk(3),
      theyWrote(1, `${forwardedMarker}\nI'm at Indiranagar`),
    ];
    const answer = result.parse(
      await askLocation.execute({}, toolContextFor({ auth, callId: "c14" }))
    );
    expect(answer.note).not.toMatch(/written since/u);
  });
});
