/**
 * What a person can say about their errands with no model reading it (decisions ER2 and ER3): a
 * whole message naming one by its handle ("cancel #2", "#3 pause", "resume #3"), or by its own
 * words with what it is ("cancel the Tokyo one", "pause the fare watch"), or "keep going". Anything
 * worded another way reaches a model, which has `errand_control` for it. A name is read against
 * the labels of what is open, and acts only when exactly one errand answers to it, so a wrong guess
 * is never made in code. Pure.
 */
import { asDecideQuestion } from "../control-plane/registry/snapshot";
import type { RegistryView } from "../control-plane/registry/snapshot";
import type { DecideAnswer, DecideQuestion } from "../ports/llm";
import { yesFrom } from "../turn/chance";
import type { ErrandCopy } from "./copy";
import { errandHasEnded, handleText } from "./model";
import type { ErrandView } from "./model";
import { elapsedText, whenText } from "./note";
import { statusWordsIn } from "./status-language";

export type ErrandVerb = "cancel" | "pause" | "resume" | "keep_going";

export type ErrandCommand =
  | {
      readonly kind: "by_handle";
      readonly verb: ErrandVerb;
      readonly handle: number;
    }
  | {
      readonly kind: "by_name";
      readonly verb: ErrandVerb;
      readonly name: string;
    }
  /** "keep going", "carry on": the newest job that stopped short. */
  | { readonly kind: "keep_going" };

const verbs: readonly (readonly [RegExp, ErrandVerb])[] = [
  [/^(?:cancel|stop|drop|kill|end|scrap|abort|remove|delete)$/iu, "cancel"],
  [/^(?:pause|hold|freeze|park)$/iu, "pause"],
  [/^(?:resume|unpause|un-pause|continue|restart)$/iu, "resume"],
  [/^(?:keep going(?: with| on)?|carry on(?: with)?|pick up)$/iu, "keep_going"],
];

function verbOf(word: string): ErrandVerb | undefined {
  const said = word.trim().replaceAll(/\s+/gu, " ");
  return verbs.find(([pattern]) => pattern.test(said))?.[1];
}

const verbWords =
  "cancel|stop|drop|kill|end|scrap|abort|remove|delete|pause|hold|freeze|park|resume|unpause|un-pause|continue|restart|keep going(?: with| on)?|carry on(?: with)?|pick up";
const handleWords = String.raw`(?:#\s?|(?:job|errand|task|number|no\.?)\s*#?\s?)(\d{1,5})`;
const end = String.raw`(?:\s+(?:please|pls|plz|now))?[\s.!]*$`;

/** "cancel #2", "pause job 3", "resume number 4". */
const verbThenHandle = new RegExp(
  String.raw`^(${verbWords})\s+${handleWords}${end}`,
  "iu"
);
/** "#2 cancel", "#3 pause it", "#4: resume". */
const handleThenVerb = new RegExp(
  String.raw`^#\s?(\d{1,5})[\s,:-]*(${verbWords})(?:\s+(?:it|that|this|one))?${end}`,
  "iu"
);
/** What an errand is called after its name: "the Tokyo one", "the fare watch". */
const kindWords =
  "one|job|errand|task|search|research|watch|alert|reminder|routine|check|part|bit|thing";
/** "cancel the Tokyo one", "pause the fare watch", "stop the bag search". */
const verbThenName = new RegExp(
  String.raw`^(${verbWords})\s+(?:the\s+|my\s+|that\s+)?(.{1,48}?)\s+(?:${kindWords})${end}`,
  "iu"
);
/** "keep going", "carry on", "keep looking", and with nothing more. */
const keepGoing =
  /^(?:keep going|keep at it|carry on|go on|keep looking|keep searching|keep digging|don'?t stop|continue|continue please|yes keep going|ok keep going|okay keep going)[\s.!]*$/iu;

export function readErrandWords(text: string): ErrandCommand | undefined {
  const said = text.trim().replaceAll(/\s+/gu, " ");
  if (said.length === 0 || said.length > 80) return undefined;
  const first = verbThenHandle.exec(said);
  if (first?.[1] && first[2]) {
    const verb = verbOf(first[1]);
    if (verb) return { kind: "by_handle", verb, handle: Number(first[2]) };
  }
  const second = handleThenVerb.exec(said);
  if (second?.[1] && second[2]) {
    const verb = verbOf(second[2]);
    if (verb) return { kind: "by_handle", verb, handle: Number(second[1]) };
  }
  if (keepGoing.test(said)) return { kind: "keep_going" };
  const named = verbThenName.exec(said);
  if (named?.[1] && named[2]) {
    const verb = verbOf(named[1]);
    const name = named[2].trim();
    // "cancel that one" and "stop this job" name nothing; the plain cancel reads those.
    if (
      verb &&
      !/^(?:that|this|it|the|last|other|first|second)$/iu.test(name)
    ) {
      return { kind: "by_name", verb, name };
    }
  }
  return undefined;
}

const fillerWords: ReadonlySet<string> = new Set([
  "the",
  "a",
  "an",
  "my",
  "our",
  "your",
  "that",
  "this",
  "for",
  "of",
  "on",
  "to",
  "in",
  "and",
]);

function wordsOf(text: string) {
  return text
    .toLowerCase()
    .normalize("NFKC")
    .split(/[^\p{L}\p{N}$₹€£]+/u)
    .filter((word) => word !== "" && !fillerWords.has(word));
}

/**
 * The one errand among these whose label holds every word of the name, as a word or the start of
 * one ("tokyo" in "Tokyo trip", "bag" in "laptop bags"). Nothing when none does, or more than one.
 */
export function errandNamed<T extends Pick<ErrandView, "label">>(
  errands: readonly T[],
  name: string
): T | undefined {
  const wanted = wordsOf(name);
  if (wanted.length === 0) return undefined;
  const matching = errands.filter((errand) => {
    const words = wordsOf(errand.label);
    return wanted.every((word) =>
      words.some((have) => have === word || have.startsWith(word))
    );
  });
  return matching.length === 1 ? matching[0] : undefined;
}

// Two asks in one, and the form they named -------------------------------------------------------

const separateAsksQuestionId = "parts_are_separate_asks";
const namedFormQuestionId = "asks_for_a_page_or_file";

const errandThresholds = { separateFrom: 0.7, namedFormFrom: 0.7 } as const;

/**
 * Asked beside the job's kind when a coordinator gave a job parts (GAP-14): two separate things
 * they want ("plan a Tokyo trip, and find the cheapest US LLC") are two errands, each with its own
 * #n, its own result and its own stop; pieces of one ask (one bank each) stay one job.
 */
export function separateAsksQuestion(prompts: RegistryView): DecideQuestion {
  return asDecideQuestion(prompts.question("question/errand.separate-asks"));
}

/**
 * Asked beside the job's kind (wave 6 leftover 3, S-22): they named the form the answer takes ("make
 * it a page", "put it in a doc", "as a spreadsheet"), and the form they named wins over a card.
 */
export function namedFormQuestion(prompts: RegistryView): DecideQuestion {
  return asDecideQuestion(prompts.question("question/errand.named-form"));
}

export function partsAreSeparateAsks(answers: readonly DecideAnswer[]) {
  return yesFrom(
    answers,
    separateAsksQuestionId,
    errandThresholds.separateFrom
  );
}

export function namedAPageForm(answers: readonly DecideAnswer[]) {
  return yesFrom(answers, namedFormQuestionId, errandThresholds.namedFormFrom);
}

/**
 * Whether their words could name a form at all: only then is the question asked of a job the
 * coordinator already named shopping. A pre-filter, never the decision.
 */
export function mightNameAForm(request: string) {
  return /\b(?:page|doc|docs|document|sheet|spreadsheet|excel|pdf|report|deck|slides|file|table)\b/iu.test(
    request
  );
}

/** One label per errand when a job's parts turn out to be separate asks. */
export function labelsForParts(
  label: string,
  parts: readonly string[]
): readonly string[] {
  const pieces = label
    .split(/\s*(?:,\s*and\s+|\s+and\s+|\s*&\s*|\s*\+\s*|,\s*)\s*/iu)
    .map((piece) => piece.trim())
    .filter((piece) => piece !== "");
  if (pieces.length === parts.length) {
    return pieces.map((piece) => piece.slice(0, 60));
  }
  return parts.map((part) => shortLabelOf(part));
}

/** A few words from the start of a part, cut at a word, for when nothing better names it. */
function shortLabelOf(part: string) {
  const line = part
    .replace(
      /^(?:please\s+)?(?:find|plan|compare|check|look up|research|get|work out)\s+/iu,
      ""
    )
    .replace(/^(?:a|an|the|me)\s+/iu, "")
    .replaceAll(/\s+/gu, " ")
    .trim();
  if (line.length <= 40)
    return line.replace(/[.,;:]+$/u, "") || part.slice(0, 40);
  const cut = line.slice(0, 40);
  const space = cut.lastIndexOf(" ");
  return `${(space > 12 ? cut.slice(0, space) : cut).replace(/[\s,;:.-]+$/u, "")}…`;
}

// What the door says ------------------------------------------------------------------------------

function fillErrand(
  template: string,
  values: Readonly<Record<string, string>>
) {
  return template.replaceAll(
    /\{\{(\w+)\}\}/gu,
    (whole, name: string) => values[name] ?? whole
  );
}

/** A line about one errand, from a template of `copy.errands`. */
export function errandLine(
  template: string,
  errand: Pick<ErrandView, "handle" | "label">,
  values: Readonly<Record<string, string>> = {}
) {
  return fillErrand(template, {
    handle: handleText(errand.handle),
    label: errand.label,
    ...values,
  });
}

/** Sites as one says them (SCP3): "a.com", "a.com and b.com", "a.com, b.com and c.com". */
export function siteList(sites: readonly string[]) {
  if (sites.length <= 1) return sites.join("");
  return `${sites.slice(0, -1).join(", ")} and ${sites.at(-1) ?? ""}`;
}

/** "#2, Tokyo trip" for each, joined as a person would list them. */
export function errandList(
  errands: readonly Pick<ErrandView, "handle" | "label">[]
) {
  const named = errands.map(
    (errand) => `${handleText(errand.handle)}, ${errand.label}`
  );
  if (named.length <= 1) return named.join("");
  return `${named.slice(0, -1).join("; ")} and ${named.at(-1) ?? ""}`;
}

const mostStatusLines = 8;

/**
 * "status" and "what are you working on?" (I-07, I-08): one line an open errand, by its #n, in
 * fixed words, with what a job has read, a watch's last value and when a routine next goes.
 */
export function errandStatusLines(
  errands: readonly ErrandView[],
  now: number,
  zone: string | undefined,
  english: ErrandCopy,
  /** The language they asked in, as `languageKeyOf` reads it (CV-7, decision KB9). */
  language?: string
): readonly string[] {
  const words = statusWordsIn(english, english.statusIn, language);
  const { copy } = words;
  const elapsedSaid = (ms: number) => words.elapsed(ms) ?? elapsedText(ms);
  const whenSaid = (at: number) =>
    words.when(at, now, zone) ?? whenText(at, now, zone);
  const open = errands
    .filter(({ state }) => !errandHasEnded(state))
    .toSorted((a, b) => a.handle - b.handle);
  const line = (errand: ErrandView) => {
    const say = (
      template: string,
      values: Readonly<Record<string, string>> = {}
    ) => errandLine(template, errand, values);
    if (errand.state === "paused") return say(copy.statusPaused);
    if (errand.state === "waiting") {
      return errand.question
        ? say(copy.statusAsking, { question: errand.question })
        : say(copy.statusLoop);
    }
    switch (errand.kind) {
      case "job": {
        const progress = errand.progress;
        if (progress?.stage === "queued") return say(copy.statusJobQueued);
        if (progress?.stage === "checking") return say(copy.statusJobChecking);
        const parts =
          progress?.partsTotal === undefined
            ? ""
            : `, ${fillErrand(copy.statusParts, {
                done: String(progress.partsDone ?? 0),
                total: String(progress.partsTotal),
              })}`;
        return `${say(copy.statusJob, {
          elapsed: elapsedSaid(now - (progress?.since ?? errand.createdAt)),
          sources: String(progress?.sourcesRead ?? 0),
        })}${parts}`;
      }
      case "watch":
        return errand.lastValue
          ? say(copy.statusWatchLast, { value: errand.lastValue })
          : say(copy.statusWatch);
      case "routine":
        if (errand.state === "running") return say(copy.statusRoutineRunning);
        return say(copy.statusRoutine, {
          when:
            errand.nextAt === undefined
              ? (words.nextTime ?? "at its next time")
              : whenSaid(errand.nextAt),
        });
      case "reminder":
        return say(copy.statusReminder, {
          when:
            errand.nextAt === undefined
              ? (words.set ?? "set")
              : whenSaid(errand.nextAt),
        });
      // A trip (9C) is ours to watch, never one waiting on them: its next flight where one is to
      // come (the live "status?" said a pinned trip was "waiting on you", XJ9).
      case "trip":
        return errand.detail === undefined
          ? say(copy.statusWatch)
          : say(copy.statusTrip, { detail: errand.detail });
      // An automation (8B): its next run, or watching for a place they named.
      case "automation":
        return errand.state === "watching" || errand.nextAt === undefined
          ? say(copy.statusWatch)
          : say(copy.statusRoutine, {
              when: whenSaid(errand.nextAt),
            });
      default:
        return errand.state === "running"
          ? say(copy.statusLoopOurs)
          : say(copy.statusLoop);
    }
  };
  if (open.length <= mostStatusLines) return open.map(line);
  const shown = open.slice(0, mostStatusLines - 1);
  return [
    ...shown.map(line),
    fillErrand(copy.statusMore, { count: String(open.length - shown.length) }),
  ];
}
