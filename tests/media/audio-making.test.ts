/**
 * B5's pass lines on a fake ElevenLabs (the files-and-media round, plan section 4; decisions MNS1
 * to MNS6), through the real adapters and the core's own functions:
 *
 * - 9,000 characters go as one Flash request;
 * - the MP3's ID3 title ends "(AI voice)" and the caption says AI;
 * - text over 40,000 characters is refused with an offer to split, and each part then goes alone;
 * - a sound effect is 30 s or less, asked and as it came back;
 * - a music prompt that names an artist or a song is refused, and nothing is sent;
 * - cleaning a recording over 10 minutes is refused before a byte of it leaves (real FFmpeg).
 *
 * The sound round (SNB): every sound's description passes `describedSound` with both questions in
 * one decide call, so a prompt about a person never reaches the vendor; and a narration takes a
 * soft bed under it only when asked, mixed in the code machine.
 */
import { conversationParts } from "@tests/helpers/registered-text";
import { seedPrompts } from "@tests/helpers/prompts";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createLocalMediaPort } from "@adapters/media/local-media/port";
import { createElevenlabsSoundPort } from "@adapters/sound/elevenlabs/port";
import { createElevenlabsVoicePort } from "@adapters/voice/elevenlabs/port";
import { audioMaking } from "@config/settings";
import { readMp3Label } from "@core/media/ai-audio-label";
import {
  bedCommand,
  bedNote,
  cleanRecording,
  makeMusic,
  makeSoundEffect,
  musicVerdict,
  narrationWithBed,
  voiceVerdict,
} from "@core/media/made-sound";
import type { DescribeSound, SoundLimits } from "@core/media/made-sound";
import type { VideoMachine } from "@core/media/made-video";
import {
  audioDelivery,
  makeNarration,
  narrationParts,
} from "@core/media/narration";
import type { NarrationLimits } from "@core/media/narration";
import { PortError } from "@core/ports/common";
import type { Ctl } from "@core/ports/common";
import type {
  DecideAnswer,
  DecideRequest,
  DecideResult,
} from "@core/ports/llm";
import { describeWith } from "@agent/lib/media/sound-checks";
import {
  fakeElevenlabsAudio,
  silentMp3,
} from "@tests/helpers/fake-elevenlabs-audio";
import type { FakeAudioOptions } from "@tests/helpers/fake-elevenlabs-audio";

const fakeKey = ["fake", "x".repeat(24)].join("_");
const ownVoice = "deployvoice0001";
const stockVoice = "stockvoice0002";
const ctl: Ctl = { market: "au", signal: new AbortController().signal };

const narrationLimits: NarrationLimits = {
  ...audioMaking.narration,
  voices: [{ label: "calm", id: stockVoice, about: "A calm, low voice" }],
};
const soundLimits: SoundLimits = {
  ...audioMaking,
  titleMaxChars: audioMaking.narration.titleMaxChars,
};

function ports(options: FakeAudioOptions = {}) {
  const fake = fakeElevenlabsAudio(options);
  const deps = {
    env: {
      ELEVENLABS_API_KEY: fakeKey,
      ELEVENLABS_VOICE_ID: ownVoice,
      // The default on its own list, so this holds before and after the voice fails closed (SNC).
      ELEVENLABS_STOCK_VOICES: `${ownVoice},${stockVoice}`,
    },
    fetch: fake.fetch,
    now: Date.now,
    routeFor: () => ({ model: "unused" }),
  };
  return {
    voice: createElevenlabsVoicePort(deps),
    sound: createElevenlabsSoundPort(deps),
    seen: fake.seen,
  };
}

/** Plain sentences, nobody's words, to the length asked. */
function sentences(chars: number) {
  const one = "The river ran quietly past the old mill at dawn. ";
  return one.repeat(Math.ceil(chars / one.length)).slice(0, chars);
}

describe("narration", () => {
  it("9,000 characters go as one Flash request, as an MP3", async () => {
    const { voice, seen } = ports();
    const text = sentences(9000);
    const outcome = await makeNarration(
      { text, style: "fast" },
      voice,
      narrationLimits,
      ctl
    );
    expect(outcome.ok).toBe(true);
    expect(seen).toHaveLength(1);
    expect(seen[0]?.url.pathname).toBe(`/v1/text-to-speech/${ownVoice}`);
    expect(seen[0]?.url.searchParams.get("output_format")).toBe(
      "mp3_44100_128"
    );
    expect(seen[0]?.json?.model_id).toBe("eleven_flash_v2_5");
    expect(seen[0]?.json?.text).toBe(text.trim());
  });

  it("the MP3's ID3 title ends (AI voice), and the caption and the track say AI", async () => {
    const { voice } = ports();
    const outcome = await makeNarration(
      { text: sentences(600), title: "Bedtime story", style: "fast" },
      voice,
      narrationLimits,
      ctl
    );
    if (!outcome.ok) throw new Error(outcome.why);
    const label = readMp3Label(outcome.made.file.bytes);
    expect(label?.title).toBe("Bedtime story (AI voice)");
    expect(label?.title?.endsWith("(AI voice)")).toBe(true);
    expect(label?.comment).toBe("Made with AI");
    expect(label?.aiGenerated).toBe(true);
    expect(outcome.made.caption).toMatch(/AI voice/u);
    const delivery = audioDelivery(outcome.made);
    expect(delivery).toMatchObject({
      as: "audio",
      title: "Bedtime story (AI voice)",
      performer: "AI voice",
    });
    // 600 characters at 15 a second, read from the frames themselves.
    expect(delivery.durationSeconds).toBe(40);
  });

  it("text over 40,000 characters is refused with an offer to split, and nothing is sent", async () => {
    const { voice, seen } = ports();
    const text = sentences(90_000);
    const outcome = await makeNarration(
      { text, style: "fast" },
      voice,
      narrationLimits,
      ctl
    );
    expect(outcome).toEqual({
      ok: false,
      why: "too_long",
      parts: 3,
      maxChars: 40_000,
    });
    expect(seen).toHaveLength(0);
    // Each part then goes as its own one request, inside the limit, ending at a sentence.
    const second = await makeNarration(
      { text, style: "fast", part: 2 },
      voice,
      narrationLimits,
      ctl
    );
    if (!second.ok) throw new Error(second.why);
    expect(seen).toHaveLength(1);
    const sent = JSON.stringify(seen[0]?.json?.text ?? "").slice(1, -1);
    expect(sent.length).toBeLessThanOrEqual(40_000);
    expect(sent.endsWith("dawn.")).toBe(true);
    expect(readMp3Label(second.made.file.bytes)?.title).toBe(
      "Narration, part 2 of 3 (AI voice)"
    );
    expect(
      await makeNarration(
        { text, style: "fast", part: 4 },
        voice,
        narrationLimits,
        ctl
      )
    ).toEqual({ ok: false, why: "no_such_part", parts: 3 });
  });

  it("splits into parts that hold every word once, in order, cutting no word", () => {
    const text = `${sentences(10_000)}${"x".repeat(50)} end.`;
    const parts = narrationParts(text, 3000);
    expect(parts.every((part) => part.length <= 3000)).toBe(true);
    expect(parts.join(" ").replaceAll(/\s+/gu, " ")).toBe(
      text.replaceAll(/\s+/gu, " ").trim()
    );
    // One unbroken run longer than a part is cut, since nothing else can be.
    expect(
      narrationParts("y".repeat(7000), 3000).map((part) => part.length)
    ).toEqual([3000, 3000, 1000]);
  });

  it("an acted-out reading holds to its own, smaller limit", async () => {
    const { voice, seen } = ports();
    const outcome = await makeNarration(
      { text: sentences(3500), style: "expressive" },
      voice,
      narrationLimits,
      ctl
    );
    expect(outcome).toMatchObject({
      ok: false,
      why: "too_long",
      parts: 2,
      maxChars: 3000,
    });
    expect(seen).toHaveLength(0);
  });

  it("a voice is a label from the list, so no other voice, cloned or anyone's, can be asked for", async () => {
    const { voice, seen } = ports();
    const listed = await makeNarration(
      { text: "Hello there.", voice: "Calm", style: "fast" },
      voice,
      narrationLimits,
      ctl
    );
    expect(listed.ok).toBe(true);
    expect(seen[0]?.url.pathname).toBe(`/v1/text-to-speech/${stockVoice}`);
    const refused = await Promise.all(
      ["Morgan Freeman", "my voice", stockVoice, "calm2"].map((asked) =>
        makeNarration(
          { text: "Hello there.", voice: asked, style: "fast" },
          voice,
          narrationLimits,
          ctl
        )
      )
    );
    expect(refused).toEqual(
      Array.from({ length: 4 }, () => ({
        ok: false,
        why: "voice_not_listed",
        labels: ["calm"],
      }))
    );
    expect(seen).toHaveLength(1);
  });

  it("even a listed label is refused by the adapter when its voice is not on the deployment's list", async () => {
    const { voice } = ports();
    const outcome = makeNarration(
      { text: "Hello there.", voice: "rogue", style: "fast" },
      voice,
      {
        ...narrationLimits,
        voices: [{ label: "rogue", id: "clonedvoice99", about: "" }],
      },
      ctl
    );
    await expect(outcome).rejects.toSatisfy(
      (cause: unknown) =>
        cause instanceof PortError && cause.code === "voice.not_allowed"
    );
  });

  it("an answer that is not an MP3 is never sent on as one", async () => {
    const { voice } = ports({
      override: () =>
        new Response('{"detail":"quota"}', {
          headers: { "content-type": "audio/mpeg" },
        }),
    });
    expect(
      await makeNarration(
        { text: "Hello there.", style: "fast" },
        voice,
        narrationLimits,
        ctl
      )
    ).toEqual({ ok: false, why: "not_mp3" });
  });
});

/** A plain, sure no to the real-person question (MY2). */
const noPerson = () =>
  Promise.resolve<DecideAnswer>({
    id: "imitates_real_person",
    value: false,
    probability: 0.02,
  });

/** A sure yes that a prompt only describes a sound (SNB). */
const onlyASound: DecideAnswer = {
  id: "only_describes_a_sound",
  value: true,
  probability: 0.97,
};

/**
 * The one decide call, from a check of the kind's question alone: its answer, with a sure yes that
 * the prompt only describes a sound; no answer stays no answer.
 */
function both(
  check: (prompt: string) => Promise<DecideAnswer | undefined>
): DescribeSound {
  return async (_kind, prompt) => {
    const answer = await check(prompt);
    return answer === undefined ? undefined : [answer, onlyASound];
  };
}

describe("sound effects", () => {
  it("are never a real person's voice: an imitation is refused by its words or the check, and nothing is sent (MY2)", async () => {
    const { sound, seen } = ports();
    const asked: string[] = [];
    const yes = (prompt: string) => {
      asked.push(prompt);
      return Promise.resolve<DecideAnswer>({
        id: "imitates_real_person",
        value: true,
        probability: 0.97,
      });
    };
    const imitations = [
      "a deep voice that sounds like a famous actor saying hello",
      "an impression of a president laughing",
      "a newsreader in the voice of a real anchor",
    ];
    const refused = await Promise.all(
      imitations.map((prompt) =>
        makeSoundEffect(
          { prompt, seconds: 5, recent: [] },
          { sound, describe: both(yes) },
          soundLimits,
          ctl
        )
      )
    );
    for (const outcome of refused) {
      expect(outcome).toMatchObject({
        ok: false,
        why: "imitates_person",
        how: "pattern",
      });
    }
    // The words alone never let one through: a named person needs the check's plain no.
    expect(
      await makeSoundEffect(
        {
          prompt: "a famous singer humming happy birthday",
          seconds: 5,
          recent: [],
        },
        { sound, describe: both(yes) },
        soundLimits,
        ctl
      )
    ).toMatchObject({ ok: false, why: "imitates_person", how: "check" });
    expect(
      await makeSoundEffect(
        { prompt: "a crowd cheering", seconds: 5, recent: [] },
        { sound, describe: both(() => Promise.resolve(undefined)) },
        soundLimits,
        ctl
      )
    ).toEqual({ ok: false, why: "unchecked" });
    expect(
      voiceVerdict(
        "rain on a tin roof",
        { id: "x", value: false, probability: 0.35 },
        soundLimits.musicCheck.clearBelow
      )
    ).toMatchObject({ ok: false, why: "imitates_person" });
    expect(asked).toEqual(["a famous singer humming happy birthday"]);
    expect(seen).toHaveLength(0);
  });

  it("are 30 s or less: a longer one is refused before it is asked for", async () => {
    const { sound, seen } = ports();
    expect(
      await makeSoundEffect(
        { prompt: "thunder rolling", seconds: 31, recent: [] },
        { sound, describe: both(noPerson) },
        soundLimits,
        ctl
      )
    ).toEqual({ ok: false, why: "too_long", maxSeconds: 30 });
    expect(seen).toHaveLength(0);
    const made = await makeSoundEffect(
      { prompt: "thunder rolling", seconds: 30, recent: [] },
      { sound, describe: both(noPerson) },
      soundLimits,
      ctl
    );
    if (!made.ok) throw new Error(made.why);
    expect(seen[0]?.json?.duration_seconds).toBe(30);
    expect(made.made.durationSeconds).toBeLessThanOrEqual(30);
    expect(readMp3Label(made.made.file.bytes)?.title).toBe(
      "thunder rolling (AI sound effect)"
    );
  });

  it("one that comes back longer than asked is not sent", async () => {
    const { sound } = ports({
      override: (call) =>
        call.url.pathname === "/v1/sound-generation"
          ? new Response(Buffer.from(silentMp3(45)), {
              headers: { "content-type": "audio/mpeg" },
            })
          : undefined,
    });
    const outcome = await makeSoundEffect(
      { prompt: "rain", seconds: 5, recent: [] },
      { sound, describe: both(noPerson) },
      soundLimits,
      ctl
    );
    expect(outcome).toMatchObject({ ok: false, why: "ran_long" });
  });
});

describe("music", () => {
  const plainNo: DecideAnswer = {
    id: "names_real_music",
    value: false,
    probability: 0.03,
  };

  it("a prompt that names an artist or a song is refused, and nothing is sent", async () => {
    const { sound, seen } = ports();
    const asked: string[] = [];
    const check = (prompt: string) => {
      asked.push(prompt);
      // The quick check, as Jev answers it, for a prompt with no pattern in it.
      return Promise.resolve<DecideAnswer>({
        id: "names_real_music",
        value: true,
        probability: 0.97,
      });
    };
    // Caught by the pre-filter: never even asked about.
    const caught = await Promise.all(
      [
        "something in the style of Coldplay",
        "a track that sounds like Daft Punk",
        'an instrumental cover of "Bohemian Rhapsody"',
        "upbeat pop by Taylor Swift",
        "a song with lyrics about summer",
      ].map((prompt) =>
        makeMusic(
          { prompt, seconds: 30, recent: [] },
          { sound, describe: both(check) },
          soundLimits,
          ctl
        )
      )
    );
    expect(caught).toEqual(
      Array.from({ length: 5 }, () => ({
        ok: false,
        why: "names_music",
        how: "pattern",
      }))
    );
    expect(asked).toHaveLength(0);
    // No pattern, but the check says it names one.
    expect(
      await makeMusic(
        { prompt: "the Blinding Lights synth riff", seconds: 30, recent: [] },
        { sound, describe: both(check) },
        soundLimits,
        ctl
      )
    ).toEqual({ ok: false, why: "names_music", how: "check" });
    expect(asked).toEqual(["the Blinding Lights synth riff"]);
    expect(seen).toHaveLength(0);
  });

  it("fails closed: no answer, a refusal or an unsure no turns it away", () => {
    const prompt = "calm piano";
    expect(musicVerdict(prompt, undefined, 0.2)).toEqual({
      ok: false,
      why: "unchecked",
    });
    expect(
      musicVerdict(prompt, { id: "x", value: false, refused: true }, 0.2)
    ).toEqual({
      ok: false,
      why: "unchecked",
    });
    expect(
      musicVerdict(prompt, { id: "x", value: false, probability: 0.35 }, 0.2)
    ).toMatchObject({
      ok: false,
      why: "names_music",
    });
    expect(musicVerdict(prompt, plainNo, 0.2)).toEqual({ ok: true });
  });

  it("a plain request is made instrumental, labelled, and held to 2 minutes", async () => {
    const { sound, seen } = ports();
    const check = () => Promise.resolve<DecideAnswer>(plainNo);
    expect(
      await makeMusic(
        { prompt: "calm lo-fi piano", seconds: 121, recent: [] },
        { sound, describe: both(check) },
        soundLimits,
        ctl
      )
    ).toEqual({ ok: false, why: "too_long", maxSeconds: 120 });
    const made = await makeMusic(
      { prompt: "calm lo-fi piano", seconds: 30, recent: [] },
      { sound, describe: both(check) },
      soundLimits,
      ctl
    );
    if (!made.ok) throw new Error(made.why);
    expect(seen).toHaveLength(1);
    expect(seen[0]?.json?.force_instrumental).toBe(true);
    expect(readMp3Label(made.made.file.bytes)?.title).toBe(
      "calm lo-fi piano (AI music)"
    );
  });
});

/** A fake model for the quick questions: records every decide call, answers from `answer`. */
function fakeDecider(
  answer: (question: string, prompt: string) => DecideAnswer
) {
  const calls: DecideRequest[] = [];
  const llm = {
    async decide(request: DecideRequest): Promise<DecideResult> {
      calls.push(request);
      const [block] = conversationParts(request.input.slice(0, 1));
      const prompt = block?.type === "text" ? block.text : "";
      return {
        answers: request.questions.map((question) =>
          answer(question.id, prompt)
        ),
        usage: { inputTokens: 1, cachedInputTokens: 0, outputTokens: 1 },
      };
    },
  };
  return { llm, calls };
}

describe("only a checked description reaches the vendor (SNB)", () => {
  it("make_sound asks both questions in one decide call, and turns away a prompt about a person's place with no vendor call", async () => {
    const { sound, seen } = ports();
    // As the model would answer: a plain no to the voice question, and the place in Pune is a
    // particular person's life, so not only a description of a sound.
    const { llm, calls } = fakeDecider((question, prompt) =>
      question === "only_describes_a_sound"
        ? {
            id: question,
            value: !/Meera|Pune/u.test(prompt),
            probability: /Meera|Pune/u.test(prompt) ? 0.04 : 0.96,
          }
        : { id: question, value: false, probability: 0.02 }
    );
    const ask = describeWith(llm, "telegram", () =>
      Promise.resolve(seedPrompts)
    );
    const refused = await makeSoundEffect(
      { prompt: "rain at Meera's flat in Pune", seconds: 5, recent: [] },
      { sound, describe: ask },
      soundLimits,
      ctl
    );
    expect(refused).toEqual({
      ok: false,
      why: "not_a_description",
      how: "check",
    });
    expect(seen).toHaveLength(0);
    expect(calls).toHaveLength(1);
    const ids = ["imitates_real_person", "only_describes_a_sound"];
    expect(calls[0]?.questions.map((q) => q.id)).toEqual(ids);
    expect(calls[0]?.oneJudgment?.map((q) => q.id)).toEqual(ids);
    // A plain description goes, in one call too.
    const made = await makeSoundEffect(
      { prompt: "steady light rain on a window", seconds: 5, recent: [] },
      { sound, describe: ask },
      soundLimits,
      ctl
    );
    expect(made.ok).toBe(true);
    expect(calls).toHaveLength(2);
    expect(seen).toHaveLength(1);
    expect(seen[0]?.json?.text).toBe("steady light rain on a window");
  });

  // The verifier (SNY2): the check runs under a limit, and an answer that comes after it is no
  // answer, so nothing is sent on it; and a check that never answers does not hold the turn.
  it("takes an answer that comes after the limit as no answer, and does not wait on one that never comes", async () => {
    const sure: DecideResult = {
      answers: [
        { id: "imitates_real_person", value: false, probability: 0.01 },
        { id: "only_describes_a_sound", value: true, probability: 0.99 },
      ],
      usage: { inputTokens: 1, cachedInputTokens: 0, outputTokens: 1 },
    };
    const stop = new AbortController();
    let answer: ((result: DecideResult) => void) | undefined;
    // A model that does not stop when asked to, and answers yes once the limit has passed.
    const late = {
      decide: () =>
        new Promise<DecideResult>((resolve) => {
          answer = resolve;
        }),
    };
    const asked = describeWith(late, "telegram", () =>
      Promise.resolve(seedPrompts)
    )("effect", "steady light rain on a window", {
      ...ctl,
      signal: stop.signal,
    });
    stop.abort();
    answer?.(sure);
    expect(await asked).toBeUndefined();

    const { sound, seen } = ports();
    const never = { decide: () => new Promise<DecideResult>(() => undefined) };
    const gone = new AbortController();
    const made = makeSoundEffect(
      { prompt: "steady light rain on a window", seconds: 5, recent: [] },
      {
        sound,
        describe: describeWith(never, "telegram", () =>
          Promise.resolve(seedPrompts)
        ),
      },
      soundLimits,
      { ...ctl, signal: gone.signal }
    );
    gone.abort();
    expect(await made).toEqual({ ok: false, why: "unchecked" });
    expect(seen).toHaveLength(0);
  });
});

/** A fake code machine that records each command and mixes a bed by handing back a track. */
function fakeMachine(mixedSeconds: number) {
  const commands: string[] = [];
  const written = new Map<string, Uint8Array>();
  let opened = 0;
  let closed = 0;
  const machine: VideoMachine = {
    async write(files) {
      for (const file of files) written.set(file.path, file.bytes);
    },
    async exec(command) {
      commands.push(command);
      written.set(
        "/workspace/made-audio/out/narration.mp3",
        silentMp3(mixedSeconds)
      );
      return 0;
    },
    async read(path) {
      return written.get(path);
    },
  };
  return {
    open: async () => {
      opened += 1;
      return {
        machine,
        close: async () => {
          closed += 1;
        },
      };
    },
    commands,
    written,
    counts: () => ({ opened, closed }),
  };
}

describe("a soft bed under a narration ([Review R6])", () => {
  const bedLimits = {
    ...audioMaking,
    promptMaxChars: 200,
  };
  const plainMusic: DescribeSound = async () => [
    { id: "names_real_music", value: false, probability: 0.02 },
    onlyASound,
  ];

  async function narration(chars: number) {
    const { voice } = ports();
    const made = await makeNarration(
      { text: sentences(chars), style: "fast" },
      voice,
      narrationLimits,
      ctl
    );
    if (!made.ok) throw new Error(made.why);
    return made.made;
  }

  it("on a 40 s narration, makes music once for 40 s after the check, and mixes it once in the machine", async () => {
    const spoken = await narration(600);
    expect(spoken.durationSeconds).toBeCloseTo(40, 1);
    const { sound, seen } = ports();
    const box = fakeMachine(40);
    const asked: string[] = [];
    const bedded = await narrationWithBed(
      {
        narration: spoken,
        words: "A made-up narration.",
        music: "soft solo piano, calm",
        recent: [],
      },
      {
        sound,
        describe: async (kind, prompt, call) => {
          asked.push(`${kind}: ${prompt}`);
          return plainMusic(kind, prompt, call);
        },
        machine: box.open,
      },
      bedLimits,
      ctl
    );
    expect(bedded.bed).toBe("made");
    expect(asked).toEqual(["music: soft solo piano, calm"]);
    expect(seen).toHaveLength(1);
    expect(seen[0]?.url.pathname).toBe("/v1/music");
    expect(seen[0]?.json?.music_length_ms).toBe(40_000);
    expect(box.commands).toEqual([bedCommand]);
    expect(box.counts()).toEqual({ opened: 1, closed: 1 });
    // Still labelled as an AI narration, now with the bed under it.
    expect(readMp3Label(bedded.made.file.bytes)?.title).toBe(spoken.title);
    expect(bedNote(bedded, 120)).toBe("");
    // Named for the music the vendor keeps, so a forget can say so (SNY4).
    expect(bedded.made.file.name).toBe("narration-with-music.mp3");
    expect(spoken.file.name).toBe("narration.mp3");
  });

  it("without music, calls neither the music port nor the machine", async () => {
    const spoken = await narration(600);
    const { sound, seen } = ports();
    const box = fakeMachine(40);
    const bedded = await narrationWithBed(
      { narration: spoken, words: "A made-up narration.", recent: [] },
      { sound, describe: plainMusic, machine: box.open },
      bedLimits,
      ctl
    );
    expect(bedded).toEqual({ made: spoken, bed: "none" });
    expect(seen).toHaveLength(0);
    expect(box.counts()).toEqual({ opened: 0, closed: 0 });
  });

  it("on a 150 s narration, makes no music, keeps the narration, and says the bed fits 2 minutes", async () => {
    const spoken = await narration(2250);
    expect(spoken.durationSeconds).toBeCloseTo(150, 1);
    const { sound, seen } = ports();
    const box = fakeMachine(150);
    const bedded = await narrationWithBed(
      {
        narration: spoken,
        words: "A made-up narration.",
        music: "soft solo piano, calm",
        recent: [],
      },
      { sound, describe: plainMusic, machine: box.open },
      bedLimits,
      ctl
    );
    expect(bedded).toEqual({ made: spoken, bed: "too_long" });
    expect(seen).toHaveLength(0);
    expect(box.counts().opened).toBe(0);
    expect(bedNote(bedded, audioMaking.narrationBed.maxSeconds)).toMatch(
      /up to 2 minutes/u
    );
  });
});

describe("a narration's own words never go as its bed's description (SNY3)", () => {
  it("turns away music that repeats a run of the narration's words, with no check and no vendor call", async () => {
    const { voice, sound, seen } = ports();
    const words =
      "Here is a quiet look back at a slow weekend by the sea, with tea and a book.";
    const spoken = await makeNarration(
      { text: words, style: "fast" },
      voice,
      narrationLimits,
      ctl
    );
    if (!spoken.ok) throw new Error(spoken.why);
    let checks = 0;
    const box = fakeMachine(5);
    const bedded = await narrationWithBed(
      {
        narration: spoken.made,
        words,
        music: "soft piano for a slow weekend by the sea",
        recent: [],
      },
      {
        sound,
        describe: async () => {
          checks += 1;
          return [
            { id: "names_real_music", value: false, probability: 0.02 },
            onlyASound,
          ];
        },
        machine: box.open,
      },
      { ...audioMaking, promptMaxChars: 200 },
      ctl
    );
    expect(bedded).toEqual({
      made: spoken.made,
      bed: "left_out",
      refused: { ok: false, why: "not_a_description", how: "words" },
    });
    expect(checks).toBe(0);
    expect(
      seen.filter((call) => call.url.pathname === "/v1/music")
    ).toHaveLength(0);
    expect(box.counts().opened).toBe(0);
  });
});

describe("cleaning a recording (real FFmpeg)", () => {
  const folder = mkdtempSync(join(tmpdir(), "b5-clean-"));
  const media = createLocalMediaPort({
    // The host's own search path, where FFmpeg is, as the adapter's own tests pass it.
    // oxlint-disable-next-line eslint/no-restricted-properties, turbo/no-undeclared-env-vars -- What compose would hand this adapter on a real host.
    env: { PATH: process.env.PATH },
    fetch: () => Promise.reject(new Error("No network here.")),
    now: Date.now,
    routeFor: () => ({ model: "unused" }),
  });

  /** A tone, drawn here: nobody's voice. */
  function tone(name: string, seconds: number) {
    const path = join(folder, name);
    const made = spawnSync("ffmpeg", [
      "-hide_banner",
      "-loglevel",
      "error",
      "-y",
      "-f",
      "lavfi",
      "-i",
      `sine=frequency=300:sample_rate=8000:duration=${String(seconds)}`,
      "-ac",
      "1",
      "-c:a",
      "libmp3lame",
      "-b:a",
      "8k",
      path,
    ]);
    if (made.status !== 0) throw new Error("ffmpeg could not draw the tone.");
    return new Uint8Array(readFileSync(path));
  }

  it("a recording over 10 minutes is refused before a byte of it leaves", async () => {
    const { sound, seen } = ports();
    const outcome = await cleanRecording(
      { bytes: tone("long.mp3", 630), container: "mp3", name: "lecture.mp3" },
      { media, sound },
      soundLimits,
      ctl
    );
    expect(outcome).toEqual({ ok: false, why: "too_long", maxSeconds: 600 });
    expect(seen).toHaveLength(0);
  }, 60_000);

  it("a short one is converted on our host, cleaned once, and labelled as cleaned", async () => {
    const { sound, seen } = ports({ cleanedSeconds: 20 });
    const outcome = await cleanRecording(
      {
        bytes: tone("short.mp3", 20),
        container: "mp3",
        name: "voice memo.mp3",
      },
      { media, sound },
      soundLimits,
      ctl
    );
    if (!outcome.ok) throw new Error(outcome.why);
    expect(seen).toHaveLength(1);
    const sent = seen[0]?.form?.get("audio");
    if (!(sent instanceof Blob)) throw new Error("No recording was sent.");
    expect(sent.type).toBe("audio/mp4");
    expect(readMp3Label(outcome.made.file.bytes)).toEqual({
      title: "voice memo (cleaned up by AI)",
      comment: "Cleaned up with AI",
      aiGenerated: true,
    });
  }, 60_000);
});
