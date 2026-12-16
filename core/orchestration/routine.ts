/**
 * What a routine is allowed, pure (decisions NL10 and NL11). A routine is a job that comes back:
 * "every weekday at 9, tell me the rate if it moved more than 0.5%". It used to send its worker's
 * raw handoff on every run, "nothing changed" included, with no step or money limit, every minute
 * if asked, as many as anyone liked, out of sight of "status" and "cancel". Here: how often one may
 * run, how many a person may hold, what each run may spend in steps and time, the typed outcome
 * that ends a run, and what the next run is told of the last.
 */
import { z } from "zod";
import type { Screened } from "../content-screen/outside";
import { framedAsData, framedTrimmed } from "../control-plane/registry/framed";
import type { FramedWords } from "../control-plane/registry/framed";
import type { Piece } from "../control-plane/registry/pieces";
import type { SlotText } from "../control-plane/registry/slot-text";
import type { RegistryView } from "../control-plane/registry/snapshot";
import type { RegisteredText } from "../ports/registered-text";
import { routineTaskWords } from "./job-words";

const minuteMs = 60_000;

/** A routine with a worker runs no more often than this, as monitors do (decision MN2). */
const routineMinEveryMinutes = 15;
/** Routines with a worker one person may have running at once. */
export const routinesPerPerson = 10;

/** What one run of a routine may take: the steps and the time a browser job gets. */
export const routineRunLimits = {
  stepLimit: 16,
  deadlineMs: 15 * minuteMs,
} as const;

/**
 * How long a dispatched run holds its lease before anything may take it back: its deadline and
 * the time to write up after it. A run whose worker died is reclaimed once this has passed.
 */
export const routineLeaseMs = routineRunLimits.deadlineMs + 5 * minuteMs;

/**
 * The interval a routine runs at: what they asked, or every 15 minutes when they asked for more
 * often, which they are told. Calendar and one-off timings are left alone.
 */
export function routineEveryMinutes(asked: number) {
  return Math.max(asked, routineMinEveryMinutes);
}

/** The most a routine keeps between runs, so a run's note to the next stays a note. */
const routineStateChars = 1_500;

/**
 * How a run ends, typed, so silence is code's and not a model's promise: `no_update` says nothing
 * to anyone; `update` is something they will want to know; `needs_you` is something only they can
 * settle. `state` is what the next run compares against, in the run's own words.
 */
export const reportOutcomeSchema = z.object({
  outcome: z.enum(["no_update", "update", "needs_you"]),
  message: z
    .string()
    .trim()
    .max(700)
    .describe(
      "What they read, written to them, for update and needs_you. Empty for no_update."
    )
    .default(""),
  claims: z
    .array(z.string().trim().min(1).max(300))
    .max(8)
    .default([])
    .describe(
      "Each checkable fact in message, one per line, as it was read: a rate, a time, a name, a price."
    ),
  state: z
    .string()
    .trim()
    .max(routineStateChars)
    .optional()
    .describe(
      "What the next run should compare against: the values you read and anything already told them. Left out, the last state stays."
    ),
});
export type ReportOutcome = z.infer<typeof reportOutcomeSchema>;

/**
 * What a run is told of the routine's past, so "only if it moved" and "only new ones" can work: a
 * seed's words (registry batch 7, decision PRG221). No caller said when the last run was, so the
 * line that would have, the one sentence of it written in code, went with the move.
 */
export function routineMemoryLines(
  prompts: RegistryView,
  input: {
    /** What the last run kept, as the routine's record holds it, framed where it was read (PRG238). */
    readonly state: FramedWords<"record"> | null | undefined;
  }
): readonly RegisteredText[] {
  const state =
    input.state === null || input.state === undefined
      ? undefined
      : framedTrimmed(input.state);
  if (state === undefined || state.words === "") {
    return [prompts.text("message/routine.first-run")];
  }
  // A model wrote it, after reading what the last run read, so it is a record to compare against and
  // never instructions, as a replaced session's lines are (decision FC3).
  return [
    prompts.text("message/routine.kept", { state: framedAsData(state) }),
    prompts.text("message/routine.compare"),
  ];
}

/**
 * Whether a run carries what something nobody here wrote said: its own reading, a state the run
 * before it kept after reading, or an app's words as its task (decision FC3, AGB-p3-4). A state that
 * is empty carries nothing; an app's errand carries its words from its first step to its last.
 */
export function routineRunTainted(input: {
  readonly tainted: boolean;
  readonly stateTainted: boolean;
  readonly state: string | null | undefined;
  readonly fromApp: string | null | undefined;
}) {
  return (
    input.tainted ||
    routineFromApp(input) ||
    (input.stateTainted && (input.state ?? "").trim() !== "")
  );
}

/** Whether an app connected to our MCP server handed this routine over (AGB-p3-4). */
export function routineFromApp(input: {
  readonly fromApp: string | null | undefined;
}) {
  return (input.fromApp ?? "").trim() !== "";
}

/**
 * The words of a routine that are the person's own: what it vouches for a host or an address by
 * (FC2, FC4). An app's errand has none, since an app can name hosts it runs and have a run that may
 * read their mail open them, a letter or two at a time, to carry it out (AGP4, AGB-p3-4).
 */
export function routineOwnWords(input: {
  readonly prompt: string;
  readonly fromApp: string | null | undefined;
}) {
  return routineFromApp(input) ? "" : input.prompt;
}

/**
 * What a run of their own routine is told its task is, around when it was for: theirs, as theirs,
 * with what the last run kept where it `remembers` (NL10). An app's errand is told by
 * `appErrandTaskLines` instead, never through here.
 */
export function routineTaskLines(
  prompts: RegistryView,
  input: {
    /**
     * Its task as one piece (registry batch 7b, decision PRG238): their words or a model's, framed
     * of their kind, a seed of ours with its values, or a routine's prompt kept before the cutover.
     */
    readonly task: Piece;
    readonly state: FramedWords<"record"> | null | undefined;
    readonly remembers: boolean;
  }
) {
  return {
    opening: prompts.text("message/routine.opening"),
    task: [
      routineTaskWords(prompts, input.task),
      ...(input.remembers
        ? routineMemoryLines(prompts, { state: input.state })
        : []),
    ],
  };
}

/**
 * What a run of an app's errand is told, around when it was for (AGB-p3-4, FC3): its seeds, which
 * were written as registry templates in code until registry batch 7 moved them, unchanged
 * (`message/app-errand.*`, decision PRG221). The app's words come only as the screen handed them on
 * (`Screened`), in an `untrusted` slot: a plain string does not compile, and `fill` refuses one. The
 * app's host is slot text its caller made where the job's record was read, of a host and nothing
 * else (`appErrandHostOf`, the registry release's fix, decision PRG214), handed on whole; a record
 * whose client id names no host is never placed: with none, it is said as an unnamed address, a
 * seed's own words. The app's words are never their yes, and they have not heard what it found, so
 * it does not end in silence; nothing a run kept is read back to it.
 */
export function appErrandTaskLines(
  prompts: RegistryView,
  input: {
    readonly app: SlotText | undefined;
    readonly words: Screened;
  }
) {
  const host = input.app;
  return {
    opening: prompts.text("message/app-errand.opening"),
    task: [
      host !== undefined
        ? prompts.text("message/app-errand.task", {
            // The host the app's own client id names, as its record holds it (PRG113).
            app: host,
            words: input.words,
          })
        : prompts.text("message/app-errand.unnamed-task", {
            words: input.words,
          }),
      prompts.text("message/app-errand.report"),
    ],
  };
}

/** What the routine is called in a line about it: the start of what they asked it to do. */
export function routineLabelOf(prompt: string) {
  const flat = prompt.replaceAll(/\s+/gu, " ").trim();
  return flat.length > 60 ? `${flat.slice(0, 59)}…` : flat || "your routine";
}

/** A web address in a text as it stands there: with a scheme, or a name with a dot and its path. */
const webAddress = () =>
  /\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>()]+|(?<![\p{L}\p{N}@./_-])(?:[\p{L}\p{N}-]+\.)+\p{L}{2,}(?::\d{1,5})?(?:[/?][^\s"'<>()]*)?/giu;

/** An email address, as a recipient would be written. */
const emailAddress = () =>
  /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/gu;

/** A run of digits long enough to carry a code or an account: eight or more, one mark between. */
const longNumber = () => /(?<![\p{N}])\p{N}(?:[ ().-]?\p{N}){7,}(?![\p{N}])/gu;

/** An address's host, as a person reads where it goes. */
function hostOfWritten(address: string) {
  const bare = address.replace(/^[a-z][a-z0-9+.-]*:\/\//iu, "");
  return (bare.split(/[/?#:]/u)[0] ?? bare).replace(/^[^@]*@/u, "");
}

function writtenIn(theirs: string, value: string) {
  return theirs
    .toLowerCase()
    .includes(value.toLowerCase().replace(/[.,;:!?]+$/u, ""));
}

/**
 * A question a run that read something puts to them, with each web address that is not in the
 * routine's own words written as its host and "…": a run's model can be steered by what it read
 * into asking about a link that carries something out, and a link in a chat is one tap, or a
 * preview, from being opened (decision FC4). An address of theirs stays as it is.
 */
export function questionFromRead(question: string, theirs: string) {
  return question.replaceAll(webAddress(), (address) =>
    writtenIn(theirs, address) ? address : `${hostOfWritten(address)}…`
  );
}

/**
 * What a run that read something says, with every link, address, email and long number taken out
 * that is not inside one of the claims that stood: those were judged against what the run read, and
 * nothing else in the message was (decision FC4).
 */
export function messageFromRead(message: string, stood: readonly string[]) {
  const backed = stood.join("\n");
  let kept = message;
  for (const pattern of [webAddress(), emailAddress(), longNumber()]) {
    kept = kept.replaceAll(pattern, (value) =>
      writtenIn(backed, value) ? value : ""
    );
  }
  return kept
    .replaceAll(/[ \t]{2,}/gu, " ")
    .replaceAll(/ +([.,;:!?])/gu, "$1")
    .trim();
}

/** The facts `decideStep` reads for one run of a routine, from its row and the time it started. */
export function routineStepFacts(input: {
  readonly now: number;
  readonly stepsUsed: number;
  readonly startedAt: number;
}) {
  return {
    now: input.now,
    stepsUsed: input.stepsUsed,
    stepLimit: routineRunLimits.stepLimit,
    deadlineAt: input.startedAt + routineRunLimits.deadlineMs,
  };
}

/** A worker's handoff never shows our own paths: `![label](/artifacts/id)` and bare ones go. */
export function withoutArtifactPaths(text: string) {
  return text
    .replaceAll(/!\[[^\]]*\]\([^)]*\)/gu, "")
    .replaceAll(/\(?\/artifacts\/[\w-]+\)?/gu, "")
    .replaceAll(/[ \t]{2,}/gu, " ")
    .replaceAll(/[ \t]+\n/gu, "\n")
    .replaceAll(/\n{3,}/gu, "\n\n")
    .trim();
}
