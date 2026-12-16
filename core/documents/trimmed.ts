/**
 * A document a job made, made again without the parts its check cut (decisions RSA97, RSA100,
 * RSA102). Before, one such part held the whole file, while the chat answer already left it out and
 * said the rest. The new file is built from the document's read-back (`madeReadBackText`) as
 * `readBackLines` reads it, by the identity of each part the check judged: a part goes only where
 * the judge was asked of it and kept it, so a heading, the title, a table's row or a source line is
 * left out as a sentence is, and one line at its end says what was left out and why. A row with any
 * part cut goes whole, its label with it. Only a PDF or a Word file is made again, as headings and
 * paragraphs; a deck, a sheet, a table file or a calendar, a read-back cut short, a title that was
 * cut or never judged, a part never judged, a cut part not found exactly once, or nothing checkable
 * left is not (undefined), and the caller holds it whole as before (closed). Pure.
 */
import { documentSpecSchema } from "../ports/document";
import type { DocumentBlock, DocumentSpec } from "../ports/document";
import { lettersOf, readBackLines } from "./read-back-lines";

/** The longest heading a document takes (`documentBlockSchema`'s `short`). */
const headingMostChars = 200;

export function trimmedSpec(input: {
  /** The format the job made it in. */
  readonly format: string;
  /** Its title as the file was made with it, which the renderer writes again. */
  readonly title: string;
  /** Its read-back as the job's record holds it: its name, then its lines. */
  readonly readBack: string;
  /** The parts its check cut, by identity (`ReadBackPart.id`), with the words each was judged as. */
  readonly cut: readonly { readonly id: string; readonly text: string }[];
  /**
   * Every part the judge was asked of, or code's own link check cut, by identity: a part not among
   * them never goes (RSA102).
   */
  readonly judged: ReadonlySet<string>;
  /** Lines our code writes on every file (its label), which the renderer writes again. */
  readonly ours: readonly string[];
  /** The one line at its end that says what was left out and why. */
  readonly leftOut: string;
}):
  | {
      readonly spec: DocumentSpec;
      /** Every word the file made again may hold, in order (`holdsOnly`). */
      readonly kept: readonly string[];
    }
  | undefined {
  if (input.format !== "pdf" && input.format !== "docx") return undefined;
  const { lines } = readBackLines(input.readBack, input.ours);
  if (lines.some(({ kind }) => kind === "cut")) return undefined;
  const parts = lines.flatMap((line) => line.parts);
  const gone = new Set(input.cut.map(({ id }) => id));
  // Each cut part is found again exactly once, as the words it was judged as; else nothing says
  // what the file made again would hold (closed).
  for (const { id, text } of input.cut) {
    const found = parts.filter((part) => part.id === id);
    if (found.length !== 1 || found[0]?.text !== text) return undefined;
  }
  // Every part that would go was judged and kept: none goes that no check read (RSA102).
  const goes = (id: string) => input.judged.has(id) && !gone.has(id);
  // Its title is the file's own name, written again by the renderer: one cut, never judged, or not
  // the title it was made with leaves nothing to call it (closed).
  const title = parts.find(({ kind }) => kind === "title");
  if (
    title === undefined ||
    !goes(title.id) ||
    lettersOf(title.text) !== lettersOf(input.title)
  ) {
    return undefined;
  }
  const blocks: DocumentBlock[] = [];
  const kept: string[] = [input.title];
  for (const line of lines) {
    if (line.kind === "heading") {
      const [heading] = line.parts;
      if (heading === undefined || gone.has(heading.id)) continue;
      if (!goes(heading.id)) return undefined;
      blocks.push(
        heading.text.length <= headingMostChars
          ? { type: "heading", text: heading.text, level: 2 }
          : { type: "paragraph", text: heading.text }
      );
      kept.push(heading.text);
      continue;
    }
    if (line.kind !== "row" && line.kind !== "text") continue;
    // A row goes whole or not at all: its label never stands alone (RSA102).
    const left =
      line.kind === "row" && line.parts.some(({ id }) => gone.has(id))
        ? []
        : line.parts.filter(({ id }) => !gone.has(id));
    if (left.length === 0) continue;
    if (left.some(({ id }) => !goes(id))) return undefined;
    const text = left.map((part) => part.text).join(" ");
    blocks.push({ type: "paragraph", text });
    kept.push(text);
  }
  // Nothing checkable left beside its headings and sources: it is held whole (closed).
  const statements = new Set(
    parts
      .filter(({ kind }) => kind === "statement" || kind === "row")
      .map(({ id }) => id)
  );
  const anyKept = lines.some(
    (line) =>
      (line.kind === "row" || line.kind === "text") &&
      line.parts.some(({ id }) => statements.has(id) && !gone.has(id)) &&
      !(line.kind === "row" && line.parts.some(({ id }) => gone.has(id)))
  );
  if (!anyKept) return undefined;
  const spec = documentSpecSchema.safeParse({
    format: input.format,
    title: input.title,
    blocks: [...blocks, { type: "note", text: input.leftOut }],
  });
  return spec.success
    ? { spec: spec.data, kept: [...kept, input.leftOut] }
    : undefined;
}

/** Letters and digits alone, run together: words as they read, however their lines wrap. */
function squash(text: string) {
  return lettersOf(text).replaceAll(" ", "");
}

/**
 * Whether a file made again holds exactly what was judged and kept, and nothing else (RSA102): its
 * read-back, once our label (a PDF's footer with its page counter, wherever a page ends) and the
 * byline the renderer writes under its title are set aside, is the kept words in order, letter for
 * letter, however its lines wrap. Nothing in it is judged anew by its letters: a line never judged
 * or one the judge cut is simply not among the kept, and the file is held whole.
 */
export function holdsOnly(input: {
  readonly readBack: string;
  readonly kept: readonly string[];
  readonly ours: readonly string[];
  /** When it was made, for the byline the renderer writes under its title. */
  readonly createdAt: number;
}) {
  let read = ` ${lettersOf(input.readBack)} `;
  for (const label of input.ours.map(lettersOf).filter((one) => one !== "")) {
    read = read.replaceAll(
      new RegExp(String.raw` ${label}(?: \d+ \d+)?(?= )`, "gu"),
      ""
    );
  }
  const [title = "", ...rest] = input.kept;
  const day = new Date(input.createdAt).toISOString().slice(0, 10);
  const expected = [title, day, ...rest].map(squash).join("");
  return read.replaceAll(" ", "") === expected;
}

/**
 * The name the file made again goes by: the job's own name with "-edited" before its format, so
 * it is never read as the draft its read-back names, and a retry finds it rather than make another.
 */
export function trimmedName(name: string) {
  const dot = name.lastIndexOf(".");
  return dot <= 0
    ? `${name}-edited`
    : `${name.slice(0, dot)}-edited${name.slice(dot)}`;
}
