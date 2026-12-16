import { defineRule } from "@oxlint/plugins";

import type { ESTree, Scope, Variable } from "@oxlint/plugins";

import { looseCallsLeftIn } from "../owners.ts";
import { isStringLiteral } from "../../shared/literals.ts";
import { shippingFile } from "../written.ts";

/** The layers whose code this reads: the agent, the pure core, the composition and the stores. */
const readLayers: ReadonlySet<string> = new Set([
  "agent",
  "core",
  "compose",
  "db",
]);

/** Function's own members that call a function with a `this` and arguments of the caller's choosing. */
const looseMembers: ReadonlySet<string> = new Set(["call", "apply", "bind"]);

/** The global types every function is, which take any arguments. */
const functionTypeNames: ReadonlySet<string> = new Set([
  "Function",
  "CallableFunction",
  "NewableFunction",
]);

/** What the list counts for a file, by kind. */
type Kind = "call" | "apply" | "bind" | "narrowing";

/** A name where the code writes one, of whatever kind the parser gives it. */
type NameNode = Extract<ESTree.Node, { readonly type: "Identifier" }>;

/** Whether a side of a comparison is a `typeof`. */
const isTypeofOf = (side: ESTree.Node) =>
  side.type === "UnaryExpression" && side.operator === "typeof";

/** Whether a side of a comparison is the word "function". */
const isFunctionWord = (side: ESTree.Node) =>
  isStringLiteral(side) && side.value === "function";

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

/** Whether a type, as written, is a function's: a function or constructor type, `Function`, a call signature. */
function functionLike(
  node: ESTree.Node | null | undefined,
  local: ReadonlyMap<string, ESTree.Node>,
  seen: ReadonlySet<string> = new Set()
): boolean {
  if (node === null || node === undefined) return false;
  switch (node.type) {
    case "TSFunctionType":
    case "TSConstructorType":
      return true;
    case "TSParenthesizedType":
      return functionLike(node.typeAnnotation, local, seen);
    case "TSUnionType":
    case "TSIntersectionType":
      return node.types.some((type) => functionLike(type, local, seen));
    case "TSTypeLiteral":
      return node.members.some(
        (member) =>
          member.type === "TSCallSignatureDeclaration" ||
          member.type === "TSConstructSignatureDeclaration"
      );
    case "TSTypeReference": {
      if (node.typeName.type !== "Identifier") return false;
      const { name } = node.typeName;
      if (functionTypeNames.has(name)) return true;
      // A type of the file's own, read once, so a cycle reads as none.
      const declared = local.get(name);
      if (declared === undefined || seen.has(name)) return false;
      return functionLike(declared, local, new Set([...seen, name]));
    }
    case "TSInterfaceBody":
      return node.body.some(
        (member) =>
          member.type === "TSCallSignatureDeclaration" ||
          member.type === "TSConstructSignatureDeclaration"
      );
    default:
      return false;
  }
}

/** The file's own type aliases and interfaces, by name, as what each stands for. */
function localTypes(program: ESTree.Program) {
  const found = new Map<string, ESTree.Node>();
  const read = (statement: ESTree.Node) => {
    if (statement.type === "TSTypeAliasDeclaration") {
      found.set(statement.id.name, statement.typeAnnotation);
    } else if (statement.type === "TSInterfaceDeclaration") {
      found.set(statement.id.name, statement.body);
    } else if (
      (statement.type === "ExportNamedDeclaration" ||
        statement.type === "ExportDefaultDeclaration") &&
      statement.declaration !== null
    ) {
      read(statement.declaration);
    }
  };
  for (const statement of program.body) read(statement);
  return found;
}

/**
 * Calling a function with no type checking what it is handed, in the agent, the core, the
 * composition and the stores (the convergence cold check on batch 7b, H1; decision PRG281): a
 * function's own `call`, `apply` and `bind` (on a value narrowed to `Function`, or parsed into a
 * function type of the file's own, they take any `this` and any arguments, and eve's handle's
 * `this` with them, so a sink no type of ours lets anything call is called past the door), and the
 * narrowings that make a value such a function: `instanceof Function`, zod's
 * `z.instanceof(Function)` and `z.function(...)`, `typeof value === "function"`, and a type
 * predicate whose type is a function's. The composition's own gate has a method named `call`
 * (`PortGate.call`), read on a name the file declares as a `PortGate`, which is no function's own.
 * Each other one fails but where `looseCallsLeft` (tools/oxlint/registry/owners.ts) names it, by
 * file and kind, as many times as it names it; an entry its file no longer holds fails too, so the
 * list only shrinks. A test, a script or an eval is not read.
 */
export const noLooseCallRule = defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Ban Function's own call, apply and bind, and the narrowings to Function, in the agent, core, composition and stores.",
    },
    messages: {
      looseCall:
        "No `.{{name}}` of a function's own in code that ships here, but where `looseCallsLeft` in tools/oxlint/registry/owners.ts names it: on a value narrowed to `Function` or parsed into a function type of the file's own, it takes any `this` and any arguments, so it calls a sink no type of ours lets anything call (eve's handles among them), past the door (H1).",
      narrowing:
        "No {{what}} in code that ships here, but where `looseCallsLeft` in tools/oxlint/registry/owners.ts names it: it makes a value a function that takes any arguments, a road round a sink's type (H1).",
      listedGone:
        "`looseCallsLeft` in tools/oxlint/registry/owners.ts names {{what}} for this file, and it no longer stands here: take it off the list, which only shrinks.",
    },
    schema: [],
  },
  createOnce(context) {
    let checked = false;
    let listed: ReturnType<typeof looseCallsLeftIn>;
    let seen = new Map<Kind, number>();
    let local: ReadonlyMap<string, ESTree.Node> = new Map();
    let gateNames = new Set<string>();

    /** The variable a name stands for where it is written, or none. */
    const variableOf = (node: NameNode): Variable | undefined => {
      let scope: Scope | null = context.sourceCode.getScope(node);
      while (scope !== null) {
        const variable = scope.set.get(node.name);
        if (variable !== undefined) return variable;
        scope = scope.upper;
      }
      return undefined;
    };
    /** A name no binding of the file's own gives: the global. */
    const isGlobal = (node: NameNode) => {
      if (context.sourceCode.isGlobalReference(node)) return true;
      const variable = variableOf(node);
      return variable === undefined || variable.defs.length === 0;
    };
    /** Whether a name is declared, as a parameter or a const, with the gate's own type. */
    const isGate = (node: ESTree.Node) => {
      const bare = unwrapped(node);
      if (bare.type !== "Identifier") return false;
      const variable = variableOf(bare);
      if (variable?.defs.length !== 1) return false;
      const [definition] = variable.defs;
      const named = definition?.name;
      if (named?.type !== "Identifier") return false;
      const annotation = named.typeAnnotation?.typeAnnotation;
      // The gate's own type, or a `Pick` of it, as a gated port takes the part it uses.
      const gateType = (type: ESTree.Node | undefined): boolean =>
        type?.type === "TSTypeReference" &&
        type.typeName.type === "Identifier" &&
        ((type.typeArguments === null && gateNames.has(type.typeName.name)) ||
          (type.typeName.name === "Pick" &&
            type.typeArguments !== null &&
            gateType(type.typeArguments.params[0])));
      return (
        gateType(annotation) &&
        (definition?.type === "Parameter" ||
          (definition?.type === "Variable" &&
            definition.parent?.type === "VariableDeclaration" &&
            definition.parent.kind === "const"))
      );
    };
    /** Whether a name was imported from zod. */
    const isZod = (node: ESTree.Node) => {
      const bare = unwrapped(node);
      if (bare.type !== "Identifier") return false;
      const definition = variableOf(bare)?.defs[0];
      return (
        definition?.type === "ImportBinding" &&
        definition.parent?.type === "ImportDeclaration" &&
        /^zod(?:\/|$)/u.test(definition.parent.source.value)
      );
    };
    const counted = (_node: ESTree.Node, kind: Kind, report: () => void) => {
      const count = (seen.get(kind) ?? 0) + 1;
      seen.set(kind, count);
      if (count > (listed?.[kind] ?? 0)) report();
    };
    const looseCall = (node: ESTree.Node, name: string) => {
      if (name !== "call" && name !== "apply" && name !== "bind") return;
      counted(node, name, () => {
        context.report({ node, messageId: "looseCall", data: { name } });
      });
    };
    const narrowing = (node: ESTree.Node, what: string) => {
      counted(node, "narrowing", () => {
        context.report({ node, messageId: "narrowing", data: { what } });
      });
    };

    return {
      before() {
        const file = shippingFile(context.filename, context.cwd);
        const [root] = file.relative.split("/");
        checked = file.ships && root !== undefined && readLayers.has(root);
        listed = looseCallsLeftIn(file.relative);
        seen = new Map();
        gateNames = new Set();
      },
      Program(node) {
        if (!checked) return;
        local = localTypes(node);
        // The gate's own type, as the file names it where it imports it from the composition's gate.
        for (const statement of node.body) {
          if (
            statement.type !== "ImportDeclaration" ||
            !/(?:^|\/)gate$/u.test(statement.source.value)
          ) {
            continue;
          }
          for (const specifier of statement.specifiers) {
            if (
              specifier.type === "ImportSpecifier" &&
              specifier.imported.type === "Identifier" &&
              specifier.imported.name === "PortGate"
            ) {
              gateNames.add(specifier.local.name);
            }
          }
        }
      },
      BinaryExpression(node) {
        if (!checked) return;
        const right = unwrapped(node.right);
        if (
          node.operator === "instanceof" &&
          right.type === "Identifier" &&
          functionTypeNames.has(right.name) &&
          isGlobal(right)
        ) {
          narrowing(node, "`instanceof Function`");
          return;
        }
        if (
          node.operator !== "===" &&
          node.operator !== "!==" &&
          node.operator !== "==" &&
          node.operator !== "!="
        ) {
          return;
        }
        const left = unwrapped(node.left);
        if (
          (isTypeofOf(left) && isFunctionWord(right)) ||
          (isTypeofOf(right) && isFunctionWord(left))
        ) {
          narrowing(node, '`typeof value === "function"`');
        }
      },
      SwitchCase(node) {
        if (!checked || node.test === null) return;
        const parent = node.parent;
        if (parent.type !== "SwitchStatement") return;
        const discriminant = unwrapped(parent.discriminant);
        if (
          discriminant.type === "UnaryExpression" &&
          discriminant.operator === "typeof" &&
          isStringLiteral(node.test) &&
          node.test.value === "function"
        ) {
          narrowing(node, '`case "function"` on a `typeof`');
        }
      },
      CallExpression(node) {
        if (!checked) return;
        const callee = unwrapped(node.callee);
        if (callee.type !== "MemberExpression") return;
        const name = memberName(callee);
        // A function's own call, apply or bind, called: a member of that name read as data (a
        // record's `call`, a tool call's) calls nothing, and one taken off and called later is
        // called through one of these again, on the function as its `this`. The gate's own method
        // stands on a name the file declares as one.
        if (name !== undefined && looseMembers.has(name)) {
          if (name === "call" && isGate(callee.object)) return;
          looseCall(callee, name);
          return;
        }
        if (
          name === "instanceof" &&
          node.arguments.some((argument) => {
            const bare = unwrapped(argument);
            return (
              bare.type === "Identifier" &&
              functionTypeNames.has(bare.name) &&
              isGlobal(bare)
            );
          })
        ) {
          narrowing(node, "`z.instanceof(Function)`");
          return;
        }
        if (name === "function" && isZod(callee.object)) {
          narrowing(node, "`z.function(...)`");
        }
      },
      TSTypePredicate(node) {
        if (!checked) return;
        if (functionLike(node.typeAnnotation?.typeAnnotation, local)) {
          narrowing(node, "a type predicate whose type is a function's");
        }
      },
      "Program:exit"(node) {
        if (!checked) return;
        // What the list names for this file and the file no longer holds: the list only shrinks.
        for (const kind of ["call", "apply", "bind", "narrowing"] as const) {
          const named = listed?.[kind] ?? 0;
          const held = seen.get(kind) ?? 0;
          if (held < named) {
            context.report({
              node,
              messageId: "listedGone",
              data: {
                what: `${String(named)} of kind ${kind} (it holds ${String(held)})`,
              },
            });
          }
        }
      },
    };
  },
});
