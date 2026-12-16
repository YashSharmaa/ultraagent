import { z } from "zod";

import type { Definition, ESTree, Variable } from "@oxlint/plugins";

import { isStringLiteral } from "../../shared/literals.ts";
import { returnedBy, unwrapped } from "./no-written-trusted-slot.ts";
import type { Resolve } from "./no-written-trusted-slot.ts";
import { memberKey } from "./read-uses.ts";

/** A function whose parameters a value can be read back to. */
export type FunctionNode = ESTree.ArrowFunctionExpression | ESTree.Function;

/**
 * What a named read or shaper gives of what it is handed: the arguments whose words are in what it
 * gives, whole (none for a read), or, for a write that hands back what it kept, each part of what
 * it gives with the argument that part is (`{ row: 0 }`: its `row` is its first argument, read on
 * the same path), its other parts holding no words.
 */
export type Carried = readonly number[] | Readonly<Record<string, number>>;

/**
 * What a leaf of a value is where it is not a read: words written in code, what is not read, or a
 * name whose value the file changes after it is given.
 */
export type Refusal = "changed" | "unread" | "words";

/**
 * What the words a source frames are made of (the second cold check on batch 7b): each leaf that is
 * not a read, by the node it stands at, and each function whose caller hands it part of the words,
 * by the paths of its parameters they are read from (`2.change`: what its third argument's `change`
 * holds; `0`: the whole first argument).
 */
export interface Made {
  readonly refused: ReadonlyMap<ESTree.Node, Refusal>;
  readonly handing: ReadonlyMap<FunctionNode, ReadonlySet<string>>;
}

export interface FramedReadsInput {
  /** The lint's own scope analysis, as `resolverOf` gives it for the file being read. */
  readonly resolve: Resolve;
  /**
   * The arguments a named read or shaper carries the words of (an empty list for a read, whose
   * value is its store's whatever it is handed), where an import binding, read by the path of
   * members after it, names one (`framedSourceReads`); undefined for any other.
   */
  readonly namedRead: (
    binding: Definition,
    path: readonly string[]
  ) => Carried | undefined;
  /**
   * Whether a function's parameter is an input itself: a tool's `execute`'s first, what the model
   * sent, or a channel's handler's, the request as it came in.
   */
  readonly input: (fn: FunctionNode, index: number) => boolean;
  /**
   * Whether a function's parameters are a relay's, kept by their paths for its callers to be held
   * to (a relay `framedRelays` lists for this file).
   */
  readonly relay: (fn: FunctionNode) => boolean;
  /**
   * Every call of a function this file declares, does not export and uses only by calling it, so
   * no other file reaches it: what each call hands it is what its parameters hold. Undefined for
   * any other function.
   */
  readonly callsOf: (
    fn: FunctionNode
  ) => readonly ESTree.CallExpression[] | undefined;
}

/** Words: a letter or a digit, which punctuation and white space between values are not. */
const wordy = /[\p{L}\p{N}]/u;

/** How deep a value is followed: through names, members, calls and functions. Past it, unread. */
const deepest = 96;

/** How many calls into this file's own functions one value is followed through at once. */
const deepestCalls = 8;

/** Whether a read or shaper carries whole arguments, by their places, rather than parts it kept. */
function isList(carried: Carried): carried is readonly number[] {
  return Array.isArray(carried);
}

/**
 * The platform's methods whose callback's return is only tested, never held in what the call gives
 * (`rows.filter((row) => row.kind === "voice")`): what the callback returns is not followed.
 */
const testing: ReadonlySet<string> = new Set([
  "every",
  "filter",
  "find",
  "findIndex",
  "findLast",
  "findLastIndex",
  "forEach",
  "some",
  "sort",
  "toSorted",
]);

/**
 * The platform's methods whose arguments are a key, a place, a pattern or a test, none held in what
 * the call gives (`map.get("pay")`, `text.split("\n")`, `url.startsWith("https")`): only the value
 * the method is called on is followed, so `.get()` off a value built here is that value's words.
 */
const keyed: ReadonlySet<string> = new Set([
  "at",
  "charAt",
  "codePointAt",
  "endsWith",
  "get",
  "has",
  "includes",
  "indexOf",
  "lastIndexOf",
  "localeCompare",
  "match",
  "matchAll",
  "search",
  "slice",
  "split",
  "startsWith",
  "substring",
  "test",
]);

/**
 * The platform's methods that change the value they are called on: an array's, a Map's and a Set's.
 * A value the file changes with one is not what it was first given (`out.push("...")`).
 */
const changing: ReadonlySet<string> = new Set([
  "add",
  "clear",
  "copyWithin",
  "delete",
  "fill",
  "pop",
  "push",
  "reverse",
  "set",
  "shift",
  "sort",
  "splice",
  "unshift",
]);

/** The platform's functions that write into the value they are handed first. */
const writingInto: ReadonlySet<string> = new Set([
  "assign",
  "defineProperties",
  "defineProperty",
  "set",
  "setPrototypeOf",
]);

/**
 * Whether the file changes a name's value after it is given (the second cold check on batch 7b): a
 * part of it assigned, updated, deleted or taken as a destructuring's target, a method that changes
 * it called on it or a part of it, or `Object.assign(it, ...)` and kin, so what it holds when it is
 * framed is not what the walk reads. It reads only where this file names it: a name for the same
 * value made by another binding, or a function it is handed, is a different name (PRG168's proof,
 * which the slot text rule makes, follows those too).
 */
export function changedHere(variable: Variable): boolean {
  for (const reference of variable.references) {
    if (reference.init) continue;
    let at: ESTree.Node = reference.identifier;
    let holder = holderOf(at);
    if (
      holder?.type === "CallExpression" &&
      holder.arguments.length > 0 &&
      unwrapped(holder.arguments[0] ?? holder) === at
    ) {
      const callee = unwrapped(holder.callee);
      if (
        callee.type === "MemberExpression" &&
        !callee.computed &&
        callee.property.type === "Identifier" &&
        writingInto.has(callee.property.name) &&
        callee.object.type === "Identifier" &&
        (callee.object.name === "Object" || callee.object.name === "Reflect")
      ) {
        return true;
      }
    }
    while (
      holder?.type === "MemberExpression" &&
      unwrapped(holder.object) === at
    ) {
      const outer = holderOf(holder);
      if (outer?.type === "AssignmentExpression" && outer.left === holder) {
        return true;
      }
      if (outer?.type === "UpdateExpression") return true;
      if (outer?.type === "UnaryExpression" && outer.operator === "delete") {
        return true;
      }
      if (
        outer?.type === "CallExpression" &&
        unwrapped(outer.callee) === holder
      ) {
        const method = memberKey(holder);
        if (method !== undefined && changing.has(method)) return true;
      }
      if (
        (outer?.type === "Property" &&
          outer.value === holder &&
          outer.parent.type === "ObjectPattern") ||
        outer?.type === "ArrayPattern" ||
        outer?.type === "AssignmentPattern" ||
        outer?.type === "RestElement" ||
        ((outer?.type === "ForOfStatement" ||
          outer?.type === "ForInStatement") &&
          outer.left === holder)
      ) {
        return true;
      }
      at = holder;
      holder = outer;
    }
  }
  return false;
}

/** A schema's parses, which hand back what they are handed, checked, or nothing. */
const parsing: ReadonlySet<string> = new Set([
  "parse",
  "parseAsync",
  "safeParse",
  "safeParseAsync",
]);

/** A schema's methods that can put words of its own into what a parse hands back. */
const injecting: ReadonlySet<string> = new Set([
  "catch",
  "codec",
  "default",
  "overwrite",
  "pipe",
  "prefault",
  "preprocess",
  "transform",
]);

/** A schema's methods whose function only tests a value, putting nothing into it. */
const testingChecks: ReadonlySet<string> = new Set([
  "check",
  "refine",
  "superRefine",
]);

/** A schema's builders that take a list of values to test against, wherever the list is written. */
const listedValues: ReadonlySet<string> = new Set([
  "enum",
  "literal",
  "nativeEnum",
]);

/** One call into a function of this file, whose parameters are what the call hands them. */
interface Frame {
  readonly fn: FunctionNode;
  readonly call: ESTree.CallExpression | ESTree.NewExpression;
}

/** A function node, by its type. */
export function isFunction(node: ESTree.Node | null | undefined) {
  return (
    node?.type === "ArrowFunctionExpression" ||
    node?.type === "FunctionExpression" ||
    node?.type === "FunctionDeclaration"
  );
}

/** The node a value sits in, past any parentheses or type assertion around it. */
export function holderOf(node: ESTree.Node) {
  let holder = node.parent;
  while (
    holder?.type === "ParenthesizedExpression" ||
    holder?.type === "TSAsExpression" ||
    holder?.type === "TSSatisfiesExpression" ||
    holder?.type === "TSNonNullExpression" ||
    holder?.type === "TSTypeAssertion" ||
    holder?.type === "ChainExpression"
  ) {
    holder = holder.parent;
  }
  return holder;
}

/** A key written as a string or a number, `{ "body": ... }` or `{ 0: ... }`. */
const keySchema = z.union([z.string(), z.number()]);

/** A property's key where the code writes one: a name, a string or a number. */
export function keyOf(property: ESTree.Node): string | undefined {
  if (property.type !== "Property") return undefined;
  if (!property.computed && property.key.type === "Identifier") {
    return property.key.name;
  }
  const key = unwrapped(property.key);
  if (key.type !== "Literal") return undefined;
  const written = keySchema.safeParse(key.value);
  return written.success ? String(written.data) : undefined;
}

/**
 * Where a binding takes its value from: the node that value is bound at (a parameter, a
 * declarator's id, an assignment's target), the members it is taken by on the way (`{ a: { b } }`
 * takes `a.b`), the defaults written beside it, and whether a part is taken by its place or by a
 * rest, where the walk reads the whole of what holds it.
 */
export function bindingOf(name: ESTree.Node) {
  let at: ESTree.Node = name;
  let path: string[] = [];
  let whole = false;
  const defaults: ESTree.Node[] = [];
  for (;;) {
    const { parent } = at;
    if (parent === null) break;
    if (parent.type === "AssignmentPattern" && parent.left === at) {
      defaults.push(parent.right);
      at = parent;
    } else if (
      parent.type === "Property" &&
      parent.value === at &&
      parent.parent.type === "ObjectPattern"
    ) {
      const key = keyOf(parent);
      if (key === undefined) {
        path = [];
        whole = true;
      } else {
        path.unshift(key);
      }
      at = parent.parent;
    } else if (parent.type === "ArrayPattern" && at.type !== "RestElement") {
      // A part taken by its place: that element.
      path.unshift(
        String(parent.elements.findIndex((element) => element === at))
      );
      at = parent;
    } else if (
      parent.type === "ArrayPattern" ||
      (parent.type === "ObjectPattern" && at.type === "RestElement")
    ) {
      // What a rest leaves: the whole of what holds it.
      path = [];
      whole = true;
      at = parent;
    } else if (parent.type === "RestElement") {
      // A rest: in a pattern, what it leaves; as a parameter, every argument from its place.
      path = [];
      whole = true;
      at = parent;
    } else {
      break;
    }
  }
  return { at, path, whole, defaults };
}

/**
 * Reads what a source of framed words is called on back to where its words come from, by a positive
 * proof (the second cold check on batch 7b): a read of an input, and nothing else. A read is a
 * parameter that is an input itself (a tool's `execute`'s first, a channel's handler's) and a member
 * of one; a named read (`framedSourceReads`: `modelArg`, a store's read of its rows), whatever it is
 * handed; and a named shaper, a method on a value, `String(...)` or `JSON.stringify(...)`, each read
 * through what it is handed, so each part of what it gives must be a read too. A parameter of any
 * other function is what that function's caller hands it: kept as that function's, by the path it is
 * read from, for the rule to hold its callers to (a relay). The rest is refused, which fails closed:
 * words written in code (a string or a template with a letter or a digit), an import (no other
 * module is followed), a global, a call the list does not name, a `new`, `this`, and a value built
 * here whose parts are words or unread. A name is followed through a `const`, a `let` or a `var` by
 * every value the file writes to it, and a destructuring by the members it takes; a callback's
 * parameter is the value its method is called on and what else that method is handed; a call into a
 * function this file declares once, and never writes, by what it returns, with its parameters as
 * what that call hands them; `await`, a condition, a fallback, a `+`, a template, an array and an
 * object by their parts.
 */
export class FramedReads {
  readonly #input: FramedReadsInput;

  constructor(input: FramedReadsInput) {
    this.#input = input;
  }

  /** What `node`'s words are made of, read `via` the members its holder reads of it. */
  of(node: ESTree.Node, via: readonly string[] = []): Made {
    const refused = new Map<ESTree.Node, Refusal>();
    const handing = new Map<FunctionNode, Set<string>>();
    new Walk(this.#input, refused, handing).walk(node, via, [], 0);
    return { refused, handing };
  }
}

/** One reading of one value: what it found, and what it has followed, so a name naming itself ends. */
class Walk {
  readonly #input: FramedReadsInput;
  readonly #refused: Map<ESTree.Node, Refusal>;
  readonly #handing: Map<FunctionNode, Set<string>>;
  readonly #seen = new Map<ESTree.Node, Set<string>>();
  readonly #ids = new Map<ESTree.Node, number>();

  constructor(
    input: FramedReadsInput,
    refused: Map<ESTree.Node, Refusal>,
    handing: Map<FunctionNode, Set<string>>
  ) {
    this.#input = input;
    this.#refused = refused;
    this.#handing = handing;
  }

  #refuse(node: ESTree.Node, refusal: Refusal) {
    // Words outrank the rest, at one node.
    if (this.#refused.get(node) !== "words") this.#refused.set(node, refusal);
  }

  #idOf(node: ESTree.Node) {
    let id = this.#ids.get(node);
    if (id === undefined) {
      id = this.#ids.size;
      this.#ids.set(node, id);
    }
    return id;
  }

  /** Whether this node was read already for this question: the same members, in the same calls. */
  #again(node: ESTree.Node, via: readonly string[], frames: readonly Frame[]) {
    const key = `${via.join(".")}|${frames.map((frame) => this.#idOf(frame.call)).join(",")}`;
    const before = this.#seen.get(node);
    if (before?.has(key) === true) return true;
    if (before === undefined) this.#seen.set(node, new Set([key]));
    else before.add(key);
    return false;
  }

  walk(
    node: ESTree.Node | null | undefined,
    via: readonly string[],
    frames: readonly Frame[],
    depth: number
  ): void {
    if (node === null || node === undefined) return;
    if (depth > deepest) {
      this.#refuse(node, "unread");
      return;
    }
    if (this.#again(node, via, frames)) return;
    const value = unwrapped(node);
    const next = depth + 1;
    if (isStringLiteral(value)) {
      // Read for a named part (`"type".text`), a string holds none; at a place, a character.
      const [step] = via;
      if (
        (step === undefined || step === "*" || /^\d+$/u.test(step)) &&
        wordy.test(value.value)
      ) {
        this.#refuse(value, "words");
      }
      return;
    }
    switch (value.type) {
      // A number, a boolean, `null`, a pattern or a big integer, and what `!`, `-`, `typeof` or
      // `++` gives: none holds words.
      case "Literal":
      case "UnaryExpression":
      case "UpdateExpression":
        return;
      case "TemplateLiteral":
        if (via.length > 0 && !/^(?:\d+|\*)$/u.test(via[0] ?? "")) return;
        if (
          value.quasis.some((quasi) =>
            wordy.test(quasi.value.cooked ?? quasi.value.raw)
          )
        ) {
          this.#refuse(value, "words");
        }
        for (const part of value.expressions) this.walk(part, [], frames, next);
        return;
      case "Identifier":
        this.#named(value, via, frames, next);
        return;
      case "MemberExpression": {
        // `a.b` is the part `b` of `a`; a part worked out as the code runs, any part (`*`).
        const key = memberKey(value);
        this.walk(value.object, [key ?? "*", ...via], frames, next);
        return;
      }
      case "CallExpression":
      case "NewExpression":
        this.#called(value, via, frames, next);
        return;
      case "AwaitExpression":
        this.walk(value.argument, via, frames, next);
        return;
      case "ConditionalExpression":
        this.walk(value.consequent, via, frames, next);
        this.walk(value.alternate, via, frames, next);
        return;
      case "LogicalExpression":
        this.walk(value.left, via, frames, next);
        this.walk(value.right, via, frames, next);
        return;
      case "BinaryExpression":
        // A `+` joins its parts; a comparison or a sum gives a boolean or a number.
        if (value.operator === "+") {
          this.walk(value.left, [], frames, next);
          this.walk(value.right, [], frames, next);
        }
        return;
      case "ArrayExpression": {
        // Read at one place, that element, where no spread before it moves the places.
        const [step] = via;
        const place = step === undefined ? -1 : Number(step);
        const spread = value.elements.findIndex(
          (element) => element?.type === "SpreadElement"
        );
        if (
          Number.isInteger(place) &&
          place >= 0 &&
          (spread === -1 || spread > place)
        ) {
          this.walk(value.elements[place], via.slice(1), frames, next);
          return;
        }
        for (const element of value.elements) {
          if (element === null) continue;
          this.walk(
            element.type === "SpreadElement" ? element.argument : element,
            via.slice(1),
            frames,
            next
          );
        }
        return;
      }
      case "ObjectExpression":
        this.#object(value, via, frames, next);
        return;
      case "SequenceExpression":
        this.walk(value.expressions.at(-1), via, frames, next);
        return;
      case "AssignmentExpression":
        this.walk(value.right, via, frames, next);
        return;
      default:
        // `this`, a tagged template, a class, a function as a value, `import()`, `yield`: unread.
        this.#refuse(value, "unread");
    }
  }

  /**
   * An object written here: read whole, every value; read for one part (`*` for any), that part's
   * value, and each spread after the last property written with that name, which the spread could
   * give it (the last one written wins).
   */
  #object(
    value: ESTree.ObjectExpression,
    via: readonly string[],
    frames: readonly Frame[],
    depth: number
  ) {
    const [step, ...rest] = via;
    const named = step !== undefined && step !== "*";
    for (const property of value.properties.toReversed()) {
      if (property.type === "SpreadElement") {
        this.walk(property.argument, via, frames, depth);
        continue;
      }
      const key = keyOf(property);
      if (named && key !== undefined && key !== step) continue;
      // A getter or a method makes its words as the code runs.
      if (property.kind !== "init" || property.method) {
        this.#refuse(property, "unread");
        continue;
      }
      this.walk(property.value, step === undefined ? [] : rest, frames, depth);
      // Written by its own name: nothing written before it gives this part.
      if (named && key === step) return;
    }
  }

  /** What a name holds: a parameter, a `const`, a `let` or a `var`, as the file binds it. */
  #named(
    identifier: ESTree.IdentifierReference | ESTree.Node,
    via: readonly string[],
    frames: readonly Frame[],
    depth: number
  ) {
    const variable = this.#input.resolve(identifier);
    const defs = variable?.defs ?? [];
    // A global is a variable with no definition in the file, and `undefined` the one with none.
    if (defs.length === 0) {
      if (identifier.type !== "Identifier" || identifier.name !== "undefined") {
        this.#refuse(identifier, "unread");
      }
      return;
    }
    const [definition] = defs;
    if (
      definition === undefined ||
      defs.length !== 1 ||
      variable === undefined
    ) {
      this.#refuse(identifier, "unread");
      return;
    }
    switch (definition.type) {
      case "Parameter":
        this.#parameter(definition, identifier, via, frames, depth);
        return;
      case "Variable":
        this.#variable(definition, variable, identifier, via, frames, depth);
        return;
      case "ImportBinding":
        // zod's builders hold no words of their own: what a schema holds is what it is handed.
        if (
          definition.parent?.type === "ImportDeclaration" &&
          definition.parent.source.value === "zod"
        ) {
          return;
        }
        // Any other module's export is not followed.
        this.#refuse(identifier, "unread");
        return;
      default:
        // A function, a class, a caught error.
        this.#refuse(identifier, "unread");
    }
  }

  /** A `const`'s value, or every value the file gives a `let` or a `var`, by the members it takes. */
  #variable(
    definition: Definition,
    variable: Variable,
    identifier: ESTree.Node,
    via: readonly string[],
    frames: readonly Frame[],
    depth: number
  ) {
    const declarator = definition.node;
    const declaration = definition.parent;
    if (
      declarator.type !== "VariableDeclarator" ||
      declaration?.type !== "VariableDeclaration"
    ) {
      this.#refuse(identifier, "unread");
      return;
    }
    if (changedHere(variable)) {
      this.#refuse(identifier, "changed");
      return;
    }
    const binding = bindingOf(definition.name);
    const read = binding.whole ? binding.path : [...binding.path, ...via];
    for (const fallback of binding.defaults) {
      this.walk(fallback, via, frames, depth);
    }
    const loop = declaration.parent;
    const looped =
      (loop.type === "ForOfStatement" || loop.type === "ForInStatement") &&
      loop.left === declaration;
    if (declarator.init !== null) {
      this.walk(declarator.init, read, frames, depth);
    } else if (looped) {
      // An element of what the loop walks, or a key of it: the whole of it.
      this.walk(loop.right, [], frames, depth);
    } else if (declaration.kind === "const") {
      this.#refuse(identifier, "unread");
    }
    if (declaration.kind === "const") return;
    // A `let` or a `var`: every value the file writes to it, wherever it stands.
    for (const reference of variable.references) {
      if (!reference.isWrite() || reference.init) continue;
      this.#written(reference.identifier, via, frames, depth);
    }
  }

  /** One write to a `let` or a `var`: the value it is given, by the members its target takes. */
  #written(
    target: ESTree.Node,
    via: readonly string[],
    frames: readonly Frame[],
    depth: number
  ) {
    const binding = bindingOf(target);
    const read = binding.whole ? binding.path : [...binding.path, ...via];
    for (const fallback of binding.defaults) {
      this.walk(fallback, via, frames, depth);
    }
    const holder = binding.at.parent;
    if (holder?.type === "AssignmentExpression" && holder.left === binding.at) {
      this.walk(holder.right, read, frames, depth);
      return;
    }
    if (
      (holder?.type === "ForOfStatement" ||
        holder?.type === "ForInStatement") &&
      holder.left === binding.at
    ) {
      this.walk(holder.right, [], frames, depth);
      return;
    }
    // `++` gives a number; anything else is not read.
    if (holder?.type !== "UpdateExpression") this.#refuse(target, "unread");
  }

  /**
   * A parameter: of a function this walk followed a call into, what that call hands it; of a
   * callback written in place and handed to a method, the value that method is called on and what
   * else it is handed; an input's own (a tool's `execute`'s first, a channel's handler's), a read;
   * of any other function, what its caller hands it, kept as that function's by the path it is
   * read from.
   */
  #parameter(
    definition: Definition,
    identifier: ESTree.Node,
    via: readonly string[],
    frames: readonly Frame[],
    depth: number
  ) {
    const fn = definition.node;
    if (
      fn.type !== "ArrowFunctionExpression" &&
      fn.type !== "FunctionExpression" &&
      fn.type !== "FunctionDeclaration"
    ) {
      this.#refuse(identifier, "unread");
      return;
    }
    const variable = this.#input.resolve(identifier);
    if (variable === undefined || changedHere(variable)) {
      this.#refuse(identifier, "changed");
      return;
    }
    const binding = bindingOf(definition.name);
    const read = binding.whole ? binding.path : [...binding.path, ...via];
    for (const fallback of binding.defaults) {
      this.walk(fallback, via, frames, depth);
    }
    // A rest parameter holds every argument from its place, which no one path names.
    const index =
      binding.at.type === "RestElement"
        ? -1
        : fn.params.findIndex((param) => param === binding.at);
    const at = frames.findLastIndex((frame) => frame.fn === fn);
    const frame = frames[at];
    if (frame !== undefined) {
      const handed = frame.call.arguments;
      const spread = handed.findIndex((each) => each.type === "SpreadElement");
      if (index < 0 || (spread !== -1 && spread <= index)) {
        this.#refuse(identifier, "unread");
        return;
      }
      const argument = handed[index];
      // Not handed: its default, or nothing.
      if (argument !== undefined) {
        this.walk(argument, read, frames.slice(0, at), depth);
      }
      return;
    }
    const holder = holderOf(fn);
    if (
      fn.type !== "FunctionDeclaration" &&
      (holder?.type === "CallExpression" || holder?.type === "NewExpression") &&
      holder.callee !== fn
    ) {
      const callee = unwrapped(holder.callee);
      if (callee.type === "MemberExpression") {
        // A callback's parameter is the value its method is called on, and what else that method
        // is handed (`rows.map((row) => ...)`, a `.then` on a read, a `reduce` with its start).
        this.walk(callee.object, [], frames, depth);
        for (const other of holder.arguments) {
          if (unwrapped(other) !== fn) this.#handed(other, frames, depth);
        }
        return;
      }
      if (index >= 0 && this.#input.input(fn, index)) return;
      // Handed to a function, which is what hands it its value: not read here.
      this.#refuse(identifier, "unread");
      return;
    }
    if (index < 0) {
      this.#refuse(identifier, "unread");
      return;
    }
    if (this.#input.input(fn, index)) return;
    // A function no other file reaches, which is no listed relay: what each of its calls hands it.
    const calls = this.#input.relay(fn) ? undefined : this.#input.callsOf(fn);
    if (calls !== undefined) {
      for (const call of calls) {
        const handed = call.arguments;
        const spread = handed.findIndex(
          (each) => each.type === "SpreadElement"
        );
        if (spread !== -1 && spread <= index) {
          this.#refuse(call, "unread");
          continue;
        }
        const argument = handed[index];
        if (argument !== undefined) this.walk(argument, read, [], depth);
      }
      return;
    }
    // What its caller hands it: a relay's, by the path it is read from.
    const path = [String(index), ...read].join(".");
    const known = this.#handing.get(fn);
    if (known === undefined) this.#handing.set(fn, new Set([path]));
    else known.add(path);
  }

  /**
   * What a method is handed beside its value: a value, or a function by what it returns, read on
   * `via` where the method gives what it returns at each place (`map`).
   */
  #handed(
    argument: ESTree.Node,
    frames: readonly Frame[],
    depth: number,
    via: readonly string[] = []
  ) {
    const value = unwrapped(
      argument.type === "SpreadElement" ? argument.argument : argument
    );
    if (
      value.type === "ArrowFunctionExpression" ||
      value.type === "FunctionExpression"
    ) {
      for (const each of returnedBy(value)) this.walk(each, via, frames, depth);
      return;
    }
    this.walk(value, [], frames, depth);
  }

  /**
   * A call: a named read is its store's whatever it is handed; a named shaper, `String(...)` and
   * `JSON.stringify(...)`, the words of what they carry; a method on a value, that value and what it
   * is handed; a function written in place, or one this file declares once and never writes, by
   * what it returns. Anything else (an import or a global the list does not name, a `new`, a
   * function handed in) is not read, since its words are its own.
   */
  #called(
    call: ESTree.CallExpression | ESTree.NewExpression,
    via: readonly string[],
    frames: readonly Frame[],
    depth: number
  ) {
    const callee = unwrapped(call.callee);
    const named =
      call.type === "CallExpression"
        ? (this.#namedRead(callee, frames) ?? this.#schemaParse(callee))
        : undefined;
    if (named !== undefined && !isList(named)) {
      // A write that hands back what it kept: the part read is the argument it names.
      const kept = named;
      const [step, ...rest] = via;
      const whole: readonly string[] = [];
      const parts =
        step === undefined
          ? Object.values(kept).map((index) => ({ index, read: whole }))
          : Object.hasOwn(kept, step)
            ? [{ index: kept[step] ?? -1, read: rest }]
            : [];
      for (const { index, read } of parts) {
        const argument = call.arguments[index];
        if (argument === undefined) continue;
        if (argument.type === "SpreadElement") {
          this.#refuse(argument, "unread");
          continue;
        }
        this.walk(argument, read, frames, depth);
      }
      return;
    }
    const byPlatform =
      named === undefined && call.type === "CallExpression"
        ? platformCarrier(callee, this.#input.resolve)
        : undefined;
    const carried: readonly number[] | undefined =
      named !== undefined && isList(named) ? named : byPlatform?.carried;
    if (carried !== undefined) {
      for (const index of carried) {
        const argument = call.arguments[index];
        if (argument === undefined) continue;
        if (argument.type === "SpreadElement") {
          this.#refuse(argument, "unread");
          continue;
        }
        // A promise of an array keeps each element at its place.
        this.walk(
          argument,
          byPlatform?.keepsPlace === true ? via : [],
          frames,
          depth
        );
      }
      return;
    }
    if (call.type === "CallExpression" && callee.type === "MemberExpression") {
      const method = memberKey(callee);
      // An element of what `map` gives is what its callback returns, read on the rest of the path.
      const [step, ...rest] = via;
      const mapping =
        (method === "map" || method === "flatMap") &&
        step !== undefined &&
        (step === "*" || /^\d+$/u.test(step));
      const [first] = call.arguments;
      const inPlace =
        first !== undefined &&
        (unwrapped(first).type === "ArrowFunctionExpression" ||
          unwrapped(first).type === "FunctionExpression");
      // What `map` gives is what its callback returns, whose parameter reads the value itself.
      if (!((method === "map" || method === "flatMap") && inPlace)) {
        this.walk(callee.object, [], frames, depth);
      }
      if (method !== undefined && keyed.has(method)) return;
      // A method whose callback is only tested hands what it is given nothing.
      if (method !== undefined && testing.has(method)) return;
      for (const argument of call.arguments) {
        this.#handed(argument, frames, depth, mapping ? rest : []);
      }
      return;
    }
    const fn =
      call.type === "CallExpression" ? this.#followable(callee) : undefined;
    if (fn !== undefined) {
      if (
        frames.length >= deepestCalls ||
        frames.some((frame) => frame.fn === fn)
      ) {
        this.#refuse(call, "unread");
        return;
      }
      const inner = [...frames, { fn, call }];
      for (const each of returnedBy(fn)) this.walk(each, via, inner, depth);
      return;
    }
    // Refused where the call names what it calls, the words of its own that are not read.
    this.#refuse(call.callee, "unread");
  }

  /** A function written in place, or one this file declares once and never writes: its node. */
  #followable(callee: ESTree.Node): FunctionNode | undefined {
    if (
      callee.type === "ArrowFunctionExpression" ||
      callee.type === "FunctionExpression"
    ) {
      return callee;
    }
    if (callee.type !== "Identifier") return undefined;
    const variable = this.#input.resolve(callee);
    const defs = variable?.defs ?? [];
    const [definition] = defs;
    if (
      variable === undefined ||
      definition === undefined ||
      defs.length !== 1
    ) {
      return undefined;
    }
    if (
      variable.references.some(
        (reference) => reference.isWrite() && !reference.init
      )
    ) {
      return undefined;
    }
    if (
      definition.type === "FunctionName" &&
      definition.node.type === "FunctionDeclaration"
    ) {
      return definition.node;
    }
    if (
      definition.type === "Variable" &&
      definition.node.type === "VariableDeclarator" &&
      definition.parent?.type === "VariableDeclaration" &&
      definition.parent.kind === "const" &&
      definition.node.id.type === "Identifier"
    ) {
      const init =
        definition.node.init === null
          ? undefined
          : unwrapped(definition.node.init);
      if (
        init?.type === "ArrowFunctionExpression" ||
        init?.type === "FunctionExpression"
      ) {
        return init;
      }
    }
    return undefined;
  }

  /**
   * The arguments a named read or shaper carries, where the callee is an import or a path from one,
   * or a parameter of a function this walk followed a call into that the call hands an import
   * (`readAs(stageOutcomeSchema, text)` calling `schema.safeParse(...)`).
   */
  #namedRead(
    callee: ESTree.Node,
    frames: readonly Frame[]
  ): Carried | undefined {
    const path: string[] = [];
    let root = callee;
    while (root.type === "MemberExpression") {
      if (root.computed || root.property.type !== "Identifier")
        return undefined;
      path.unshift(root.property.name);
      root = unwrapped(root.object);
    }
    if (root.type !== "Identifier") return undefined;
    let defs = this.#input.resolve(root)?.defs ?? [];
    let [definition] = defs;
    if (definition?.type === "Parameter" && defs.length === 1) {
      const fn = definition.node;
      const frame = frames.findLast((each) => each.fn === fn);
      const index =
        fn.type === "ArrowFunctionExpression" ||
        fn.type === "FunctionExpression" ||
        fn.type === "FunctionDeclaration"
          ? fn.params.findIndex((param) => param === definition?.name)
          : -1;
      const handed = frame?.call.arguments[index];
      const given = handed === undefined ? undefined : unwrapped(handed);
      if (given?.type !== "Identifier") return undefined;
      defs = this.#input.resolve(given)?.defs ?? [];
      [definition] = defs;
    }
    if (
      definition === undefined ||
      defs.length !== 1 ||
      definition.type !== "ImportBinding"
    ) {
      return undefined;
    }
    return this.#input.namedRead(definition, path);
  }

  /**
   * A parse by a schema this file builds of zod's own checks alone (`inboxCardSchema.safeParse(x)`):
   * it hands back what it is handed, checked, or nothing, so it carries its first argument. A schema
   * that can put words of its own in (`.default`, `.catch`, `.transform`, `.preprocess` and kin), or
   * that holds one this file does not build, is not read here: an imported schema's parse is read
   * only where `framedSourceReads` names it.
   */
  #schemaParse(callee: ESTree.Node): readonly number[] | undefined {
    if (callee.type !== "MemberExpression") return undefined;
    const method = memberKey(callee);
    if (method === undefined || !parsing.has(method)) return undefined;
    return this.#plainSchema(callee.object, new Set()) ? [0] : undefined;
  }

  /** Whether a value is a zod schema this file builds of zod's own checks alone. */
  #plainSchema(node: ESTree.Node, seen: Set<ESTree.Node>): boolean {
    const value = unwrapped(node);
    if (seen.has(value)) return false;
    seen.add(value);
    if (value.type === "Identifier") {
      const defs = this.#input.resolve(value)?.defs ?? [];
      const [definition] = defs;
      if (definition === undefined || defs.length !== 1) return false;
      if (definition.type === "ImportBinding") {
        // zod itself: `z`, as `import { z } from "zod"` or `import * as z from "zod"` names it.
        return (
          definition.parent?.type === "ImportDeclaration" &&
          definition.parent.source.value === "zod"
        );
      }
      return (
        definition.type === "Variable" &&
        definition.node.type === "VariableDeclarator" &&
        definition.parent?.type === "VariableDeclaration" &&
        definition.parent.kind === "const" &&
        definition.node.id.type === "Identifier" &&
        definition.node.init !== null &&
        this.#plainSchema(definition.node.init, seen)
      );
    }
    if (value.type !== "CallExpression") return false;
    const callee = unwrapped(value.callee);
    if (callee.type !== "MemberExpression") return false;
    const method = memberKey(callee);
    if (method === undefined || injecting.has(method)) return false;
    if (!this.#plainSchema(callee.object, seen)) return false;
    return value.arguments.every((argument) =>
      this.#checkArgument(argument, method, seen)
    );
  }

  /**
   * What a schema's own call is handed: another schema; a number, a string, a pattern or a list or
   * an object of them (a limit, a message, an enum's values); a test (`refine`), whose return puts
   * nothing in; and, for an enum or a literal alone, a list another module exports.
   */
  #checkArgument(
    node: ESTree.Node,
    method: string,
    seen: Set<ESTree.Node>
  ): boolean {
    const value = unwrapped(node);
    switch (value.type) {
      case "Literal":
        return true;
      case "TemplateLiteral":
        return value.expressions.length === 0;
      case "ArrayExpression":
        return value.elements.every(
          (element) =>
            element !== null &&
            element.type !== "SpreadElement" &&
            this.#checkArgument(element, method, seen)
        );
      case "ObjectExpression":
        return value.properties.every(
          (property) =>
            property.type === "Property" &&
            property.kind === "init" &&
            !property.method &&
            this.#checkArgument(property.value, method, seen)
        );
      case "ArrowFunctionExpression":
      case "FunctionExpression":
        return testingChecks.has(method);
      case "Identifier": {
        if (this.#plainSchema(value, new Set(seen))) return true;
        const defs = this.#input.resolve(value)?.defs ?? [];
        const [definition] = defs;
        if (definition === undefined || defs.length !== 1) return false;
        if (definition.type === "ImportBinding")
          return listedValues.has(method);
        return (
          definition.type === "Variable" &&
          definition.node.type === "VariableDeclarator" &&
          definition.node.init !== null &&
          definition.parent?.type === "VariableDeclaration" &&
          definition.parent.kind === "const" &&
          this.#checkArgument(definition.node.init, method, seen)
        );
      }
      default:
        return this.#plainSchema(value, seen);
    }
  }
}

/** The promise functions whose value is what they are handed, each element at its place. */
const promising: ReadonlySet<string> = new Set([
  "all",
  "allSettled",
  "any",
  "race",
  "resolve",
]);

/**
 * The platform's own functions that only shape what they are handed, by the arguments whose words
 * they give: `String(x)`, `JSON.stringify(x)`, `JSON.parse(x)` and `Promise.all(x)` and kin, each a
 * global the file does not shadow. What they carry must be a read itself, so `String("...")` is the words it is
 * handed.
 */
function platformCarrier(
  callee: ESTree.Node,
  resolve: Resolve
):
  | { readonly carried: readonly number[]; readonly keepsPlace: boolean }
  | undefined {
  const global = (node: ESTree.Node, name: string) =>
    node.type === "Identifier" &&
    node.name === name &&
    (resolve(node)?.defs.length ?? 0) === 0;
  if (global(callee, "String")) return { carried: [0], keepsPlace: false };
  if (
    callee.type !== "MemberExpression" ||
    callee.computed ||
    callee.property.type !== "Identifier"
  ) {
    return undefined;
  }
  const owner = unwrapped(callee.object);
  if (
    (callee.property.name === "stringify" ||
      callee.property.name === "parse") &&
    global(owner, "JSON")
  ) {
    return { carried: [0, 1, 2], keepsPlace: false };
  }
  if (promising.has(callee.property.name) && global(owner, "Promise")) {
    return { carried: [0], keepsPlace: true };
  }
  return undefined;
}
