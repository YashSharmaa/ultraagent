/**
 * The "On it" line as a set that rotates (the founder, 2026-12-06: "prepare a bunch of different
 * sentences so it rotates"; decisions OIR1 to OIR4). The set is copy in the plane, so a change to
 * it takes a reviewed deploy, as all person-facing copy does (G1); each line is in the bot's voice and promises no time; a conversation never
 * hears the one before twice in a row, and none comes back until the rest have gone; a retry of a
 * turn draws the line it drew; a person writing in Hindi gets the Hindi set; and every recogniser a
 * lane uses accepts every line of every set.
 */
import { describe, expect, it } from "vitest";
import controlPlane from "@config/control-plane";
import { passesUnchanged } from "@core/turn/greetings";
import { fixedLineIn } from "@core/turn/language";
import { pickOnItLine } from "@core/turn/send-budget";
import { answersAmong, scoreI13 } from "../../scripts/lib/acceptance-keys";
import { isOnItLine, onItBroken } from "../../scripts/lib/on-it";

const { onIt, onItIn } = controlPlane.copy;

/** Turns of one conversation, one after another: what each drew, as its rows would hold it. */
function conversation(lines: readonly string[], keys: readonly string[]) {
  const said: string[] = [];
  for (const turnKey of keys) {
    const { line } = pickOnItLine({
      lines,
      turnKey,
      saidNewestFirst: said.toReversed(),
    });
    said.push(line);
  }
  return said;
}

const keysOf = (prefix: string, count: number) =>
  Array.from({ length: count }, (_, at) => `${prefix}-turn-${String(at)}`);

describe("the set's words (OIR1)", () => {
  it("holds at least ten lines in English, each once", () => {
    expect(onIt.length).toBeGreaterThanOrEqual(10);
    expect(new Set(onIt).size).toBe(onIt.length);
  });

  it.each(onIt)("'%s' is in the bot's voice and promises no time", (line) => {
    // No dash, no exclamation, no emoji, one bubble, sentence case.
    expect(line).not.toMatch(/[–—!]|\s-\s|\n/u);
    expect(line).not.toMatch(/\p{Extended_Pictographic}/u);
    expect(line[0]).toBe(line[0]?.toUpperCase());
    // No time it cannot keep. "As soon as it's ready" ties the result to the work, not to a
    // time, so it stays; a bare "soon" goes.
    expect(line).not.toMatch(
      /\b(?:minutes?|seconds?|hours?|shortly|(?<!as )soon(?! as)|in a bit|right away)\b/iu
    );
    // It says the result comes here.
    expect(line).toMatch(/\bhere\b/iu);
    // The output guard and the voice trims would send it as written.
    expect(passesUnchanged(line)).toBe(true);
  });

  it("each language's set holds each line once", () => {
    for (const lines of Object.values(onItIn)) {
      expect(new Set(lines).size).toBe(lines.length);
    }
  });
});

describe("which line goes (OIR2, OIR3)", () => {
  it("ten sends in one conversation: all from the set, none twice", () => {
    const said = conversation(onIt, keysOf("a", 10));
    expect(said.every((line) => onIt.includes(line))).toBe(true);
    expect(new Set(said).size).toBe(10);
  });

  it("past the whole set it starts again, never the same twice in a row, and each round uses every line", () => {
    const said = conversation(onIt, keysOf("b", onIt.length * 3));
    for (let at = 1; at < said.length; at += 1) {
      expect(said[at]).not.toBe(said[at - 1]);
    }
    for (let round = 0; round < 3; round += 1) {
      const part = said.slice(round * onIt.length, (round + 1) * onIt.length);
      expect(new Set(part).size).toBe(onIt.length);
    }
  });

  it("a retry of one turn draws the same line", () => {
    const before = conversation(onIt, keysOf("c", 4)).toReversed();
    const once = pickOnItLine({
      lines: onIt,
      turnKey: "c-retry",
      saidNewestFirst: before,
    });
    const again = pickOnItLine({
      lines: onIt,
      turnKey: "c-retry",
      saidNewestFirst: before,
    });
    expect(again).toEqual(once);
    expect(before).not.toContain(once.line);
  });

  it("two conversations share nothing: each draws from its own rows alone", () => {
    const keys = keysOf("d", 6);
    const alone = conversation(onIt, keys);
    // Another conversation's lines are not in this one's rows, so they change nothing here.
    conversation(onIt, keysOf("e", 9));
    expect(conversation(onIt, keys)).toEqual(alone);
  });

  it("lines not of the set (the still-working line, an older wording) are passed over", () => {
    const { line } = pickOnItLine({
      lines: onIt,
      turnKey: "f",
      saidNewestFirst: ["One sec.", "Some older wording."],
    });
    expect(line).toBe(
      pickOnItLine({ lines: onIt, turnKey: "f", saidNewestFirst: [] }).line
    );
  });

  it("a set of one says its one line", () => {
    const one = ["Only line here."];
    expect(conversation(one, keysOf("g", 3))).toEqual([
      "Only line here.",
      "Only line here.",
      "Only line here.",
    ]);
  });

  it("someone writing in Hindi draws from the Hindi set, rotating as the English does", () => {
    const lines = fixedLineIn("मेरे लिए गोवा की सस्ती फ्लाइट ढूंढो", onItIn, onIt);
    expect(lines).toBe(onItIn.Devanagari);
    expect(lines.length).toBeGreaterThan(1);
    const said = conversation(lines, keysOf("h", lines.length));
    expect(new Set(said).size).toBe(lines.length);
    const hinglish = fixedLineIn(
      "mere liye goa ki sasti flight dhundho yaar",
      onItIn,
      onIt
    );
    expect(hinglish).toBe(onItIn.hinglish);
  });
});

describe("every recogniser accepts every line (OIR4)", () => {
  const every = [...onIt, ...Object.values(onItIn).flat()];

  it.each(every)("a lane knows '%s' as the On it line", (line) => {
    expect(isOnItLine(line)).toBe(true);
    expect(isOnItLine(` ${line}\n`)).toBe(true);
    expect(onItBroken([line, "Found three flights."])).toBeUndefined();
    expect(onItBroken(["Found three flights.", line])).toBeDefined();
  });

  it("two lines of the set in one turn break the rule, whichever two", () => {
    expect(onItBroken([onIt[0] ?? "", onIt[1] ?? ""])).toBe(
      '2 "On it" lines in one turn'
    );
  });

  it("an answer is not the line", () => {
    expect(isOnItLine("On it: opening google.com to take IndiGo")).toBe(false);
    expect(
      isOnItLine("Found three flights; the cheapest leaves at 7:40.")
    ).toBe(false);
  });
});

describe("the scoring keys count no line of the set as an answer (OIR5)", () => {
  const every = [...onIt, ...Object.values(onItIn).flat()];

  it.each(every)("'%s' is no answer bubble", (line) => {
    const answer = "Found three flights; the cheapest leaves at 7:40.";
    expect(
      answersAmong([
        { at: 1, text: line },
        { at: 2, text: answer },
      ])
    ).toBe(1);
  });

  it.each(every)(
    "'%s' before the answer scores as the answer alone",
    (line) => {
      const answer = "Found three flights; the cheapest leaves at 7:40.";
      const alone = scoreI13({
        askedAt: 0,
        bubbles: [{ at: 2, text: answer }],
        files: [],
        facts: {},
      });
      const withLine = scoreI13({
        askedAt: 0,
        bubbles: [
          { at: 1, text: line },
          { at: 2, text: answer },
        ],
        files: [],
        facts: {},
      });
      expect(withLine).toEqual(alone);
    }
  );
});
