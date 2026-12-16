/**
 * A job's words and a routine's task, worded from their pieces by the view that reads them (registry
 * batch 7b, the design's 3.3; decisions PRG238 and PRG239). "They asked:" leads what they asked:
 * their words or a model's framed in `message/job.asked`'s slot, or our own sentence (a seed piece)
 * after the lead seed; "Your job:" leads what the job is told the same way; each piece after the
 * first is joined on as it was joined when it was written, a person's or a model's words in the
 * field's `.more` seed and ours as their seed; and a row's words from before the cutover go through
 * the field's `.legacy` seed alone. Every word is a seed's, filled from this view, so a kill or a row
 * of any of them reaches every job that carries it. What they asked and what a job is told as the row
 * keeps them for the judge, a status line and a log is the same words as plain text
 * (`piecesText`), which no framed slot takes.
 */
import type { KeptKind } from "../control-plane/registry/framed";
import { joinRegistered } from "../control-plane/registry/join";
import type { Piece, PieceWords } from "../control-plane/registry/pieces";
import type { RegistryView } from "../control-plane/registry/snapshot";
import type { RegisteredText } from "../ports/registered-text";

/** What they asked, as the worker's first message says it. */
export function askedWords(
  prompts: RegistryView,
  asked: PieceWords
): RegisteredText {
  const [first, ...rest] = asked;
  const opening =
    "framed" in first
      ? prompts.text("message/job.asked", { request: first.framed })
      : joinRegistered(
          [
            prompts.text("message/job.asked.lead"),
            "legacy" in first
              ? prompts.text("message/job.asked.legacy", {
                  request: first.legacy,
                })
              : prompts.piece(first.seed),
          ],
          " "
        );
  return rest.reduce(
    (text, piece) =>
      joinRegistered(
        [
          text,
          "framed" in piece
            ? prompts.text("message/job.asked.more", { request: piece.framed })
            : "legacy" in piece
              ? prompts.text("message/job.asked.legacy", {
                  request: piece.legacy,
                })
              : prompts.piece(piece.seed),
        ],
        piece.joined ?? "\n"
      ),
    opening
  );
}

/** What the job is told, as the worker's first message says it. */
export function toldWords(
  prompts: RegistryView,
  told: PieceWords
): RegisteredText {
  const [first, ...rest] = told;
  const opening =
    "framed" in first
      ? prompts.text("message/job.assignment", { assignment: first.framed })
      : joinRegistered(
          [
            prompts.text("message/job.assignment.lead"),
            "legacy" in first
              ? prompts.text("message/job.assignment.legacy", {
                  assignment: first.legacy,
                })
              : prompts.piece(first.seed),
          ],
          " "
        );
  return rest.reduce(
    (text, piece) =>
      joinRegistered(
        [
          text,
          "framed" in piece
            ? prompts.text("message/job.assignment.more", {
                assignment: piece.framed,
              })
            : "legacy" in piece
              ? prompts.text("message/job.assignment.legacy", {
                  assignment: piece.legacy,
                })
              : prompts.piece(piece.seed),
        ],
        piece.joined ?? "\n"
      ),
    opening
  );
}

/** A change they made, as one piece: theirs or a model's, or a row's from before the cutover. */
export type ChangePiece = Extract<
  Piece,
  { readonly framed: unknown } | { readonly legacy: unknown }
>;

/** One change, as the worker's first message says it. */
export function changeWords(
  prompts: RegistryView,
  change: ChangePiece
): RegisteredText {
  return "framed" in change
    ? prompts.text("message/job.since", { change: change.framed })
    : prompts.text("message/job.since.legacy", { change: change.legacy });
}

/** A routine's task: one piece, a person's or a model's words, ours, or a row's from before. */
export function routineTaskWords(
  prompts: RegistryView,
  task: Piece
): RegisteredText {
  if ("framed" in task) {
    return prompts.text("message/routine.task", { prompt: task.framed });
  }
  return joinRegistered(
    [
      prompts.text("message/routine.task.lead"),
      "legacy" in task
        ? prompts.text("message/routine.task.legacy", { prompt: task.legacy })
        : prompts.piece(task.seed),
    ],
    " "
  );
}

/** A routine's task as its scheduled report names it. */
export function reportTaskWords(
  prompts: RegistryView,
  task: Piece
): RegisteredText {
  if ("framed" in task) {
    return prompts.text("message/schedule.report.task", { task: task.framed });
  }
  return joinRegistered(
    [
      prompts.text("message/schedule.report.task-lead"),
      "legacy" in task
        ? prompts.text("message/schedule.report.task.legacy", {
            task: task.legacy,
          })
        : prompts.piece(task.seed),
    ],
    " "
  );
}

/**
 * The pieces as plain text, as the row keeps them for the judge, a status line and a log: each
 * piece's words, ours worded from this view, joined as they were written. Never a framed value.
 */
export function piecesText(
  prompts: RegistryView,
  pieces: readonly Piece<KeptKind>[]
): string {
  return pieces
    .map(
      (piece, at) =>
        `${at === 0 ? "" : (piece.joined ?? "\n")}${
          "framed" in piece
            ? piece.framed.words
            : "legacy" in piece
              ? piece.legacy.words
              : prompts.piece(piece.seed).text
        }`
    )
    .join("");
}
