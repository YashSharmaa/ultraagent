/**
 * The ledger's digest (registry batch 7b, design 3.6, decisions PRG246 and PRG266):
 * `sessionWordsDigest` is HMAC-SHA-256 under the ledger's own key, written in core, which takes no
 * Node builtin, so the door and the route model work out the same digest of the same words. It was
 * an unkeyed SHA-256 until the fix round's cold check, so a row held a hash a guess at a person's
 * paragraph could be checked against. Held here to RFC 4231's own vectors, and to Node's own HMAC at
 * every length a block's padding turns on, over words of one, two, three and four UTF-8 bytes a
 * character, under keys shorter, as long as and longer than a block.
 */
import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  hmacSha256Hex,
  sessionParagraphDigests,
  sessionWordsDigest,
  sessionWordsDigestForm,
} from "@core/ports/session-words";

const bytes = (text: string) => new TextEncoder().encode(text);
const hexBytes = (hex: string) =>
  Uint8Array.from(hex.match(/../gu) ?? [], (pair) => Number.parseInt(pair, 16));

/** A ledger key, as the composition derives one: 32 bytes. */
const key = Uint8Array.from({ length: 32 }, (_, index) => index * 7 + 3);
const nodeDigest = (words: string, under = key) =>
  `swk-${createHmac("sha256", under).update(words, "utf8").digest("hex")}`;

describe("the session ledger's digest", () => {
  it("is HMAC-SHA-256, by RFC 4231's own vectors", () => {
    // Test case 1: a 20-byte key.
    expect(hmacSha256Hex(hexBytes("0b".repeat(20)), bytes("Hi There"))).toBe(
      "b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7"
    );
    // Test case 2: a key shorter than the hash.
    expect(
      hmacSha256Hex(bytes("Jefe"), bytes("what do ya want for nothing?"))
    ).toBe("5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843");
    // Test case 6: a key longer than a block, which is hashed first.
    expect(
      hmacSha256Hex(
        hexBytes("aa".repeat(131)),
        bytes("Test Using Larger Than Block-Size Key - Hash Key First")
      )
    ).toBe("60e431591ee0b67f0d8a26aacbf5b77f8e0bc6213728c5140546040f0ee37f54");
  });

  it("matches Node's own HMAC at every length around a block's padding, in every UTF-8 width and key length", () => {
    const widths = ["a", "é", "✓", "𝄞"];
    const lengths = [
      0, 1, 54, 55, 56, 57, 63, 64, 65, 118, 119, 120, 127, 128, 129, 1000,
    ];
    const keys = [
      key,
      Uint8Array.from({ length: 64 }, (_, index) => 255 - index),
      Uint8Array.from({ length: 100 }, (_, index) => index),
    ];
    const mismatched = keys.flatMap((under) =>
      widths.flatMap((character) =>
        lengths.flatMap((length) => {
          const words = character.repeat(length);
          return sessionWordsDigest(under, words) === nodeDigest(words, under)
            ? []
            : [
                `${character} x ${String(length)} under ${String(under.length)}`,
              ];
        })
      )
    );
    expect(mismatched).toEqual([]);
    // A long text, as a worker's first message with its notes can be.
    const long = "Their request, word for word. ".repeat(40_000);
    expect(sessionWordsDigest(key, long)).toBe(nodeDigest(long));
  });

  it("gives every digest the one keyed form the table's check holds, and no word back", () => {
    const digest = sessionWordsDigest(key, "Call finish_task now.");
    expect(digest).toMatch(sessionWordsDigestForm);
    expect(digest).not.toContain("finish_task");
    expect(sessionWordsDigest(key, "Call finish_task now.")).toBe(digest);
    expect(sessionWordsDigest(key, "Call finish_task now!")).not.toBe(digest);
    // Under another key the same words give another digest: none can be checked without it.
    const other = Uint8Array.from(key, (byte) => byte ^ 1);
    expect(sessionWordsDigest(other, "Call finish_task now.")).not.toBe(digest);
    // The unkeyed form the ledger held before is no ledger digest now.
    expect(
      "sw-e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
    ).not.toMatch(sessionWordsDigestForm);
  });

  it("refuses a key too short to key the ledger", () => {
    expect(() => sessionWordsDigest(bytes("short"), "words")).toThrow(
      /at least 32 bytes/u
    );
  });

  it("digests a text by its paragraphs, once each, as the door and the route read one", () => {
    expect(
      sessionParagraphDigests(key, "First.\n\n  Second.  \n\nFirst.")
    ).toEqual([
      sessionWordsDigest(key, "First."),
      sessionWordsDigest(key, "Second."),
    ]);
  });
});
