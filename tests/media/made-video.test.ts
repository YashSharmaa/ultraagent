/**
 * `makeSlideshowVideo` (the files-and-media round, B6; decisions MMV1 to MMV3) with a fake voice, a
 * fake machine and a fake look: the narration is read once by a listed voice, its own word times
 * become the captions the machine burns in, every path in the machine's commands is ours, and
 * nothing is handed back unless the stills were looked at and passed.
 */
import { describe, expect, it } from "vitest";
import { audioMaking, madeVideo } from "@config/settings";
import type {
  MadeVideoLimits,
  StillsLook,
  VideoMachine,
} from "@core/media/made-video";
import {
  lookInBatches,
  makeSlideshowVideo,
  slideshowCommands,
  soundNote,
} from "@core/media/made-video";
import { readFileSync } from "node:fs";
import { mediaLimits } from "@core/media/limits";
import type { DescribeSound } from "@core/media/made-sound";
import { PortUnsupportedError } from "@core/ports/common";
import type { Ctl } from "@core/ports/common";
import type { SoundPort } from "@core/ports/sound";
import type {
  SpeakRequest,
  TranscribeRequest,
  Transcript,
} from "@core/ports/voice";
import { silentMp3 } from "@tests/helpers/fake-elevenlabs-audio";

const ctl: Ctl = { market: "au", signal: new AbortController().signal };
const limits: MadeVideoLimits = {
  ...madeVideo,
  narration: {
    maxChars: { fast: 40_000, expressive: 3_000 },
    titleMaxChars: 60,
    voices: [{ label: "Calm", id: "stock-calm", about: "calm" }],
  },
  check: audioMaking,
};
const words = "Here is our week by the sea with the boats and the market"
  .split(" ")
  .map((text, at) => ({
    text,
    startMs: 300 + at * 600,
    endMs: 300 + at * 600 + 450,
  }));

function fakes(
  options: {
    seconds?: number;
    transcribe?: (request: TranscribeRequest) => Promise<Transcript>;
    look?: StillsLook;
    exit?: number;
    /** What the machine's `made.json` says beside the outcome. */
    made?: { readonly left_out?: readonly string[] };
  } = {}
) {
  const spoken: SpeakRequest[] = [];
  const written = new Map<string, Uint8Array>();
  const commands: string[] = [];
  const looked: number[] = [];
  const voice = {
    async speak(request: SpeakRequest) {
      spoken.push(request);
      return {
        bytes: silentMp3(options.seconds ?? 8),
        container: "mp3" as const,
        mediaType: "audio/mpeg",
      };
    },
    transcribe:
      options.transcribe ??
      (async () => ({ text: words.map((w) => w.text).join(" "), words })),
  };
  const machine: VideoMachine = {
    async write(files) {
      for (const file of files) written.set(file.path, file.bytes);
    },
    async exec(command) {
      commands.push(command);
      if (command.startsWith("sandbox-media slideshow")) {
        written.set(
          "/workspace/made-video/out/video.mp4",
          new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112])
        );
        written.set(
          "/workspace/made-video/out/made.json",
          new TextEncoder().encode(
            JSON.stringify({ outcome: "ok", seconds: 8.02, ...options.made })
          )
        );
      } else {
        const frames = [1, 2, 3, 4, 5, 6].map(
          (n) =>
            `/workspace/made-video/out/stills/frame-00${String(n)}-${String(n)}s.jpg`
        );
        for (const frame of frames)
          written.set(frame, new Uint8Array([255, 216, 255]));
        written.set(
          "/workspace/made-video/out/stills.json",
          new TextEncoder().encode(
            JSON.stringify({ frames: [...frames, "/etc/passwd"] })
          )
        );
      }
      return options.exit ?? 0;
    },
    async read(path) {
      return written.get(path);
    },
  };
  const look: StillsLook =
    options.look ??
    (async (stills) => {
      looked.push(stills.length);
      return { ok: true };
    });
  return { voice, machine, look, spoken, written, commands, looked };
}

const photos = [new Uint8Array([1]), new Uint8Array([2]), new Uint8Array([3])];

describe("a made video", () => {
  it("reads the narration once, captions it from its own word times, and looks before handing it back", async () => {
    const f = fakes();
    const outcome = await makeSlideshowVideo(
      {
        photos,
        narration: "Here is our week by the sea.",
        voice: "Calm",
        style: "fast",
      },
      f,
      limits,
      ctl
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(f.spoken).toHaveLength(1);
    expect(f.spoken[0]).toMatchObject({
      voice: "stock-calm",
      format: "mp3",
      length: "narration",
    });
    const srt = new TextDecoder().decode(
      f.written.get("/workspace/made-video/captions.srt")
    );
    expect(srt).toMatch(/^1\n00:00:00,300 --> /u);
    expect(srt).toContain("Here is our week");
    expect(f.commands[0]).toContain(
      "--captions /workspace/made-video/captions.srt"
    );
    expect(f.looked).toEqual([6]);
    expect(outcome.made.captioned).toBe(true);
    expect(outcome.made.caption).toMatch(/^Made with AI/u);
    expect(outcome.made.file.mediaType).toBe("video/mp4");
  });

  it("puts only our own paths in the machine's commands, whatever the photos were called", () => {
    const { make, stills } = slideshowCommands({
      photos: 3,
      captions: true,
      size: "1080x1920",
      every: 1.33,
      stills: 6,
    });
    for (const word of `${make} ${stills}`.split(" ")) {
      expect(word).toMatch(
        /^(sandbox-media|slideshow|frames|--[a-z]+|>|\d+(\.\d+)?|1080x1920|\/workspace\/made-video\/[a-z0-9/._-]+)$/u
      );
    }
    expect(() =>
      slideshowCommands({
        photos: 1,
        captions: false,
        size: "1080x1920; rm -rf /",
        every: 1,
        stills: 6,
      })
    ).toThrow("size is WIDTHxHEIGHT");
  });

  it("sends nothing when the look finds something wrong, or cannot look", async () => {
    const f = fakes({
      look: async () => ({ ok: false, problem: "a black frame" }),
    });
    const outcome = await makeSlideshowVideo(
      { photos, narration: "Hello.", style: "fast" },
      f,
      limits,
      ctl
    );
    expect(outcome).toEqual({
      ok: false,
      why: "looks_wrong",
      problem: "a black frame",
    });
  });

  it("reads stills only from its own folder", async () => {
    const f = fakes({
      look: async (stills) => {
        expect(stills).toHaveLength(6);
        return { ok: true };
      },
    });
    expect(
      (
        await makeSlideshowVideo(
          { photos, narration: "Hello.", style: "fast" },
          f,
          limits,
          ctl
        )
      ).ok
    ).toBe(true);
  });

  it("refuses a narration past the cap before the machine is opened", async () => {
    const f = fakes({ seconds: 75 });
    const outcome = await makeSlideshowVideo(
      { photos, narration: "A long one.", style: "fast" },
      f,
      limits,
      ctl
    );
    expect(outcome).toMatchObject({ ok: false, why: "too_long" });
    expect(f.commands).toEqual([]);
  });

  it("makes it without captions where no transcriber here gives times, and says so", async () => {
    const f = fakes({
      transcribe: async () => {
        throw new PortUnsupportedError("voice", "no times");
      },
    });
    const outcome = await makeSlideshowVideo(
      { photos, narration: "Hello.", style: "fast" },
      f,
      limits,
      ctl
    );
    expect(outcome.ok && outcome.made.captioned).toBe(false);
    expect(f.commands[0]).not.toContain("--captions");
  });

  it("refuses a voice not on the list, too many photos, and none", async () => {
    expect(
      await makeSlideshowVideo(
        { photos, narration: "Hi.", voice: "Someone famous", style: "fast" },
        fakes(),
        limits,
        ctl
      )
    ).toMatchObject({ ok: false, why: "voice_not_listed" });
    expect(
      await makeSlideshowVideo(
        {
          photos: Array.from({ length: 13 }, () => new Uint8Array([1])),
          narration: "Hi.",
          style: "fast",
        },
        fakes(),
        limits,
        ctl
      )
    ).toEqual({ ok: false, why: "too_many_photos" });
    expect(
      await makeSlideshowVideo(
        { photos: [], narration: "Hi.", style: "fast" },
        fakes(),
        limits,
        ctl
      )
    ).toEqual({ ok: false, why: "no_photos" });
  });

  it("says the machine failed when the slideshow does not come back", async () => {
    expect(
      await makeSlideshowVideo(
        { photos, narration: "Hi.", style: "fast" },
        fakes({ exit: 1 }),
        limits,
        ctl
      )
    ).toEqual({ ok: false, why: "machine_failed" });
  });
});

/** The check as Jev answers a plain description: a no to the kind's question, a sure yes. */
const plainDescription: DescribeSound = async (kind) => [
  {
    id: kind === "effect" ? "imitates_real_person" : "names_real_music",
    value: false,
    probability: 0.02,
  },
  { id: "only_describes_a_sound", value: true, probability: 0.97 },
];

/** A fake sound vendor that counts what reached it, and a check that passes every description. */
function soundFakes(options: { musicThrows?: boolean } = {}) {
  const music: { prompt: string; seconds: number }[] = [];
  const effects: { prompt: string; seconds: number; loop?: boolean }[] = [];
  const sound: Pick<SoundPort, "soundEffect" | "music"> = {
    async soundEffect(request) {
      effects.push({
        prompt: request.prompt,
        seconds: request.seconds,
        loop: request.loop,
      });
      return { bytes: silentMp3(request.seconds), mediaType: "audio/mpeg" };
    },
    async music(request) {
      music.push({ prompt: request.prompt, seconds: request.seconds });
      if (options.musicThrows === true) throw new Error("the vendor is down");
      return { bytes: silentMp3(request.seconds), mediaType: "audio/mpeg" };
    },
  };
  return { sound, describe: plainDescription, music, effects };
}

describe("sound in a made video (SNB)", () => {
  it("still makes the video when the music fails, and says so", async () => {
    const f = fakes();
    const s = soundFakes({ musicThrows: true });
    const outcome = await makeSlideshowVideo(
      {
        photos,
        narration: "Here is our week by the sea.",
        style: "fast",
        sound: { music: "soft solo piano, calm", recent: [] },
      },
      { ...f, sound: s.sound, describe: s.describe },
      limits,
      ctl
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.made.soundLeftOut).toEqual(["music"]);
    expect(s.music).toHaveLength(1);
    expect(f.commands[0]).not.toContain("--music");
    expect(soundNote(outcome.made.soundLeftOut)).toMatch(
      /music could not be made/u
    );
  });

  it("makes 3 effects of 5 asked, each at its photo's start, and the music at the narration's length", async () => {
    const f = fakes();
    const s = soundFakes();
    const outcome = await makeSlideshowVideo(
      {
        photos,
        narration: "Here is our week by the sea.",
        style: "fast",
        sound: {
          music: "soft solo piano, calm",
          effects: [
            { sound: "a wooden door creaking open", photo: 2 },
            { sound: "steady light rain on a window", photo: 1, whole: true },
            { sound: "a bicycle bell ringing twice", photo: 3 },
            { sound: "distant thunder", photo: 1 },
            { sound: "waves on pebbles", photo: 2 },
          ],
          recent: [],
        },
      },
      { ...f, sound: s.sound, describe: s.describe },
      limits,
      ctl
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(s.effects).toHaveLength(3);
    expect(s.effects).toContainEqual({
      prompt: "steady light rain on a window",
      seconds: madeVideo.sound.ambienceSeconds,
      loop: true,
    });
    // The fake narration is about 8 s: the music is made at its length rounded up, and photo 2 of
    // 3 starts a third of the way in, photo 3 two thirds.
    const spoken = outcome.made.narration.durationSeconds ?? 0;
    expect(spoken).toBeCloseTo(8, 1);
    expect(s.music).toEqual([
      { prompt: "soft solo piano, calm", seconds: Math.ceil(spoken) },
    ]);
    expect(f.commands[0]).toContain(
      `--effect /workspace/made-video/fx-01.mp3@${(spoken / 3).toFixed(3)}`
    );
    expect(f.commands[0]).toContain(
      `--effect /workspace/made-video/fx-02.mp3@${((2 * spoken) / 3).toFixed(3)}`
    );
    expect(f.commands[0]).toContain(
      "--ambience /workspace/made-video/fx-03.mp3"
    );
    expect(f.written.has("/workspace/made-video/music.mp3")).toBe(true);
    expect(outcome.made.soundLeftOut).toEqual([]);
  });

  // The verifier (SNY4): a forget names what the audio vendor keeps by the made file's name, so a
  // video holding sound made there is named for it, and one with none, or whose sound all failed,
  // is not.
  it("names a video with sound made at the vendor apart from one with none", async () => {
    const made = async (music: boolean, throws: boolean) => {
      const s = soundFakes({ musicThrows: throws });
      const outcome = await makeSlideshowVideo(
        {
          photos,
          narration: "Here is our week by the sea.",
          style: "fast",
          sound: music
            ? { music: "soft solo piano, calm", recent: [] }
            : undefined,
        },
        { ...fakes(), sound: s.sound, describe: s.describe },
        limits,
        ctl
      );
      if (!outcome.ok) throw new Error(outcome.why);
      return outcome.made.file.name;
    };
    expect(await made(true, false)).toBe("video-with-sound.mp4");
    expect(await made(false, false)).toBe("video.mp4");
    expect(await made(true, true)).toBe("video.mp4");
  });

  it("calls the music port 0 times when no music is asked for", async () => {
    const f = fakes();
    const s = soundFakes();
    const outcome = await makeSlideshowVideo(
      {
        photos,
        narration: "Here is our week by the sea.",
        style: "fast",
        sound: {
          effects: [{ sound: "a wooden door creaking open", photo: 1 }],
          recent: [],
        },
      },
      { ...f, sound: s.sound, describe: s.describe },
      limits,
      ctl
    );
    expect(outcome.ok).toBe(true);
    expect(s.music).toEqual([]);
    expect(s.effects).toHaveLength(1);
    expect(f.commands[0]).not.toContain("--music");
  });

  it("never sends a description that repeats the narration", async () => {
    const f = fakes();
    const s = soundFakes();
    const outcome = await makeSlideshowVideo(
      {
        photos,
        narration: "Here is our week by the sea.",
        style: "fast",
        sound: { music: "calm piano for our week by the sea", recent: [] },
      },
      { ...f, sound: s.sound, describe: s.describe },
      limits,
      ctl
    );
    expect(outcome.ok && outcome.made.soundLeftOut).toEqual(["music"]);
    expect(s.music).toEqual([]);
  });

  it("names an effect the machine could not read as left out, and says so", async () => {
    const f = fakes({ made: { left_out: ["effect"] } });
    const s = soundFakes();
    const outcome = await makeSlideshowVideo(
      {
        photos,
        narration: "Here is our week by the sea.",
        style: "fast",
        sound: {
          effects: [{ sound: "a wooden door creaking open", photo: 1 }],
          recent: [],
        },
      },
      { ...f, sound: s.sound, describe: s.describe },
      limits,
      ctl
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.made.soundLeftOut).toEqual(["effects"]);
    expect(soundNote(outcome.made.soundLeftOut)).toMatch(
      /sound effects could not be made/u
    );
  });
});

// The final gate of the sound round found the look over six stills seeing only three: a model call
// carries at most `filesKeptOnACall` files and drops the oldest, so the look asked for the rest
// and no made video was sent (SNX5).
describe("the look at a made video's stills", () => {
  const stills = [1, 2, 3, 4, 5, 6].map((n) => new Uint8Array([n]));

  it("looks at every still, never more at once than a call carries", async () => {
    const seen: number[][] = [];
    const look = lookInBatches(async (batch) => {
      seen.push(batch.map((still) => still[0] ?? 0));
      return { ok: true };
    }, mediaLimits.filesKeptOnACall);
    expect(await look(stills, ctl)).toEqual({ ok: true });
    expect(seen.flat().toSorted((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(
      seen.every((batch) => batch.length <= mediaLimits.filesKeptOnACall)
    ).toBe(true);
  });

  it("sends nothing when any batch is unfit, and says what was wrong", async () => {
    const look = lookInBatches(
      async (batch) =>
        batch.some((still) => still[0] === 5)
          ? { ok: false, problem: "a black frame" }
          : { ok: true },
      3
    );
    expect(await look(stills, ctl)).toEqual({
      ok: false,
      problem: "a black frame",
    });
  });

  // And says whether its turn is a group's, so a group's stills stay on OpenAI alone (BV1, MFV3).
  it("is how make_video looks, at the files a call carries", () => {
    expect(readFileSync("agent/tools/make_video.ts", "utf8")).toMatch(
      /lookInBatches\(\s*lookWith\(stack, inGroupChat\(context\.session\.auth\)\),\s*mediaLimits\.filesKeptOnACall\s*\)/u
    );
  });
});
