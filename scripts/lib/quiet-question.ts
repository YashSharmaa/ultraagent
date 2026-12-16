/**
 * The question of whom a count of who went quiet includes (decisions QCN50 to QCN53), as a lane
 * meets it: one place every scenario that asks who they have gone quiet with goes through, so each
 * says the scope it means and taps that choice as a person would. Its own decision layer reads a
 * scenario's ask as a quiet count whose words leave whom open (`quietDecisionOf`), the question
 * comes with three buttons, and the tap is the button's own words, linked to the message that
 * carries it, as Telegram sends it. Their model then starts the job again, as the offer's note asks.
 * A scenario that names no scope reads as no quiet count, and meets no question.
 */
import controlPlane from "../../config/control-plane.ts";
import type { QuietScope } from "../../core/records/scope.ts";
import { quietScopes } from "../../core/records/scope.ts";

/** One answer of a lane's decision layer, in the wire's shape. */
type LaneAnswer =
  | {
      readonly type: "predicate";
      readonly name: string;
      readonly probability: number;
    }
  | {
      readonly type: "choice";
      readonly name: string;
      readonly choice: string;
      readonly confidence: number;
    };

/**
 * The lane's reading of a quiet question by its name, or undefined for any other: a quiet count
 * whose words leave whom open where the scenario means a scope, and no quiet count where it does not.
 */
export function quietDecisionOf(
  name: string,
  whom: QuietScope | undefined
): LaneAnswer | undefined {
  if (name === "asks_quiet") {
    return {
      type: "predicate",
      name,
      probability: whom === undefined ? 0.01 : 0.95,
    };
  }
  if (name === "quiet_whom") {
    return { type: "choice", name, choice: "not_said", confidence: 0.95 };
  }
  // A typed answer the code could not read: the scenario's own scope, as a careful reader reads it.
  if (name === "quiet_choice") {
    return {
      type: "choice",
      name,
      choice: whom ?? "none",
      confidence: 0.95,
    };
  }
  return undefined;
}

/** The words of the button for a scope, as the plane words it. */
function quietChoiceLabel(scope: QuietScope) {
  const label =
    controlPlane.copy.tasks.quietWhomChoices[quietScopes.indexOf(scope)];
  if (label === undefined) throw new Error(`No choice for ${scope}.`);
  return label;
}

/** A button as a lane's fake Telegram holds it. */
interface LaneButton {
  readonly text: string;
  readonly callback_data?: string | undefined;
}

/**
 * Meets the question and chooses the scope the scenario means: waits for the question with its
 * three buttons, checks it is worded as the plane words it, has their model start the job again,
 * and taps the choice. Returns the question's words.
 */
export async function chooseWhomToCount(input: {
  readonly scope: QuietScope;
  /** The question once it reached them: its words, buttons and message id, or none yet. */
  readonly question: () =>
    | {
        readonly text: string;
        readonly buttons: readonly LaneButton[];
        readonly messageId: number;
      }
    | undefined;
  readonly until: (
    done: () => boolean,
    what: string,
    ms?: number
  ) => Promise<void>;
  /** Their model's next step: `start_task` again, as the offer's note asks. */
  readonly startAgain: () => void;
  readonly tap: (
    data: string,
    messageId: number,
    label: string
  ) => Promise<void>;
}) {
  await input.until(
    () => input.question() !== undefined,
    "the question of whom to count",
    30_000
  );
  const asked = input.question();
  if (asked === undefined) throw new Error("No question of whom to count.");
  if (!asked.text.startsWith(controlPlane.copy.tasks.quietWhom)) {
    throw new Error(`The question was worded otherwise: ${asked.text}`);
  }
  const labels = asked.buttons.map(({ text }) => text);
  const wanted = controlPlane.copy.tasks.quietWhomChoices;
  if (labels.join("|") !== wanted.join("|")) {
    throw new Error(`The question's buttons: ${JSON.stringify(labels)}`);
  }
  const label = quietChoiceLabel(input.scope);
  const button = asked.buttons.find(({ text }) => text === label);
  if (button?.callback_data === undefined) {
    throw new Error(`No button for ${input.scope}.`);
  }
  input.startAgain();
  await input.tap(button.callback_data, asked.messageId, label);
  return asked.text;
}
