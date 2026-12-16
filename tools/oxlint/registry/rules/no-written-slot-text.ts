import { defineRule } from "@oxlint/plugins";

import type { ESTree, Variable } from "@oxlint/plugins";

import { modulesNamed, writtenModule } from "../modules.ts";
import {
  slotSourceData,
  slotSourceOwners,
  slotSourceReads,
} from "../owners.ts";
import { shippingFile } from "../written.ts";
import { SourceReads, worstProof } from "./named-reads.ts";
import type { NamedReads, Proof } from "./named-reads.ts";
import { resolverOf, unwrapped } from "./no-written-trusted-slot.ts";
import { callsEval } from "./read-uses.ts";

/**
 * The module that makes slot text, as `modulesNamed` keys a file: an import's specifier is resolved
 * to the file it names before it is matched, so no spelling of it (a path from the file, a
 * sibling's `./registry/slot-text`, `.js`, `.ts`, a `.`, a tsconfig alias) is another module
 * (decision PRG168, the fourth cold check on batch 5, as the mint rule reads one, b1-mint).
 */
const slotTextModule = "core/control-plane/registry/slot-text";

/** Each source, by its exported name, with the files that may import it. */
const sources: ReadonlyMap<string, readonly string[]> = new Map(
  Object.entries(slotSourceOwners)
);

/** Each source by its exported name, with the modules whose exports are its data (PRG113, 162). */
const sourceData: ReadonlyMap<string, ReadonlySet<string>> = new Map(
  Object.entries(slotSourceData).map(([name, modules]) => [
    name,
    new Set(modules),
  ])
);

/** Each source, by its exported name, with the named reads it makes its words from (PRG165). */
const sourceReads: ReadonlyMap<string, NamedReads> = new Map(
  Object.entries(slotSourceReads).map(([name, modules]) => [
    name,
    new Map(
      Object.entries(modules).map(([module, reads]) => [
        module,
        new Map(Object.entries(reads)),
      ])
    ),
  ])
);

/** What a source's argument is, where it is not a named read's, as the rule reports it. */
const refusals: Readonly<
  Record<Exclude<Proof, "read">, "handedWords" | "unreadWords" | "writtenWords">
> = {
  words: "writtenWords",
  handed: "handedWords",
  unread: "unreadWords",
  none: "unreadWords",
};

/** Whether a name is used as the callee of a call, the one use a source is read in. */
function calledAt(identifier: ESTree.Node) {
  const { parent } = identifier;
  return parent?.type === "CallExpression" && parent.callee === identifier;
}

/**
 * Slot text (decision PRG101, registry batch 3) is the only thing a seed's trusted slot takes, and
 * each named data source makes it from what it read. The type stops a string literal, a template
 * literal and a const code changed; this stops the rest: a source imported where its data is not
 * read (`slotSourceOwners`, a list that only shrinks), the whole module taken as a namespace, by an
 * `import()` or passed on by a re-export, which would name every source at once, a source used
 * other than by a call (handed on, stored, `.call`ed), and a source called with words written in
 * the code itself (decisions PRG113 and PRG162). The module is found by the file each import names,
 * however spelt, and every import is read before any call, wherever it stands (PRG168); an
 * `import()` whose module is worked out as the code runs fails closed. What a source is called with
 * must be read back, by a positive proof, to a named read of that source (`slotSourceReads`) or the
 * source's own data module (`slotSourceData`), where the source is called (decision PRG165, the
 * third cold check on batch 5): through a const, a property, an `await`, a condition, a `??`, a
 * `+`, a template, an array, a method on a value with what it is handed, a callback's parameter as
 * the value its method is called on, and a shaper the list names (`named-reads.ts`). Words are
 * refused; so is what a caller hands a function (a parameter of one that is not a callback written
 * in place on a value), since such a function would make slot text of any string, so no helper that
 * wraps a string can exist; and so is anything else, which fails closed: a `let`, a global, a call
 * or an import the lists do not name, and a value with no read in it. And what the read gave must
 * be proved unwritten (`read-uses.ts`, PRG168): nothing in the file writes to it, a name for it or
 * a part of it the words are read from, or hands it to a call that could (a copy goes there
 * instead), so no words written in code are put into it before they are made slot text. A named
 * read's body is its own: what it returns is its store's or the control plane's data.
 */
export const noWrittenSlotTextRule = defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Ban slot text made outside its named data sources, or from words written in code.",
    },
    messages: {
      foreignSource:
        "{{name}} makes a trusted slot's words from {{source}}'s data, and this file is not where that data is read. Add the file to slotSourceOwners by a recorded decision, or fill the slot from its own source.",
      namespaceImport:
        "Import each slot text source by name, so the lint can hold each to where its data is read.",
      reexport:
        "A slot text source is imported where its data is read and never passed on, so the lint holds each to its owners.",
      notCalled:
        "{{name}} is used other than by a call here, so what it is given cannot be read. Call it with the data its source reads.",
      writtenWords:
        "{{name}} is called with words written in code: a trusted slot's words come from the data its source reads, never from code.",
      handedWords:
        "{{name}} is called on what a caller hands this function, so the function would make slot text of any string it is handed: a helper that wraps a string. Call it where the named read is made, on what that read gave (PRG165).",
      unreadWords:
        "{{name}} is called with a value this rule cannot read back to a named read of its source (slotSourceReads) or its source's data module (slotSourceData): a let, a global, a call or an import the lists do not name, or a value with no read in it. Call it on what a named read gave, where that read is made (PRG165).",
      changedWords:
        "{{name}} is called on what a named read gave, and this file writes to that value, a name for it or a part of it the words are read from (an assignment, an update, `push`, `splice`, `Object.assign`, a method not on the reading list), or hands it to a call that could, so words written in code could reach the slot as the read's. Only read it, and hand any other call a copy (`structuredClone`) (PRG168).",
      unreadModule:
        "This import's module is worked out as the code runs, so the lint cannot tell whether it is the slot text module, which would name every source at once. Write the module's name (PRG168).",
    },
    schema: [],
  },
  createOnce(context) {
    let relative = "";
    let checked = false;
    // Each source by the name this file calls it, an alias included, and the names it is imported
    // by, whose calls keep a copy of what they are handed.
    let local = new Map<string, string>();
    let imported = new Set<Variable>();
    let evaluates: boolean | undefined;
    const resolve = resolverOf(() => context.sourceCode);
    const namesSlotText = (written: string) =>
      modulesNamed(context.filename, written, context.cwd).has(slotTextModule);
    const reexported = (node: {
      readonly source: ESTree.StringLiteral | null;
    }) => checked && node.source !== null && namesSlotText(node.source.value);
    const mints = (call: ESTree.CallExpression) => {
      const callee = unwrapped(call.callee);
      const variable = resolve(callee);
      return variable !== undefined && imported.has(variable);
    };
    /** One import of the slot text module: each source by the name it is called here. */
    const importsOf = (node: ESTree.ImportDeclaration) => {
      for (const specifier of node.specifiers) {
        if (specifier.type === "ImportNamespaceSpecifier") {
          context.report({ node: specifier, messageId: "namespaceImport" });
          continue;
        }
        if (specifier.type !== "ImportSpecifier") continue;
        const name =
          specifier.imported.type === "Identifier"
            ? specifier.imported.name
            : specifier.imported.value;
        if (!sources.has(name)) continue;
        local.set(specifier.local.name, name);
        const variables = context.sourceCode.getDeclaredVariables(specifier);
        for (const variable of variables) imported.add(variable);
        const owners = sources.get(name) ?? [];
        if (!owners.includes(relative)) {
          context.report({
            node: specifier,
            messageId: "foreignSource",
            data: { name, source: name.replace(/^slotFrom/u, "") },
          });
          continue;
        }
        // Called, and only called: a source handed on or stored is called where nothing reads it.
        for (const variable of variables) {
          for (const reference of variable.references) {
            if (calledAt(reference.identifier)) continue;
            context.report({
              node: reference.identifier,
              messageId: "notCalled",
              data: { name },
            });
          }
        }
      }
    };
    return {
      before() {
        const file = shippingFile(context.filename, context.cwd);
        relative = file.relative;
        checked =
          file.ships && !relative.startsWith("core/control-plane/registry/");
        local = new Map();
        imported = new Set();
        evaluates = undefined;
      },
      // Every import first: one may stand below a call of what it imports, which is hoisted to it.
      Program(node) {
        if (!checked) return;
        for (const statement of node.body) {
          if (
            statement.type === "ImportDeclaration" &&
            namesSlotText(statement.source.value)
          ) {
            importsOf(statement);
          }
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
        } else if (namesSlotText(written)) {
          context.report({ node, messageId: "namespaceImport" });
        }
      },
      TSImportEqualsDeclaration(node) {
        if (
          checked &&
          node.moduleReference.type === "TSExternalModuleReference" &&
          namesSlotText(node.moduleReference.expression.value)
        ) {
          context.report({ node, messageId: "namespaceImport" });
        }
      },
      CallExpression(node) {
        if (!checked) return;
        const { callee } = node;
        if (callee.type !== "Identifier") return;
        const name = local.get(callee.name);
        if (name === undefined) return;
        // Each argument read back to where its words come from: a named read of this source, or
        // its own data module, and nothing else (PRG165).
        const reads = new SourceReads({
          resolve,
          reads: sourceReads.get(name) ?? new Map(),
          data: sourceData.get(name) ?? new Set(),
          modules: (written) =>
            modulesNamed(context.filename, written, context.cwd),
          mints,
          declared: (declaring) =>
            context.sourceCode.getDeclaredVariables(declaring),
          scopeOf: (fn) => context.sourceCode.getScope(fn),
          evaluates: () =>
            (evaluates ??= callsEval(
              context.sourceCode.text,
              context.sourceCode.scopeManager.scopes
            )),
        });
        // The worst of what it is handed: words, then a caller's, then what cannot be read.
        const reading = worstProof(
          node.arguments.map((argument) =>
            argument.type === "SpreadElement" ? "unread" : reads.of(argument)
          )
        );
        // A named read's words, and nothing in the file writes to them first (PRG168).
        if (reading === "read") {
          if (reads.unwritten()) return;
          context.report({ node, messageId: "changedWords", data: { name } });
          return;
        }
        context.report({
          node,
          messageId: refusals[reading],
          data: { name },
        });
      },
    };
  },
});
