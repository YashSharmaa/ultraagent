/**
 * The ElevenLabs sound adapter against a fake that reads each request as ElevenLabs documents it
 * (decisions MNS1 to MNS4): the wire shape of each endpoint, music always instrumental, lengths held
 * to the vendor's ranges before anything is sent, and each failure as a closed code.
 */
import { describe, expect, it } from "vitest";
import { PortError } from "@core/ports/common";
import type { CallUsage, Ctl } from "@core/ports/common";
import { soundFailureCodes } from "@core/ports/sound";
import type { SoundPort } from "@core/ports/sound";
import type { ForgetOutcome, MadeAtVendor } from "@core/ports/vendor-items";
import { clearingOf } from "@core/vendor-items/clearing";
import {
  fakeElevenlabsAudio,
  silentMp3,
} from "@tests/helpers/fake-elevenlabs-audio";
import type { FakeAudioOptions } from "@tests/helpers/fake-elevenlabs-audio";
import { createElevenlabsSoundForgetter } from "../forget";
import { createElevenlabsSoundPort, elevenlabsSoundPrice } from "../port";

const fakeKey = ["fake", "x".repeat(24)].join("_");

/**
 * A description as the port takes it. Typed from the port, so it compiles before and after the
 * port's prompt becomes a checked description (the sound round, [Review R2]). Only tests stand a
 * text in for a checked one; in production only `core/media/made-sound.ts` makes one.
 */
type Described = Parameters<SoundPort["soundEffect"]>[0]["prompt"];

/** Every description in this file is made up and names no one, so each stands in for a checked one. */
function madeUpHere(_text: string): _text is Described {
  return true;
}

function described(text: string): Described {
  if (!madeUpHere(text)) throw new Error("Not a description of this file's.");
  return text;
}

function harness(
  env: Record<string, string> = {},
  options: FakeAudioOptions = {}
) {
  const fake = fakeElevenlabsAudio(options);
  const usage: CallUsage[] = [];
  const port = createElevenlabsSoundPort({
    env: { ELEVENLABS_API_KEY: fakeKey, ...env },
    fetch: fake.fetch,
    now: Date.now,
    routeFor: () => ({ model: "unused" }),
  });
  const ctl: Ctl = {
    market: "au",
    signal: new AbortController().signal,
    account: (one) => usage.push(one),
  };
  return { port, ctl, seen: fake.seen, usage };
}

async function codeOf(work: Promise<unknown>) {
  try {
    await work;
    return "none";
  } catch (cause) {
    return cause instanceof PortError ? cause.code : "not a port error";
  }
}

describe("sound effects", () => {
  it("sends the words, the length and the model as ElevenLabs reads them, asking for MP3", async () => {
    const { port, ctl, seen, usage } = harness();
    const made = await port.soundEffect(
      { prompt: described("  a door creaking open "), seconds: 5 },
      ctl
    );
    expect(made.mediaType).toBe("audio/mpeg");
    expect(seen).toHaveLength(1);
    const call = seen[0];
    expect(call?.url.host).toBe("api.elevenlabs.io");
    expect(call?.url.pathname).toBe("/v1/sound-generation");
    expect(call?.url.searchParams.get("output_format")).toBe("mp3_44100_128");
    expect(call?.url.searchParams.has("enable_logging")).toBe(false);
    expect(call?.headers.get("xi-api-key")).toBe(fakeKey);
    expect(call?.json).toEqual({
      text: "a door creaking open",
      duration_seconds: 5,
      loop: false,
      prompt_influence: 0.3,
      model_id: "eleven_text_to_sound_v3",
    });
    const [first] = usage;
    if (first === undefined) throw new Error("Nothing was accounted.");
    expect(first.costMicros).toBe(10_000);
    expect(elevenlabsSoundPrice(first)).toBe(10_000);
  });

  it("asks v3 for a loop when one is asked for, since v3 honours it (probe a, SNA2)", async () => {
    const { port, ctl, seen } = harness();
    await port.soundEffect(
      {
        prompt: described("steady light rain on a window"),
        seconds: 6,
        loop: true,
      },
      ctl
    );
    expect(seen[0]?.json).toMatchObject({
      model_id: "eleven_text_to_sound_v3",
      loop: true,
      duration_seconds: 6,
    });
  });

  it("never sends a length outside 0.5 to 30 s", async () => {
    const { port, ctl, seen } = harness();
    const codes = await Promise.all(
      [31, 0.2, Number.NaN, Number.POSITIVE_INFINITY].map((seconds) =>
        codeOf(port.soundEffect({ prompt: described("rain"), seconds }, ctl))
      )
    );
    expect(codes).toEqual(
      Array.from({ length: 4 }, () => soundFailureCodes.tooLong)
    );
    expect(seen).toHaveLength(0);
  });
});

describe("music", () => {
  it("is always instrumental, with its length in ms", async () => {
    const { port, ctl, seen, usage } = harness();
    await port.music(
      { prompt: described("calm lo-fi piano for studying"), seconds: 30 },
      ctl
    );
    expect(seen[0]?.url.pathname).toBe("/v1/music");
    expect(seen[0]?.json).toEqual({
      prompt: "calm lo-fi piano for studying",
      music_length_ms: 30_000,
      model_id: "music_v2_5",
      force_instrumental: true,
      // Free, and a machine-readable AI label under ours (SNA3).
      sign_with_c2pa: true,
    });
    // $0.15 a minute: 30 s is $0.075.
    expect(usage[0]?.costMicros).toBe(75_000);
  });

  it("a prompt the vendor turns down (a named song, say) is refused, never retried", async () => {
    const { port, ctl, seen } = harness(
      {},
      {
        override: () =>
          Response.json({ detail: { status: "bad_prompt" } }, { status: 400 }),
      }
    );
    expect(
      await codeOf(
        port.music({ prompt: described("calm piano"), seconds: 30 }, ctl)
      )
    ).toBe(soundFailureCodes.refused);
    expect(seen).toHaveLength(1);
  });
});

/** The header as read on the account on 2026-11-17, and a history-item-id that must not be read. */
const answering: typeof fetch = () =>
  Promise.resolve(
    new Response(silentMp3(1), {
      headers: {
        "content-type": "audio/mpeg",
        "audio-isolation-id": "qIWR7Wh22kAJJiKy2Fu7",
        "history-item-id": "NotTheIsolation0001",
      },
    })
  );

describe("voice isolation", () => {
  it("sends the recording as the multipart field audio, and prices it by its length", async () => {
    const { port, ctl, seen, usage } = harness();
    const recording = silentMp3(4);
    await port.isolateVoice(
      {
        audio: {
          bytes: recording,
          mediaType: "audio/mpeg",
          durationMs: 60_000,
        },
      },
      ctl
    );
    expect(seen[0]?.url.pathname).toBe("/v1/audio-isolation");
    const audio = seen[0]?.form?.get("audio");
    if (!(audio instanceof Blob)) throw new Error("No recording was sent.");
    expect(audio.size).toBe(recording.length);
    expect(seen[0]?.form?.get("file_format")).toBe("other");
    expect(usage[0]?.costMicros).toBe(120_000);
  });

  it("records an isolation by the id the vendor answers in audio-isolation-id (probe c)", async () => {
    const made: MadeAtVendor[] = [];
    const port = createElevenlabsSoundPort({
      env: { ELEVENLABS_API_KEY: fakeKey },
      fetch: answering,
      now: () => 1_000,
      routeFor: () => ({ model: "unused" }),
      vendorItems: { made: (item) => made.push(item) },
    });
    await port.isolateVoice(
      {
        audio: {
          bytes: silentMp3(2),
          mediaType: "audio/mpeg",
          durationMs: 2_000,
        },
      },
      { market: "au", signal: new AbortController().signal }
    );
    expect(made).toEqual([
      {
        vendor: "elevenlabs",
        kind: "isolation",
        ref: "qIWR7Wh22kAJJiKy2Fu7",
        place: "default",
        madeAt: 1_000,
      },
    ]);
  });

  it("records an isolation under zero retention too, which covers speech alone (finding 25)", async () => {
    const made: MadeAtVendor[] = [];
    const port = createElevenlabsSoundPort({
      env: { ELEVENLABS_API_KEY: fakeKey, ELEVENLABS_ZERO_RETENTION: "on" },
      fetch: answering,
      now: () => 1_000,
      routeFor: () => ({ model: "unused" }),
      vendorItems: { made: (item) => made.push(item) },
    });
    await port.isolateVoice(
      {
        audio: {
          bytes: silentMp3(2),
          mediaType: "audio/mpeg",
          durationMs: 2_000,
        },
      },
      { market: "au", signal: new AbortController().signal }
    );
    expect(
      made.map(({ kind }) => kind),
      "an isolation the vendor keeps went unrecorded"
    ).toEqual(["isolation"]);
  });

  it("refuses an empty recording without sending it", async () => {
    const { port, ctl, seen } = harness();
    expect(
      await codeOf(
        port.isolateVoice(
          { audio: { bytes: new Uint8Array(), mediaType: "audio/mpeg" } },
          ctl
        )
      )
    ).toBe(soundFailureCodes.empty);
    expect(seen).toHaveLength(0);
  });
});

describe("hosts, keys and failures", () => {
  it("goes to the residency's host and asks for no logging only where the account has it", async () => {
    const { port, ctl, seen } = harness({
      ELEVENLABS_RESIDENCY: "eu",
      ELEVENLABS_ZERO_RETENTION: "on",
    });
    await port.soundEffect({ prompt: described("rain"), seconds: 2 }, ctl);
    expect(seen[0]?.url.host).toBe("api.eu.residency.elevenlabs.io");
    expect(seen[0]?.url.searchParams.get("enable_logging")).toBe("false");
  });

  it("a residency nobody can name is refused, not quietly the US", async () => {
    const { port, ctl, seen } = harness({ ELEVENLABS_RESIDENCY: "mars" });
    expect(
      await codeOf(
        port.soundEffect({ prompt: described("rain"), seconds: 2 }, ctl)
      )
    ).toBe(soundFailureCodes.residencyUnknown);
    expect(seen).toHaveLength(0);
  });

  it("names a refused key, an empty answer, and a status, each by its code", async () => {
    const refused = harness(
      {},
      { override: () => new Response("", { status: 401 }) }
    );
    expect(
      await codeOf(
        refused.port.soundEffect(
          { prompt: described("rain"), seconds: 2 },
          refused.ctl
        )
      )
    ).toBe(soundFailureCodes.keyRefused);
    const empty = harness(
      {},
      { override: () => new Response(new Uint8Array(), { status: 200 }) }
    );
    expect(
      await codeOf(
        empty.port.soundEffect(
          { prompt: described("rain"), seconds: 2 },
          empty.ctl
        )
      )
    ).toBe(soundFailureCodes.unreadable);
    const down = harness(
      {},
      { override: () => new Response("", { status: 503 }) }
    );
    expect(
      await codeOf(
        down.port.soundEffect(
          { prompt: described("rain"), seconds: 2 },
          down.ctl
        )
      )
    ).toBe(soundFailureCodes.status);
    // A 5xx is tried once more, and only once.
    expect(down.seen).toHaveLength(2);
  });

  it("an empty description or one past the cap is never sent", async () => {
    const { port, ctl, seen } = harness();
    expect(
      await codeOf(
        port.soundEffect({ prompt: described("   "), seconds: 2 }, ctl)
      )
    ).toBe(soundFailureCodes.empty);
    expect(
      await codeOf(
        port.music({ prompt: described("a".repeat(2001)), seconds: 30 }, ctl)
      )
    ).toBe(soundFailureCodes.tooLong);
    expect(seen).toHaveLength(0);
  });
});

describe("deleting an isolation, read back by a second delete (probe c, SNA4)", () => {
  /** A vendor answering each DELETE in turn, and every call it saw. */
  function forgetterAnswering(...statuses: readonly number[]) {
    const calls: { method: string; path: string }[] = [];
    const answers = [...statuses];
    const forgetter = createElevenlabsSoundForgetter({
      env: { ELEVENLABS_API_KEY: fakeKey },
      fetch: (target, init) => {
        const request = new Request(target, init);
        calls.push({
          method: request.method,
          path: new URL(request.url).pathname,
        });
        const status = answers.shift() ?? 500;
        return Promise.resolve(
          new Response(status === 204 ? null : "{}", { status })
        );
      },
      now: Date.now,
      routeFor: () => ({ model: "unused" }),
    });
    const forget = (): Promise<ForgetOutcome> =>
      forgetter.forget(
        { kind: "isolation", ref: "qIWR7Wh22kAJJiKy2Fu7", place: "default" },
        new AbortController().signal
      );
    return { forget, calls };
  }

  it("is deleted only when the delete answers 2xx and the same delete again answers 404", async () => {
    const gone = forgetterAnswering(204, 404);
    expect(await gone.forget()).toBe("deleted");
    expect(gone.calls).toEqual([
      {
        method: "DELETE",
        path: "/v1/audio-isolation/history/qIWR7Wh22kAJJiKy2Fu7",
      },
      {
        method: "DELETE",
        path: "/v1/audio-isolation/history/qIWR7Wh22kAJJiKy2Fu7",
      },
    ]);
  });

  it("is failed when the second delete still finds it", async () => {
    expect(await forgetterAnswering(204, 204).forget()).toBe("failed");
    expect(await forgetterAnswering(204, 503).forget()).toBe("failed");
  });

  it("a first 404 is absent: tried again while young, cleared once old", async () => {
    const first404 = forgetterAnswering(404);
    const outcome = await first404.forget();
    expect(outcome).toBe("absent");
    expect(first404.calls).toHaveLength(1);
    const limits = {
      settleMs: 60_000,
      absentAfterMs: 30 * 60_000,
      batch: 50,
      retryBaseMs: 10 * 60_000,
      retryMostMs: 4 * 60 * 60_000,
      keepClearedMs: 7 * 24 * 60 * 60_000,
    };
    expect(
      clearingOf(outcome, { ageMs: 2 * 60_000, attempts: 1, now: 0 }, limits)
    ).toEqual({ cleared: false, nextTryAt: limits.retryBaseMs });
    expect(
      clearingOf(outcome, { ageMs: 31 * 60_000, attempts: 1, now: 0 }, limits)
    ).toEqual({ cleared: true, how: "absent" });
  });
});
