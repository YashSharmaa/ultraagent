/**
 * The ledger's digest against node:crypto's own HMAC-SHA-256 (the convergence cold check on batch
 * 7b, brought in from its probe `tests/cold3/hmac-probe.test.ts`): core's HMAC, written with no Node
 * builtin as the layer law asks, agrees with createHmac on RFC 4231's vectors and across key and
 * message lengths, encodes words as UTF-8 as Node does (a lone surrogate as U+FFFD on both sides,
 * so the two digest alike, a collision no forged text gains from), and splits paragraphs as the door
 * and the route read them. A guard that the ledger stays HMAC-SHA-256 as PRG266 says: it held on
 * the tree as the cold check found it.
 */
import { createHmac, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  hmacSha256Hex,
  sessionParagraphDigests,
  sessionParagraphs,
  sessionWordsDigest,
} from "@core/ports/session-words";

const hexBytes = (hex: string) =>
  Uint8Array.from(hex.match(/../gu) ?? [], (pair) => Number.parseInt(pair, 16));
const ascii = (text: string) => Uint8Array.from(Buffer.from(text, "latin1"));
const node = (key: Uint8Array, message: Uint8Array) =>
  createHmac("sha256", key).update(message).digest("hex");
const nodeWords = (key: Uint8Array, words: string) =>
  `swk-${createHmac("sha256", key).update(words, "utf8").digest("hex")}`;

/** Deterministic pseudo-random bytes (xorshift), so a failure is reproducible. */
function prng(seed: number) {
  let state = seed >>> 0 || 1;
  return () => {
    state ^= state << 13;
    state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    return state;
  };
}
function bytesOf(length: number, seed: number) {
  const next = prng(seed);
  return Uint8Array.from({ length }, () => next() & 0xff);
}

describe("RFC 4231 vectors", () => {
  const cases: {
    name: string;
    key: Uint8Array;
    data: Uint8Array;
    mac: string;
    truncate?: number;
  }[] = [
    {
      name: "tc1",
      key: hexBytes("0b".repeat(20)),
      data: ascii("Hi There"),
      mac: "b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7",
    },
    {
      name: "tc2",
      key: ascii("Jefe"),
      data: ascii("what do ya want for nothing?"),
      mac: "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843",
    },
    {
      name: "tc3",
      key: hexBytes("aa".repeat(20)),
      data: hexBytes("dd".repeat(50)),
      mac: "773ea91e36800e46854db8ebd09181a72959098b3ef8c122d9635514ced565fe",
    },
    {
      name: "tc4",
      key: hexBytes("0102030405060708090a0b0c0d0e0f10111213141516171819"),
      data: hexBytes("cd".repeat(50)),
      mac: "82558a389a443c0ea4cc819899f2083a85f0faa3e578f8077a2e3ff46729665b",
    },
    {
      name: "tc5 (truncated to 128 bits)",
      key: hexBytes("0c".repeat(20)),
      data: ascii("Test With Truncation"),
      mac: "a3b6167473100ee06e0c796c2955552b",
      truncate: 32,
    },
    {
      name: "tc6",
      key: hexBytes("aa".repeat(131)),
      data: ascii("Test Using Larger Than Block-Size Key - Hash Key First"),
      mac: "60e431591ee0b67f0d8a26aacbf5b77f8e0bc6213728c5140546040f0ee37f54",
    },
    {
      name: "tc7",
      key: hexBytes("aa".repeat(131)),
      data: ascii(
        "This is a test using a larger than block-size key and a larger than block-size data. The key needs to be hashed before being used by the HMAC algorithm."
      ),
      mac: "9b09ffa71b942fcb27635fbcd5b0e944bfdc63644f0713938a7f51535c3a35e2",
    },
  ];
  it.each(cases)("$name", (testCase) => {
    const ours = hmacSha256Hex(testCase.key, testCase.data);
    const mac = testCase.truncate ? ours.slice(0, testCase.truncate) : ours;
    expect(mac).toBe(testCase.mac);
    expect(ours).toBe(node(testCase.key, testCase.data));
  });
});

describe("core HMAC vs node:crypto over key and message lengths", () => {
  it("keys 0,1,63,64,65,131,1000 x messages 0,55,56,63,64,65,119,120,100000", () => {
    const keyLengths = [0, 1, 31, 32, 63, 64, 65, 131, 1000];
    const messageLengths = [0, 55, 56, 63, 64, 65, 119, 120, 100_000];
    const mismatches: string[] = [];
    let compared = 0;
    for (const keyLength of keyLengths) {
      for (const messageLength of messageLengths) {
        const key = bytesOf(keyLength, keyLength * 7919 + 1);
        const message = bytesOf(messageLength, messageLength * 104_729 + 3);
        compared += 1;
        if (hmacSha256Hex(key, message) !== node(key, message)) {
          mismatches.push(
            `key ${String(keyLength)} msg ${String(messageLength)}`
          );
        }
      }
    }
    expect(compared).toBe(81);
    expect(mismatches).toEqual([]);
  });

  it("every message length 0..300 under keys of 0, 32, 64, 65 and 200 bytes", () => {
    const mismatches: string[] = [];
    for (const keyLength of [0, 32, 64, 65, 200]) {
      const key = bytesOf(keyLength, 17 + keyLength);
      for (let length = 0; length <= 300; length += 1) {
        const message = bytesOf(length, 1000 + length);
        if (hmacSha256Hex(key, message) !== node(key, message)) {
          mismatches.push(`key ${String(keyLength)} msg ${String(length)}`);
        }
      }
    }
    expect(mismatches).toEqual([]);
  });

  it("random keys and messages from crypto.randomBytes (2,000 pairs)", () => {
    const mismatches: string[] = [];
    for (let index = 0; index < 2000; index += 1) {
      const key = new Uint8Array(randomBytes(index % 140));
      const message = new Uint8Array(randomBytes((index * 37) % 700));
      if (hmacSha256Hex(key, message) !== node(key, message)) {
        mismatches.push(`${String(key.length)}/${String(message.length)}`);
      }
    }
    expect(mismatches).toEqual([]);
  });

  it("a key that is a view into a larger buffer (byteOffset != 0)", () => {
    const backing = bytesOf(200, 5);
    const view = backing.subarray(13, 13 + 40);
    const message = bytesOf(77, 9);
    expect(hmacSha256Hex(view, message)).toBe(node(view, message));
  });
});

describe("sessionWordsDigest over strings", () => {
  const key = bytesOf(32, 42);
  const longKey = bytesOf(131, 43);

  it("refuses a key under 32 bytes", () => {
    expect(() => sessionWordsDigest(new Uint8Array(31), "x")).toThrow(
      "at least 32 bytes"
    );
    expect(() => sessionWordsDigest(new Uint8Array(0), "x")).toThrow(
      "at least 32 bytes"
    );
  });

  it("multi-byte UTF-8 (2, 3 and 4 byte characters) and U+0000", () => {
    const samples = [
      "",
      "\u0000",
      "a\u0000b",
      "\u0000".repeat(64),
      "é",
      "é".repeat(28),
      "é".repeat(32),
      "€",
      "€".repeat(19),
      "€".repeat(21),
      "😀",
      "😀".repeat(14),
      "😀".repeat(16),
      "नमस्ते दुनिया",
      "مرحبا بالعالم",
      "你好，世界",
      "é", // combining
      "﻿bom",
      "  ",
    ];
    const mismatches = [key, longKey].flatMap((under) =>
      samples.flatMap((words) =>
        sessionWordsDigest(under, words) === nodeWords(under, words)
          ? []
          : [JSON.stringify(words)]
      )
    );
    expect(mismatches).toEqual([]);
  });

  it("lone surrogates: both sides encode them as U+FFFD (EF BF BD)", () => {
    const lone = [
      "\uD800",
      "\uDFFF",
      "a\uD800b",
      "\uDC00\uD800",
      "\uD83D",
      "x\uDE00",
    ];
    const report = lone.map((words) => ({
      words: JSON.stringify(words),
      textEncoder: Buffer.from(new TextEncoder().encode(words)).toString("hex"),
      nodeBuffer: Buffer.from(words, "utf8").toString("hex"),
      same: sessionWordsDigest(key, words) === nodeWords(key, words),
    }));
    expect(report.every((row) => row.same)).toBe(true);
    expect(report.every((row) => row.textEncoder === row.nodeBuffer)).toBe(
      true
    );
    // A collision class this makes: a lone surrogate and U+FFFD digest alike.
    expect(sessionWordsDigest(key, "a\uD800b")).toBe(
      sessionWordsDigest(key, "a�b")
    );
  });

  it("thousands of random strings of random code units (surrogates included)", () => {
    const next = prng(20_261_127);
    const mismatches: string[] = [];
    for (let index = 0; index < 5000; index += 1) {
      const length = next() % 200;
      let words = "";
      for (let at = 0; at < length; at += 1) {
        const pick = next() % 10;
        if (pick < 3) words += String.fromCharCode(next() % 0x80);
        else if (pick < 5)
          words += String.fromCharCode(0x80 + (next() % 0x780));
        else if (pick < 7)
          words += String.fromCharCode(0x800 + (next() % 0xd000));
        else if (pick < 8)
          words += String.fromCharCode(0xd800 + (next() % 0x800));
        else if (pick < 9)
          words += String.fromCodePoint(0x10000 + (next() % 0xfffff));
        else words += "\n\n";
      }
      const under = index % 2 === 0 ? key : longKey;
      if (sessionWordsDigest(under, words) !== nodeWords(under, words)) {
        mismatches.push(JSON.stringify(words));
      }
    }
    expect(mismatches).toEqual([]);
  });

  it("paragraph split: what the door and the route read", () => {
    expect(sessionParagraphs("a\n\nb")).toEqual(["a", "b"]);
    expect(sessionParagraphs("a\r\n\r\nb")).toEqual(["a", "b"]);
    expect(sessionParagraphs("a\n \t\nb")).toEqual(["a", "b"]);
    expect(sessionParagraphs("a\nb")).toEqual(["a\nb"]);
    expect(sessionParagraphs("  \n\n  ")).toEqual([]);
    // U+2028 is not \n, so no split; NBSP trims as white space.
    expect(sessionParagraphs("a  b")).toEqual(["a  b"]);
    expect(sessionParagraphs(" a ")).toEqual(["a"]);
    // the digests are unique per paragraph
    expect(sessionParagraphDigests(key, "a\n\na\n\nb")).toHaveLength(2);
  });
});
