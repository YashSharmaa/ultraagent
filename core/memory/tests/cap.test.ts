/**
 * The cap, named, and what a full document offers to let go of (MEM-CAP; memory I5 and its review),
 * held as properties over 1,000 made-up documents from a seeded generator: no rule, health fact,
 * line another leans on or line with a day is ever offered, the oldest go first, and no correction
 * or note can make a line the framework would refuse the whole document over.
 */
import { describe, expect, it } from "vitest";
import { readsAsHealthFact } from "../../safety/health";
import {
  entryBody,
  formatMemoryDocument,
  memoryEntries,
  parseMemoryDocument,
} from "../../rights/memory";
import type { MemoryEntry, MemoryKind } from "../../rights/memory";
import {
  keptAtTheCap,
  letGoCandidates,
  lineBucketOf,
  longestLineBytes,
  longestNote,
  profileMemoryCap,
} from "../cap";
import { correctEntry, withNotes } from "../edits";

/** A small seeded generator (mulberry32), so every run makes the same 1,000 documents. */
function generator(seed: number) {
  let state = seed;
  const next = () => {
    state = (state + 0x6d_2b_79_f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
  const below = (count: number) => Math.floor(next() * count);
  const pick = <T>(of: readonly T[]): T => {
    const picked = of[below(of.length)];
    if (picked === undefined) throw new Error("Nothing to pick from.");
    return picked;
  };
  return { next, below, pick };
}

const ordinary = [
  "Lives in Indiranagar, Bangalore",
  "Prefers window seats on long flights",
  "Daughter Siya goes to DPS",
  "Works at Northwind Traders",
  "मेरी बेटी का नाम सिया है",
  "Mujhe adrak wali chai pasand hai",
  "Partner is called Sam",
  "Dog is called Biscuit",
  "Birthday is 4 March",
  "seems to like short answers",
];
/** What the list reads as health, in a line or in a wording it had. */
const healthWords = [
  "Allergic to peanuts",
  "Has type 2 diabetes",
  "Takes metformin every morning",
];
const scripts = ["a", "é", "म", "मे", "ம", "😀", "𝒜", " ", ","];

type Generator = ReturnType<typeof generator>;

function aLine(random: Generator, index: number, count: number): MemoryEntry {
  const kind: MemoryKind = random.pick([
    "said",
    "said",
    "said",
    "rule",
    "inferred",
  ]);
  const text =
    random.next() < 0.1
      ? random.pick(healthWords)
      : `${random.pick(ordinary)} ${String(index)}`;
  const dated = random.next() < 0.15;
  const moment = random.next() < 0.05;
  const relies = index > 0 && random.next() < 0.15 ? [random.below(index)] : [];
  const earlier =
    random.next() < 0.1
      ? [
          {
            until: "2026-01-01",
            text:
              random.next() < 0.3 ? random.pick(healthWords) : "older words",
          },
        ]
      : [];
  const tagged = random.next() < 0.08;
  const line: MemoryEntry = {
    index,
    text,
    kind: moment ? "said" : kind,
    until: dated || moment ? "2027-01-01" : undefined,
    reliesOn: relies.filter((other) => other < count),
    earlier,
    moment: moment
      ? {
          day: "2026-12-31",
          time: undefined,
          kind: "interview",
          asked: false,
          done: false,
        }
      : undefined,
  };
  return tagged ? { ...line, health: true } : line;
}

function aDocument(random: Generator) {
  const count = 20 + random.below(60);
  const entries = Array.from({ length: count }, (_, index) =>
    aLine(random, index, count)
  );
  return formatMemoryDocument({ lastAllocatedIndex: count - 1, entries });
}

const documents = (() => {
  const random = generator(20_261_113);
  return Array.from({ length: 1000 }, () => aDocument(random));
})();

function isProtected(entry: MemoryEntry, all: readonly MemoryEntry[]) {
  return (
    entry.kind === "rule" ||
    entry.until !== undefined ||
    entry.moment !== undefined ||
    entry.health === true ||
    readsAsHealthFact(entry.text) ||
    entry.earlier.some(({ text }) => readsAsHealthFact(text)) ||
    all.some(({ reliesOn }) => reliesOn.includes(entry.index))
  );
}

describe("the cap, named", () => {
  it("is the framework's 4,000 characters, on purpose now, and a note is at most 500", () => {
    expect(profileMemoryCap).toBe(4000);
    expect(longestNote).toBe(500);
    expect(longestLineBytes).toBe(2048);
  });
});

describe("what a full document offers to let go of, over 1,000 documents", () => {
  const offers = documents.map((document) => {
    const entries = memoryEntries(document);
    return { entries, offered: letGoCandidates(entries) };
  });

  it("never offers a rule, a health fact, a line another leans on, or one with a day", () => {
    const wrong = offers.flatMap(({ entries, offered }) =>
      offered.filter((entry) => isProtected(entry, entries))
    );
    expect(wrong).toEqual([]);
    // The documents hold every kind of protected line, so the property was tested, not missed.
    const all = offers.flatMap(({ entries }) => entries);
    expect(all.filter((entry) => entry.kind === "rule").length).toBeGreaterThan(
      1000
    );
    expect(all.filter((entry) => entry.health === true).length).toBeGreaterThan(
      1000
    );
    expect(
      all.filter((entry) => readsAsHealthFact(entry.text)).length
    ).toBeGreaterThan(1000);
    expect(
      all.filter((entry) => entry.moment !== undefined).length
    ).toBeGreaterThan(500);
  });

  it("offers guesses first and then what they said, the oldest of each first, three at most", () => {
    for (const { entries, offered } of offers) {
      expect(offered.length).toBeLessThanOrEqual(3);
      const leanedOn = new Set(entries.flatMap(({ reliesOn }) => reliesOn));
      const open = entries.filter((entry) => !keptAtTheCap(entry, leanedOn));
      const kinds = offered.map(({ kind }) => kind);
      expect(kinds).toEqual(
        kinds.toSorted((one, other) =>
          one === other ? 0 : one === "inferred" ? -1 : 1
        )
      );
      for (const entry of offered) {
        // Nothing open of the same kind, or a guess before a said line, is older and skipped.
        const older = open.filter(
          (other) =>
            !offered.includes(other) &&
            ((other.kind === entry.kind && other.index < entry.index) ||
              (entry.kind === "said" && other.kind === "inferred"))
        );
        expect(older).toEqual([]);
      }
      expect(offered).toHaveLength(Math.min(3, open.length));
    }
  });
});

/** Every line's body within the framework's bytes, as it checks each on every read. */
function readable(document: string) {
  return parseMemoryDocument(document).entries.every(
    (entry) =>
      new TextEncoder().encode(entryBody(entry)).byteLength <= longestLineBytes
  );
}

/** One of the generated documents. */
function documentAt(index: number) {
  const document = documents[index];
  if (document === undefined) throw new Error("No such document.");
  return document;
}

describe("a correction never makes a document the framework refuses", () => {
  it("refuses one of 2,199 characters whole, and changes nothing", () => {
    const document = documentAt(0);
    const [first] = memoryEntries(document);
    if (!first) throw new Error("An empty document.");
    const result = correctEntry(document, {
      index: first.index,
      text: "x".repeat(2199),
      today: "2026-11-13",
    });
    expect(result.tooLong).toBe(true);
    expect(result.document).toBe(document);
  });

  it("keeps every document readable through 1,000 corrections up to 500 characters in any script", () => {
    const random = generator(4000);
    let refused = 0;
    for (const document of documents) {
      expect(readable(document)).toBe(true);
      const entries = memoryEntries(document);
      const target = random.pick(entries);
      const length = 1 + random.below(longestNote);
      let text = "";
      while (text.length < length) text += random.pick(scripts);
      text = text.slice(0, length).trim() || "x";
      const result = correctEntry(document, {
        index: target.index,
        text,
        today: "2026-11-13",
      });
      // A refused one changes nothing; any other is read back whole.
      expect(result.tooLong !== true || result.document === document).toBe(
        true
      );
      refused += result.tooLong === true ? 1 : 0;
      expect(readable(result.document)).toBe(true);
    }
    // 500 characters are at most 1,500 bytes, so with its tags every one fits: none is refused.
    expect(refused).toBe(0);
    // A thousand documents parsed and written twice: about 2 s alone, and it states what it needs.
  }, 30_000);

  it("keeps a note from outside a turn only within the bound, and never one the framework refuses", () => {
    const document = documentAt(1);
    const before = memoryEntries(document).length;
    expect(
      memoryEntries(
        withNotes(document, [
          { text: "a".repeat(longestNote + 1), kind: "said" },
        ])
      )
    ).toHaveLength(before);
    expect(
      memoryEntries(
        withNotes(document, [{ text: "😀".repeat(250), kind: "said" }])
      )
    ).toHaveLength(before + 1);
    const tagged = withNotes(document, [
      { text: "has a peanut allergy", kind: "said", health: true },
    ]);
    expect(memoryEntries(tagged).at(-1)).toMatchObject({
      text: "has a peanut allergy",
      health: true,
    });
    expect(readable(tagged)).toBe(true);
  });
});

describe("a document's size, as a bucket", () => {
  it.each([
    [0, "lt_50"],
    [49, "lt_50"],
    [50, "lt_100"],
    [199, "lt_200"],
    [399, "lt_400"],
    [400, "ge_400"],
  ] as const)("%i lines are %s", (count, bucket) => {
    expect(lineBucketOf(count)).toBe(bucket);
  });
});
