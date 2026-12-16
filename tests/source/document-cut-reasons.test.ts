/**
 * Every reason a check cuts a statement or heading of a document a job made has a decision on
 * whether the document is made again without it and goes, or is held whole (decision RSA100). Read
 * off the source: each reason the made-document check names (`DocumentHeldWhy` in
 * agent/lib/orchestration/fan-in.ts) has its row in `documentCutGoes`, and each way the judge cuts
 * a claim (a `ClaimBlock`, a claim state that drops it, a steering or a source reason) is mapped here
 * to the reason `whyCut` gives it. A new block, state or reason fails here until it is decided.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const fanIn = readFileSync("agent/lib/orchestration/fan-in.ts", "utf8");
const deterministic = readFileSync("core/judge/deterministic.ts", "utf8");
const verdict = readFileSync("core/judge/verdict.ts", "utf8");

/** The string members of a type union declared as `type Name = | "a" | "b";`. */
function unionMembers(source: string, name: string) {
  const at = source.search(new RegExp(String.raw`type ${name} =`, "u"));
  expect(at).toBeGreaterThanOrEqual(0);
  const body = source.slice(at, source.indexOf(";", at));
  return [...body.matchAll(/"([a-z_]+)"/gu)].map(([, member]) => member ?? "");
}

/** The keys of the object literal assigned to `const name = {`. */
function literalKeys(source: string, name: string) {
  const at = source.indexOf(`const ${name} = {`);
  expect(at).toBeGreaterThanOrEqual(0);
  const body = source.slice(at, source.indexOf("}", at));
  return [...body.matchAll(/^\s+([a-z_]+):\s*"(trims|holds)"/gmu)].map(
    ([, key, goes]) => [key, goes] as const
  );
}

/**
 * The census of 2026-12-05 (RSA100): every reason, what the document then does, and where the
 * check that cuts for it lives.
 */
const decided = {
  // The pages it read say otherwise (`whyCut`, state contradicted): cut, never corrected by code.
  contradicted: "trims",
  // Rested on a page that tried to tell its reader what to say (`whyCut`, silent and steered; the
  // exit check's headings, RSA81).
  steered: "trims",
  // Said something was done with no receipt (`whyCut`, blocked no_receipt or wrong_receipt).
  unproven: "trims",
  // Named a source, link or quote nothing read holds (`whyCut`, misattributed and the other blocks;
  // code's link check in `documentVerdict`).
  unread: "trims",
  // A steering read nobody finished (`whyCut`, steered by "unread").
  other: "trims",
  // A line no judge was asked of copies a page that steers (`documentStatementsOf`, RSA73).
  copies_steering: "holds",
} as const;

/** Each way the judge cuts a claim, by the reason `whyCut` gives it. */
const judgeCuts = {
  blocks: {
    invented_evidence: "unread",
    unseen_address: "unread",
    unread_quote: "unread",
    no_receipt: "unproven",
    wrong_receipt: "unproven",
  },
  // The claim states `decideOutcome` drops, beside the silent ones cut as steered or misattributed.
  droppedStates: ["contradicted", "blocked"],
} as const;

describe("every reason a made document's part is cut has a decision (RSA100)", () => {
  it("names each reason the check gives in `documentCutGoes`, as decided here", () => {
    const reasons = unionMembers(fanIn, "DocumentHeldWhy");
    expect(reasons.toSorted((a, b) => a.localeCompare(b))).toEqual(
      Object.keys(decided).toSorted((a, b) => a.localeCompare(b))
    );
    expect(Object.fromEntries(literalKeys(fanIn, "documentCutGoes"))).toEqual(
      decided
    );
  });

  it("maps every block the judge's code makes to a reason", () => {
    expect(
      unionMembers(deterministic, "ClaimBlock").toSorted((a, b) =>
        a.localeCompare(b)
      )
    ).toEqual(
      Object.keys(judgeCuts.blocks).toSorted((a, b) => a.localeCompare(b))
    );
    // `whyCut` reads the receipt blocks as unproven and every other block as unread.
    expect(fanIn).toMatch(
      /judged\.reason === "no_receipt" \|\| judged\.reason === "wrong_receipt"\s*\?\s*"unproven"\s*:\s*"unread"/u
    );
  });

  it("knows every claim state the verdict drops", () => {
    const dropped = /const dropped = \[\s*\.\.\.of\(([^)]*)\)/u.exec(verdict);
    expect(
      dropped?.[1]?.match(/"([a-z]+)"/gu)?.map((one) => one.slice(1, -1))
    ).toEqual(judgeCuts.droppedStates);
    // The silent ones it drops: steered or misattributed, each read by `whyCut`.
    expect(verdict).toMatch(
      /judged\.reason === "steered" \|\| judged\.reason === "misattributed"/u
    );
    expect(fanIn).toContain('judged.reason === "misattributed"');
    expect(fanIn).toContain('judged.state === "contradicted"');
  });
});

/**
 * No line goes out in a file made again unless it was judged and kept (RSA102): the cold check of
 * da31 found a cut claim reworded in a heading or the title sent in the file made again, since the
 * file was built by looking for a cut line's letters. Read off the source: the file made again is
 * built only by `trimmedSpec`, which takes every part judged by identity and is handed the pass's
 * own list; its read-back is checked by `holdsOnly` against what was kept before it is stored; and
 * nothing in that path looks for a cut line's letters again.
 */
describe("a file made again holds only parts judged and kept (RSA102)", () => {
  const trimmed = readFileSync("core/documents/trimmed.ts", "utf8");
  const at = fanIn.indexOf("async function remadeWithout(");
  const remade = fanIn.slice(at, fanIn.indexOf("\n}\n", at));

  it("finds the function that makes it again", () => {
    expect(at).toBeGreaterThanOrEqual(0);
  });

  it("builds it from the parts judged, by identity, and never by a cut line's letters", () => {
    expect(trimmed).toMatch(/readonly judged: ReadonlySet<string>;/u);
    expect(trimmed).toMatch(/readonly cut: readonly \{ readonly id: string;/u);
    expect(trimmed).toContain(
      "const goes = (id: string) => input.judged.has(id) && !gone.has(id);"
    );
    expect(remade).toMatch(
      /trimmedSpec\(\{[\s\S]*judged: new Set\(found\.judged \?\? \[\]\)/u
    );
    expect(trimmed).not.toContain("withoutSentences");
    expect(remade).not.toContain("sentencesOf");
  });

  it("stores it only once its read-back holds what was kept and nothing else", () => {
    const check = remade.indexOf("holdsOnly(");
    const store = remade.indexOf("keepMadeFile(");
    expect(check).toBeGreaterThan(0);
    expect(store).toBeGreaterThan(check);
    expect(remade.slice(check - 40, check)).toContain("!");
  });
});
