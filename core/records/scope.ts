/**
 * Whom a count of who went quiet includes (decisions QCN50 to QCN53, the founder's test of
 * 2026-12-04: "Who have I gone quiet with in the last three months?" listed cold recruiter and
 * course-seller mail beside real people, and he asked that the bot ask first). Three scopes, in the
 * order the question offers them: `in_touch`, people they have written to at least once in the
 * mail read (the default a person most likely means); `anyone`, everyone who wrote to them too,
 * first-time senders they never answered (the count as it was before this round); `everything`,
 * automated senders, sellers, lists and newsletters as well, each said as what it is.
 *
 * Two readings on the decision layer, each from the registry: whether their ask is a count of who
 * went quiet in their mail, and whether its words already say whom (`quietAskReading`); and, once
 * the question was put, which choice a typed answer means (`quietAnswerReading`). A tap, a number,
 * an ordinal or the start of a choice's own words is read here in code first (`quietPickOf`), as an
 * offer's picks are. Pure: the caller asks, and reads the answers back here.
 */
import { asDecideQuestion } from "../control-plane/registry/snapshot";
import type { RegistryView } from "../control-plane/registry/snapshot";
import type { ChannelId } from "../control-plane/types";
import type { DecideAnswer } from "../ports/llm";
import { chanceOfChosen, yesFrom } from "../turn/chance";

/** The scopes, in the order the question offers them: the first is the one most meant. */
export const quietScopes = ["in_touch", "anyone", "everything"] as const;
export type QuietScope = (typeof quietScopes)[number];

/** The count as it was before the question (QCN1): everyone who wrote, lists and machines out. */
export const quietScopeBefore: QuietScope = "anyone";

const asksArtifact = "question/quiet.asks";
const whomArtifact = "question/quiet.whom";
const answerArtifact = "question/quiet.answer";

const isScope = (value: unknown): value is QuietScope =>
  quietScopes.some((scope) => scope === value);

/**
 * The one reading of their ask (QCN50): whether it is a count of who went quiet in their own mail,
 * and whom their words already say, from their message alone. `ask` is undefined where it is no
 * such count (a count joined to their calendar, "who did I meet and never follow up with", is about
 * people by construction, and is none); `said` is the scope their words say, read at the seed's
 * line, else undefined, which asks.
 */
export function quietAskReading(
  prompts: RegistryView,
  input: {
    readonly message: string;
    /** The ask of the job just before this turn, which a short follow-up widens or narrows. */
    readonly earlier?: string | undefined;
    readonly channel?: ChannelId | undefined;
  }
) {
  const questions = [
    asDecideQuestion(prompts.question(asksArtifact)),
    asDecideQuestion(prompts.question(whomArtifact)),
  ];
  const request = {
    route: "triage" as const,
    family: "message" as const,
    channel: input.channel,
    input: [
      {
        role: "user" as const,
        content: [
          {
            type: "text" as const,
            text: JSON.stringify(
              input.earlier === undefined
                ? { message: input.message.slice(0, 3000) }
                : {
                    message: input.message.slice(0, 3000),
                    earlier: input.earlier.slice(0, 1000),
                  }
            ),
          },
        ],
      },
    ],
    questions,
    oneJudgment: questions,
    promptCacheKey: prompts.cacheKeyOf("quiet-scope-v1", [
      asksArtifact,
      whomArtifact,
    ]),
  };
  const read = (answers: readonly DecideAnswer[]) => {
    const quiet = yesFrom(
      answers,
      "asks_quiet",
      prompts.line(asksArtifact, "askFrom")
    );
    const whom = answers.find(({ id }) => id === "quiet_whom");
    const chance = chanceOfChosen(whom);
    const said =
      whom !== undefined &&
      isScope(whom.value) &&
      chance !== undefined &&
      chance >= prompts.line(whomArtifact, "saidFrom")
        ? whom.value
        : undefined;
    return { quiet, said };
  };
  return { request, read };
}

/**
 * The reading of a typed answer to the question (QCN51): which of the three choices it means, from
 * the question as it went and their answer alone. Undefined where it means none at the seed's line,
 * which starts nothing on it.
 */
export function quietAnswerReading(
  prompts: RegistryView,
  input: {
    readonly question: string;
    readonly choices: readonly string[];
    readonly reply: string;
    readonly channel?: ChannelId | undefined;
  }
) {
  const questions = [asDecideQuestion(prompts.question(answerArtifact))];
  const request = {
    route: "triage" as const,
    family: "message" as const,
    channel: input.channel,
    input: [
      {
        role: "user" as const,
        content: [
          {
            type: "text" as const,
            text: JSON.stringify({
              question: input.question.slice(0, 600),
              choices: input.choices.map((label, at) => ({
                choice: quietScopes[at],
                words: label,
              })),
              reply: input.reply.slice(0, 600),
            }),
          },
        ],
      },
    ],
    questions,
    oneJudgment: questions,
    promptCacheKey: prompts.cacheKeyOf("quiet-answer-v1", [answerArtifact]),
  };
  const read = (answers: readonly DecideAnswer[]): QuietScope | undefined => {
    const chosen = answers.find(({ id }) => id === "quiet_choice");
    const chance = chanceOfChosen(chosen);
    return chosen !== undefined &&
      isScope(chosen.value) &&
      chance !== undefined &&
      chance >= prompts.line(answerArtifact, "choiceFrom")
      ? chosen.value
      : undefined;
  };
  return { request, read };
}

/** Words as a choice is matched: lower case, letters, digits and spaces, one space apart. */
function plain(words: string) {
  return (
    words
      .normalize("NFKC")
      .toLowerCase()
      .replaceAll(/[’']/gu, "")
      // A vowel sign is part of its word (Devanagari), never a break in it.
      .replaceAll(/[^\p{L}\p{M}\p{N}]+/gu, " ")
      .trim()
  );
}

const ordinals: ReadonlyMap<string, number> = new Map([
  ["first", 1],
  ["1st", 1],
  ["second", 2],
  ["2nd", 2],
  ["third", 3],
  ["3rd", 3],
  ["last", 3],
]);

/**
 * The choice an answer takes in code, as an offer's picks are read (QCN51): a tap, which says its
 * button's words; a number ("2", "#2", "option 2"); an ordinal ("the first", "second one"); or the
 * start of one choice's own words, whole words only, that starts no other ("everyone", "just
 * people"). Undefined for anything else, which the decision layer reads.
 */
export function quietPickOf(
  words: string,
  labels: readonly string[]
): QuietScope | undefined {
  const said = plain(words);
  if (said === "") return undefined;
  const numbered = /^(?:number |option |no )?([1-9])(?: one)?$/u.exec(said);
  const ordinal = /^(?:the )?([a-z0-9]+)(?: one)?$/u.exec(said);
  const place =
    numbered?.[1] !== undefined
      ? Number(numbered[1])
      : ordinal?.[1] === undefined
        ? undefined
        : ordinals.get(ordinal[1]);
  if (place !== undefined) return quietScopes[place - 1];
  const starting = labels.flatMap((label, at) => {
    const own = plain(label);
    return own === said || own.startsWith(`${said} `) ? [at] : [];
  });
  const [only] = starting;
  return starting.length === 1 && only !== undefined
    ? quietScopes[only]
    : undefined;
}

/** The quiet question's copy, as the plane holds it: English, and the languages written beside it. */
interface QuietCopy {
  readonly quietWhom: string;
  readonly quietWhomChoices: readonly string[];
  readonly quietWhomReply: string;
  readonly quietWhomIn: Readonly<
    Record<
      string,
      {
        readonly question: string;
        readonly choices: readonly string[];
        readonly reply: string;
      }
    >
  >;
}

/**
 * The question's words in the language their ask was in (`languageKeyOf`'s key), where the copy has
 * it, else English (QCN61). `language` is the key it went in, kept with its offer, undefined for
 * English.
 */
export function quietWordsIn(copy: QuietCopy, key: string | undefined) {
  const written = key === undefined ? undefined : copy.quietWhomIn[key];
  return written === undefined
    ? {
        question: copy.quietWhom,
        choices: copy.quietWhomChoices,
        reply: copy.quietWhomReply,
        language: undefined,
      }
    : { ...written, language: key };
}

/**
 * A choice taken in code against the choices in every language the question goes in (QCN61): a tap
 * says its button's words in the language it was drawn in, and a number or an ordinal is the same
 * in each.
 */
export function quietPickIn(
  words: string,
  copy: QuietCopy
): QuietScope | undefined {
  for (const choices of [
    copy.quietWhomChoices,
    ...Object.values(copy.quietWhomIn).map((each) => each.choices),
  ]) {
    const picked = quietPickOf(words, choices);
    if (picked !== undefined) return picked;
  }
  return undefined;
}
