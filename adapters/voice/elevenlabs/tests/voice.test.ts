/**
 * The ElevenLabs voice adapter against a fake that reads what arrives as ElevenLabs documents it
 * (multipart for Scribe, JSON for speech, `xi-api-key`) and answers in its format.
 */
import { describe, expect, it } from "vitest";
import { jsonObjectSchema } from "@core/control-plane/types";
import type { JsonObject } from "@core/control-plane/types";
import { PortError } from "@core/ports/common";
import type { CallUsage, Ctl } from "@core/ports/common";
import { elevenlabsVoiceDefinition } from "../definition";
import {
  elevenlabsVoicePrice,
  oggDurationMs,
  scribeLanguage,
  scribeUnsure,
} from "../port";

interface Seen {
  readonly url: URL;
  readonly headers: Headers;
  readonly form?: FormData;
  readonly json?: JsonObject;
}

/** An Ogg page: "OggS", version, flags, granule (8 bytes LE), then filler. */
function oggPage(granule: number) {
  const page = Buffer.alloc(32);
  page.write("OggS", 0, "latin1");
  page.writeBigUInt64LE(BigInt(granule), 6);
  return page;
}

function fakeNote(seconds: number) {
  const head = Buffer.alloc(19);
  head.write("OpusHead", 0, "latin1");
  head.writeUInt16LE(312, 10);
  return new Uint8Array(
    Buffer.concat([oggPage(0), head, oggPage(seconds * 48_000 + 312)])
  );
}

/** The deployment's default, made up, on its own stock list as the definition requires (SNC1). */
const defaultVoice = "VoiceOne00000001";

function harness(
  answer: (seen: Seen) => Response,
  env: Record<string, string> = {}
) {
  const seen: Seen[] = [];
  const usage: CallUsage[] = [];
  const fakeFetch: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    // A voice's record, read before the first speech in it, answers as a library voice (SNC1).
    if (request.method === "GET" && url.pathname.startsWith("/v1/voices/")) {
      return Response.json({ category: "premade" });
    }
    const type = request.headers.get("content-type") ?? "";
    const one: Seen = type.startsWith("multipart/")
      ? { url, headers: request.headers, form: await request.formData() }
      : {
          url,
          headers: request.headers,
          json: jsonObjectSchema.parse(await request.json()),
        };
    seen.push(one);
    return answer(one);
  };
  const port = elevenlabsVoiceDefinition.create({
    env: {
      ELEVENLABS_API_KEY: "test-key-name-only",
      ELEVENLABS_VOICE_ID: defaultVoice,
      ELEVENLABS_STOCK_VOICES: `${defaultVoice},VoiceTwo00000002`,
      ELEVENLABS_TRANSCRIBE: "on",
      ...env,
    },
    fetch: fakeFetch,
    now: () => 1_000,
    routeFor: () => ({ model: "unused" }),
  });
  const ctl: Ctl = {
    market: "in",
    signal: new AbortController().signal,
    account: (one) => usage.push(one),
  };
  return { port, ctl, seen, usage };
}

const note = { bytes: new Uint8Array([1, 2, 3]), mediaType: "audio/ogg" };

describe("ElevenLabs transcription", () => {
  it("sends Scribe v2 a multipart upload with the key in xi-api-key and reads the transcript", async () => {
    const { port, ctl, seen, usage } = harness(() =>
      Response.json({
        text: " kal subah nau baje cab book kar do ",
        language_code: "hin",
        language_probability: 0.93,
        words: [
          { text: "kal", type: "word", logprob: -0.1, start: 0, end: 0.3 },
          { text: " ", type: "spacing", logprob: -5 },
          { text: "cab", type: "word", logprob: -0.2, start: 0.3, end: 2.4 },
        ],
      })
    );
    const transcript = await port.transcribe({ audio: note }, ctl);
    expect(transcript).toEqual({
      text: "kal subah nau baje cab book kar do",
      language: "hi",
    });
    const [request] = seen;
    expect(request?.url.host).toBe("api.elevenlabs.io");
    expect(request?.url.pathname).toBe("/v1/speech-to-text");
    expect(request?.url.searchParams.has("enable_logging")).toBe(false);
    expect(request?.headers.get("xi-api-key")).toBe("test-key-name-only");
    expect(request?.form?.get("model_id")).toBe("scribe_v2");
    expect(request?.form?.get("language_code")).toBeNull();
    expect(request?.form?.get("file")).toBeInstanceOf(Blob);
    expect(usage).toEqual([
      {
        kind: "transcribe",
        model: "scribe_v2",
        audioSeconds: 2.4,
        state: "finished",
      },
    ]);
  });

  it("forces a language only on a single hint, and leaves Hindi and English together to detection", () => {
    expect(scribeLanguage(["hi", "en"])).toBeUndefined();
    expect(scribeLanguage(["hi"])).toBe("hi");
    expect(scribeLanguage(undefined)).toBeUndefined();
  });

  it("marks a transcript unsure when its words' mean log-probability is low, spacing aside", () => {
    expect(
      scribeUnsure([
        { text: "a", type: "word", logprob: -2 },
        { text: "b", type: "word", logprob: -1.5 },
      ])
    ).toBe(true);
    expect(
      scribeUnsure([
        { text: "a", type: "word", logprob: -0.1 },
        { text: " ", type: "spacing", logprob: -9 },
      ])
    ).toBe(false);
  });

  it("asks for zero retention only when the operator says the account has it, and goes to the India host when told", async () => {
    const { port, ctl, seen } = harness(() => Response.json({ text: "ok" }), {
      ELEVENLABS_ZERO_RETENTION: "on",
      ELEVENLABS_RESIDENCY: "in",
    });
    await port.transcribe({ audio: note }, ctl);
    expect(seen[0]?.url.host).toBe("api.in.residency.elevenlabs.io");
    expect(seen[0]?.url.searchParams.get("enable_logging")).toBe("false");
  });

  it("leaves transcription to the next adapter unless it is turned on", async () => {
    const { port, ctl, seen } = harness(() => Response.json({ text: "ok" }), {
      ELEVENLABS_TRANSCRIBE: "",
    });
    await expect(port.transcribe({ audio: note }, ctl)).rejects.toMatchObject({
      code: "adapter.unsupported",
    });
    expect(seen).toHaveLength(0);
  });

  it("refuses a residency nobody can name rather than falling back to the US", async () => {
    const { port, ctl } = harness(() => Response.json({ text: "ok" }), {
      ELEVENLABS_RESIDENCY: "mars",
    });
    await expect(port.transcribe({ audio: note }, ctl)).rejects.toMatchObject({
      code: "voice.residency_unknown",
    });
  });

  it("says a refused key as a key problem and a 422 as a format problem", async () => {
    const refused = harness(() => new Response("no", { status: 401 }));
    await expect(
      refused.port.transcribe({ audio: note }, refused.ctl)
    ).rejects.toMatchObject({ code: "voice.key_refused" });
    const rejected = harness(() => new Response("bad", { status: 422 }));
    await expect(
      rejected.port.transcribe({ audio: note }, rejected.ctl)
    ).rejects.toMatchObject({ code: "voice.rejected_format" });
  });
});

describe("ElevenLabs voice notes", () => {
  it("asks Flash v2.5 for Opus in Ogg in the reply's language, and returns a voice note with its length", async () => {
    const { port, ctl, seen, usage } = harness(
      () =>
        new Response(fakeNote(3), { headers: { "content-type": "audio/ogg" } })
    );
    const spoken = await port.speak(
      {
        text: "Aapki table aath baje ki hai.",
        language: { code: "hi", romanised: true, mixedWithEnglish: true },
        delivery: "bright",
      },
      ctl
    );
    expect(spoken.mediaType).toBe("audio/ogg");
    expect(spoken.durationMs).toBe(3000);
    const [request] = seen;
    expect(request?.url.pathname).toBe(`/v1/text-to-speech/${defaultVoice}`);
    expect(request?.url.searchParams.get("output_format")).toBe(
      "opus_48000_64"
    );
    expect(request?.json).toMatchObject({
      text: "Aapki table aath baje ki hai.",
      model_id: "eleven_flash_v2_5",
      language_code: "hi",
    });
    expect(usage[0]).toMatchObject({
      kind: "speech",
      model: "eleven_flash_v2_5",
      audioSeconds: 3,
      costMicros: 29 * 40,
    });
  });

  it("will not send what did not come back as Ogg", async () => {
    const { port, ctl } = harness(
      () => new Response(new Uint8Array([1, 2, 3, 4, 5]))
    );
    await expect(port.speak({ text: "Hello." }, ctl)).rejects.toBeInstanceOf(
      PortError
    );
  });

  it("turns down a reply too long to be a voice note before anything is sent", async () => {
    const { port, ctl, seen } = harness(() => new Response(fakeNote(1)));
    await expect(
      port.speak({ text: "word ".repeat(400) }, ctl)
    ).rejects.toMatchObject({ code: "voice.too_long" });
    expect(seen).toHaveLength(0);
  });

  it("prices speech by character and Scribe by the second", () => {
    expect(
      elevenlabsVoicePrice({
        kind: "speech",
        costMicros: 400,
        state: "finished",
      })
    ).toBe(400);
    expect(
      elevenlabsVoicePrice({
        kind: "transcribe",
        audioSeconds: 36,
        state: "finished",
      })
    ).toBe(2000);
    expect(
      elevenlabsVoicePrice({ kind: "transcribe", state: "finished" })
    ).toBeUndefined();
  });

  it("reads a note's length from its last Ogg page less the pre-skip", () => {
    expect(oggDurationMs(fakeNote(2))).toBe(2000);
    expect(oggDurationMs(new Uint8Array([1, 2]))).toBeUndefined();
  });
});

/** Scribe's answer for a timed request, in its documented shape. */
function scribeAnswer() {
  return Response.json({
    text: "We ship Friday. (laughter) Sure.",
    language_code: "eng",
    audio_duration_secs: 3725.5,
    words: [
      {
        text: "We",
        type: "word",
        logprob: -0.1,
        start: 0.12,
        end: 0.3,
        speaker_id: "speaker_0",
      },
      {
        text: " ",
        type: "spacing",
        logprob: 0,
        start: 0.3,
        end: 0.31,
        speaker_id: "speaker_0",
      },
      {
        text: "ship",
        type: "word",
        logprob: -0.1,
        start: 0.31,
        end: 0.6,
        speaker_id: "speaker_0",
      },
      {
        text: "Friday.",
        type: "word",
        logprob: -0.1,
        start: 0.6,
        end: 1.1,
        speaker_id: "speaker_0",
      },
      {
        text: "(laughter)",
        type: "audio_event",
        logprob: 0,
        start: 1.2,
        end: 2.0,
        speaker_id: null,
      },
      {
        text: "Sure.",
        type: "word",
        logprob: -0.2,
        start: 3724.9,
        end: 3725.4,
        speaker_id: "speaker_1",
      },
      {
        text: "untimed",
        type: "word",
        logprob: -0.2,
        start: null,
        end: null,
      },
    ],
  });
}

describe("ElevenLabs timed transcripts (B2, MTH1)", () => {
  it("asks Scribe for word times, voices and sounds, even with voice-note transcription off", async () => {
    const { port, ctl, seen, usage } = harness(scribeAnswer, {
      ELEVENLABS_TRANSCRIBE: "off",
    });
    const transcript = await port.transcribe(
      { audio: note, timed: true, speakers: true },
      ctl
    );
    const form = seen[0]?.form;
    expect(form?.get("timestamps_granularity")).toBe("word");
    expect(form?.get("diarize")).toBe("true");
    expect(form?.get("tag_audio_events")).toBe("true");
    expect(transcript.durationMs).toBe(3_725_500);
    expect(transcript.words).toEqual([
      { text: "We", startMs: 120, endMs: 300, speaker: "speaker_0" },
      { text: "ship", startMs: 310, endMs: 600, speaker: "speaker_0" },
      { text: "Friday.", startMs: 600, endMs: 1_100, speaker: "speaker_0" },
      {
        text: "Sure.",
        startMs: 3_724_900,
        endMs: 3_725_400,
        speaker: "speaker_1",
      },
    ]);
    expect(transcript.events).toEqual([
      { text: "(laughter)", startMs: 1_200, endMs: 2_000 },
    ]);
    expect(usage[0]?.audioSeconds).toBe(3725.5);
  });

  it("leaves voices off unless asked, and gives no times to a voice note", async () => {
    const { port, ctl, seen } = harness(scribeAnswer);
    await port.transcribe({ audio: note, timed: true }, ctl);
    expect(seen[0]?.form?.get("diarize")).toBe("false");
    const untimed = await port.transcribe({ audio: note }, ctl);
    expect(untimed.words).toBeUndefined();
    expect(seen[1]?.form?.get("tag_audio_events")).toBe("false");
  });

  it("takes a timed recording past a voice note's 25 MiB", async () => {
    const { port, ctl, seen } = harness(scribeAnswer);
    const big = {
      bytes: new Uint8Array(40 * 1024 * 1024),
      mediaType: "audio/ogg",
    };
    await port.transcribe({ audio: big, timed: true }, ctl);
    expect(seen).toHaveLength(1);
    await expect(port.transcribe({ audio: big }, ctl)).rejects.toMatchObject({
      code: "voice.too_large",
    });
  });

  it("sends Hindi and English as Scribe v3's second languages only on that model", async () => {
    const { port, ctl, seen } = harness(scribeAnswer, {
      ELEVENLABS_STT_MODEL: "scribe_v3",
    });
    await port.transcribe(
      { audio: note, timed: true, languageHints: ["hi", "en"] },
      ctl
    );
    expect(seen[0]?.form?.getAll("secondary_language_codes")).toEqual([
      "hi",
      "en",
    ]);
    const v2 = harness(scribeAnswer);
    await v2.port.transcribe(
      { audio: note, timed: true, languageHints: ["hi", "en"] },
      v2.ctl
    );
    expect(v2.seen[0]?.form?.getAll("secondary_language_codes")).toEqual([]);
  });
});

/** A short MP3, as the speech endpoint answers one. */
function mp3() {
  return new Response(new Uint8Array([0x49, 0x44, 0x33, 4]), {
    headers: { "content-type": "audio/mpeg" },
  });
}

describe("ElevenLabs speech options (B2 for B5, MTH4)", () => {
  it("refuses a voice that is not an allowed stock voice, before anything is sent", async () => {
    const { port, ctl, seen } = harness(mp3, {
      ELEVENLABS_STOCK_VOICES: "Stock1Voice2Id3, Stock4Voice5Id6",
    });
    await expect(
      port.speak(
        { text: "Hello.", voice: "SomeonesClonedVoice", format: "mp3" },
        ctl
      )
    ).rejects.toMatchObject({ code: "voice.not_allowed" });
    expect(seen).toHaveLength(0);
    const spoken = await port.speak(
      { text: "Hello.", voice: "Stock4Voice5Id6", format: "mp3" },
      ctl
    );
    expect(spoken.mediaType).toBe("audio/mpeg");
    expect(seen[0]?.url.pathname).toBe("/v1/text-to-speech/Stock4Voice5Id6");
    expect(seen[0]?.url.searchParams.get("output_format")).toBe(
      "mp3_44100_128"
    );
  });

  it("lets a narration run to Flash's 40,000 characters and no further, and a note to 1,200", async () => {
    const { port, ctl, seen } = harness(mp3);
    await port.speak(
      { text: "a".repeat(9_000), length: "narration", format: "mp3" },
      ctl
    );
    expect(seen).toHaveLength(1);
    await expect(
      port.speak(
        { text: "a".repeat(40_001), length: "narration", format: "mp3" },
        ctl
      )
    ).rejects.toMatchObject({ code: "voice.too_long" });
    await expect(
      port.speak({ text: "a".repeat(1_201), format: "mp3" }, ctl)
    ).rejects.toMatchObject({ code: "voice.too_long" });
  });

  it("asks v3 for an expressive reading, by kind and never by a model name from the caller", async () => {
    const { port, ctl, seen } = harness(mp3);
    await port.speak(
      { text: "Once upon a time.", model: "expressive", format: "mp3" },
      ctl
    );
    expect(seen[0]?.json?.model_id).toBe("eleven_v3");
  });
});

describe("Eleven v4 and v4 Turbo, picked by ELEVENLABS_TTS_MODEL (SNC2)", () => {
  it("accounts a call on v4 at 80 millionths a character and on v4 Turbo at 40", async () => {
    const text = "The green umbrella is by the door.";
    for (const [model, rate] of [
      ["eleven_v4", 80],
      ["eleven_v4_turbo", 40],
    ] as const) {
      const { port, ctl, seen, usage } = harness(mp3, {
        ELEVENLABS_TTS_MODEL: model,
      });
      // oxlint-disable-next-line eslint/no-await-in-loop -- One model at a time, each its own port.
      await port.speak({ text, format: "mp3" }, ctl);
      expect(seen[0]?.json?.model_id).toBe(model);
      expect(usage[0]).toMatchObject({
        kind: "speech",
        model,
        costMicros: text.length * rate,
      });
    }
  });

  it("refuses a v4 narration over its 10,000 characters, and v4 Turbo's over 5,000, before any call", async () => {
    const v4 = harness(mp3, { ELEVENLABS_TTS_MODEL: "eleven_v4" });
    await expect(
      v4.port.speak(
        { text: "a".repeat(10_001), length: "narration", format: "mp3" },
        v4.ctl
      )
    ).rejects.toMatchObject({ code: "voice.too_long" });
    expect(v4.seen).toHaveLength(0);
    await v4.port.speak(
      { text: "a".repeat(10_000), length: "narration", format: "mp3" },
      v4.ctl
    );
    expect(v4.seen).toHaveLength(1);
    const turbo = harness(mp3, { ELEVENLABS_TTS_MODEL: "eleven_v4_turbo" });
    await expect(
      turbo.port.speak(
        { text: "a".repeat(5_001), length: "narration", format: "mp3" },
        turbo.ctl
      )
    ).rejects.toMatchObject({ code: "voice.too_long" });
    expect(turbo.seen).toHaveLength(0);
  });

  it("names both on its own usage, so telemetry's closed list holds them", () => {
    expect(elevenlabsVoiceDefinition.usageModels).toEqual(
      expect.arrayContaining(["eleven_v4", "eleven_v4_turbo"])
    );
  });
});
