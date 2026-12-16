/**
 * What is still being carried for someone. A model answering a text has better things to do than
 * file a note, and a note it forgets is a promise nobody can find later, so this is read after
 * each turn, off the path a reply takes, on the cheap route: what the exchange left unfinished,
 * what it finished or called off, and a closed list of how they like to work. Pure, so what comes
 * back can be checked here whatever a model wrote. See docs/architecture.md section 14.
 */
import { z } from "zod";
import type { DecideAnswer, LlmMessage } from "../ports/llm";
import type { RegistryView } from "../control-plane/registry/snapshot";
import { openWork, openWorkThresholds } from "../turn/questions";
import { asUntrustedData } from "../safety/untrusted";
import { datesIn } from "../actions/values";
import { objectInReply } from "./model-reply";
import { plainNote } from "../rights/memory";
import { labelsMatch } from "../errands/model";
import { isLearnedPreference } from "./learned";
import type { LearnedPreference } from "./learned";

const maxLines = 12;
const maxLineChars = 400;
/** One exchange does not start more than this many things. */
const maxNew = 2;
const maxTitleChars = 100;
const maxNextChars = 200;
/** Their words for when it is due, as they said it: "Friday", "5 Dec", "kal" (ON-DUE-OWED). */
const maxDueChars = 40;
/** Who is owed it, beside them and the assistant: "Raj", "their landlord". */
const maxOwedToChars = 60;

/** An item that has ended, said beside it so the model never reads it as new work (XB5). */
const endedStatuses: ReadonlySet<string> = new Set([
  "done",
  "failed",
  "cancelled",
]);

export interface CarriedItem {
  readonly id: string;
  readonly title: string | undefined;
  readonly status?: string | undefined;
}

export function openLoopMessages(
  prompts: RegistryView,
  input: {
    readonly carried: readonly CarriedItem[];
    /** The end of the conversation, oldest first. */
    readonly lines: readonly string[];
  }
): readonly LlmMessage[] {
  const list =
    input.carried.length === 0
      ? "The list is empty."
      : input.carried
          .map(
            ({ id, title, status }) =>
              `${id}: ${title ?? ""}${status !== undefined && endedStatuses.has(status) ? ` (${status})` : ""}`
          )
          .join("\n");
  const lines = input.lines
    .slice(-maxLines)
    .map((line) => line.slice(0, maxLineChars))
    .join("\n");
  return [
    {
      role: "system",
      content: [{ type: "text", text: prompts.text("system/open-loops") }],
    },
    {
      role: "user",
      content: [
        {
          type: "text",
          text: asUntrustedData(
            `The list:\n${list}\n\nThe conversation, oldest first:\n${lines}`
          ),
        },
      ],
    },
  ];
}

const readingSchema = z.looseObject({
  open: z
    .array(
      z.looseObject({
        title: z.string().catch(""),
        next: z.string().catch(""),
        waiting_on: z.string().catch("assistant"),
        due: z.string().catch(""),
        owed_to: z.string().catch(""),
      })
    )
    .catch([]),
  done: z.array(z.string()).catch([]),
  cancelled: z.array(z.string()).catch([]),
  learned: z.string().nullable().catch(null),
});

interface NewLoop {
  readonly title: string;
  readonly next: string;
  readonly waiting: boolean;
  /**
   * Their words for when it is due, never a date: code reads the day from these on their clock
   * (`datesIn`), and a phrase it cannot read keeps no day (ON-DUE-OWED).
   */
  readonly due?: string | undefined;
  /** Who is owed it, besides them and the assistant, in their words. */
  readonly owedTo?: string | undefined;
}

export interface OpenLoopReading {
  readonly open: readonly NewLoop[];
  readonly done: readonly string[];
  readonly cancelled: readonly string[];
  readonly learned: LearnedPreference | undefined;
}

const nothingNew: OpenLoopReading = Object.freeze({
  open: [],
  done: [],
  cancelled: [],
  learned: undefined,
});

/**
 * What a model said, cut down to what it may say. An id nobody listed means nothing, and a title
 * that names something on the list, however it is worded, is that thing again and not new work:
 * "Delhi Sydney Friday flight" beside the job "Delhi to Sydney Friday flight" is that job (XB5).
 */
export function readOpenLoops(
  text: string,
  carried: readonly CarriedItem[]
): OpenLoopReading {
  const parsed = objectInReply(readingSchema, text);
  if (parsed === undefined) return nothingNew;
  const known = new Set(carried.map(({ id }) => id));
  const titles = carried.flatMap(({ title }) =>
    title === undefined || title === "" ? [] : [title]
  );
  const { open, done, cancelled, learned } = parsed;
  const fresh: NewLoop[] = [];
  for (const {
    title,
    next,
    waiting_on: waitingOn,
    due,
    owed_to: owedTo,
  } of open) {
    const dueWords = plainNote(due).slice(0, maxDueChars);
    const owedWords = plainNote(owedTo).slice(0, maxOwedToChars);
    const loop: NewLoop = {
      title: plainNote(title).slice(0, maxTitleChars),
      next: plainNote(next).slice(0, maxNextChars),
      waiting: waitingOn === "them",
      due: dueWords === "" ? undefined : dueWords,
      owedTo: owedWords === "" ? undefined : owedWords,
    };
    const repeats = [...titles, ...fresh.map((one) => one.title)].some(
      (other) => labelsMatch(other, loop.title)
    );
    if (loop.title !== "" && !repeats) fresh.push(loop);
  }
  return {
    open: fresh.slice(0, maxNew),
    done: done.filter((id) => known.has(id)),
    cancelled: cancelled.filter((id) => known.has(id) && !done.includes(id)),
    learned:
      learned !== null && isLearnedPreference(learned) ? learned : undefined,
  };
}

const twoDigits = (value: number) => String(value).padStart(2, "0");

/**
 * A day of the month said on its own, as a model copies "20th" out of "due the 20th". In free text
 * `datesIn` reads an ordinal only beside a word that makes it a day ("the 20th", "by 20th"), so "my
 * 20th birthday" is no date; a due phrase names a day by what it is, so it reads as "the 20th"
 * (decision B4Y: "20th" kept no day on the live reader's run).
 */
const dayOfMonthAlone = /^\d{1,2}(?:st|nd|rd|th)$/iu;

/**
 * The day their words for a due date name, on their clock, as YYYY-MM-DD: exactly one day, read by
 * code (`datesIn`), and never a date a model wrote. Words that name no day, or more than one ("from
 * Monday to Thursday"), keep none, so a wrong day is never shown as fact (ON-DUE-OWED).
 */
export function dueDayOf(
  words: string,
  input: {
    readonly now: number;
    readonly zone: string;
    readonly dayFirst: boolean;
  }
) {
  const said = words.trim();
  const days = datesIn(
    dayOfMonthAlone.test(said) ? `the ${said}` : words,
    input.now,
    input.zone,
    input.dayFirst
  );
  const [only] = days;
  if (days.length !== 1 || only === undefined) return undefined;
  return `${String(only.year)}-${twoDigits(only.month)}-${twoDigits(only.day)}`;
}

/** An id for a new item, readable where its title can be and unique to its turn either way. */
export function loopId(title: string, turnKey: string) {
  const words = title
    .toLowerCase()
    .normalize("NFKD")
    .replaceAll(/[^a-z0-9]+/gu, "-")
    .replaceAll(/^-+|-+$/gu, "")
    .slice(0, 50)
    .replaceAll(/-+$/gu, "");
  const number = turnKey.replaceAll(/\D/gu, "").slice(-12) || "0";
  return `${words || "open"}-${number}`;
}

/** The same evidence for the decision model's two questions, with the list as `carried`. */
export function openWorkInput(input: {
  readonly carried: readonly CarriedItem[];
  readonly lines: readonly string[];
  /** The moments still to come, numbered, where the same request asks whether one is called off. */
  readonly comingUp?: string | undefined;
}): readonly LlmMessage[] {
  const list =
    input.carried.length === 0
      ? "(empty)"
      : input.carried.map(({ title }) => `- ${title ?? ""}`).join("\n");
  const lines = input.lines
    .slice(-maxLines)
    .map((line) => line.slice(0, maxLineChars))
    .join("\n");
  return [
    {
      role: "user",
      content: [
        {
          type: "text",
          text: `<carried>\n${asUntrustedData(list)}\n</carried>\n<conversation>\n${asUntrustedData(lines)}\n</conversation>${input.comingUp === undefined ? "" : `\n<coming_up>\n${asUntrustedData(input.comingUp)}\n</coming_up>`}`,
        },
      ],
    },
  ];
}

/**
 * | changes open work | learned, likeliest at .7 or more | outcome                         |
 * | under .2          | a preference                     | no model, and that is noted     |
 * | under .2          | nothing, or unsure               | no model, nothing noted         |
 * | .2 or more        | any                              | the model writes what is open   |
 * | nobody answered   |                                  | the model, as if never asked    |
 */
export function readOpenWork(answers: readonly DecideAnswer[] | undefined) {
  const changes = answers?.find(({ id }) => id === openWork.changes);
  const chance =
    changes && !changes.refused
      ? (changes.probability ?? (changes.value === true ? 1 : undefined))
      : undefined;
  const learnedAnswer = answers?.find(({ id }) => id === openWork.learned);
  const value = z.string().catch("").parse(learnedAnswer?.value);
  const sure =
    (learnedAnswer?.options?.[value] ?? learnedAnswer?.probability ?? 0) >=
    openWorkThresholds.learnedFrom;
  const learned: LearnedPreference | undefined =
    sure && isLearnedPreference(value) ? value : undefined;
  return {
    askModel: chance === undefined || chance >= openWorkThresholds.skipBelow,
    learned,
  };
}
