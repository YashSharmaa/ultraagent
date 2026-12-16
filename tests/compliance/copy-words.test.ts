/**
 * Words the product never uses about itself (legal review 2026-11-06): it is not a friend, it does
 * not "get" anyone, it is not always there, and it is not therapy or counselling. Every sentence
 * the system says on its own behalf lives in config, so this reads all of it: copy, pages, each
 * market's disclosure and notices, and the public record's own words. A sentence that says what
 * it is not, such as "not a friend", is the one place a word may stand. Decision LB11.
 */
import { describe, expect, it } from "vitest";
import { z } from "zod";
import controlPlane from "@config/control-plane";
import { publicPages } from "@config/public-pages";

// "gets you a copy" is an errand, not a relationship.
const banned =
  /\b(?:friends?|gets you(?! (?:a|an|the|your|to|into|back)\b)|always there|therap(?:y|ies|ist|eutic)|counsell?ing|counsell?or)\b/iu;
/** Saying what it is not is the point of those lines, so a negation beside the word passes. */
const denies =
  /\b(?:not|never|isn't|aren't|no|don't|can't|cannot|claim)\b[^.?!]*$/iu;

/** Every string a config value's JSON holds, keys included. */
function stringsOf(json: string, path: string): [string, string][] {
  const literal = /"((?:[^"\\]|\\.)*)"/gu;
  return [...json.matchAll(literal)].map((match) => [
    path,
    z.string().parse(JSON.parse(`"${match[1] ?? ""}"`)),
  ]);
}

function offending(text: string) {
  const hits: string[] = [];
  for (const match of text.matchAll(new RegExp(banned.source, "giu"))) {
    const before = text.slice(0, match.index);
    if (!denies.test(before)) hits.push(match[0]);
  }
  return hits;
}

describe("copy rules", () => {
  it("uses none of the banned words about itself, anywhere in config", () => {
    const every = [
      ...stringsOf(JSON.stringify(controlPlane.copy), "copy"),
      ...stringsOf(JSON.stringify(controlPlane.pages), "pages"),
      ...stringsOf(JSON.stringify(publicPages), "publicPages"),
      ...Object.entries(controlPlane.markets).flatMap(([id, market]) =>
        stringsOf(
          JSON.stringify({
            disclosure: market.disclosure,
            notices: market.notices,
          }),
          `markets.${id}`
        )
      ),
    ];
    expect(every.length).toBeGreaterThan(100);
    const found = every.flatMap(([path, text]) =>
      offending(text).map((word) => `${path}: ${word}`)
    );
    expect(found).toEqual([]);
  });

  it("catches each word, and lets a denial stand", () => {
    expect(offending("Think of me as a friend.")).toEqual(["friend"]);
    expect(offending("Someone who gets you.")).toEqual(["gets you"]);
    expect(offending("I'm always there for you.")).toEqual(["always there"]);
    expect(offending("Like therapy, in your pocket.")).toEqual(["therapy"]);
    expect(offending("Free counselling.")).toEqual(["counselling"]);
    expect(offending("I'm an AI, not a friend or a therapist.")).toEqual([]);
  });
});
