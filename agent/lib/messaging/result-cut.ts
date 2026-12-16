/**
 * How a job's result was cut into what its first try said, kept on its row so a later try says the
 * same bubbles byte for byte and decides nothing again (decision OWN39). Pure.
 *
 * The record holds no words (RW1): a bubble is written as runs of the row's own body by place,
 * joined by white space or by a fixed line of ours, so the words of every try are read from the
 * body as it stands when that try goes, and a forget that reached the body since reaches them too.
 * A body of another length no longer fits its cuts, and is cut again by the first try's own depth,
 * or said whole again where the first try was a full answer (QCN25).
 */
import { z } from "zod";
import type { CutPart, ResultCut } from "@db/schema/messaging";

/** More parts than this in one bubble is not a cut of the body, and none is kept. */
const mostParts = 64;

const placeSchema = z.number().int().min(0);
const spanSchema = z.strictObject({ from: placeSchema, to: placeSchema });

/** A cut as its row gives it back: read as data, since nothing checks a JSON column's form. */
const keptCutSchema = z.strictObject({
  chars: placeSchema,
  depth: z.boolean(),
  full: z.boolean().optional(),
  carried: z.boolean(),
  bubbles: z
    .array(
      z.array(
        z.discriminatedUnion("kind", [
          z.strictObject({
            kind: z.literal("body"),
            from: placeSchema,
            to: placeSchema,
          }),
          z.strictObject({ kind: z.literal("ours"), text: z.string() }),
        ])
      )
    )
    .optional(),
  preview: spanSchema.optional(),
});

const startsWithSpace = /^\s/u;

/**
 * The longest start of `text` that the body holds, as a place in the body: looked for from `from`
 * on first, where the cut before it ended. One that stops inside a word of `text` is taken back to
 * the white space before that word, so a run is whole words and never the start of one.
 */
function longestRun(
  body: string,
  text: string,
  from: number
): CutPart | undefined {
  let low = 0;
  let high = text.length;
  // If the body holds a start of `text`, it holds every shorter one.
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (body.includes(text.slice(0, middle))) low = middle;
    else high = middle - 1;
  }
  let length = low;
  if (length < text.length && !startsWithSpace.test(text.slice(length))) {
    const lastWord = text.slice(0, length).search(/\s+\S*$/u);
    length = Math.max(lastWord, 0);
  }
  if (length === 0) return undefined;
  const run = text.slice(0, length);
  const ahead = body.indexOf(run, from);
  const at = ahead === -1 ? body.indexOf(run) : ahead;
  return { kind: "body", from: at, to: at + length };
}

/** What a part says, read from the body as it stands. */
function partText(body: string, part: CutPart) {
  return part.kind === "ours" ? part.text : body.slice(part.from, part.to);
}

function spoken(body: string, parts: readonly CutPart[]) {
  return parts.map((part) => partText(body, part)).join("");
}

/** One bubble as parts, or undefined where it holds what is neither the body's nor ours. */
function partsOf(
  body: string,
  bubble: string,
  ours: readonly string[],
  from: number
) {
  const parts: CutPart[] = [];
  let rest = bubble;
  let cursor = from;
  while (rest !== "") {
    if (parts.length >= mostParts) return undefined;
    const before = bubble.slice(0, bubble.length - rest.length);
    const left = rest;
    // A line of ours stands on a line of its own.
    const own =
      before === "" || before.endsWith("\n")
        ? ours.find(
            (line) =>
              line !== "" &&
              left.startsWith(line) &&
              (left.length === line.length || left[line.length] === "\n")
          )
        : undefined;
    if (own !== undefined) {
      parts.push({ kind: "ours", text: own });
      rest = rest.slice(own.length);
      continue;
    }
    const run = longestRun(body, rest, cursor);
    if (run?.kind === "body") {
      parts.push(run);
      rest = rest.slice(run.to - run.from);
      cursor = run.to;
      continue;
    }
    const gap = /^\s+/u.exec(rest)?.[0];
    if (gap === undefined) return undefined;
    parts.push({ kind: "ours", text: gap });
    rest = rest.slice(gap.length);
  }
  return { parts, cursor };
}

/**
 * The cut of a first try, from the bubbles it is about to say. `ours` are the fixed lines of ours
 * that may stand among the body's words, such as the one that offers the rest. The bubbles' parts
 * are kept only where they give back every bubble exactly.
 */
export function cutOf(input: {
  readonly body: string;
  readonly bubbles: readonly string[];
  readonly depth: boolean;
  /** A full answer, said whole (OWN5, QCN25); kept only where it is one. */
  readonly full?: boolean | undefined;
  readonly carried: boolean;
  readonly ours: readonly string[];
  readonly preview?: string | undefined;
}): ResultCut {
  const { body } = input;
  const bubbles: (readonly CutPart[])[] = [];
  let cursor = 0;
  let whole = true;
  for (const bubble of input.bubbles) {
    const cut = partsOf(body, bubble, input.ours, cursor);
    if (cut === undefined || spoken(body, cut.parts) !== bubble) {
      whole = false;
      break;
    }
    bubbles.push(cut.parts);
    ({ cursor } = cut);
  }
  const previewAt =
    input.preview === undefined || input.preview === ""
      ? -1
      : body.indexOf(input.preview);
  return {
    chars: body.length,
    depth: input.depth,
    full: input.full === true ? true : undefined,
    carried: input.carried,
    bubbles: whole ? bubbles : undefined,
    preview:
      previewAt === -1 || input.preview === undefined
        ? undefined
        : { from: previewAt, to: previewAt + input.preview.length },
  };
}

/** A row's cut, or undefined where it has none or one this cannot read. */
export function cutFrom(kept: ResultCut | undefined): ResultCut | undefined {
  const read = keptCutSchema.safeParse(kept);
  return read.success ? read.data : undefined;
}

const within = (
  body: string,
  span: { readonly from: number; readonly to: number }
) => span.from <= span.to && span.to <= body.length;

/**
 * The first try's bubbles, cut from the body as it stands now. Undefined where the cut kept no
 * bubbles, or the body is no longer the length they were made on: the caller then cuts it again.
 */
export function bubblesFrom(
  body: string,
  kept: ResultCut | undefined
): readonly string[] | undefined {
  if (kept?.bubbles === undefined || kept.chars !== body.length) {
    return undefined;
  }
  const fits = kept.bubbles.every((parts) =>
    parts.every((part) => part.kind === "ours" || within(body, part))
  );
  return fits ? kept.bubbles.map((parts) => spoken(body, parts)) : undefined;
}

/** The address whose preview the first try showed, read from the body as it stands now. */
export function previewFrom(
  body: string,
  kept: ResultCut | undefined
): string | undefined {
  if (kept?.preview === undefined || kept.chars !== body.length) {
    return undefined;
  }
  return within(body, kept.preview)
    ? body.slice(kept.preview.from, kept.preview.to)
    : undefined;
}

/**
 * Bubbles with a line of ours opening the first that has words, a blank line after it (decision
 * OWN40). An empty bubble is one that landed on an earlier try, and keeps its place.
 */
export function openedWith(
  bubbles: readonly string[],
  line: string | undefined
): readonly string[] {
  const first = bubbles.findIndex((bubble) => bubble !== "");
  if (line === undefined || line === "" || first === -1) return bubbles;
  return bubbles.map((bubble, index) =>
    index === first ? `${line}\n\n${bubble}` : bubble
  );
}
