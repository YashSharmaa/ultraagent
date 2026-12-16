/**
 * The one walk over a JSON value that is already parsed (RLY1): an explicit stack, no recursion, no
 * copy, and no schema over a subtree. A value is checked once where it comes in (`isJsonValue`,
 * which a wire's own parse calls), and every reader after that walks it in place. The walks it
 * replaced re-validated and copied the whole subtree with `z.json()` at every level, so their work
 * grew with nodes times depth: one key walk over a 1,000-header Outlook listing allocated 487 MB,
 * where this one allocates about 2 MB (`tests/json-walk.test.ts` holds it).
 *
 * What counts as a container is what `z.json()` read as one: an array, or a plain object (its
 * prototype `Object.prototype` or null), which `isJsonRecord` checks by its prototype (RLY63).
 * Anything else, an instance of a class included, is a leaf. A key whose value is `undefined`,
 * which JSON cannot hold, is passed over as `JSON.stringify` passes it over, and an array's
 * `undefined` reads as null, as JSON writes it; the old walks gave up on the whole value instead,
 * and so found nothing in it at all.
 */
import { z } from "zod";
import type { JsonValue } from "../control-plane/types";

type JsonList = readonly JsonValue[];
type JsonRecord = Readonly<Record<string, JsonValue>>;

/** A text leaf, read as it is. */
const textSchema = z.string();

/**
 * Whether a JSON value is a plain object: what `JSON.parse` makes for `{}` (its prototype
 * `Object.prototype`), or one made with none, and never a list, a leaf or an instance of a class.
 */
function isJsonRecord(value: JsonValue): value is JsonRecord {
  if (value === null || Array.isArray(value)) return false;
  // A leaf's prototype is its own kind's (`String.prototype` and the rest), never either of these.
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * A JSON value's text, or undefined for anything else, with no failed parse on the way: a schema
 * that fails builds an error, and one per number, flag or container across a numeric answer (a
 * sheet's values, a CRM's figures) allocated about 190 times the answer's own size.
 */
export function jsonTextOf(value: JsonValue | undefined): string | undefined {
  if (
    value === undefined ||
    value === null ||
    value === true ||
    value === false ||
    Number.isFinite(value) ||
    Array.isArray(value) ||
    isJsonRecord(value)
  ) {
    return undefined;
  }
  return textSchema.safeParse(value).data;
}

/** A JSON value's object, read in place, or undefined for anything else. */
export function jsonRecordOf(
  value: JsonValue | undefined
): JsonRecord | undefined {
  return value !== undefined && isJsonRecord(value) ? value : undefined;
}

/** One node the walk has still to read, with the key it sits under. */
interface Pending {
  readonly node: JsonValue;
  readonly key: string | undefined;
}

/**
 * Whether a value is JSON, read in place: strings, finite numbers, booleans, null, arrays and plain
 * objects of the same, each container reached once. What `z.json()` accepts, without its copy, and
 * stricter: a cycle, which it takes, and a container reached twice (one object shared by two keys),
 * are refused, since text can hold neither. `JSON.parse` never makes either; this is the one check
 * where a parsed body comes in, and a value our own code built from a shared constant fails here.
 */
export function isJsonValue(value: unknown): value is JsonValue {
  // No schema per node: a failed parse makes an error of its own, at every container it meets.
  const seen = new Set<unknown>();
  const stack: unknown[] = [value];
  while (stack.length > 0) {
    const node = stack.pop();
    if (node === null || node === true || node === false) continue;
    if (Number.isFinite(node)) continue;
    if (node === undefined || seen.has(node)) return false;
    if (Array.isArray(node)) {
      seen.add(node);
      for (const item of node) stack.push(item);
      continue;
    }
    const proto: unknown = Object.getPrototypeOf(node);
    if (proto === Object.prototype || proto === null) {
      seen.add(node);
      for (const item of Object.values(node)) stack.push(item);
      continue;
    }
    // Text is the one leaf left: in JSON every node that reaches here is one, so this never fails
    // on a parsed body, and a failure (which makes an error) only ever ends the check.
    if (!textSchema.safeParse(node).success) return false;
  }
  return true;
}

/**
 * Every node, in document order, with the key it sits under (undefined for the root and for an
 * array's items), until `test` says yes. The answer is whether it did.
 */
export function someJsonNode(
  value: JsonValue | undefined,
  test: (node: JsonValue, key: string | undefined) => boolean
): boolean {
  if (value === undefined) return false;
  const stack: Pending[] = [{ node: value, key: undefined }];
  for (let next = stack.pop(); next !== undefined; next = stack.pop()) {
    if (test(next.node, next.key)) return true;
    if (Array.isArray(next.node)) {
      // Pushed last first, so the first item is read first.
      for (let at = next.node.length - 1; at >= 0; at -= 1) {
        stack.push({ node: next.node[at] ?? null, key: undefined });
      }
      continue;
    }
    const record = jsonRecordOf(next.node);
    if (record === undefined) continue;
    const entries = Object.entries(record);
    for (let at = entries.length - 1; at >= 0; at -= 1) {
      const entry = entries[at];
      // A key whose value is undefined, which JSON cannot hold, is passed over.
      if (entry?.[1] !== undefined) {
        stack.push({ node: entry[1], key: entry[0] });
      }
    }
  }
  return false;
}

/** Every node, in document order, with the key it sits under. */
export function forEachJsonNode(
  value: JsonValue | undefined,
  visit: (node: JsonValue, key: string | undefined) => void
) {
  someJsonNode(value, (node, key) => {
    visit(node, key);
    return false;
  });
}

/** Whether any object at any depth holds one of these keys, read in lower case. */
export function holdsJsonKey(
  value: JsonValue | undefined,
  lowerKeys: ReadonlySet<string>
) {
  return someJsonNode(
    value,
    (_node, key) => key !== undefined && lowerKeys.has(key.toLowerCase())
  );
}

/** How a fold puts a value back together, from its leaves up. */
export interface JsonFold<T> {
  /** A string, number, boolean, null, or anything that is not an array or a plain object. */
  readonly leaf: (value: JsonValue) => T;
  /** An array's items, folded, in order. */
  readonly list: (items: T[]) => T;
  /** An object's entries, folded, in its own key order; a key whose value is undefined is left out. */
  readonly record: (entries: [string, T][]) => T;
  /**
   * Folds an array whole without going into it; absent, or where it gives back undefined for that
   * array, the array is gone into. Called as the walk reaches the array, in document order.
   */
  readonly listWhole?: (items: JsonList) => T | undefined;
}

/** One array or object being folded: what is left to read of it, and what it has folded so far. */
type Frame<T> =
  | {
      readonly kind: "list";
      readonly items: JsonList;
      at: number;
      readonly done: T[];
    }
  | {
      readonly kind: "record";
      readonly entries: readonly (readonly [string, JsonValue])[];
      at: number;
      readonly done: [string, T][];
    };

/**
 * A value folded from its leaves up, on an explicit stack, so no depth runs out of call stack. An
 * array's undefined reads as null; a key whose value is undefined is left out.
 */
export function foldJson<T>(value: JsonValue, fold: JsonFold<T>): T {
  const start = (
    node: JsonValue
  ): { readonly done: T } | { readonly frame: Frame<T> } => {
    if (Array.isArray(node)) {
      const whole = fold.listWhole?.(node);
      return whole === undefined
        ? { frame: { kind: "list", items: node, at: 0, done: [] } }
        : { done: whole };
    }
    const record = jsonRecordOf(node);
    if (record === undefined) return { done: fold.leaf(node) };
    return {
      frame: {
        kind: "record",
        entries: Object.entries(record),
        at: 0,
        done: [],
      },
    };
  };
  const first = start(value);
  if ("done" in first) return first.done;
  const stack: Frame<T>[] = [first.frame];
  for (let top = stack.at(-1); top !== undefined; top = stack.at(-1)) {
    const size = top.kind === "list" ? top.items.length : top.entries.length;
    if (top.at < size) {
      const index = top.at;
      top.at += 1;
      const entry = top.kind === "record" ? top.entries[index] : undefined;
      // A key whose value is undefined, which JSON cannot hold, is left out.
      if (top.kind === "record" && entry?.[1] === undefined) continue;
      const child =
        top.kind === "list" ? (top.items[index] ?? null) : (entry?.[1] ?? null);
      const started = start(child);
      if ("frame" in started) {
        stack.push(started.frame);
      } else if (top.kind === "list") {
        top.done.push(started.done);
      } else {
        top.done.push([entry?.[0] ?? "", started.done]);
      }
      continue;
    }
    stack.pop();
    const folded =
      top.kind === "list" ? fold.list(top.done) : fold.record(top.done);
    const parent = stack.at(-1);
    if (parent === undefined) return folded;
    if (parent.kind === "list") parent.done.push(folded);
    else parent.done.push([parent.entries[parent.at - 1]?.[0] ?? "", folded]);
  }
  throw new Error("A fold ended with nothing on its stack.");
}

/** Code-unit order, as `toSorted()` puts strings. */
const byKey = (
  [a]: readonly [string, string],
  [b]: readonly [string, string]
) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * One text for a value however its keys were ordered: keys sorted at every depth, each key and leaf
 * as `JSON.stringify` writes it, no spaces. Byte for byte what the recursive form wrote, on every
 * value that form could read, an own `__proto__` key included (RLY63): that form read each level
 * with `z.record`, which leaves such a key out, so it is left out here too, at every depth, and a
 * schema hash (`schemaHashOf`) is the same text whether its input came through `z.json()`, which
 * drops it too, or straight from `JSON.parse`, which keeps it as an own key.
 */
export function canonicalJson(value: JsonValue): string {
  return foldJson<string>(value, {
    leaf: (leaf) => JSON.stringify(leaf),
    list: (items) => `[${items.join(",")}]`,
    record: (entries) =>
      `{${entries
        .filter(([key]) => key !== "__proto__")
        .toSorted(byKey)
        .map(([key, text]) => `${JSON.stringify(key)}:${text}`)
        .join(",")}}`,
  });
}

/** A JSON value rebuilt with each string put through `clean`: keys and the rest as they were. */
export function mapJsonStrings(
  value: JsonValue,
  clean: (text: string) => string
): JsonValue {
  return foldJson<JsonValue>(value, {
    leaf: (leaf) => {
      const text = jsonTextOf(leaf);
      return text === undefined ? leaf : clean(text);
    },
    list: (items) => items,
    // As `Object.fromEntries` builds it: `__proto__` stays a key.
    record: (entries) => Object.fromEntries(entries),
  });
}
