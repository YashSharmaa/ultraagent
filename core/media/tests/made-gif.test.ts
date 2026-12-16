/**
 * A reaction GIF made in the code machine (decisions PXG1 to PXG6): the spec a person's words
 * become, the one shell line, and the check every made GIF passes before it is sent.
 */
import { describe, expect, it } from "vitest";
import {
  gifFacts,
  madeGifLimitsSchema,
  madeGifPaths,
  madeGifProblem,
  makeReactionGif,
  reactionGifCommand,
  reactionGifSpec,
} from "@core/media/made-gif";
import type { MadeGifLimits } from "@core/media/made-gif";
import type { VideoMachine } from "@core/media/made-video";

/** As `madeGifs` in `config/settings.ts` holds them (the integrator's hunk). */
const limits: MadeGifLimits = {
  maxWidth: 480,
  maxSeconds: 3,
  seconds: 2,
  maxBytes: 1024 * 1024,
  wordsMaxChars: 60,
  machineMs: 60_000,
};

const ctl = { market: "us", signal: new AbortController().signal };

function u16(value: number) {
  return [value & 0xff, value >> 8];
}

function subBlocks(text: string) {
  const bytes = new TextEncoder().encode(text);
  const out: number[] = [];
  for (let at = 0; at < bytes.length; at += 255) {
    const part = bytes.subarray(at, at + 255);
    out.push(part.length, ...part);
  }
  out.push(0);
  return out;
}

/**
 * A GIF built by hand, block by block: a screen of `width` by `height`, frames of one pixel each
 * with `delay` hundredths of a second, a NETSCAPE loop where `loops` is given, and a comment.
 */
function handmadeGif(input: {
  readonly width?: number;
  readonly height?: number;
  readonly frames?: number;
  readonly delay?: number;
  readonly loops?: number | undefined;
  readonly comment?: string | undefined;
  readonly padTo?: number;
  readonly frameAt?: number;
}) {
  const width = input.width ?? 480;
  const height = input.height ?? 360;
  const bytes: number[] = [
    ...new TextEncoder().encode("GIF89a"),
    ...u16(width),
    ...u16(height),
    0x80,
    0,
    0,
    // Two colours: black and white.
    0,
    0,
    0,
    255,
    255,
    255,
  ];
  if (input.loops !== undefined) {
    bytes.push(
      0x21,
      0xff,
      11,
      ...new TextEncoder().encode("NETSCAPE2.0"),
      3,
      1,
      ...u16(input.loops),
      0
    );
  }
  const comment = (text: string) => {
    bytes.push(0x21, 0xfe);
    // One by one: a megabyte of comment is past what a spread may hold.
    for (const byte of subBlocks(text)) bytes.push(byte);
  };
  if (input.comment !== undefined) comment(input.comment);
  if (input.padTo !== undefined) comment("x".repeat(input.padTo));
  for (let frame = 0; frame < (input.frames ?? 2); frame += 1) {
    const at = input.frameAt ?? 0;
    bytes.push(0x21, 0xf9, 4, 0, ...u16(input.delay ?? 8), 0, 0);
    // One pixel at (at, at): LZW of code size 2 as clear, colour 0, end, three bits each.
    bytes.push(0x2c, ...u16(at), ...u16(at), ...u16(1), ...u16(1), 0);
    bytes.push(2, 2, 0x44, 0x01, 0);
  }
  bytes.push(0x3b);
  return new Uint8Array(bytes);
}

const good = () =>
  handmadeGif({ frames: 25, delay: 8, loops: 0, comment: "Made with AI" });

describe("the words a made GIF says", () => {
  it("are their own, on one line, with the emoji kept only when it is emoji", () => {
    expect(
      reactionGifSpec(
        { words: "  Congrats\n Dhruv\u0007!  ", emoji: "🎉", mood: "love" },
        limits
      )
    ).toEqual({
      ok: true,
      spec: { words: "Congrats Dhruv !", emoji: "🎉", mood: "love" },
    });
    expect(
      reactionGifSpec({ words: "Yes", emoji: "$(id)", mood: "no" }, limits)
    ).toEqual({ ok: true, spec: { words: "Yes", emoji: "", mood: "no" } });
    expect(
      reactionGifSpec({ words: "Yes", emoji: "🎉🎉🎉🎉" }, limits)
    ).toMatchObject({ ok: true, spec: { emoji: "" } });
  });

  it("take a mood from the closed list, and party where none fits", () => {
    expect(
      reactionGifSpec({ words: "hi", mood: "rm -rf" }, limits)
    ).toMatchObject({ ok: true, spec: { mood: "party" } });
  });

  it("are refused when empty or past the limit", () => {
    expect(reactionGifSpec({ words: " \n " }, limits)).toEqual({
      ok: false,
      why: "empty",
    });
    expect(reactionGifSpec({ words: "a".repeat(61) }, limits)).toEqual({
      ok: false,
      why: "too_long",
    });
  });
});

describe("the one shell line", () => {
  it("holds our paths and numbers only", () => {
    expect(reactionGifCommand(limits)).toBe(
      "python /home/sandbox/.agents/skills/images/scripts/reaction_gif.py --spec /workspace/reaction-gif/spec.json --out /workspace/reaction-gif/out/reaction.gif --width 480 --seconds 2.00 > /workspace/reaction-gif/out/made.json"
    );
  });
});

describe("the limits from settings", () => {
  it("are none at all where they are missing or past the founder's ceilings", () => {
    expect(madeGifLimitsSchema.safeParse(limits).data).toEqual(limits);
    for (const wrong of [
      undefined,
      { ...limits, maxWidth: 640 },
      { ...limits, maxBytes: 2 * 1024 * 1024 },
      { ...limits, maxSeconds: 4 },
      { ...limits, maxSeconds: 2, seconds: 3 },
    ])
      expect(madeGifLimitsSchema.safeParse(wrong).success).toBe(false);
  });
});

describe("a GIF read block by block", () => {
  it("gives its size, frames, play time, loop and comments", () => {
    expect(gifFacts(good())).toEqual({
      width: 480,
      height: 360,
      frames: 25,
      seconds: 2,
      loops: 0,
      comments: ["Made with AI"],
    });
  });

  it("plays a delay under 20 ms as 100 ms, as a browser does", () => {
    expect(gifFacts(handmadeGif({ frames: 40, delay: 1 }))?.seconds).toBe(4);
  });

  it("is not a GIF when it ends early, or a frame lies outside its screen", () => {
    const whole = good();
    expect(gifFacts(whole.subarray(0, whole.length - 1))).toBeUndefined();
    expect(gifFacts(whole.subarray(0, 40))).toBeUndefined();
    expect(
      gifFacts(handmadeGif({ width: 4, height: 4, frameAt: 4 }))
    ).toBeUndefined();
    expect(gifFacts(new TextEncoder().encode("PNG"))).toBeUndefined();
  });
});

describe("a made GIF that may not go", () => {
  it.each([
    ["not a GIF", new TextEncoder().encode("not a gif"), "not_gif"],
    [
      "wider than 480 px",
      handmadeGif({ width: 481, loops: 0, comment: "Made with AI" }),
      "too_wide",
    ],
    [
      "past 3 s",
      handmadeGif({ frames: 38, delay: 8, loops: 0, comment: "Made with AI" }),
      "too_long",
    ],
    [
      "over 1 MB",
      handmadeGif({ loops: 0, comment: "Made with AI", padTo: 1024 * 1024 }),
      "too_large",
    ],
    [
      "still",
      handmadeGif({ frames: 1, loops: 0, comment: "Made with AI" }),
      "still",
    ],
    [
      "played once",
      handmadeGif({ comment: "Made with AI", loops: undefined }),
      "no_loop",
    ],
    [
      "played three times",
      handmadeGif({ comment: "Made with AI", loops: 3 }),
      "no_loop",
    ],
    ["unmarked", handmadeGif({ loops: 0, comment: "Holiday" }), "unmarked"],
    ["with no comment", handmadeGif({ loops: 0 }), "unmarked"],
  ])("is refused when %s", (_, bytes, problem) => {
    expect(madeGifProblem(bytes, limits)).toBe(problem);
  });

  it("goes when it is within every limit and marked, the label beside the mark included", () => {
    expect(madeGifProblem(good(), limits)).toBeUndefined();
    expect(
      madeGifProblem(
        handmadeGif({ loops: 0, comment: "Made with AI · Holiday" }),
        limits
      )
    ).toBeUndefined();
    // 37 frames of 80 ms: 2.96 s, the most the script makes.
    expect(
      madeGifProblem(
        handmadeGif({
          frames: 37,
          delay: 8,
          loops: 0,
          comment: "Made with AI",
        }),
        limits
      )
    ).toBeUndefined();
  });
});

/** A machine that records what it was given and hands back what it is told to. */
function fakeMachine(gif: Uint8Array | undefined, said = '{"outcome": "ok"}') {
  const commands: string[] = [];
  const seen = { written: new Map<string, string>(), commands };
  const machine: VideoMachine = {
    write: (files) => {
      for (const file of files)
        seen.written.set(file.path, new TextDecoder().decode(file.bytes));
      return Promise.resolve();
    },
    exec: (command) => {
      seen.commands.push(command);
      return Promise.resolve(0);
    },
    read: (path) =>
      Promise.resolve(
        path === madeGifPaths.made
          ? new TextEncoder().encode(said)
          : path === madeGifPaths.gif
            ? gif
            : undefined
      ),
  };
  return { machine, seen };
}

describe("making one in the machine", () => {
  it("sends their words as a file, never through the shell, and hands back the checked GIF", async () => {
    const { machine, seen } = fakeMachine(good());
    const words = "Congrats $(rm -rf /) `id` ; done";
    const outcome = await makeReactionGif(
      { words, emoji: "🎉", mood: "party" },
      machine,
      limits,
      ctl
    );
    expect(outcome).toMatchObject({
      ok: true,
      made: {
        file: { name: "reaction.gif", mediaType: "image/gif" },
        width: 480,
        height: 360,
        seconds: 2,
      },
    });
    expect(seen.commands).toEqual([reactionGifCommand(limits)]);
    expect(seen.commands.join(" ")).not.toContain("rm -rf");
    expect(JSON.parse(seen.written.get(madeGifPaths.spec) ?? "")).toEqual({
      words,
      emoji: "🎉",
      mood: "party",
    });
  });

  it.each([
    ["unmarked", handmadeGif({ loops: 0, comment: "" }), "unmarked"],
    [
      "too long",
      handmadeGif({ frames: 50, loops: 0, comment: "Made with AI" }),
      "too_long",
    ],
    [
      "too large",
      handmadeGif({ loops: 0, comment: "Made with AI", padTo: 2_000_000 }),
      "too_large",
    ],
  ])("never hands on a GIF the machine made %s", async (_, gif, problem) => {
    const outcome = await makeReactionGif(
      { words: "hi" },
      fakeMachine(gif).machine,
      limits,
      ctl
    );
    expect(outcome).toEqual({ ok: false, why: "not_fit", problem });
  });

  it("says the machine failed when the script refused, or wrote nothing", async () => {
    await expect(
      makeReactionGif(
        { words: "hi" },
        fakeMachine(good(), '{"outcome": "refused"}').machine,
        limits,
        ctl
      )
    ).resolves.toEqual({ ok: false, why: "machine_failed" });
    await expect(
      makeReactionGif(
        { words: "hi" },
        fakeMachine(undefined).machine,
        limits,
        ctl
      )
    ).resolves.toEqual({ ok: false, why: "machine_failed" });
  });

  it("refuses empty words before the machine is touched", async () => {
    const { machine, seen } = fakeMachine(good());
    await expect(
      makeReactionGif({ words: "  " }, machine, limits, ctl)
    ).resolves.toEqual({ ok: false, why: "empty" });
    expect(seen.commands).toEqual([]);
  });
});
