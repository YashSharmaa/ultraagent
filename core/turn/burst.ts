/**
 * Burst handling, pure. People send thoughts in pieces, and answering each piece
 * separately is the most robotic thing an agent can do. A message waits a short
 * window for company, and a longer one when it clearly is not finished.
 */
import { asDecideQuestion } from "../control-plane/registry/snapshot";
import type { RegistryView } from "../control-plane/registry/snapshot";
import { z } from "zod";
import type { DecideAnswer, DecideQuestion, LlmMessage } from "../ports/llm";
import { asUntrustedData } from "../safety/untrusted";
import { settledAt } from "./chance";

export const burstTimings = {
  /** The contract's normal window. */
  baseMs: 350,
  /** The contract's window for text that looks unfinished. */
  fragmentMs: 1500,
  /** Nobody waits longer than this, however many pieces keep arriving. */
  capMs: 3000,
} as const;

const trailingWords: ReadonlySet<string> = new Set([
  "a",
  "about",
  "also",
  "an",
  "and",
  "are",
  "at",
  "because",
  "but",
  "cause",
  "cuz",
  "for",
  "from",
  "i",
  "if",
  "in",
  "is",
  "like",
  "my",
  "of",
  "on",
  "or",
  "our",
  "plus",
  "so",
  "that",
  "the",
  "then",
  "to",
  "um",
  "uh",
  "was",
  "we",
  "were",
  "when",
  "which",
  "who",
  "with",
  "your",
]);

const openers: ReadonlySet<string> = new Set([
  "actually",
  "also",
  "and",
  "btw",
  "but",
  "hey so",
  "oh and",
  "ok so",
  "okay so",
  "one sec",
  "one more thing",
  "quick question",
  "so",
  "wait",
]);

const finishedEnding = /[.!?)"'\u{1F300}-\u{1FAFF}☀-➿]$/u;
const unfinishedEnding = /(?:,|:|;|-|\.\.\.|…|\(|–|—)$/u;

/** Does this text read as the first piece of something longer? */
export function looksLikeFragment(text: string) {
  const trimmed = text.trim();
  if (trimmed === "") return false;
  // "so..." is unfinished, and it ends in a full stop, so this check goes first.
  if (unfinishedEnding.test(trimmed)) return true;
  if (finishedEnding.test(trimmed)) return false;
  const lowered = trimmed.toLowerCase();
  if (openers.has(lowered)) return true;
  const lastWord = lowered.split(/\s+/u).at(-1) ?? "";
  // A single word such as "like" or "cool" is a whole reply, not half of one.
  return lowered.includes(" ") && trailingWords.has(lastWord);
}

const burstInputSchema = z.object({
  text: z.string(),
  /** How long the oldest unanswered piece has already waited. Clocks can disagree. */
  waitedMs: z.number().transform((waited) => Math.max(0, waited)),
  /** A file is a whole thing to have sent, whatever its caption trails off into. */
  hasFiles: z.boolean().default(false),
  /**
   * Audio and no words: a file like any other here, so it waits the normal window (SXR3I-29). A
   * note that waited for nobody was claimed before a second note sent with it was stored, so a card
   * said across the two reached a model in halves. It costs a voice reply up to the window, beside
   * the seconds that hearing it takes.
   */
  onlyAudio: z.boolean().default(false),
});

/** How long this message should wait for company before it is claimed. */
export function burstWaitMs(input: z.input<typeof burstInputSchema>) {
  const { text, waitedMs, hasFiles, onlyAudio } = burstInputSchema.parse(input);
  const wanted =
    !hasFiles && !onlyAudio && looksLikeFragment(text)
      ? burstTimings.fragmentMs
      : burstTimings.baseMs;
  return Math.max(0, Math.min(wanted, burstTimings.capMs - waitedMs));
}

/**
 * Whether this message's reply may start as soon as triage answers, with the window left to
 * gate only what is sent (`features.replyAtTriage`). Only the normal window: a fragment is
 * waiting for its next piece, and a reply started then would be thrown away. A file or a voice
 * note has its own path. Text ending in digits may be the first half of a card number split
 * across two messages, which only the joined burst can read, so it waits the window out.
 */
export function startsAtTriage(input: {
  readonly text: string;
  readonly hasFiles: boolean;
  readonly onlyAudio: boolean;
}) {
  return (
    !input.onlyAudio &&
    !input.hasFiles &&
    input.text.trim() !== "" &&
    !looksLikeFragment(input.text) &&
    !/\d[\s.,-]*$/u.test(input.text.trim())
  );
}

/**
 * How long a reply that started early is held, past the window, while a newer message steers
 * into its turn. The newer message's own window can be the fragment one, so this covers the cap.
 */
export const earlyReplyHoldMs = burstTimings.capMs + 500;

// Every message of a burst gets its answer (OA-2, ruling E12) ----------------------------------

/**
 * The ledger's question about one message of a burst: did what we sent on its turn answer or deal
 * with everything it asks? One per message, numbered as the evidence lists them, so the answers say
 * which went unanswered. A message that asks nothing is answered by anything.
 */
export function burstLedgerQuestions(
  prompts: RegistryView,
  count: number
): readonly DecideQuestion[] {
  return Array.from({ length: count }, (_, index) => {
    const number = index + 1;
    return asDecideQuestion(prompts.question(burstLedgerArtifact, { number }), {
      id: `${burstLedgerPrefix}${String(number)}`,
    });
  });
}

const burstLedgerPrefix = "answered_";

const burstLedgerArtifact = "question/burst.answered";

/** Stable for the question set, never per person: the code's own while the seed serves (PRG70). */
export function burstLedgerCacheKey(prompts: RegistryView) {
  return prompts.cacheKeyOf("burst-answers-v1", [burstLedgerArtifact]);
}

/** How much of one job the turn started the ledger reads: its label and its assignment. */
const startedJobChars = 1500;

/**
 * The evidence: their messages, numbered, every line we sent on the turn, and each job the turn
 * started, as data. A job is a step taken on what it was set to do, and its result reaches them by
 * itself: read without it, a turn that started one and said anything beside it ("What would you
 * like me to call you?") read as answering nothing, and a clear no sent a second turn beside the
 * job (BLJ1, PRG304's fault by another way; v0.33.29's e2e-sim).
 */
export function burstLedgerInput(input: {
  readonly messages: readonly string[];
  readonly replies: readonly string[];
  /** Each job the turn started, as `label\nassignment`. */
  readonly started?: readonly string[] | undefined;
}): readonly LlmMessage[] {
  const messages = input.messages
    .map((words, index) => `${String(index + 1)}. ${asUntrustedData(words)}`)
    .join("\n");
  const started = (input.started ?? [])
    .map((job) => asUntrustedData(job.slice(0, startedJobChars)))
    .join("\n");
  return [
    {
      role: "user",
      content: [
        {
          type: "text",
          text: [
            `<messages>\n${messages}\n</messages>`,
            `<replies>\n${asUntrustedData(input.replies.join("\n"))}\n</replies>`,
            ...(started === "" ? [] : [`<started>\n${started}\n</started>`]),
          ].join("\n"),
        },
      ],
    },
  ];
}

/**
 * The messages a clear no says went unanswered, by index. Unsure, refused or missing is not a no:
 * a follow-up goes only where the reading is plain, so a wrong guess never sends a second reply.
 */
export function unansweredInBurst(
  answers: readonly DecideAnswer[],
  count: number,
  lines: { readonly yesFrom: number; readonly noBelow: number }
): readonly number[] {
  return Array.from({ length: count }, (_, index) => index).filter(
    (index) =>
      settledAt(
        answers.find(
          ({ id }) => id === `${burstLedgerPrefix}${String(index + 1)}`
        ),
        lines
      ) === "no"
  );
}

/** What the follow-up turn is told: these, and only these, still want an answer. */
export function burstFollowUpNote(prompts: RegistryView, count: number) {
  return prompts.text(
    count === 1 ? "note/burst.follow-up-one" : "note/burst.follow-up-many"
  );
}
