/**
 * The shared walk at its edges (RLY1): a value 2,000 levels deep, as `JSON.parse` makes it, read by
 * every reader with a key found at the bottom, the canonical text written by hand for the same
 * shape, and every string cleaned; and a shared reference, which `JSON.parse` never makes, walked
 * twice without a loop or a missed key.
 */
import { describe, expect, it } from "vitest";
import type { JsonValue } from "@core/control-plane/types";
import {
  canonicalJson,
  holdsJsonKey,
  isJsonValue,
  jsonTextOf,
  mapJsonStrings,
} from "@core/ports/json-walk";
import { cacheAsksIn } from "@core/ports/llm-cache";
import { untrustedFields } from "@core/safety/untrusted";
import { allocatedAcross } from "@tests/helpers/headers-listing";

const depth = 2000;
const leaf = '{"cache_control":{"ttl":"1h"},"S3_Key":"k"}';

/** `depth` levels, an object of `{b, a}` over a list of `[inner, 1]`, as text. */
function deepText() {
  let text = leaf;
  for (let at = 0; at < depth; at += 1) {
    text = at % 2 === 0 ? `{"b":${text},"a":"x"}` : `[${text},1]`;
  }
  return text;
}

/** The same shape with every object's keys in code-unit order, as `canonicalJson` writes it. */
function sortedText() {
  let text = '{"S3_Key":"k","cache_control":{"ttl":"1h"}}';
  for (let at = 0; at < depth; at += 1) {
    text = at % 2 === 0 ? `{"a":"x","b":${text}}` : `[${text},1]`;
  }
  return text;
}

function parsedDeep(): JsonValue {
  const value: unknown = JSON.parse(deepText());
  if (!isJsonValue(value)) throw new Error("not JSON");
  return value;
}

// RLY63: what a walk reads as a container is an array or a plain object, as its header says and
// as `isJsonValue` reads one; an instance of a class is a leaf, never walked into.
/** An instance of a class, which the walk reads as a leaf, never a container of JSON. */
class Made {
  [key: string]: JsonValue;
  s3_key = "k";
}

describe("what the walk reads as an object", () => {
  it("reads a plain object, and one with no prototype, and no instance of a class", () => {
    const bare: JsonValue = { __proto__: null, s3_key: "k" };
    const keys = new Set(["s3_key"]);
    expect(Object.getPrototypeOf(bare)).toBeNull();
    expect(holdsJsonKey({ s3_key: "k" }, keys)).toBe(true);
    expect(holdsJsonKey(bare, keys)).toBe(true);
    expect(holdsJsonKey(new Made(), keys)).toBe(false);
    expect(jsonTextOf(new Made())).toBeUndefined();
  });
});

describe("the walk 2,000 levels deep", () => {
  it("is JSON, and every reader finds the key at the bottom", () => {
    const value = parsedDeep();
    expect(holdsJsonKey(value, new Set(["s3_key"]))).toBe(true);
    expect(holdsJsonKey(value, new Set(["absent"]))).toBe(false);
    expect(cacheAsksIn(value).ttls).toEqual(["1h"]);
  });

  it("writes the canonical text for the shape, and cleans every string and no key", () => {
    const value = parsedDeep();
    expect(canonicalJson(value)).toBe(sortedText());
    const cleaned = mapJsonStrings(value, (text) => `<${text}>`);
    expect(JSON.stringify(cleaned)).toBe(
      deepText()
        .replaceAll('"x"', '"<x>"')
        .replace('"k"', '"<k>"')
        .replace('"1h"', '"<1h>"')
    );
  });
});

/**
 * A numeric answer as an app hands one back (a sheet's values): 20,000 rows of ten numbers and two
 * strings, about 2.7 MB on the wire. Its leaves are mostly numbers, where a failed `z.string()`
 * parse per leaf allocated 188 MB in one cleaning (the cold check, 2026-12-04).
 */
function numericAnswer(): JsonValue {
  const value: unknown = JSON.parse(
    JSON.stringify({
      values: Array.from({ length: 20_000 }, (_, row) => [
        ...Array.from(
          { length: 10 },
          (_cell, column) => row * 10 + column + 0.5
        ),
        `name ${String(row)}`,
        "x".repeat(40),
      ]),
    })
  );
  if (!isJsonValue(value)) throw new Error("not JSON");
  return value;
}

describe("a numeric answer", () => {
  it("reads its text leaves alone, and no number, flag, null or container as text", () => {
    expect(jsonTextOf("a")).toBe("a");
    expect(jsonTextOf("")).toBe("");
    const notText: JsonValue[] = [
      0,
      1.5,
      true,
      false,
      null,
      [],
      {},
      ["a"],
      { a: "b" },
    ];
    for (const value of notText) {
      expect(jsonTextOf(value)).toBeUndefined();
    }
    expect(jsonTextOf(undefined)).toBeUndefined();
  });

  it("is cleaned whole, every string and no number touched, under 64 MB allocated", async () => {
    const value = numericAnswer();
    let cleaned: JsonValue = null;
    const allocated = await allocatedAcross(() => {
      cleaned = untrustedFields(value, (text) => `<${text}>`);
    });
    expect(JSON.stringify(cleaned)).toBe(
      JSON.stringify(value).replaceAll(/"([^"]*)"/gu, (whole, text: string) =>
        whole === '"values"' ? whole : `"<${text}>"`
      )
    );
    expect(allocated).toBeLessThan(64 * 1024 * 1024);
  });
});

describe("a shared reference, which JSON.parse never makes", () => {
  it("is walked twice, with its key found and no loop", () => {
    const shared = { s3key: "k" };
    const value: JsonValue = { left: shared, right: shared };
    expect(holdsJsonKey(value, new Set(["s3key"]))).toBe(true);
    expect(canonicalJson(value)).toBe(
      '{"left":{"s3key":"k"},"right":{"s3key":"k"}}'
    );
    expect(JSON.stringify(mapJsonStrings(value, (text) => `<${text}>`))).toBe(
      '{"left":{"s3key":"<k>"},"right":{"s3key":"<k>"}}'
    );
  });
});
