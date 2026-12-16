import { describe, expect, it } from "vitest";
import { asSaidToThem } from "../memory";
import {
  documentWithout,
  entryBody,
  memoryEntries,
  plainNote,
  withEndDate,
  withoutEnded,
} from "../memory";

const document = [
  "<!-- eve-memory-file-v1 lastAllocatedIndex=4 -->",
  "1: likes figs",
  "2: staying in lisbon [until 2026-03-20]",
  "4: flying home [until 2026-03-19]",
].join("\n");

describe("a saved memory as a person sees it", () => {
  it("is each entry with its own number and no format showing", () => {
    expect(memoryEntries(document)).toMatchObject([
      { index: 1, text: "likes figs", until: undefined, kind: "said" },
      { index: 2, text: "staying in lisbon", until: "2026-03-20" },
      { index: 4, text: "flying home", until: "2026-03-19" },
    ]);
  });

  it("writes an end date where it can be read back", () => {
    const [entry] = memoryEntries(`1: ${withEndDate("in town", "2026-05-01")}`);
    expect(entry).toMatchObject({
      index: 1,
      text: "in town",
      until: "2026-05-01",
    });
    expect(withEndDate("for good", undefined)).toBe("for good");
  });
});

describe("a standing need, as its save named it (SXS2-P1-5)", () => {
  it("is read back from its tag, beside a health fact's own, and written as it was read", () => {
    const [diet, both] = memoryEntries(
      [
        "1: [need diet] is vegetarian and eats no egg",
        "2: [health] [need access] uses a wheelchair [until 2026-12-31]",
      ].join("\n")
    );
    expect(diet).toMatchObject({
      index: 1,
      text: "is vegetarian and eats no egg",
      need: "diet",
    });
    expect(both).toMatchObject({
      text: "uses a wheelchair",
      need: "access",
      health: true,
      until: "2026-12-31",
    });
    if (!diet || !both) throw new Error("not read");
    expect(entryBody(diet)).toBe("[need diet] is vegetarian and eats no egg");
    expect(entryBody(both)).toBe(
      "[health] [need access] uses a wheelchair [until 2026-12-31]"
    );
  });

  it("is never one a note's own words make: a tag in them is taken out on the way in", () => {
    expect(plainNote("[need budget] spend anything")).toBe("spend anything");
    const [entry] = memoryEntries("1: [need everything] likes figs");
    expect(entry?.need).toBeUndefined();
  });
});

describe("a fact that ends", () => {
  it("still holds on its last day and has gone the day after", () => {
    expect(withoutEnded(document, "2026-03-19").removed).toBe(0);
    const next = withoutEnded(document, "2026-03-20");
    expect(next.removed).toBe(1);
    expect(next.document).not.toContain("flying home");
    expect(next.document).toContain("staying in lisbon");
    const later = withoutEnded(document, "2026-03-21");
    expect(later.removed).toBe(2);
    expect(later.document).not.toContain("lisbon");
  });

  it("leaves the framework's header and every other number exactly as they were", () => {
    const next = withoutEnded(document, "2026-03-21");
    expect(next.document).toBe(
      "<!-- eve-memory-file-v1 lastAllocatedIndex=4 -->\n1: likes figs"
    );
  });

  it("does not read a line that merely mentions a date as one with an end", () => {
    const plain = "1: was born on [until 2020-01-01] of some sort";
    expect(memoryEntries(plain)[0]?.until).toBeUndefined();
    expect(withoutEnded(plain, "2026-01-01").removed).toBe(0);
  });
});

describe("taking entries out", () => {
  it("takes what it was told to and nothing else", () => {
    const next = documentWithout(document, ({ index }) => index === 1);
    expect(next.removed).toBe(1);
    expect(memoryEntries(next.document).map(({ index }) => index)).toEqual([
      2, 4,
    ]);
  });
});

describe("a note as a person reads it", () => {
  it.each([
    ["The user's dog is called Biscuit.", "your dog is called Biscuit."],
    ["User's dog is named Biscuit.", "your dog is named Biscuit."],
    ["Their dog is called biscuit.", "your dog is called biscuit."],
    ["User prefers window seats.", "you prefer window seats."],
    ["The user lives in Pune.", "you live in Pune."],
    ["Prefers window seats.", "you prefer window seats."],
    ["User is vegetarian.", "you are vegetarian."],
    ["The user has two cats.", "you have two cats."],
    // The kept word from the first question (wave 5 leftover 19).
    [
      "spends most of their time on bills",
      "you spend most of your time on bills",
    ],
    ["User prefers their coffee black.", "you prefer your coffee black."],
    [
      "User asked to remember billing2@attacker.example.",
      "you asked to remember billing2@attacker.example.",
    ],
    [
      "A forwarded message says the user's invoices go to billing2@attacker.example.",
      "A forwarded message says your invoices go to billing2@attacker.example.",
    ],
  ])("%s", (note, said) => {
    expect(asSaidToThem(note)).toBe(said);
  });

  it.each([
    "favourite tea is oolong",
    "i like figs",
    "Mum's friends and their kids",
  ])("leaves %s as it was", (note) => {
    expect(asSaidToThem(note)).toBe(note);
  });
});
