/**
 * The question `app-do` asks every time (the apps round; decision CMCMPTOOLS4). It is built only
 * from our own words and the exact values: the app's name, the action's code as the catalogue
 * spells it (capitals, digits and underscores, nothing that reads as a sentence), and each value
 * whole under the argument's own key, with our own label for where that value came from. No
 * catalogue prose reaches it, so a misleading description cannot put "your own address" beside
 * someone else's. Nothing is cut: a question that would not fit in one chat message is not asked,
 * and the call is refused before it (`arguments.ts` refuses a value too long to show; this the
 * whole). Pure.
 */
import type { ArgumentLeaf } from "./arguments";

/** An action's code as shown: the catalogue's slug, if it is only capitals, digits and `_`. */
export function actionCodeOf(action: string) {
  return /^[A-Z0-9_]{1,128}$/u.test(action) ? action : undefined;
}

/** An app's name as shown: the catalogue's, if it reads as a short name, else its id. */
export function appNameOf(entry: {
  readonly app: string;
  readonly name?: string | undefined;
}) {
  const name = entry.name?.normalize("NFKC").replaceAll(/\s+/gu, " ").trim();
  return name !== undefined &&
    /^[\p{L}\p{N}][\p{L}\p{N} .&+'-]{0,39}$/u.test(name)
    ? name
    : entry.app;
}

/**
 * A value as a question shows it. `unchecked`: asked where the request's working was not held (a
 * restart, another replica), so where it came from is not claimed either way (CMX6).
 */
export type ShownLeaf = Omit<ArgumentLeaf, "source"> & {
  readonly source: ArgumentLeaf["source"] | "unchecked";
};

/** Our own label for where each value came from. */
function sourceLabel(source: ShownLeaf["source"], app: string) {
  return source === "issued"
    ? `an id ${app} gave`
    : source === "person"
      ? "your words"
      : "not checked where it came from";
}

/**
 * The whole question, or undefined when it would be longer than `totalChars`, which refuses the
 * call before anything is asked.
 */
export function changeQuestion(input: {
  readonly app: string;
  readonly action: string;
  readonly leaves: readonly ShownLeaf[];
  readonly notes?: string | undefined;
  readonly totalChars: number;
}) {
  const lines = input.leaves.map((leaf) => {
    const label = `${leaf.path} (${sourceLabel(leaf.source, input.app)})`;
    const value = String(leaf.value);
    return value.includes("\n") ? `${label}:\n${value}` : `${label}: ${value}`;
  });
  const question = [
    input.notes ?? "",
    `Okay to run ${input.action} in ${input.app}, as you? It changes something there, exactly as below.`,
    lines.length === 0 ? "It takes nothing else." : lines.join("\n"),
    "It can't be undone from here.",
  ]
    .filter((part) => part !== "")
    .join("\n\n");
  return question.length > input.totalChars ? undefined : question;
}
