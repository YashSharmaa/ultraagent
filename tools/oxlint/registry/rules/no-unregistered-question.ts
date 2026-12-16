import { defineRule } from "@oxlint/plugins";

import type { ESTree } from "@oxlint/plugins";

import {
  isWrittenWords,
  literalValue,
  relativeOf,
  shippingLayers,
  valueOf,
} from "../written.ts";

/**
 * Where a quick question is read: the layers that ship, and the evals and scripts that ask the
 * questions a market is measured on (registry design D4). A test words its own through
 * `tests/helpers/questions.ts`, which makes registered text, and is not read.
 */
const questionLayers: ReadonlySet<string> = new Set([
  ...shippingLayers,
  "evals",
  "scripts",
]);

const questionKinds: ReadonlySet<string> = new Set([
  "choice",
  "predicate",
  "score",
]);

/** A field of a question whose words a model reads, written in the code. */
function writtenField(node: ESTree.ObjectExpression) {
  for (const name of ["prompt", "whenTrue", "whenFalse"]) {
    if (isWrittenWords(valueOf(node, name))) return name;
  }
  const levels = valueOf(node, "levels");
  if (
    levels?.type === "ArrayExpression" &&
    levels.elements.some((level) => isWrittenWords(level))
  ) {
    return "levels";
  }
  const options = valueOf(node, "options");
  if (
    options?.type === "ArrayExpression" &&
    options.elements.some(
      (option) =>
        option?.type === "ObjectExpression" &&
        isWrittenWords(valueOf(option, "description"))
    )
  ) {
    return "options";
  }
  return undefined;
}

/**
 * A quick question worded in code (design 5.2 item 5, decision PRG83): an object with a question's
 * `kind` whose prompt, meanings, levels or options' words are a string or a template literal. Since
 * batch 1 ended, `DecideQuestion`'s words are `RegisteredText` (PRG81), so such a question does not
 * compile; this is the backstop for a file that reaches the port through `any`, and an error.
 */
export const noUnregisteredQuestionRule = defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Ban a quick question worded in code: its words are the prompt registry's.",
    },
    messages: {
      literalQuestion:
        "A quick question's {{field}} written in code has no artifact. Read it from the registry's view.",
    },
    schema: [],
  },
  createOnce(context) {
    let checked = false;

    return {
      before() {
        const found = relativeOf(context.filename, context.cwd);
        const root = found?.relative.split("/")[0];
        checked =
          found !== undefined &&
          root !== undefined &&
          questionLayers.has(root) &&
          !found.test;
      },
      ObjectExpression(node) {
        if (!checked) return;
        const kind = literalValue(valueOf(node, "kind"));
        if (kind === undefined || !questionKinds.has(kind)) return;
        const field = writtenField(node);
        if (field !== undefined) {
          context.report({
            node,
            messageId: "literalQuestion",
            data: { field },
          });
        }
      },
    };
  },
});
