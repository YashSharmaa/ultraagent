import { describe, expect, it } from "vitest";
import { workSentinel } from "../../ports/llm";
import { startsAtTriage } from "../burst";
import {
  composeBubbles,
  firstBubbleOf,
  firstBubbleReader,
  wordsIn,
} from "../style-guard";

describe("a reply that starts once triage answers", () => {
  const plain = { hasFiles: false, onlyAudio: false };

  it("starts on a whole plain message", () => {
    expect(startsAtTriage({ ...plain, text: "why is the sky blue?" })).toBe(
      true
    );
  });

  it.each([
    "so i was thinking about the",
    "my card is 4111 1111",
    "the code is 4821",
    "",
  ])("waits the window out on %j", (text) => {
    expect(startsAtTriage({ ...plain, text })).toBe(false);
  });

  it("leaves files and voice notes to their own path", () => {
    expect(
      startsAtTriage({ text: "look", hasFiles: true, onlyAudio: false })
    ).toBe(false);
    expect(startsAtTriage({ text: "", hasFiles: true, onlyAudio: true })).toBe(
      false
    );
  });
});

const sentence = (topic: string) =>
  `The ${topic} part works like this, and it takes a little while to explain properly.`;

describe("the first bubble of a long answer", () => {
  const long = [
    sentence("first"),
    sentence("second"),
    sentence("third"),
    sentence("fourth"),
    sentence("fifth"),
  ].join(" ");

  it("is settled once a second bubble has a whole sentence in it", () => {
    const first = firstBubbleOf(long);
    expect(first).toBeDefined();
    expect(composeBubbles(first ?? "").bubbles).toHaveLength(1);
    expect(long.startsWith(first ?? "-")).toBe(true);
    expect(composeBubbles(long).bubbles[0]).toBe(
      composeBubbles(first ?? "").bubbles[0]
    );
  });

  it("is nothing on a reply that fits one bubble", () => {
    expect(firstBubbleOf("sure, here you go. it's sunny.")).toBeUndefined();
  });

  it("is nothing while a sentence is unfinished", () => {
    expect(firstBubbleOf(sentence("only"))).toBeUndefined();
  });

  it.each([
    `${long} "an open quote`,
    `${workSentinel} ${long}`,
    `[[to:1]] ${long}`,
  ])("waits while anything could still change it: %#", (text) => {
    expect(firstBubbleOf(text)).toBeUndefined();
  });

  it("leaves the rest the page it had left, and no more", () => {
    const words = Array.from({ length: 30 }, (_, index) =>
      sentence(`n${String(index)}`)
    ).join(" ");
    const first = firstBubbleOf(words) ?? "";
    const rest = words.slice(first.length);
    const whole = composeBubbles(words);
    const after = composeBubbles(rest, "text", {
      bubbles: 1,
      words: wordsIn(first),
    });
    expect(after.bubbles.length).toBeLessThanOrEqual(whole.bubbles.length - 1);
    expect(after.overflow).toBeDefined();
  });
});

/** Every prefix a stream of `size`-character deltas hands the reader, in order. */
const prefixes = (text: string, size: number) =>
  Array.from({ length: Math.ceil(text.length / size) }, (_, at) =>
    text.slice(0, (at + 1) * size)
  );

describe("the first bubble read as a reply streams (gate stage, cold verifier, decision BOG3)", () => {
  it("gives what firstBubbleOf gives at every step of the stream", () => {
    const replies = [
      Array.from({ length: 40 }, (_, at) => `Ok ${String(at)}.`).join(" "),
      `Sure thing. ${"Here is a longer sentence that keeps the reply going for a while. ".repeat(12)}`,
      'He said "fine. Then" and left. Then he came back with more to say about it all.',
      "Line one\nLine two [[to:1]] three. Four five six.\nSeven.",
    ];
    for (const reply of replies) {
      const reader = firstBubbleReader("text");
      for (const soFar of prefixes(reply, 3)) {
        expect(reader.read(soFar)).toBe(firstBubbleOf(soFar, "text"));
      }
    }
  });

  it("reads again only where a sentence or line ended, or a quote or bracket opened or closed", () => {
    // One bubble of forty short sentences never settles, so every delta used to be read whole,
    // each read composing the bubbles once per sentence end so far.
    const reply = Array.from(
      { length: 40 },
      (_, at) => `Ok ${String(at)}.`
    ).join(" ");
    const reader = firstBubbleReader("text");
    const steps = prefixes(reply, 3);
    for (const soFar of steps) reader.read(soFar);
    const sentenceEnds = 39;
    expect(steps.length).toBeGreaterThan(sentenceEnds * 2);
    expect(reader.reads()).toBeLessThanOrEqual(sentenceEnds + 1);
  });
});
