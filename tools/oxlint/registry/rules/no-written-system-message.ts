import { defineRule } from "@oxlint/plugins";
import type { ESTree, Scope, Variable } from "@oxlint/plugins";

import {
  contentIsWritten,
  isWrittenWords,
  literalValue,
  shippingFile,
  valueOf,
} from "../written.ts";

const roles: ReadonlySet<string> = new Set(["developer", "system"]);

/**
 * The value a name in this file stands for, where it is one `const` with an initial value: the
 * route model's notes were consts a system message named, so the words were written in code with
 * no literal at the message (registry batch 6, decision PRG199). Anything else is not followed.
 */
function constValueOf(variable: Variable | undefined) {
  if (variable?.defs.length !== 1) return undefined;
  const [definition] = variable.defs;
  if (definition?.type !== "Variable") return undefined;
  const declarator = definition.node;
  const declaration = definition.parent;
  if (
    declarator.type !== "VariableDeclarator" ||
    declarator.id.type !== "Identifier" ||
    declaration?.type !== "VariableDeclaration" ||
    declaration.kind !== "const" ||
    declarator.init === null
  ) {
    return undefined;
  }
  return declarator.init;
}

/**
 * A system or developer message whose words are written in the code (design 5.2 item 4), an error
 * since registry batch 2 moved every one into `config/prompts/system/` (decision PRG46): the port
 * type already refuses a plain string there, and this is the backstop for a file that passes `any`,
 * and for a wire message, whose content no port type holds. Since batch 6 (PRG199) it reads a name
 * too, through the consts of its file, a few at most: a message whose content, or one of whose text
 * parts, names a const holding written words is written in code all the same.
 */
export const noWrittenSystemMessageRule = defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Ban a system or developer message whose words are written in code, outside the prompt registry.",
    },
    messages: {
      literalSystemMessage:
        "A {{role}} message written in code is words a model reads with no artifact. Fill one from the registry.",
    },
    schema: [],
  },
  createOnce(context) {
    let checked = false;

    /** What a name stands for in this file: its one const's value, or nothing. */
    const resolve = (node: ESTree.Node): ESTree.Node | undefined => {
      if (node.type !== "Identifier") return undefined;
      for (
        let scope: Scope | null = context.sourceCode.getScope(node);
        scope !== null;
        scope = scope.upper
      ) {
        const found = scope.set.get(node.name);
        if (found !== undefined) return constValueOf(found);
      }
      return undefined;
    };

    /** A value, or the const a name holds, a few names deep: written words in the code. */
    const writtenThrough = (node: ESTree.Node | undefined, depth = 0) => {
      if (node === undefined || depth > 4) return false;
      if (isWrittenWords(node)) return true;
      return writtenThrough(resolve(node), depth + 1);
    };

    /** A message's content as words in the code, read through the consts it names. */
    const contentWritten = (content: ESTree.Node | undefined) => {
      if (content === undefined) return false;
      if (contentIsWritten(content) || writtenThrough(content)) return true;
      const held =
        content.type === "ArrayExpression" ? content : resolve(content);
      if (held?.type !== "ArrayExpression") return false;
      return held.elements.some(
        (element) =>
          element?.type === "ObjectExpression" &&
          writtenThrough(valueOf(element, "text"))
      );
    };

    return {
      before() {
        checked = shippingFile(context.filename, context.cwd).ships;
      },
      ObjectExpression(node) {
        if (!checked) return;
        const role = literalValue(valueOf(node, "role"));
        if (
          role !== undefined &&
          roles.has(role) &&
          contentWritten(valueOf(node, "content"))
        ) {
          context.report({
            node,
            messageId: "literalSystemMessage",
            data: { role },
          });
        }
      },
    };
  },
});
