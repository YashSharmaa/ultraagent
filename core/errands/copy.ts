/**
 * What a person reads about their errands, in fixed words a model never writes (decisions ER2 to
 * ER5). Sentence case, short and warm (WV1). `{{handle}}` is the errand's number with its "#",
 * `{{label}}` its few words, and `{{name}}` the product's. Wording changes here or in
 * `copy.errands` in the config.
 */
import { z } from "zod";
import { chainWords } from "./chain-copy";
import { statusInDefaults, statusLanguageSchema } from "./status-language";

const copyText = z.string().min(1);

export const errandCopySchema = z.strictObject({
  // "status", "what are you working on?": one line an errand, newest work first.
  statusJob: copyText.default(
    "{{handle}} {{label}}: {{elapsed}} in, {{sources}} sources read"
  ),
  statusJobQueued: copyText.default("{{handle}} {{label}}: waiting its turn"),
  statusJobChecking: copyText.default(
    "{{handle}} {{label}}: checking what it found"
  ),
  statusAsking: copyText.default(
    "{{handle}} {{label}}: waiting on you: {{question}}"
  ),
  statusParts: copyText.default("{{done}} of {{total}} parts done"),
  statusPaused: copyText.default("{{handle}} {{label}}: paused"),
  statusWatch: copyText.default("{{handle}} {{label}}: watching"),
  statusWatchLast: copyText.default(
    "{{handle}} {{label}}: watching, last {{value}}"
  ),
  /** A trip (9C): watched for them, with its next flight (XJ9). */
  statusTrip: copyText.default(
    "{{handle}} {{label}}: watching, next {{detail}}"
  ),
  statusRoutine: copyText.default("{{handle}} {{label}}: next {{when}}"),
  statusRoutineRunning: copyText.default("{{handle}} {{label}}: running now"),
  statusReminder: copyText.default("{{handle}} {{label}}: {{when}}"),
  statusLoop: copyText.default("{{handle}} {{label}}: waiting on you"),
  statusLoopOurs: copyText.default("{{handle}} {{label}}: on my list"),
  statusMore: copyText.default("and {{count}} more"),
  /**
   * With a job under way, the watches fold after it (the acceptance run's S05): after the job's own
   * line when it is the only other thing, or as the last line, which starts with a capital.
   */
  statusWatchesBeside: copyText.default("and {{count}} watches going"),
  statusWatchBeside: copyText.default("and 1 watch going"),
  statusWatchesLast: copyText.default("And {{count}} watches going."),
  statusWatchLast1: copyText.default("And 1 watch going."),
  /**
   * The status lines in the language they asked in, with times said its way (CV-7, decision KB9),
   * keyed as `stillWorkingIn` is. Not yet read by a native speaker of each.
   */
  statusIn: z
    .record(z.string(), statusLanguageSchema)
    .default({ ...statusInDefaults }),
  // Stopping, pausing and picking up, by handle, by name or by a button.
  cancelled: copyText.default("Stopped {{handle}}, {{label}}."),
  /** A job stopped while a long job inside it was running: how far it had got, in numbers (XH9). */
  cancelledAt: copyText.default(
    "Stopped {{handle}}, {{label}}: it had got to {{progress}}."
  ),
  /** One part of a job of several, stopped on its own. */
  cancelledPart: copyText.default("Stopped the {{part}} part of {{handle}}."),
  cancelledRun: copyText.default(
    "Stopped this run of {{handle}}, {{label}}. It runs again at its next time."
  ),
  stillGoing: copyText.default("Still going: {{list}}."),
  paused: copyText.default(
    "Paused {{handle}}, {{label}}. Say resume {{handle}} when you want it back."
  ),
  alreadyPaused: copyText.default("{{handle}}, {{label}}, is paused already."),
  resumed: copyText.default("Back on {{handle}}, {{label}}."),
  notPaused: copyText.default("{{handle}}, {{label}}, isn't paused."),
  /** A paused routine that would take a place past the cap on routines (NL11; finding 140). */
  routineLimit: copyText.default(
    "{{handle}}, {{label}}, stays paused: you have as many routines running as you can. Stop one, then say resume {{handle}}."
  ),
  keptGoing: copyText.default(
    "Picking {{handle}} back up: {{label}}, from where it got to."
  ),
  restarted: copyText.default("On it: {{label}} again, as {{handle}}."),
  /** A held document's remake, started on their yes, naming the site it leaves out (SCP3). */
  remadeWithout: copyText.default(
    "On it: {{label}} again, as {{handle}}, leaving out {{site}}."
  ),
  cannotKeepGoing: copyText.default(
    "{{handle}}, {{label}}, can't be picked up again, so say what you'd like and I'll start it fresh."
  ),
  ended: copyText.default("{{handle}}, {{label}}, has already finished."),
  noSuchHandle: copyText.default(
    "There's no {{handle}} on the go. Say status to see what is."
  ),
  /** A paused job's own card and board line. */
  pausedStage: copyText.default("Paused."),
  // Buttons, for the board (7B) and an offer a model made in its own words.
  buttonPause: copyText.default("Pause"),
  buttonResume: copyText.default("Resume"),
  buttonYes: copyText.default("Yes"),
  buttonNo: copyText.default("No"),
  /** A tap on [No] under an offer. */
  offerDeclined: copyText.default("Okay, I'll leave that."),
  /** A tap on an offer that has gone, was taken already or ran out. */
  offerClosed: copyText.default("That offer has closed."),
  // A chain's own words (8A, CH1 onwards), kept in their own file.
  ...chainWords,
});

export type ErrandCopy = z.infer<typeof errandCopySchema>;
