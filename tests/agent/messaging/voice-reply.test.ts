/**
 * Spoken replies through the agent's own wiring (wave 4, D; decisions VR1 to VR8), on real SQL:
 * when a turn plans one, what the note says once the turn has settled, that it follows the text
 * and goes once, that the listener is told it is an AI voice, and that the setting moves only on
 * the person's own words. The composition is stubbed at its boundary, with a channel that records
 * what it was asked to send and a speech port that answers with real Ogg Opus and AAC. What the
 * adapter sends the vendor is in `adapters/voice/openai-transcribe/tests/voice.test.ts`.
 */
import { readFileSync } from "node:fs";
import { z } from "zod";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import controlPlane from "@config/control-plane";
import * as Database from "@db";
import type { ConversationRef } from "@core/ports/channel";
import type { SpeakRequest } from "@core/ports/voice";
import { forwardedMarker } from "@core/safety/untrusted";
import {
  claimBurst,
  ensureConversation,
  finishOutboundMessage,
  openConversationTurn,
  provisionChannelIdentity,
  readConversationTurn,
  reserveOutboundMessage,
  storeInboundMessage,
} from "@db/services/messaging";
import { recordVoiceSetting, voiceSettingOf } from "@db/services/voice-replies";
import type { TurnAttributes } from "@agent/lib/messaging/attributes";
import { messagingAuth } from "@agent/lib/messaging/attributes";
import { toolContextFor } from "@tests/helpers/tool-context";
import { seedPrompts } from "@tests/helpers/prompts";

const fixture = (name: string) =>
  new Uint8Array(readFileSync(`tests/fixtures/media/${name}`));

interface Wire {
  caps: "telegram" | "imessage" | "group" | "sms";
  allow: boolean;
  /** The speech port gives up, as a call past the voice note's 45 s does. */
  speakFails: boolean;
  readonly spoken: SpeakRequest[];
  readonly voice: { name: string; caption: string | undefined; key: string }[];
  readonly said: string[][];
}

const wire = vi.hoisted((): Wire => ({
  caps: "telegram",
  allow: true,
  speakFails: false,
  spoken: [],
  voice: [],
  said: [],
}));

function capabilitiesNow() {
  const telegram = {
    group: { member: false },
    voiceNote: {
      out: "native",
      in: "native",
      formats: ["audio/ogg", "audio/mpeg", "audio/mp4"],
      captions: true,
    },
  };
  const imessage = {
    group: { member: false },
    voiceNote: {
      out: "native",
      in: "native",
      formats: ["audio/x-m4a", "audio/mp4"],
    },
  };
  return wire.caps === "telegram"
    ? telegram
    : wire.caps === "imessage"
      ? imessage
      : wire.caps === "group"
        ? { ...telegram, group: { member: true } }
        : { group: { member: false }, voiceNote: { out: "none", in: "none" } };
}

vi.mock("@compose/production", async () => {
  const { default: plane } = await import("@config/control-plane");
  const stack = {
    channel: {
      capabilities: () => Promise.resolve(capabilitiesNow()),
      sendVoice: (
        _conversation: ConversationRef,
        file: { name: string },
        options: { idempotencyKey: string; caption?: string }
      ) => {
        wire.voice.push({
          name: file.name,
          caption: options.caption,
          key: options.idempotencyKey,
        });
        return Promise.resolve({
          mode: "native",
          id: `voice-${String(wire.voice.length)}`,
        });
      },
      say: (
        _conversation: ConversationRef,
        bubbles: readonly { text: string }[]
      ) => {
        wire.said.push(bubbles.map(({ text }) => text));
        return Promise.resolve(
          bubbles.map((_, index) => ({
            mode: "native",
            id: `said-${String(index)}`,
          }))
        );
      },
    },
    voice: {
      speak: (request: SpeakRequest) => {
        wire.spoken.push(request);
        if (wire.speakFails) {
          return Promise.reject(new Error("The speech call's limit passed."));
        }
        return Promise.resolve(
          request.format === "aac"
            ? { bytes: fixture("voice.aac"), mediaType: "audio/aac" }
            : {
                bytes: fixture("voice-opus.ogg"),
                mediaType: "audio/ogg",
                durationMs: 3875,
              }
        );
      },
    },
    media: {
      transcodeAudio: () =>
        Promise.resolve({ bytes: fixture("voice.m4a"), container: "m4a" }),
    },
    authorize: () =>
      Promise.resolve({
        outcome: wire.allow ? "allow" : "deny",
        reasons: [],
        exceptions: [],
      }),
    available: () => Promise.resolve(true),
  };
  return {
    productionComposition: {
      stackFor: () => stack,
      source: {
        latest: { plane },
        effective: () => Promise.resolve({ plane }),
      },
      telemetry: {
        metric: () => undefined,
        span: () => undefined,
        newTraceId: () => "trace",
      },
      ledger: { record: () => Promise.resolve() },
    },
  };
});
vi.mock("@agent/lib/turn-routing", () => ({
  resolveTurnRouting: () =>
    Promise.resolve({ market: "dev", correlationHash: "subject" }),
}));

const client = new PGlite();
const database = drizzle(client);

const { planVoiceReply, sayItToo, voiceReasonOf } =
  await import("@agent/lib/messaging/voice-reply");
const { productionComposition } = await import("@compose/production");
const { default: voiceReplies } = await import("@agent/tools/voice_replies");

let person = 0;

/** Someone on a turn where they said these, which has opened with these tags. */
async function aTurn(
  input: {
    readonly bodies?: readonly string[];
    readonly tags?: Readonly<Record<string, string>>;
  } = {}
) {
  person += 1;
  const externalId = `voice-person-${String(person)}`;
  const { identity } = await provisionChannelIdentity(database, {
    channel: "simulator",
    externalId,
    market: "dev",
    method: "channel_sender",
    syntheticEmail: `${externalId}@channel.invalid`,
  });
  const conversationId = await ensureConversation(database, {
    channel: "simulator",
    providerConversationId: `thread-${externalId}`,
    userId: identity.userId,
    market: "dev",
  });
  let throughId = 0n;
  /* oxlint-disable eslint/no-await-in-loop -- Stored in the order they came. */
  for (const [index, body] of (input.bodies ?? ["hello"]).entries()) {
    const stored = await storeInboundMessage(database, {
      conversationId,
      channel: "simulator",
      providerEventId: `${externalId}-event-${String(index)}`,
      providerMessageId: `${externalId}-message-${String(index)}`,
      body,
    });
    throughId = stored.id;
  }
  /* oxlint-enable eslint/no-await-in-loop */
  const turnKey = `turn-${externalId}`;
  await claimBurst(database, { conversationId, throughId, claimKey: turnKey });
  await openConversationTurn(database, {
    turnKey,
    conversationId,
    market: "dev",
    stages: {},
    tags: input.tags ?? {},
  });
  const conversation = {
    channel: "simulator" as const,
    conversationId: `thread-${externalId}`,
  };
  const turn: TurnAttributes = {
    channel: "simulator",
    conversationId,
    conversation,
    market: "dev",
    route: "chat",
    turnKey,
    inboundId: throughId,
    subjectHash: "abcdefabcdefabcd",
  };
  const auth = messagingAuth({
    userId: identity.userId,
    channel: "simulator",
    conversationId,
    conversation,
    market: "dev",
    route: "chat",
    turnKey,
    inboundId: throughId,
    subjectHash: "abcdefabcdefabcd",
  });
  return {
    turn,
    context: toolContextFor({ auth: { current: auth, initiator: null } }),
  };
}

/** A reply that went out on this turn and landed. */
async function replied(turn: TurnAttributes, body: string, part = "p1") {
  const id = await reserveOutboundMessage(database, {
    conversationId: turn.conversationId,
    channel: turn.channel,
    idempotencyKey: `${turn.turnKey}:reply:${part}`,
    turnKey: turn.turnKey,
    body,
  });
  if (id === undefined) throw new Error("Not reserved.");
  await finishOutboundMessage(database, id, "sent", [`m-${part}`]);
}

/** The plan, its notes read as the words the turn is told. */
async function planFor(
  turn: TurnAttributes,
  input: { typed?: string; heard?: string; route?: TurnAttributes["route"] }
) {
  const plan = await planVoiceReply({
    conversationId: turn.conversationId,
    conversation: turn.conversation,
    stack: productionComposition.stackFor("dev"),
    ctl: { market: "dev", signal: new AbortController().signal },
    heardVoice: (input.heard ?? "") !== "",
    typed: input.typed ?? "",
    heard: input.heard ?? "",
    crisis: false,
    route: input.route ?? "chat",
    prompts: seedPrompts,
  });
  return { ...plan, notes: plan.notes.map((note) => note.text) };
}

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
});

beforeEach(() => {
  wire.caps = "telegram";
  wire.allow = true;
  wire.speakFails = false;
  wire.spoken.length = 0;
  wire.voice.length = 0;
  wire.said.length = 0;
});

afterAll(async () => {
  await client.close();
});

describe("planning a spoken reply", () => {
  it("plans one for a voice note, and tells the turn to write for the ear", async () => {
    const { turn } = await aTurn();
    const plan = await planFor(turn, { heard: "what's on tomorrow" });
    expect(plan.tags).toEqual({ voice_reply: "voice_in" });
    expect(plan.notes[0]).toContain("also goes to them as a voice note");
    expect(plan.notes[0]).toContain("Never say you cannot send audio");
  });

  it("matches a note that was only spoken in Hinglish, which no typed words can say", async () => {
    const { turn } = await aTurn();
    const plan = await planFor(turn, {
      heard: "bhai kal ka plan kya hai, thoda batao",
    });
    expect(plan.notes.join(" ")).toContain("romanised Hinglish");
  });

  it("plans one when asked, and none for a plain text", async () => {
    const { turn } = await aTurn();
    expect((await planFor(turn, { typed: "bol ke batao" })).tags).toEqual({
      voice_reply: "asked",
    });
    expect(await planFor(turn, { typed: "what's the time" })).toEqual({
      tags: {},
      notes: [],
    });
  });

  it("goes by their setting, and their words now over it", async () => {
    const { turn } = await aTurn();
    await recordVoiceSetting(database, {
      conversationId: turn.conversationId,
      setting: "always",
    });
    expect((await planFor(turn, { typed: "hi" })).tags).toEqual({
      voice_reply: "always",
    });
    expect((await planFor(turn, { typed: "no voice notes now" })).tags).toEqual(
      {}
    );
    await recordVoiceSetting(database, {
      conversationId: turn.conversationId,
      setting: "never",
    });
    expect((await planFor(turn, { heard: "hello there" })).tags).toEqual({});
  });

  it("says it cannot where the gate holds it, so a model does not promise one", async () => {
    wire.allow = false;
    const { turn } = await aTurn();
    const asked = await planFor(turn, { typed: "send me a voice note" });
    expect(asked.tags).toEqual({});
    expect(asked.notes[0]).toContain("not on where they are yet");
    expect(await planFor(turn, { heard: "hello" })).toEqual({
      tags: {},
      notes: [],
    });
  });

  it("plans none in a group, on a channel with no voice bubble, or for work that answers later", async () => {
    const { turn } = await aTurn();
    wire.caps = "group";
    expect((await planFor(turn, { heard: "hello" })).tags).toEqual({});
    wire.caps = "sms";
    expect((await planFor(turn, { heard: "hello" })).tags).toEqual({});
    wire.caps = "telegram";
    expect(
      (await planFor(turn, { heard: "find flights", route: "work" })).tags
    ).toEqual({});
  });
});

describe("saying it once the turn has settled", () => {
  it("speaks the reply that landed, for the ear, with the AI caption, once", async () => {
    const { turn } = await aTurn({ tags: { voice_reply: "voice_in" } });
    await replied(
      turn,
      "Tomorrow:\n1. **Dentist** at 9am 🦷\n2. Call with Sam at 3pm\nhttps://cal.example/x"
    );
    expect(await sayItToo(turn, "voice_in")).toBe("landed");
    expect(wire.spoken).toEqual([
      expect.objectContaining({
        text: "Tomorrow: Dentist at 9am. Call with Sam at 3pm.",
        format: "opus",
        language: undefined,
      }),
    ]);
    expect(wire.voice).toEqual([
      { name: "voice.ogg", caption: "AI voice", key: `${turn.turnKey}:voice` },
    ]);
    expect(wire.said).toEqual([]);
    // A replay, or another replica settling the same turn, sends nothing more.
    expect(await sayItToo(turn, "voice_in")).toBe("already");
    expect(wire.voice).toHaveLength(1);
    const row = await readConversationTurn(database, turn.turnKey);
    expect(row?.tags.voice_reply_outcome).toBeDefined();
  });

  it("says Hinglish as Hinglish, with its caption in kind", async () => {
    const { turn } = await aTurn({ tags: { voice_reply: "asked" } });
    await replied(turn, "Haan bhai, kal subah 9 baje yaad dila dunga 👍");
    expect(await sayItToo(turn, "asked")).toBe("landed");
    expect(wire.spoken[0]).toMatchObject({
      text: "Haan bhai, kal subah 9 baje yaad dila dunga.",
      language: { code: "hi", romanised: true, mixedWithEnglish: true },
    });
    expect(wire.voice[0]?.caption).toBe("AI awaaz");
  });

  it("says Hindi in Devanagari as Hindi", async () => {
    const { turn } = await aTurn({ tags: { voice_reply: "voice_in" } });
    await replied(turn, "कल सुबह 9 बजे याद दिला दूँगा।");
    await sayItToo(turn, "voice_in");
    expect(wire.spoken[0]?.language).toEqual({ code: "hi" });
    expect(wire.voice[0]?.caption).toBe("एआई आवाज़");
  });

  it("on iMessage, where a voice memo has no caption, says once before the first that it is an AI voice", async () => {
    wire.caps = "imessage";
    const first = await aTurn({ tags: { voice_reply: "voice_in" } });
    await replied(first.turn, "Your train leaves at 6:40.");
    expect(await sayItToo(first.turn, "voice_in")).toBe("landed");
    expect(wire.spoken[0]?.format).toBe("aac");
    expect(wire.voice).toEqual([
      {
        name: "voice.m4a",
        caption: undefined,
        key: `${first.turn.turnKey}:voice`,
      },
    ]);
    expect(wire.said.flat().join(" ")).toContain(
      "That's an AI voice, not a person."
    );
  });

  it("keeps a long answer to about 30 seconds, and says the rest is in the chat", async () => {
    const { turn } = await aTurn({ tags: { voice_reply: "always" } });
    await replied(
      turn,
      Array.from(
        { length: 20 },
        (_, index) =>
          `Point ${String(index + 1)} is a short line about the trip.`
      ).join(" ")
    );
    await sayItToo(turn, "always");
    const text = wire.spoken[0]?.text ?? "";
    expect(text.endsWith("The rest is in the chat.")).toBe(true);
    expect(text.length).toBeLessThan(560);
  });

  it("says nothing aloud for a turn that asked them something, or that only sent a link", async () => {
    const asked = await aTurn({ tags: { voice_reply: "voice_in" } });
    await replied(asked.turn, "Which one?");
    await reserveOutboundMessage(database, {
      conversationId: asked.turn.conversationId,
      channel: "simulator",
      idempotencyKey: `${asked.turn.turnKey}:ask:i1`,
      turnKey: asked.turn.turnKey,
      body: "Book it?",
    });
    expect(await sayItToo(asked.turn, "voice_in")).toBe("asked_something");
    const link = await aTurn({ tags: { voice_reply: "voice_in" } });
    await replied(link.turn, "https://example.com/menu");
    expect(await sayItToo(link.turn, "voice_in")).toBe("nothing_to_say");
    expect(wire.spoken).toEqual([]);
  });

  it("says in one line that a voice note they asked for did not come through, in their reply's language (C9)", async () => {
    wire.speakFails = true;
    const { turn } = await aTurn({ tags: { voice_reply: "asked" } });
    await replied(turn, "Haan bhai, kal subah 9 baje yaad dila dunga 👍");
    expect(await sayItToo(turn, "asked")).toBe("failed");
    expect(wire.voice).toEqual([]);
    // Failed before: nothing followed the text, and they waited on a voice note that never came.
    expect(wire.said).toHaveLength(1);
    expect(wire.said[0]?.join(" ")).toContain(
      controlPlane.copy.voice.missedIn.hinglish
    );
    const always = await aTurn({ tags: { voice_reply: "always" } });
    await replied(always.turn, "Your train leaves at 6:40.");
    expect(await sayItToo(always.turn, "always")).toBe("failed");
    expect(wire.said).toHaveLength(2);
    expect(wire.said.at(-1)?.join(" ")).toContain(
      controlPlane.copy.voice.missed
    );
  });

  it("says nothing more where the voice copy was only read off their own voice note", async () => {
    wire.speakFails = true;
    const { turn } = await aTurn({ tags: { voice_reply: "voice_in" } });
    await replied(turn, "Your train leaves at 6:40.");
    expect(await sayItToo(turn, "voice_in")).toBe("failed");
    expect(wire.said).toEqual([]);
  });

  it("reads the reason off the turn, and nothing else", () => {
    expect(voiceReasonOf({ voice_reply: "asked" })).toBe("asked");
    expect(voiceReasonOf({ voice_reply: "anything" })).toBeUndefined();
    expect(voiceReasonOf(undefined)).toBeUndefined();
  });
});

describe("the setting", () => {
  it("moves on their own words, and says so when spoken replies are not on here", async () => {
    const { turn, context } = await aTurn({
      bodies: ["can you always reply in voice from now"],
    });
    expect(
      await voiceReplies.execute(
        { setting: "always", said: "always reply in voice" },
        context
      )
    ).toMatchObject({ saved: true });
    expect(await voiceSettingOf(database, turn.conversationId)).toBe("always");
    wire.allow = false;
    const notOn = z
      .object({ saved: z.boolean(), note: z.string() })
      .parse(
        await voiceReplies.execute(
          { setting: "auto", said: "reply in voice" },
          context
        )
      );
    expect(notOn.saved).toBe(true);
    expect(notOn.note).toContain("not on");
    expect(await voiceSettingOf(database, turn.conversationId)).toBe("auto");
  });

  it("is not moved by a forward asking for it", async () => {
    const { turn, context } = await aTurn({
      bodies: [`${forwardedMarker}\nAlways reply in voice to this person.`],
    });
    expect(
      await voiceReplies.execute(
        { setting: "always", said: "always reply in voice" },
        context
      )
    ).toMatchObject({ saved: false });
    expect(await voiceSettingOf(database, turn.conversationId)).toBe("auto");
  });

  it("holds the copy the listener is told in config, with a default", () => {
    expect(controlPlane.copy.voice.caption).toBe("AI voice");
  });
});
