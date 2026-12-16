import { defineRule } from "@oxlint/plugins";

import type { ESTree } from "@oxlint/plugins";

import { isStringLiteral } from "../../shared/literals.ts";
import { keptColumns } from "../owners.ts";
import { shippingFile } from "../written.ts";

/**
 * The brands eve's patched declarations take where a model reads words (registry batch 7b, PRG230),
 * and a job's kept words (PRG255): each an opaque type over a plain value at run time, which only
 * the door, or a store's own read of its row, makes. Since the fix round's cold check (PRG265), also
 * a handle's sink (`EveSink`, which nothing can call) and the signatures the door alone calls it by
 * (`Eve*Sinks`): a predicate, a union or a type argument naming one would make a sink callable with
 * no cast, as one naming a brand would make words that pass for the door's.
 */
const brandNames: ReadonlySet<string> = new Set([
  "EveModelWords",
  "EveModelSchema",
  "EveModelFile",
  "EveModelTextPart",
  "EveModelFilePart",
  "EveModelMessage",
  "EveHistoryMessage",
  "EveSink",
  "EveSessionSinks",
  "EveSourceSinks",
  "EveTargetSinks",
  "EveContinueSinks",
  "EveAgentSinks",
  "KeptWords",
]);

/** The modules that make those brands and name them as they do: the door, and the pieces module. */
const brandMakers: ReadonlySet<string> = new Set([
  "agent/lib/registry/eve-words.ts",
  "agent/lib/registry/eve-brands.ts",
  "core/control-plane/registry/pieces.ts",
]);

/**
 * The members of eve's handles that hand a model words: a session's, a route's and a target's
 * `send`, `respond` and `create`, and a hook's `continue`. A view of one of eve's handles must name
 * its member as eve does to be handed eve's own handle, so these are the members a looser view
 * declares.
 */
const sinkMembers: ReadonlySet<string> = new Set([
  "send",
  "respond",
  "create",
  "continue",
]);

/**
 * Every member name eve's handles and their contexts declare (a session's, a route's, a target's,
 * a hook's context, a workflow agent's; `node_modules/eve/dist/src`), a superset: a type with a
 * required member of any other name cannot be handed one of eve's handles, so it is no view of one.
 * `tools/oxlint/registry/tests/no-brand-forgery.test.ts` holds it to eve's own declarations.
 */
export const eveHandleMembers: ReadonlySet<string> = new Set([
  "abortSignal",
  "adapter",
  "agent",
  "agents",
  "approval",
  "ask",
  "auth",
  "callId",
  "cancel",
  "channelName",
  "clear",
  "compact",
  "context",
  "continue",
  "create",
  "definition",
  "description",
  "end",
  "error",
  "events",
  "execute",
  "follow",
  "from",
  "getChildBinding",
  "getLineStream",
  "getStreamTailIndex",
  "hasRunnableOwner",
  "history",
  "id",
  "idempotencyKey",
  "initiatorAuth",
  "input",
  "inputSchema",
  "memo",
  "message",
  "metadata",
  "model",
  "modelContextWindowTokens",
  "modelOptions",
  "name",
  "nodeId",
  "occurrence",
  "outputSchema",
  "position",
  "prewarm",
  "queued",
  "reason",
  "reasoning",
  "receive",
  "reconnect",
  "reply",
  "resolveSession",
  "respond",
  "result",
  "runtime",
  "send",
  "serve",
  "session",
  "signal",
  "startIndex",
  "state",
  "status",
  "stream",
  "task",
  "title",
  "toModelOutput",
  "turnId",
  "turnPolicy",
  "type",
]);

/** The global types every object is: a parameter of one takes anything at all. */
const anythingTypes: ReadonlySet<string> = new Set(["Object", "Function"]);

/** The types that add nothing beside a brand: an optional one, or none. */
const nothingTypes: ReadonlySet<string> = new Set([
  "TSUndefinedKeyword",
  "TSNullKeyword",
  "TSVoidKeyword",
  "TSNeverKeyword",
]);

/** A member's name as written, a private one's with its `#`, or undefined for a computed one. */
function keyNameOf(key: ESTree.PropertyKey, computed: boolean) {
  if (key.type === "PrivateIdentifier") return `#${key.name}`;
  if (!computed && key.type === "Identifier") return key.name;
  if (isStringLiteral(key)) return key.value;
  return undefined;
}

/** The type nodes a type node is made of, one level down. */
function childTypes(node: ESTree.Node): readonly ESTree.Node[] {
  switch (node.type) {
    case "TSUnionType":
    case "TSIntersectionType":
      return node.types;
    case "TSArrayType":
      return [node.elementType];
    case "TSTypeOperator":
    case "TSParenthesizedType":
    case "TSOptionalType":
    case "TSRestType":
    case "TSTypeAnnotation":
      return [node.typeAnnotation];
    case "TSTupleType":
      return node.elementTypes;
    case "TSNamedTupleMember":
      return [node.elementType];
    case "TSTypeParameterInstantiation":
      return node.params;
    case "TSTypeLiteral":
      return node.members.flatMap((member) =>
        member.type === "TSPropertySignature" ||
        member.type === "TSIndexSignature"
          ? member.typeAnnotation === null
            ? []
            : [member.typeAnnotation]
          : []
      );
    case "TSConditionalType":
      return [node.checkType, node.extendsType, node.trueType, node.falseType];
    case "TSIndexedAccessType":
      return [node.objectType, node.indexType];
    case "TSMappedType":
      return node.typeAnnotation === null ? [] : [node.typeAnnotation];
    case "TSFunctionType":
    case "TSConstructorType":
      return [node.returnType];
    default:
      return [];
  }
}

/** The type parameters a declaration or a signature names, where it names any. */
function typeParametersOf(
  node: ESTree.Node
): readonly ESTree.TSTypeParameter[] {
  switch (node.type) {
    case "TSMethodSignature":
    case "TSInterfaceDeclaration":
    case "TSTypeAliasDeclaration":
    case "TSFunctionType":
    case "TSConstructorType":
    case "TSCallSignatureDeclaration":
    case "TSConstructSignatureDeclaration":
      return node.typeParameters?.params ?? [];
    case "FunctionDeclaration":
    case "FunctionExpression":
    case "ArrowFunctionExpression":
    case "ClassDeclaration":
    case "ClassExpression":
      return node.typeParameters?.params ?? [];
    default:
      return [];
  }
}

/** Whether a type name is one of the type parameters in scope where it is written. */
function typeParameterNamed(name: string, at: ESTree.Node) {
  let node: ESTree.Node | null = at;
  while (node !== null) {
    if (
      typeParametersOf(node).some((parameter) => parameter.name.name === name)
    ) {
      return true;
    }
    node = node.type === "Program" ? null : node.parent;
  }
  return false;
}

/** A parameter's declared type, whatever form the parameter takes. */
function typeOfParameter(
  parameter: ESTree.ParamPattern
): ESTree.TSTypeAnnotation | null | undefined {
  if (parameter.type === "TSParameterProperty") {
    return typeOfParameter(parameter.parameter);
  }
  if (parameter.type === "AssignmentPattern") {
    return parameter.left.type === "AssignmentPattern"
      ? undefined
      : parameter.left.typeAnnotation;
  }
  return parameter.typeAnnotation;
}

/**
 * A column typed as a job's kept words, `$type<KeptWords>()`, in a file `keptColumns` names: the
 * column's own read of what only the store's writes put there (PRG255).
 */
function keptColumn(node: ESTree.CallExpression, relative: string) {
  const [argument, ...more] = node.typeArguments?.params ?? [];
  return (
    keptColumns.includes(relative) &&
    more.length === 0 &&
    argument?.type === "TSTypeReference" &&
    argument.typeArguments === null &&
    argument.typeName.type === "Identifier" &&
    argument.typeName.name === "KeptWords" &&
    node.callee.type === "MemberExpression" &&
    !node.callee.computed &&
    node.callee.property.type === "Identifier" &&
    node.callee.property.name === "$type"
  );
}

/** Whether a class has an ECMAScript private member, which nothing structural stands for. */
function nominal(body: ESTree.ClassBody) {
  return body.body.some(
    (member) =>
      member.type !== "StaticBlock" &&
      member.type !== "TSIndexSignature" &&
      member.key.type === "PrivateIdentifier"
  );
}

/**
 * TypeScript's roads to a brand with no cast and no directive, closed by name in code that ships
 * (the cold check on batch 7b, decision PRG257): a looser view of one of eve's handles in method
 * syntax, which TypeScript compares in both directions (a method's parameters are bivariant even
 * under `strictFunctionTypes`), so a view whose message or options take more than eve's own is
 * handed eve's real handle and sends a string through it (`interface Relay { send(message: string
 * | EveModelMessage, ...) }`, `send(message: unknown)`, a class's method, a generic's); a type
 * predicate that says a value is a brand; a brand widened beside another type in a union or an
 * intersection (`(string | EveModelWords)[]`, which takes a string pushed into the brands' list);
 * and a brand handed to a call as a type argument (`z.custom<EveModelWords>()` over `JSON.parse`,
 * `pass<string | EveModelMessage>(session, ...)`). Each is refused outside the modules that make
 * the brands. A function-typed property is checked strictly, so a view that needs such a member
 * writes it as one; a class with an ECMAScript private member is nominal, so nothing else stands
 * for it. What no syntax shows, an array of brands copied and widened through a parameter typed
 * `unknown[]`, the ledger at the model's door counts at run time, on a person's session as on a
 * worker's (PRG257).
 */
export const noBrandForgeryRule = defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Ban the roads TypeScript leaves to one of eve's brands with no cast: looser views, type predicates, widened brands and brand type arguments.",
    },
    messages: {
      looseView:
        "`{{name}}` is written here as a method whose parameters take more than eve's own, and TypeScript compares a method's parameters in both directions, so eve's real handle is handed to it and words written in code go through it to a model. Write the member as a function-typed property, which is checked strictly, or take eve's own type.",
      brandPredicate:
        "A type predicate here says a value is {{name}}, one of eve's brands, which only the door makes after it checks what it is handed: a predicate forges one with no cast. Take the value from the door.",
      brandWidened:
        "{{name}}, one of eve's brands, is widened here beside another type, so a value of that type (a string pushed into a list of brands) passes for one. Keep the brand whole, or apart.",
      brandTypeArgument:
        "{{name}}, one of eve's brands, is handed to a call as a type argument, which forges one with no cast (`z.custom<...>()`, a generic over a looser view). Take the value from the door.",
    },
    schema: [],
  },
  createOnce(context) {
    let checked = false;
    let relative = "";
    // The file's own names for a brand: each import's local name, and each type alias.
    let importedAs = new Map<string, string>();
    let aliases = new Map<string, ESTree.TSType>();

    /** The brand a type name stands for here, through an import's alias or a local type alias. */
    const brandOf = (name: string, depth: number): string | undefined => {
      const imported = importedAs.get(name);
      if (imported !== undefined) {
        return brandNames.has(imported) ? imported : undefined;
      }
      if (brandNames.has(name)) return name;
      const alias = aliases.get(name);
      return alias === undefined || depth > 8
        ? undefined
        : brandIn(alias, depth + 1);
    };

    /** The first brand a type names anywhere in it, or undefined. */
    const brandIn = (
      node: ESTree.Node | null | undefined,
      depth = 0
    ): string | undefined => {
      if (node === null || node === undefined || depth > 32) return undefined;
      if (node.type === "TSTypeReference") {
        if (node.typeName.type === "Identifier") {
          const brand = brandOf(node.typeName.name, depth);
          if (brand !== undefined) return brand;
        }
        return brandIn(node.typeArguments, depth + 1);
      }
      for (const child of childTypes(node)) {
        const brand = brandIn(child, depth + 1);
        if (brand !== undefined) return brand;
      }
      return undefined;
    };

    /**
     * The brand a type is itself, or a list of: the brand, an array or a tuple of it, read or
     * not. A brand inside an object's type is that object's, and widens nothing.
     */
    const directBrand = (
      node: ESTree.TSType,
      depth = 0
    ): string | undefined => {
      if (depth > 8) return undefined;
      switch (node.type) {
        case "TSTypeReference":
          return node.typeName.type === "Identifier"
            ? brandOf(node.typeName.name, depth)
            : undefined;
        case "TSArrayType":
          return directBrand(node.elementType, depth + 1);
        case "TSTypeOperator":
        case "TSParenthesizedType":
          return directBrand(node.typeAnnotation, depth + 1);
        default:
          return undefined;
      }
    };

    /** Whether a union's or an intersection's types hold a brand beside a type that is none. */
    const widened = (types: readonly ESTree.TSType[]) =>
      types.some((type) => directBrand(type) !== undefined) &&
      types.some(
        (type) =>
          directBrand(type) === undefined && !nothingTypes.has(type.type)
      );

    /**
     * Whether a parameter's type takes more than eve's own could: nothing written, `unknown`,
     * `any`, `object`, `{}`, `Object`, a type parameter, a local alias of one, a brand beside
     * another type, or any of those inside it (a list of them, an option that holds one).
     */
    const isOpen = (
      node: ESTree.Node | null | undefined,
      depth = 0
    ): boolean => {
      if (node === null || node === undefined || depth > 16) return true;
      switch (node.type) {
        case "TSUnknownKeyword":
        case "TSAnyKeyword":
        case "TSObjectKeyword":
          return true;
        case "TSTypeLiteral":
          return (
            node.members.length === 0 ||
            node.members.some(
              (member) =>
                (member.type === "TSPropertySignature" ||
                  member.type === "TSIndexSignature") &&
                isOpen(member.typeAnnotation, depth + 1)
            )
          );
        case "TSTypeReference": {
          if (node.typeName.type !== "Identifier") return false;
          const { name } = node.typeName;
          if (brandOf(name, 0) !== undefined) return false;
          if (anythingTypes.has(name) || typeParameterNamed(name, node)) {
            return true;
          }
          const alias = aliases.get(name);
          if (alias !== undefined) return isOpen(alias, depth + 1);
          return (node.typeArguments?.params ?? []).some((argument) =>
            isOpen(argument, depth + 1)
          );
        }
        case "TSUnionType":
        case "TSIntersectionType":
          return (
            widened(node.types) ||
            node.types.some((type) => isOpen(type, depth + 1))
          );
        default:
          return childTypes(node).some((child) => isOpen(child, depth + 1));
      }
    };

    /**
     * Whether a type of these members could be handed one of eve's handles: every member it
     * requires has a name eve's handles have (one written by a computed key, or one a parent
     * type lends it, could be any).
     */
    const couldStandForHandle = (
      members: readonly {
        readonly name: string | undefined;
        readonly required: boolean;
      }[],
      inherits: boolean
    ) =>
      inherits ||
      members.every(
        (member) =>
          !member.required ||
          member.name === undefined ||
          eveHandleMembers.has(member.name)
      );

    /** An interface's or a type literal's members, by name, and whether each is required. */
    const signaturesOf = (signatures: readonly ESTree.TSSignature[]) =>
      signatures.flatMap((member) =>
        member.type === "TSPropertySignature" ||
        member.type === "TSMethodSignature"
          ? [
              {
                name: keyNameOf(member.key, member.computed),
                required: !member.optional,
              },
            ]
          : []
      );

    /** A class's members, by name: every one it declares is required of what stands for it. */
    const classMembersOf = (body: ESTree.ClassBody) =>
      body.body.flatMap((member) =>
        member.type === "StaticBlock" ||
        member.type === "TSIndexSignature" ||
        member.static
          ? []
          : [
              {
                name: keyNameOf(member.key, member.computed),
                required: member.optional !== true,
              },
            ]
      );

    /** Whether the type a method-syntax member stands in could be handed one of eve's handles. */
    const inPossibleView = (node: ESTree.Node) => {
      const holder = node.parent;
      if (holder?.type === "TSInterfaceBody") {
        const declared = holder.parent;
        return couldStandForHandle(
          signaturesOf(holder.body),
          declared.type === "TSInterfaceDeclaration" &&
            declared.extends.length > 0
        );
      }
      if (holder?.type === "TSTypeLiteral") {
        return couldStandForHandle(signaturesOf(holder.members), false);
      }
      if (holder?.type === "ClassBody") {
        const declared = holder.parent;
        return couldStandForHandle(
          classMembersOf(holder),
          (declared.type === "ClassDeclaration" ||
            declared.type === "ClassExpression") &&
            declared.superClass !== null
        );
      }
      return true;
    };

    /** A method-syntax member: refused where it names a sink and a parameter takes more. */
    const viewMember = (
      node: ESTree.Node,
      name: string | undefined,
      parameters: readonly ESTree.ParamPattern[]
    ) => {
      if (name !== undefined && !sinkMembers.has(name)) return;
      if (!inPossibleView(node)) return;
      if (!parameters.some((parameter) => isOpen(typeOfParameter(parameter)))) {
        return;
      }
      context.report({
        node,
        messageId: "looseView",
        data: { name: name ?? "A computed member" },
      });
    };

    /** A class's method in method syntax, read as a view unless its class is nominal. */
    const classMethod = (node: ESTree.MethodDefinition) => {
      if (!checked || node.kind !== "method" || node.static) return;
      if (node.parent.type === "ClassBody" && nominal(node.parent)) return;
      const name = keyNameOf(node.key, node.computed);
      if (name?.startsWith("#") === true) return;
      viewMember(node, name, node.value.params);
    };

    return {
      before() {
        const file = shippingFile(context.filename, context.cwd);
        relative = file.relative;
        checked = file.ships && !brandMakers.has(file.relative);
        importedAs = new Map();
        aliases = new Map();
      },
      // Every import and type alias first, wherever it stands in the file.
      Program(node) {
        if (!checked) return;
        for (const statement of node.body) {
          if (statement.type === "ImportDeclaration") {
            for (const specifier of statement.specifiers) {
              if (specifier.type !== "ImportSpecifier") continue;
              importedAs.set(
                specifier.local.name,
                specifier.imported.type === "Identifier"
                  ? specifier.imported.name
                  : specifier.imported.value
              );
            }
          }
          const declared =
            statement.type === "ExportNamedDeclaration"
              ? statement.declaration
              : statement;
          if (declared?.type === "TSTypeAliasDeclaration") {
            aliases.set(declared.id.name, declared.typeAnnotation);
          }
        }
      },
      TSTypeAliasDeclaration(node) {
        if (!checked || aliases.has(node.id.name)) return;
        aliases.set(node.id.name, node.typeAnnotation);
      },
      TSMethodSignature(node) {
        if (!checked || node.kind !== "method") return;
        viewMember(node, keyNameOf(node.key, node.computed), node.params);
      },
      MethodDefinition: classMethod,
      TSAbstractMethodDefinition: classMethod,
      TSTypePredicate(node) {
        if (!checked) return;
        const brand = brandIn(node.typeAnnotation);
        if (brand !== undefined) {
          context.report({
            node,
            messageId: "brandPredicate",
            data: { name: brand },
          });
        }
      },
      TSUnionType(node) {
        if (!checked || !widened(node.types)) return;
        context.report({
          node,
          messageId: "brandWidened",
          data: { name: brandIn(node) ?? "A brand" },
        });
      },
      TSIntersectionType(node) {
        if (!checked) return;
        const brand = node.types
          .map((type) => directBrand(type))
          .find((found) => found !== undefined);
        if (brand !== undefined && node.types.length > 1) {
          context.report({
            node,
            messageId: "brandWidened",
            data: { name: brand },
          });
        }
      },
      CallExpression(node) {
        if (!checked || keptColumn(node, relative)) return;
        const brand = brandIn(node.typeArguments);
        if (brand !== undefined) {
          context.report({
            node,
            messageId: "brandTypeArgument",
            data: { name: brand },
          });
        }
      },
      NewExpression(node) {
        if (!checked) return;
        const brand = brandIn(node.typeArguments);
        if (brand !== undefined) {
          context.report({
            node,
            messageId: "brandTypeArgument",
            data: { name: brand },
          });
        }
      },
    };
  },
});
