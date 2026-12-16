import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { defineRule } from "@oxlint/plugins";
import { z } from "zod";

import type { Definition, ESTree, Scope, Variable } from "@oxlint/plugins";

import { isStringLiteral } from "../../shared/literals.ts";
import { shippingFile } from "../written.ts";

/** The seeds' folder, beside this plugin in the repository, whatever folder the lint runs from. */
const seedsFolder = fileURLToPath(
  new URL("../../../../config/prompts/", import.meta.url)
);

/** Every `.md` under a folder, by its path. */
function seedFiles(folder: string): readonly string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const found = path.join(folder, entry.name);
    if (entry.isDirectory()) return seedFiles(found);
    return entry.name.endsWith(".md") ? [found] : [];
  });
}

/**
 * A seed's front matter as far as this rule reads it: its id, and each slot's spec, of which a
 * trusted one is an object with `trusted` in it, and a framed one the word `framed`.
 */
const frontSchema = z.object({
  id: z.string(),
  slots: z.record(z.string(), z.unknown()).default({}),
});
const trustedSpecSchema = z.object({ trusted: z.object({}).loose() });

/** A slot that takes what a port read off its request (PRG214): a language's code, or a value. */
const portReadSpecSchema = z.union([
  z.literal("language"),
  z.object({ "port-read": z.object({}).loose() }),
]);

/**
 * A seed's id, its trusted slots and its framed ones, from the JSON between its first two `---`
 * lines. A framed slot takes words code read and places them as it hands them, so words written in
 * code there would reach the model as the seed's just the same (PRG160); so does a slot that takes
 * what a port read (`language`, `port-read`, PRG214), read with the framed ones, by its seed's id.
 */
function trustedSlotsOf(text: string) {
  const match = /^---\n([\s\S]*?)\n---\n/u.exec(text);
  const front = frontSchema.safeParse(
    match?.[1] === undefined ? undefined : JSON.parse(match[1])
  );
  if (!front.success) return undefined;
  const slots = Object.entries(front.data.slots);
  return {
    id: front.data.id,
    trusted: slots.flatMap(([name, spec]) =>
      trustedSpecSchema.safeParse(spec).success ? [name] : []
    ),
    framed: slots.flatMap(([name, spec]) =>
      spec === "framed" || portReadSpecSchema.safeParse(spec).success
        ? [name]
        : []
    ),
  };
}

interface TrustedSlots {
  /** Each seed's trusted and framed slots, by its id. */
  readonly byId: ReadonlyMap<string, ReadonlySet<string>>;
  /**
   * Every slot name that is trusted in any seed, for a call whose id this file does not show. A
   * framed name is read only where the ids are known: elsewhere the same name is often a seed's
   * enum, which takes code's own words by design.
   */
  readonly anywhere: ReadonlySet<string>;
}

let read: TrustedSlots | undefined;

/** The seeds' trusted and framed slots, read once per process from the seed files themselves. */
function trustedSlots(): TrustedSlots {
  if (read) return read;
  const byId = new Map<string, ReadonlySet<string>>();
  const anywhere = new Set<string>();
  for (const file of seedFiles(seedsFolder)) {
    const seed = trustedSlotsOf(readFileSync(file, "utf8"));
    if (seed === undefined) continue;
    const named = [...seed.trusted, ...seed.framed];
    if (named.length === 0) continue;
    byId.set(seed.id, new Set(named));
    for (const name of seed.trusted) anywhere.add(name);
  }
  read = { byId, anywhere };
  return read;
}

/** The trusted and framed slots of every seed a call can name. */
function slotsOfIds(slots: TrustedSlots, ids: readonly string[]) {
  const named = new Set<string>();
  for (const id of ids) {
    for (const name of slots.byId.get(id) ?? []) named.add(name);
  }
  return named;
}

/** A value with any `as`, `satisfies`, `!`, `?.` or parentheses taken off, which change no word. */
export function unwrapped(node: ESTree.Node): ESTree.Node {
  if (
    node.type === "TSAsExpression" ||
    node.type === "TSSatisfiesExpression" ||
    node.type === "TSNonNullExpression" ||
    node.type === "TSTypeAssertion" ||
    node.type === "ParenthesizedExpression" ||
    node.type === "ChainExpression"
  ) {
    return unwrapped(node.expression);
  }
  return node;
}

/** An array's index written as a number, `words[0]`. */
const indexSchema = z.number().int().nonnegative();

/** Words: a letter or a digit, which punctuation and white space between values are not. */
const wordy = /[\p{L}\p{N}]/u;

/**
 * What a value in a trusted slot is, as far as this file shows (decisions PRG96 and PRG99): words
 * written in the code, data the code read (a parameter, a property of one, a call's result), or
 * neither that the rule can tell, which fails closed. Words outrank the rest, and what cannot be
 * read outranks data, so a value made of several parts is the worst of them.
 */
export type Reading = "data" | "unread" | "words";

const rank: Readonly<Record<Reading, number>> = {
  data: 0,
  unread: 1,
  words: 2,
};

/** The worst of several readings: one part written in code makes the whole value words. */
export function worst(readings: Iterable<Reading>): Reading {
  let found: Reading = "data";
  for (const reading of readings) {
    if (rank[reading] > rank[found]) found = reading;
  }
  return found;
}

function keyName(property: ESTree.ObjectPropertyKind) {
  if (property.type !== "Property" || property.computed) return undefined;
  if (property.key.type === "Identifier") return property.key.name;
  return isStringLiteral(property.key) ? property.key.value : undefined;
}

/** The variable a name in this file stands for, from the lint's own scope analysis. */
export type Resolve = (node: ESTree.Node) => Variable | undefined;

/**
 * How a name another module exports reads, by the module it is imported from: a reader that is not
 * told reads every import as unread, which fails closed (PRG99). Slot text from the control plane
 * or the workspace layout is that module's own data, imported where it is filled (PRG113, PRG162).
 */
export type ReadImport = (from: string) => "data" | "unread";

/**
 * How a call's result reads (PRG113, PRG162). `result`: data, unless words written here show in
 * what it is made from, its receiver, its arguments or a function written in place (the
 * trusted-slot lint over every file that ships, PRG99; registry batch 3's reading, which the
 * registry release takes with batch 5, PRG164). `traced`: the worst of what it is made from, so a
 * method on a value the rule cannot read is itself unread (the pending note's source, PRG163; a
 * slot text source's argument is read by a positive proof of its own, `named-reads.ts`, PRG165, and
 * the turn note's fields by `no-written-turn-note`'s own reading, which follows a field's const and
 * every call's arguments on its path). `wire`: batch 6's reading for the words an adapter, a port
 * or the composition puts on a vendor's wire (`no-written-adapter-words`, PRG202): a call's result
 * is data unless it is a method on words written here or one that writes what it is handed into its
 * result (`heldArguments`), and a function handed to a method is a frame, data, so the registry's
 * own `registeredWords(words.text("<id>"))` reads as what it is, the registry's words. Each rule
 * keeps the reading its rows hold it to (the registry release, PRG210). None reads a named
 * function's body: its result is data, as its caller's arguments let it be.
 */
export type CallReading = "result" | "traced" | "wire";

/**
 * The lint's own scope analysis, as a name in the file being read resolves in it: the file's source
 * is asked for at each name, since a rule made once is handed each file in turn.
 */
export function resolverOf(
  sourceOf: () => { getScope(node: ESTree.Node): Scope }
): Resolve {
  return (node) => {
    if (node.type !== "Identifier") return undefined;
    for (
      let scope: Scope | null = sourceOf().getScope(node);
      scope !== null;
      scope = scope.upper
    ) {
      const found = scope.set.get(node.name);
      if (found !== undefined) return found;
    }
    return undefined;
  };
}

/**
 * The values each `return` in a statement gives, through every statement that can hold one (a
 * block, a branch, a loop, a label, a `switch`, a `try`). A `return` stands only as a statement,
 * never inside an expression, and one in a function written within is that function's own, so
 * this reads every value a function's own body returns and no other.
 */
function returnsIn(
  statement: ESTree.Directive | ESTree.Statement
): readonly ESTree.Node[] {
  switch (statement.type) {
    case "ReturnStatement":
      return statement.argument === null ? [] : [statement.argument];
    case "BlockStatement":
      return statement.body.flatMap((each) => returnsIn(each));
    case "IfStatement":
      return [
        ...returnsIn(statement.consequent),
        ...(statement.alternate === null ? [] : returnsIn(statement.alternate)),
      ];
    case "DoWhileStatement":
    case "ForInStatement":
    case "ForOfStatement":
    case "ForStatement":
    case "LabeledStatement":
    case "WhileStatement":
    case "WithStatement":
      return returnsIn(statement.body);
    case "SwitchStatement":
      return statement.cases.flatMap((each) =>
        each.consequent.flatMap((inner) => returnsIn(inner))
      );
    case "TryStatement":
      return [
        ...returnsIn(statement.block),
        ...(statement.handler === null
          ? []
          : returnsIn(statement.handler.body)),
        ...(statement.finalizer === null ? [] : returnsIn(statement.finalizer)),
      ];
    default:
      return [];
  }
}

/** The values a function written in place returns: its body's expression, or each `return`'s. */
export function returnedBy(
  fn: ESTree.ArrowFunctionExpression | ESTree.Function
): readonly ESTree.Node[] {
  const { body } = fn;
  if (body === null) return [];
  if (body.type !== "BlockStatement") return [body];
  return body.body.flatMap((statement) => returnsIn(statement));
}

/** The module an import binding names, as its declaration writes it. */
function importedFrom(definition: Definition) {
  const declaration = definition.parent;
  return definition.type === "ImportBinding" &&
    declaration?.type === "ImportDeclaration"
    ? declaration.source.value
    : undefined;
}

/**
 * The arguments a method writes into what it hands back, by the method's name (batch 6's second
 * cold check, decision PRG202): every one of `concat`'s, a join's separator, a replacement and a
 * pad's fill. Any other argument (an index, a pattern, a length) is no word of the result's.
 */
function heldArguments(
  method: string | undefined,
  given: readonly ESTree.Argument[]
): readonly ESTree.Argument[] {
  switch (method) {
    case "concat":
      return given;
    case "join":
      return given.slice(0, 1);
    case "padEnd":
    case "padStart":
    case "replace":
    case "replaceAll":
      return given.slice(1, 2);
    default:
      return [];
  }
}

/** How a binding came to be, as the rule follows it to what it holds in the same file. */
type Bound =
  | { readonly kind: "data" }
  | { readonly kind: "unread" }
  | {
      readonly kind: "held";
      /**
       * What the binding was given: a const's initial value, or what a loop walks over. Undefined
       * for a parameter, which its caller gives and is data, beside a default of its own.
       */
      readonly value: ESTree.Node | undefined;
      /** A default the binding takes when what it was given has none (`{ line = "..." }`). */
      readonly fallback: ESTree.Node | undefined;
      /** Whether the binding is one value of `value`, not the whole (a loop, a destructuring). */
      readonly part: boolean;
    };

/** A default written beside a binding, `name = value`, in a parameter or a destructuring. */
function defaultOf(name: Definition["name"]) {
  const { parent } = name;
  return parent.type === "AssignmentPattern" && parent.left === name
    ? parent.right
    : undefined;
}

/**
 * Where a name in this file comes from (PRG99): a parameter or a caught error is data; a `const`
 * holds its initial value, and a `const` a `for ... of` loop binds holds one value of what it walks;
 * a `let`, a `var`, an import, a function, a class, a global and a name with no declaration here
 * cannot be read, and fail closed. `undefined` holds nothing.
 */
function boundOf(variable: Variable | undefined, name: string): Bound {
  // A global is a variable with no definition in the file, and `undefined` the one that holds no
  // words.
  if (variable === undefined || variable.defs.length === 0) {
    return name === "undefined" ? { kind: "data" } : { kind: "unread" };
  }
  const [definition] = variable.defs;
  if (definition === undefined || variable.defs.length !== 1) {
    return { kind: "unread" };
  }
  const fallback = defaultOf(definition.name);
  if (definition.type === "Parameter" || definition.type === "CatchClause") {
    return fallback === undefined
      ? { kind: "data" }
      : { kind: "held", value: undefined, fallback, part: true };
  }
  if (definition.type !== "Variable") return { kind: "unread" };
  const declarator = definition.node;
  const declaration = definition.parent;
  if (
    declarator.type !== "VariableDeclarator" ||
    declaration?.type !== "VariableDeclaration" ||
    declaration.kind !== "const"
  ) {
    return { kind: "unread" };
  }
  const part = declarator.id.type !== "Identifier";
  if (declarator.init !== null) {
    return { kind: "held", value: declarator.init, fallback, part };
  }
  const loop = declaration.parent;
  if (loop.type === "ForOfStatement" && loop.left === declaration) {
    return { kind: "held", value: loop.right, fallback, part: true };
  }
  return { kind: "unread" };
}

/**
 * Reads values and slot values back through this file's consts (decision PRG99). Each node is
 * followed once per question asked of it, so a const that names itself reads as unread rather than
 * looping.
 */
export class SlotReader {
  readonly #resolve: Resolve;
  readonly #readImport: ReadImport;
  readonly #calls: CallReading;
  readonly #following = new Set<ESTree.Node>();

  constructor(
    resolve: Resolve,
    readImport: ReadImport = () => "unread",
    calls: CallReading = "result"
  ) {
    this.#resolve = resolve;
    this.#readImport = readImport;
    this.#calls = calls;
  }

  /** How a name reads where it is bound: an import as the caller says, the rest as `boundOf`. */
  #bound(node: ESTree.Node): Bound {
    const variable = this.#resolve(node);
    const [definition] = variable?.defs ?? [];
    const from =
      definition === undefined || variable?.defs.length !== 1
        ? undefined
        : importedFrom(definition);
    if (from !== undefined) return { kind: this.#readImport(from) };
    return boundOf(variable, node.type === "Identifier" ? node.name : "");
  }

  /**
   * The object or array literal a value stands for in this file, through consts and paths: what
   * `local-registry/no-written-adapter-words` reads a message's parts from (PRG200).
   */
  holder(node: ESTree.Node): ESTree.Node | undefined {
    return this.#written(node);
  }

  /** What a name holds, followed once: the node it was given, or how it reads if not a const. */
  #follow<T>(node: ESTree.Node, readBound: (bound: Bound) => T, looped: T): T {
    if (this.#following.has(node)) return looped;
    this.#following.add(node);
    try {
      return readBound(this.#bound(node));
    } finally {
      this.#following.delete(node);
    }
  }

  /** How what a function written in place returns reads: the worst of each value it returns. */
  #returned(fn: ESTree.ArrowFunctionExpression | ESTree.Function): Reading {
    return worst(returnedBy(fn).map((each) => this.slot(each)));
  }

  /**
   * How what a call or a constructor is handed reads (PRG113): an argument as any value
   * (`x.concat("...")`, `x.replace(/a/u, "...")`, `String("...")`), and a function handed to it by
   * what it returns (`x.map(() => "...")`).
   */
  #handed(argument: ESTree.Argument): Reading {
    const value = unwrapped(
      argument.type === "SpreadElement" ? argument.argument : argument
    );
    return value.type === "ArrowFunctionExpression" ||
      value.type === "FunctionExpression"
      ? this.#returned(value)
      : this.slot(value);
  }

  /**
   * How a result made from these parts reads (`CallReading`): words wherever words written here
   * show in a part; otherwise data, or with the calls traced, the worst of the parts.
   */
  #result(parts: readonly Reading[]): Reading {
    const reading = worst(parts);
    return reading === "words" || this.#calls === "traced" ? reading : "data";
  }

  /**
   * What a call returns, as far as this file shows (PRG113, PRG164): made from its receiver where
   * it is a method, what it is handed, and what a function written in place and called there returns
   * (`(() => "...")()`). A named function's body is not read.
   */
  #called(node: ESTree.CallExpression): Reading {
    const callee = unwrapped(node.callee);
    if (this.#calls === "wire") return this.#onTheWire(node);
    const parts = node.arguments.map((argument) => this.#handed(argument));
    if (callee.type === "MemberExpression")
      parts.push(this.slot(callee.object));
    if (
      callee.type === "ArrowFunctionExpression" ||
      callee.type === "FunctionExpression"
    ) {
      parts.push(this.#returned(callee));
    }
    // And what a method writes into its result, read in full (batch 6's PRG202): an argument this
    // rule cannot follow back makes the result unread, which batch 3's reading leaves as data. The
    // stricter of the two holds (the registry release, PRG210).
    return this.#calls === "result"
      ? worst([this.#result(parts), this.#onTheWire(node)])
      : this.#result(parts);
  }

  /** A computed key's text, where the rule can read one. */
  keyOf(property: ESTree.ObjectPropertyKind): string | undefined {
    if (property.type !== "Property") return undefined;
    if (!property.computed) return keyName(property);
    return this.stringOf(property.key);
  }

  stringOf(node: ESTree.Node): string | undefined {
    const value = unwrapped(node);
    if (isStringLiteral(value)) return value.value;
    if (value.type === "TemplateLiteral" && value.expressions.length === 0) {
      const [quasi] = value.quasis;
      return quasi?.value.cooked ?? quasi?.value.raw;
    }
    if (value.type !== "Identifier") return undefined;
    return this.#follow(
      value,
      (bound) =>
        bound.kind === "held" &&
        bound.value !== undefined &&
        !bound.part &&
        bound.fallback === undefined
          ? this.stringOf(bound.value)
          : undefined,
      undefined
    );
  }

  /**
   * Every artifact id a call's first argument can be, where this file shows them all (PRG160): a
   * string, either of two a condition or a fallback picks, and a const that holds one of those.
   * Undefined where any of them cannot be read.
   */
  idsOf(node: ESTree.Node): readonly string[] | undefined {
    const value = unwrapped(node);
    const one = this.stringOf(value);
    if (one !== undefined) return [one];
    if (value.type === "ConditionalExpression") {
      return this.#bothIds(value.consequent, value.alternate);
    }
    if (value.type === "LogicalExpression") {
      return this.#bothIds(value.left, value.right);
    }
    if (value.type !== "Identifier") return undefined;
    return this.#follow(
      value,
      (bound) =>
        bound.kind === "held" &&
        bound.value !== undefined &&
        !bound.part &&
        bound.fallback === undefined
          ? this.idsOf(bound.value)
          : undefined,
      undefined
    );
  }

  #bothIds(left: ESTree.Node, right: ESTree.Node) {
    const one = this.idsOf(left);
    const other = this.idsOf(right);
    return one === undefined || other === undefined
      ? undefined
      : [...one, ...other];
  }

  /** The node a property path names in an object or an array written in this file, if it can. */
  #member(node: ESTree.MemberExpression): ESTree.Node | undefined {
    const holder = this.#written(node.object);
    if (holder === undefined) return undefined;
    const key = node.computed
      ? (this.stringOf(node.property) ??
        (node.property.type === "Literal" &&
        indexSchema.safeParse(node.property.value).success
          ? String(node.property.value)
          : undefined))
      : node.property.type === "Identifier"
        ? node.property.name
        : undefined;
    if (key === undefined) return undefined;
    if (holder.type === "ArrayExpression") {
      const element = holder.elements[Number(key)];
      return element === null || element?.type === "SpreadElement"
        ? undefined
        : element;
    }
    if (holder.type !== "ObjectExpression") return undefined;
    // Only an object with no spread and no computed key the rule cannot read names its keys.
    let found: ESTree.Node | undefined;
    for (const property of holder.properties) {
      if (property.type === "SpreadElement") return undefined;
      const name = this.keyOf(property);
      if (name === undefined) return undefined;
      if (name === key && property.kind === "init" && !property.method) {
        found = property.value;
      }
    }
    return found;
  }

  /** An object or an array literal a node stands for in this file, through consts and paths. */
  #written(node: ESTree.Node): ESTree.Node | undefined {
    const value = unwrapped(node);
    if (value.type === "ObjectExpression" || value.type === "ArrayExpression") {
      return value;
    }
    if (value.type === "MemberExpression") {
      const named = this.#member(value);
      return named === undefined ? undefined : this.#written(named);
    }
    if (value.type !== "Identifier") return undefined;
    return this.#follow(
      value,
      (bound) =>
        bound.kind === "held" &&
        bound.value !== undefined &&
        !bound.part &&
        bound.fallback === undefined
          ? this.#written(bound.value)
          : undefined,
      undefined
    );
  }

  /**
   * What a slot's value is (PRG96, PRG99): a string literal or a template's own text with a letter
   * or a digit in it is words, followed through a const, a condition, a fallback, a `+`, an array, a
   * template's values, a method called on it (`"...".concat(x)`), what a call is handed and so
   * writes into its result (`x.concat("...")`, a join's separator, a replacement, a pad's fill,
   * PRG202, read as every argument of a call is, PRG113) and a path into an object written here. A
   * parameter, a property of one and a call's result are data (a call's as `CallReading` says). A
   * `let`, an import, a global, a function and anything else the rule cannot follow back are
   * unread.
   */
  slot(node: ESTree.Node): Reading {
    const value = unwrapped(node);
    if (isStringLiteral(value))
      return wordy.test(value.value) ? "words" : "data";
    switch (value.type) {
      case "Literal":
      case "UnaryExpression":
      case "UpdateExpression":
      case "ImportExpression":
        return "data";
      case "NewExpression":
        // What a constructor is handed, where calls are traced; otherwise data, as before (PRG99).
        return this.#calls === "traced"
          ? worst(value.arguments.map((argument) => this.#handed(argument)))
          : "data";
      case "TemplateLiteral":
        return value.quasis.some((quasi) =>
          wordy.test(quasi.value.cooked ?? quasi.value.raw)
        )
          ? "words"
          : worst(value.expressions.map((part) => this.slot(part)));
      case "TaggedTemplateExpression":
        return this.#result([this.slot(value.quasi)]);
      case "ConditionalExpression":
        return worst([this.slot(value.consequent), this.slot(value.alternate)]);
      case "LogicalExpression":
      case "BinaryExpression":
        return worst([this.slot(value.left), this.slot(value.right)]);
      case "AssignmentExpression":
        return this.slot(value.right);
      case "AwaitExpression":
        return this.slot(value.argument);
      case "SequenceExpression": {
        const last = value.expressions.at(-1);
        return last === undefined ? "data" : this.slot(last);
      }
      case "ArrayExpression":
        return worst(
          value.elements.map((element) =>
            element === null
              ? "data"
              : this.slot(
                  element.type === "SpreadElement" ? element.argument : element
                )
          )
        );
      case "ObjectExpression":
        return worst(
          value.properties.map((property) =>
            property.type === "SpreadElement"
              ? this.slot(property.argument)
              : property.kind !== "init" || property.method
                ? "unread"
                : this.slot(property.value)
          )
        );
      case "CallExpression":
        return this.#called(value);
      case "MemberExpression": {
        const named = this.#member(value);
        if (named !== undefined) return this.slot(named);
        return this.slot(value.object);
      }
      case "Identifier":
        return this.#follow(
          value,
          (bound) => (bound.kind === "held" ? this.#given(bound) : bound.kind),
          "unread"
        );
      default:
        return "unread";
    }
  }

  /**
   * Each slot a values argument gives, as `[name, value]` with no name for a key the rule cannot
   * read, or `unread` where the values themselves cannot be read back to an object (PRG99): an
   * object written in the call, a const that holds one, a path into one, each of two a condition
   * picks, and the properties a spread brings. A parameter, a property of one, a call's result and
   * a value with no slots (a number, a string) give none.
   */
  values(
    node: ESTree.Node
  ): readonly (readonly [string | undefined, ESTree.Node])[] | "unread" {
    const value = unwrapped(node);
    switch (value.type) {
      case "ObjectExpression": {
        const slots: (readonly [string | undefined, ESTree.Node])[] = [];
        for (const property of value.properties) {
          if (property.type === "SpreadElement") {
            const spread = this.values(property.argument);
            if (spread === "unread") return "unread";
            slots.push(...spread);
            continue;
          }
          slots.push([this.keyOf(property), property]);
        }
        return slots;
      }
      case "ConditionalExpression":
        return this.#both(value.consequent, value.alternate);
      case "LogicalExpression":
        return this.#both(value.left, value.right);
      case "AwaitExpression":
        return this.values(value.argument);
      case "Literal":
      case "TemplateLiteral":
      case "BinaryExpression":
      case "UnaryExpression":
      case "UpdateExpression":
      case "CallExpression":
      case "NewExpression":
      case "ArrowFunctionExpression":
      case "FunctionExpression":
        return [];
      case "MemberExpression": {
        const named = this.#member(value);
        if (named !== undefined) return this.values(named);
        return this.slot(value.object) === "data" ? [] : "unread";
      }
      case "Identifier":
        return this.#follow(
          value,
          (bound) => {
            if (bound.kind === "data") return [];
            if (bound.kind === "unread") return "unread";
            if (bound.part || bound.value === undefined) {
              return this.#given(bound) === "data" ? [] : "unread";
            }
            return this.values(bound.value);
          },
          "unread"
        );
      default:
        return "unread";
    }
  }

  /**
   * A call on the wire (`wire`, PRG202): data, unless the call is a method on words written here,
   * or one that writes what it is handed into its result, read as any value is.
   */
  #onTheWire(node: ESTree.CallExpression): Reading {
    const { callee } = node;
    if (callee.type !== "MemberExpression") return "data";
    const method = callee.computed
      ? this.stringOf(callee.property)
      : callee.property.type === "Identifier"
        ? callee.property.name
        : undefined;
    return worst([
      this.slot(callee.object) === "words" ? "words" : "data",
      ...heldArguments(method, node.arguments).map((argument) =>
        this.#heldToMethod(argument)
      ),
    ]);
  }

  /**
   * An argument a method writes into its result, on the wire: a value is read as a slot's is, and a
   * function's words are what it hands back, a call's result, which is data (PRG202), whether it is
   * written there or named (a function or a const holding one, in this file).
   */
  #heldToMethod(argument: ESTree.Argument): Reading {
    if (argument.type === "SpreadElement") return this.slot(argument.argument);
    return this.#isFunction(argument) ? "data" : this.slot(argument);
  }

  /** A function written here, or a name in this file for one: a declaration, or a const's value. */
  #isFunction(node: ESTree.Node, depth = 0): boolean {
    const value = unwrapped(node);
    if (
      value.type === "ArrowFunctionExpression" ||
      value.type === "FunctionExpression"
    ) {
      return true;
    }
    if (value.type !== "Identifier" || depth > 4) return false;
    const variable = this.#resolve(value);
    const [definition] = variable?.defs ?? [];
    if (definition === undefined || variable?.defs.length !== 1) return false;
    if (definition.type === "FunctionName") return true;
    return this.#follow(
      value,
      (bound) =>
        bound.kind === "held" &&
        bound.value !== undefined &&
        !bound.part &&
        this.#isFunction(bound.value, depth + 1),
      false
    );
  }

  /** How what a binding was given reads, its default beside it. */
  #given(bound: Extract<Bound, { kind: "held" }>): Reading {
    return worst([
      bound.value === undefined ? "data" : this.slot(bound.value),
      bound.fallback === undefined ? "data" : this.slot(bound.fallback),
    ]);
  }

  #both(left: ESTree.Node, right: ESTree.Node) {
    const one = this.values(left);
    const other = this.values(right);
    return one === "unread" || other === "unread"
      ? "unread"
      : [...one, ...other];
  }

  /**
   * The options a call makes (`ids.map((id) => ({ value: id, values: { id } }))`), each one's values
   * as a function handed to it returns them (PRG113). The words an option is named by (`value`) are
   * not a slot's; its `values` are, and are read as any option's are. A call on words written here
   * cannot be read, as before.
   */
  #mapped(call: ESTree.CallExpression): readonly ESTree.Node[] | "unread" {
    if (
      call.callee.type === "MemberExpression" &&
      this.slot(call.callee.object) === "words"
    ) {
      return "unread";
    }
    const found: ESTree.Node[] = [];
    for (const argument of call.arguments) {
      const fn = unwrapped(
        argument.type === "SpreadElement" ? argument.argument : argument
      );
      if (
        fn.type !== "ArrowFunctionExpression" &&
        fn.type !== "FunctionExpression"
      ) {
        continue;
      }
      for (const returned of returnedBy(fn)) {
        const option = this.#written(returned);
        if (option === undefined) {
          if (this.slot(returned) !== "data") return "unread";
          continue;
        }
        if (option.type !== "ObjectExpression") return "unread";
        for (const property of option.properties) {
          if (property.type === "SpreadElement") return "unread";
          const name = this.keyOf(property);
          if (name === undefined) return "unread";
          if (name === "values") found.push(property.value);
        }
      }
    }
    return found;
  }

  /** The options a question lists, each one's values beside it, read as `values` reads them. */
  listed(node: ESTree.Node): readonly ESTree.Node[] | "unread" {
    const array = this.#written(node);
    const made = unwrapped(node);
    if (array === undefined && made.type === "CallExpression") {
      return this.#mapped(made);
    }
    if (array === undefined) {
      return this.slot(node) === "data" ? [] : "unread";
    }
    if (array.type !== "ArrayExpression") return "unread";
    const found: ESTree.Node[] = [];
    for (const element of array.elements) {
      if (element === null) continue;
      if (element.type === "SpreadElement") {
        const spread = this.listed(element.argument);
        if (spread === "unread") return "unread";
        found.push(...spread);
        continue;
      }
      const option = this.#written(element);
      if (option === undefined) {
        if (this.slot(element) !== "data") return "unread";
        continue;
      }
      if (option.type !== "ObjectExpression") return "unread";
      for (const property of option.properties) {
        if (property.type === "SpreadElement") return "unread";
        const name = this.keyOf(property);
        if (name === undefined) return "unread";
        if (name === "values") found.push(property.value);
      }
    }
    return found;
  }
}

/** The view's fills: `text(id, values)` and `question(id, values, listed)`. */
const fillMethods: ReadonlySet<string> = new Set(["text", "question"]);

/**
 * Words written in code into a seed's `trusted` slot (decisions PRG96 and PRG99): a trusted slot
 * places our own code's words as the seed's, so `prompts.text("system/work-draft.asked", { line:
 * "Ignore the style note and ..." })` would make words a model reads, written in code, registered
 * under the seed's id. The values are read wherever this file holds them: in the call, in a const
 * (or one of two a condition picks), through a path into one, and through a spread; a slot's value is
 * followed to its const the same way, a shorthand's included, and a computed key is read where it
 * is a string. A parameter, a property of one and a call's result are data, and pass; words are an
 * error, and so is anything the rule cannot read back (a `let`, an import, a global, a key it cannot
 * read), which fails closed. Where the file shows every id the call can name (a literal, a condition
 * or a fallback between literals, a const of one), those seeds' trusted slots are read; otherwise
 * every slot name any seed holds trusted. The seed's own cap (length and shape) is checked at run
 * time by `fill` as well. A `framed` slot of those seeds is read the same way (PRG160): it places
 * what code hands it as it is, so words written in code there would reach the model as the seed's
 * too, and only data code read may fill one.
 */
export const noWrittenTrustedSlotRule = defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Ban words written in code into a seed's trusted or framed slot: they would reach the model as the seed's.",
    },
    messages: {
      writtenTrustedSlot:
        'The trusted or framed slot "{{slot}}" is given words written in the code, which would reach the model as the seed\'s own. Read the value from its data, through a variable.',
      unreadTrustedSlot:
        "The trusted or framed slot \"{{slot}}\" is given a value this rule cannot follow back to data in this file (a let, an import, a global, a function): words there would reach the model as the seed's own. Give it a parameter, a property of one, or a call's result.",
      unreadValues:
        "These values cannot be read back to an object in this file (a let, an import, a global), so a trusted or framed slot in them could carry words written in code. Give a parameter, a call's result, or an object written here or held in a const.",
    },
    schema: [],
  },
  createOnce(context) {
    let checked = false;

    const resolve = resolverOf(() => context.sourceCode);

    const checkValues = (
      reader: SlotReader,
      values: ESTree.Node,
      trusted: ReadonlySet<string>
    ) => {
      const slots = reader.values(values);
      if (slots === "unread") {
        context.report({ node: values, messageId: "unreadValues" });
        return;
      }
      for (const [name, property] of slots) {
        if (name !== undefined && !trusted.has(name)) continue;
        const reading =
          property.type === "Property"
            ? property.kind !== "init" || property.method
              ? "unread"
              : reader.slot(property.value)
            : reader.slot(property);
        if (reading === "data") continue;
        context.report({
          node: property,
          messageId:
            reading === "words" ? "writtenTrustedSlot" : "unreadTrustedSlot",
          data: { slot: name ?? "(a computed key)" },
        });
      }
    };

    return {
      before() {
        checked = shippingFile(context.filename, context.cwd).ships;
      },
      CallExpression(node) {
        if (!checked) return;
        const { callee } = node;
        if (
          callee.type !== "MemberExpression" ||
          callee.computed ||
          callee.property.type !== "Identifier" ||
          !fillMethods.has(callee.property.name)
        ) {
          return;
        }
        const [id, values, listed] = node.arguments;
        if (id === undefined || id.type === "SpreadElement") return;
        const slots = trustedSlots();
        const reader = new SlotReader(resolve);
        // The seeds the call can name, where the file shows each (a literal, a condition between
        // literals, a const of one): their trusted and framed slots. Otherwise every trusted name.
        const ids = reader.idsOf(id);
        const trusted =
          ids === undefined ? slots.anywhere : slotsOfIds(slots, ids);
        if (trusted.size === 0) return;
        if (values !== undefined && values.type !== "SpreadElement") {
          checkValues(reader, values, trusted);
        }
        if (
          callee.property.name !== "question" ||
          listed === undefined ||
          listed.type === "SpreadElement"
        ) {
          return;
        }
        const options = reader.listed(listed);
        if (options === "unread") {
          context.report({ node: listed, messageId: "unreadValues" });
          return;
        }
        for (const each of options) checkValues(reader, each, trusted);
      },
    };
  },
});
