/**
 * Code's line for a reminder set, paused or deleted, in the language they wrote in (OH4, OH9 to
 * OH11, OH17). The line is built from the stored job so the time they read is the time it goes
 * (W7), and it went in English to someone who had written in Hindi. Where their words since our
 * last reply read as another language (`languageKeyOf`, as every fixed line reads it, here on this
 * machine), the fast memory route writes the line's frame in that language from the English frame
 * alone: it is given the line with its slots and the language's name, and none of their words. The
 * frame is then held to its shape (`frameChecked`: slots, digits, links, a day or month of its own;
 * it cannot tell a changed meaning) and asked of the decision model whether it says exactly what
 * the English says (`frameQuestion`), which is the one check of what it means. Only a frame that
 * passes both is kept, for this person, language and English frame, for a day at most: their later
 * lines in that language are filled by code with no call and no wait, and after a day it is
 * written and asked again, so one wrong yes reaches one person for a day, never everyone. A refused
 * frame is remembered for a while, and a failed or late call for a few minutes, so neither a failing
 * language nor an outage pays and waits on every line. Code fills the
 * slots: the time on their clock with its weekday and date in that language's own words where the
 * errand lines have them (KB9), never "today" or "tomorrow", with their zone named, or as the
 * English line says it; and their quoted words as stored. Anything else leaves the English line. A
 * language's first line waits up to 5.5 s (3 to write the frame, 2.5 to check it) and costs two
 * calls: about 150 tokens in and 40 out to write the frame, and about 400 in to check it.
 */
import { productionComposition } from "@compose/production";
import { statusWordsIn } from "@core/errands/status-language";
import { zoneShown } from "@core/safety/when-said";
import { asUntrustedData } from "@core/safety/untrusted";
import { chanceOfYes } from "@core/turn/chance";
import { languageKeyOf } from "@core/turn/language";
import {
  frameFilled,
  frameLanguage,
  frameChecked,
  slotsOf,
} from "@core/turn/line-in-their-language";
import {
  frameArtifact,
  frameCacheKey,
  frameQuestion,
  frameQuestionId,
  frameThresholds,
} from "@core/turn/questions";
import type { TurnAttributes } from "@agent/lib/messaging/attributes";
import { ownWordsSinceOurReply } from "@agent/lib/messaging/taint";
import { logFailure, traceMetric } from "@agent/lib/messaging/trace";
import { callPrompts } from "@agent/lib/registry/call";
import { turnPrompts } from "@agent/lib/registry/turn";

/** It goes before the line does, so a slow call holds a language's first line no longer. */
const frameMs = 3000;
const checkMs = 2500;
const frameTokens = 120;

/** How long a refused frame is remembered, so a failing language does not pay on every line. */
const refusedForMs = 15 * 60_000;

/** How long a failed or late call is remembered, so an outage does not wait on every line. */
const failedForMs = 5 * 60_000;

/** How long a checked frame is kept for one person before it is written and asked again. */
const keptForMs = 24 * 60 * 60_000;

/** Frames and refusals kept, at most: a few people's lines in a few languages. */
const keptAtMost = 64;

type Kept =
  | { readonly frame: string; readonly until: number }
  | { readonly refusedUntil: number; readonly refused: string };

/** Checked frames and recent refusals, by person, language and English frame, in this process. */
const kept = new Map<string, Kept>();
/** A frame being written, so two lines at once in one language pay once. */
const writing = new Map<string, Promise<string | undefined>>();

function keep(key: string, value: Kept) {
  kept.delete(key);
  kept.set(key, value);
  const oldest = kept.keys().next().value;
  if (kept.size > keptAtMost && oldest !== undefined) kept.delete(oldest);
}

function counted(
  outcome:
    | "built"
    | "reused"
    | "remembered_refusal"
    | "remembered_failure"
    | "not_framed"
    | "refused_shape"
    | "refused_meaning"
    | "failed",
  market: string
) {
  traceMetric("line_frame.outcome", 1, { outcome, market });
}

/** The words code itself says a time with in this language, which only code may put in a line. */
function timeWordsOf(
  statusIn: Parameters<typeof statusWordsIn>[1],
  language: string
) {
  if (!Object.hasOwn(statusIn, language)) return [];
  const time = statusIn[language]?.time;
  if (!time) return [];
  return [
    time.today,
    time.tomorrow,
    time.clock,
    time.morning,
    time.afternoon,
    time.evening,
    time.night,
  ]
    .flatMap((said) => said.replaceAll(/\{\{\w+\}\}/gu, " ").split(/\s+/u))
    .filter((word) => word !== "");
}

/** The model's frame and the decision model's yes to it, or undefined. Nothing of theirs in it. */
async function writtenAndChecked(input: {
  readonly turn: TurnAttributes;
  readonly english: string;
  readonly language: string;
  readonly name: string;
  readonly timeWords: readonly string[];
  readonly key: string;
}) {
  const { turn, english, language } = input;
  const stack = productionComposition.stackFor(turn.market);
  let text: string;
  try {
    ({ text } = await stack.llm.complete(
      {
        route: "memory",
        maxOutputTokens: frameTokens,
        inGroup: turn.inGroup === true,
        messages: [
          {
            role: "system",
            content: [
              {
                type: "text",
                text: (await callPrompts({ market: turn.market })).text(
                  "system/schedule-language"
                ),
              },
            ],
          },
          {
            role: "user",
            content: [
              {
                type: "text",
                text: `Write it in ${input.name}.\nThe line: ${english}`,
              },
            ],
          },
        ],
      },
      {
        market: turn.market,
        signal: AbortSignal.timeout(frameMs),
        correlationHash: turn.subjectHash,
      }
    ));
  } catch (cause) {
    logFailure("reminder line language", cause);
    keep(input.key, {
      refusedUntil: Date.now() + failedForMs,
      refused: "failed",
    });
    counted("failed", turn.market);
    return undefined;
  }
  const checked = frameChecked({
    frame: text,
    english,
    language,
    timeWords: input.timeWords,
  });
  if ("refused" in checked) {
    keep(input.key, {
      refusedUntil: Date.now() + refusedForMs,
      refused: checked.refused,
    });
    counted("refused_shape", turn.market);
    return undefined;
  }
  let chance: number | undefined;
  try {
    // The question's words are the turn's view of the registry: one this process cannot read fails
    // as the call does, and the English line stays (decision PRG80).
    const prompts = await turnPrompts(turn);
    const question = frameQuestion(prompts);
    const result = await stack.llm.decide(
      {
        route: "judge",
        family: "judge",
        input: [
          {
            role: "user",
            content: [
              {
                type: "text",
                text: asUntrustedData(
                  JSON.stringify({
                    language: input.name,
                    english,
                    frame: checked.frame,
                  })
                ),
              },
            ],
          },
        ],
        questions: [question],
        oneJudgment: [question],
        promptCacheKey: prompts.cacheKeyOf(frameCacheKey, [frameArtifact]),
        holdsNoPersonWords: true,
      },
      {
        market: turn.market,
        signal: AbortSignal.timeout(checkMs),
        correlationHash: turn.subjectHash,
      }
    );
    chance = chanceOfYes(
      result.answers.find(({ id }) => id === frameQuestionId)
    );
  } catch (cause) {
    logFailure("reminder line language", cause);
    keep(input.key, {
      refusedUntil: Date.now() + failedForMs,
      refused: "failed",
    });
    counted("failed", turn.market);
    return undefined;
  }
  // No answer is no yes.
  if (chance === undefined || chance < frameThresholds.sameFrom) {
    keep(input.key, {
      refusedUntil: Date.now() + refusedForMs,
      refused: "meaning",
    });
    counted("refused_meaning", turn.market);
    return undefined;
  }
  keep(input.key, { frame: checked.frame, until: Date.now() + keptForMs });
  counted("built", turn.market);
  return checked.frame;
}

/** A checked frame for this English frame in this language: kept, or written and checked now. */
async function frameFor(input: Parameters<typeof writtenAndChecked>[0]) {
  const known = kept.get(input.key);
  const now = Date.now();
  if (known && "frame" in known && known.until > now) {
    counted("reused", input.turn.market);
    return known.frame;
  }
  if (known && "refused" in known && known.refusedUntil > now) {
    counted(
      known.refused === "failed" ? "remembered_failure" : "remembered_refusal",
      input.turn.market
    );
    return undefined;
  }
  const already = writing.get(input.key);
  if (already) return already;
  const written = writtenAndChecked(input).finally(() => {
    writing.delete(input.key);
  });
  writing.set(input.key, written);
  return written;
}

/**
 * The line in their language, or undefined for the English one. `template` is the English copy,
 * `when` the English time as `whenSaid` gives it (" for Sun 22 Nov, 9:00 am IST", " on weekdays at
 * 09:00", or ""), `what` their reminder's words as `jobWords` gives them.
 */
export async function lineInTheirLanguage(input: {
  readonly turn: TurnAttributes;
  readonly template: string;
  readonly when: string;
  readonly what: string;
  readonly at: Date | null | undefined;
  readonly zone: string | undefined;
}) {
  const { turn } = input;
  try {
    // Their words are read here, on this machine, for which language; they go to no model.
    const language = languageKeyOf(await ownWordsSinceOurReply(turn));
    if (language === undefined) return undefined;
    const name = frameLanguage(language);
    const once = input.when.startsWith(" for ");
    const english = input.template.replaceAll(
      "{{when}}",
      input.when === "" ? "" : once ? " for {{when}}" : " {{when}}"
    );
    const slots = slotsOf(english);
    // A line with a slot code has no value for cannot be filled, so nobody pays to frame it.
    if (
      name === undefined ||
      slots.length === 0 ||
      slots.some((slot) => slot !== "when" && slot !== "what")
    ) {
      counted("not_framed", turn.market);
      return undefined;
    }
    const { plane } = await productionComposition.source.effective();
    const statusIn = plane.copy.errands.statusIn;
    const frame = await frameFor({
      turn,
      english,
      language,
      name,
      timeWords: timeWordsOf(statusIn, language),
      // Kept for this person alone, so a frame the check wrongly passed reaches nobody else.
      key: `${turn.subjectHash}\n${language}\n${english}`,
    });
    if (frame === undefined) return undefined;
    // The time is said now, after any wait, and as a weekday and a date: never a relative day.
    const when = slots.includes("when")
      ? ((once && input.at && input.zone !== undefined
          ? theirWhen(statusIn, language, input.at, input.zone)
          : undefined) ?? input.when.replace(/^ (?:for )?/u, ""))
      : undefined;
    // Only the slots this line has, so every value given must be in the line.
    const values: Record<string, string> = {};
    if (when !== undefined) values.when = when;
    if (slots.includes("what")) values.what = input.what;
    return frameFilled(frame, values);
  } catch (cause) {
    logFailure("reminder line language", cause);
    return undefined;
  }
}

/** When it goes, in their language's own words where the errand lines have them, with the zone. */
function theirWhen(
  statusIn: Parameters<typeof statusWordsIn>[1],
  language: string,
  at: Date,
  zone: string
) {
  const said = statusWordsIn({}, statusIn, language).on(at.getTime(), zone);
  const named = zoneShown(zone, at.getTime());
  return said === undefined || named === undefined
    ? undefined
    : `${said} ${named}`;
}
