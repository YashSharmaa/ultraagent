/**
 * Whether a job is a picture to make or change (OM-1, rulings E2 and E13; any kind since AR1, after a
 * replay's picture went to a research job, which holds no image tool). A code machine
 * draws a scene as clip-art and cannot change a photo-like picture at all, while the image model
 * makes one and `edit_image` changes the same picture; both tools are deferred, so a coordinator
 * that never searched the catalog started a code job instead. One typed question at the job's
 * start, asked beside the job's kind in the same request, settles it: on a clear yes, where picture
 * making is on, the code job is refused with a result that brings both picture tools back, so the
 * coordinator's next call holds them by name. Nothing is added to any turn's words before that.
 * A chart, a graph or a diagram stays with code, and a no, a late, refused or unsure answer starts
 * the job as before (decision QQ1). Pure.
 */
import { asDecideQuestion } from "../control-plane/registry/snapshot";
import type { RegistryView } from "../control-plane/registry/snapshot";
import { RegistryFillError } from "../control-plane/registry/fill";
import type { DecideAnswer, DecideQuestion } from "../ports/llm";
import { chanceOfChosen, yesFrom } from "../turn/chance";

export const pictureQuestionId = "asks_to_make_or_change_a_picture";

/** A clear yes only: below this the job starts as the coordinator named it. */
const pictureFrom = 0.7;

/** The tools a refused picture job brings back, by their names in `config/tools.ts`. */
export const pictureTools = ["make_image", "edit_image"] as const;

/**
 * The question, asked over the same state as the job's kind (`person_asked` and `job`, from
 * `shoppingState`). Built per call, as every bundle is.
 */
export function pictureQuestion(prompts: RegistryView): DecideQuestion {
  return asDecideQuestion(prompts.question("question/picture.asks-picture"));
}

/** Whether the answers say it is a picture to make or change: a clear yes only. */
export function asksForPicture(answers: readonly DecideAnswer[]) {
  return yesFrom(answers, pictureQuestionId, pictureFrom);
}

/**
 * What `start_task` gives back for a code job that is a picture, where picture making is on. No job
 * starts and nothing is spent; `brings_back` puts both picture tools on the coordinator's next call
 * (`broughtBackBy` in `core/turn/deferred-tools.ts`). The words are the result's, never a
 * description's (K10).
 */
export function pictureRefusal() {
  return {
    started: false,
    brings_back: [...pictureTools],
    note: "No job started: this is a picture, which the image model makes in this turn and no job can. Call make_image now with what they described, or edit_image to change a picture made here or one they sent. Charts and diagrams stay with start_task.",
  } as const;
}

/**
 * The rest of what a turn makes with a tool of its own, never a job (AR1): a voice, a sound, a
 * video, and for a job that only reads pages, a file from what is already in the chat. A research
 * job holds none of the media tools, so a picture sent to one came back "couldn't back up" with
 * no image model called; a job kind that lacks the tool an ask needs is refused at
 * its start, with that tool named and brought back. Asked beside the job's kind in the same
 * request, over the same state. A clear choice only: anything else starts the job as before.
 */
const madeByTurnQuestionId = "what_the_job_is_asked_to_make";

/**
 * Each thing the turn makes, the tools that make it, by their names in `config/tools.ts`. The
 * picture on a page named in the chat is `show_photo`'s, which fetches it on our server: a code
 * machine has no network, and a job sent for one came back "The retry failed at DNS resolution"
 * (decision PPR3).
 */
export const madeByTurn = {
  spoken_audio: ["make_audio"],
  sound_or_music: ["make_sound"],
  video: ["make_video"],
  file_from_chat: ["make_document"],
  picture_from_page: ["show_photo"],
} as const satisfies Readonly<Record<string, readonly string[]>>;

export type MadeByTurn = keyof typeof madeByTurn;

/** Every seed the reading of what the job is asked to make may use. */
export const madeByTurnArtifacts = [
  "question/picture.asks-picture",
  "question/picture.made-by-turn",
] as const;

/**
 * The question, offering only what the turn can make here, in the order given, then
 * `something_else`. Every option's words are its seed's (decision PRG72): code only chooses which
 * stand, as code chooses every sentence (design 2.1), and a seed missing one of them is refused.
 * Built per call, as every bundle is.
 */
export function madeByTurnQuestion(
  prompts: RegistryView,
  offered: readonly MadeByTurn[]
): DecideQuestion {
  const question = asDecideQuestion(
    prompts.question("question/picture.made-by-turn")
  );
  if (question.kind !== "choice") {
    throw new RegistryFillError(`${question.id} is not a choice.`);
  }
  const optionOf = (value: string) => {
    const found = question.options.find((option) => option.value === value);
    if (found === undefined) {
      throw new RegistryFillError(`${question.id} has no option ${value}.`);
    }
    return found;
  };
  return {
    ...question,
    options: [...offered, "something_else"].map(optionOf),
  };
}

/** What the answers say the turn makes, on a clear choice among those offered, or undefined. */
export function madeByTurnOf(
  answers: readonly DecideAnswer[],
  offered: readonly MadeByTurn[]
): MadeByTurn | undefined {
  const answer = answers.find(({ id }) => id === madeByTurnQuestionId);
  const chosen = offered.find((value) => value === answer?.value);
  if (chosen === undefined) return undefined;
  return (chanceOfChosen(answer) ?? 0) >= pictureFrom ? chosen : undefined;
}

/** What `start_task` gives back for such a job: nothing starts, and the tool that makes it is named. */
export function madeByTurnRefusal(made: MadeByTurn) {
  const [tool] = madeByTurn[made];
  return {
    started: false,
    brings_back: [...madeByTurn[made]],
    note:
      made === "picture_from_page"
        ? "No job started: a job cannot fetch a picture, and show_photo sends it in this turn, from a page's own picture, with its source under it. Call show_photo now: with of, what it shows in their words or your last reply's, or with the full address of the one page they mean, as it is in this chat."
        : `No job started: a job cannot make this, and ${tool} makes it in this turn. Call ${tool} now with what they asked; start a job only for a part that needs the web.`,
  } as const;
}
