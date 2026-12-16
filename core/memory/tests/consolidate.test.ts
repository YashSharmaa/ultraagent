import { seedPrompts } from "@tests/helpers/prompts";
import { describe, expect, it } from "vitest";
import { memoryEntries } from "../../rights/memory";
import {
  applyMerges,
  hasVolume,
  mergeMessages,
  tidyDocument,
} from "../consolidate";
import {
  englishPair,
  memoryReviewJoins,
  memoryTopicHarmful,
  memoryTopicJoins,
  ontologyJoins,
  ontologyReviewJoins,
  siblingPairs,
  trueDuplicates,
  twentyJoins,
} from "./merge-probes";
import type { JoinProbe } from "./merge-probes";

const header = "<!-- eve-memory-file-v1 lastAllocatedIndex=9 -->";

function documentOf(...lines: readonly string[]) {
  return `${[header, ...lines].join("\n")}\n`;
}

describe("the part with no model", () => {
  it("makes the same words in the same kind of line one line, under the older number", () => {
    const { document, changed } = tidyDocument(
      documentOf(
        "1: Likes figs.",
        "2: likes figs",
        "3: [inferred] likes figs",
        "4: [rule] [relies 2] figs go first"
      )
    );
    expect(changed).toBe(1);
    expect(
      memoryEntries(document).map(({ index, kind }) => [index, kind])
    ).toEqual([
      [1, "said"],
      [3, "inferred"],
      [4, "rule"],
    ]);
    // What pointed at the one that went finds the one that stayed.
    expect(memoryEntries(document).at(-1)?.reliesOn).toEqual([1]);
  });

  it("lets go of pointers to nothing, and keeps the newest wordings", () => {
    const { document, changed } = tidyDocument(
      documentOf(
        "1: [rule] [relies 8] figs go first",
        "2: eats fish [was 2020-01-01: a] [was 2021-01-01: b] [was 2022-01-01: c] [was 2023-01-01: d]"
      )
    );
    expect(changed).toBe(1);
    const [rule, fish] = memoryEntries(document);
    expect(rule?.reliesOn).toEqual([]);
    expect(fish?.earlier.map(({ text }) => text)).toEqual(["b", "c", "d"]);
  });

  it("leaves a tidy document exactly as it was", () => {
    const tidy = documentOf("1: likes figs", "2: [rule] figs go first");
    expect(tidyDocument(tidy)).toEqual({ document: tidy, changed: 0 });
  });

  it("keeps the later end date of two, and none if one has none", () => {
    const { document } = tidyDocument(
      documentOf(
        "1: in lisbon [until 2026-01-01]",
        "2: in lisbon [until 2026-02-01]",
        "3: in porto [until 2026-01-01]",
        "4: in porto"
      )
    );
    expect(memoryEntries(document).map(({ until }) => until)).toEqual([
      "2026-02-01",
      undefined,
    ]);
  });
});

describe("when a model is worth asking", () => {
  it("is once a document has volume", () => {
    expect(hasVolume(documentOf("1: likes figs"))).toBe(false);
    const many = Array.from(
      { length: 30 },
      (_, index) => `${String(index)}: note ${String(index)}`
    );
    expect(hasVolume(documentOf(...many))).toBe(true);
    expect(hasVolume(documentOf(`1: ${"long ".repeat(700)}end`))).toBe(true);
  });

  it("and it reads only what they said, as data", () => {
    const [system, user] = mergeMessages(
      seedPrompts,
      documentOf("1: likes figs", "2: [rule] figs go first", "3: [inferred] x")
    );
    expect(JSON.stringify(system)).toContain("data");
    expect(JSON.stringify(user)).toContain("likes figs");
    expect(JSON.stringify(user)).not.toContain("figs go first");
    expect(JSON.stringify(user)).not.toContain("3: x");
  });

  it("and never a line a join may not take: a health fact, a dated line or a moment", () => {
    const [, user] = mergeMessages(
      seedPrompts,
      documentOf(
        "1: likes figs",
        "2: [health] मुझे मधुमेह है",
        "3: allergic to peanuts",
        "4: in Lisbon until spring [until 2027-03-01]",
        "5: [moment 2026-12-01 interview] job interview at Northwind [until 2026-12-02]"
      )
    );
    const text = JSON.stringify(user);
    expect(text).toContain("1: likes figs");
    for (const gone of ["मधुमेह", "peanuts", "Lisbon", "Northwind"]) {
      expect(text).not.toContain(gone);
    }
  });
});

const notes = documentOf(
  "1: Priya likes figs",
  "2: Priya likes figs a lot, and dates",
  "3: Anil lives in Pune",
  "4: [rule] Anil gets invoices first",
  "5: [inferred] seems to like figs",
  "6: in Lisbon until spring [until 2027-03-01]"
);

function merged(indexes: readonly number[], text: string) {
  return applyMerges(notes, JSON.stringify({ merges: [{ indexes, text }] }));
}

describe("what a model proposes", () => {
  it("joins lines that say the same thing, under the older number", () => {
    const { document, changed } = merged(
      [1, 2],
      "Priya likes figs a lot, and dates"
    );
    expect(changed).toBe(1);
    expect(memoryEntries(document).map(({ index }) => index)).toEqual([
      1, 3, 4, 5, 6,
    ]);
    expect(memoryEntries(document)[0]?.text).toBe(
      "Priya likes figs a lot, and dates"
    );
  });

  it.each([
    ["a name nobody wrote", [1, 2], "Meera likes figs a lot, and dates"],
    ["a number nobody wrote", [1, 2], "Priya likes 3 figs a lot, and dates"],
    ["words nobody wrote", [1, 2], "Priya adores sweet dried orchard fruits"],
    ["a rule", [3, 4], "Anil lives in Pune and gets invoices first"],
    ["a guess into a fact", [1, 5], "Priya likes figs"],
    [
      "a line that has an end",
      [3, 6],
      "Anil lives in Pune, in Lisbon until spring",
    ],
    ["one line alone", [1], "Priya likes figs"],
    ["a line that is not there", [1, 99], "Priya likes figs"],
  ])("does not let it add %s", (_what, indexes, text) => {
    const { document, changed } = merged(indexes, text);
    expect(changed).toBe(0);
    expect(document).toBe(notes);
  });

  it("uses each line once, and takes out no tag", () => {
    const { document } = applyMerges(
      notes,
      JSON.stringify({
        merges: [
          { indexes: [1, 2], text: "[rule] Priya likes figs a lot, and dates" },
          { indexes: [2, 3], text: "Priya likes figs, Anil lives in Pune" },
        ],
      })
    );
    const [first] = memoryEntries(document);
    expect(first?.kind).toBe("said");
    expect(first?.text).toBe("Priya likes figs a lot, and dates");
    expect(document).toContain("3: Anil lives in Pune");
  });

  it.each(["", "not json", '{"merges":"nope"}'])(
    "%s changes nothing",
    (text) => {
      expect(applyMerges(notes, text)).toEqual({
        document: notes,
        changed: 0,
        verdicts: [],
      });
    }
  );
});

/** A document of these lines, numbered from 0 in their order, so the last is the newest. */
function numbered(...said: readonly string[]) {
  return `<!-- eve-memory-file-v1 lastAllocatedIndex=${String(said.length - 1)} -->\n${said
    .map((line, index) => `${String(index)}: ${line}\n`)
    .join("")}`;
}

/** One probe of a set, by its name. */
function probeNamed(set: readonly JoinProbe[], name: string) {
  const probe = set.find((each) => each.name === name);
  if (!probe) throw new Error(`No probe named ${name}.`);
  return probe;
}

/** What the guard makes of one proposed join of every line of the probe. */
function verdictOn(probe: JoinProbe) {
  const result = applyMerges(
    numbered(...probe.lines),
    JSON.stringify({
      merges: [
        { indexes: probe.lines.map((_, index) => index), text: probe.join },
      ],
    })
  );
  return { applied: result.changed > 0, verdict: result.verdicts[0] };
}

function accepted(set: readonly JoinProbe[], lossy: boolean) {
  return set.filter(
    (probe) => probe.lossy === lossy && verdictOn(probe).applied
  ).length;
}

describe("the tidy's key reads a vowel sign as part of its word (MEM-MERGE-GUARD)", () => {
  it.each(siblingPairs)("keeps %s apart", (_name, one, other) => {
    expect(tidyDocument(numbered(one, other)).changed).toBe(0);
  });

  it("keeps all 24 apart, the memory topic's 8 among them, where the old key joined every one", () => {
    expect(siblingPairs).toHaveLength(24);
    expect(
      siblingPairs.filter(
        ([, one, other]) => tidyDocument(numbered(one, other)).changed > 0
      )
    ).toEqual([]);
    expect(tidyDocument(numbered(...englishPair)).changed).toBe(0);
  });

  it.each(trueDuplicates)("still makes one line of %s", (_name, one, other) => {
    const { document, changed } = tidyDocument(numbered(one, other));
    expect(changed).toBe(1);
    expect(memoryEntries(document)).toHaveLength(1);
  });
});

describe("a join keeps every word and detail of every line it joins (MEM-MERGE-GUARD)", () => {
  it("accepts none of the memory topic's four harmful joins, which today accepts", () => {
    const harmful = new Set<string>(memoryTopicHarmful);
    expect(
      memoryTopicJoins.filter(
        (probe) => harmful.has(probe.name) && verdictOn(probe).applied
      )
    ).toEqual([]);
    expect(accepted(memoryTopicJoins, true)).toBe(0);
    // Containment, a restatement and the Hindi containment join still go through.
    expect(accepted(memoryTopicJoins, false)).toBe(3);
  });

  it("refuses the memory review's inversions through short words, in English and Hindi", () => {
    expect(accepted(memoryReviewJoins, true)).toBe(0);
    expect(accepted(memoryReviewJoins, false)).toBe(3);
    expect(
      verdictOn(probeNamed(memoryReviewJoins, "negation kept stale")).verdict
        ?.result
    ).toBe("refused_newest");
  });

  it("refuses the ontology topic's lossy joins, 4 English and 2 Hindi, and keeps its 4 good ones", () => {
    const lossy = ontologyJoins.filter(({ lossy: loses }) => loses);
    expect(lossy.filter((probe) => verdictOn(probe).applied)).toEqual([]);
    expect(
      ontologyJoins.filter(
        ({ name }) =>
          name.startsWith("lossy:") || name.startsWith("hindi lossy:")
      )
    ).toHaveLength(6);
    expect(accepted(ontologyJoins, false)).toBe(4);
  });

  it("refuses the ontology review's six lossy joins, and, as the price of reading no meaning, its two paraphrases", () => {
    expect(accepted(ontologyReviewJoins, true)).toBe(0);
    expect(accepted(ontologyReviewJoins, false)).toBe(0);
  });

  it("refuses the plan's ten lossy joins and keeps its ten lossless ones", () => {
    expect(twentyJoins).toHaveLength(20);
    expect(accepted(twentyJoins, true)).toBe(0);
    expect(accepted(twentyJoins, false)).toBe(10);
  });

  it("says which line lost what, as a code", () => {
    const byName = (name: string) =>
      verdictOn(probeNamed(twentyJoins, name)).verdict;
    expect(byName("Priya is not vegetarian, reverted")).toEqual({
      result: "refused_newest",
      class: "latin",
    });
    expect(byName("son folded into daughter")?.result).toBe("refused_detail");
    expect(byName("Hindi: रवि reverted to मीरा")).toEqual({
      result: "refused_newest",
      class: "indic",
    });
    expect(byName("containment")?.result).toBe("accepted");
  });
});

describe("what else a join may not do", () => {
  it("is never longer than 400 characters: refused whole, not cut", () => {
    const long = `Prefers aisle seats ${"and quiet hotels ".repeat(25)}`.trim();
    const { document, changed, verdicts } = applyMerges(
      numbered("Prefers aisle seats", long),
      JSON.stringify({ merges: [{ indexes: [0, 1], text: long }] })
    );
    expect(long.length).toBeGreaterThan(400);
    expect(changed).toBe(0);
    expect(document).toBe(numbered("Prefers aisle seats", long));
    expect(verdicts[0]?.result).toBe("refused_length");
  });

  it.each([
    [
      "by its tag, where the list reads nothing",
      "[health] मेरी बेटी को मूंगफली से एलर्जी है",
      "मेरी बेटी को मूंगफली और अंडे से एलर्जी है",
    ],
    ["by the list", "Allergic to peanuts", "Allergic to peanuts and eggs"],
    [
      "by a wording it had",
      "eats everything [was 2026-01-01: allergic to peanuts]",
      "eats everything now",
    ],
  ])("never joins a health line, read %s", (_how, one, other) => {
    const { changed, verdicts } = applyMerges(
      numbered(one, other),
      JSON.stringify({
        merges: [
          {
            indexes: [0, 1],
            text: `${other}, ${one.replace(/\[[^\]]*\]/gu, "")}`,
          },
        ],
      })
    );
    expect(changed).toBe(0);
    expect(verdicts[0]?.result).toBe("refused_health");
  });

  it("joins the same Hindi lines when no tag says health, since the list cannot read them", () => {
    const { changed } = applyMerges(
      numbered(
        "मेरी बेटी को मूंगफली से एलर्जी है",
        "मेरी बेटी को मूंगफली और अंडे से एलर्जी है"
      ),
      JSON.stringify({
        merges: [
          {
            indexes: [0, 1],
            text: "मेरी बेटी को मूंगफली और अंडे से एलर्जी है",
          },
        ],
      })
    );
    expect(changed).toBe(1);
  });

  it("moves what leaned on a line that went onto the line it went into", () => {
    const { document } = applyMerges(
      numbered(
        "Lives in Bangalore",
        "Lives in Indiranagar, Bangalore",
        "[rule] [relies 1] parcels go to the Indiranagar address"
      ),
      JSON.stringify({
        merges: [{ indexes: [0, 1], text: "Lives in Indiranagar, Bangalore" }],
      })
    );
    const [home, rule] = memoryEntries(document);
    expect(home?.index).toBe(0);
    expect(rule?.reliesOn).toEqual([0]);
  });

  it.each([
    ["Birthday is on the 4th of June", "Birthday is on the 4th of June."],
    ["Standing call at 8am", "Standing call at 8am daily"],
    ["Gym bag weighs 10kg", "Gym bag weighs 10kg, blue"],
  ])(
    "keeps a number glued to letters as the line reads it: %s",
    (one, other) => {
      // The live run of 2026-11-13 found these refused, a restatement included (decision TM1).
      const { changed } = applyMerges(
        numbered(one, other),
        JSON.stringify({ merges: [{ indexes: [0, 1], text: other }] })
      );
      expect(changed).toBe(1);
    }
  );

  it("and still never a number inside a longer one", () => {
    const { verdicts } = applyMerges(
      numbered("Flat 402, Hill Road", "Flat 4021, Hill Road"),
      JSON.stringify({
        merges: [{ indexes: [0, 1], text: "Flat 4021, Hill Road" }],
      })
    );
    expect(verdicts[0]?.result).toBe("refused_detail");
  });

  it("never joins a moment", () => {
    const { changed } = applyMerges(
      numbered(
        "[moment 2026-12-01 interview] job interview at Northwind [until 2026-12-02]",
        "job interview at Northwind"
      ),
      JSON.stringify({
        merges: [{ indexes: [0, 1], text: "job interview at Northwind" }],
      })
    );
    expect(changed).toBe(0);
  });
});

describe("a join of two long lines (finding 113)", () => {
  it("keeps every line within what the framework takes back, dropping old wordings first", () => {
    // Devanagari is three bytes a letter, so 650 letters is 1,950 bytes.
    const said = "क".repeat(650);
    const was = "ख".repeat(120);
    const tidied = tidyDocument(
      documentOf(
        `1: ${said} [was 2024-01-01: ${was}]`,
        `2: ${said} [was 2025-01-01: ${was}]`
      )
    );
    const encoder = new TextEncoder();
    for (const line of tidied.document.split("\n").slice(1)) {
      if (line === "") continue;
      const body = line.replace(/^\d+: /u, "");
      expect(
        encoder.encode(body).byteLength,
        "a joined line is too long for the framework to read back"
      ).toBeLessThanOrEqual(2048);
    }
    expect(tidied.document).toContain(said);
  });

  it("keeps a model's proposed join within it too", () => {
    // Each line fits, with two older wordings of 120 letters; the join would keep all four.
    const said = "क".repeat(400);
    const was = "ख".repeat(120);
    const { document, changed } = applyMerges(
      documentOf(
        `1: ${said} [was 2024-01-01: ${was}] [was 2024-02-01: ${was}]`,
        `2: ${said} [was 2025-01-01: ${was}] [was 2025-02-01: ${was}]`
      ),
      JSON.stringify({ merges: [{ indexes: [1, 2], text: said }] })
    );
    expect(changed, "the join was not made at all").toBe(1);
    const encoder = new TextEncoder();
    for (const line of document.split("\n").slice(1)) {
      if (line === "") continue;
      expect(
        encoder.encode(line.replace(/^\d+: /u, "")).byteLength,
        "a model's join is too long for the framework to read back"
      ).toBeLessThanOrEqual(2048);
    }
  });
});
