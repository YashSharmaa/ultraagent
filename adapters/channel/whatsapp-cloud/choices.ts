/**
 * How a question with options reaches a phone. Meta allows three buttons or ten list rows,
 * each with its own length limits, and refuses the whole message over any one of them. So
 * this picks the richest form everything fits, and numbered text when nothing does.
 */
import type { JsonObject } from "@core/control-plane/types";
import { choiceMenuLabel } from "@core/ports/channel";
import type { ChoiceOption } from "@core/ports/channel";

const limits = {
  buttons: 3,
  buttonTitle: 20,
  buttonId: 256,
  buttonBody: 1024,
  rows: 10,
  rowTitle: 24,
  rowDescription: 72,
  rowId: 200,
  listBody: 4096,
} as const;

/** What a question's words hold under its buttons, as the channel's entry states it (OBM2). */
export const askChars = limits.buttonBody;

function buttonsFit(prompt: string, options: readonly ChoiceOption[]) {
  return (
    options.length <= limits.buttons &&
    prompt.length <= limits.buttonBody &&
    new Set(options.map((option) => option.label)).size === options.length &&
    options.every(
      (option) =>
        option.label.length <= limits.buttonTitle &&
        option.id.length <= limits.buttonId
    )
  );
}

function listFits(prompt: string, options: readonly ChoiceOption[]) {
  return (
    options.length <= limits.rows &&
    prompt.length <= limits.listBody &&
    options.every(
      (option) =>
        option.label.length <= limits.rowTitle + limits.rowDescription &&
        option.id.length <= limits.rowId
    )
  );
}

/** A label too long for a row title runs on into the row's description. */
function rowOf(option: ChoiceOption): JsonObject {
  if (option.label.length <= limits.rowTitle) {
    return { id: option.id, title: option.label };
  }
  return {
    id: option.id,
    title: option.label.slice(0, limits.rowTitle),
    description: option.label.slice(limits.rowTitle),
  };
}

export type ChoiceForm =
  | { readonly kind: "interactive"; readonly interactive: JsonObject }
  | { readonly kind: "text"; readonly text: string };

export function choiceForm(
  prompt: string,
  options: readonly ChoiceOption[]
): ChoiceForm {
  if (buttonsFit(prompt, options)) {
    return {
      kind: "interactive",
      interactive: {
        type: "button",
        body: { text: prompt },
        action: {
          buttons: options.map((option) => ({
            type: "reply",
            reply: { id: option.id, title: option.label },
          })),
        },
      },
    };
  }
  if (listFits(prompt, options)) {
    return {
      kind: "interactive",
      interactive: {
        type: "list",
        body: { text: prompt },
        action: {
          button: choiceMenuLabel,
          sections: [{ title: choiceMenuLabel, rows: options.map(rowOf) }],
        },
      },
    };
  }
  return {
    kind: "text",
    text: [
      prompt,
      ...options.map(
        (option, index) => `${String(index + 1)}. ${option.label}`
      ),
    ].join("\n"),
  };
}
