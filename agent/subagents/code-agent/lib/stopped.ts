/**
 * How a code run that may not take another call ends, in our own words (decision HX44). The relay
 * hands back what these say and nothing a model wrote about it.
 */
import type { CodeStopReason } from "@core/compute/budget";

/** Said for a run that stops, in our words. The relay hands back what this says and nothing else. */
export const stoppedLines: Readonly<Record<CodeStopReason, string>> = {
  budget:
    "The code job reached the money set aside for it, so it stopped there.",
  deadline: "The code job reached its time limit, so it stopped there.",
  not_running: "The code job was no longer running, so nothing more was done.",
  superseded: "A newer try of this job took over, so this run stopped.",
  gone: "The code job could not be found, so nothing was done.",
  screen_hold:
    "Something this job read gave instructions to an assistant, so no code was run for it. Nothing in it was followed.",
};

/** A code run that may not take another call. No retry signal: the framework does not try again. */
export class CodeRunStoppedError extends Error {
  readonly reason: CodeStopReason;

  constructor(reason: CodeStopReason) {
    super(stoppedLines[reason]);
    this.name = "CodeRunStoppedError";
    this.reason = reason;
  }
}

/** Said when the reply was not in the shape asked for, in our words. */
export const unreadReplyLine =
  "The code job ended without a reply in the shape it was asked for, so nothing it found can be stood behind.";

/** Said when the run failed for a reason that is not ours to word: never its own message. */
export const failedRunLine = "The code job stopped before it finished.";

/**
 * A code job whose work needed the network, which its machine never has (PPR6): our code's mark on
 * its settled reply, never a model's words, where nothing it found or made stands without it. Its
 * relay hands it back as it is, and the job ends as its own stop (`no_network`), never retried.
 */
export const noNetworkLine =
  "The job needed something from a web page, and its machine has no network, so nothing was fetched.";

/**
 * What the person reads for that job (PPR6), only where the research job it is handed to first
 * could not start (ONP5): what was not done, in plain words, with nothing of the machine in it, and
 * never a way they should ask differently. Nothing follows it (`no_network` is never offered back),
 * so it promises nothing "yet", and it never says the page was out of reach, which the chat itself
 * could read.
 */
export const noNetworkTold =
  "{{label}} needed a web page it had no way to open, so nothing came of it.";
