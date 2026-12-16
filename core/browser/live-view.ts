/**
 * When a picture of where the browser is goes to the person while their job still works (decision
 * PCM5). Such pictures are for a booking flow that stops before a commit: the review page with its
 * total, the cart, what a press showed. A hotel ask once asked which of two hotels to book and
 * nothing more, yet between "On it" and the answer came one hotel's date picker,
 * "Where it stopped on kaihotels.example. Nothing is confirmed yet.", where nothing was being
 * confirmed: every job's worker could send one, whatever the job was doing.
 *
 * Now one goes only where the job is in a booking flow as our code holds it, never as anyone's words
 * say: their yes to take a pick further is on the job's record, this browser has pressed or asked
 * about a press that commits them, or the page the picture shows is at a step of a booking that code
 * read off the page itself. Anywhere else the job's answer is its one message. Pure.
 */
import type { StageOutcome } from "./stage";

/**
 * The steps of a booking that code reads off a page by itself (`stageOfPage`): a cart with its own
 * total, a review page with its total and a press that commits, and what a press that committed
 * showed. A search is none of them, and nor is `details`, which any empty field labelled for an
 * email or a phone makes: a hotel's or a store's own page with a newsletter box reads as one, and
 * the choose question's picture would go again. A details step of a real booking is one by what
 * the run did there (their details shared, stand-ins typed, a press asked about).
 */
const bookingStages: ReadonlySet<StageOutcome["stage"]> = new Set([
  "cart",
  "review",
  "confirmed",
  "unconfirmed",
]);

export function pictureGoesWhileWorking(input: {
  /** Their yes to take a pick to the step before payment, as the job's record holds it. */
  readonly yesOnRecord: boolean;
  /**
   * A booking this browser is doing, as its run holds it: a press that commits them, pressed or
   * asked about, their details shared with a site, or stand-ins typed into a booking's form.
   */
  readonly commitInReach: boolean;
  /** The stage code read off the page the picture shows, where it read one. */
  readonly stage: StageOutcome["stage"] | undefined;
}) {
  return (
    input.yesOnRecord ||
    input.commitInReach ||
    (input.stage !== undefined && bookingStages.has(input.stage))
  );
}
