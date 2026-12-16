import { describe, expect, it } from "vitest";
import { memoryEntries, parseMemoryDocument } from "../../rights/memory";
import {
  correctEntry,
  forgetInDocument,
  forgettableTerms,
  identifiersToForget,
  leaningOn,
  mentionsTerms,
  takeInDocument,
  withIdentifiers,
  withNotes,
  withoutTerms,
} from "../edits";

const document = [
  "<!-- eve-memory-file-v1 lastAllocatedIndex=4 -->",
  "0: Meera is my accountant",
  "1: Priya is vegetarian",
  "3: [rule] [relies 0] any invoice over $5,000 goes to my accountant first",
  "4: Anil is vegetarian",
  "",
].join("\n");

/** What the framework insists on each time it reads a document back. */
function expectReadableByTheFramework(text: string) {
  const header =
    /^<!-- eve-memory-file-v1 lastAllocatedIndex=(-1|0|[1-9]\d*) -->\n/u.exec(
      text
    );
  expect(header).not.toBeNull();
  const body = text.slice(header?.[0].length);
  expect(body === "" || body.endsWith("\n")).toBe(true);
  const seen = new Set<number>();
  for (const line of body === "" ? [] : body.slice(0, -1).split("\n")) {
    const match = /^(\d+): (.+)$/u.exec(line);
    expect(match).not.toBeNull();
    const index = Number(match?.[1]);
    expect(index).toBeLessThanOrEqual(Number(header?.[1]));
    expect(seen.has(index)).toBe(false);
    seen.add(index);
    const words = match?.[2] ?? "";
    expect(words.trim().replaceAll(/\s+/gu, " ")).toBe(words);
    expect(new TextEncoder().encode(words).byteLength).toBeLessThanOrEqual(
      2048
    );
  }
}

describe("a correction", () => {
  it("replaces the one entry, and keeps what it used to say", () => {
    const {
      document: next,
      before,
      after,
    } = correctEntry(document, {
      index: 1,
      text: "Priya eats fish now",
      today: "2026-11-06",
    });
    expect(before?.text).toBe("Priya is vegetarian");
    expect(after).toMatchObject({
      text: "Priya eats fish now",
      earlier: [{ until: "2026-11-06", text: "Priya is vegetarian" }],
    });
    expect(next).toContain(
      "1: Priya eats fish now [was 2026-11-06: Priya is vegetarian]"
    );
    expectReadableByTheFramework(next);
  });

  it("does not touch anyone else who was the same", () => {
    const { document: next } = correctEntry(document, {
      index: 1,
      text: "Priya eats fish now",
      today: "2026-11-06",
    });
    expect(next).toContain("4: Anil is vegetarian\n");
    expect(next).toContain("0: Meera is my accountant\n");
  });

  it("keeps a rule a rule, and what they said about a guess stops being a guess", () => {
    const rule = correctEntry(document, {
      index: 3,
      text: "any invoice over $9,000 goes to my accountant first",
      today: "2026-11-06",
    });
    expect(rule.after).toMatchObject({ kind: "rule", reliesOn: [0] });
    const guess = correctEntry(
      "<!-- eve-memory-file-v1 lastAllocatedIndex=0 -->\n0: [inferred] seems to like short answers\n",
      { index: 0, text: "wants the detail", today: "2026-11-06" }
    );
    expect(guess.after?.kind).toBe("said");
  });

  it("keeps the last few wordings, in order, and always fits on a line", () => {
    let current = document;
    for (const [day, text] of [
      ["2026-11-01", "one"],
      ["2026-11-02", "two"],
      ["2026-11-03", "three"],
      ["2026-11-04", "four"],
    ] as const) {
      current = correctEntry(current, { index: 1, text, today: day }).document;
    }
    const entry = memoryEntries(current).find(({ index }) => index === 1);
    expect(entry?.text).toBe("four");
    expect(entry?.earlier.map(({ text }) => text)).toEqual([
      "one",
      "two",
      "three",
    ]);
    const long = correctEntry(current, {
      index: 1,
      text: `${"long ".repeat(390)}end`,
      today: "2026-11-05",
    }).document;
    expectReadableByTheFramework(long);
    expect(memoryEntries(long).find(({ index }) => index === 1)?.text).toMatch(
      /end$/u
    );
  });

  it("changes nothing for an entry that is not there, or the same words", () => {
    expect(
      correctEntry(document, { index: 9, text: "x", today: "2026-11-06" })
    ).toMatchObject({ document, before: undefined });
    const same = correctEntry(document, {
      index: 1,
      text: "Priya is vegetarian",
      today: "2026-11-06",
    });
    expect(same.document).toBe(document);
  });
});

describe("forgetting", () => {
  it("takes out what it is, and the words from everything left", () => {
    const {
      document: next,
      removed,
      leaning,
    } = forgetInDocument(
      [
        "<!-- eve-memory-file-v1 lastAllocatedIndex=2 -->",
        "0: Meera is my accountant",
        "1: [rule] any invoice over $5,000 goes to Meera first",
        "2: likes figs",
        "",
      ].join("\n"),
      { indexes: [0], terms: ["Meera"] }
    );
    expect(removed.map(({ index }) => index)).toEqual([0]);
    expect(next).not.toMatch(/meera/iu);
    expect(leaning.map(({ index }) => index)).toEqual([1]);
    expect(leaning[0]?.text).toBe(
      "any invoice over $5,000 goes to [forgotten] first"
    );
    expect(next).toContain("2: likes figs");
    expectReadableByTheFramework(next);
  });

  it("follows a rule that only leans on it, with no name on it", () => {
    const { document: next, leaning } = forgetInDocument(document, {
      indexes: [0],
      terms: ["Meera"],
    });
    expect(leaning.map(({ index }) => index)).toEqual([3]);
    // Nothing points at what has gone.
    expect(
      memoryEntries(next).find(({ index }) => index === 3)?.reliesOn
    ).toEqual([]);
  });

  it("does not drop a rule unasked, even when a model lists it", () => {
    const listed = forgetInDocument(document, {
      indexes: [0, 3],
      terms: ["Meera"],
    });
    expect(listed.removed.map(({ index }) => index)).toEqual([0]);
    expect(listed.leaning.map(({ index }) => index)).toEqual([3]);
    const named = forgetInDocument(document, {
      indexes: [3],
      terms: ["invoice rule"],
      namedARule: true,
    });
    expect(named.removed.map(({ index }) => index)).toEqual([3]);
  });

  it("takes the words out of what an entry used to say as well", () => {
    const { document: next } = forgetInDocument(
      "<!-- eve-memory-file-v1 lastAllocatedIndex=0 -->\n0: lives alone [was 2026-01-01: lives with Meera]\n",
      { indexes: [], terms: ["Meera"] }
    );
    expect(next).not.toMatch(/meera/iu);
    expect(next).toContain(
      "[was 2026-01-01: lives with [forgotten]]".replace("]]", ")]")
    );
    expectReadableByTheFramework(next);
  });

  it("asks about what a reader says leans on it", () => {
    const { leaning } = forgetInDocument(document, {
      indexes: [1],
      terms: ["Priya"],
      leaning: [4],
    });
    expect(leaning.map(({ index }) => index)).toEqual([4]);
  });

  it("names what leans on one entry taken out by its number", () => {
    expect(
      leaningOn(memoryEntries(document), 0).map(({ index }) => index)
    ).toEqual([3]);
    expect(leaningOn(memoryEntries(document), 1)).toEqual([]);
  });
});

describe("the words themselves", () => {
  it("are whole words in any case, in any script", () => {
    expect(withoutTerms("Meera's invoice, meera, MEERA", ["meera"])).toBe(
      "[forgotten]'s invoice, [forgotten], [forgotten]"
    );
    expect(withoutTerms("Meerabai came over", ["meera"])).toBe(
      "Meerabai came over"
    );
    expect(withoutTerms("मीरा को भेजो", ["मीरा"])).toBe("[forgotten] को भेजो");
    expect(mentionsTerms("my   big   secret", ["big secret"])).toBe(true);
    expect(withoutTerms("a b c", ["a"])).toBe("a b c");
  });

  it("are not read as a pattern, whatever a model passes", () => {
    expect(withoutTerms("a.b and axb", ["a.b"])).toBe("[forgotten] and axb");
    expect(() => withoutTerms("text", ["(((", "[[["])).not.toThrow();
  });

  it("match a long number however its digits are spaced, and no longer number", () => {
    const terms = ["+919876543210"];
    const missed = [
      "+91 98765 43210",
      "919876543210",
      "+91-98765-43210",
      "(+91) 98765.43210",
    ].filter((written) => !mentionsTerms(`call ${written} today`, terms));
    expect(missed).toEqual([]);
    expect(mentionsTerms("ref 9198765432101", terms)).toBe(false);
    expect(mentionsTerms("call 98765 43210", terms)).toBe(false);
    expect(withoutTerms("call +91 98765 43210 now", terms)).toBe(
      "call [forgotten] now"
    );
  });
});

describe("identifiers beside the model's words (ON-FORGET-STORES)", () => {
  const own = {
    emails: ["me@example.com"],
    phones: ["+61412345678"],
    handles: [],
  };

  it("keeps the model's 6 and adds code's identifiers beside them", () => {
    const words = ["Meera", "Meera Rao", "Rao", "meeru", "M. Rao", "Mira"];
    const ids = ["meera@rao.example", "+919876543210", "@meera_r"];
    const terms = withIdentifiers([...words, "seventh"], ids);
    expect(terms.slice(0, 6)).toEqual(words);
    expect(terms.slice(6)).toEqual(ids);
    expect(forgettableTerms([...words, ...ids])).toHaveLength(6);
    // Each is matched, the seventh of the model's words is not.
    expect(mentionsTerms("write to meera@rao.example", terms)).toBe(true);
    expect(mentionsTerms("ping @meera_r", terms)).toBe(true);
    expect(mentionsTerms("the seventh day", terms)).toBe(false);
  });

  it("reads them from the lines that went, and never the person's own", () => {
    const entries = memoryEntries(
      [
        "<!-- eve-memory-file-v1 lastAllocatedIndex=2 -->",
        "0: Meera Rao is my accountant, meera@rao.example, +91 98765 43210, pays to meera@okhdfc",
        "1: Meera can reach me at me@example.com or 0412 345 678",
        "2: Meera's fee is ₹12,50,000 a year, PIN 4471",
        "",
      ].join("\n")
    );
    expect(identifiersToForget(entries, own)).toEqual([
      { value: "meera@okhdfc", kind: "payee" },
      { value: "meera@rao.example", kind: "email" },
      { value: "+919876543210", kind: "number" },
    ]);
  });
});

describe("forgetting everything about something (B4's topic scope)", () => {
  it("takes every line that says it, and asks about a rule that does", () => {
    const topic = [
      "<!-- eve-memory-file-v1 lastAllocatedIndex=3 -->",
      "0: Goa trip is from 12 Dec",
      "1: Booked the Taj in Goa for the trip",
      "2: [rule] anything about Goa goes to my wife first",
      "3: Priya is vegetarian",
      "",
    ].join("\n");
    const {
      document: next,
      removed,
      leaning,
    } = forgetInDocument(topic, {
      indexes: [],
      terms: ["Goa"],
      whole: true,
    });
    expect(removed.map(({ index }) => index)).toEqual([0, 1]);
    expect(leaning.map(({ index }) => index)).toEqual([2]);
    expect(memoryEntries(next).map(({ text }) => text)).toEqual([
      "anything about [forgotten] goes to my wife first",
      "Priya is vegetarian",
    ]);
    expectReadableByTheFramework(next);
  });
});

describe("lines from outside a turn", () => {
  it("start a document the framework can read, and do not repeat", () => {
    const once = withNotes(undefined, [
      { text: "wants help with work", kind: "said" },
      { text: "seems to like short answers", kind: "inferred" },
    ]);
    expectReadableByTheFramework(once);
    expect(parseMemoryDocument(once).entries).toMatchObject([
      { index: 0, kind: "said" },
      { index: 1, kind: "inferred" },
    ]);
    const twice = withNotes(once, [
      { text: "wants help with work", kind: "said" },
    ]);
    expect(twice).toBe(once);
  });

  it("can take the place of the opposite", () => {
    const next = withNotes(
      withNotes(undefined, [{ text: "likes short", kind: "inferred" }]),
      [{ text: "likes detail", kind: "inferred", replaces: ["likes short"] }]
    );
    expect(memoryEntries(next).map(({ text }) => text)).toEqual([
      "likes detail",
    ]);
  });

  it("are taken into a document under new numbers", () => {
    const seeds = withNotes(undefined, [
      { text: "wants help with work", kind: "said" },
      { text: "Meera is my accountant", kind: "said" },
    ]);
    const next = takeInDocument(document, seeds);
    expectReadableByTheFramework(next);
    const entries = memoryEntries(next);
    expect(entries.map(({ index }) => index)).toEqual([0, 1, 3, 4, 5]);
    expect(entries.at(-1)?.text).toBe("wants help with work");
  });
});
