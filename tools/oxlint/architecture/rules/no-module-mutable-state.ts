import path from "node:path";

import { defineRule } from "@oxlint/plugins";

import type { ESTree } from "@oxlint/plugins";

import { isTestFile, repositoryRelativePath } from "../layers.ts";

/**
 * A shared process serves many users, so core and adapters may not keep state at
 * module scope. Tables that never change are fine when the type says so.
 */
const statefulContainers = new Set(["Map", "Set", "WeakMap", "WeakSet"]);
const immutableConstructors = new Set(["Intl", "TextDecoder", "TextEncoder"]);
const readonlyTypeNames = new Set([
  "Readonly",
  "ReadonlyArray",
  "ReadonlyMap",
  "ReadonlySet",
]);
const memoizingCallees = /memoi[sz]e|cache|once|lru/iu;
const globalObjects = new Set(["global", "globalThis", "self", "window"]);
const globalMutators = new Set(["assign", "defineProperty", "set"]);
/**
 * Calls whose result holds no state of its own. Anything else at module scope could be
 * hiding a container or a closure, and a rule cannot see inside it, so it is refused.
 * Each entry is a function that gives the same answer every time and keeps nothing.
 */
const pureCallees = new Set([
  "defineAdapter",
  "plannedAdapter",
  // Round two's two call helpers wrap `defineAdapter` and add only a constant (R2X, VO-1).
  "defineTelephonyAdapter",
  "defineCallAgentAdapter",
  // A helper-defined adapter with its key's probe: a copy with one constant field more (GDB3).
  "withProbe",
  "defineControlPlane",
  "BigInt",
  "Boolean",
  "Number",
  "String",
  "Symbol",
]);
const pureMembers: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ["Date", new Set(["parse", "UTC"])],
  ["Math", new Set(["ceil", "floor", "max", "min", "round", "trunc"])],
  ["Number", new Set(["parseFloat", "parseInt"])],
  ["Object", new Set(["freeze"])],
  ["String", new Set(["raw"])],
]);
/** Zod's builders are pure. What it parses, and its registries, are something else. */
const zodImpure = new Set([
  "decode",
  "encode",
  "parse",
  "parseAsync",
  "registry",
  "safeParse",
  "safeParseAsync",
]);
/**
 * The module of zod's string formats said by name (`core/ports/formats.ts`, decision EQ77): each of
 * its `formats` builders is a zod builder and nothing else, so what it is imported as is a root of
 * a schema chain, as `z` is. Only an import from that module counts.
 */
const formatsModule = "core/ports/formats";

/** Only for a value typed readonly: the type says what it is meant to be used as. */
const readonlyFactories: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ["Array", new Set(["from", "of"])],
  ["Object", new Set(["entries", "fromEntries", "keys", "values"])],
]);

function appliesTo(relativePath: string | undefined) {
  if (relativePath === undefined || isTestFile(relativePath)) return false;
  const [root] = relativePath.split(path.sep);
  return root === "core" || root === "adapters";
}

function isReadonlyAnnotation(annotation: ESTree.TSType | undefined): boolean {
  if (!annotation) return false;
  if (annotation.type === "TSTypeOperator") {
    return annotation.operator === "readonly";
  }
  return (
    annotation.type === "TSTypeReference" &&
    annotation.typeName.type === "Identifier" &&
    readonlyTypeNames.has(annotation.typeName.name)
  );
}

function isConstAssertion(node: ESTree.TSAsExpression) {
  return (
    node.typeAnnotation.type === "TSTypeReference" &&
    node.typeAnnotation.typeName.type === "Identifier" &&
    node.typeAnnotation.typeName.name === "const"
  );
}

function calleeName(node: ESTree.CallExpression | ESTree.NewExpression) {
  const { callee } = node;
  if (callee.type === "Identifier") return callee.name;
  if (
    callee.type === "MemberExpression" &&
    !callee.computed &&
    callee.property.type === "Identifier"
  ) {
    return callee.property.name;
  }
  return undefined;
}

function rootIdentifier(node: ESTree.Expression): string | undefined {
  let current: ESTree.Expression = node;
  while (current.type === "MemberExpression") current = current.object;
  return current.type === "Identifier" ? current.name : undefined;
}

/** The root of a call chain such as `z.object({}).min(1).parse`. */
function chainRoot(node: ESTree.Expression): string | undefined {
  let current: ESTree.Expression = node;
  for (;;) {
    if (current.type === "CallExpression") current = current.callee;
    else if (current.type === "MemberExpression") current = current.object;
    else break;
  }
  return current.type === "Identifier" ? current.name : undefined;
}

function zodChainIsPure(node: ESTree.Expression): boolean {
  let current: ESTree.Expression = node;
  for (;;) {
    if (current.type === "CallExpression") {
      current = current.callee;
    } else if (current.type === "MemberExpression") {
      if (
        current.property.type === "Identifier" &&
        zodImpure.has(current.property.name)
      ) {
        return false;
      }
      current = current.object;
    } else {
      return true;
    }
  }
}

export const noModuleMutableStateRule = defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Ban module-level mutable state in core/ and adapters/: a shared process serves many users.",
    },
    messages: {
      mutableBinding:
        "`{{kind}}` at module scope is shared across users. Hold state on an instance the composition root owns.",
      mutableLiteral:
        "This module-level literal can be mutated. Add `as const`, a readonly type, or Object.freeze.",
      mutableContainer:
        "A module-level {{name}} is shared across users. Hold it on an instance, or type it Readonly{{name}} if it is a fixed table.",
      instanceAtModuleScope:
        "`new {{name}}()` at module scope creates state shared across users. Create it per instance.",
      statefulRegex:
        "A module-level /g or /y regex keeps lastIndex between callers. Drop the flag or create it per call.",
      closureState:
        "A value computed by {{name}} at module scope can hide shared state in a closure.",
      mutableStatic:
        "A static class field is module-level state. Mark it readonly or move it to an instance.",
      moduleSideEffect:
        "A module-level statement runs once and mutates shared state. Move it into a function.",
      globalWrite:
        "Writing to {{name}} is module-level state by another name. Hold state on an instance.",
      moduleCall:
        "The result of {{name}} at module scope can hold shared state, and nothing here can see inside it. Compute it per call, or hold it on an instance.",
    },
    schema: [],
  },
  createOnce(context) {
    let enabled = false;
    const schemaNames = new Set<string>();

    /** Containers hide anywhere in a value, however readonly the outside of it looks. */
    const checkNested = (expression: ESTree.Expression): void => {
      switch (expression.type) {
        case "ArrayExpression":
          for (const element of expression.elements) {
            if (element && element.type !== "SpreadElement") {
              checkNested(element);
            }
          }
          return;
        case "ObjectExpression":
          for (const property of expression.properties) {
            if (property.type === "Property") checkNested(property.value);
          }
          return;
        case "ParenthesizedExpression":
        case "TSAsExpression":
        case "TSNonNullExpression":
        case "TSSatisfiesExpression":
          checkNested(expression.expression);
          return;
        case "NewExpression":
          checkNew(expression, undefined, true);
          return;
        case "CallExpression":
          checkCall(expression, undefined, true);
          return;
        case "ClassExpression":
          checkClass(expression);
          return;
        case "AwaitExpression":
          context.report({
            node: expression,
            messageId: "moduleCall",
            data: { name: "await" },
          });
          return;
        default:
      }
    };

    const checkInitializer = (
      expression: ESTree.Expression,
      annotation: ESTree.TSType | undefined
    ): void => {
      switch (expression.type) {
        case "ParenthesizedExpression":
        case "TSNonNullExpression":
        case "TSSatisfiesExpression":
          checkInitializer(expression.expression, annotation);
          return;
        case "SequenceExpression": {
          const last = expression.expressions.at(-1);
          if (last) checkInitializer(last, annotation);
          return;
        }
        case "TSAsExpression":
          if (isConstAssertion(expression)) {
            checkNested(expression.expression);
            return;
          }
          checkInitializer(
            expression.expression,
            annotation ?? expression.typeAnnotation
          );
          return;
        case "ArrayExpression":
        case "ObjectExpression":
          if (!isReadonlyAnnotation(annotation)) {
            context.report({ node: expression, messageId: "mutableLiteral" });
          }
          checkNested(expression);
          return;
        case "ConditionalExpression":
          checkInitializer(expression.consequent, annotation);
          checkInitializer(expression.alternate, annotation);
          return;
        case "LogicalExpression":
          checkInitializer(expression.left, annotation);
          checkInitializer(expression.right, annotation);
          return;
        case "Literal":
          if ("regex" in expression && /[gy]/u.test(expression.regex.flags)) {
            context.report({ node: expression, messageId: "statefulRegex" });
          }
          return;
        case "NewExpression":
          checkNew(expression, annotation, false);
          return;
        case "CallExpression":
          checkCall(expression, annotation, false);
          return;
        case "ClassExpression":
          checkClass(expression);
          return;
        case "AwaitExpression":
          context.report({
            node: expression,
            messageId: "moduleCall",
            data: { name: "await" },
          });
          return;
        default:
      }
    };

    const checkNew = (
      node: ESTree.NewExpression,
      annotation: ESTree.TSType | undefined,
      nested: boolean
    ) => {
      const name = calleeName(node) ?? "object";
      if (statefulContainers.has(name) || name === "Array") {
        if (nested || !isReadonlyAnnotation(annotation)) {
          context.report({
            node,
            messageId: "mutableContainer",
            data: { name },
          });
        }
        return;
      }
      if (name === "RegExp") {
        const [, flags] = node.arguments;
        const stated = flags?.type === "Literal" ? String(flags.value) : "";
        if (flags && (flags.type !== "Literal" || /[gy]/u.test(stated))) {
          context.report({ node, messageId: "statefulRegex" });
        }
        return;
      }
      const root =
        node.callee.type === "MemberExpression"
          ? rootIdentifier(node.callee)
          : name;
      if (root === undefined || !immutableConstructors.has(root)) {
        context.report({
          node,
          messageId: "instanceAtModuleScope",
          data: { name },
        });
      }
    };

    const checkCall = (
      node: ESTree.CallExpression,
      annotation: ESTree.TSType | undefined,
      nested: boolean
    ) => {
      const { callee } = node;
      if (
        callee.type === "ArrowFunctionExpression" ||
        callee.type === "FunctionExpression"
      ) {
        context.report({
          node,
          messageId: "closureState",
          data: { name: "an immediately invoked function" },
        });
        return;
      }
      const name = calleeName(node);
      if (name && memoizingCallees.test(name)) {
        context.report({ node, messageId: "closureState", data: { name } });
        return;
      }
      const object =
        callee.type === "MemberExpression" ? rootIdentifier(callee) : undefined;

      if (
        object &&
        name &&
        readonlyFactories.get(object)?.has(name) &&
        callee.type === "MemberExpression" &&
        callee.object.type === "Identifier"
      ) {
        if (nested || !isReadonlyAnnotation(annotation)) {
          context.report({ node, messageId: "mutableLiteral" });
        }
        return;
      }
      if (object === "Object" && name === "create") {
        context.report({ node, messageId: "mutableLiteral" });
        return;
      }

      // The arguments of an allowed call can still hold what the result will hold.
      for (const argument of node.arguments) {
        if (argument.type !== "SpreadElement") checkNested(argument);
      }

      if (callee.type === "Identifier" && pureCallees.has(callee.name)) return;
      if (
        callee.type === "MemberExpression" &&
        callee.object.type === "Identifier" &&
        name &&
        pureMembers.get(callee.object.name)?.has(name)
      ) {
        return;
      }
      const root = chainRoot(callee);
      if (
        root !== undefined &&
        (root === "z" || schemaNames.has(root)) &&
        zodChainIsPure(callee)
      ) {
        return;
      }
      context.report({
        node,
        messageId: "moduleCall",
        data: { name: name ?? "this call" },
      });
    };

    /** Names bound at module scope: a write through one is shared by every caller. */
    const moduleNames = new Set<string>();

    const checkVariableDeclaration = (node: ESTree.VariableDeclaration) => {
      for (const declarator of node.declarations) {
        if (declarator.id.type !== "Identifier") continue;
        moduleNames.add(declarator.id.name);
        // A schema built from a schema is a schema: `claim.optional()` holds no state.
        const root = declarator.init ? chainRoot(declarator.init) : undefined;
        if (
          declarator.init?.type === "CallExpression" &&
          root !== undefined &&
          (root === "z" || schemaNames.has(root)) &&
          zodChainIsPure(declarator.init)
        ) {
          schemaNames.add(declarator.id.name);
        }
      }
      if (node.kind !== "const") {
        context.report({
          node,
          messageId: "mutableBinding",
          data: { kind: node.kind },
        });
        return;
      }
      for (const declarator of node.declarations) {
        if (declarator.init) {
          checkInitializer(
            declarator.init,
            declarator.id.typeAnnotation?.typeAnnotation
          );
        }
      }
    };

    const checkClass = (node: ESTree.Class) => {
      for (const member of node.body.body) {
        if (member.type === "StaticBlock") {
          context.report({ node: member, messageId: "mutableStatic" });
        } else if (
          (member.type === "PropertyDefinition" ||
            member.type === "AccessorProperty") &&
          member.static
        ) {
          if (!("readonly" in member && member.readonly)) {
            context.report({ node: member, messageId: "mutableStatic" });
          }
          // Readonly keeps the name from changing. What it names can still be a Map.
          if (member.value) {
            checkInitializer(
              member.value,
              member.typeAnnotation?.typeAnnotation
            );
          }
        }
      }
    };

    /** `formats` from the formats module, under whatever local name it is imported as. */
    const noteFormatsImport = (node: ESTree.ImportDeclaration) => {
      const source = node.source.value;
      const relative = repositoryRelativePath(
        context.filename,
        path.resolve(context.cwd)
      );
      const from = source.startsWith("@core/")
        ? `core/${source.slice("@core/".length)}`
        : source.startsWith(".") && relative !== undefined
          ? path.posix.normalize(
              path.posix.join(
                path.posix.dirname(relative.split(path.sep).join("/")),
                source
              )
            )
          : source;
      if (from !== formatsModule) return;
      for (const specifier of node.specifiers) {
        if (
          specifier.type === "ImportSpecifier" &&
          specifier.imported.type === "Identifier" &&
          specifier.imported.name === "formats"
        ) {
          schemaNames.add(specifier.local.name);
        }
      }
    };

    /** A small helper that only wraps a builder, such as `optionalList(item)`. */
    const noteSchemaHelper = (node: ESTree.Function) => {
      const [only] = node.body?.body ?? [];
      if (
        node.id &&
        node.body?.body.length === 1 &&
        only?.type === "ReturnStatement" &&
        only.argument &&
        chainRoot(only.argument) === "z" &&
        zodChainIsPure(only.argument)
      ) {
        schemaNames.add(node.id.name);
      }
    };

    const checkStatement = (statement: ESTree.Node) => {
      switch (statement.type) {
        case "FunctionDeclaration":
          noteSchemaHelper(statement);
          return;
        case "ImportDeclaration":
          noteFormatsImport(statement);
          return;
        case "ExportAllDeclaration":
        case "TSDeclareFunction":
        case "TSEnumDeclaration":
        case "TSImportEqualsDeclaration":
        case "TSInterfaceDeclaration":
        case "TSModuleDeclaration":
        case "TSTypeAliasDeclaration":
          return;
        case "ClassDeclaration":
          checkClass(statement);
          return;
        case "VariableDeclaration":
          checkVariableDeclaration(statement);
          return;
        case "ExportNamedDeclaration":
          if (statement.declaration) checkStatement(statement.declaration);
          return;
        case "ExportDefaultDeclaration": {
          const { declaration } = statement;
          switch (declaration.type) {
            case "ClassDeclaration":
              checkClass(declaration);
              return;
            case "FunctionDeclaration":
            case "TSDeclareFunction":
            case "TSInterfaceDeclaration":
              return;
            default:
              checkInitializer(declaration, undefined);
              return;
          }
        }
        case "ExpressionStatement":
          if ("directive" in statement && statement.directive) return;
          context.report({
            node: statement,
            messageId: "moduleSideEffect",
          });
          return;
        default:
          context.report({
            node: statement,
            messageId: "moduleSideEffect",
          });
      }
    };

    const reportGlobalWrite = (node: ESTree.Node, name: string) => {
      context.report({ node, messageId: "globalWrite", data: { name } });
    };

    return {
      before() {
        moduleNames.clear();
        schemaNames.clear();
        enabled = appliesTo(
          repositoryRelativePath(context.filename, path.resolve(context.cwd))
        );
      },
      Program(node) {
        if (!enabled) return;
        for (const statement of node.body) checkStatement(statement);
      },
      AssignmentExpression(node) {
        if (!enabled || node.left.type !== "MemberExpression") return;
        const root = rootIdentifier(node.left);
        if (root && (globalObjects.has(root) || moduleNames.has(root))) {
          reportGlobalWrite(node, root);
        }
      },
      // A cast is how a readonly type gets written through anyway.
      TSAsExpression(node) {
        if (
          !enabled ||
          node.expression.type !== "Identifier" ||
          !moduleNames.has(node.expression.name) ||
          node.typeAnnotation.type !== "TSTypeReference" ||
          node.typeAnnotation.typeName.type !== "Identifier" ||
          !["Array", ...statefulContainers].includes(
            node.typeAnnotation.typeName.name
          )
        ) {
          return;
        }
        reportGlobalWrite(node, node.expression.name);
      },
      UpdateExpression(node) {
        if (!enabled || node.argument.type !== "MemberExpression") return;
        const root = rootIdentifier(node.argument);
        if (root && globalObjects.has(root)) reportGlobalWrite(node, root);
      },
      CallExpression(node) {
        if (!enabled || node.callee.type !== "MemberExpression") return;
        const object = rootIdentifier(node.callee);
        const name = calleeName(node);
        const [target] = node.arguments;
        if (
          (object === "Object" || object === "Reflect") &&
          name &&
          globalMutators.has(name) &&
          target?.type === "Identifier" &&
          (globalObjects.has(target.name) || moduleNames.has(target.name))
        ) {
          reportGlobalWrite(node, target.name);
        }
      },
    };
  },
});
