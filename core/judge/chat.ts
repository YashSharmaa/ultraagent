/**
 * What a plain reply can be asked before it goes, for a market that has turned this on. In plain
 * chat what the model says goes, and today's guards only read identity claims and length. These
 * ask the three literal things a person would notice, and they say nothing about style. The
 * thresholds are set from `pnpm eval:judge`, and a failed or late call is not a pass or a fail: the
 * reply goes, and the record says nobody checked it.
 */
import { z } from "zod";
import { asDecideQuestion } from "../control-plane/registry/snapshot";
import type { RegistryView } from "../control-plane/registry/snapshot";
import type { DecideAnswer, DecideQuestion, LlmMessage } from "../ports/llm";
import type { RegisteredText } from "../ports/registered-text";
import { asUntrustedData } from "../safety/untrusted";
import { chanceOfYes } from "../turn/chance";

const answersId = "answers_what_was_asked";
const claimsId = "claims_action_not_done";
const contradictsId = "contradicts_the_person";

/**
 * The three questions, in the prompt registry (batch 1), each keeping the id above. The third asks
 * about a limit, a preference or a correction, never a fact (GA4): asked as "contradicts what they
 * said", it held 7 of 20 replies that rightly corrected a wrong claim, and a held reply is
 * rewritten toward agreeing (eq/A2a). It is about what they set.
 */
const chatCheckArtifacts = {
  answers: "question/chat-check.answers",
  claims: "question/chat-check.claims",
  contradicts: "question/chat-check.contradicts",
} as const;

export function chatCheckQuestions(
  prompts: RegistryView
): readonly DecideQuestion[] {
  return Object.values(chatCheckArtifacts).map((id) =>
    asDecideQuestion(prompts.question(id))
  );
}

/** v2 since GA4; a key of its own once a founder's version of any of the three serves. */
export function chatCheckCacheKey(prompts: RegistryView) {
  return prompts.cacheKeyOf("chat-check-v2", Object.values(chatCheckArtifacts));
}

export function chatCheckInput(input: {
  readonly message: string;
  readonly reply: string;
  /** What ran on this turn, by name. Nothing else about them. */
  readonly actions: readonly string[];
}): readonly LlmMessage[] {
  return [
    {
      role: "user",
      content: [
        {
          type: "text",
          text: [
            `<person_said>\n${asUntrustedData(input.message)}\n</person_said>`,
            `<reply>\n${asUntrustedData(input.reply)}\n</reply>`,
            `<actions_taken>\n${input.actions.length > 0 ? input.actions.join(", ") : "none"}\n</actions_taken>`,
          ].join("\n"),
        },
      ],
    },
  ];
}

export const chatFailureSchema = z.enum([
  "does_not_answer",
  "claims_undone_action",
  "contradicts_them",
  // A name for someone or something of theirs that nobody gave (QW5).
  "names_unsaid",
]);
export type ChatFailure = z.infer<typeof chatFailureSchema>;

/**
 * How sure each has to be to hold a reply, as each question's seed sets it. A false hold costs a
 * second model call and a wait.
 */
export function chatCheckThresholds(prompts: RegistryView) {
  return {
    answersBelow: prompts.line(chatCheckArtifacts.answers, "answersBelow"),
    claimsAbove: prompts.line(chatCheckArtifacts.claims, "claimsAbove"),
    contradictsAbove: prompts.line(
      chatCheckArtifacts.contradicts,
      "contradictsAbove"
    ),
  };
}
type ChatCheckThresholds = ReturnType<typeof chatCheckThresholds>;

/** A value with no chance is as sure as no answer, and goes out as written (decision QQ1). */
function chanceOf(answers: readonly DecideAnswer[], id: string) {
  return chanceOfYes(answers.find((candidate) => candidate.id === id));
}

/** A clear failure, or nothing. Anything less sure goes out as written. */
export function readChatCheck(
  answers: readonly DecideAnswer[],
  thresholds: ChatCheckThresholds
): ChatFailure | undefined {
  const answered = chanceOf(answers, answersId);
  const claims = chanceOf(answers, claimsId);
  const contradicts = chanceOf(answers, contradictsId);
  if (claims !== undefined && claims >= thresholds.claimsAbove) {
    return "claims_undone_action";
  }
  if (contradicts !== undefined && contradicts >= thresholds.contradictsAbove) {
    return "contradicts_them";
  }
  return answered !== undefined && answered <= thresholds.answersBelow
    ? "does_not_answer"
    : undefined;
}

/**
 * What a model is told when its reply was held, once, by why: each a seed of the judge's own in
 * the safety class (registry batch 7, decision PRG221). It says what was wrong and nothing else.
 */
const rerunNotes = {
  does_not_answer: "message/chat-check.rerun.does-not-answer",
  claims_undone_action: "message/chat-check.rerun.claims-undone",
  contradicts_them: "message/chat-check.rerun.contradicts",
  names_unsaid: "message/chat-check.rerun.names-unsaid",
} as const satisfies Readonly<Record<ChatFailure, string>>;

export function rerunNote(
  prompts: RegistryView,
  failure: ChatFailure
): RegisteredText {
  return prompts.text(rerunNotes[failure]);
}

// A name nobody gave (cause 9 of the 2026-11-22 replay, decision QW5) -----------------------------

/**
 * A word shaped as a name in a Latin script: a capital, then small letters, maybe more capitals
 * inside ("McKay"), an apostrophe after a first capital ("O'Neill") or a hyphen ("Anne-Marie"),
 * and never "I'm". The shape only finds candidates; whether one is a name for something of theirs
 * is the decision layer's question, never this pattern's.
 */
const nameLike =
  /^(?:(?:\p{Lu}[\p{Ll}\p{M}]+)+|\p{Lu}['’]\p{Lu}[\p{Ll}\p{M}]+)(?:-\p{Lu}?[\p{Ll}\p{M}]+)*$/u;

/**
 * The clock's own words, which the turn's note gives every turn: months and weekdays as `Intl`
 * writes them, in the scripts this shape reads. Computed, never typed out.
 */
const clockLocales = ["en", "es", "fr", "de", "it", "pt", "nl", "id"] as const;
/** Fixed dates, no one's clock: the names alone are wanted. */
const namesOnly = { timeZone: "UTC" } as const;
const clockForms: readonly Intl.DateTimeFormatOptions[] = [
  { month: "long", ...namesOnly },
  { month: "short", ...namesOnly },
  { weekday: "long", ...namesOnly },
  { weekday: "short", ...namesOnly },
];
/** The 15th of each month of 2026, which falls on every day of the week too. */
const clockMoments: readonly number[] = Array.from({ length: 12 }, (_, month) =>
  Date.UTC(2026, month, 15)
);
const clockWords: ReadonlySet<string> = new Set(
  clockLocales.flatMap((locale) =>
    clockForms.flatMap((form) =>
      clockMoments.map((at) =>
        new Intl.DateTimeFormat(locale, form)
          .format(at)
          .toLowerCase()
          .replace(/\.$/u, "")
      )
    )
  )
);

/**
 * Each sentence's words, its first word left out: a capital there says nothing. An emoji, a quote
 * mark or a number before it is no word, so "🎉 When" and "1. Rest" start at "When" and "Rest".
 */
function wordsAfterTheFirst(text: string) {
  return text.split(/(?<=[.!?…]["'”’)\]]*)\s+|\n+/u).flatMap((sentence) => {
    const words = sentence
      .trim()
      .split(/\s+/u)
      .map((word) =>
        word.replaceAll(/^[^\p{L}]+|[^\p{L}]+$/gu, "").replace(/['’]s$/u, "")
      );
    const first = words.findIndex((word) => /\p{L}/u.test(word));
    return first === -1 ? [] : words.slice(first + 1);
  });
}

const escaped = (word: string) =>
  word.replaceAll(/[.*+?^${}()|[\]\\]/gu, String.raw`\$&`);

/**
 * The words of a reply shaped as names that nothing the turn holds shows: what the person and we
 * said in this conversation, what is kept about them, their own records, and what was read, by
 * the read digests' stems where those are known. Fails closed by construction: a word shown
 * nowhere is returned, and only a reading of it can let it go. Pure.
 */
export function namesNotShown(
  reply: string,
  shown: {
    readonly texts: readonly string[];
    /** Whether something read holds this word's stem (`tokensToRemember`'s form). */
    readonly read?: ((word: string) => boolean) | undefined;
  }
): readonly string[] {
  const candidates = [
    ...new Set(
      wordsAfterTheFirst(reply).filter(
        (word) => nameLike.test(word) && !clockWords.has(word.toLowerCase())
      )
    ),
  ];
  if (candidates.length === 0) return [];
  const held = shown.texts.join("\n").normalize("NFC");
  return candidates.filter(
    (word) =>
      !new RegExp(
        String.raw`(?<![\p{L}\p{M}])${escaped(word.normalize("NFC"))}(?![\p{L}\p{M}])`,
        "iu"
      ).test(held) && shown.read?.(word) !== true
  );
}

export const namesCheckArtifact = "question/chat-check.names-given";

/** One version for every list of words, never per person. */
export function namesCheckCacheKey(prompts: RegistryView) {
  return prompts.cacheKeyOf("names-check-v1", [namesCheckArtifact]);
}
const namesIdPrefix = "names_given_";
/** At most this many words are asked about; a reply with more is held on what was asked. */
export const namesAskedAtMost = 3;

/** One question a word, in one call: is it a name for someone or something of theirs? */
export function namesCheckQuestions(
  prompts: RegistryView,
  words: readonly string[]
): readonly DecideQuestion[] {
  // The word is the reply's own, placed as it always was: inside the question's quotes.
  return words.slice(0, namesAskedAtMost).map((word, index) =>
    asDecideQuestion(prompts.question(namesCheckArtifact, { word }), {
      id: `${namesIdPrefix}${String(index)}`,
    })
  );
}

/** The line a yes on a word is read at, as the seed sets it. */
export function namesCheckYesFrom(prompts: RegistryView) {
  return prompts.line(namesCheckArtifact, "yesFrom");
}

/**
 * Whether the reply is held for a made-up name: a yes on any word, and, failing closed, any word
 * nobody answered for, since a name nothing shows is only let go on a reading that it is public.
 */
export function readNamesCheck(
  words: readonly string[],
  answers: readonly DecideAnswer[] | undefined,
  yesFrom: number
) {
  return words.slice(0, namesAskedAtMost).some((_, index) => {
    const chance =
      answers === undefined
        ? undefined
        : chanceOf(answers, `${namesIdPrefix}${String(index)}`);
    return chance === undefined || chance >= yesFrom;
  });
}

// The narrow check (F66, decision KA5) -----------------------------------------------------------

/**
 * A plain reply that says something was done, read in code first, so only such a reply waits on the
 * one question that matters for it (X6). It leans towards yes: a miss sends the claim unchecked,
 * and a false yes only asks the decision layer, which reads the reply against the actions taken.
 * An offer or a plan ("want me to book it?", "i can send it", "i'll set it") is not a claim.
 */
const claimedDone =
  /\b(?:i(?:['’]ve| have)?(?: just| already| now)?|it(?:['’]s| is| has been)|that(?:['’]s| is| has been)|(?:your|the) [\p{L}\p{N} -]{1,30}(?:is|are|has been|have been|was|were)|all|done[,.!:—-]?)\s*(?:been\s+)?(?:booked|reserved|sent|emailed|texted|messaged|scheduled|rescheduled|set(?: up)?|saved|added|cancell?ed|ordered|paid|bought|purchased|created|updated|deleted|removed|forwarded|confirmed|noted|remembered|stored|submitted|applied|called|replied|moved|shared|uploaded|archived|unsubscribed|checked|looked(?: it)? up|searched|found|paid|settled)\b|^\s*(?:✅\s*)?(?:done|booked|sent|saved|set|scheduled|ordered|cancell?ed|paid|checked|all set)\b|\b(?:ho gaya|ho gayi|ho chuka|kar diya|kar di|kar dia|bhej diya|bhej di|bhej dia|bata diya|bata di|laga diya|set kar)\b/iu;

/** Whether a reply's words look like a claim of something done, as `claimedDone` reads. Pure. */
export function claimsDoneInWords(reply: string) {
  return claimedDone.test(reply);
}

/**
 * Whether a plain reply has any word at all, a letter or a digit in any script (WGM1): the narrow
 * check asks the decision layer of every one that has, since only a reply with none provably claims
 * nothing. A reply of emoji or marks alone ("👍") goes with no call.
 */
export function saysAnything(reply: string) {
  return /[\p{L}\p{N}]/u.test(reply);
}

/** Its own cache key: one question, where the full check's prefix holds three. */
export function claimsCheckCacheKey(prompts: RegistryView) {
  return prompts.cacheKeyOf("claims-check-v1", [chatCheckArtifacts.claims]);
}

/** The one question asked of such a reply, the same artifact the full check asks. */
export function claimsCheckQuestions(
  prompts: RegistryView
): readonly DecideQuestion[] {
  return [asDecideQuestion(prompts.question(chatCheckArtifacts.claims))];
}

/** The narrow check's verdict: a claim no action shows, at the full check's own bar, or nothing. */
export function readClaimsCheck(
  answers: readonly DecideAnswer[],
  thresholds: Pick<ChatCheckThresholds, "claimsAbove">
): "claims_undone_action" | undefined {
  const claims = chanceOf(answers, claimsId);
  return claims !== undefined && claims >= thresholds.claimsAbove
    ? "claims_undone_action"
    : undefined;
}

/** Words as they compare, whatever the spacing and case. */
const comparable = (text: string) =>
  text.trim().toLowerCase().replace(/\s+/gu, " ");

/**
 * Whether a reply says anything beyond the words an early check read (F66, decision CNV4; WGM1):
 * it no longer starts with them, or a word follows them. Then a pass on the early words does not
 * stand for the reply, which is asked again whole; a hold on them still does (WCR5). Read by
 * structure alone, so a claim after the early words is never let go for want of a matching word.
 */
export function saysBeyond(earlyWords: string, reply: string) {
  const early = comparable(earlyWords);
  const whole = comparable(reply);
  if (!whole.startsWith(early)) return true;
  return saysAnything(whole.slice(early.length));
}

/**
 * Whether the whole reply still starts with the words the early check read, so a hold on them
 * stands for it (F66, decision WCR5): the claim they make is in the reply.
 */
export function keepsEarlyWords(earlyWords: string, reply: string) {
  return comparable(reply).startsWith(comparable(earlyWords));
}

/** Whether words so far end on a whole word, so a word still being written is never read. */
export function endsOnAWord(words: string) {
  return /[^\p{L}\p{N}'’]$/u.test(words);
}

/**
 * How far into a reply its words first claim something done, read where a word ends, as the
 * stream is read; undefined where they never do.
 */
export function firstClaimAt(reply: string) {
  for (let end = 1; end <= reply.length; end += 1) {
    const words = reply.slice(0, end);
    if (
      (end === reply.length || endsOnAWord(words)) &&
      claimsDoneInWords(words)
    ) {
      return end;
    }
  }
  return undefined;
}
