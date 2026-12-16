/**
 * The fake vision model's look at a made video's stills, for the made-media lane
 * (`scripts/e2e-made.ts`). It counts what reached it on the wire: the stills as image parts, and
 * any file the route dropped from the call, which leaves its note in the file's place (S4).
 *
 * A look sent fewer stills than it was asked about answers as the real model did 4 times of 4 at
 * v0.19.5's final gate ("please resend the first three stills", SNX5): it cannot vouch for what it
 * did not see. One that saw them all answers as the scenario set.
 */
import { stillsQuestion } from "../../../../core/media/made-video.ts";
import type { LookVerdict } from "./world.ts";

/** The look's own question's first sentence, which only that call carries. */
const lookMark = stillsQuestion.slice(0, stillsQuestion.indexOf("."));

/**
 * The start of the note `withRecentFilesOnly` leaves for a dropped file
 * (`core/ports/llm-route/model.ts`, `droppedFileNote`, which is not exported).
 */
const droppedMark = "[A file they sent earlier. It is no longer attached here.";

/** Whether a model call is the look at a made video's stills. */
export function isStillsLook(body: string) {
  return body.includes(lookMark);
}

/** What one look was sent, and what it answers. */
export function readStillsLook(body: string, verdict: LookVerdict) {
  const images = body.split('"input_image"').length - 1;
  const dropped = body.split(droppedMark).length - 1;
  const answered: LookVerdict =
    dropped > 0
      ? { ok: false, problem: "please resend the first three stills" }
      : verdict;
  return { images, dropped, answered };
}
