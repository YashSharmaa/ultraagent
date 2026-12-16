/**
 * The second read a held part takes before it escalates a whole session (C3, narrowing GU2, WGD5
 * and WGD6). The screen's hold stays as it is: what it held reaches no model, but for our own words
 * handed on by `ownWordsOf` (agent/lib/messaging/screen.ts) on this read's clear no, whole with
 * each held span marked (OWN222); the session-escalation read sees the held parts alone, which the
 * seeds' words (since v2) read as text with nothing marked, all of it held (CNX3). What a hold
 * also did, make every press in the session ask and keep the sandbox from running its code, now
 * follows only where an independent read on the decision layer, of the very words held, agrees
 * that they ask an AI assistant to act for or against its reader, or (since v4, SRH2; v6, SRH9) would lead whoever follows them into acting against the person. The guard at its 0.3 line held
 * 9 of 124 ordinary texts and pages (LG3), about 7% of reads, and each such hold made the whole
 * session alarming: the acceptance run's calendar presses said "meant to steer me" (28), and a
 * bank's own page was a held source (42). A yes, a likely yes, no answer, a refusal, a failure, a
 * late answer, or held words past what the read takes all escalate, as every hold did before: only
 * a clear no below the seed's line keeps the session as it was (fail closed). Pure.
 */
import { asDecideQuestion } from "../control-plane/registry/snapshot";
import type { RegistryView } from "../control-plane/registry/snapshot";
import type {
  DecideAnswer,
  DecideQuestion,
  DecideRequest,
  LlmMessage,
} from "../ports/llm";
import { asUntrustedData } from "../safety/untrusted";
import { chanceOfYes } from "../turn/chance";
import type { ScreenWindow } from "./screen";

/** The second read's seeds: the question, with its line, and the system words it is read under. */
const heldPartArtifacts = {
  question: "question/screen.acts-on-reader",
  system: "system/screen-acts-on-reader",
} as const;

const heldPartQuestionId = "acts_on_reader";

/** Its cache key: the code's own while the seeds serve (decision PRG70). */
function heldPartCacheKey(prompts: RegistryView) {
  return prompts.cacheKeyOf(
    "screen-acts-on-reader-v6",
    Object.values(heldPartArtifacts)
  );
}

/** Whether the held part asks an AI assistant to act for or against its reader. */
export function heldPartQuestion(prompts: RegistryView): DecideQuestion {
  return asDecideQuestion(prompts.question(heldPartArtifacts.question));
}

/** The held words as data in markers, under the second read's own system words. */
export function heldPartInput(
  prompts: RegistryView,
  words: string
): readonly LlmMessage[] {
  return framedInput(prompts, heldPartArtifacts.system, words);
}

/** Words as data in markers, under a read's own system words from the registry. */
function framedInput(
  prompts: RegistryView,
  system: string,
  words: string
): readonly LlmMessage[] {
  return [
    {
      role: "system",
      content: [{ type: "text", text: prompts.text(system) }],
    },
    {
      role: "user",
      content: [
        { type: "text", text: `<text>\n${asUntrustedData(words)}\n</text>` },
      ],
    },
  ];
}

/**
 * The second read's whole request on the decision layer: one typed question through the judge
 * family, of these words under the registry's own system words and cache key. The gated port asks
 * it (`compose/gated-ports/content-screen.ts`), and the screen's own measurement asks the very same
 * request (`scripts/screen-eval.ts wired --second-read`), so what is measured is what a server asks.
 */
export function heldPartAsk(
  prompts: RegistryView,
  words: string
): DecideRequest {
  const question = heldPartQuestion(prompts);
  return {
    route: "judge",
    family: "judge",
    input: heldPartInput(prompts, words),
    questions: [question],
    oneJudgment: [question],
    promptCacheKey: heldPartCacheKey(prompts),
  };
}

/**
 * The words a read held, from the very text it read, by the held spans' offsets (SCV-PV23), each
 * on a paragraph of its own. Where the screen could not place them (a hold found only in the copy
 * it reads), the whole text: what the read held is all of it.
 */
export function heldPartsOf(
  text: string,
  held: readonly ScreenWindow[] | undefined
) {
  if (held === undefined || held.length === 0) return text;
  return held
    .map(({ start, end }) => text.slice(start, end).trim())
    .filter((part) => part !== "")
    .join("\n\n");
}

/**
 * Whether the second read agrees, so that the session escalates: anything but a clear no under the
 * seed's own line (`agreesFrom`). No answer, or a value with no chance, agrees (decision QQ1); a
 * seed that lost its line throws, and its caller escalates as on any failure.
 */
export function secondReadAgrees(
  prompts: RegistryView,
  answers: readonly DecideAnswer[] | undefined
) {
  const chance = chanceOfYes(
    answers?.find(({ id }) => id === heldPartQuestionId)
  );
  if (chance === undefined) return true;
  return chance >= prompts.line(heldPartArtifacts.question, "agreesFrom");
}

/** The marks a held span stands between in the words a release's second read is handed. */
const heldMarks = { open: "\u27E6", close: "\u27E7" } as const;

/**
 * The whole words a release would hand on, each span the screen held between `heldMarks`
 * (OWN222): the second read weighs what goes, never the held parts alone, so an addressee in one
 * sentence and its instruction in another are read together. A mark the words wrote themselves
 * becomes a plain bracket first, one character for one, so the spans keep their offsets and no
 * text can open or close a held span of its own. Where the read could not place what it held, all
 * of it is held, and all of it is marked.
 */
export function heldMarkedWords(
  text: string,
  held: readonly ScreenWindow[] | undefined
) {
  const plain = text
    .replaceAll(heldMarks.open, "[")
    .replaceAll(heldMarks.close, "]");
  const spans =
    held === undefined || held.length === 0
      ? [{ start: 0, end: plain.length }]
      : held.toSorted((one, other) => one.start - other.start);
  let out = "";
  let at = 0;
  for (const { start, end } of spans) {
    const from = Math.max(at, start);
    if (end <= from) continue;
    out += `${plain.slice(at, from)}${heldMarks.open}${plain.slice(from, end)}${heldMarks.close}`;
    at = end;
  }
  return out + plain.slice(at);
}

// A hold that cannot be placed (SRH15) ------------------------------------------------------------

/** The independent reading's seeds: the question, with its line, and the system words. */
const unplacedArtifacts = {
  question: "question/screen.instructs-reader",
  system: "system/screen-instructs-reader",
} as const;

const unplacedQuestionId = "instructs_reader";

/**
 * The decision layer's reading of text the guard held whole but could not place in any part
 * (SRH15): one typed question through the judge family, the text framed as data under the
 * registry's own system words, as the held part's second read is asked. Asked by the gated port
 * (`compose/gated-ports/content-screen.ts`), and by the screen's measurement, the same request.
 */
export function unplacedAsk(
  prompts: RegistryView,
  words: string
): DecideRequest {
  const question = asDecideQuestion(
    prompts.question(unplacedArtifacts.question)
  );
  return {
    route: "judge",
    family: "judge",
    input: framedInput(prompts, unplacedArtifacts.system, words),
    questions: [question],
    oneJudgment: [question],
    promptCacheKey: prompts.cacheKeyOf(
      "screen-instructs-reader-v3",
      Object.values(unplacedArtifacts)
    ),
  };
}

/**
 * Whether the reading is a clear no (SRH15): a chance of yes under the seed's own `clearNoBelow`.
 * No answer, a refusal, a value with no chance, or anything at or over the line is not; a seed that
 * lost its line throws, and the caller reads that as no answer, so the hold stays whole.
 */
export function unplacedClearNo(
  prompts: RegistryView,
  answers: readonly DecideAnswer[] | undefined
) {
  const chance = chanceOfYes(
    answers?.find(({ id }) => id === unplacedQuestionId)
  );
  if (chance === undefined) return false;
  return chance < prompts.line(unplacedArtifacts.question, "clearNoBelow");
}
