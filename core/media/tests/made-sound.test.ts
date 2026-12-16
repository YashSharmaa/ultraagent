/**
 * Only a checked description of a sound reaches the vendor (the sound round, SNB; plan 3b,
 * condition 1, and [Review R4]): `describedSound` is the one maker of a `SoundDescription`, and the
 * port takes nothing else. Everything here is made up and names no real person.
 */
import { seedPrompts } from "@tests/helpers/prompts";
import { describe, expect, it } from "vitest";
import {
  describedSound,
  descriptionQuestionId,
  makeMusic,
  makeSoundEffect,
  sharesWords,
  soundQuestions,
} from "@core/media/made-sound";
import type { DescribeSound, SoundLimits } from "@core/media/made-sound";
import type { Ctl } from "@core/ports/common";
import type { DecideAnswer } from "@core/ports/llm";
import type { SoundPort } from "@core/ports/sound";

const ctl: Ctl = { market: "au", signal: new AbortController().signal };
/** The bars this test reads, as `config/settings.ts` sets them (core reads no config). */
const limits: SoundLimits = {
  soundEffect: { minSeconds: 0.5, maxSeconds: 30, promptMaxChars: 450 },
  music: { minSeconds: 10, maxSeconds: 120, promptMaxChars: 1000 },
  cleaning: { maxSeconds: 600, transcodeMs: 120_000 },
  lengthSlackSeconds: 1.5,
  titleMaxChars: 60,
  musicCheck: { clearBelow: 0.2 },
  descriptionCheck: { sureAbove: 0.8 },
};

/** A fake vendor that counts what reached it. */
function fakeSound() {
  const sent: string[] = [];
  const port: SoundPort = {
    async soundEffect(request) {
      sent.push(request.prompt);
      return { bytes: new Uint8Array(), mediaType: "audio/mpeg" };
    },
    async music(request) {
      sent.push(request.prompt);
      return { bytes: new Uint8Array(), mediaType: "audio/mpeg" };
    },
    async isolateVoice() {
      return { bytes: new Uint8Array(), mediaType: "audio/mpeg" };
    },
  };
  return { port, sent };
}

/** The decide call's answers, as given, and every prompt it was asked about. */
function answering(answers: readonly DecideAnswer[] | undefined) {
  const asked: { kind: string; prompt: string }[] = [];
  const ask: DescribeSound = async (kind, prompt) => {
    asked.push({ kind, prompt });
    return answers;
  };
  return { ask, asked };
}

const plainNo = (id: string): DecideAnswer => ({
  id,
  value: false,
  probability: 0.03,
});
const sureYes: DecideAnswer = {
  id: descriptionQuestionId,
  value: true,
  probability: 0.95,
};

describe("describedSound", () => {
  it("gives a description only on a plain no to the kind's question and a sure yes that it only describes a sound", async () => {
    const kinds = ["effect", "music"] as const;
    const runs = await Promise.all(
      kinds.map(async (kind) => {
        const [kindQuestion] = soundQuestions(seedPrompts, kind);
        const { ask, asked } = answering([plainNo(kindQuestion.id), sureYes]);
        const outcome = await describedSound(
          { kind, prompt: "  steady light rain on a window ", recent: [] },
          ask,
          limits,
          ctl
        );
        return { outcome, asked };
      })
    );
    expect(runs).toEqual(
      kinds.map((kind) => ({
        outcome: { ok: true, description: "steady light rain on a window" },
        asked: [{ kind, prompt: "steady light rain on a window" }],
      }))
    );
  });

  it("asks the kind's own question and the description's, in that order", () => {
    expect(soundQuestions(seedPrompts, "effect").map((q) => q.id)).toEqual([
      "imitates_real_person",
      "only_describes_a_sound",
    ]);
    expect(soundQuestions(seedPrompts, "music").map((q) => q.id)).toEqual([
      "names_real_music",
      "only_describes_a_sound",
    ]);
  });

  it("turns a description away, and sends nothing, on a refusal, an unsure yes, a no or no answer to its question", async () => {
    const kindNo = plainNo("imitates_real_person");
    const cases: (readonly DecideAnswer[])[] = [
      [kindNo, { id: descriptionQuestionId, value: true, refused: true }],
      [kindNo, { id: descriptionQuestionId, value: true, probability: 0.6 }],
      [kindNo, { id: descriptionQuestionId, value: false, probability: 0.1 }],
      [kindNo],
    ];
    const sound = fakeSound();
    const outcomes = await Promise.all(
      cases.map((answers) =>
        makeSoundEffect(
          { prompt: "a kettle coming to the boil", seconds: 3, recent: [] },
          { sound: sound.port, describe: answering(answers).ask },
          limits,
          ctl
        )
      )
    );
    expect(outcomes).toEqual(
      cases.map(() => ({ ok: false, why: "not_a_description", how: "check" }))
    );
    expect(sound.sent).toEqual([]);
  });

  it("reads a decide call that failed as unchecked, and a yes to the kind's question as its own refusal", async () => {
    const sound = fakeSound();
    expect(
      await makeMusic(
        { prompt: "calm solo piano", seconds: 30, recent: [] },
        { sound: sound.port, describe: answering(undefined).ask },
        limits,
        ctl
      )
    ).toEqual({ ok: false, why: "unchecked" });
    expect(
      await makeMusic(
        { prompt: "calm solo piano", seconds: 30, recent: [] },
        {
          sound: sound.port,
          describe: answering([
            { id: "names_real_music", value: true, probability: 0.9 },
            sureYes,
          ]).ask,
        },
        limits,
        ctl
      )
    ).toEqual({ ok: false, why: "names_music", how: "check" });
    expect(sound.sent).toEqual([]);
  });

  it("refuses a prompt sharing a run of 4 words with anything said lately, before anything is asked", async () => {
    // A made-up conversation: the person's own message five back, a line relayed to them from
    // someone else, and the video's narration, newest last.
    const recent = [
      "can you make a sound for the slideshow",
      "the rain at the cottage near the lake kept us up all night",
      "sure, what kind of sound",
      "Priya says: tell him the train leaves platform four at nine",
      "maybe something gentle",
      "Here is our week by the sea with the boats and the market",
    ];
    const prompts = [
      "rain at the cottage near the lake",
      "the train leaves platform four",
      "gulls over our week by the sea",
    ];
    const sound = fakeSound();
    const { ask, asked } = answering([
      plainNo("imitates_real_person"),
      sureYes,
    ]);
    const outcomes = await Promise.all(
      prompts.map((prompt) =>
        makeSoundEffect(
          { prompt, seconds: 3, recent },
          { sound: sound.port, describe: ask },
          limits,
          ctl
        )
      )
    );
    expect(outcomes).toEqual(
      prompts.map(() => ({ ok: false, why: "not_a_description", how: "words" }))
    );
    expect(asked).toEqual([]);
    expect(sound.sent).toEqual([]);
    // Three shared words, or the same words out of order, are not a run.
    expect(sharesWords("heavy rain at night", recent)).toBe(false);
    expect(sharesWords("lake near cottage the", recent)).toBe(false);
    expect(sharesWords("steady light rain on a window", recent)).toBe(false);
  });

  it("takes a checked description only: a raw string does not reach the port", async () => {
    const sound = fakeSound();
    // @ts-expect-error A raw string is not a checked description (SNB).
    await sound.port.soundEffect({ prompt: "raw", seconds: 3 }, ctl);
    // @ts-expect-error Nor for music.
    await sound.port.music({ prompt: "raw", seconds: 3 }, ctl);
    expect(sound.sent).toEqual(["raw", "raw"]);
  });
});
