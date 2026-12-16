import { defineRule } from "@oxlint/plugins";

import type { ESTree, Scope, Variable } from "@oxlint/plugins";

import { asIsLeftIn } from "../owners.ts";
import { isStringLiteral } from "../../shared/literals.ts";
import { shippingFile } from "../written.ts";

/** The door's modules, whose functions alone make a message eve hands a model (PRG231). */
const doorModule = /(?:^|\/)registry\/eve-(?:words|brands)(?:\.ts)?$/u;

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

/** A property's key where the code says it. */
function keyName(property: ESTree.Node) {
  if (property.type !== "Property") return undefined;
  if (!property.computed && property.key.type === "Identifier") {
    return property.key.name;
  }
  return isStringLiteral(property.key) ? property.key.value : undefined;
}

/** The function a node stands in: the nearest one above it. */
function ownerOf(node: ESTree.Node) {
  let owner: ESTree.Node | null = node.parent;
  while (
    owner !== null &&
    owner.type !== "FunctionExpression" &&
    owner.type !== "ArrowFunctionExpression" &&
    owner.type !== "FunctionDeclaration"
  ) {
    owner = owner.parent;
  }
  return owner;
}

/** A parameter the caller must hand: not optional, not given a default, not the rest. */
function required(parameter: ESTree.Node) {
  if (parameter.type === "TSParameterProperty") {
    return required(parameter.parameter);
  }
  if (
    parameter.type === "AssignmentPattern" ||
    parameter.type === "RestElement"
  ) {
    return false;
  }
  return !("optional" in parameter && parameter.optional === true);
}

/** A parameter's written type, wherever its pattern keeps it. */
function parameterType(parameter: ESTree.Node): ESTree.Node | undefined {
  if (parameter.type === "TSParameterProperty") {
    return parameterType(parameter.parameter);
  }
  if ("typeAnnotation" in parameter && parameter.typeAnnotation) {
    const annotation = parameter.typeAnnotation;
    return annotation instanceof Object && "typeAnnotation" in annotation
      ? (annotation.typeAnnotation ?? undefined)
      : undefined;
  }
  return undefined;
}

/** What a function is called, for its entry on the list. */
function functionName(node: ESTree.Node): string {
  if (
    node.type === "FunctionDeclaration" ||
    node.type === "TSDeclareFunction"
  ) {
    return node.id?.name ?? "default";
  }
  const parent = node.parent;
  if (
    parent?.type === "VariableDeclarator" &&
    parent.id.type === "Identifier"
  ) {
    return parent.id.name;
  }
  if (
    (parent?.type === "MethodDefinition" || parent?.type === "Property") &&
    !parent.computed
  ) {
    if (parent.key.type === "Identifier") return parent.key.name;
    if (parent.key.type === "PrivateIdentifier") return `#${parent.key.name}`;
  }
  return "a function";
}

/**
 * A value said to be any type at all from a string or from nothing, in code that ships (the
 * convergence cold check on batch 7b, H2; decision PRG282): zod's `z.custom<T>()` with a type of the
 * caller's choosing (with no check it takes anything, so `z.custom<EveModelWords>().parse(words)` is
 * the door's brand from any words, with no cast; with a check it takes what the check says, so each
 * stands where `asIsLeft` names it); a function whose result is its type parameter itself (bare, in
 * a promise, or a type predicate on it) and which takes it from nothing its caller must hand it, so
 * the type is read off the place its result is put (the
 * probe's `asIs<TValue>(value: string, _like?: TValue): TValue`, `const message: EveModelWords =
 * asIs("...")`); and a channel's `deliver` hook, which replaces what eve delivers to a session: it
 * may hand on the payload's own message unchanged or one the door made, its own context and schema
 * as they came, and its own answers with some taken away (a filter of them, as the messaging
 * channel takes away an answer to an approval that has closed, PRG286), and nothing else (no answer
 * made, which would put a yes in a person's mouth), and a channel whose definition is not written in
 * place, so its hook cannot be read, is refused. Each fails but where `asIsLeft`
 * (tools/oxlint/registry/owners.ts) names it, by file, count and function name; `z.custom<T>()` with
 * no check and an unreadable or replacing `deliver` have no list. An entry its file no longer holds
 * fails, so the list only shrinks. A test, a script or an eval is not read.
 */
export const noAsIsRule = defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Ban values said to be any type from a string: z.custom<T>(), generic as-is forgers, and delivery hooks that replace a message.",
    },
    messages: {
      customUnchecked:
        "No `z.custom<T>()` with no check in code that ships: it takes any value as the type it is given, eve's brands among them, with no cast (H2).",
      custom:
        "No `z.custom<T>(check)` in code that ships but where `asIsLeft` in tools/oxlint/registry/owners.ts names it: it says a value is a type of the caller's choosing on what its check says (H2).",
      generic:
        "{{name}} returns its type parameter {{parameter}} but takes it from nothing its caller must hand it, so the type is read off where its result is put: a road to any type from a string, the door's brands among them (H2). Take the type from a required argument, or name the function in `asIsLeft`.",
      deliver:
        "A channel's `deliver` may hand on the payload's own message unchanged, or a message the door made, and nothing else: {{what}} (H2).",
      unreadChannel:
        "defineChannel takes its definition written in place here, so its `deliver` hook can be read (H2).",
      listedGone:
        "`asIsLeft` in tools/oxlint/registry/owners.ts names {{what}} for this file, and it no longer stands here: take it off the list, which only shrinks.",
    },
    schema: [],
  },
  createOnce(context) {
    let checked = false;
    let listed: ReturnType<typeof asIsLeftIn>;
    let customs = 0;
    let genericsLeft: string[] = [];
    let doorNames = new Set<string>();
    let channelNames = new Set<string>();
    // Every type reference by a plain name, and every return, as the file is walked: what a generic
    // and a delivery hook are read by once the whole file is seen.
    let typeReferences: { readonly name: string; readonly at: number }[] = [];
    let returns: ESTree.ReturnStatement[] = [];
    let generics: (ESTree.Function | ESTree.ArrowFunctionExpression)[] = [];
    let hooks: ESTree.Node[] = [];

    /** Whether a type, as written, names a type parameter (`value is T` among it). */
    const names = (type: ESTree.Node | null | undefined, parameter: string) =>
      type !== null &&
      type !== undefined &&
      typeReferences.some(
        ({ name, at }) =>
          name === parameter && at >= type.start && at < type.end
      );

    /**
     * Whether a function's written result is the type parameter itself, read off where it is put:
     * the bare parameter, or it in a promise, or beside `undefined`, `null` or `void`; or a type
     * predicate (`value is T`, `asserts value is T`) that names it anywhere. A result that only
     * carries it (`Outcome<T>`, a port of it) makes no value of it.
     */
    const bareResult = (
      type: ESTree.Node | null | undefined,
      parameter: string
    ): boolean => {
      if (type === null || type === undefined) return false;
      switch (type.type) {
        case "TSTypePredicate":
          return names(type.typeAnnotation?.typeAnnotation, parameter);
        case "TSParenthesizedType":
          return bareResult(type.typeAnnotation, parameter);
        case "TSUnionType":
          return type.types.some(
            (member) =>
              member.type !== "TSUndefinedKeyword" &&
              member.type !== "TSNullKeyword" &&
              member.type !== "TSVoidKeyword" &&
              bareResult(member, parameter)
          );
        case "TSTypeReference": {
          if (type.typeName.type !== "Identifier") return false;
          if (type.typeName.name === parameter && type.typeArguments === null) {
            return true;
          }
          if (
            (type.typeName.name === "Promise" ||
              type.typeName.name === "PromiseLike") &&
            type.typeArguments !== null
          ) {
            return type.typeArguments.params.some((argument) =>
              bareResult(argument, parameter)
            );
          }
          return false;
        }
        default:
          return false;
      }
    };

    const variableOf = (
      node: Extract<ESTree.Node, { readonly type: "Identifier" }>
    ): Variable | undefined => {
      let scope: Scope | null = context.sourceCode.getScope(node);
      while (scope !== null) {
        const variable = scope.set.get(node.name);
        if (variable !== undefined) return variable;
        scope = scope.upper;
      }
      return undefined;
    };
    /** Whether a name stands for the one this file imported under it. */
    const importedAs = (node: ESTree.Node, set: ReadonlySet<string>) => {
      const bare = unwrapped(node);
      if (bare.type !== "Identifier" || !set.has(bare.name)) return false;
      return variableOf(bare)?.defs[0]?.type === "ImportBinding";
    };

    /** Each function's type parameters that stand in its result and in no argument it must be handed. */
    const checkGeneric = (
      node: ESTree.Function | ESTree.ArrowFunctionExpression
    ) => {
      const parameters = node.typeParameters?.params ?? [];
      if (parameters.length === 0) return;
      const returned = node.returnType?.typeAnnotation;
      if (returned === undefined) return;
      const handed = node.params.filter(required).map(parameterType);
      for (const parameter of parameters) {
        const name = parameter.name.name;
        if (!bareResult(returned, name)) continue;
        if (handed.some((type) => names(type, name))) continue;
        const fn = functionName(node);
        const at = genericsLeft.indexOf(fn);
        if (at === -1) {
          context.report({
            node: parameter,
            messageId: "generic",
            data: { name: fn, parameter: name },
          });
        } else {
          genericsLeft.splice(at, 1);
        }
      }
    };

    /** What a `deliver` hook hands back, each part read: its own message, or the door's. */
    const checkDeliver = (fn: ESTree.Node) => {
      if (
        fn.type !== "FunctionExpression" &&
        fn.type !== "ArrowFunctionExpression"
      ) {
        context.report({
          node: fn,
          messageId: "deliver",
          data: { what: "a hook not written in place cannot be read" },
        });
        return;
      }
      const [first] = fn.params;
      const payload = first?.type === "Identifier" ? first.name : undefined;
      const isPayload = (node: ESTree.Node) => {
        const bare = unwrapped(node);
        return (
          payload !== undefined &&
          bare.type === "Identifier" &&
          bare.name === payload
        );
      };
      // An arrow's expression is what it hands back; otherwise this hook's own returns, and none
      // inside a function within it, which returns for itself.
      const returned: ESTree.Node[] =
        fn.type === "ArrowFunctionExpression" && fn.expression
          ? [fn.body]
          : returns.flatMap((each) =>
              each.argument !== null && ownerOf(each) === fn
                ? [each.argument]
                : []
            );
      for (const handedBack of returned) {
        const bare = unwrapped(handedBack);
        if (
          (bare.type === "Identifier" && bare.name === "undefined") ||
          (bare.type === "UnaryExpression" && bare.operator === "void") ||
          isPayload(bare)
        ) {
          continue;
        }
        if (bare.type !== "ObjectExpression") {
          context.report({
            node: handedBack,
            messageId: "deliver",
            data: { what: "what it hands back cannot be read" },
          });
          continue;
        }
        for (const property of bare.properties) {
          if (property.type === "SpreadElement") {
            if (isPayload(property.argument)) continue;
            context.report({
              node: property,
              messageId: "deliver",
              data: { what: "a spread of anything but the payload" },
            });
            continue;
          }
          const key = keyName(property);
          const value = unwrapped(
            property.value.type === "ChainExpression"
              ? property.value.expression
              : property.value
          );
          /** The payload's own field of this name, as it came. */
          const ownField = (node: ESTree.Node, name: string) => {
            const field = unwrapped(node);
            return (
              field.type === "MemberExpression" &&
              memberName(field) === name &&
              isPayload(field.object)
            );
          };
          // Its own context and schema, as they came; its own answers, some taken away and none
          // made (a filter of them), so no yes is ever put in a person's mouth.
          if (key === "context" || key === "outputSchema") {
            if (ownField(value, key)) continue;
          } else if (key === "answers") {
            if (
              value.type === "CallExpression" &&
              value.callee.type === "MemberExpression" &&
              memberName(value.callee) === "filter" &&
              ownField(value.callee.object, "answers")
            ) {
              continue;
            }
          }
          if (key !== "message") {
            context.report({
              node: property,
              messageId: "deliver",
              data: { what: `it replaces ${key ?? "a computed key"}` },
            });
            continue;
          }
          const message = value;
          const ownMessage =
            message.type === "MemberExpression" &&
            memberName(message) === "message" &&
            isPayload(message.object);
          const doorMade =
            message.type === "CallExpression" &&
            importedAs(message.callee, doorNames);
          if (!ownMessage && !doorMade) {
            context.report({
              node: property,
              messageId: "deliver",
              data: {
                what: "its message is neither the payload's own nor the door's",
              },
            });
          }
        }
      }
    };

    return {
      before() {
        const file = shippingFile(context.filename, context.cwd);
        checked = file.ships;
        listed = asIsLeftIn(file.relative);
        customs = 0;
        genericsLeft = [...(listed?.generics ?? [])];
        doorNames = new Set();
        channelNames = new Set();
        typeReferences = [];
        returns = [];
        generics = [];
        hooks = [];
      },
      TSTypeReference(node) {
        if (checked && node.typeName.type === "Identifier") {
          typeReferences.push({ name: node.typeName.name, at: node.start });
        }
      },
      ReturnStatement(node) {
        if (checked) returns.push(node);
      },
      ImportDeclaration(node) {
        if (!checked || node.importKind === "type") return;
        const fromDoor = doorModule.test(node.source.value);
        const fromChannels = /^eve\/channels$/u.test(node.source.value);
        for (const specifier of node.specifiers) {
          if (
            specifier.type !== "ImportSpecifier" ||
            specifier.importKind === "type"
          ) {
            continue;
          }
          if (fromDoor) doorNames.add(specifier.local.name);
          if (
            fromChannels &&
            specifier.imported.type === "Identifier" &&
            specifier.imported.name === "defineChannel"
          ) {
            channelNames.add(specifier.local.name);
          }
        }
      },
      CallExpression(node) {
        if (!checked) return;
        const callee = unwrapped(node.callee);
        if (
          callee.type === "MemberExpression" &&
          memberName(callee) === "custom" &&
          node.typeArguments !== null &&
          node.typeArguments !== undefined
        ) {
          if (node.arguments.length === 0) {
            context.report({ node, messageId: "customUnchecked" });
            return;
          }
          customs += 1;
          if (customs > (listed?.custom ?? 0)) {
            context.report({ node, messageId: "custom" });
          }
          return;
        }
        if (importedAs(callee, channelNames)) {
          const [definition] = node.arguments;
          if (definition?.type !== "ObjectExpression") {
            context.report({ node, messageId: "unreadChannel" });
            return;
          }
          for (const property of definition.properties) {
            if (property.type === "SpreadElement") {
              context.report({ node: property, messageId: "unreadChannel" });
              continue;
            }
            if (property.computed) {
              context.report({ node: property, messageId: "unreadChannel" });
              continue;
            }
            if (keyName(property) === "deliver") hooks.push(property.value);
          }
        }
      },
      FunctionDeclaration(node) {
        if (checked) generics.push(node);
      },
      FunctionExpression(node) {
        if (checked) generics.push(node);
      },
      ArrowFunctionExpression(node) {
        if (checked) generics.push(node);
      },
      TSDeclareFunction(node) {
        if (checked) generics.push(node);
      },
      "Program:exit"(node) {
        if (!checked) return;
        // Read once the whole file is walked: every type reference and every return seen.
        for (const each of generics) checkGeneric(each);
        for (const hook of hooks) checkDeliver(hook);
        const gone = [
          ...((listed?.custom ?? 0) > customs
            ? [
                `${String(listed?.custom ?? 0)} z.custom (it holds ${String(customs)})`,
              ]
            : []),
          ...genericsLeft.map((name) => `the generic ${name}`),
        ];
        for (const what of gone) {
          context.report({ node, messageId: "listedGone", data: { what } });
        }
      },
    };
  },
});
