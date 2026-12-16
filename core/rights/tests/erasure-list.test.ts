/**
 * The list of deletions checks itself (decision RBA4): a front the schedule took is fine, a front
 * cut early is not, and a seal holds a shipped copy to its exact end.
 */
import {
  createHash,
  generateKeyPairSync,
  sign,
  verify as verifySignature,
} from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  checkErasureList,
  erasureEntryDocument,
  erasureEntryKey,
  erasureEntryKeptUntil,
  erasureEntryText,
  erasureListGenesis,
  erasureListKeptDays,
  erasureListSeal,
  erasureSealDocument,
  erasureSealText,
  splitErasureListFile,
} from "../erasure-list";
import type { ErasureEntry } from "../erasure-list";

const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const digest = (text: string) =>
  createHash("sha256").update(text).digest("hex");
const signed = (text: string) =>
  sign(null, Buffer.from(text), privateKey).toString("base64");
const verify = (text: string, signature: string, keyId: string) =>
  keyId === "k1" &&
  verifySignature(
    null,
    Buffer.from(text),
    publicKey,
    Buffer.from(signature, "base64")
  );
const dayMs = 86_400_000;
const start = Date.parse("2026-10-01T00:00:00.000Z");

function chain(count: number, everyDays: number) {
  const entries: ErasureEntry[] = [];
  for (let seq = 0; seq < count; seq += 1) {
    const last = entries.at(-1);
    const at = start + seq * everyDays * dayMs;
    entries.push({
      version: 1,
      cell: "us-1",
      seq,
      at: new Date(at).toISOString(),
      prevHash: last
        ? digest(erasureEntryText(last))
        : erasureListGenesis("us-1", digest),
      prevAt: last?.at ?? null,
      keepUntil: erasureEntryKeptUntil(at),
      requestId: `00000000-0000-4000-8000-${String(seq).padStart(12, "0")}`,
      receiptId: `00000000-0000-4000-8000-${String(seq).padStart(12, "0")}`,
      userId: `u${String(seq)}`,
      workspaceId: `personal:${"a".repeat(64)}`,
      market: "us",
      channel: "telegram",
      subjectHashes: ["b".repeat(32)],
      keyId: "k1",
    });
  }
  return entries;
}

const documentsOf = (entries: readonly ErasureEntry[]) =>
  entries.map((entry) => ({
    key: erasureEntryKey("us-1", entry.seq),
    text: erasureEntryDocument(entry, signed(erasureEntryText(entry))),
  }));

describe("the list's own checks", () => {
  it("holds for a whole chain", () => {
    const reading = checkErasureList({
      cell: "us-1",
      documents: documentsOf(chain(4, 1)),
      digest,
      verify,
      now: start + 5 * dayMs,
    });
    expect(reading.problems).toEqual([]);
    expect(reading.entries).toHaveLength(4);
  });

  it("lets the schedule take the front, and nothing else", () => {
    const entries = chain(4, 20);
    // Entry 0 is past its days once entry 1 is read after them.
    const aged = checkErasureList({
      cell: "us-1",
      documents: documentsOf(entries.slice(1)),
      digest,
      verify,
      now: start + (erasureListKeptDays + 1) * dayMs,
    });
    expect(aged.problems).toEqual([]);
    const early = checkErasureList({
      cell: "us-1",
      // Entry 1 was written on day 20, so on day 50 it is still inside its days.
      documents: documentsOf(entries.slice(2)),
      digest,
      verify,
      now: start + 50 * dayMs,
    });
    expect(early.problems.join(" ")).toContain(
      "the schedule has not taken them"
    );
  });

  it("holds a shipped copy to the end its seal names", () => {
    const entries = chain(3, 1);
    const seal = erasureListSeal({
      cell: "us-1",
      entries,
      digest,
      at: start + 4 * dayMs,
      keyId: "k1",
    });
    const lines = [
      ...documentsOf(entries).map(({ text }) => text),
      erasureSealDocument(seal, signed(erasureSealText(seal))),
    ];
    const read = (text: string) => {
      const file = splitErasureListFile(text);
      return checkErasureList({
        cell: "us-1",
        documents: file.entries,
        seal: { text: file.seal },
        digest,
        verify,
        now: start + 4 * dayMs,
      }).problems;
    };
    expect(read(lines.join("\n"))).toEqual([]);
    expect(read(lines.slice(0, 3).join("\n")).join(" ")).toContain("cut short");
    expect(
      read([...lines.slice(0, 2), lines[3] ?? ""].join("\n")).join(" ")
    ).toContain("does not match");
    expect(read("").join(" ")).toContain("cut short");
  });

  it("refuses an entry signed by another key, or for another cell", () => {
    const [entry] = chain(1, 1);
    if (!entry) throw new Error("fixture");
    const otherKey = { ...entry, keyId: "k2" };
    const otherCell = { ...entry, cell: "in-1" };
    for (const body of [otherKey, otherCell]) {
      const reading = checkErasureList({
        cell: "us-1",
        documents: [
          { text: erasureEntryDocument(body, signed(erasureEntryText(body))) },
        ],
        digest,
        verify,
        now: start,
      });
      expect(reading.problems).toHaveLength(1);
    }
  });
});
