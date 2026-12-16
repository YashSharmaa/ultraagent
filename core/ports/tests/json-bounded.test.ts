/**
 * RLY61: an answer past the read cap, read as it streams with its first part kept. Where nothing is
 * left out it is `JSON.parse`'s value exactly, however the text is cut into pieces; what is not
 * JSON is no value, as `JSON.parse` refuses it; past what is kept, the root object's envelope is
 * still kept, the read says it is cut, and every key and text head reaches the scan. Made-up data.
 */
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { BoundedJsonReader } from "../json-bounded";
import { jsonRecordOf } from "../json-walk";
import { readJsonKeepingFirst } from "../read-body";

/** An answer streamed in chunks of `chunk` bytes. */
function streamOf(text: string, chunk: number) {
  const bytes = new TextEncoder().encode(text);
  let at = 0;
  return new Response(
    new ReadableStream<Uint8Array>({
      pull(controller) {
        if (at >= bytes.length) {
          controller.close();
          return;
        }
        controller.enqueue(bytes.slice(at, at + chunk));
        at += chunk;
      },
    })
  );
}

/** How many characters two texts share from their start. */
function sharedStart(one: string, other: string) {
  let at = 0;
  while (at < one.length && one[at] === other[at]) at += 1;
  return at;
}

function readIn(text: string, size: number, keepChars = 1_000_000) {
  const reader = new BoundedJsonReader(keepChars);
  for (let at = 0; at < text.length; at += size) {
    reader.push(text.slice(at, at + size));
  }
  return reader.end();
}

const valid = [
  "0",
  "-0.5e+3",
  "1E-2",
  '"a\\"b\\\\c\\/d\\b\\f\\n\\r\\t\\u003c\\u00e9\\ud83d\\ude00 é 😀"',
  "true",
  "false",
  "null",
  " [ ] ",
  "{}",
  '[1,[2,[3,{"a":[]}]],"x",null,false]',
  '{"__proto__":{"polluted":true},"a":1}',
  '{"a":1,"b":2,"a":3}',
  '{"":"empty key","constructor":"c","toString":1}',
  '\t\r\n{"deep":{"er":{"est":[{"k":"v"}]}}}\n',
];

const invalid = [
  "",
  "   ",
  "[1,]",
  '{"a":1,}',
  "{,}",
  "01",
  "1.",
  ".5",
  "+1",
  "1e",
  "-",
  "tru",
  "nul",
  "[1 2]",
  '{"a" 1}',
  '{"a":}',
  "{1:2}",
  '"\\x"',
  '"\\u12g4"',
  '"raw\ttab"',
  '"open',
  "[1]]",
  "[1] 2",
  "{}{}",
  "1e400",
  "'single'",
];

describe("a JSON answer read as it streams (RLY61)", () => {
  it("reads every value whole as JSON.parse does, in pieces of any size", () => {
    for (const text of valid) {
      for (const size of [1, 2, 3, 7, text.length]) {
        const read = readIn(text, size);
        expect(read.cut).toBe(false);
        expect(read.value).toStrictEqual(JSON.parse(text));
      }
    }
  });

  it("keeps __proto__ as the object's own key, as JSON.parse does, and never its prototype", () => {
    const read = readIn('{"__proto__":{"polluted":true}}', 4);
    expect(Object.getPrototypeOf(read.value)).toBe(Object.prototype);
    expect(Object.keys(jsonRecordOf(read.value) ?? {})).toEqual(["__proto__"]);
    expect(Object.prototype).not.toHaveProperty("polluted");
  });

  it("gives no value for what JSON.parse refuses", () => {
    for (const text of invalid) {
      let refused: boolean;
      try {
        const parsed: unknown = JSON.parse(text);
        // Parsed, but no JSON value we take (a number past what a double holds).
        refused = !Number.isFinite(parsed);
      } catch {
        refused = true;
      }
      expect({ text, refused }).toEqual({ text, refused: true });
      for (const size of [1, 3, text.length || 1]) {
        expect({ text, value: readIn(text, size).value }).toEqual({
          text,
          value: undefined,
        });
      }
    }
  });

  it("keeps the first part, then only the envelope's own leaves, says it is cut, and scans it all", () => {
    const items = Array.from({ length: 2_000 }, (_, at) => ({
      id: `item-${String(at)}`,
      note: "x".repeat(50),
    }));
    const text = JSON.stringify({
      data: { items, tail: { s3url: "https://far.example/f" } },
      error: null,
      log_id: "log_1",
      later: { nested: "dropped" },
      result_type: "completed",
    });
    const keys: string[] = [];
    const heads: string[] = [];
    const reader = new BoundedJsonReader(2_000, {
      key: (key) => keys.push(key),
      text: (head) => heads.push(head),
    });
    for (let at = 0; at < text.length; at += 4096) {
      reader.push(text.slice(at, at + 4096));
    }
    const read = reader.end();
    expect(read.cut).toBe(true);
    const value = z
      .object({
        data: z.object({ items: z.array(z.json()), tail: z.json().optional() }),
        error: z.null(),
        log_id: z.string(),
        later: z.json(),
        result_type: z.string(),
      })
      .parse(read.value);
    expect(value.error).toBeNull();
    expect(value.log_id).toBe("log_1");
    expect(value.result_type).toBe("completed");
    // A container past what is kept stays, empty: never taken for one that was not there.
    expect(value.later).toEqual({});
    expect(value.data.tail).toBeUndefined();
    const kept = JSON.stringify(value.data);
    expect(kept.length).toBeLessThan(4_000);
    // What is kept is the answer's own start, about as long as was asked.
    expect(sharedStart(kept, JSON.stringify({ items }))).toBeGreaterThan(1_900);
    // Every key and text, kept or not.
    expect(keys).toContain("s3url");
    expect(keys.filter((key) => key === "id")).toHaveLength(2_000);
    expect(heads).toContain("https://far.example/f");
  });

  it("cuts one long text to what is kept, and hands the scan its head alone", () => {
    const heads: string[] = [];
    const reader = new BoundedJsonReader(100, {
      text: (head) => heads.push(head),
    });
    reader.push(JSON.stringify({ data: "y".repeat(10_000) }));
    const read = reader.end();
    expect(read.cut).toBe(true);
    // `{` 2 and `"data":` 7 of the 100 kept before it: 91 of its characters.
    expect(z.object({ data: z.string() }).parse(read.value).data).toBe(
      "y".repeat(91)
    );
    expect(heads[0]).toHaveLength(2048);
  });
});

describe("an answer read whole where it fits, and its first part past the cap (RLY61)", () => {
  const tooLarge = { code: "apps.too_large", message: "Too large." };

  it("reads a body under the cap whole, and one past it as its first part, and fails past the scan limit", async () => {
    const small = JSON.stringify({ data: { a: [1, 2, 3] }, log_id: "l" });
    const whole: unknown = JSON.parse(small);
    expect(
      await readJsonKeepingFirst(streamOf(small, 5), {
        maxBytes: 1024,
        scanBytes: 4096,
        keepChars: 100,
        scan: {},
        tooLarge,
      })
    ).toEqual({ value: whole, cut: false });
    // A character of several bytes split across chunks reads whole.
    const large = JSON.stringify({
      data: Array.from({ length: 500 }, () => "é😀"),
      log_id: "l",
    });
    const read = await readJsonKeepingFirst(streamOf(large, 7), {
      maxBytes: 256,
      scanBytes: 1_000_000,
      keepChars: 120,
      scan: {},
      tooLarge,
    });
    expect(read.cut).toBe(true);
    const kept = z
      .object({ data: z.array(z.string()), log_id: z.string() })
      .parse(read.value);
    expect(kept.log_id).toBe("l");
    expect(kept.data[0]).toBe("é😀");
    let seen = 0;
    await expect(
      readJsonKeepingFirst(streamOf(large, 64), {
        maxBytes: 256,
        scanBytes: 1024,
        keepChars: 120,
        scan: {},
        tooLarge,
        noteBytes: (bytes) => {
          seen = bytes;
        },
      })
    ).rejects.toMatchObject({ code: "apps.too_large" });
    expect(seen).toBeGreaterThan(1024);
    expect(seen).toBeLessThanOrEqual(1024 + 64);
  });
});
