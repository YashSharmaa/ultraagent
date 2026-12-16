import { defineRule } from "@oxlint/plugins";
import { z } from "zod";

import type { ESTree, Variable } from "@oxlint/plugins";

import { isStringLiteral } from "../../shared/literals.ts";
import { modulesNamed, writtenModule } from "../modules.ts";
import {
  definitionOwners,
  rawPromptOwners,
  unpatchedEveUsesIn,
  unregisteredTextLeftIn,
} from "../owners.ts";
import { isWrittenWords, shippingFile, valueOf } from "../written.ts";
import { resolverOf, unwrapped } from "./no-written-trusted-slot.ts";

/**
 * eve's own definitions, which take plain words a model reads (design 5.1): and a remote agent's,
 * whose description the parent model reads as its subagent tool's, and which has no definition
 * without one (registry batch 7, decision PRG223).
 */
const rawDefinitions: ReadonlySet<string> = new Set([
  "defineInstructions",
  "defineMemory",
  "defineRemoteAgent",
  "defineSkill",
  "defineTool",
  // eve's own approval judge, its decision model and an OpenAPI connection, whose instructions,
  // criteria, state, questions, description and document a model reads: none is used, so none is
  // listed, and each is refused wherever it is imported (the cold check on batch 7b, PRG260).
  "auto",
  "decide",
  "defineOpenAPIConnection",
]);

/**
 * eve's modules that hand a model words by roads no patched declaration reaches (the fix round's
 * cold check on batch 7b, PRG267): a dynamic schedule's `to().send` and its description
 * (`eve/experimental/schedules`), a client session's `send` and structured answer (`eve/client`),
 * and eve's built-in channels, whose inbound handlers make a session's context and history out of
 * what their platform hands them (`eve/channels/<name>` but the route auth helpers, and the
 * experimental ones); and, since the convergence cold check (H1, PRG281), eve's workflow API
 * (`resumeHook` pushes a message into a session's inbox past its sink), eve's internals and the
 * workflow runtime and its world. None ships but where `unpatchedEveUses` names a reviewed use, by
 * file and module with its row; a type alone takes nothing and is not read.
 */
const unpatchedModules: readonly RegExp[] = [
  /^eve\/experimental\/schedules(?:\/|$)/u,
  /^eve\/client(?:\/|$)/u,
  /^eve\/channels\/(?!auth$)[^/]+(?:\/|$)/u,
  /^eve\/experimental\/channels(?:\/|$)/u,
  // A session's inbox resumed with a message of the caller's own (`resumeHook`), a workflow started
  // or read by id, eve's internals, and the workflow runtime and its world under them, which write a
  // session's events past every sink (the convergence cold check on batch 7b, H1; PRG281).
  /^eve\/workflow\/api(?:\/|$)/u,
  /^eve\/internal(?:\/|$)/u,
  /^workflow(?:\/|$)/u,
  /^@workflow\//u,
];

/** Whether a module is one of eve's whose model words no patched type reaches. */
const isUnpatched = (source: string) =>
  unpatchedModules.some((pattern) => pattern.test(source));

/**
 * The definitions of eve's that take words only by one key, read call by call: `defineAgent` with
 * a description, and `defineSchedule` with `content`, the prompt a schedule runs the agent on
 * (PRG223). Each with its definition written in place and nothing in it that could be words, it
 * defines no words.
 */
const keyedDefinitions: ReadonlyMap<string, string> = new Map([
  ["defineAgent", "description"],
  ["defineSchedule", "content"],
]);

/** Every definition of eve's that takes words: the raw ones, and the keyed ones by their key. */
const definitions: ReadonlySet<string> = new Set([
  ...rawDefinitions,
  ...keyedDefinitions.keys(),
]);

/**
 * eve's modules, any of which may hand a definition on (`eve`, `eve/tools`, `eve/instructions`,
 * and so on), and door 1's wrapper, which hands eve's own tool definition on (SCV3, AGB-MRG-1).
 */
const eveModule = /^eve(?:\/|$)/u;
const doorModule = /^@agent\/lib\/tools\/define(?:\.ts)?$/u;
const definesFrom = (source: string) =>
  eveModule.test(source) || doorModule.test(source);

/**
 * The registry's raw definitions (registry batch 7b, decision PRG232): eve's own, for the files the
 * leftover lists name, which hand eve their written words as a listed leftover's since eve's types
 * take only the door's brand. Each is read as the definition of eve's it stands for, however the
 * import spells its module, so a listed file is held call by call to its very words as before, and
 * any other file is refused at its import.
 */
const rawModules: ReadonlySet<string> = new Set([
  "agent/lib/registry/define",
  "agent/lib/registry/definitions",
]);
const rawNames: ReadonlyMap<string, string> = new Map([
  ["rawDefineInstructions", "defineInstructions"],
  ["rawDefineSkill", "defineSkill"],
  ["rawDefineTool", "defineTool"],
]);

/** The properties of a definition that hold the words a model reads, as a listed call is keyed. */
const wordKeys: ReadonlySet<string> = new Set(["description", "content"]);

/**
 * The registry's door for a tool's words: its `toolWords(id).parameter(path)` alone gives a tool
 * parameter's words, from the tool's seed (PRG50 to PRG52; its cold check's (3), PRG295).
 */
const toolWordsModule = "agent/lib/registry/define";

/** zod's modules, each of which hands out its registry and its `describe` and `meta` as functions. */
const zodModule = /^zod(?:\/|$)/u;

/**
 * What zod hands out that writes into every JSON Schema it makes, a tool's among them, past a
 * schema's own `.describe()` and `.meta()`, which this rule reads (PRG295): its global registry, a
 * registry of one's own (which `toJSONSchema` takes as `metadata`), and `describe` and `meta` as
 * checks (`.check(z.describe(...))`).
 */
const zodWriters: ReadonlySet<string> = new Set([
  "describe",
  "globalRegistry",
  "meta",
  "registry",
]);

/** A literal's value that holds no words in a JSON Schema: a number, a boolean or `null`. */
const wordlessLiteral = z.union([z.number(), z.boolean(), z.null()]);
const numberLiteral = z.number();

/** The name a member is read by, written plainly or as a string in brackets. */
function memberName(node: ESTree.Node) {
  const member = unwrapped(node);
  if (member.type !== "MemberExpression") return undefined;
  if (!member.computed) {
    return member.property.type === "Identifier"
      ? member.property.name
      : undefined;
  }
  return isStringLiteral(member.property) ? member.property.value : undefined;
}

const startsWithAny = (relative: string, owners: readonly string[]) =>
  owners.some((owner) => relative === owner || relative.startsWith(owner));

function keyName(property: ESTree.ObjectPropertyKind) {
  if (property.type !== "Property" || property.computed) return undefined;
  if (property.key.type === "Identifier") return property.key.name;
  return isStringLiteral(property.key) ? property.key.value : undefined;
}

/** The name an import specifier or a re-export takes from its module. */
function nameOf(node: ESTree.ModuleExportName) {
  return node.type === "Identifier" ? node.name : node.value;
}

/** Whether an identifier is read as a type alone (`typeof defineTool` in a type), never called. */
function inTypeOnly(identifier: ESTree.Node) {
  return identifier.parent?.type === "TSTypeQuery";
}

/**
 * Model-facing words defined outside the prompt registry (design 5.2). Each of its readings is a
 * warning while the migration batches move text in, and turns to an error as each batch lands: a
 * quick question's, the fifth, is its own rule since batch 1 ended (`no-unregistered-question`,
 * decision PRG83), and an error, as are the third and the seventh, registered text made outside the
 * registry and a disable comment that would forge it (`no-registered-text-mint`, decision PRG85),
 * and the fourth, a written system message (`no-written-system-message`, batch 2, PRG46). Since
 * every batch has landed it is an error in both configurations itself (the registry release,
 * PRG197 and PRG211). Since the release's fix (PRG214) it reads eve's definitions however they are
 * reached, not only as a named import: an alias, a whole module taken as a namespace, a default
 * import of a module that defines, a re-export, an `import()` and an `import x = require()`, and
 * `defineAgent` by its binding, called with anything but its definition written in place, which
 * fails closed. What it excuses is only what `unregisteredTextLeft` names, each by its file and
 * exactly what stands there, with its row: a definition is excused call by call, by the very words
 * each call holds, and as many times as it is listed, so a new definition in a listed file is an
 * error; a definition handed on rather than called is too. A `complete()` tool written as an
 * object with its description in code is an error everywhere: its type takes registered text
 * since the fix, and this backstops a file that came round the type. Type-only imports define
 * nothing and are not read. Since registry batch 7 (PRG223, PRG224) it reads two definitions more:
 * `defineRemoteAgent`, whose description the parent model reads as its subagent tool's and which
 * has none without one, a raw definition; and `defineSchedule`, read as `defineAgent` is, with
 * `content`, the prompt a schedule runs the agent on, as its key (the `.md` form, which no lint
 * reads, the walk counts). Since the convergence fixes' cold check (PRG295) a tool parameter's
 * words, which a model reads in its tool's JSON Schema, are held by a positive proof in every layer
 * that ships, since a schema in `core/` or `shared/` is a tool's as soon as a tool takes it: what
 * `.describe(...)` is handed is `toolWords(id).parameter(path)`, `toolWords` imported from the
 * registry's door, called in place or held by a const of this file (or one of two such a condition
 * picks), and nothing else, a helper's, a method's or an import's result among it; `.meta(...)`,
 * which writes each key into the JSON Schema, is handed an object written in place or held by a
 * const of this file whose every key holds a number, a boolean, `null` or `undefined`, or the same
 * registry words; and zod's registries and its `describe` and `meta` as functions are refused. What
 * is left is listed by file, by its very words (`describes`). `tests/registry/every-model-text.test.ts`
 * counts what reaches a model by any road this misses.
 */
export const noUnregisteredModelTextRule = defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Ban model-facing words defined outside the prompt registry.",
    },
    messages: {
      rawDefinition:
        "{{name}} takes plain words a model reads. Define it through agent/lib/registry with an artifact id.",
      wholeModule:
        "This takes every definition of eve's at once ({{how}}), so the lint cannot hold each to the registry. Import what you use by name, or define it through agent/lib/registry.",
      handedOn:
        "{{name}} is used other than by a call here, so the words it is given cannot be read. Define it through agent/lib/registry.",
      unlistedDefinition:
        "This {{name}} is not one unregisteredTextLeft names for this file by its very words: a definition of its own in a listed file is new words in code. Define it through agent/lib/registry.",
      unreadAgent:
        "defineAgent takes its definition written in place here, with no description, spread or computed key, so the lint can read that it carries no words. A subagent's description is registeredAgent's.",
      unreadSchedule:
        "defineSchedule takes its definition written in place here, with no content, spread or computed key, so the lint can read that it carries no words. A schedule runs its handler (`run`), which sends the registry's words.",
      rawPrompt:
        "A ?raw prompt import is words a model reads with no artifact. Move it to config/prompts as a seed.",
      literalDescribe:
        "A tool parameter's description, which a model reads in its tool's JSON Schema, takes the registry's words alone: toolWords(id).parameter(path), imported from agent/lib/registry/define and called here or held by a const of this file (PRG295). Give it from the tool's seed.",
      writtenMeta:
        "zod's .meta() writes each of its keys into the JSON Schema a model reads (description and title among them): hand it an object written here, or held by a const of this file, whose keys hold only a number, a boolean, null or undefined, or toolWords(id).parameter(path) (PRG295).",
      zodRegistry:
        "zod's {{name}} writes words into every JSON Schema it makes, a tool's among them, past the registry: describe a schema with .describe(toolWords(id).parameter(path)) (PRG295).",
      writtenTool:
        "A model's tool described in code has no artifact. Give its description from a tool seed (prompts.text), as LlmTool's type asks.",
      unpatchedModule:
        "{{module}} hands a model words by a road no patched type of eve's reaches (a dynamic schedule's send, a client's send, a built-in channel's inbound context and history), so nothing ships through it but where unpatchedEveUses in tools/oxlint/registry/owners.ts names a reviewed use (PRG267).",
    },
    schema: [],
  },
  createOnce(context) {
    let relative = "";
    let checked = false;
    // Each binding a definition is imported by here, with the definition it names.
    let bound = new Map<Variable, string>();
    // How many calls each listed set of words has had in this file.
    let used = new Map<string, number>();

    const owns = (owners: readonly string[]) => startsWithAny(relative, owners);
    /** Whether a module is one of eve's unpatched ones that this file has no reviewed use of. */
    const unpatchedHere = (source: string) =>
      isUnpatched(source) &&
      !(unpatchedEveUsesIn(relative)?.modules ?? []).includes(source);
    const reportUnpatched = (node: ESTree.Node, source: string) => {
      context.report({
        node,
        messageId: "unpatchedModule",
        data: { module: source },
      });
    };
    /** Whether the list of what is left names this finding in this file, exactly. */
    const leftDescribed = (what: string) =>
      (unregisteredTextLeftIn(relative)?.describes ?? []).includes(what);
    /** The calls of one definition the list names for this file, each by its words. */
    const leftCalls = (name: string): readonly (readonly string[])[] => {
      const left = unregisteredTextLeftIn(relative)?.definitions;
      return left !== undefined && Object.hasOwn(left, name)
        ? (left[name] ?? [])
        : [];
    };
    /** Whether the list names any call of this definition for this file. */
    const listed = (name: string) => leftCalls(name).length > 0;
    const text = (node: ESTree.Node) => context.sourceCode.getText(node);
    const resolve = resolverOf(() => context.sourceCode);

    /** What a const of this file was given, where a name is one: undefined for anything else. */
    const constHeld = (name: ESTree.Node) => {
      const variable = resolve(name);
      const [definition] = variable?.defs ?? [];
      if (variable?.defs.length !== 1 || definition?.type !== "Variable") {
        return undefined;
      }
      const declarator = definition.node;
      const declaration = definition.parent;
      return declarator.type === "VariableDeclarator" &&
        declarator.id.type === "Identifier" &&
        declaration?.type === "VariableDeclaration" &&
        declaration.kind === "const" &&
        declarator.init !== null
        ? declarator.init
        : undefined;
    };

    /** Whether a callee is `toolWords`, imported by name from the registry's door, as a value. */
    const isToolWords = (node: ESTree.Node) => {
      const callee = unwrapped(node);
      if (callee.type !== "Identifier") return false;
      const variable = resolve(callee);
      const [definition] = variable?.defs ?? [];
      if (variable?.defs.length !== 1 || definition?.type !== "ImportBinding") {
        return false;
      }
      const specifier = definition.node;
      const declaration = definition.parent;
      return (
        specifier.type === "ImportSpecifier" &&
        specifier.importKind !== "type" &&
        nameOf(specifier.imported) === "toolWords" &&
        declaration?.type === "ImportDeclaration" &&
        declaration.importKind !== "type" &&
        modulesNamed(
          context.filename,
          declaration.source.value,
          context.cwd
        ).has(toolWordsModule)
      );
    };

    /** Whether a value is what `toolWords(...)` made: called in place, or held by a const here. */
    const madeByToolWords = (node: ESTree.Node) => {
      const value = unwrapped(node);
      const made = value.type === "Identifier" ? constHeld(value) : value;
      if (made === undefined) return false;
      const call = unwrapped(made);
      return call.type === "CallExpression" && isToolWords(call.callee);
    };

    /**
     * Whether a value is the registry's words for a tool's parameter (PRG295): a `parameter(...)` of
     * what `toolWords` made, or one of two such a condition picks. Nothing else proves it, so a
     * helper's result, a method's, an import's and a `let`'s are refused, as words written here are.
     */
    const parameterWords = (node: ESTree.Node): boolean => {
      const value = unwrapped(node);
      if (value.type === "ConditionalExpression") {
        return (
          parameterWords(value.consequent) && parameterWords(value.alternate)
        );
      }
      if (value.type !== "CallExpression" || value.arguments.length !== 1) {
        return false;
      }
      const callee = unwrapped(value.callee);
      return (
        callee.type === "MemberExpression" &&
        !callee.computed &&
        callee.property.type === "Identifier" &&
        callee.property.name === "parameter" &&
        madeByToolWords(callee.object)
      );
    };

    /** A value that holds no words in a JSON Schema: a number, a boolean, `null` or `undefined`. */
    const holdsNoWords = (node: ESTree.Node) => {
      const value = unwrapped(node);
      if (value.type === "Identifier") {
        const variable = resolve(value);
        return (
          value.name === "undefined" &&
          (variable === undefined || variable.defs.length === 0)
        );
      }
      if (
        value.type === "UnaryExpression" &&
        (value.operator === "-" || value.operator === "+")
      ) {
        return (
          value.argument.type === "Literal" &&
          numberLiteral.safeParse(value.argument.value).success
        );
      }
      return (
        value.type === "Literal" &&
        wordlessLiteral.safeParse(value.value).success
      );
    };

    /**
     * Whether what `.meta(...)` is handed writes no words of code's into the JSON Schema (PRG295):
     * an object written in place, or held by a const of this file, each of whose keys is written
     * plainly and holds no words or the registry's words for a parameter. zod copies every key into
     * the JSON Schema, `description` and `title` among them; anything else fails closed.
     */
    const wordlessMeta = (node: ESTree.Node, depth = 0): boolean => {
      const value = unwrapped(node);
      if (value.type === "Identifier") {
        const held = depth < 4 ? constHeld(value) : undefined;
        return held !== undefined && wordlessMeta(held, depth + 1);
      }
      return (
        value.type === "ObjectExpression" &&
        value.properties.every(
          (property) =>
            property.type === "Property" &&
            property.kind === "init" &&
            !property.method &&
            !property.computed &&
            keyName(property) !== undefined &&
            (holdsNoWords(property.value) || parameterWords(property.value))
        )
      );
    };

    /** Whether a name in this file is bound to an import from one of zod's modules. */
    const fromZod = (node: ESTree.Node) => {
      const value = unwrapped(node);
      if (value.type !== "Identifier") return false;
      const [definition] = resolve(value)?.defs ?? [];
      const declaration = definition?.parent;
      return (
        definition?.type === "ImportBinding" &&
        declaration?.type === "ImportDeclaration" &&
        zodModule.test(declaration.source.value)
      );
    };

    /**
     * The words a definition's call holds, as the list keys it: each word property (`description`,
     * `content`) and each spread, in the order written, as the source writes them. Undefined where
     * the definition is not an object written in place, or has a computed key: fail closed.
     */
    const wordsOf = (call: ESTree.CallExpression) => {
      const [first] = call.arguments;
      if (first?.type !== "ObjectExpression") return undefined;
      const parts: string[] = [];
      for (const property of first.properties) {
        if (property.type === "SpreadElement") {
          parts.push(`...${text(property.argument)}`);
          continue;
        }
        if (property.computed) return undefined;
        const key = keyName(property);
        if (key !== undefined && wordKeys.has(key)) {
          parts.push(text(property.value));
        }
      }
      return parts;
    };

    /** A listed definition's call: one the list names by its words, and no more often. */
    const checkListedCall = (call: ESTree.CallExpression, name: string) => {
      const parts = wordsOf(call);
      const key = parts === undefined ? undefined : JSON.stringify(parts);
      const allowed =
        key === undefined
          ? 0
          : leftCalls(name).filter((words) => JSON.stringify(words) === key)
              .length;
      const count = (key === undefined ? 0 : (used.get(key) ?? 0)) + 1;
      if (key !== undefined) used.set(key, count);
      if (count > allowed) {
        context.report({
          node: call.callee,
          messageId: "unlistedDefinition",
          data: { name },
        });
      }
    };

    /**
     * A keyed definition's call (`defineAgent`, `defineSchedule`): its definition in place, with
     * nothing in it that could be words, and never the key whose words a model reads.
     */
    const checkKeyed = (call: ESTree.CallExpression, name: string) => {
      const [first] = call.arguments;
      const readable =
        first?.type === "ObjectExpression" &&
        first.properties.every(
          (property) =>
            property.type === "Property" &&
            !property.computed &&
            keyName(property) !== undefined
        );
      if (!readable) {
        context.report({
          node: call.callee,
          messageId:
            name === "defineSchedule" ? "unreadSchedule" : "unreadAgent",
        });
        return;
      }
      const key = keyedDefinitions.get(name) ?? "description";
      if (valueOf(first, key) !== undefined) {
        context.report({
          node: call.callee,
          messageId: "rawDefinition",
          data: {
            name:
              name === "defineSchedule"
                ? "defineSchedule with content"
                : "defineAgent with a description",
          },
        });
      }
    };

    /** Every use of a definition's binding: a call, which is read, or `typeof` in a type. */
    const checkUses = (variable: Variable, name: string) => {
      for (const reference of variable.references) {
        const { identifier } = reference;
        const { parent } = identifier;
        if (parent.type === "CallExpression" && parent.callee === identifier) {
          continue;
        }
        if (inTypeOnly(identifier)) continue;
        context.report({
          node: identifier,
          messageId: "handedOn",
          data: { name },
        });
      }
    };

    const reportWhole = (node: ESTree.Node, how: string) => {
      context.report({ node, messageId: "wholeModule", data: { how } });
    };

    /** Whether a module is one of the registry's raw definitions', however its import spells it. */
    const rawFrom = (source: string) =>
      [...modulesNamed(context.filename, source, context.cwd)].some((key) =>
        rawModules.has(key)
      );

    /** One import: the `?raw` prompts, and every way it takes a definition of eve's. */
    const importOf = (node: ESTree.ImportDeclaration) => {
      const source = node.source.value;
      if (source.endsWith(".md?raw") && !owns(rawPromptOwners)) {
        context.report({ node: node.source, messageId: "rawPrompt" });
      }
      // A type defines nothing: `import type`, or a specifier marked `type`.
      if (node.importKind === "type") return;
      // zod's registries and its `describe` and `meta` as functions, taken by name (PRG295).
      if (zodModule.test(source)) {
        for (const specifier of node.specifiers) {
          if (
            specifier.type === "ImportSpecifier" &&
            specifier.importKind !== "type" &&
            zodWriters.has(nameOf(specifier.imported))
          ) {
            context.report({
              node: specifier,
              messageId: "zodRegistry",
              data: { name: nameOf(specifier.imported) },
            });
          }
        }
      }
      // eve's modules no patched type reaches: any value taken from one, or the module run for
      // its effects, outside a reviewed use (PRG267).
      if (
        unpatchedHere(source) &&
        (node.specifiers.length === 0 ||
          node.specifiers.some(
            (specifier) =>
              specifier.type !== "ImportSpecifier" ||
              specifier.importKind !== "type"
          ))
      ) {
        reportUnpatched(node.source, source);
      }
      const raw = rawFrom(source);
      if (!raw && !definesFrom(source)) return;
      if (owns(definitionOwners)) return;
      for (const specifier of node.specifiers) {
        if (specifier.type === "ImportNamespaceSpecifier") {
          reportWhole(specifier, "a namespace import");
          continue;
        }
        if (specifier.type === "ImportDefaultSpecifier") {
          // A built-in tool's module (`eve/tools/glob`) hands its tool on as its default, eve's own
          // words; a module that defines hands a definition on no other way.
          if (
            /^eve(?:\/(?:tools|instructions|skills|memory))?$/u.test(source)
          ) {
            reportWhole(specifier, "a default import");
          }
          continue;
        }
        if (specifier.importKind === "type") continue;
        const named = nameOf(specifier.imported);
        // A raw definition is the definition of eve's it stands for; nothing else of the registry's.
        const imported = raw ? rawNames.get(named) : named;
        if (imported === undefined || !definitions.has(imported)) continue;
        const variables = context.sourceCode.getDeclaredVariables(specifier);
        for (const variable of variables) bound.set(variable, imported);
        // A keyed definition is read at each call, and a raw definition call by call where the list
        // names this file's calls of it: each only called, so none is handed past the reading. A
        // raw definition is refused at its import everywhere else.
        if (keyedDefinitions.has(imported) || listed(imported)) {
          for (const variable of variables) checkUses(variable, imported);
          continue;
        }
        context.report({
          node: specifier,
          messageId: "rawDefinition",
          data: { name: imported },
        });
      }
    };

    return {
      before() {
        const file = shippingFile(context.filename, context.cwd);
        relative = file.relative;
        checked = file.ships;
        bound = new Map();
        used = new Map();
      },
      // Every import first: one may stand below a call of what it imports, which is hoisted to it.
      Program(node) {
        if (!checked) return;
        for (const statement of node.body) {
          if (statement.type === "ImportDeclaration") importOf(statement);
        }
      },
      ExportNamedDeclaration(node) {
        if (!checked || node.source === null || node.exportKind === "type") {
          return;
        }
        if (
          isUnpatched(node.source.value) &&
          node.specifiers.some((specifier) => specifier.exportKind !== "type")
        ) {
          reportUnpatched(node.source, node.source.value);
        }
        if (!definesFrom(node.source.value) || owns(definitionOwners)) return;
        for (const specifier of node.specifiers) {
          if (specifier.exportKind === "type") continue;
          const name = nameOf(specifier.local);
          if (definitions.has(name)) {
            context.report({
              node: specifier,
              messageId: "handedOn",
              data: { name },
            });
          }
        }
      },
      ExportAllDeclaration(node) {
        if (!checked || node.exportKind === "type") return;
        if (isUnpatched(node.source.value)) {
          reportUnpatched(node.source, node.source.value);
        }
        if (definesFrom(node.source.value) && !owns(definitionOwners)) {
          reportWhole(node, "a re-export of the whole module");
        }
      },
      ImportExpression(node) {
        if (!checked) return;
        const reached = writtenModule(node.source);
        if (reached !== undefined && unpatchedHere(reached)) {
          reportUnpatched(node, reached);
        }
        if (owns(definitionOwners)) return;
        const written = reached;
        // A module worked out as the code runs could be eve's: fail closed.
        if (written === undefined || definesFrom(written)) {
          reportWhole(node, "an import() of the module");
        }
      },
      TSImportEqualsDeclaration(node) {
        if (!checked || node.importKind === "type") return;
        if (
          node.moduleReference.type === "TSExternalModuleReference" &&
          unpatchedHere(node.moduleReference.expression.value)
        ) {
          reportUnpatched(node, node.moduleReference.expression.value);
        }
        if (owns(definitionOwners)) return;
        if (
          node.moduleReference.type === "TSExternalModuleReference" &&
          definesFrom(node.moduleReference.expression.value)
        ) {
          reportWhole(node, "an import = require()");
        }
      },
      CallExpression(node) {
        if (!checked) return;
        const { callee } = node;
        const [first] = node.arguments;
        if (callee.type === "Identifier" && !owns(definitionOwners)) {
          const variable = resolve(callee);
          const name =
            (variable === undefined ? undefined : bound.get(variable)) ??
            (keyedDefinitions.has(callee.name) ? callee.name : undefined);
          if (name !== undefined && keyedDefinitions.has(name)) {
            checkKeyed(node, name);
          } else if (name !== undefined && listed(name)) {
            checkListedCall(node, name);
          }
        }
        // A schema's own words, in every layer that ships (PRG295): zod's `describe` takes one
        // argument, so a call with another count is something else's, or does not compile.
        const method = memberName(callee);
        if (
          method === "describe" &&
          first !== undefined &&
          node.arguments.length === 1 &&
          (first.type === "SpreadElement" || !parameterWords(first)) &&
          !leftDescribed(text(first))
        ) {
          context.report({
            node: callee.type === "MemberExpression" ? callee.property : callee,
            messageId: "literalDescribe",
          });
        }
        if (
          method === "meta" &&
          first !== undefined &&
          node.arguments.length === 1 &&
          (first.type === "SpreadElement" || !wordlessMeta(first)) &&
          !leftDescribed(text(first))
        ) {
          context.report({
            node: callee.type === "MemberExpression" ? callee.property : callee,
            messageId: "writtenMeta",
          });
        }
      },
      // zod's registries, reached through its namespace or any name: `z.globalRegistry`, and a
      // registry of one's own, `z.registry()` (PRG295).
      MemberExpression(node) {
        if (!checked) return;
        const name = memberName(node);
        if (
          name === "globalRegistry" ||
          (name === "registry" && fromZod(node.object))
        ) {
          context.report({
            node,
            messageId: "zodRegistry",
            data: { name },
          });
        }
      },
      ObjectExpression(node) {
        if (!checked) return;
        // A model's tool, as `complete()` takes one: a name, parameters, and words written in code.
        const description = valueOf(node, "description");
        if (
          valueOf(node, "name") !== undefined &&
          valueOf(node, "parameters") !== undefined &&
          isWrittenWords(description)
        ) {
          context.report({
            node: description ?? node,
            messageId: "writtenTool",
          });
        }
      },
    };
  },
});
