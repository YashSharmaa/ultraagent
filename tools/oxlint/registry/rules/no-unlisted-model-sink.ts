import { defineRule } from "@oxlint/plugins";

import type { ESTree, Scope } from "@oxlint/plugins";

import { modelSinksLeftIn } from "../owners.ts";
import { isStringLiteral } from "../../shared/literals.ts";
import { shippingFile } from "../written.ts";

/** A value with any `as`, `satisfies` or `!` taken off, which change nothing it is. */
function unwrapped(node: ESTree.Node): ESTree.Node {
  if (
    node.type === "TSAsExpression" ||
    node.type === "TSSatisfiesExpression" ||
    node.type === "TSNonNullExpression"
  ) {
    return unwrapped(node.expression);
  }
  return node;
}

/** Words written where they stand: a string, or a template with no values in it. */
function writtenWords(node: ESTree.Node) {
  const bare = unwrapped(node);
  if (isStringLiteral(bare)) return bare.value;
  if (bare.type === "TemplateLiteral" && bare.expressions.length === 0) {
    return bare.quasis[0]?.value.cooked ?? undefined;
  }
  return undefined;
}

/** A property's key where the code says it: a name, or a string, computed or not. */
function keyName(key: ESTree.Node, computed: boolean) {
  if (!computed && key.type === "Identifier") return key.name;
  return writtenWords(key);
}

/** A member's name where the code says it: `a.name`, `a["name"]` or ``a[`name`]``. */
function memberName(node: ESTree.MemberExpression) {
  if (!node.computed) {
    return node.property.type === "Identifier" ? node.property.name : undefined;
  }
  return writtenWords(node.property);
}

/** An object literal's own property by its key. */
function propertyOf(node: ESTree.ObjectExpression, name: string) {
  return node.properties.find(
    (property): property is ESTree.ObjectProperty =>
      property.type === "Property" &&
      keyName(property.key, property.computed) === name
  );
}

/** Takes one of `words` off what is left on the list: false where none is left to take. */
function take(left: string[], words: string) {
  const at = left.indexOf(words);
  if (at === -1) return false;
  left.splice(at, 1);
  return true;
}

/**
 * Words a model reads at the sinks no type of ours reaches yet (registry batch 7b, design 8,
 * decision PRG248), held to lists that only shrink until 7b-2's types reach them: an approval's
 * denial reason (an object with `type: "denied"` and a `reason`, eve's `ApprovalStatus`, which a
 * model reads as its tool's refusal), an attachment error's message (`attachmentError(...)`, which
 * a model reads in a file's place) and a tool's `toModelOutput` (what a model reads of its result).
 * Each fails in a shipping file but where `modelSinksLeft` (tools/oxlint/registry/owners.ts) names
 * it, by its very words, as many times as it stands, and a listed one its file no longer holds fails
 * too, so the list only shrinks. `"denied"` is read through a const of the file's own and a spread
 * of one, and `attachmentError` by any name its import gives it. What it cannot read, named: the
 * words a caller hands a listed helper that builds the denial (`reasons[what]`, a function's
 * parameter), which 7b-2's types reach.
 */
export const noUnlistedModelSinkRule = defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Hold the model's sinks no type reaches yet (approval reasons, attachment errors, toModelOutput) to lists that only shrink.",
    },
    messages: {
      reason:
        "An approval's denial reason is what a model reads as its tool's refusal, and no type holds it to the registry yet (7b-2): none but where `modelSinksLeft` in tools/oxlint/registry/owners.ts names it word for word ({{words}}).",
      attachmentError:
        "An attachment error's message is what a model reads in a file's place, and no type holds it to the registry yet (7b-2): none but where `modelSinksLeft` names it word for word ({{words}}).",
      modelOutput:
        "`toModelOutput` is what a model reads of a tool's result, which no type of ours reaches: none but where `modelSinksLeft` names it, as many as it names.",
      listedGone:
        "`modelSinksLeft` in tools/oxlint/registry/owners.ts names {{what}} for this file, and it no longer stands here: take it off the list, which only shrinks.",
    },
    schema: [],
  },
  createOnce(context) {
    let ships = false;
    let reasonsLeft: string[] = [];
    let errorsLeft: string[] = [];
    let outputsLeft = 0;

    /** The declaration a name in this file binds, if any. */
    const definitionOf = (node: ESTree.Node, name: string) => {
      let scope: Scope | null = context.sourceCode.getScope(node);
      while (scope !== null) {
        const variable = scope.set.get(name);
        if (variable !== undefined) return variable.defs[0]?.node;
        scope = scope.upper;
      }
      return undefined;
    };
    /** What a const of the file's own holds, where the name is one. */
    const constValue = (node: ESTree.Node) => {
      const bare = unwrapped(node);
      if (bare.type !== "Identifier") return bare;
      const declarator = definitionOf(bare, bare.name);
      return declarator?.type === "VariableDeclarator" &&
        declarator.parent.type === "VariableDeclaration" &&
        declarator.parent.kind === "const" &&
        declarator.init !== null
        ? unwrapped(declarator.init)
        : bare;
    };
    /** Whether an object says it is a denial, itself or through a spread of a const of one. */
    const isDenial = (node: ESTree.ObjectExpression, depth = 0): boolean => {
      const type = propertyOf(node, "type");
      if (type !== undefined) {
        return writtenWords(constValue(type.value)) === "denied";
      }
      return (
        depth < 3 &&
        node.properties.some((property) => {
          if (property.type !== "SpreadElement") return false;
          const spread = constValue(property.argument);
          return (
            spread.type === "ObjectExpression" && isDenial(spread, depth + 1)
          );
        })
      );
    };
    /** Whether a callee is eve's `attachmentError`, by name, by an import's alias, or as a member. */
    const isAttachmentError = (callee: ESTree.Node) => {
      const bare = unwrapped(callee);
      if (bare.type === "MemberExpression") {
        return memberName(bare) === "attachmentError";
      }
      if (bare.type !== "Identifier") return false;
      if (bare.name === "attachmentError") return true;
      const definition = definitionOf(bare, bare.name);
      return (
        definition?.type === "ImportSpecifier" &&
        keyName(definition.imported, false) === "attachmentError"
      );
    };
    const anOutput = (node: ESTree.Node) => {
      if (outputsLeft > 0) {
        outputsLeft -= 1;
        return;
      }
      context.report({ node, messageId: "modelOutput" });
    };

    return {
      before() {
        const file = shippingFile(context.filename, context.cwd);
        ships = file.ships;
        const listed = modelSinksLeftIn(file.relative);
        reasonsLeft = [...(listed?.reasons ?? [])];
        errorsLeft = [...(listed?.attachmentErrors ?? [])];
        outputsLeft = listed?.modelOutputs ?? 0;
      },
      ObjectExpression(node) {
        if (!ships) return;
        for (const property of node.properties) {
          if (
            property.type === "Property" &&
            keyName(property.key, property.computed) === "toModelOutput"
          ) {
            anOutput(property);
          }
        }
        if (!isDenial(node)) return;
        const reason = propertyOf(node, "reason");
        if (reason === undefined) return;
        const words = context.sourceCode.getText(reason.value);
        if (!take(reasonsLeft, words)) {
          context.report({
            node: reason,
            messageId: "reason",
            data: { words },
          });
        }
      },
      MethodDefinition(node) {
        if (ships && keyName(node.key, node.computed) === "toModelOutput") {
          anOutput(node);
        }
      },
      PropertyDefinition(node) {
        if (ships && keyName(node.key, node.computed) === "toModelOutput") {
          anOutput(node);
        }
      },
      AssignmentExpression(node) {
        if (
          ships &&
          node.left.type === "MemberExpression" &&
          memberName(node.left) === "toModelOutput"
        ) {
          anOutput(node);
        }
      },
      CallExpression(node) {
        if (!ships || !isAttachmentError(node.callee)) return;
        const [message] = node.arguments;
        const words =
          message === undefined ? "" : context.sourceCode.getText(message);
        if (!take(errorsLeft, words)) {
          context.report({
            node,
            messageId: "attachmentError",
            data: { words },
          });
        }
      },
      "Program:exit"(node) {
        // What the list names for this file and the file no longer holds: the list only shrinks.
        const gone = [
          ...reasonsLeft.map((words) => `the denial reason ${words}`),
          ...errorsLeft.map((words) => `the attachment error ${words}`),
          ...(outputsLeft > 0
            ? [`${String(outputsLeft)} more toModelOutput`]
            : []),
        ];
        for (const what of gone) {
          context.report({ node, messageId: "listedGone", data: { what } });
        }
      },
    };
  },
});
