import { z } from "zod";

import type { ESTree, Scope, Variable } from "@oxlint/plugins";

import { unwrapped } from "./no-written-trusted-slot.ts";
import type { Resolve } from "./no-written-trusted-slot.ts";

/**
 * Which parts of a name's value the minted words are read from (decision PRG168): every part
 * (`whole`), or these properties, each with every part under it. A property outside the set is
 * not on the way to the words, so what this file does with it cannot change them where no object
 * on the way is also reached through it: the store's rows are a fresh tree per read, and the
 * effective control plane is typed read-only all the way down and frozen where
 * `validateControlPlane` made it (decision PRG169 says where it is not).
 */
export type OnPath = ReadonlySet<string> | "whole";

/**
 * How a method changes nothing it is called on, and hands it on (PRG168). `callbacks`: which
 * functions written in place it hands the value or its parts to, each of whose parameters is read
 * as a name for it: `elements`, the first, with each part (an array's `map`, `filter`, `reduce`);
 * `fulfilled`, a promise's first, with its value (`then`); `none`, none (a string's, a promise's
 * `catch` and `finally`, which hand a reason or nothing). `holds`: whether what the call gives can
 * be the value or a part of it (`filter`, `at`, `slice`, `concat`, `catch`), so it is read the
 * same way. `returns`: whether what a callback returns is held in what the call gives (`map`,
 * `then`), or only tested or turned into words (`filter`, `some`, a string's `replace`).
 */
interface ReadingMethod {
  readonly callbacks: "elements" | "fulfilled" | "none";
  readonly holds: boolean;
  readonly returns: "held" | "tested";
}

const reading = (
  callbacks: ReadingMethod["callbacks"],
  holds: boolean,
  returns: ReadingMethod["returns"] = "tested"
): ReadingMethod => ({ callbacks, holds, returns });

/**
 * The methods a named read's value may be called with: the platform's own on an array, a string
 * and a promise that change nothing they are called on, the only kinds of value a read gives. Any
 * other method (`push`, `splice`, `sort`, `reverse`, `fill`, `copyWithin`, `set`, a method of the
 * file's own) is refused, which fails closed. The list may only grow by a recorded decision.
 */
const readingMethods: ReadonlyMap<string, ReadingMethod> = new Map([
  // An array's.
  ["at", reading("none", true)],
  ["concat", reading("none", true)],
  ["entries", reading("none", true)],
  ["every", reading("elements", false)],
  ["filter", reading("elements", true)],
  ["find", reading("elements", true)],
  ["findIndex", reading("elements", false)],
  ["findLast", reading("elements", true)],
  ["findLastIndex", reading("elements", false)],
  ["flat", reading("none", true)],
  ["flatMap", reading("elements", false, "held")],
  ["forEach", reading("elements", false)],
  ["includes", reading("none", false)],
  ["indexOf", reading("none", false)],
  ["join", reading("none", false)],
  ["keys", reading("none", false)],
  ["lastIndexOf", reading("none", false)],
  ["map", reading("elements", false, "held")],
  ["reduce", reading("elements", true, "held")],
  ["reduceRight", reading("elements", true, "held")],
  ["slice", reading("none", true)],
  ["some", reading("elements", false)],
  ["toReversed", reading("none", true)],
  ["toSorted", reading("elements", true)],
  ["toSpliced", reading("none", true)],
  ["values", reading("none", true)],
  ["with", reading("none", true)],
  // A string's, whose words no call can change.
  ["charAt", reading("none", false)],
  ["charCodeAt", reading("none", false)],
  ["codePointAt", reading("none", false)],
  ["endsWith", reading("none", false)],
  ["localeCompare", reading("none", false)],
  ["match", reading("none", false)],
  ["matchAll", reading("none", false)],
  ["normalize", reading("none", false)],
  ["padEnd", reading("none", false)],
  ["padStart", reading("none", false)],
  ["repeat", reading("none", false)],
  ["replace", reading("none", false)],
  ["replaceAll", reading("none", false)],
  ["search", reading("none", false)],
  ["split", reading("none", false)],
  ["startsWith", reading("none", false)],
  ["substring", reading("none", false)],
  ["toLocaleLowerCase", reading("none", false)],
  ["toLocaleUpperCase", reading("none", false)],
  ["toLowerCase", reading("none", false)],
  ["toString", reading("none", false)],
  ["toUpperCase", reading("none", false)],
  ["trim", reading("none", false)],
  ["trimEnd", reading("none", false)],
  ["trimStart", reading("none", false)],
  // A promise's: `then` hands its first callback the value; `catch` and `finally` pass it on.
  ["then", reading("fulfilled", false, "held")],
  ["catch", reading("none", true, "held")],
  ["finally", reading("none", true)],
]);

/** The node a value stands as, past the parentheses, assertions and `?.` that keep it as it is. */
function outerOf(node: ESTree.Node) {
  let at = node;
  let holder = node.parent;
  while (
    holder?.type === "ParenthesizedExpression" ||
    holder?.type === "TSAsExpression" ||
    holder?.type === "TSSatisfiesExpression" ||
    holder?.type === "TSNonNullExpression" ||
    holder?.type === "TSTypeAssertion" ||
    holder?.type === "ChainExpression"
  ) {
    at = holder;
    holder = holder.parent;
  }
  return { at, holder };
}

/** A computed key the rule can read: a string or a number, as `rows[0]` or `row["body"]` write it. */
const keySchema = z.union([z.string(), z.number()]);

/** The property a member reads, where its key is written: a name, a string or a number. */
export function memberKey(member: ESTree.MemberExpression) {
  if (!member.computed) {
    return member.property.type === "Identifier"
      ? member.property.name
      : undefined;
  }
  const key = unwrapped(member.property);
  if (key.type !== "Literal") return undefined;
  const written = keySchema.safeParse(key.value);
  return written.success ? String(written.data) : undefined;
}

/** Whether a value standing as `at` is written where its holder puts it: assigned, updated, deleted. */
function writtenAt(holder: ESTree.Node, at: ESTree.Node) {
  switch (holder.type) {
    case "AssignmentExpression":
    case "ForInStatement":
    case "ForOfStatement":
      return holder.left === at;
    case "UpdateExpression":
      return true;
    case "UnaryExpression":
      return holder.operator === "delete";
    // A target of a destructuring assignment, `[rows[0]] = ...` or `({ a: row.body } = ...)`.
    case "ArrayPattern":
    case "ObjectPattern":
    case "AssignmentPattern":
    case "RestElement":
      return true;
    case "Property":
      return holder.parent.type === "ObjectPattern";
    default:
      return false;
  }
}

/** The function a `return` belongs to: the nearest that holds it. */
function functionOf(node: ESTree.Node) {
  for (let at = node.parent; at !== null; at = at.parent) {
    if (
      at.type === "ArrowFunctionExpression" ||
      at.type === "FunctionExpression" ||
      at.type === "FunctionDeclaration"
    ) {
      return at;
    }
  }
  return undefined;
}

/** A function written in place. */
function inline(
  node: ESTree.Node | undefined
): node is ESTree.ArrowFunctionExpression | ESTree.Function {
  if (node === undefined) return false;
  const value = unwrapped(node);
  return (
    value.type === "ArrowFunctionExpression" ||
    value.type === "FunctionExpression"
  );
}

/** `undefined` or `null`, which hand a promise's value on as it is. */
function nothing(node: ESTree.Node) {
  const value = unwrapped(node);
  return (
    (value.type === "Identifier" && value.name === "undefined") ||
    (value.type === "Literal" && value.value === null)
  );
}

/**
 * Whether a function reads `arguments`, by which its parameters are reached under another name:
 * in its own scope, or in an arrow's within it, which shares it.
 */
function mentionsArguments(scope: Scope): boolean {
  return (
    scope.references.some(
      (reference) => reference.identifier.name === "arguments"
    ) || scope.childScopes.some((inner) => mentionsArguments(inner))
  );
}

/**
 * Whether a file calls the global `eval`, whose code can write any name in reach with no reference
 * the lint can see: every slot text made of a named read in it fails closed (PRG168).
 */
export function callsEval(text: string, scopes: readonly Scope[]) {
  if (!text.includes("eval")) return false;
  return scopes.some((scope) =>
    scope.references.some(
      (reference) =>
        reference.identifier.name === "eval" &&
        (reference.resolved === null || reference.resolved.defs.length === 0)
    )
  );
}

export interface ReadUsesInput {
  readonly resolve: Resolve;
  /** Whether a call is one of this file's slot text sources, which keeps a copy of the words. */
  readonly mints: (call: ESTree.CallExpression) => boolean;
  /**
   * The arguments a named read or a shaper carries the words of (none for a read), where a callee
   * is one that `slotSourceReads` lists; undefined for any other.
   */
  readonly namedRead: (callee: ESTree.Node) => readonly number[] | undefined;
  /** The variables a node declares, from the lint's own scope analysis. */
  readonly declared: (node: ESTree.Node) => readonly Variable[];
  /** The scope a function makes. */
  readonly scopeOf: (node: ESTree.Node) => Scope;
  /** Each name the source's words were read back through, with the parts they were read from. */
  readonly paths: ReadonlyMap<Variable, OnPath>;
}

/**
 * Whether what a named read gave is only read, everywhere this file holds it (decision PRG168, the
 * fourth cold check on batch 5): a positive proof that no word written in code is put into it
 * before its words are made slot text. A value is followed from the read, and every name it is
 * given (a `const`, a destructuring, a loop's or a callback's parameter, `let` and `var` alike),
 * to each place it stands, and each place must only read it: a property of it read (one off the
 * way to the words goes where it will), a method from `readingMethods` called on it (its callbacks'
 * parameters followed in turn, and what it gives, where that can hold the value), an `await`, a
 * test, a comparison, a `typeof`, a template or a `+` that makes new words of it, or handed to one
 * of this file's sources, a shaper (whose result is followed) or `structuredClone`, which copies
 * it. Anything else fails closed: an assignment, an update or a `delete` of it or a part of it, a
 * name given new words, a method not on the list, a call of any other function, a named read's
 * included (a copy goes there instead), a place in an object, an array or a spread, a `return`
 * from anything but a callback of those methods or a function called in place, an export, a
 * throw, `instanceof`, and a function that reads `arguments`.
 */
export class ReadUses {
  readonly #input: ReadUsesInput;
  readonly #checked = new Set<Variable>();
  /** The callbacks written in place a reading method was handed, with what becomes of their returns. */
  readonly #callbacks = new Map<
    ESTree.Node,
    {
      readonly call: ESTree.CallExpression;
      readonly returns: ReadingMethod["returns"];
    }
  >();

  constructor(input: ReadUsesInput) {
    this.#input = input;
  }

  /** Whether the value a node gives is only read, where it stands and every name it is given. */
  value(node: ESTree.Node): boolean {
    return this.#use(node, "whole");
  }

  /** Whether a name for a named read's value is only read, at every place it is named. */
  binding(variable: Variable): boolean {
    if (this.#checked.has(variable)) return true;
    this.#checked.add(variable);
    for (const definition of variable.defs) {
      // A name another module imports is written there, where this lint does not look.
      if (
        definition.type === "Variable" &&
        definition.parent?.parent?.type === "ExportNamedDeclaration"
      ) {
        return false;
      }
      // `arguments` reaches a function's parameters under another name.
      if (
        definition.type === "Parameter" &&
        (definition.node.type === "FunctionExpression" ||
          definition.node.type === "FunctionDeclaration") &&
        mentionsArguments(this.#input.scopeOf(definition.node))
      ) {
        return false;
      }
    }
    const onPath = this.#input.paths.get(variable) ?? "whole";
    for (const reference of variable.references) {
      // Its own declaration, which gives it the value.
      if (
        reference.init ||
        variable.identifiers.some(
          (identifier) => identifier === reference.identifier
        )
      ) {
        continue;
      }
      if (reference.isWrite()) return false;
      if (!this.#use(reference.identifier, onPath)) return false;
    }
    return true;
  }

  /** Whether the place a value stands only reads it: `onPath` says which of its parts matter. */
  #use(node: ESTree.Node, onPath: OnPath): boolean {
    const { at, holder } = outerOf(node);
    if (holder === null) return false;
    switch (holder.type) {
      case "MemberExpression":
        // A property of it read, or it used as a key.
        return holder.object === at ? this.#member(holder, onPath) : true;
      case "CallExpression":
        return holder.callee !== at && this.#handed(holder);
      case "AwaitExpression":
        return this.#use(holder, "whole");
      case "ConditionalExpression":
        return holder.test === at || this.#use(holder, "whole");
      case "LogicalExpression":
        // `x && y` gives `x` only when it is falsy, which no object is.
        return (
          (holder.operator === "&&" && holder.left === at) ||
          this.#use(holder, "whole")
        );
      // A comparison, a sum or new words made of it; `instanceof` asks a function of its own.
      case "BinaryExpression":
        return holder.operator !== "instanceof";
      case "UnaryExpression":
        return holder.operator !== "delete";
      case "TemplateLiteral":
        return holder.parent.type !== "TaggedTemplateExpression";
      case "IfStatement":
      case "WhileStatement":
      case "DoWhileStatement":
        return holder.test === at;
      case "SwitchStatement":
        return holder.discriminant === at;
      case "SwitchCase":
        return holder.test === at;
      case "ExpressionStatement":
        return true;
      case "SequenceExpression":
        return holder.expressions.at(-1) !== at || this.#use(holder, "whole");
      case "AssignmentExpression":
        // `total += row.body.length` stores a new value; `=`, `||=`, `&&=` and `??=` store it.
        return (
          holder.right === at &&
          !["=", "||=", "&&=", "??="].includes(holder.operator)
        );
      case "VariableDeclarator":
        return holder.init === at && this.#declared(holder);
      case "ForOfStatement":
        return holder.right === at && this.#looped(holder);
      case "ForInStatement":
        // Its keys, which are names.
        return holder.right === at;
      case "ReturnStatement":
        return this.#returned(functionOf(holder));
      case "ArrowFunctionExpression":
        return holder.body === at && this.#returned(holder);
      // `typeof rows` in a type: nothing runs.
      case "TSTypeQuery":
        return true;
      default:
        return false;
    }
  }

  /** A property of the value read, or a method of it called. */
  #member(member: ESTree.MemberExpression, onPath: OnPath): boolean {
    const key = memberKey(member);
    const { at, holder } = outerOf(member);
    if (holder === null || writtenAt(holder, at)) return false;
    if (holder.type === "CallExpression" && holder.callee === at) {
      return this.#method(holder, key);
    }
    // A part off the way to the minted words goes where it will.
    if (onPath !== "whole" && key !== undefined && !onPath.has(key)) {
      return true;
    }
    return this.#use(member, "whole");
  }

  /** A method called on the value: one of `readingMethods`, its callbacks and result followed. */
  #method(call: ESTree.CallExpression, name: string | undefined): boolean {
    const method = name === undefined ? undefined : readingMethods.get(name);
    if (method === undefined) return false;
    for (const [index, argument] of call.arguments.entries()) {
      if (argument.type === "SpreadElement") return false;
      const handsValue = index === 0 && method.callbacks !== "none";
      if (!inline(argument)) {
        // A function not written in place would be handed the value, or a part of it.
        if (
          handsValue &&
          !(method.callbacks === "fulfilled" && nothing(argument))
        ) {
          return false;
        }
        continue;
      }
      const fn = unwrapped(argument);
      this.#callbacks.set(fn, { call, returns: method.returns });
      if (handsValue && !this.#parameters(fn)) return false;
    }
    const holds =
      method.callbacks === "fulfilled"
        ? !inline(call.arguments[0])
        : method.holds;
    return !holds || this.#use(call, "whole");
  }

  /** Each parameter of a callback handed the value, followed as a name for it. */
  #parameters(fn: ESTree.Node): boolean {
    return this.#input
      .declared(fn)
      .filter((variable) =>
        variable.defs.some((definition) => definition.type === "Parameter")
      )
      .every((variable) => this.binding(variable));
  }

  /**
   * The value handed to a call: one of this file's sources keeps a copy of its words, a shaper (a
   * named read that carries the words of what it is handed, reviewed in `slotSourceReads` to read
   * and never write them) gives what is followed in turn, since it can be a part of the value
   * (`ownEntry`'s pick), and `structuredClone` copies it. Any other call could write it, a named
   * read among them, and fails closed.
   */
  #handed(call: ESTree.CallExpression): boolean {
    if (this.#input.mints(call)) return true;
    const callee = unwrapped(call.callee);
    const carried = this.#input.namedRead(callee);
    if (carried !== undefined) {
      return carried.length > 0 && this.#use(call, "whole");
    }
    if (callee.type !== "Identifier" || callee.name !== "structuredClone") {
      return false;
    }
    const variable = this.#input.resolve(callee);
    return variable === undefined || variable.defs.length === 0;
  }

  /** Every name a declarator gives the value, the parts of a destructuring included. */
  #declared(declarator: ESTree.VariableDeclarator): boolean {
    const declaration = declarator.parent;
    if (
      declaration.type !== "VariableDeclaration" ||
      declaration.parent.type === "ExportNamedDeclaration"
    ) {
      return false;
    }
    return this.#input
      .declared(declarator)
      .every((variable) => this.binding(variable));
  }

  /** What a `for ... of` loop names each part of the value. */
  #looped(loop: ESTree.ForOfStatement): boolean {
    const { left } = loop;
    if (left.type !== "VariableDeclaration") return false;
    return left.declarations.every((declarator) =>
      this.#input
        .declared(declarator)
        .every((variable) => this.binding(variable))
    );
  }

  /**
   * The value returned by a function: a callback a reading method was handed, into what that call
   * gives where it holds what its callbacks return, or a function written in place and called
   * there, into what that call gives. Any other function's caller could write it.
   */
  #returned(fn: ESTree.Node | undefined): boolean {
    if (fn === undefined) return false;
    const callback = this.#callbacks.get(fn);
    if (callback !== undefined) {
      return callback.returns === "tested" || this.#use(callback.call, "whole");
    }
    const { at, holder } = outerOf(fn);
    return (
      holder?.type === "CallExpression" &&
      holder.callee === at &&
      this.#use(holder, "whole")
    );
  }
}
