/**
 * A full answer's bubbles (decisions OWN5, QCN25, QCN27): every line said and no page, and a piece
 * longer than one message goes on in the next where a paragraph, a line or a word ends, so no word
 * is cut or lost. Made-up words only.
 */
import { describe, expect, it } from "vitest";
import { composeFull } from "@core/turn/style-guard";

const wordsOf = (text: string) => text.split(/\s+/u).filter(Boolean);

describe("composeFull", () => {
  it("goes on past a message's most at a word, never inside one, and loses no word", () => {
    // One item of a list, read as one however long (so never cut at a sentence), longer than the
    // most a message carries.
    const text = `1. ${Array.from(
      { length: 400 },
      (_, at) => `The shelf ${String(at)} lamp ships on day ${String(at)}.`
    ).join(" ")}`;
    const most = 1000;
    const pieces = composeFull(text, most);
    expect(pieces.length).toBeGreaterThan(1);
    for (const piece of pieces) expect(piece.length).toBeLessThanOrEqual(most);
    expect(pieces.flatMap(wordsOf)).toEqual(wordsOf(text));
  });

  it("cuts a word longer than a message only between characters, never inside a pair", () => {
    // 🌿 is two UTF-16 units: an odd most would land inside one pair at every cut.
    const word = "🌿".repeat(700);
    const most = 301;
    const pieces = composeFull(word, most);
    expect(pieces.length).toBeGreaterThan(1);
    for (const piece of pieces) {
      expect(piece.length).toBeLessThanOrEqual(most);
      expect(piece.isWellFormed()).toBe(true);
    }
    expect(pieces.join("")).toBe(word);
  });

  it("holds no page: a long answer's last lines are said, with nothing for 'Want the rest?'", () => {
    const text = [
      "Here is who, best first.",
      ...Array.from(
        { length: 14 },
        (_, at) =>
          `${String(at + 1)}. Person ${String(at + 1)}: one thread about the shelf plan, your mail of October ${String(at + 1)} has had no answer from them, and the thread stopped after your reply.`
      ),
      "Gone quiet for 7 days or more: 3 wrote to you and have no answer from you.",
      "Want me to draft a note to the first three?",
    ].join("\n");
    const said = composeFull(text, 4096).join("\n");
    for (const line of text.split("\n")) expect(said).toContain(line);
  });
});
