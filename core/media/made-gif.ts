/**
 * A reaction GIF made in the code machine, with no vendor (the founder's direction of 2026-11-16;
 * decisions PXG1 to PXG6). The images skill's `reaction_gif.py` draws the words, an emoji and a
 * mood's shapes and colour as a short loop with "Made with AI" in every frame and in its comment.
 * Pure: the machine is given in.
 *
 * 1. What a person or the coordinator asked for becomes a spec of words, emoji and a mood from a
 *    closed list, and the spec goes to the machine as a file: no word of it reaches a shell, and
 *    the one shell line is ours alone.
 * 2. The machine's GIF is read here, block by block, before anything sends it: a GIF that is wider
 *    than 480 px, plays past 3 s, weighs more than 1 MB, does not move, does not loop or carries no
 *    "Made with AI" in its comment is never sent (fail closed).
 */
import { z } from "zod";
import type { VideoMachine } from "./made-video";
import type { Ctl } from "../ports/common";

/** The moods the script draws, each its own colours, shapes and motion. */
export const reactionMoods = [
  "party",
  "love",
  "laugh",
  "wow",
  "yes",
  "no",
  "sad",
  "calm",
  "hype",
] as const;
type ReactionMood = (typeof reactionMoods)[number];

/** The mark the script draws in every frame and writes in the comment (VS3, MY4). */
const madeGifMark = "Made with AI";

/**
 * The limits a made GIF is held to, from `madeGifs` in `config/settings.ts`. The ceilings are the
 * founder's (480 px, 3 s, 1 MB), so settings can tighten them and never loosen them; a setting that
 * is missing or past them parses as nothing, and no GIF is made (fail closed).
 */
export const madeGifLimitsSchema = z
  .object({
    maxWidth: z.number().int().min(160).max(480),
    maxSeconds: z.number().min(1).max(3),
    /** How long the script is asked to make one loop: at most `maxSeconds`. */
    seconds: z.number().min(1).max(3),
    maxBytes: z
      .number()
      .int()
      .positive()
      .max(1024 * 1024),
    wordsMaxChars: z.number().int().positive().max(60),
    machineMs: z.number().int().positive().max(120_000),
  })
  .refine((limits) => limits.seconds <= limits.maxSeconds);
export type MadeGifLimits = z.infer<typeof madeGifLimitsSchema>;

/** The emoji the script draws in colour, by the blocks `meme.py`'s EMOJI takes them from. */
const emojiOnly =
  /^(?:[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}]|\u{FE0F}|\u{200D})+$/u;

/** Code points, as the script counts a string's length. */
function codePoints(text: string) {
  let count = 0;
  for (const _ of text) count += 1;
  return count;
}
const mostEmoji = 3;

interface ReactionGifSpec {
  readonly words: string;
  readonly emoji: string;
  readonly mood: ReactionMood;
}

/**
 * What the GIF says, its emoji and its mood. Words are their own: trimmed to one line of plain
 * text, never empty, never past the limit. An emoji field that holds anything but emoji, or more
 * than three, is left off rather than refused: the words still go.
 */
export function reactionGifSpec(
  input: {
    readonly words: string;
    readonly emoji?: string | undefined;
    readonly mood?: string | undefined;
  },
  limits: Pick<MadeGifLimits, "wordsMaxChars">
):
  | { readonly ok: true; readonly spec: ReactionGifSpec }
  | { readonly ok: false; readonly why: "empty" | "too_long" } {
  const words = input.words
    .replaceAll(/[\p{Cc}\p{Cf}]/gu, " ")
    .split(/\s+/u)
    .filter((word) => word !== "")
    .join(" ");
  if (words === "") return { ok: false, why: "empty" };
  if (codePoints(words) > limits.wordsMaxChars)
    return { ok: false, why: "too_long" };
  const emoji = (input.emoji ?? "").replaceAll(/\s+/gu, "");
  const shown = codePoints(
    emoji.replaceAll("\u{FE0F}", "").replaceAll("\u{200D}", "")
  );
  const mood = reactionMoods.find((one) => one === input.mood) ?? "party";
  return {
    ok: true,
    spec: {
      words,
      emoji: emojiOnly.test(emoji) && shown <= mostEmoji ? emoji : "",
      mood,
    },
  };
}

/** Where the made GIF's files sit in the machine; every path is ours. */
const folder = "/workspace/reaction-gif";
const script = "/home/sandbox/.agents/skills/images/scripts/reaction_gif.py";
export const madeGifPaths = {
  spec: `${folder}/spec.json`,
  gif: `${folder}/out/reaction.gif`,
  made: `${folder}/out/made.json`,
} as const;

/** The one shell line: our paths and our numbers, never a word anyone wrote. */
export function reactionGifCommand(limits: MadeGifLimits) {
  return [
    "python",
    script,
    `--spec ${madeGifPaths.spec}`,
    `--out ${madeGifPaths.gif}`,
    `--width ${String(Math.trunc(limits.maxWidth))}`,
    `--seconds ${limits.seconds.toFixed(2)}`,
    `> ${madeGifPaths.made}`,
  ].join(" ");
}

/** What a GIF holds, read from its blocks, without decoding a pixel. */
interface GifFacts {
  readonly width: number;
  readonly height: number;
  readonly frames: number;
  /** How long one loop plays, as a browser plays it: a delay under 20 ms plays as 100 ms. */
  readonly seconds: number;
  /** The NETSCAPE2.0 loop count (0 is forever), or undefined where it plays once. */
  readonly loops: number | undefined;
  readonly comments: readonly string[];
}

function u16(bytes: Uint8Array, at: number) {
  const low = bytes[at];
  const high = bytes[at + 1];
  return low === undefined || high === undefined ? undefined : low + high * 256;
}

/** The sub-blocks from `from`: their bytes joined, and where they end, or undefined past the end. */
function subBlocks(bytes: Uint8Array, from: number) {
  const parts: Uint8Array[] = [];
  let at = from;
  for (let step = 0; step < 1_000_000; step += 1) {
    const length = bytes[at];
    if (length === undefined) return undefined;
    if (length === 0) return { data: joined(parts), end: at + 1 };
    if (at + 1 + length > bytes.length) return undefined;
    parts.push(bytes.subarray(at + 1, at + 1 + length));
    at += 1 + length;
  }
  return undefined;
}

function joined(parts: readonly Uint8Array[]) {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

const ascii = (bytes: Uint8Array) => String.fromCodePoint(...bytes);

/**
 * Every block of a GIF, to its trailer: its size, its frames and their delays, its loop and its
 * comments. Undefined where it is not a GIF, ends early, or a frame lies outside its screen.
 */
export function gifFacts(bytes: Uint8Array): GifFacts | undefined {
  const signature = ascii(bytes.subarray(0, 6));
  if (signature !== "GIF89a" && signature !== "GIF87a") return undefined;
  const width = u16(bytes, 6);
  const height = u16(bytes, 8);
  const flags = bytes[10];
  if (width === undefined || height === undefined || flags === undefined)
    return undefined;
  let at = 13 + (flags & 0x80 ? 3 * 2 ** ((flags & 0x07) + 1) : 0);
  let frames = 0;
  let centiseconds = 0;
  let delay = 0;
  let loops: number | undefined;
  const comments: string[] = [];
  for (let step = 0; step < 100_000; step += 1) {
    const marker = bytes[at];
    if (marker === 0x3b) {
      return {
        width,
        height,
        frames,
        seconds: centiseconds / 100,
        loops,
        comments,
      };
    }
    if (marker === 0x21) {
      const label = bytes[at + 1];
      const body = subBlocks(bytes, at + 2);
      if (label === undefined || body === undefined) return undefined;
      if (label === 0xf9 && body.data.length >= 4)
        delay = u16(body.data, 1) ?? 0;
      if (label === 0xfe)
        comments.push(new TextDecoder("utf-8").decode(body.data));
      if (
        label === 0xff &&
        // Joined, its sub-blocks are the 11 bytes of its name, then 1 and the count.
        body.data.length >= 14 &&
        ascii(body.data.subarray(0, 11)) === "NETSCAPE2.0" &&
        body.data[11] === 1
      )
        loops = u16(body.data, 12);
      at = body.end;
    } else if (marker === 0x2c) {
      const left = u16(bytes, at + 1);
      const top = u16(bytes, at + 3);
      const frameWidth = u16(bytes, at + 5);
      const frameHeight = u16(bytes, at + 7);
      const local = bytes[at + 9];
      if (
        left === undefined ||
        top === undefined ||
        frameWidth === undefined ||
        frameHeight === undefined ||
        local === undefined ||
        left + frameWidth > width ||
        top + frameHeight > height
      )
        return undefined;
      at += 10 + (local & 0x80 ? 3 * 2 ** ((local & 0x07) + 1) : 0);
      // The LZW minimum code size, then the frame's data.
      const data = subBlocks(bytes, at + 1);
      if (data === undefined) return undefined;
      at = data.end;
      frames += 1;
      centiseconds += delay < 2 ? 10 : delay;
      delay = 0;
    } else {
      return undefined;
    }
  }
  return undefined;
}

type MadeGifProblem =
  | "not_gif"
  | "too_wide"
  | "too_long"
  | "too_large"
  | "still"
  | "no_loop"
  | "unmarked";

/** Why a made GIF may not go, or undefined where it may. */
export function madeGifProblem(
  bytes: Uint8Array,
  limits: Pick<MadeGifLimits, "maxWidth" | "maxSeconds" | "maxBytes">
): MadeGifProblem | undefined {
  const facts = gifFacts(bytes);
  if (facts === undefined) return "not_gif";
  if (bytes.byteLength > limits.maxBytes) return "too_large";
  if (facts.width > limits.maxWidth) return "too_wide";
  if (facts.frames < 2) return "still";
  if (facts.seconds > limits.maxSeconds + 1e-9) return "too_long";
  if (facts.loops !== 0) return "no_loop";
  if (!facts.comments.some((comment) => comment.includes(madeGifMark)))
    return "unmarked";
  return undefined;
}

export interface MadeGif {
  readonly file: {
    readonly name: string;
    readonly mediaType: "image/gif";
    readonly bytes: Uint8Array;
  };
  readonly width: number;
  readonly height: number;
  readonly seconds: number;
}

type MadeGifOutcome =
  | { readonly ok: true; readonly made: MadeGif }
  | { readonly ok: false; readonly why: "empty" | "too_long" }
  | { readonly ok: false; readonly why: "machine_failed" }
  | {
      readonly ok: false;
      readonly why: "not_fit";
      readonly problem: MadeGifProblem;
    };

const madeSchema = z.object({ outcome: z.string() });

/**
 * The GIF, made in the machine and read back: the spec as a file, our one line, then the GIF,
 * checked against every limit before it is handed on. The caller keeps and sends it.
 */
export async function makeReactionGif(
  input: {
    readonly words: string;
    readonly emoji?: string | undefined;
    readonly mood?: string | undefined;
  },
  machine: VideoMachine,
  limits: MadeGifLimits,
  ctl: Ctl
): Promise<MadeGifOutcome> {
  const asked = reactionGifSpec(input, limits);
  if (!asked.ok) return asked;
  await machine.write(
    [
      {
        path: madeGifPaths.spec,
        bytes: new TextEncoder().encode(JSON.stringify(asked.spec)),
      },
      { path: `${folder}/out/.keep`, bytes: new Uint8Array() },
    ],
    ctl
  );
  if ((await machine.exec(reactionGifCommand(limits), ctl)) !== 0)
    return { ok: false, why: "machine_failed" };
  const said = await machine.read(madeGifPaths.made, ctl);
  let outcome: string | undefined;
  try {
    outcome =
      said === undefined
        ? undefined
        : madeSchema.safeParse(JSON.parse(new TextDecoder().decode(said))).data
            ?.outcome;
  } catch {
    outcome = undefined;
  }
  if (outcome !== "ok") return { ok: false, why: "machine_failed" };
  const bytes = await machine.read(madeGifPaths.gif, ctl);
  if (bytes === undefined) return { ok: false, why: "machine_failed" };
  const problem = madeGifProblem(bytes, limits);
  const facts = gifFacts(bytes);
  if (problem !== undefined || facts === undefined)
    return { ok: false, why: "not_fit", problem: problem ?? "not_gif" };
  return {
    ok: true,
    made: {
      file: { name: "reaction.gif", mediaType: "image/gif", bytes },
      width: facts.width,
      height: facts.height,
      seconds: facts.seconds,
    },
  };
}
