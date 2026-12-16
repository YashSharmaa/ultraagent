import { defineRule } from "@oxlint/plugins";

import type { Definition, ESTree, Variable } from "@oxlint/plugins";

import { modulesNamed, writtenModule } from "../modules.ts";
import {
  framedRelayPaths,
  framedRelays,
  framedSourceOwners,
  framedSourceReads,
  framedWordsLeftIn,
  keptWordsOwners,
} from "../owners.ts";
import { shippingFile } from "../written.ts";
import { FramedReads, holderOf, keyOf } from "./framed-reads.ts";
import type { Carried, FunctionNode, Made } from "./framed-reads.ts";
import { resolverOf, unwrapped } from "./no-written-trusted-slot.ts";

/** The module that makes framed words, as `modulesNamed` keys a file. */
const framedModule = "core/control-plane/registry/framed";

/** The module that keeps a job's words by their pieces and reads them back (PRG238, PRG255). */
const piecesModule = "core/control-plane/registry/pieces";

/** A module's key as `modulesNamed` gives it: its path from the root, with no extension. */
const moduleKeyOf = (file: string) => file.replace(/\.[cm]?tsx?$/u, "");

/**
 * Each module whose names are held, by its key, with the files each name may be imported in: the
 * framed words' sources (PRG237); the pieces module's `piecesOfStored`, which makes framed words of
 * every kind, a legacy row's words and a store's slot text again from what a row keeps (the cold
 * check on batch 7b, PRG255); and every relay, a function that frames what its caller hands it, by
 * its own module (`framedRelays`, PRG258), so the reach a source has goes no further than its list.
 */
const held: ReadonlyMap<
  string,
  ReadonlyMap<string, readonly string[]>
> = new Map([
  [framedModule, new Map(Object.entries(framedSourceOwners))],
  [piecesModule, new Map(Object.entries(keptWordsOwners))],
  ...Object.entries(framedRelays).map(
    ([file, relays]): [string, ReadonlyMap<string, readonly string[]>] => [
      moduleKeyOf(file),
      new Map(Object.entries(relays)),
    ]
  ),
]);

/** The list in `owners.ts` that names where a held module's names may be imported. */
const ownersListOf = (key: string) =>
  key === framedModule
    ? "framedSourceOwners"
    : key === piecesModule
      ? "keptWordsOwners"
      : "framedRelays";

/** Each file's own relays, by name, with the files that may call each. */
const relaysByFile: ReadonlyMap<
  string,
  ReadonlyMap<string, readonly string[]>
> = new Map(
  Object.entries(framedRelays).map(
    ([file, relays]): [string, ReadonlyMap<string, readonly string[]>] => [
      file,
      new Map(Object.entries(relays)),
    ]
  )
);

/** Each relay module's file, by its key, so a call into another file's relay finds its paths. */
const relayFileOfKey: ReadonlyMap<string, string> = new Map(
  Object.keys(framedRelays).map((file) => [moduleKeyOf(file), file])
);

/** What each relay called from another file hands a source of what its callers hand it. */
const declaredPaths: ReadonlyMap<
  string,
  ReadonlyMap<string, readonly string[]>
> = new Map(
  Object.entries(framedRelayPaths).map(
    ([file, relays]): [string, ReadonlyMap<string, readonly string[]>] => [
      file,
      new Map(Object.entries(relays)),
    ]
  )
);

/** The named reads and shapers, by module key, each with the arguments whose words it carries. */
const namedReads: ReadonlyMap<string, ReadonlyMap<string, Carried>> = new Map(
  Object.entries(framedSourceReads).map(
    ([module, reads]): [string, ReadonlyMap<string, Carried>] => [
      module,
      new Map(Object.entries(reads)),
    ]
  )
);

/** The names that make framed words themselves: the framed module's sources, and the pieces'. */
const sourceNames: ReadonlySet<string> = new Set([
  ...Object.keys(framedSourceOwners),
  ...Object.keys(keptWordsOwners),
]);

/** The modules none may reach whole: the two the registry makes words in. */
const wholeRefused: ReadonlySet<string> = new Set([framedModule, piecesModule]);

/**
 * The tool definers whose definition's `execute` eve hands what the model sent, by the module that
 * exports each (as `modulesNamed` keys it, or as a package's import writes it), with the argument
 * the definition is: the registry's (`registeredTool`, `wordedTool`, `rawDefineTool`, each of which
 * records that input for `modelArg`, PRG232) and eve's own.
 */
const toolDefiners: ReadonlyMap<string, ReadonlyMap<string, number>> = new Map([
  [
    "agent/lib/registry/define",
    new Map([
      ["rawDefineTool", 0],
      ["registeredTool", 1],
      ["wordedTool", 1],
    ]),
  ],
  // Door 1 (`agent/lib/tools/define.ts`, PRG102) hands on the registry's own `registeredTool`,
  // re-exported and not wrapped, so its definitions' `execute` is handed what the model sent as
  // the registry's is: start_task's three forms are defined there since v0.33.20 (the registry
  // release's second merge with v0.33.20, PRG310). `tests/registry/tool-door.test.ts` fails the day
  // the door hands on anything else under that name.
  ["agent/lib/tools/define", new Map([["registeredTool", 1]])],
  ["eve/tools", new Map([["defineTool", 0]])],
]);

/** The package whose route builders hand a channel's handler the request as it came in. */
const routeModule = "eve/channels";

/** Whether a name is used as the callee of a call, the one use a source is read in. */
function calledAt(identifier: ESTree.Node) {
  const { parent } = identifier;
  return parent?.type === "CallExpression" && parent.callee === identifier;
}

/** A function's own name: declared, bound to a const, or a method's, or undefined. */
function functionName(fn: ESTree.Node): string | undefined {
  if (
    (fn.type === "FunctionDeclaration" || fn.type === "FunctionExpression") &&
    fn.id !== null
  ) {
    return fn.id.name;
  }
  const holder = holderOf(fn);
  if (
    holder?.type === "VariableDeclarator" &&
    holder.id.type === "Identifier"
  ) {
    return holder.id.name;
  }
  if (
    (holder?.type === "MethodDefinition" || holder?.type === "Property") &&
    !holder.computed &&
    holder.key.type === "Identifier"
  ) {
    return holder.key.name;
  }
  return undefined;
}

/** The name an import binding gives its module's export: the name, `default`, or `*` for all. */
function exportNameOf(definition: Definition) {
  const specifier = definition.node;
  if (specifier.type === "ImportDefaultSpecifier") return "default";
  if (specifier.type === "ImportNamespaceSpecifier") return "*";
  if (specifier.type !== "ImportSpecifier") return undefined;
  return specifier.imported.type === "Identifier"
    ? specifier.imported.name
    : specifier.imported.value;
}

/** A set of paths with none under another (`2` holds `2.change`), in order, for a message. */
function normalized(paths: Iterable<string>): string[] {
  const all = [...new Set(paths)].toSorted();
  return all.filter(
    (path) =>
      !all.some((other) => other !== path && path.startsWith(`${other}.`))
  );
}

/** A relay a call reaches: this file's own, or another file's, which its list holds. */
interface RelayCall {
  readonly call: ESTree.CallExpression;
  readonly name: string;
  readonly file: string;
  readonly own: boolean;
}

/** One value a source frames, or a relay hands one: where it stands and what it is made of. */
interface Traced {
  readonly node: ESTree.Node;
  readonly name: string;
  readonly made: Made;
}

/**
 * Framed words (registry batch 7b, decision PRG237) are the only thing a message seed's framed slot
 * takes, and the type holds every fill site to them; what it cannot hold is where they are made.
 * Each source names whose words they are (a person's, a model's, a page's, our record's, a row's,
 * a legacy row's), so each is imported only where those words come in, by the files
 * `framedSourceOwners` lists for it (a list that only shrinks: a new place takes a recorded
 * decision): not elsewhere, not the whole module as a namespace, by an `import()` or an
 * `import =`, not passed on by a re-export, which would name every source at once, and not used
 * other than by a call (handed on or stored, it is called where nothing reads it). The module is
 * found by the file each import names, however spelt; an `import()` whose module is worked out as
 * the code runs fails closed. The registry's own modules make them, and are not read.
 *
 * Since the cold check on batch 7b (decisions PRG255 and PRG258) the same holds of
 * `piecesOfStored`, which makes framed words of any kind again from a row's JSON
 * (`keptWordsOwners`: the stores that wrote the rows alone), and of every relay, a function that
 * hands a source what its own caller hands it: `framedRelays` names each, with the files that may
 * call it, as a source's own list names them, so a new one-line wrapper of a source is refused
 * where it is written.
 *
 * Since the second cold check on batch 7b, what a source is called on, and what a relay is handed
 * on each path it hands a source, is read back by a positive proof (`framed-reads.ts`): to an input
 * (a tool's `execute`'s first parameter, what the model sent; a channel's handler's, the request as
 * it came in), a named read (`framedSourceReads`: `modelArg`, a store's read of its rows) or a
 * shaper of one, or a parameter of a listed relay, whose callers are read the same way. Anything
 * else fails closed: words written in code, wherever the value is built (a helper's result, a
 * `let`'s later value, an object's or an array's part), and what is not read (an import, since no
 * other module is followed; a global; a call the list does not name; a `new`). A relay's paths are
 * what its body hands a source (`2.change`: its third argument's `change`): this file's own relays
 * are read from their bodies here, and another file's from `framedRelayPaths`, which this rule holds
 * to the relay's own body where that file is read, so a caller in any file is read on each path.
 * Only `framedWordsLeft` excuses words, each by its very words where it stands, with its row.
 */
export const framedSourcesRule = defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Ban framed words made outside the places their kind of words come in, or of anything but a read of them.",
    },
    messages: {
      foreignSource:
        "{{name}} makes framed words of whose they are, and this file is not where those words come in. Add the file to {{list}} by a recorded decision, or take the words framed from where they are read.",
      namespaceImport:
        "Import each source of framed words, and each relay of one, by name, so the lint can hold each to where its words come in.",
      reexport:
        "A source of framed words is imported where its words come in and never passed on, so the lint holds each to its owners.",
      notCalled:
        "{{name}} is used other than by a call here, so it would make framed words where nothing reads what it is handed. Call it where the words come in.",
      unreadModule:
        "This import's module is worked out as the code runs, so the lint cannot tell whether it is the framed words module, which would name every source at once. Write the module's name.",
      writtenWords:
        "These words are written in code, and reach {{name}}, which would frame them as a person's, a model's or our record's. Word them as a seed's, or take the words framed from where they are read (PRG258, and the second cold check on batch 7b).",
      unreadWords:
        "This reaches {{name}}, and cannot be read back to where a person or a model wrote it: an import (no other module is followed), a call framedSourceReads does not name, a global, a `new`, or a value built here. Take the words framed from where they are read: a tool's input, modelArg, a channel's request, a listed relay's parameter or a store's named read (the second cold check on batch 7b).",
      changedWords:
        "This name's value is changed in this file after it is given (a part of it assigned, a method that changes it, `Object.assign`), so what reaches {{name}} is not what was read. Frame the words as they are read, and change a copy (the second cold check on batch 7b).",
      unlistedRelay:
        "{{name}} is handed here what a caller hands {{relay}}, which so frames any caller's string, from any file that reaches it. Take the words framed where they are read, or name {{relay}} in framedRelays with the files that may call it, by a recorded decision (PRG258).",
      relayPaths:
        "framedRelayPaths names {{declared}} as what {{relay}} hands a source of what its callers hand it, and its body hands {{found}}: name exactly those (none where it hands a source nothing a caller wrote), so its callers in other files are read on each (the second cold check on batch 7b).",
    },
    schema: [],
  },
  createOnce(context) {
    let relative = "";
    let checked = false;
    // Each held name by the local name this file calls it, with the module it comes from, and this
    // file's own listed relays, their functions, and the calls each value is read for.
    let local = new Map<Variable, { name: string; key: string }>();
    let ownRelays: ReadonlyMap<string, readonly string[]> = new Map();
    let relayFunctions = new Map<string, FunctionNode[]>();
    let sourceCalls: { call: ESTree.CallExpression; name: string }[] = [];
    let relayCalls: RelayCall[] = [];
    const resolve = resolverOf(() => context.sourceCode);
    const heldIn = (written: string) => {
      for (const key of modulesNamed(context.filename, written, context.cwd)) {
        const names = held.get(key);
        if (names !== undefined) return { key, names };
      }
      return undefined;
    };
    const importsOf = (
      node: ESTree.ImportDeclaration,
      names: ReadonlyMap<string, readonly string[]>,
      key: string
    ) => {
      for (const specifier of node.specifiers) {
        // The whole module at once names each source or relay in it, none held to its list.
        if (specifier.type === "ImportNamespaceSpecifier") {
          context.report({ node: specifier, messageId: "namespaceImport" });
          continue;
        }
        if (specifier.type !== "ImportSpecifier") {
          if (wholeRefused.has(key)) {
            context.report({ node: specifier, messageId: "namespaceImport" });
          }
          continue;
        }
        const name =
          specifier.imported.type === "Identifier"
            ? specifier.imported.name
            : specifier.imported.value;
        const owners = names.get(name);
        if (owners === undefined) continue;
        if (!owners.includes(relative)) {
          context.report({
            node: specifier,
            messageId: "foreignSource",
            data: { name, list: ownersListOf(key) },
          });
          continue;
        }
        for (const variable of context.sourceCode.getDeclaredVariables(
          specifier
        )) {
          local.set(variable, { name, key });
          for (const reference of variable.references) {
            // Called, or named in a type (`Parameters<typeof x>`), which hands nothing on.
            if (
              calledAt(reference.identifier) ||
              reference.identifier.parent.type === "TSTypeQuery"
            ) {
              continue;
            }
            context.report({
              node: reference.identifier,
              messageId: "notCalled",
              data: { name },
            });
          }
        }
      }
    };

    /** The import binding a callee names, with the module its declaration writes. */
    const importOf = (callee: ESTree.Node) => {
      const root = unwrapped(callee);
      if (root.type !== "Identifier") return undefined;
      const defs = resolve(root)?.defs ?? [];
      const [definition] = defs;
      if (
        definition === undefined ||
        defs.length !== 1 ||
        definition.type !== "ImportBinding" ||
        definition.parent?.type !== "ImportDeclaration"
      ) {
        return undefined;
      }
      const written = definition.parent.source.value;
      return {
        name: exportNameOf(definition),
        modules: new Set([
          written,
          ...modulesNamed(context.filename, written, context.cwd),
        ]),
      };
    };

    /** Whether a callee is one of eve's route builders, which hand a handler the request. */
    const routeBuilder = (callee: ESTree.Node) => {
      const found = importOf(callee);
      return (
        found !== undefined &&
        found.modules.has(routeModule) &&
        found.name !== "defineChannel"
      );
    };

    /**
     * Whether a function's parameter is an input itself: a tool's `execute`'s first, what the model
     * sent (eve hands it the call's input, and the registry's definers record it for `modelArg`), or
     * a channel's handler's, the request as it came in: a function handed to one of eve's route
     * builders, written there or named there and used nowhere else.
     */
    const input = (fn: FunctionNode, index: number) => {
      const holder = holderOf(fn);
      if (
        index === 0 &&
        holder?.type === "Property" &&
        keyOf(holder) === "execute" &&
        holder.parent.type === "ObjectExpression"
      ) {
        const definition = holder.parent;
        const call = holderOf(definition);
        if (call?.type === "CallExpression") {
          const at = call.arguments.findIndex(
            (each) => unwrapped(each) === definition
          );
          const definer = importOf(call.callee);
          if (definer?.name !== undefined) {
            for (const spelled of definer.modules) {
              if (toolDefiners.get(spelled)?.get(definer.name) === at) {
                return true;
              }
            }
          }
        }
      }
      if (
        holder?.type === "CallExpression" &&
        holder.callee !== fn &&
        holder.arguments.some((each) => unwrapped(each) === fn)
      ) {
        return routeBuilder(holder.callee);
      }
      // Named, and handed only to route builders (`POST("/mcp", guarded)`).
      const declaring =
        fn.type === "FunctionDeclaration"
          ? fn
          : holder?.type === "VariableDeclarator"
            ? holder
            : undefined;
      if (declaring === undefined) return false;
      const named = functionName(fn);
      const variables = context.sourceCode
        .getDeclaredVariables(declaring)
        .filter((variable) => variable.name === named);
      const uses = variables.flatMap((variable) => variable.references);
      return (
        uses.length > 0 &&
        uses.every((reference) => {
          const handedTo = holderOf(reference.identifier);
          return (
            handedTo?.type === "CallExpression" &&
            handedTo.callee !== reference.identifier &&
            routeBuilder(handedTo.callee)
          );
        })
      );
    };

    /** A named read or shaper (`framedSourceReads`), by the import a callee's path starts from. */
    const namedRead = (binding: Definition, path: readonly string[]) => {
      const declaration = binding.parent;
      if (declaration?.type !== "ImportDeclaration") return undefined;
      const exported = exportNameOf(binding);
      if (exported === undefined) return undefined;
      const name = (exported === "*" ? path : [exported, ...path]).join(".");
      for (const key of modulesNamed(
        context.filename,
        declaration.source.value,
        context.cwd
      )) {
        const found = namedReads.get(key)?.get(name);
        if (found !== undefined) return found;
      }
      return undefined;
    };

    /** Whether a function is one of this file's listed relays, by its own name. */
    const listedRelay = (fn: FunctionNode) => {
      const name = functionName(fn);
      return name !== undefined && ownRelays.has(name);
    };

    /**
     * Every call of a function this file declares once, by a function declaration or a `const`,
     * does not export and names only to call it, so no other file reaches it and no call is
     * unseen; undefined for any other.
     */
    const callsOf = (fn: FunctionNode) => {
      const holder = holderOf(fn);
      const declaring =
        fn.type === "FunctionDeclaration"
          ? fn
          : holder?.type === "VariableDeclarator" &&
              holder.parent.type === "VariableDeclaration" &&
              holder.parent.kind === "const"
            ? holder
            : undefined;
      if (declaring === undefined) return undefined;
      const statement =
        declaring.type === "FunctionDeclaration"
          ? declaring.parent
          : declaring.parent.parent;
      if (
        statement?.type === "ExportNamedDeclaration" ||
        statement?.type === "ExportDefaultDeclaration"
      ) {
        return undefined;
      }
      const named = functionName(fn);
      const variables = context.sourceCode
        .getDeclaredVariables(declaring)
        .filter((variable) => variable.name === named);
      const [variable] = variables;
      if (variable === undefined || variables.length !== 1) return undefined;
      const calls: ESTree.CallExpression[] = [];
      for (const reference of variable.references) {
        if (reference.init) continue;
        if (reference.identifier.parent.type === "TSTypeQuery") continue;
        const { parent } = reference.identifier;
        if (
          parent.type !== "CallExpression" ||
          parent.callee !== reference.identifier
        ) {
          return undefined;
        }
        calls.push(parent);
      }
      return calls;
    };

    const reads = new FramedReads({
      resolve,
      namedRead,
      input,
      relay: listedRelay,
      callsOf,
    });

    /**
     * What a call's callee is: a source (a framed source, or `piecesOfStored`), imported by its own
     * name; one of this file's own listed relays; or another file's listed relay, imported by name,
     * which its own list holds to the files that may call it.
     */
    const heldCallee = (call: ESTree.CallExpression) => {
      const callee = unwrapped(call.callee);
      if (callee.type !== "Identifier") return undefined;
      const variable = resolve(callee);
      if (variable === undefined) return undefined;
      const imported = local.get(variable);
      if (imported !== undefined) {
        if (
          (imported.key === framedModule || imported.key === piecesModule) &&
          sourceNames.has(imported.name)
        ) {
          return { source: imported.name };
        }
        const file = relayFileOfKey.get(imported.key);
        if (file !== undefined) {
          return {
            relay: { call, name: imported.name, file, own: false },
          };
        }
        return undefined;
      }
      const [definition] = variable.defs;
      if (
        variable.defs.length === 1 &&
        definition !== undefined &&
        (definition.type === "FunctionName" ||
          definition.type === "Variable") &&
        ownRelays.has(callee.name)
      ) {
        return {
          relay: { call, name: callee.name, file: relative, own: true },
        };
      }
      return undefined;
    };

    /**
     * Every value a source frames, and every path a relay hands one, each read back: this file's
     * relays on the paths their bodies hand a source (`found`), another file's on the paths
     * `framedRelayPaths` names, or on every argument whole where it names none (fail closed).
     */
    const readAll = (
      found: ReadonlyMap<string, ReadonlySet<string>>,
      handedTo: readonly {
        readonly name: string;
        readonly value: ESTree.Node;
      }[]
    ) => {
      const traced: Traced[] = [];
      for (const { name, value } of handedTo) {
        if ((found.get(name)?.size ?? 0) === 0) continue;
        traced.push({ node: value, name, made: reads.of(value) });
      }
      for (const { call, name } of sourceCalls) {
        for (const argument of call.arguments) {
          traced.push({ node: argument, name, made: reads.of(argument) });
        }
      }
      for (const relay of relayCalls) {
        const { call } = relay;
        const paths = relay.own
          ? [...(found.get(relay.name) ?? [])]
          : (declaredPaths.get(relay.file)?.get(relay.name) ??
            call.arguments.map((_, index) => String(index)));
        const spread = call.arguments.findIndex(
          (each) => each.type === "SpreadElement"
        );
        for (const path of paths) {
          const [index = "0", ...via] = path.split(".");
          const at = Number(index);
          const argument = call.arguments[at];
          const name = `${relay.name} (${path})`;
          if (spread !== -1 && spread <= at) {
            traced.push({
              node: call,
              name,
              made: reads.of(call.arguments[spread] ?? call),
            });
            continue;
          }
          if (argument === undefined) continue;
          traced.push({ node: argument, name, made: reads.of(argument, via) });
        }
      }
      return traced;
    };

    // How many times each listed word has been met in this file.
    let used = new Map<string, number>();

    /** Whether the list names this leaf for this file by its very words, as often as it stands. */
    const listedWords = (leaf: ESTree.Node) => {
      const words = context.sourceCode.getText(leaf);
      const allowed = (framedWordsLeftIn(relative)?.words ?? []).filter(
        (each) => each === words
      ).length;
      const count = (used.get(words) ?? 0) + 1;
      used.set(words, count);
      return count <= allowed;
    };

    const reexported = (node: {
      readonly source: ESTree.StringLiteral | null;
      readonly specifiers?: readonly ESTree.ExportSpecifier[];
    }) => {
      if (!checked || node.source === null) return false;
      const found = heldIn(node.source.value);
      if (found === undefined) return false;
      if (wholeRefused.has(found.key)) return true;
      // Of another module, only a held name passed on, or every name at once.
      return (
        node.specifiers === undefined ||
        node.specifiers.some((specifier) =>
          found.names.has(
            specifier.local.type === "Identifier"
              ? specifier.local.name
              : specifier.local.value
          )
        )
      );
    };

    /** One of this file's own relays, where it is written. */
    const ownFunction = (fn: FunctionNode) => {
      if (!checked) return;
      const name = functionName(fn);
      if (name === undefined || !ownRelays.has(name)) return;
      const known = relayFunctions.get(name);
      if (known === undefined) relayFunctions.set(name, [fn]);
      else known.push(fn);
    };

    /**
     * Each use of a relay of this file other than a call: handed to a method as its callback
     * (`plan.partsTold?.map(written)`), which calls it on what the method is called on, so each of
     * its paths is read from that value whole; named in a type or an export, which hands nothing
     * on; and refused anywhere else, where it would frame what no one reads.
     */
    const ownRelayUses = (fn: FunctionNode, name: string) => {
      const holder = holderOf(fn);
      const declaring =
        fn.type === "FunctionDeclaration"
          ? fn
          : holder?.type === "VariableDeclarator"
            ? holder
            : undefined;
      if (declaring === undefined) return { handedTo: [], elsewhere: [] };
      const handedTo: { readonly name: string; readonly value: ESTree.Node }[] =
        [];
      const elsewhere: ESTree.Node[] = [];
      for (const variable of context.sourceCode.getDeclaredVariables(
        declaring
      )) {
        // A function declares its parameters too: only the relay's own name is held.
        if (variable.name !== name) continue;
        for (const reference of variable.references) {
          const { parent } = reference.identifier;
          if (
            calledAt(reference.identifier) ||
            parent.type === "TSTypeQuery" ||
            parent.type === "ExportSpecifier"
          ) {
            continue;
          }
          const method = holderOf(reference.identifier);
          const callee =
            method?.type === "CallExpression"
              ? unwrapped(method.callee)
              : undefined;
          if (
            method?.type === "CallExpression" &&
            callee?.type === "MemberExpression" &&
            method.arguments.some(
              (each) => unwrapped(each) === reference.identifier
            )
          ) {
            handedTo.push({ name, value: callee.object });
            continue;
          }
          elsewhere.push(reference.identifier);
        }
      }
      return { handedTo, elsewhere };
    };

    return {
      before() {
        const file = shippingFile(context.filename, context.cwd);
        relative = file.relative;
        checked =
          file.ships && !relative.startsWith("core/control-plane/registry/");
        local = new Map();
        used = new Map();
        relayFunctions = new Map();
        sourceCalls = [];
        relayCalls = [];
        ownRelays = relaysByFile.get(relative) ?? new Map();
      },
      Program(node) {
        if (!checked) return;
        for (const statement of node.body) {
          if (statement.type !== "ImportDeclaration") continue;
          const found = heldIn(statement.source.value);
          if (found !== undefined) importsOf(statement, found.names, found.key);
        }
      },
      ExportAllDeclaration(node) {
        if (reexported(node)) context.report({ node, messageId: "reexport" });
      },
      ExportNamedDeclaration(node) {
        if (reexported(node)) context.report({ node, messageId: "reexport" });
      },
      ImportExpression(node) {
        if (!checked) return;
        const written = writtenModule(node.source);
        if (written === undefined) {
          context.report({ node, messageId: "unreadModule" });
        } else if (heldIn(written) !== undefined) {
          context.report({ node, messageId: "namespaceImport" });
        }
      },
      TSImportEqualsDeclaration(node) {
        if (
          checked &&
          node.moduleReference.type === "TSExternalModuleReference" &&
          heldIn(node.moduleReference.expression.value) !== undefined
        ) {
          context.report({ node, messageId: "namespaceImport" });
        }
      },
      FunctionDeclaration: ownFunction,
      FunctionExpression: ownFunction,
      ArrowFunctionExpression: ownFunction,
      CallExpression(node) {
        if (!checked) return;
        const callee = heldCallee(node);
        if (callee === undefined) return;
        if (callee.source !== undefined) {
          sourceCalls.push({ call: node, name: callee.source });
        } else {
          relayCalls.push(callee.relay);
        }
      },
      "Program:exit"() {
        if (!checked) return;
        const uses = [...relayFunctions].flatMap(([name, functions]) =>
          functions.map((fn) => ({ name, ...ownRelayUses(fn, name) }))
        );
        const handedTo = uses.flatMap((use) => use.handedTo);
        // This file's relays, on the paths their bodies hand a source of what their callers hand
        // them, a relay's call within another's counted: grown until nothing more is found.
        const found = new Map<string, Set<string>>();
        for (let round = 0; round < 32; round += 1) {
          let grew = false;
          for (const { made } of readAll(found, handedTo)) {
            for (const [fn, paths] of made.handing) {
              const name = functionName(fn);
              if (name === undefined || !ownRelays.has(name)) continue;
              const known = found.get(name) ?? new Set<string>();
              for (const path of paths) {
                if (known.has(path)) continue;
                known.add(path);
                grew = true;
              }
              found.set(name, known);
            }
          }
          if (!grew) break;
        }
        const reported = new Set<ESTree.Node>();
        for (const { node, name, made } of readAll(found, handedTo)) {
          for (const [leaf, refusal] of made.refused) {
            if (reported.has(leaf)) continue;
            reported.add(leaf);
            if (listedWords(leaf)) continue;
            context.report({
              node: leaf,
              messageId:
                refusal === "words"
                  ? "writtenWords"
                  : refusal === "changed"
                    ? "changedWords"
                    : "unreadWords",
              data: { name },
            });
          }
          for (const fn of made.handing.keys()) {
            const relay = functionName(fn);
            if (relay !== undefined && ownRelays.has(relay)) continue;
            context.report({
              node,
              messageId: "unlistedRelay",
              data: { name, relay: relay ?? "an unnamed function" },
            });
          }
        }
        // A relay of this file that hands a source what its caller hands it is used only by a
        // call, or as a method's callback, so no call of it goes unread.
        for (const { name, elsewhere } of uses) {
          if ((found.get(name)?.size ?? 0) === 0) continue;
          for (const node of elsewhere) {
            context.report({ node, messageId: "notCalled", data: { name } });
          }
        }
        // Each relay of this file another file may call is read there on exactly the paths
        // `framedRelayPaths` names, none where it hands a source nothing its callers hand it, so
        // those must be what its body hands one.
        for (const [relay, callers] of ownRelays) {
          const [first] = relayFunctions.get(relay) ?? [];
          if (first === undefined) continue;
          const paths = normalized(found.get(relay) ?? []);
          const named = declaredPaths.get(relative)?.get(relay);
          if (callers.length === 0 && named === undefined) continue;
          const declared = normalized(named ?? []);
          if (named !== undefined && declared.join(" ") === paths.join(" ")) {
            continue;
          }
          context.report({
            node: first,
            messageId: "relayPaths",
            data: {
              relay,
              declared:
                named === undefined
                  ? "no paths"
                  : declared.length === 0
                    ? "none"
                    : declared.join(", "),
              found: paths.length === 0 ? "none" : paths.join(", "),
            },
          });
        }
      },
    };
  },
});
