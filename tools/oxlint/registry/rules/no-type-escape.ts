import { defineRule } from "@oxlint/plugins";

import type { ESTree, Scope } from "@oxlint/plugins";

import { typeEscapesLeftIn } from "../owners.ts";
import { isStringLiteral } from "../../shared/literals.ts";
import { shippingFile } from "../written.ts";

/**
 * A type checker's switch, wherever a comment holds it. TypeScript reads a directive by its start
 * alone (`/^\/\/\/?\s*@(ts-expect-error|ts-ignore)/` in its scanner), so `@ts-ignoreTHIS` and
 * `@ts-expect-errors` switch it off too, and no word may follow to make one look like words.
 */
const checkerDirective = /@ts-(?:ignore|expect-error|nocheck)/u;

/** A triple-slash reference directive, which pulls more declarations into the whole program. */
const referenceDirective = /^\/\s*<reference\s/u;

/** A declaration file, every statement of which is ambient. */
const declarationFile = /\.d\.[cm]?ts$/u;

/** A disable directive at a comment's start, as oxlint reads one. */
const disableDirective =
  /^[\s*/]*(?:oxlint|eslint)-disable(?:-next-line|-line)?(?![\w-])/u;

/**
 * The rules whose disable lets a value come round a type: every type-assertion rule, every
 * `no-unsafe-*` rule, `no-explicit-any`, `no-widen-then-assert`, `ban-ts-comment` (which guards the
 * checker's own switches), `no-non-null-assertion` and `no-known-value-widening`.
 */
const typeSafetyRule =
  /type-assertion|no-unsafe-|no-explicit-any|widen-then-assert|ban-ts-comment|no-non-null-assertion|known-value-widening/u;

/** Objects whose properties are the globals themselves. */
const globalObjects: ReadonlySet<string> = new Set([
  "globalThis",
  "window",
  "self",
  "global",
]);

/** The words after a disable directive (the rules it names and its reason), or none. */
function disableWords(comment: string) {
  const found = disableDirective.exec(comment);
  return found === null ? undefined : comment.slice(found[0].length).trim();
}

/** Whether a disable's words switch a type-safety rule off: one they name, or every rule. */
function disablesTypeSafety(words: string) {
  const end = words.search(/(?:^|\s)--/u);
  const rules = (end === -1 ? words : words.slice(0, end)).trim();
  return (
    rules === "" ||
    rules.split(",").some((rule) => typeSafetyRule.test(rule.trim()))
  );
}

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

/** A member's name where the code says it: `a.name`, `a["name"]` or ``a[`name`]``. */
function memberName(node: ESTree.MemberExpression) {
  if (!node.computed) {
    return node.property.type === "Identifier" ? node.property.name : undefined;
  }
  const { property } = node;
  if (isStringLiteral(property)) return property.value;
  if (
    property.type === "TemplateLiteral" &&
    property.expressions.length === 0
  ) {
    return property.quasis[0]?.value.cooked ?? undefined;
  }
  return undefined;
}

/** A property's key where the code says it. */
function keyName(key: ESTree.Node, computed: boolean) {
  if (!computed && key.type === "Identifier") return key.name;
  return isStringLiteral(key) ? key.value : undefined;
}

/** What a declaration is called, for its entry on the list. */
function bindingNames(node: ESTree.Node): readonly string[] {
  switch (node.type) {
    case "VariableDeclaration":
      return node.declarations.map((declarator) =>
        declarator.id.type === "Identifier" ? declarator.id.name : "a pattern"
      );
    case "TSDeclareFunction":
    case "FunctionDeclaration":
    case "ClassDeclaration":
    case "TSEnumDeclaration":
    case "TSInterfaceDeclaration":
    case "TSTypeAliasDeclaration":
      return [node.id?.name ?? "default"];
    case "TSModuleDeclaration":
      return [moduleName(node)];
    case "ExportNamedDeclaration":
      return node.declaration === null ? [] : bindingNames(node.declaration);
    case "ExportDefaultDeclaration": {
      if (node.declaration.type === "Identifier")
        return [node.declaration.name];
      const [name = "default"] = bindingNames(node.declaration);
      return [name];
    }
    case "TSExportAssignment":
      return ["export ="];
    case "TSNamespaceExportDeclaration":
      return [`namespace ${node.id.name}`];
    default:
      return [];
  }
}

/** A module's own reading of others in a declaration file, which declares nothing of its own. */
const declaresNothing: ReadonlySet<string> = new Set([
  "ImportDeclaration",
  "TSImportEqualsDeclaration",
  "ExportAllDeclaration",
  "EmptyStatement",
]);

/**
 * Whether a module declaration reaches the whole program: `declare global`, or a module named by a
 * string (an ambient module, or an augmentation of one, which merges into it wherever it is read).
 * A namespace is its file's own.
 */
function programWide(
  node: ESTree.TSModuleDeclaration | ESTree.TSGlobalDeclaration
) {
  return node.kind === "global" || node.id.type === "Literal";
}

function moduleName(
  node: ESTree.TSModuleDeclaration | ESTree.TSGlobalDeclaration
) {
  if (node.kind === "global") return "global";
  return node.id.type === "Literal"
    ? `module "${node.id.value}"`
    : `namespace ${node.id.type === "Identifier" ? node.id.name : "a path"}`;
}

/**
 * What an ambient declaration declares, by name: inside `declare global`, each thing it puts on the
 * globals as `global.<name>`, so a listed block cannot grow unseen; a module named by a string as
 * `module "<name>"`.
 */
function ambientNames(node: ESTree.Node): readonly string[] {
  if (node.type === "TSModuleDeclaration" && node.kind === "global") {
    const inner = node.body.body.flatMap((statement) =>
      bindingNames(statement)
    );
    return inner.length === 0
      ? ["global"]
      : inner.map((name) => `global.${name}`);
  }
  return bindingNames(node);
}

/** The class a member stands in, by name. */
function className(node: ESTree.Node | null | undefined): string {
  let current = node;
  while (current) {
    if (
      current.type === "ClassDeclaration" ||
      current.type === "ClassExpression"
    ) {
      return current.id?.name ?? "class";
    }
    current = current.parent;
  }
  return "class";
}

/** Whether a member stands in an ambient class, which is one declaration and listed as one. */
function inAmbientClass(node: ESTree.Node | null | undefined): boolean {
  let current = node;
  while (current) {
    if (
      current.type === "ClassDeclaration" ||
      current.type === "ClassExpression"
    ) {
      return current.type === "ClassDeclaration" && current.declare === true;
    }
    current = current.parent;
  }
  return false;
}

/** Whether a node stands in an ambient module or `declare global`, listed as the one declaration. */
function inAmbientModule(node: ESTree.Node | null | undefined): boolean {
  let current = node?.parent;
  while (current) {
    if (current.type === "TSModuleDeclaration") return true;
    current = current.parent;
  }
  return false;
}

/** Whether a name stands in a type, where it is no value and calls nothing. */
function inType(node: ESTree.Node) {
  const { parent } = node;
  return (
    parent !== null &&
    parent.type.startsWith("TS") &&
    parent.type !== "TSAsExpression" &&
    parent.type !== "TSSatisfiesExpression" &&
    parent.type !== "TSNonNullExpression" &&
    parent.type !== "TSTypeAssertion" &&
    parent.type !== "TSInstantiationExpression"
  );
}

/**
 * TypeScript's unsound features, closed by name in the code that ships (registry batch 7b, design
 * 3.5, decision PRG247). A type follows a value through every step the compiler checks, so each
 * place a model reads takes a type only the registry or a person's or a model's own words can make;
 * these are the ways round a type that need no cast, which the type-aware rules already refuse:
 * the type checker's own switches (`@ts-expect-error`, `@ts-ignore`, `@ts-nocheck`), a disable of a
 * type-safety rule, an overload (its implementation is checked against its signatures loosely), an
 * ambient `declare` (a value or a type said to exist, taken at its word), and a call no type checks
 * (`Reflect.apply`, `Reflect.construct`, a function made from words, `eval`). Each fails in a
 * shipping file but where `typeEscapesLeft` (tools/oxlint/registry/owners.ts) names it, as many
 * times as it names it; the first and last have no list, since none ships. A test, a script or an
 * eval is read for one thing alone: a declaration the whole program reads (`declare global`, a
 * module named by a string, a declaration file, a reference directive), since one program checks
 * them with the code that ships, and a test's augmentation would reach every file. A listed entry
 * its file no longer holds fails too, so the list only shrinks. Type predicates, method bivariance
 * and array widening forge a type with none of these, so the brands' private fields and the ledger
 * at the model's door hold those at run time (design 3.6).
 */
export const noTypeEscapeRule = defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Ban TypeScript's unsound features in shipping code: checker directives, type-safety disables, overloads, ambient declarations and unchecked calls.",
    },
    messages: {
      tsDirective:
        "No `@ts-expect-error`, `@ts-ignore` or `@ts-nocheck` in code that ships: each switches the type checker off, the way a string is forged as a type only the registry may make. Fix the type.",
      typeSafetyDisable:
        "No type-safety rule switched off in code that ships, but where `typeEscapesLeft` in tools/oxlint/registry/owners.ts names it word for word: {{words}}",
      overload:
        "No overload in code that ships, but where `typeEscapesLeft` names it: an implementation is checked against its overloads loosely, so it can hand a caller what no type allows ({{name}}).",
      ambientDeclare:
        "No ambient declaration in code that ships, and none the whole program reads in any file (a test's, a script's or an eval's `declare module` or `declare global`, a declaration file, a reference directive), but where `typeEscapesLeft` names it: `declare` says a value or a type exists without making it, and the checker takes its word, in every file one program checks ({{name}}).",
      dynamicCall:
        "No {{name}} in code that ships: it calls or makes a function with no type checking what it is handed, a road round every type of ours.",
      listedGone:
        "`typeEscapesLeft` in tools/oxlint/registry/owners.ts names {{what}} for this file, and it no longer stands here: take it off the list, which only shrinks.",
    },
    schema: [],
  },
  createOnce(context) {
    let ships = false;
    let relative = "";
    let declaration = false;
    let listed: ReturnType<typeof typeEscapesLeftIn>;
    let disablesLeft: string[] = [];
    let overloadsSeen = new Map<string, number>();
    let declaresLeft: string[] = [];

    /** A name no binding of the file's own gives: the global, as the anti-slop rules read it. */
    const isGlobal = (node: ESTree.Node) => {
      if (node.type !== "Identifier") return false;
      if (context.sourceCode.isGlobalReference(node)) return true;
      let scope: Scope | null = context.sourceCode.getScope(node);
      while (scope !== null) {
        const variable = scope.set.get(node.name);
        if (variable !== undefined) return variable.defs.length === 0;
        scope = scope.upper;
      }
      return true;
    };
    const isGlobalObject = (node: ESTree.Node): boolean => {
      const bare = unwrapped(node);
      if (bare.type === "Identifier") {
        return globalObjects.has(bare.name) && isGlobal(bare);
      }
      if (bare.type === "MemberExpression") {
        const name = memberName(bare);
        return (
          name !== undefined &&
          globalObjects.has(name) &&
          isGlobalObject(bare.object)
        );
      }
      return false;
    };
    /** `name` itself: the global, where no binding shadows it, or a global object's own. */
    const isGlobalNamed = (node: ESTree.Node, name: string): boolean => {
      const bare = unwrapped(node);
      if (bare.type === "Identifier")
        return bare.name === name && isGlobal(bare);
      if (bare.type === "MemberExpression") {
        return memberName(bare) === name && isGlobalObject(bare.object);
      }
      return false;
    };

    const reportAmbient = (node: ESTree.Node) => {
      const names = ambientNames(node);
      // A declaration with no name this rule can read is refused as one, never let through.
      for (const name of names.length === 0 ? ["a declaration"] : names) {
        const at = declaresLeft.indexOf(name);
        if (at === -1) {
          context.report({ node, messageId: "ambientDeclare", data: { name } });
        } else {
          declaresLeft.splice(at, 1);
        }
      }
    };
    const reportOverload = (node: ESTree.Node, name: string) => {
      const seen = (overloadsSeen.get(name) ?? 0) + 1;
      overloadsSeen.set(name, seen);
      if (seen > (listed?.overloads?.[name] ?? 0)) {
        context.report({ node, messageId: "overload", data: { name } });
      }
    };
    /** A declaration file's own statement, which `Program` reads, every one of them ambient. */
    const declarationFileStatement = (node: ESTree.Node) =>
      declaration &&
      (node.parent?.type === "Program" ||
        (node.parent?.type === "ExportNamedDeclaration" &&
          node.parent.parent.type === "Program"));
    const declared = (node: ESTree.Node & { readonly declare?: boolean }) => {
      if (ships && node.declare === true && !declarationFileStatement(node)) {
        reportAmbient(node);
      }
    };

    return {
      before() {
        const file = shippingFile(context.filename, context.cwd);
        ships = file.ships;
        relative = file.relative;
        declaration = declarationFile.test(context.filename);
        listed = typeEscapesLeftIn(relative);
        disablesLeft = [...(listed?.disables ?? [])];
        overloadsSeen = new Map();
        declaresLeft = [...(listed?.declares ?? [])];
      },
      Program(node) {
        // One program checks every file, the tests', scripts' and evals' with the code that ships
        // (tsconfig.json's `**/*.ts`), so what reaches the whole program is read in every file: a
        // declaration file, every statement of which is ambient, and a reference directive.
        if (declaration && listed?.declarationFile !== true) {
          context.report({
            node,
            messageId: "ambientDeclare",
            data: { name: "a declaration file" },
          });
        }
        if (declaration) {
          for (const statement of node.body) {
            if (declaresNothing.has(statement.type)) continue;
            if (
              statement.type === "ExportNamedDeclaration" &&
              statement.declaration === null
            ) {
              continue;
            }
            reportAmbient(statement);
          }
        }
        for (const comment of node.comments) {
          const loc = {
            start: context.sourceCode.getLocFromIndex(comment.start),
            end: context.sourceCode.getLocFromIndex(comment.end),
          };
          if (
            comment.type === "Line" &&
            referenceDirective.test(comment.value)
          ) {
            context.report({
              loc,
              messageId: "ambientDeclare",
              data: { name: "a reference directive" },
            });
          }
          if (!ships) continue;
          if (checkerDirective.test(comment.value)) {
            context.report({ loc, messageId: "tsDirective" });
          }
          const words = disableWords(comment.value);
          if (words === undefined || !disablesTypeSafety(words)) continue;
          const at = disablesLeft.indexOf(words);
          if (at === -1) {
            context.report({
              loc,
              messageId: "typeSafetyDisable",
              data: { words: words === "" ? "every rule" : words },
            });
          } else {
            disablesLeft.splice(at, 1);
          }
        }
      },
      VariableDeclaration: declared,
      ClassDeclaration: declared,
      TSEnumDeclaration: declared,
      TSInterfaceDeclaration: declared,
      TSTypeAliasDeclaration: declared,
      TSModuleDeclaration(node) {
        if (declarationFileStatement(node)) return;
        // `declare global` and a module named by a string reach the whole program, in any file;
        // a namespace is its file's own, read only in the code that ships.
        if (
          programWide(node) ? !inAmbientModule(node) : ships && node.declare
        ) {
          reportAmbient(node);
        }
      },
      TSDeclareFunction(node) {
        if (!ships || inAmbientModule(node) || declarationFileStatement(node)) {
          return;
        }
        if (node.declare) {
          reportAmbient(node);
          return;
        }
        reportOverload(node, node.id?.name ?? "default");
      },
      MethodDefinition(node) {
        if (
          !ships ||
          node.value.type !== "TSEmptyBodyFunctionExpression" ||
          inAmbientClass(node)
        ) {
          return;
        }
        const key = keyName(node.key, node.computed) ?? "a computed name";
        reportOverload(node, `${className(node)}.${key}`);
      },
      PropertyDefinition(node) {
        if (!ships || !node.declare || inAmbientClass(node)) return;
        const key = keyName(node.key, node.computed) ?? "a computed name";
        const name = `${className(node)}.${key}`;
        const at = declaresLeft.indexOf(name);
        if (at === -1) {
          context.report({ node, messageId: "ambientDeclare", data: { name } });
        } else {
          declaresLeft.splice(at, 1);
        }
      },
      MemberExpression(node) {
        if (!ships) return;
        const name = memberName(node);
        if (
          (name === "apply" || name === "construct") &&
          isGlobalNamed(node.object, "Reflect")
        ) {
          context.report({
            node,
            messageId: "dynamicCall",
            data: { name: `Reflect.${name}` },
          });
        } else if (
          (name === "eval" || name === "Function" || name === "Reflect") &&
          isGlobalObject(node.object)
        ) {
          // A global object's own `Reflect` is read whole here; its methods are read above.
          const parent = node.parent;
          if (name === "Reflect" && parent.type === "MemberExpression") return;
          context.report({ node, messageId: "dynamicCall", data: { name } });
        }
      },
      VariableDeclarator(node) {
        if (!ships || node.init === null) return;
        // The server's own globals taken whole, so `eval` or `Function` is reached off a name the
        // checks above do not know. A page script's `window` walks its frames, and stays.
        if (node.id.type === "Identifier") {
          const init = unwrapped(node.init);
          if (
            init.type === "Identifier" &&
            (init.name === "globalThis" || init.name === "global") &&
            isGlobal(init)
          ) {
            context.report({
              node,
              messageId: "dynamicCall",
              data: { name: "a global object taken whole" },
            });
          }
          return;
        }
        if (node.id.type !== "ObjectPattern") return;
        const keys = node.id.properties.map((property) =>
          property.type === "Property"
            ? (keyName(property.key, property.computed) ?? "a computed name")
            : "the rest"
        );
        const fromReflect =
          isGlobalNamed(node.init, "Reflect") &&
          keys.some((key) =>
            ["apply", "construct", "the rest", "a computed name"].includes(key)
          );
        const fromGlobals =
          isGlobalObject(node.init) &&
          keys.some((key) =>
            [
              "eval",
              "Function",
              "Reflect",
              "the rest",
              "a computed name",
            ].includes(key)
          );
        if (fromReflect || fromGlobals) {
          context.report({
            node,
            messageId: "dynamicCall",
            data: { name: "a global taken apart" },
          });
        }
      },
      Identifier(node) {
        if (!ships) return;
        const { name } = node;
        if (name !== "eval" && name !== "Function" && name !== "Reflect") {
          return;
        }
        const { parent } = node;
        if (inType(node) || !isGlobal(node)) return;
        // A member's name or a key written as words is no reference to the global.
        if (
          parent.type === "MemberExpression" &&
          parent.property === node &&
          !parent.computed
        ) {
          return;
        }
        if (
          (parent.type === "Property" ||
            parent.type === "MethodDefinition" ||
            parent.type === "PropertyDefinition") &&
          parent.key === node &&
          !parent.computed &&
          !(parent.type === "Property" && parent.shorthand)
        ) {
          return;
        }
        // `Function` as a test of what a value is calls nothing: `instanceof`, or zod's.
        if (
          name === "Function" &&
          ((parent.type === "BinaryExpression" &&
            parent.operator === "instanceof" &&
            parent.right === node) ||
            (parent.type === "CallExpression" &&
              parent.arguments.some((argument) => argument === node) &&
              parent.callee.type === "MemberExpression" &&
              memberName(parent.callee) === "instanceof"))
        ) {
          return;
        }
        // Reflect's own methods are read as members, and taking it apart by name is read where it
        // is declared. Taken whole under another name, any of them is reached unread.
        if (
          name === "Reflect" &&
          ((parent.type === "MemberExpression" && parent.object === node) ||
            (parent.type === "VariableDeclarator" &&
              parent.init === node &&
              parent.id.type === "ObjectPattern"))
        ) {
          return;
        }
        context.report({ node, messageId: "dynamicCall", data: { name } });
      },
      "Program:exit"(node) {
        // What the list names for this file and the file no longer holds: the list only shrinks.
        const gone = [
          ...disablesLeft.map((words) => `the disable "${words}"`),
          ...Object.entries(listed?.overloads ?? {}).flatMap(([name, count]) =>
            (overloadsSeen.get(name) ?? 0) < count
              ? [`${String(count)} overloads of ${name}`]
              : []
          ),
          ...declaresLeft.map((name) => `the declaration ${name}`),
          ...(listed?.declarationFile === true && !declaration
            ? ["a declaration file"]
            : []),
        ];
        for (const what of gone) {
          context.report({ node, messageId: "listedGone", data: { what } });
        }
      },
    };
  },
});
