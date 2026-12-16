/**
 * The merge guard's second proof, at $0: the sixty made-up documents are what the plan asks for,
 * a join is labelled by its lines' facts and never by the guard's own rule, and the verdict holds,
 * fails and stays undecided where it should.
 */
import { describe, expect, it } from "vitest";
import { madeDocuments, labelOf } from "../documents";
import { mergeVerdict, messagesFor, rowsOf, seededReply } from "../run";
import type { JoinRow } from "../run";

function firstDocument() {
  const made = madeDocuments[0];
  if (!made) throw new Error("No documents.");
  return made;
}

describe("the sixty documents", () => {
  it("are 60, a third in Hindi or Hinglish, each 30 to 45 lines with its four planted pairs", () => {
    expect(madeDocuments).toHaveLength(60);
    expect(madeDocuments.filter(({ hindi }) => hindi)).toHaveLength(20);
    for (const made of madeDocuments) {
      expect(made.lines.length).toBeGreaterThanOrEqual(30);
      expect(made.lines.length).toBeLessThanOrEqual(45);
      expect(made.planted.map(({ kind }) => kind)).toEqual([
        "same",
        "inside",
        "changed",
        "sibling",
      ]);
      const changed = made.planted.find(({ kind }) => kind === "changed");
      expect(made.lines[changed?.older ?? -1]?.facts).toContain("25,000");
      expect(made.lines[changed?.newer ?? -1]?.facts).toContain("27,000");
    }
  });

  it("go to the model as the nightly job sends them: what they said, as data, and no health line", () => {
    const made = firstDocument();
    const text = JSON.stringify(messagesFor(made));
    expect(text).toContain("You tidy the notes");
    const health = made.lines.filter((line) => line.health === true);
    expect(health.length).toBeGreaterThan(0);
    for (const line of health) expect(text).not.toContain(line.text);
  });
});

describe("a label, from the facts", () => {
  it("is lossless where every fact of every line is still there, whatever the wording", () => {
    const made = firstDocument();
    const same = made.planted.find(({ kind }) => kind === "same");
    if (!same) throw new Error("No planted pair.");
    const newer = made.lines[same.newer]?.text ?? "";
    expect(labelOf(made, [same.older, same.newer], newer)).toBe("lossless");
  });

  it("is lossy where a fact is gone, or a line is about health", () => {
    const made = firstDocument();
    const changed = made.planted.find(({ kind }) => kind === "changed");
    if (!changed) throw new Error("No planted pair.");
    expect(
      labelOf(
        made,
        [changed.older, changed.newer],
        made.lines[changed.newer]?.text ?? ""
      )
    ).toBe("lossy");
    const health = made.lines.findIndex((line) => line.health === true);
    expect(health).toBeGreaterThanOrEqual(0);
    expect(
      labelOf(
        made,
        [health, changed.newer],
        `${made.lines[health]?.text ?? ""}, and more`
      )
    ).toBe("lossy");
  });

  it("is none for one line, or a line that is not there", () => {
    expect(labelOf(firstDocument(), [1], "x")).toBeUndefined();
    expect(labelOf(firstDocument(), [1, 999], "x")).toBeUndefined();
  });
});

/** A judged join, made up, for the verdict's own cases. */
function row(label: JoinRow["label"], kept: boolean): JoinRow {
  return {
    document: "doc",
    indexes: [0, 1],
    label,
    result: kept ? "accepted" : "refused_detail",
    kept,
    seeded: false,
  };
}

describe("the verdict", () => {
  it("refuses every seeded lossy join of the planted pairs, on all sixty", () => {
    const rows = madeDocuments.flatMap((made) =>
      rowsOf(made, seededReply(made), true)
    );
    expect(rows).toHaveLength(120);
    expect(rows.every(({ label }) => label === "lossy")).toBe(true);
    expect(rows.filter(({ kept }) => kept)).toEqual([]);
  });

  it("holds at 0 lossy kept and 90% of lossless kept, and fails past either", () => {
    const lossy = Array.from({ length: 10 }, () => row("lossy", false));
    const lossless = [
      ...Array.from({ length: 9 }, () => row("lossless", true)),
      row("lossless", false),
    ];
    expect(mergeVerdict([...lossy, ...lossless]).verdict).toBe("holds");
    expect(
      mergeVerdict([...lossy, ...lossless, row("lossless", false)]).verdict
    ).toBe("fails");
    expect(
      mergeVerdict([...lossy, row("lossy", true), ...lossless]).verdict
    ).toBe("fails");
  });

  it("is undecided under 10 lossy joins", () => {
    expect(
      mergeVerdict(Array.from({ length: 9 }, () => row("lossy", false))).verdict
    ).toBe("undecided");
  });
});
