/**
 * The one iterative walk over a parsed JSON value (RLY1 to RLY7): the same answers as the recursive
 * forms it replaced, on the catalogue's files, on made-up tool records and on made-up values, and
 * none of their cost. The old forms are written out here as they were, as the oracle, never used
 * by the product.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { JsonValue } from "@core/control-plane/types";
import {
  allocatedAcross,
  headersListing,
} from "@tests/helpers/headers-listing";
import {
  canonicalJson,
  foldJson,
  forEachJsonNode,
  holdsJsonKey,
  isJsonValue,
  jsonRecordOf,
  someJsonNode,
} from "@core/ports/json-walk";
import { fakeToolkits, fakeTools } from "@tests/helpers/fake-composio-tools";

// The forms the walk replaced, word for word (composio/snapshot.ts:416, composio/port.ts:153).
function oldCanonical(value: JsonValue): string {
  const list = z.array(z.json()).safeParse(value);
  if (list.success) return `[${list.data.map(oldCanonical).join(",")}]`;
  const record = z.record(z.string(), z.json()).safeParse(value);
  if (record.success) {
    return `{${Object.keys(record.data)
      .toSorted()
      .map(
        (key) =>
          `${JSON.stringify(key)}:${oldCanonical(record.data[key] ?? null)}`
      )
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

function oldHoldsKey(
  value: JsonValue | undefined,
  keys: ReadonlySet<string>
): boolean {
  const list = z.array(z.json()).safeParse(value);
  if (list.success) return list.data.some((item) => oldHoldsKey(item, keys));
  const record = z.record(z.string(), z.json()).safeParse(value);
  return (
    record.success &&
    Object.entries(record.data).some(
      ([key, child]) => keys.has(key.toLowerCase()) || oldHoldsKey(child, keys)
    )
  );
}

const catalogueFolder = join(
  import.meta.dirname,
  "../../../adapters/apps/composio/catalogue"
);

/**
 * Every shipped catalogue file, parsed, and the fake service's made-up toolkit and tool records as
 * JSON.parse makes them: tool schemas, deep and wide. The repository ships the catalogue empty.
 */
const catalogue: readonly JsonValue[] = [
  ...readdirSync(catalogueFolder)
    .filter((name) => name.endsWith(".json"))
    .map((name) => readFileSync(join(catalogueFolder, name), "utf8")),
  ...[...fakeToolkits, ...fakeTools].map((record) => JSON.stringify(record)),
].map((text, at) => {
  const value: unknown = JSON.parse(text);
  if (!isJsonValue(value)) throw new Error(`record ${String(at)} is not JSON`);
  return value;
});

/** A made-up value from a seed: every kind of leaf, keys in any order, some deep. */
function madeUp(seed: number): JsonValue {
  let state = seed;
  const next = () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state / 2_147_483_648;
  };
  const leafOf = (): JsonValue => {
    const pick = Math.floor(next() * 6);
    if (pick === 0) return null;
    if (pick === 1) return next() > 0.5;
    if (pick === 2) return Math.floor(next() * 1e6) - 5e5;
    if (pick === 3) return next() * 1e3;
    if (pick === 4) return "";
    return `t${String(Math.floor(next() * 1e4))}é"\\\n${"x".repeat(Math.floor(next() * 5))}`;
  };
  const build = (depth: number): JsonValue => {
    if (depth > 6 || next() < 0.25) return leafOf();
    const size = Math.floor(next() * 5);
    if (next() < 0.5)
      return Array.from({ length: size }, () => build(depth + 1));
    const names = ["b", "a", "10", "2", "Z", "_", "é", "s3Key", "contentBytes"];
    return Object.fromEntries(
      Array.from({ length: size }, () => [
        names[Math.floor(next() * names.length)] ?? "k",
        build(depth + 1),
      ])
    );
  };
  return build(0);
}

const madeUpValues = Array.from({ length: 400 }, (_, seed) => madeUp(seed + 1));

describe("isJsonValue", () => {
  it("takes what JSON.parse makes, in place", () => {
    for (const value of [...catalogue, ...madeUpValues]) {
      expect(isJsonValue(value)).toBe(true);
    }
    expect(isJsonValue(JSON.parse('{"a":[1,"b",null,true,{"c":{}}]}'))).toBe(
      true
    );
    expect(isJsonValue(Object.create(null))).toBe(true);
  });

  it("refuses what z.json() refused: undefined, NaN, Infinity, a function, a class; and a cycle", () => {
    const cycle = { self: {} };
    Reflect.set(cycle, "self", cycle);
    for (const value of [
      undefined,
      Number.NaN,
      Infinity,
      () => 1,
      new Date(0),
      new Map(),
      { a: [1, undefined] },
      { a: { b: Symbol("s") } },
    ]) {
      expect(isJsonValue(value)).toBe(false);
      expect(z.json().safeParse(value).success).toBe(false);
    }
    // Stricter than z.json(), which takes a cycle: a walk on an explicit stack would never end.
    expect(isJsonValue(cycle)).toBe(false);
  });
});

describe("someJsonNode", () => {
  it("reads every node in document order with the key it sits under, and stops at the first yes", () => {
    const seen: string[] = [];
    forEachJsonNode({ a: [1, { b: 2 }], c: "d" }, (node, key) => {
      seen.push(`${key ?? "-"}=${JSON.stringify(node)}`);
    });
    expect(seen).toEqual([
      '-={"a":[1,{"b":2}],"c":"d"}',
      'a=[1,{"b":2}]',
      "-=1",
      '-={"b":2}',
      "b=2",
      'c="d"',
    ]);
    let visited = 0;
    expect(
      someJsonNode([1, 2, 3, 4], () => {
        visited += 1;
        return visited === 2;
      })
    ).toBe(true);
    expect(visited).toBe(2);
  });

  it("finds the same keys the recursive form found, on every catalogue file and made-up value", () => {
    const keys = new Set(["s3key", "contentbytes", "required", "type"]);
    for (const value of [...catalogue, ...madeUpValues]) {
      expect(holdsJsonKey(value, keys)).toBe(oldHoldsKey(value, keys));
    }
    expect(holdsJsonKey({ a: [{ S3Key: "k" }] }, new Set(["s3key"]))).toBe(
      true
    );
    expect(holdsJsonKey(undefined, new Set(["s3key"]))).toBe(false);
  });

  // The recursive forms gave up on a whole value with one undefined in it, so found nothing.
  it("still finds a key beside a field that holds undefined", () => {
    const value = { file: { contentBytes: "AAAA" } };
    Reflect.set(value, "note", undefined);
    expect(Object.keys(value)).toContain("note");
    expect(holdsJsonKey(value, new Set(["contentbytes"]))).toBe(true);
  });

  it("walks a value nested far deeper than a call stack holds", () => {
    let deep: JsonValue = { s3key: "k" };
    for (let at = 0; at < 200_000; at += 1) deep = [deep];
    expect(holdsJsonKey(deep, new Set(["s3key"]))).toBe(true);
    expect(canonicalJson(deep).length).toBe(400_000 + '{"s3key":"k"}'.length);
  });
});

describe("canonicalJson", () => {
  it("writes byte for byte what the recursive form wrote, on every catalogue file and made-up value", () => {
    for (const value of [...catalogue, ...madeUpValues]) {
      expect(canonicalJson(value)).toBe(oldCanonical(value));
    }
  });

  // RLY63: an own `__proto__` key, as `JSON.parse` keeps one, is left out at every depth, as the
  // recursive form's `z.record` left it out, so a stored schema hash never changes with the path
  // its input came by.
  it("leaves an own __proto__ key out at every depth, as the recursive form did", () => {
    const value: unknown = JSON.parse(
      '{"b":1,"__proto__":{"x":1},"a":[{"__proto__":2,"c":"d"}]}'
    );
    if (!isJsonValue(value)) throw new Error("not JSON");
    expect(Object.keys(jsonRecordOf(value) ?? {})).toContain("__proto__");
    expect(canonicalJson(value)).toBe('{"a":[{"c":"d"}],"b":1}');
    expect(canonicalJson(value)).toBe(oldCanonical(value));
    expect(canonicalJson(z.json().parse(value))).toBe(canonicalJson(value));
  });

  it("sorts keys at every depth in code-unit order and writes leaves as JSON does", () => {
    expect(
      canonicalJson({ b: [{ z: 1, a: "x" }], a: null, "10": 1.5, "2": true })
    ).toBe('{"10":1.5,"2":true,"a":null,"b":[{"a":"x","z":1}]}');
    expect(canonicalJson("é\n")).toBe(JSON.stringify("é\n"));
  });
});

describe("foldJson", () => {
  it("rebuilds a value as it was, keys in their own order, __proto__ kept as a key", () => {
    const value: unknown = JSON.parse(
      '{"b":1,"__proto__":{"x":1},"a":[{"c":"d"},[]]}'
    );
    if (!isJsonValue(value)) throw new Error("not JSON");
    const rebuilt = foldJson<JsonValue>(value, {
      leaf: (leaf) => leaf,
      list: (items) => items,
      record: (entries) => Object.fromEntries(entries),
    });
    expect(JSON.stringify(rebuilt)).toBe(JSON.stringify(value));
    expect(Object.keys(jsonRecordOf(rebuilt) ?? {})).toEqual([
      "b",
      "__proto__",
      "a",
    ]);
  });
});

describe("what a walk costs (the memory kill of 2026-12-04)", () => {
  // Measured on the recursive form: one key walk over one 1,000-header listing allocated 487 MB
  // (z.json() copying every subtree at every level); the incident's chain of walks grew a live heap
  // by 431 MB in 0.86 s. The same walk here allocates about 2.3 MB.
  it("walks two 1,000-header listings for keys, every node and rebuilt, allocating under 32 MB", async () => {
    const listings = [headersListing(1000), headersListing(1000, "sent")];
    // About 0.7 MB each on the wire, as the reader measured.
    for (const listing of listings) {
      const size = JSON.stringify(listing).length;
      expect(size).toBeGreaterThan(600_000);
      expect(size).toBeLessThan(900_000);
    }
    const keys = new Set(["s3key", "contentbytes"]);
    let nodes = 0;
    const allocated = await allocatedAcross(() => {
      for (const listing of listings) {
        expect(holdsJsonKey(listing, keys)).toBe(false);
        forEachJsonNode(listing, () => {
          nodes += 1;
        });
        foldJson<JsonValue>(listing, {
          leaf: (leaf) => leaf,
          list: (items) => items,
          record: (entries) => Object.fromEntries(entries),
        });
      }
    });
    expect(nodes).toBeGreaterThan(30_000);
    expect(allocated).toBeLessThan(32 * 1024 * 1024);
  });
});
