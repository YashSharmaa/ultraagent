import type { Definition, ESTree, Scope, Variable } from "@oxlint/plugins";

import { isStringLiteral } from "../../shared/literals.ts";
import { returnedBy, unwrapped } from "./no-written-trusted-slot.ts";
import type { Resolve } from "./no-written-trusted-slot.ts";
import { memberKey, ReadUses } from "./read-uses.ts";

/**
 * Where a slot text source's words come from, as far as this file shows (decision PRG165, the third
 * cold check on batch 5). `read`: a named read of that source gave them (`slotSourceReads`), or its
 * own data module (`slotSourceData`). `none`: nothing with words in it (a number, `undefined`, a
 * string with no letter or digit, a comparison). `unread`: what the rule cannot read back to one of
 * those (a `let`, a global, a call or an import the lists do not name). `handed`: what a caller
 * hands a function, which would make slot text of any string that caller passes. `words`: words
 * written in the code. A value of several parts is the worst of them, so words beside a read are
 * words, and a source's words must be `read`: a positive proof, never the lack of a reason to refuse.
 */
export type Proof = "handed" | "none" | "read" | "unread" | "words";

const rank: Readonly<Record<Proof, number>> = {
  none: 0,
  read: 1,
  unread: 2,
  handed: 3,
  words: 4,
};

/** The worst of several proofs: one part written in code makes the whole value words. */
export function worstProof(proofs: Iterable<Proof>): Proof {
  let found: Proof = "none";
  for (const proof of proofs) {
    if (rank[proof] > rank[found]) found = proof;
  }
  return found;
}

/** Words: a letter or a digit, which punctuation and white space between values are not. */
const wordy = /[\p{L}\p{N}]/u;

/**
 * One source's named reads: by module, as `modulesNamed` keys a file, each read's export name or
 * the called path of members from it, with the arguments whose words it carries (none for a read).
 */
export type NamedReads = ReadonlyMap<
  string,
  ReadonlyMap<string, readonly number[]>
>;

export interface SourceReadsInput {
  /** The lint's own scope analysis, as `resolverOf` gives it for the file being read. */
  readonly resolve: Resolve;
  readonly reads: NamedReads;
  /** The modules, as an import writes them, whose exports are the source's own data. */
  readonly data: ReadonlySet<string>;
  /** Every repository module an import's specifier names, for this file (`modulesNamed`). */
  readonly modules: (written: string) => ReadonlySet<string>;
  /** Whether a call is one of this file's slot text sources, by the import its callee names. */
  readonly mints: (call: ESTree.CallExpression) => boolean;
  /** The variables a node declares, from the lint's own scope analysis. */
  readonly declared: (node: ESTree.Node) => readonly Variable[];
  /** The scope a function makes. */
  readonly scopeOf: (node: ESTree.Node) => Scope;
  /** Whether the file calls the global `eval` (`callsEval`), asked once a proof needs it. */
  readonly evaluates: () => boolean;
}

/** A default written beside a binding, `name = value`, in a parameter or a destructuring. */
function defaultOf(name: Definition["name"]) {
  const { parent } = name;
  return parent.type === "AssignmentPattern" && parent.left === name
    ? parent.right
    : undefined;
}

/** The node a value sits in, past any parentheses or type assertion around it. */
function holderOf(node: ESTree.Node) {
  let holder = node.parent;
  while (
    holder?.type === "ParenthesizedExpression" ||
    holder?.type === "TSAsExpression" ||
    holder?.type === "TSSatisfiesExpression" ||
    holder?.type === "TSNonNullExpression"
  ) {
    holder = holder.parent;
  }
  return holder;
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

/**
 * Reads a slot text source's argument back to where its words come from (PRG165): through a
 * `const` (its default included) and what a `for ... of` const walks, a property of a value, an
 * `await`, a condition and a fallback, a `+`, a template's values, an array or an object, a method
 * called on a value with what it is handed (a function by what it returns), a callback's parameter
 * as the value its method is called on and whatever else that method is handed, and a named read or
 * shaper, called by its import's name or a path of members from it. A parameter of any other
 * function is what its caller hands it. Each name is followed once per question, so a const that
 * names itself reads as unread rather than looping. On the way it keeps each named read it reaches
 * and each name whose value it read back to one, with the properties the words were read from it
 * by, so `unwritten` can prove that nothing wrote to them first (PRG168).
 */
export class SourceReads {
  readonly #input: SourceReadsInput;
  readonly #following = new Set<ESTree.Node>();
  /** Each call of a named read the words were read back to. */
  readonly #reads = new Set<ESTree.CallExpression>();
  /** Each name the words were read back through, with the parts of it they were read from. */
  readonly #paths = new Map<Variable, Set<string> | "whole">();

  constructor(input: SourceReadsInput) {
    this.#input = input;
  }

  /** Where a value's words come from. */
  of(node: ESTree.Node): Proof {
    return this.#of(node, undefined);
  }

  /**
   * Whether nothing in this file writes what the named reads gave, or hands it where it could be
   * written, so the words the source is called on are the store's or the control plane's as read
   * (decision PRG168, the fourth cold check on batch 5): asked once `of` has read every argument
   * back to a named read. A positive proof (`ReadUses`): each read's value, and every name the
   * words were read back through, is followed to every place it stands, and each must only read
   * it. A file that calls `eval` proves nothing.
   */
  unwritten(): boolean {
    if (this.#input.evaluates()) return false;
    const uses = new ReadUses({
      resolve: this.#input.resolve,
      mints: this.#input.mints,
      namedRead: (callee) => this.#namedRead(callee),
      declared: this.#input.declared,
      scopeOf: this.#input.scopeOf,
      paths: this.#paths,
    });
    // Each read first, so each callback on the way is known before a name returns from one.
    for (const read of this.#reads) {
      if (!uses.value(read)) return false;
    }
    for (const variable of this.#paths.keys()) {
      if (!uses.binding(variable)) return false;
    }
    return true;
  }

  /**
   * Where a value's words come from, `via` the property its holder reads of it (undefined for the
   * whole value), which a name keeps as the part of it the words were read from.
   */
  #of(node: ESTree.Node, via: string | undefined): Proof {
    const value = unwrapped(node);
    if (isStringLiteral(value))
      return wordy.test(value.value) ? "words" : "none";
    switch (value.type) {
      // A number, a boolean, `null`, a pattern or a big integer, and what `!`, `-`, `typeof` or
      // `++` gives: none holds words of the code's own.
      case "Literal":
      case "UnaryExpression":
      case "UpdateExpression":
        return "none";
      case "TemplateLiteral":
        return value.quasis.some((quasi) =>
          wordy.test(quasi.value.cooked ?? quasi.value.raw)
        )
          ? "words"
          : worstProof(value.expressions.map((part) => this.of(part)));
      case "Identifier":
        return this.#named(value, via);
      case "MemberExpression":
        return this.#of(value.object, memberKey(value));
      case "AwaitExpression":
        return this.of(value.argument);
      case "ConditionalExpression":
        return worstProof([
          this.of(value.consequent),
          this.of(value.alternate),
        ]);
      case "LogicalExpression":
        return worstProof([this.of(value.left), this.of(value.right)]);
      case "BinaryExpression":
        // A `+` joins its parts; a comparison or a sum gives a boolean or a number.
        return value.operator === "+"
          ? worstProof([this.of(value.left), this.of(value.right)])
          : "none";
      case "ArrayExpression":
        return worstProof(
          value.elements.map((element) =>
            element === null
              ? "none"
              : this.of(
                  element.type === "SpreadElement" ? element.argument : element
                )
          )
        );
      case "ObjectExpression":
        return worstProof(
          value.properties.map((property) =>
            property.type === "SpreadElement"
              ? this.of(property.argument)
              : property.kind !== "init" || property.method
                ? "unread"
                : this.of(property.value)
          )
        );
      case "CallExpression":
        return this.#called(value);
      default:
        return "unread";
    }
  }

  /**
   * What a name holds, followed once: an import, a parameter or a const, as it was bound. A name
   * read back to a named read is kept, with the property `via` its words were read from it by.
   */
  #named(
    node: Extract<ESTree.Node, { type: "Identifier" }>,
    via: string | undefined
  ): Proof {
    if (this.#following.has(node)) return "unread";
    const variable = this.#input.resolve(node);
    const defs = variable?.defs ?? [];
    // A global is a variable with no definition in the file, and `undefined` the one with no words.
    if (defs.length === 0) return node.name === "undefined" ? "none" : "unread";
    const [definition] = defs;
    if (definition === undefined || defs.length !== 1 || variable === undefined)
      return "unread";
    this.#following.add(node);
    try {
      const proof = this.#bound(definition);
      if (proof === "read") this.#kept(variable, via);
      return proof;
    } finally {
      this.#following.delete(node);
    }
  }

  /** A name read back to a named read, and the property its words were read from (every one). */
  #kept(variable: Variable, via: string | undefined) {
    const known = this.#paths.get(variable);
    if (via === undefined) {
      this.#paths.set(variable, "whole");
    } else if (known === undefined) {
      this.#paths.set(variable, new Set([via]));
    } else if (known !== "whole") {
      known.add(via);
    }
  }

  #bound(definition: Definition): Proof {
    switch (definition.type) {
      case "ImportBinding": {
        // The source's own data module (`slotSourceData`), as the import writes it. A named read
        // handed on as a value, and not called here, is not a read.
        const declaration = definition.parent;
        return declaration?.type === "ImportDeclaration" &&
          this.#input.data.has(declaration.source.value)
          ? "read"
          : "unread";
      }
      case "Parameter":
        return this.#parameter(definition);
      case "Variable":
        return this.#variable(definition);
      default:
        return "unread";
    }
  }

  /**
   * A parameter: of a callback written in place and handed to a method, the value that method is
   * called on and whatever else it is handed (`rows.map((row) => ...)`, a `.then` on a read, a
   * `reduce` with its start); of any other function, what its caller hands it.
   */
  #parameter(definition: Definition): Proof {
    const fn = definition.node;
    const fallback = defaultOf(definition.name);
    const holder = holderOf(fn);
    let given: Proof = "handed";
    if (
      (fn.type === "ArrowFunctionExpression" ||
        fn.type === "FunctionExpression") &&
      holder?.type === "CallExpression" &&
      holder.callee !== fn
    ) {
      const callee = unwrapped(holder.callee);
      if (callee.type === "MemberExpression") {
        given = worstProof([
          this.of(callee.object),
          ...holder.arguments.flatMap((argument) =>
            unwrapped(argument) === fn ? [] : [this.#handed(argument)]
          ),
        ]);
      }
    }
    return fallback === undefined
      ? given
      : worstProof([given, this.of(fallback)]);
  }

  /** A `const`'s value or what its loop walks, with its default; anything else is not read. */
  #variable(definition: Definition): Proof {
    const declarator = definition.node;
    const declaration = definition.parent;
    if (
      declarator.type !== "VariableDeclarator" ||
      declaration?.type !== "VariableDeclaration" ||
      declaration.kind !== "const"
    ) {
      return "unread";
    }
    const fallback = defaultOf(definition.name);
    const loop = declaration.parent;
    const given =
      declarator.init !== null
        ? this.of(declarator.init)
        : loop.type === "ForOfStatement" && loop.left === declaration
          ? this.of(loop.right)
          : "unread";
    return fallback === undefined
      ? given
      : worstProof([given, this.of(fallback)]);
  }

  /** What a call or a method is handed: a value, or a function by what it returns. */
  #handed(argument: ESTree.Argument): Proof {
    const value = unwrapped(
      argument.type === "SpreadElement" ? argument.argument : argument
    );
    return value.type === "ArrowFunctionExpression" ||
      value.type === "FunctionExpression"
      ? worstProof(returnedBy(value).map((each) => this.of(each)))
      : this.of(value);
  }

  /**
   * A call: a named read is the source's data whatever it is handed; a shaper, the words of the
   * arguments it carries; a method on a value, that value and what it is handed; a function written
   * in place and called there, what it returns. Any other call (a function of the file's own, an
   * import of another module's, a global) is not read, since its words are its own.
   */
  #called(call: ESTree.CallExpression): Proof {
    const callee = unwrapped(call.callee);
    const named = this.#namedRead(callee);
    if (named !== undefined) {
      if (named.length === 0) {
        this.#reads.add(call);
        return "read";
      }
      return worstProof(
        named.map((index) => {
          const argument = call.arguments[index];
          if (argument === undefined) return "none";
          return argument.type === "SpreadElement"
            ? "unread"
            : this.of(argument);
        })
      );
    }
    if (callee.type === "MemberExpression") {
      return worstProof([
        this.of(callee.object),
        ...call.arguments.map((argument) => this.#handed(argument)),
      ]);
    }
    if (
      callee.type === "ArrowFunctionExpression" ||
      callee.type === "FunctionExpression"
    ) {
      return worstProof(returnedBy(callee).map((each) => this.of(each)));
    }
    return "unread";
  }

  /**
   * The arguments a named read or shaper carries the words of, where the callee is an imported
   * name, or a path of members from one, that `slotSourceReads` lists for the module the import
   * names, however that module is spelt; undefined for any other callee.
   */
  #namedRead(callee: ESTree.Node): readonly number[] | undefined {
    const path: string[] = [];
    let root = callee;
    while (root.type === "MemberExpression") {
      if (root.computed || root.property.type !== "Identifier")
        return undefined;
      path.unshift(root.property.name);
      root = unwrapped(root.object);
    }
    if (root.type !== "Identifier") return undefined;
    const defs = this.#input.resolve(root)?.defs ?? [];
    const [definition] = defs;
    if (
      definition === undefined ||
      defs.length !== 1 ||
      definition.type !== "ImportBinding" ||
      definition.parent?.type !== "ImportDeclaration"
    ) {
      return undefined;
    }
    const exported = exportNameOf(definition);
    if (exported === undefined) return undefined;
    // A namespace's member is the export itself; a named or default import is the first step.
    const name = (exported === "*" ? path : [exported, ...path]).join(".");
    for (const key of this.#input.modules(definition.parent.source.value)) {
      const found = this.#input.reads.get(key)?.get(name);
      if (found !== undefined) return found;
    }
    return undefined;
  }
}
