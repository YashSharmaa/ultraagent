import { defineRule } from "@oxlint/plugins";

import type { ESTree } from "@oxlint/plugins";

import { coveredLines, forgingDirectives } from "../directives.ts";
import {
  brandOwners,
  heldCallers,
  ledgerOwners,
  measuredOwners,
  mintOwners,
  snapshotReaderOwners,
  sourceOwners,
  wordsWriterOwners,
} from "../owners.ts";
import { isStringLiteral } from "../../shared/literals.ts";
import { modulesNamed } from "../modules.ts";
import { relativeOf, shippingLayers } from "../written.ts";

/**
 * Each name that makes registered text, or builds the snapshot or the source that does, and where
 * it may be named as a value (design 5.2 item 3, decision PRG85). `seedSnapshot` wraps
 * `buildSnapshot`, and `RegistryView`, `RegistrySnapshot` and `RegistrySource` are built from words
 * their caller hands them, so each makes registered text from any words a file writes.
 */
/** The door's own modules, which make eve's brands (registry batch 7b, PRG231). */
const doorOwners: readonly string[] = [
  "agent/lib/registry/eve-brands.ts",
  "agent/lib/registry/eve-words.ts",
];

/** The door's names that make eve's brand from the words they are handed. */
const brandNames: ReadonlySet<string> = new Set(Object.keys(brandOwners));

/**
 * The ledger's writers and its reader (the cold check on batch 7b, PRG261): each held to its one
 * file, never re-exported, and used only by a call, so no file puts words on it as the door's.
 */
const ledgerNames: ReadonlySet<string> = new Set(Object.keys(ledgerOwners));

/**
 * The writers of an errand's plan and a chain's words (the cold check on batch 7b's fixes, R1 and
 * R2): each held to its one file as the ledger's names are, so no file writes either but where the
 * job's and the chain's words are read.
 */
const writerNames: ReadonlySet<string> = new Set(
  Object.keys(wordsWriterOwners)
);

/**
 * The inbound store and the two hand-overs to a worker's session (the convergence cold check on
 * batch 7b, H4; PRG284): each held to its listed callers as the ledger's names are.
 */
const callerNames: ReadonlySet<string> = new Set(Object.keys(heldCallers));

/** A name held to its one file, used only by a call, and passed on by no file. */
const heldToOneFile = (name: string) =>
  ledgerNames.has(name) || writerNames.has(name) || callerNames.has(name);

const mintPlaces: ReadonlyMap<string, readonly string[]> = new Map([
  ["RegistryMintKey", mintOwners],
  ["registryMintKey", mintOwners],
  ["buildSnapshot", [...mintOwners, ...snapshotReaderOwners]],
  ["seedSnapshot", mintOwners],
  ["RegistrySnapshot", mintOwners],
  ["RegistryView", mintOwners],
  ["RegistrySource", [...mintOwners, ...sourceOwners]],
  // The one way to make a source since its constructor wants the module's own key (PRG93).
  ["openRegistrySource", [...mintOwners, ...sourceOwners]],
  // The door's names that make eve's brand from words they are handed (registry batch 7b, PRG231):
  // each where `brandOwners` lists it, and in the door's own modules.
  ...Object.entries(brandOwners).map(
    ([name, owners]): [string, readonly string[]] => [
      name,
      [...owners, ...doorOwners],
    ]
  ),
  // The ledger at the model's door (PRG261): each name in its one file alone.
  ...Object.entries(ledgerOwners).map(
    ([name, owners]): [string, readonly string[]] => [name, owners]
  ),
  // The writers of a plan's and a chain's words (R1, R2): each in its one file alone.
  ...Object.entries(wordsWriterOwners).map(
    ([name, owners]): [string, readonly string[]] => [name, owners]
  ),
  // The inbound store and the hand-overs to a worker (H4, PRG284): each in its listed callers.
  ...Object.entries(heldCallers).map(
    ([name, owners]): [string, readonly string[]] => [name, owners]
  ),
]);

/**
 * The modules those names come from, as `modulesNamed` gives a file: reached whole, every one of
 * them comes with it. An import's specifier is resolved to the file it names before it is matched,
 * so no spelling of one of these (a sibling's `./registry/snapshot`, `../..`, an alias, a query,
 * another case) is another module (b1-mint). The registry's other modules re-export none of them,
 * which the plugin test holds.
 */
const mintModules: ReadonlySet<string> = new Set([
  "core/control-plane/registry/snapshot",
  "core/ports/registered-text",
  "compose/registry-source",
  // The door to eve's brands, whose minting names a whole-module reach would take at once.
  "agent/lib/registry/eve-words",
  "agent/lib/registry/eve-brands",
  // The ledger's port and its store, whose writers and reader a whole-module reach would take.
  "agent/lib/registry/session-ledger-port",
  "db/services/session-words",
  // The stores of an errand's plan and a chain's words, whose writers a whole-module reach takes.
  "db/services/chains",
  "db/services/errands",
  // The inbound store and the hand-overs to a worker, whose held names a whole reach takes (H4).
  "db/services/messaging",
  "agent/lib/orchestration/control",
  "agent/lib/orchestration/approvals",
  // The ledger's key (H5).
  "shared/identity/subject-hash",
]);

/**
 * The words beside which no type-safety rule may be switched off (decision PRG92): registered
 * text, each name that mints it or builds what does, the deployed seeds' source, and the ways to a
 * class's constructor without naming the class (`.constructor`, a prototype, `Reflect.construct`).
 */
const forgingWords = new RegExp(
  `\\b(?:${[
    "RegisteredText",
    ...mintPlaces.keys(),
    "deployedPrompts",
    "constructor",
    "construct",
    "prototype",
    "getPrototypeOf",
    "setPrototypeOf",
    "__proto__",
  ].join("|")})\\b`,
  "u"
);

/** What a covered span of lines does: forges nothing, or reads one of the words above. */
function namesForging(lines: readonly string[]) {
  return lines.some((line) => forgingWords.test(line));
}

/**
 * Every place in a shipping file's source where a comment, or anything that reads like one,
 * could switch the guard off: each line is read whole, a string's words included, so no way of
 * writing a comment hides one. `tests/registry/minting.test.ts` holds every shipping file to it.
 */
export function forgingLines(text: string) {
  const lines = text.split("\n");
  return lines.flatMap((line, index) => {
    // A block comment left open runs on to the line that closes it, and a `-next-line` reaches
    // past that.
    let last = index;
    if (line.includes("/*") && !line.includes("*/")) {
      while (last < lines.length - 1 && !lines[last]?.includes("*/")) last += 1;
    }
    return forgingDirectives(line, false)
      .filter(
        (found) =>
          found.reading === "registryDisable" ||
          namesForging(coveredLines(lines, index, last, found.reach))
      )
      .map((found) => ({ line: index + 1, reading: found.reading }));
  });
}

const startsWithAny = (relative: string, owners: readonly string[]) =>
  owners.some((owner) => relative === owner || relative.startsWith(owner));

function nameOf(node: ESTree.ModuleExportName) {
  return node.type === "Literal" ? node.value : node.name;
}

/**
 * Registered text made anywhere but the registry (design 5.2 items 3 and 7, decision PRG85): a
 * value import or a re-export of a name that mints it or builds what does, a whole-module reach for
 * one (a namespace import, an `export *`, an `import()` or an `import ... = require(...)`, by the
 * file its specifier names, however written), a call to `RegisteredText.mint`, a disable comment
 * that names a `local-registry/*` rule or no rule at all, and a type-safety rule or the type check
 * switched off beside `RegisteredText`, a mint name or a reached constructor (`directives.ts`,
 * decision PRG92). An error in the root config, so `pnpm lint:app` fails on one: a question worded
 * in code and handed to `seedSnapshot` would otherwise compile and serve as registered. A type-only
 * import names the type and makes nothing, and is not read.
 */
export const noRegisteredTextMintRule = defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Ban making registered text, or the snapshot that does, outside the prompt registry.",
    },
    messages: {
      mintOutsideRegistry:
        "{{name}} makes registered text from the words it is handed. Only the registry and the places tools/oxlint/registry/owners.ts lists may name it.",
      brandOutsideOwners:
        "{{name}} makes eve's brand from the words it is handed. Only the files brandOwners in tools/oxlint/registry/owners.ts lists for it may name it.",
      ledgerOutsideOwners:
        "{{name}} writes or reads the ledger at the model's door, which counts a text as one the door handed a session. Only the file ledgerOwners in tools/oxlint/registry/owners.ts lists for it may name it, by a call, and none passes it on (PRG261).",
      writerOutsideOwners:
        "{{name}} writes an errand's plan or a chain's words, which a worker reads as a person's and a model's. Only the file wordsWriterOwners in tools/oxlint/registry/owners.ts lists for it may name it, by a call, and none passes it on.",
      callerOutsideOwners:
        "{{name}} stores words as what a person sent, or hands words to a worker's session, each read as theirs. Only the files heldCallers in tools/oxlint/registry/owners.ts lists for it may name it, by a call, and none passes it on (PRG284).",
      mintModule:
        "This reaches the whole of {{source}}, whose names make registered text or write words a model reads, each held to the places tools/oxlint/registry/owners.ts lists. Import by name what you need.",
      assertionDisable:
        "No type-safety rule or type check switched off beside registered text, a name that mints it, or a reached constructor: that is how a string is forged as one.",
      registryDisable:
        "No disable comment for the registry's own rules, or for every rule, in code that ships: that switches the guard against model-facing words in code off.",
      measuredInShipping:
        "measuredPrompts makes the runtime gate hold words no live registry serves. Only a test, an eval or a script passes it.",
    },
    schema: [],
  },
  createOnce(context) {
    let relative = "";
    let checked = false;

    const mayName = (name: string) => {
      const owners = mintPlaces.get(name);
      if (owners === undefined) return true;
      // A ledger name, or a words writer, in its one file, exactly: no folder of its own.
      return heldToOneFile(name)
        ? owners.includes(relative)
        : startsWithAny(relative, owners);
    };
    const messageFor = (name: string) =>
      ledgerNames.has(name)
        ? ("ledgerOutsideOwners" as const)
        : writerNames.has(name)
          ? ("writerOutsideOwners" as const)
          : callerNames.has(name)
            ? ("callerOutsideOwners" as const)
            : brandNames.has(name)
              ? ("brandOutsideOwners" as const)
              : ("mintOutsideRegistry" as const);
    const reachesModule = (node: ESTree.Node, source: string) => {
      if (startsWithAny(relative, mintOwners)) return;
      const named = modulesNamed(context.filename, source, context.cwd);
      const reached = [...named].find((key) => mintModules.has(key));
      if (reached === undefined) return;
      context.report({
        node,
        messageId: "mintModule",
        data: { source: `${source} (${reached})` },
      });
    };

    return {
      before() {
        const found = relativeOf(context.filename, context.cwd);
        relative = found?.relative ?? "";
        const root = relative.split("/")[0];
        checked =
          found !== undefined &&
          root !== undefined &&
          shippingLayers.has(root) &&
          !found.test;
      },
      Program(node) {
        if (!checked) return;
        const { lines } = context.sourceCode;
        for (const comment of node.comments) {
          const start = context.sourceCode.getLocFromIndex(comment.start);
          const end = context.sourceCode.getLocFromIndex(comment.end);
          for (const found of forgingDirectives(comment.value, true)) {
            if (
              found.reading === "typeSafety" &&
              !namesForging(
                coveredLines(lines, start.line - 1, end.line - 1, found.reach)
              )
            ) {
              continue;
            }
            context.report({
              loc: { start, end },
              messageId:
                found.reading === "registryDisable"
                  ? "registryDisable"
                  : "assertionDisable",
            });
          }
        }
      },
      ImportDeclaration(node) {
        if (!checked || node.importKind === "type") return;
        for (const specifier of node.specifiers) {
          if (specifier.type === "ImportNamespaceSpecifier") {
            reachesModule(specifier, node.source.value);
            continue;
          }
          if (specifier.type !== "ImportSpecifier") continue;
          if (specifier.importKind === "type") continue;
          const imported = nameOf(specifier.imported);
          if (!mayName(imported)) {
            context.report({
              node: specifier,
              messageId: messageFor(imported),
              data: { name: imported },
            });
            continue;
          }
          // A ledger name, or a words writer, where it may stand is used only by a call: handed on
          // or stored, it is called where nothing reads it (PRG261).
          if (!heldToOneFile(imported)) continue;
          for (const variable of context.sourceCode.getDeclaredVariables(
            specifier
          )) {
            for (const reference of variable.references) {
              const { parent } = reference.identifier;
              if (
                parent.type === "CallExpression" &&
                parent.callee === reference.identifier
              ) {
                continue;
              }
              context.report({
                node: reference.identifier,
                messageId: messageFor(imported),
                data: { name: imported },
              });
            }
          }
        }
      },
      ExportNamedDeclaration(node) {
        if (!checked || node.exportKind === "type") return;
        for (const specifier of node.specifiers) {
          if (specifier.exportKind === "type") continue;
          const local = nameOf(specifier.local);
          // A ledger name, or a words writer, is passed on by no file, by any name, from its
          // module or from this one.
          if (heldToOneFile(local)) {
            context.report({
              node: specifier,
              messageId: messageFor(local),
              data: { name: local },
            });
            continue;
          }
          if (node.source !== null && !mayName(local)) {
            context.report({
              node: specifier,
              messageId: messageFor(local),
              data: { name: local },
            });
          }
        }
      },
      ExportAllDeclaration(node) {
        if (!checked || node.exportKind === "type") return;
        reachesModule(node, node.source.value);
      },
      ImportExpression(node) {
        if (!checked) return;
        const { source } = node;
        if (isStringLiteral(source)) {
          reachesModule(node, source.value);
        } else if (
          source.type === "TemplateLiteral" &&
          source.expressions.length === 0
        ) {
          reachesModule(node, source.quasis[0]?.value.cooked ?? "");
        }
      },
      TSImportEqualsDeclaration(node) {
        if (
          !checked ||
          node.importKind === "type" ||
          node.moduleReference.type !== "TSExternalModuleReference"
        ) {
          return;
        }
        reachesModule(node, node.moduleReference.expression.value);
      },
      Property(node) {
        if (!checked || startsWithAny(relative, measuredOwners)) return;
        const named =
          (!node.computed &&
            node.key.type === "Identifier" &&
            node.key.name === "measuredPrompts") ||
          (isStringLiteral(node.key) && node.key.value === "measuredPrompts");
        if (named) {
          context.report({ node, messageId: "measuredInShipping" });
        }
      },
      MemberExpression(node) {
        if (!checked || startsWithAny(relative, mintOwners)) return;
        const named =
          (!node.computed &&
            node.property.type === "Identifier" &&
            node.property.name === "mint") ||
          (node.computed &&
            node.property.type === "Literal" &&
            node.property.value === "mint");
        if (
          named &&
          node.object.type === "Identifier" &&
          node.object.name === "RegisteredText"
        ) {
          context.report({
            node,
            messageId: "mintOutsideRegistry",
            data: { name: "RegisteredText.mint" },
          });
        }
      },
    };
  },
});
