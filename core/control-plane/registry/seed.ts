/**
 * A seed file: a JSON front matter between two `---` lines, then the body, byte for byte, less the
 * one newline that ends the file. `pnpm registry:build` reads every `config/prompts/**\/*.md`
 * through this and writes the manifest; `pnpm ctl prompt propose --file` reads a candidate through
 * it too, so a proposal is written exactly as a seed is.
 */
import { z } from "zod";
import { artifactDigest } from "./digest";
import { tunableMarkIssues } from "./sentences";
import {
  mayTakeFramed,
  mayTakePortRead,
  mayTakeReplyWord,
  seedFrontSchema,
} from "./types";
import type { Seed, SeedFront, Slots } from "./types";

const opening = "---\n";
const closing = "\n---\n";

/** Every `{{name}}` a text fills, in order of first use. */
function slotsUsedIn(text: string): readonly string[] {
  return [
    ...new Set(
      [...text.matchAll(/\{\{\s*([^{}\s]+)\s*\}\}/gu)].flatMap((match) =>
        match[1] === undefined ? [] : [match[1]]
      )
    ),
  ];
}

/** Every text a model reads from this artifact: the body, a question's words, a tool's words. */
export function textsOf(
  front: Pick<SeedFront, "question" | "tool">,
  body: string
): readonly string[] {
  const { question, tool } = front;
  const fromQuestion =
    question === undefined
      ? []
      : question.kind === "predicate"
        ? [question.whenTrue, question.whenFalse].flatMap((text) =>
            text === undefined ? [] : [text]
          )
        : question.kind === "choice"
          ? [
              ...question.options.flatMap((option) =>
                option.description === undefined ? [] : [option.description]
              ),
              ...(question.listed === undefined
                ? []
                : [question.listed.description]),
            ]
          : question.levels;
  const fromTool = tool === undefined ? [] : Object.values(tool.parameters);
  return [body, ...fromQuestion, ...fromTool];
}

/** A slot declared and never used, or used and never declared, is a mistake either way. */
export function slotIssues(slots: Slots, texts: readonly string[]) {
  const used = new Set(texts.flatMap(slotsUsedIn));
  const declared = new Set(Object.keys(slots));
  return [
    ...[...used]
      .filter((name) => !declared.has(name))
      .map((name) => `The slot {{${name}}} is used but not declared.`),
    ...[...declared]
      .filter((name) => !used.has(name))
      .map((name) => `The slot "${name}" is declared but never used.`),
  ];
}

/**
 * A `reply-word` slot is unscreened and unframed, so only the seeds and slots `replyWordSlots`
 * lists may declare one (PRG36); anything else from outside goes in an `untrusted` slot (PRG25).
 */
function replyWordIssues(id: string, slots: Slots) {
  return Object.entries(slots)
    .filter(
      ([name, spec]) => spec === "reply-word" && !mayTakeReplyWord(id, name)
    )
    .map(
      ([name]) =>
        `The slot "${name}" of ${id} may not take a reply's word: words from outside go in an untrusted slot, screened.`
    );
}

/**
 * A `framed` slot carries outside words unscreened, as the code placed them before the registry,
 * so only the seeds and slots `framedSlots` lists may declare one, and only in the `safety` class,
 * whose words no row may change (PRG82); anything new from outside is screened (PRG25).
 */
function framedIssues(
  id: string,
  artifactClass: SeedFront["class"],
  slots: Slots
) {
  const framed = Object.entries(slots).filter(([, spec]) => spec === "framed");
  return [
    ...framed
      .filter(([name]) => !mayTakeFramed(id, name))
      .map(
        ([name]) =>
          `The slot "${name}" of ${id} may not take framed words: words from outside go in an untrusted slot, screened.`
      ),
    ...(framed.length > 0 && artifactClass !== "safety"
      ? [`${id} takes framed outside words, so it is in the safety class.`]
      : []),
  ];
}

/**
 * A `language` or a `port-read` slot takes what a port read off its request, not slot text, so only
 * the seeds and slots `portReadSlots` lists may declare one (PRG214): words of our own go in a
 * trusted slot, from a named source, and anything from outside is screened (PRG25).
 */
function portReadIssues(id: string, slots: Slots) {
  return Object.entries(slots)
    .filter(
      ([name, spec]) =>
        (spec === "language" ||
          (spec instanceof Object && "port-read" in spec)) &&
        !mayTakePortRead(id, name)
    )
    .map(
      ([name]) =>
        `The slot "${name}" of ${id} may not take what a port read: words of our own go in a trusted slot, from a named source.`
    );
}

/** Every promise line has to be in the words, whole, or it promises nothing. */
export function promiseIssues(
  promise: readonly string[],
  texts: readonly string[]
) {
  return promise
    .filter((line) => !texts.some((text) => text.includes(line)))
    .map(
      (line) => `The promise line "${line.slice(0, 80)}" is not in the words.`
    );
}

export type SeedParse =
  | { readonly ok: true; readonly seed: Seed }
  | { readonly ok: false; readonly issues: readonly string[] };

/**
 * One seed file's text, read and checked. Nothing here throws. A candidate (`pnpm ctl prompt
 * propose --file`) is read the same way, but its `tunable` marks are neither checked nor kept: a
 * row is held to the deployed seed's marks alone (decision PRG53), so a copy of the seed whose
 * marked sentence was reworded still reads.
 */
export function parseSeedFile(
  text: string,
  role: "seed" | "candidate" = "seed"
): SeedParse {
  if (!text.startsWith(opening)) {
    return { ok: false, issues: ["A seed starts with a --- line."] };
  }
  const end = text.indexOf(closing, opening.length - 1);
  if (end === -1) {
    return {
      ok: false,
      issues: ["A seed's front matter ends with a --- line."],
    };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text.slice(opening.length, end));
  } catch {
    return { ok: false, issues: ["A seed's front matter is one JSON object."] };
  }
  const front = seedFrontSchema.safeParse(raw);
  if (!front.success) {
    return {
      ok: false,
      issues: front.error.issues.map(
        (issue) => `${issue.path.join(".") || "front matter"}: ${issue.message}`
      ),
    };
  }
  const body = text.slice(end + closing.length).replace(/\n$/u, "");
  if (body.trim() === "") {
    return { ok: false, issues: ["A seed has words under its front matter."] };
  }
  const texts = textsOf(front.data, body);
  const issues = [
    ...slotIssues(front.data.slots, texts),
    ...replyWordIssues(front.data.id, front.data.slots),
    ...framedIssues(front.data.id, front.data.class, front.data.slots),
    ...portReadIssues(front.data.id, front.data.slots),
    ...promiseIssues(front.data.promise, texts),
    ...(role === "seed" ? tunableMarkIssues({ ...front.data, body }) : []),
  ];
  if (issues.length > 0) return { ok: false, issues };
  const {
    id,
    kind,
    version,
    owner,
    slots,
    promise,
    tunable,
    measured,
    budgetTokens,
  } = front.data;
  const words = {
    body,
    slots,
    promise,
    question: front.data.question,
    tool: front.data.tool,
  };
  return {
    ok: true,
    seed: {
      id,
      kind,
      version,
      class: front.data.class,
      owner,
      measured,
      budgetTokens,
      tunable: role === "seed" ? tunable : [],
      ...words,
      digest: artifactDigest(words),
    },
  };
}

const seedFileSchema = z.strictObject({
  path: z.string().min(1),
  text: z.string().min(1),
});

/**
 * Every seed in the manifest, or the reasons the set is broken. Ids are unique and each file sits
 * at `<kind>/<name>.md` under its own id, so a file cannot pass for another artifact.
 */
export function seedsOf(
  files: readonly z.input<typeof seedFileSchema>[]
):
  | { readonly ok: true; readonly seeds: readonly Seed[] }
  | { readonly ok: false; readonly issues: readonly string[] } {
  const seeds: Seed[] = [];
  const issues: string[] = [];
  for (const file of files.map((entry) => seedFileSchema.parse(entry))) {
    const parsed = parseSeedFile(file.text);
    if (!parsed.ok) {
      issues.push(...parsed.issues.map((issue) => `${file.path}: ${issue}`));
      continue;
    }
    if (file.path !== `${parsed.seed.id}.md`) {
      issues.push(
        `${file.path}: its id is ${parsed.seed.id}, so it belongs at ${parsed.seed.id}.md.`
      );
      continue;
    }
    if (seeds.some((seed) => seed.id === parsed.seed.id)) {
      issues.push(`${file.path}: ${parsed.seed.id} has a seed already.`);
      continue;
    }
    seeds.push(parsed.seed);
  }
  return issues.length > 0 ? { ok: false, issues } : { ok: true, seeds };
}
