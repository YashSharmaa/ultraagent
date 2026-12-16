import { defineRule } from "@oxlint/plugins";

import type { ESTree } from "@oxlint/plugins";

import { isStringLiteral } from "../../shared/literals.ts";
import { modulesNamed, writtenModule } from "../modules.ts";
import { pendingNoteOwners } from "../owners.ts";
import { shippingFile } from "../written.ts";
import {
  resolverOf,
  returnedBy,
  SlotReader,
  unwrapped,
  worst,
} from "./no-written-trusted-slot.ts";
import type { Reading, Resolve } from "./no-written-trusted-slot.ts";

/** The fields of a turn's note input that take a note a builder made (`TurnContextInput`). */
const builtNoteFields: ReadonlySet<string> = new Set([
  "abilities",
  "openOffer",
  "writtenIn",
  "burst",
  "openTasks",
]);

/**
 * The fields of a turn's note input that take words a named source read, as slot text (decision
 * PRG162): the type refuses a string there, and this reads what each is handed, for a file that
 * passes `any`.
 */
const dataNoteFields: ReadonlySet<string> = new Set([
  "lastReplyCutAt",
  "earlierInThread",
  "saidQuietly",
  "answeredWithout",
  "answersQuestion",
  "crisisPause",
  "sentFirst",
  "callName",
  "objectionLine",
  "introToAsk",
  "helloAsk",
  "introAsked",
  "runningRoutines",
  "lastFileSent",
  "waitingRun",
]);

/** The calls that build a turn's note from those fields. */
const noteBuilders: ReadonlySet<string> = new Set([
  "buildTurnNote",
  "buildTurnContext",
]);

/** The calls that hand a turn's notes on to the framework, which name them `context`. */
const senders: ReadonlySet<string> = new Set(["send", "continue"]);

/**
 * The module that makes a pending note, as `modulesNamed` keys a file: an import's specifier is
 * resolved to the file it names before it is matched, so no spelling of it (a path from the file,
 * a sibling's `./registry/pending`, `.js`, `.ts`, a `.`, a tsconfig alias) is another module
 * (decision PRG168, the fourth cold check on batch 5, as the mint rule reads one, b1-mint).
 */
const pendingModule = "core/control-plane/registry/pending";

/** The one source of a pending note: the media pipeline's own words (PRG163). */
const pendingSources: ReadonlySet<string> = new Set(["pendingFromMedia"]);

/** Words: a letter or a digit, which punctuation and white space between values are not. */
const wordy = /[\p{L}\p{N}]/u;

function keyName(property: ESTree.ObjectPropertyKind) {
  if (property.type !== "Property" || property.computed) return undefined;
  if (property.key.type === "Identifier") return property.key.name;
  return isStringLiteral(property.key) ? property.key.value : undefined;
}

function calleeName(node: ESTree.CallExpression) {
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

/** Whether a name is used as the callee of a call, the one use a source is read in. */
function calledAt(identifier: ESTree.Node) {
  const { parent } = identifier;
  return parent?.type === "CallExpression" && parent.callee === identifier;
}

/** Whether a call builds a turn's note: its input is read field by field, apart (PRG165). */
function buildsNote(call: ESTree.CallExpression) {
  const name = calleeName(call);
  return name !== undefined && noteBuilders.has(name);
}

/** One field of a builder's input: its name where the rule can read it, its value, and its place. */
interface Field {
  readonly name: string | undefined;
  readonly value: ESTree.Node;
  readonly at: ESTree.Node;
}

/**
 * The fields a builder's input gives, as the rule reads them back (PRG165, the third cold check on
 * batch 5): an object written in the call, a const that holds one, each of two a condition or a
 * fallback picks, and every spread among them followed the same way. A parameter handed in whole is
 * its caller's, typed `TurnContextInput` where it was made, and gives none here. Anything else (a
 * call's result, a `let`, an import, a global, a getter or a method among the fields) cannot be
 * read back to its fields, and fails closed.
 */
function inputFields(
  reader: SlotReader,
  resolve: Resolve,
  node: ESTree.Node,
  following = new Set<ESTree.Node>()
): readonly Field[] | "unread" {
  const value = unwrapped(node);
  const both = (left: ESTree.Node, right: ESTree.Node) => {
    const one = inputFields(reader, resolve, left, following);
    const other = inputFields(reader, resolve, right, following);
    return one === "unread" || other === "unread"
      ? "unread"
      : [...one, ...other];
  };
  switch (value.type) {
    case "ObjectExpression": {
      const fields: Field[] = [];
      for (const property of value.properties) {
        if (property.type === "SpreadElement") {
          const spread = inputFields(
            reader,
            resolve,
            property.argument,
            following
          );
          if (spread === "unread") return "unread";
          fields.push(...spread);
          continue;
        }
        if (property.kind !== "init" || property.method) return "unread";
        fields.push({
          name: reader.keyOf(property),
          value: property.value,
          at: property,
        });
      }
      return fields;
    }
    case "ConditionalExpression":
      return both(value.consequent, value.alternate);
    case "LogicalExpression":
      return both(value.left, value.right);
    case "Identifier": {
      if (following.has(value)) return "unread";
      const defs = resolve(value)?.defs ?? [];
      const [definition] = defs;
      if (definition === undefined || defs.length !== 1) return "unread";
      if (definition.type === "Parameter") return [];
      const declarator = definition.node;
      const declaration = definition.parent;
      if (
        definition.type !== "Variable" ||
        declarator.type !== "VariableDeclarator" ||
        declarator.id.type !== "Identifier" ||
        declarator.init === null ||
        declaration?.type !== "VariableDeclaration" ||
        declaration.kind !== "const"
      ) {
        return "unread";
      }
      following.add(value);
      try {
        return inputFields(reader, resolve, declarator.init, following);
      } finally {
        following.delete(value);
      }
    }
    default:
      return "unread";
  }
}

/**
 * How deep a value sits from the field it fills: the field's own value or a const it names (`own`),
 * an argument a call on the way is handed (`argument`), or what a const named there holds (`held`).
 */
type Depth = "argument" | "held" | "own";

/**
 * Reads a turn note's fields and the context a turn is sent with for words written in code
 * (PRG160, PRG162, PRG165): each value as `SlotReader` reads a trusted slot's (through a const, a
 * condition, a fallback, a `+`, an array, a template's values and a method on words; a call's
 * result is data), with the words in what every call on the way is handed (a helper's, a source's
 * or a builder's argument, and what a function handed to it returns) read the same way, and a
 * field's own const followed to what it holds, so a helper's call one const away is read with its
 * arguments (the third cold check's roads). What a const named in a call's argument holds is read
 * for its own words alone, not its calls' (`held`), so a key or a flag handed to a read is not taken
 * for the note's words; and a comparison gives a boolean, never words. A call that builds a turn's
 * note is read apart, by its own input.
 */
class NoteReading {
  readonly #reader: SlotReader;
  readonly #resolve: Resolve;
  readonly #following = new Set<ESTree.Node>();

  constructor(reader: SlotReader, resolve: Resolve) {
    this.#reader = reader;
    this.#resolve = resolve;
  }

  /** What a value holds, at its depth from the field. */
  data(node: ESTree.Node, depth: Depth = "own"): Reading {
    const value = unwrapped(node);
    switch (value.type) {
      case "AwaitExpression":
        return this.data(value.argument, depth);
      case "CallExpression":
      case "NewExpression":
        if (value.type === "CallExpression" && buildsNote(value)) return "data";
        if (depth === "held") return this.#reader.slot(value);
        return worst([
          this.#reader.slot(value),
          ...value.arguments.map((argument) =>
            this.data(
              argument.type === "SpreadElement" ? argument.argument : argument,
              "argument"
            )
          ),
        ]);
      case "ArrowFunctionExpression":
      case "FunctionExpression":
        return depth === "held"
          ? "unread"
          : worst(returnedBy(value).map((each) => this.data(each, "argument")));
      case "ArrayExpression":
        return worst(
          value.elements.map((element) =>
            element === null
              ? "data"
              : this.data(
                  element.type === "SpreadElement" ? element.argument : element,
                  depth
                )
          )
        );
      case "ObjectExpression":
        return worst(
          value.properties.map((property) =>
            property.type === "SpreadElement"
              ? this.data(property.argument, depth)
              : property.kind !== "init" || property.method
                ? "unread"
                : this.data(property.value, depth)
          )
        );
      case "ConditionalExpression":
        return worst([
          this.data(value.consequent, depth),
          this.data(value.alternate, depth),
        ]);
      case "LogicalExpression":
        return worst([
          this.data(value.left, depth),
          this.data(value.right, depth),
        ]);
      case "BinaryExpression":
        // A `+` joins its parts; a comparison or a sum gives a boolean or a number, no words.
        return value.operator === "+"
          ? worst([this.data(value.left, depth), this.data(value.right, depth)])
          : "data";
      case "TemplateLiteral":
        return value.quasis.some((quasi) =>
          wordy.test(quasi.value.cooked ?? quasi.value.raw)
        )
          ? "words"
          : worst(value.expressions.map((part) => this.data(part, depth)));
      case "Identifier":
        return this.#named(value, depth);
      default:
        return this.#reader.slot(value);
    }
  }

  /**
   * What notes a value holds, read as a field's data is, and a `concat` of notes with every list it
   * adds, the list it is called on included, which a call's result alone would hide.
   */
  notes(node: ESTree.Node): Reading {
    const value = unwrapped(node);
    if (
      value.type === "CallExpression" &&
      value.callee.type === "MemberExpression" &&
      !value.callee.computed &&
      value.callee.property.type === "Identifier" &&
      value.callee.property.name === "concat"
    ) {
      return worst([
        this.notes(value.callee.object),
        ...value.arguments.map((argument) =>
          this.notes(
            argument.type === "SpreadElement" ? argument.argument : argument
          )
        ),
      ]);
    }
    if (value.type === "ArrayExpression") {
      return worst(
        value.elements.map((element) =>
          element === null
            ? "data"
            : this.notes(
                element.type === "SpreadElement" ? element.argument : element
              )
        )
      );
    }
    if (value.type === "ConditionalExpression") {
      return worst([this.notes(value.consequent), this.notes(value.alternate)]);
    }
    if (value.type === "LogicalExpression") {
      return worst([this.notes(value.left), this.notes(value.right)]);
    }
    return this.data(value);
  }

  /**
   * A const, followed once to what it holds: a field's own with what its calls are handed, one
   * named in a call's argument for its own words alone. Any other name reads as a slot's value.
   */
  #named(node: Extract<ESTree.Node, { type: "Identifier" }>, depth: Depth) {
    if (this.#following.has(node)) return "unread";
    const defs = this.#resolve(node)?.defs ?? [];
    const [definition] = defs;
    const declarator = definition?.node;
    if (
      definition?.type !== "Variable" ||
      defs.length !== 1 ||
      declarator?.type !== "VariableDeclarator" ||
      declarator.id.type !== "Identifier" ||
      declarator.init === null ||
      definition.parent?.type !== "VariableDeclaration" ||
      definition.parent.kind !== "const"
    ) {
      return this.#reader.slot(node);
    }
    this.#following.add(node);
    try {
      return this.data(declarator.init, depth === "own" ? "own" : "held");
    } finally {
      this.#following.delete(node);
    }
  }
}

/**
 * A turn's note written in code (registry batch 5, decisions PRG155, PRG160, PRG162, PRG163 and
 * PRG165): every note a turn is told is registered text from `config/prompts/note/`, or the media
 * pipeline's context as a pending note, which the types already demand; this is the backstop for a
 * file that passes `any`. It reads a builder's input field by field (`inputFields`: an object, a
 * const of one, a spread of either; an input it cannot read back fails closed), and fails on words
 * written into a note field of `buildTurnNote` or `buildTurnContext`, on words written into a data
 * field of theirs, and on words written into the `context` a turn is sent or continued with, each
 * read by `NoteReading` (as a trusted slot's value is, with what every call on the way is handed and
 * a field's own const followed, so `storedWords("...")` one const away, `x.map(() =>
 * slotFromStore("..."))` and `notKeptNote(prompts, "...")` are words too). A call that builds a
 * turn's note is read apart, by its own input. A pending note is made only by `pendingFromMedia`,
 * which may be imported only where
 * `pendingNoteOwners` lists the file (the media pipeline's own, a list that only shrinks), only
 * called, and only with data that file read or made: words written where it is called fail, and so
 * does what the rule cannot follow back (a `let`, an import, a global). The module is found by the
 * file each import names, however spelt, every import is read before any call, wherever it stands,
 * and the module reached whole (a namespace, an `import()`, a re-export) is refused, as is an
 * `import()` whose module is worked out as the code runs (PRG168).
 */
export const noWrittenTurnNoteRule = defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Ban a turn's note written in code, outside the prompt registry.",
    },
    messages: {
      writtenNote:
        "The turn note `{{field}}` is words written in code, which a model reads with no artifact. Fill it from the registry's `note/` seeds.",
      writtenData:
        "The turn note's data field `{{field}}` is given words written in code, which would reach a model as the data its seed frames. Give it slot text a named source made from what it read (PRG162).",
      unreadInput:
        "This input to a turn's note cannot be read back to its fields (a call's result, a let, an import, a getter, or a spread of one), so words written in code could reach a note field or a data field unseen. Write the input here, or hold it in a const, or hand in a parameter (PRG165).",
      writtenContext:
        "A turn's context holds words written in code, which a model reads with no artifact. Every note is registered text from the `note/` seeds.",
      foreignPending:
        "A pending note is made only where `pendingNoteOwners` lists the file, the media pipeline's own (PRG156, PRG163). Register the note in `config/prompts/note/` instead.",
      pendingReexport:
        "The pending note's source is imported where the media pipeline makes its words and never passed on, so the lint holds it to its owners.",
      pendingNotCalled:
        "{{name}} is used other than by a call here, so what it is given cannot be read. Call it with the words the pipeline made.",
      pendingNote:
        "{{name}} is called with words written in code, or with a value this rule cannot follow back to what this file read or made (a let, an import, a global): a pending note is the media pipeline's own words, never new ones (PRG163). Register the note instead.",
      unreadModule:
        "This import's module is worked out as the code runs, so the lint cannot tell whether it is the pending note's, which makes a turn's note of any words. Write the module's name (PRG168).",
    },
    schema: [],
  },
  createOnce(context) {
    let checked = false;
    let pendingAllowed = false;
    // Each pending source by the name this file calls it, an alias included.
    let local = new Map<string, string>();
    const resolve = resolverOf(() => context.sourceCode);
    const namesPending = (written: string) =>
      modulesNamed(context.filename, written, context.cwd).has(pendingModule);
    const reexported = (node: {
      readonly source: ESTree.StringLiteral | null;
    }) => checked && node.source !== null && namesPending(node.source.value);
    /** One import of the pending note's module: its source by the name it is called here. */
    const importsOf = (node: ESTree.ImportDeclaration) => {
      for (const specifier of node.specifiers) {
        if (specifier.type === "ImportNamespaceSpecifier") {
          context.report({ node: specifier, messageId: "foreignPending" });
          continue;
        }
        if (specifier.type !== "ImportSpecifier") continue;
        const name =
          specifier.imported.type === "Identifier"
            ? specifier.imported.name
            : specifier.imported.value;
        if (!pendingSources.has(name)) continue;
        if (!pendingAllowed) {
          context.report({ node: specifier, messageId: "foreignPending" });
          continue;
        }
        local.set(specifier.local.name, name);
        // Called, and only called: a source handed on or stored is called where nothing reads it.
        for (const variable of context.sourceCode.getDeclaredVariables(
          specifier
        )) {
          for (const reference of variable.references) {
            if (calledAt(reference.identifier)) continue;
            context.report({
              node: reference.identifier,
              messageId: "pendingNotCalled",
              data: { name },
            });
          }
        }
      }
    };

    return {
      before() {
        const file = shippingFile(context.filename, context.cwd);
        checked = file.ships;
        pendingAllowed = pendingNoteOwners.includes(file.relative);
        local = new Map();
      },
      // Every import first: one may stand below a call of what it imports, which is hoisted to it.
      Program(node) {
        if (!checked) return;
        for (const statement of node.body) {
          if (
            statement.type === "ImportDeclaration" &&
            namesPending(statement.source.value)
          ) {
            importsOf(statement);
          }
        }
      },
      ExportAllDeclaration(node) {
        if (reexported(node)) {
          context.report({ node, messageId: "pendingReexport" });
        }
      },
      ExportNamedDeclaration(node) {
        if (reexported(node)) {
          context.report({ node, messageId: "pendingReexport" });
        }
      },
      ImportExpression(node) {
        if (!checked) return;
        const written = writtenModule(node.source);
        if (written === undefined) {
          context.report({ node, messageId: "unreadModule" });
        } else if (namesPending(written)) {
          context.report({ node, messageId: "foreignPending" });
        }
      },
      TSImportEqualsDeclaration(node) {
        if (
          checked &&
          node.moduleReference.type === "TSExternalModuleReference" &&
          namesPending(node.moduleReference.expression.value)
        ) {
          context.report({ node, messageId: "foreignPending" });
        }
      },
      CallExpression(node) {
        if (!checked) return;
        // A call's result read as batch 5 read it, and what a method writes into one too (`wire`):
        // batch 3's reading of every argument here would read a comparison's literal as words
        // (the registry release, PRG210).
        const reader = new SlotReader(resolve, () => "unread", "wire");
        const reading = new NoteReading(reader, resolve);
        const source =
          node.callee.type === "Identifier"
            ? local.get(node.callee.name)
            : undefined;
        if (source !== undefined) {
          // Each call traced to what it is made from (PRG162, PRG163).
          const traced = new SlotReader(resolve, () => "unread", "traced");
          const handed = worst(
            node.arguments.map((argument) =>
              argument.type === "SpreadElement"
                ? "unread"
                : traced.slot(argument)
            )
          );
          if (handed !== "data") {
            context.report({
              node,
              messageId: "pendingNote",
              data: { name: source },
            });
          }
          return;
        }
        const name = calleeName(node);
        if (name !== undefined && noteBuilders.has(name)) {
          // `(prompts, input)`: the input read back to its fields, wherever this file holds them,
          // and an object written in any other place read as one too, as the rule always did.
          const fields: Field[] = [];
          for (const [index, argument] of node.arguments.entries()) {
            if (index !== 1 && argument.type !== "ObjectExpression") continue;
            const read =
              argument.type === "SpreadElement"
                ? "unread"
                : inputFields(reader, resolve, argument);
            if (read === "unread") {
              context.report({ node: argument, messageId: "unreadInput" });
              continue;
            }
            fields.push(...read);
          }
          for (const field of fields) {
            // A key the rule cannot read may be any field, so its value is read as each would be.
            const named = field.name ?? "(a computed key)";
            if (
              (field.name === undefined || builtNoteFields.has(field.name)) &&
              reading.notes(field.value) === "words"
            ) {
              context.report({
                node: field.at,
                messageId: "writtenNote",
                data: { field: named },
              });
              continue;
            }
            if (
              (field.name === undefined || dataNoteFields.has(field.name)) &&
              reading.data(field.value) === "words"
            ) {
              context.report({
                node: field.at,
                messageId: "writtenData",
                data: { field: named },
              });
            }
          }
          return;
        }
        if (name === undefined || !senders.has(name)) return;
        for (const argument of node.arguments) {
          if (argument.type !== "ObjectExpression") continue;
          for (const property of argument.properties) {
            if (
              property.type === "Property" &&
              keyName(property) === "context" &&
              reading.notes(property.value) === "words"
            ) {
              context.report({ node: property, messageId: "writtenContext" });
            }
          }
        }
      },
    };
  },
});
