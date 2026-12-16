import { defineRule } from "@oxlint/plugins";

import type { ESTree, Scope, Variable } from "@oxlint/plugins";

import { definitionPath } from "../definition-paths.ts";
import { definitionReexportsIn } from "../owners.ts";
import { isStringLiteral } from "../../shared/literals.ts";
import { modulesNamed } from "../modules.ts";
import { shippingFile } from "../written.ts";

/** The definers, each a function whose result eve reads as it is: none takes words written in code. */
const builderNames: ReadonlySet<string> = new Set([
  "registeredTool",
  "rawDefineTool",
  "registeredInstructions",
  "registeredSkill",
  "registeredMemory",
  "registeredAgent",
  "defineDynamic",
  "disableTool",
  "defineWorkflowTool",
  "defineTool",
  "defineInstructions",
  "defineSkill",
  "defineMemory",
  "defineAgent",
]);

/** eve's own modules that export a definer, by their specifier. */
const eveDefiners = /^eve(?:\/(?:tools|instructions|skills|memory))?$/u;

/** Our modules that export a definer (the registry's own, and the browser worker's scrubbing one). */
const ownDefiners: ReadonlySet<string> = new Set([
  "agent/lib/registry/define",
  "agent/lib/registry/definitions",
  "agent/lib/tools/define",
  "agent/subagents/browser-agent/lib/tool-results",
]);

/** A name where the code writes one, of whatever kind the parser gives it. */
type NameNode = Extract<ESTree.Node, { readonly type: "Identifier" }>;

/** One of eve's own provided tools, re-exported as eve wrote it. */
const eveProvidedTool = /^eve\/tools\/[a-z_]+$/u;

/** A value with any `as`, `satisfies`, `!` or parentheses taken off, which change nothing it is. */
function unwrapped(node: ESTree.Node): ESTree.Node {
  if (
    node.type === "TSAsExpression" ||
    node.type === "TSSatisfiesExpression" ||
    node.type === "TSNonNullExpression" ||
    node.type === "ParenthesizedExpression"
  ) {
    return unwrapped(node.expression);
  }
  return node;
}

function nameOf(node: ESTree.ModuleExportName) {
  return node.type === "Literal" ? node.value : node.name;
}

/** A member's name where the code says it. */
function memberName(node: ESTree.MemberExpression) {
  if (!node.computed) {
    return node.property.type === "Identifier" ? node.property.name : undefined;
  }
  return isStringLiteral(node.property) ? node.property.value : undefined;
}

/** What a default export is, said back in a refusal. */
function described(node: ESTree.Node) {
  const bare = unwrapped(node);
  switch (bare.type) {
    case "ObjectExpression":
      return bare.properties.some(
        (property) => property.type === "SpreadElement"
      )
        ? "an object built with a spread"
        : "an object written here";
    case "CallExpression":
      return "the result of a call that defines nothing";
    case "Identifier":
      return `${bare.name}, which no definer made here`;
    default:
      return "a value no definer made";
  }
}

/**
 * A definition module's default export is a definer's own result, unchanged (the convergence cold
 * check on batch 7b, H3; decision PRG285): eve reads a tool, instructions, a skill, a memory or an
 * agent from a module's default export by its shape, so an object written in place
 * (`export default { content: "..." }`) or rebuilt by a spread
 * (`export default { ...askQuestion, description: "..." }`) passed every check of ours while eve
 * read its words. In a module eve reads a definition from, the default export must be a call of a
 * definer (the registry's, which take their words from a seed, or eve's own, whose words its patched
 * types hold to the door's), or a const the module set to one; a re-export only of one of eve's own
 * provided tools as eve wrote it, or of a module `definitionReexports` names; and the definition is
 * never changed after it is made (`Object.assign`, `Object.defineProperty`, a member written or
 * deleted). No file that ships imports a definition module's default, so none changes what eve
 * reads from another. The type layer stands beside this: every definer's result carries a brand a
 * spread drops (`tests/registry/definition-modules.test.ts`). A test, a script or an eval is not
 * read.
 */
export const definitionModulesRule = defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "A definition module's default export is a definer's own result, unchanged, and no shipping file imports it.",
    },
    messages: {
      notBuilt:
        "A module eve reads a definition from exports a definer's own result here, not {{what}}: eve reads its words by its shape, past every check of ours (H3). Make it with registeredTool, registeredInstructions or another definer.",
      unlistedReexport:
        "This module re-exports its definition from {{source}}, which is neither one of eve's own provided tools nor a module definitionReexports in tools/oxlint/registry/owners.ts names for it (H3).",
      mutated:
        "The definition this module exports is changed after it is made ({{what}}): eve reads the changed object, past every check of ours (H3).",
      importedDefinition:
        "{{source}} is a module eve reads a definition from: its default is eve's to read alone, and a file that imports it could change what eve reads (H3).",
    },
    schema: [],
  },
  createOnce(context) {
    let ships = false;
    let definition = false;
    let relative = "";
    let builders = new Set<string>();
    let built = new Set<Variable>();

    const variableOf = (node: NameNode): Variable | undefined => {
      let scope: Scope | null = context.sourceCode.getScope(node);
      while (scope !== null) {
        const variable = scope.set.get(node.name);
        if (variable !== undefined) return variable;
        scope = scope.upper;
      }
      return undefined;
    };
    /** Whether a call is a definer's: its callee a name this file imported as one. */
    const isBuilderCall = (node: ESTree.Node) => {
      const bare = unwrapped(node);
      if (bare.type !== "CallExpression") return false;
      const callee = unwrapped(bare.callee);
      if (callee.type !== "Identifier" || !builders.has(callee.name)) {
        return false;
      }
      return variableOf(callee)?.defs[0]?.type === "ImportBinding";
    };
    /** Whether a name stands for a const this module set to a definer's result. */
    const isBuiltName = (node: ESTree.Node) => {
      const bare = unwrapped(node);
      if (bare.type !== "Identifier") return false;
      const variable = variableOf(bare);
      return variable !== undefined && built.has(variable);
    };
    const checkDefault = (node: ESTree.Node, value: ESTree.Node) => {
      if (isBuilderCall(value) || isBuiltName(value)) return;
      context.report({
        node,
        messageId: "notBuilt",
        data: { what: described(value) },
      });
    };
    /** Whether a module names a file eve reads a definition from. */
    const namesDefinition = (source: string) =>
      [...modulesNamed(context.filename, source, context.cwd)].some((key) =>
        definitionPath.test(`${key}.ts`)
      );

    return {
      before() {
        const file = shippingFile(context.filename, context.cwd);
        ships = file.ships;
        relative = file.relative;
        definition = ships && definitionPath.test(relative);
        builders = new Set();
        built = new Set();
      },
      ImportDeclaration(node) {
        if (!ships || node.importKind === "type") return;
        const source = node.source.value;
        // A definition module's default, imported anywhere that ships.
        if (
          node.specifiers.some(
            (specifier) =>
              specifier.type === "ImportDefaultSpecifier" ||
              (specifier.type === "ImportSpecifier" &&
                specifier.importKind !== "type" &&
                nameOf(specifier.imported) === "default")
          ) &&
          namesDefinition(source)
        ) {
          context.report({
            node,
            messageId: "importedDefinition",
            data: { source },
          });
        }
        if (!definition) return;
        const definers =
          eveDefiners.test(source) ||
          [...modulesNamed(context.filename, source, context.cwd)].some((key) =>
            ownDefiners.has(key)
          );
        if (!definers) return;
        for (const specifier of node.specifiers) {
          if (
            specifier.type === "ImportSpecifier" &&
            specifier.importKind !== "type" &&
            builderNames.has(nameOf(specifier.imported))
          ) {
            builders.add(specifier.local.name);
          }
        }
      },
      VariableDeclarator(node) {
        if (
          !definition ||
          node.init === null ||
          node.id.type !== "Identifier"
        ) {
          return;
        }
        const declaration = node.parent;
        if (
          declaration.type === "VariableDeclaration" &&
          declaration.kind === "const" &&
          isBuilderCall(node.init)
        ) {
          for (const variable of context.sourceCode.getDeclaredVariables(
            node
          )) {
            built.add(variable);
          }
        }
      },
      ExportDefaultDeclaration(node) {
        if (!definition) return;
        checkDefault(node, node.declaration);
      },
      ExportNamedDeclaration(node) {
        if (!definition || node.exportKind === "type") return;
        for (const specifier of node.specifiers) {
          if (nameOf(specifier.exported) !== "default") continue;
          if (node.source === null) {
            checkDefault(specifier, specifier.local);
            continue;
          }
          const source = node.source.value;
          if (eveProvidedTool.test(source)) continue;
          if ((definitionReexportsIn(relative) ?? []).includes(source))
            continue;
          context.report({
            node: specifier,
            messageId: "unlistedReexport",
            data: { source },
          });
        }
      },
      TSExportAssignment(node) {
        if (!definition) return;
        context.report({
          node,
          messageId: "notBuilt",
          data: { what: "an `export =`" },
        });
      },
      CallExpression(node) {
        if (!definition) return;
        const callee = unwrapped(node.callee);
        if (callee.type !== "MemberExpression") return;
        const object = unwrapped(callee.object);
        const name = memberName(callee);
        if (
          object.type === "Identifier" &&
          object.name === "Object" &&
          (name === "assign" ||
            name === "defineProperty" ||
            name === "defineProperties" ||
            name === "setPrototypeOf") &&
          node.arguments[0] !== undefined &&
          isBuiltName(node.arguments[0])
        ) {
          context.report({
            node,
            messageId: "mutated",
            data: { what: `Object.${name}` },
          });
        }
      },
      AssignmentExpression(node) {
        if (!definition) return;
        const left = unwrapped(node.left);
        if (left.type === "MemberExpression" && isBuiltName(left.object)) {
          context.report({
            node,
            messageId: "mutated",
            data: { what: "a member written" },
          });
        }
      },
      UnaryExpression(node) {
        if (!definition || node.operator !== "delete") return;
        const argument = unwrapped(node.argument);
        if (
          argument.type === "MemberExpression" &&
          isBuiltName(argument.object)
        ) {
          context.report({
            node,
            messageId: "mutated",
            data: { what: "a member deleted" },
          });
        }
      },
    };
  },
});
