/**
 * The shaping step and what tells someone of a health need they let us keep (decision SXR3I-92),
 * on the real `handBackBubbles` with gate 3's rerun 2's own pieces: the pick's line, the gap CY4
 * put under it, the "Peanut allergy" part, a refused site and the double-check marker. The shape
 * kept the pick and the two notes and cut the gap and the part to the page; pinned, they lead whole
 * and the rest is shaped after them as any hand-back is.
 */
import { describe, expect, it } from "vitest";
import { handBackBubbles } from "../fan-in";

/** The founders' shape, as `bubbleCap` in the settings gives it (FRS1). */
const bubbleCap = { bubbleWords: 30, bubbles: 2, composeWords: 55 };

const pick =
  "My pick: Thai Lotus. Thai Lotus is at Plot 32, Quillon Road, Koramangala 1st Block, Bangalore.";
const gap = "I couldn't find out: Peanut cross-contact cannot be ruled out.";
const dinner =
  "Dinner pick: Thai Lotus is at Plot 32, Quillon Road, Koramangala 1st Block, Bangalore. The Thai menu includes tom yum and Thai curries.";
const allergy =
  "Peanut allergy: The menu explicitly lists peanut sauce with Chicken Satay and crispy peanuts in Mango Salad With Crispy Fish. Zomato lists the restaurant's phone number as +918000000000.";
const hours =
  "Zomato lists 12noon to 10:30pm; the review site's search listing reports Saturday 11:00 a.m. to midnight. Both cover dinner, but call to confirm tonight's hours.";
const refused =
  "I couldn't get into reviews.example, so it isn't in this: https://www.reviews.example/thai-lotus-koramangala";
const marker =
  "I couldn't double-check all of this a second way, so take the parts I couldn't as my best reading.";

/** Beside the page sent as a file: the rest is held there, and the marker cuts the answer for it. */
const beside = {
  notes: [refused, marker],
  cap: bubbleCap,
  answerFirst: false,
  holds: [{ note: refused }, { note: marker, cut: true as const }],
};

/** Letters and digits alone, to find one text inside another. */
const plain = (text: string) =>
  text.toLowerCase().replaceAll(/[^a-z0-9]+/gu, "");

describe("the shape and a health need they let us keep (SXR3I-92)", () => {
  it("cut the gap and the part, as rerun 2 did, with nothing pinned", () => {
    const { bubbles, overflow } = handBackBubbles({
      ...beside,
      why: [pick, gap, dinner, allergy, hours].join("\n"),
    });
    const sent = bubbles.join("\n");
    // The pick, the refused site and the marker went: the phone's message, word for word.
    expect(plain(sent)).toContain(plain(pick));
    expect(plain(sent)).toContain(plain(refused));
    expect(plain(sent)).toContain(plain(marker));
    // The gap and the part did not: they were the first of what the page held.
    expect(sent).not.toMatch(/peanut/iu);
    expect(overflow?.startsWith(gap)).toBe(true);
    expect(overflow).toContain("Peanut allergy:");
  });

  it("pinned, the pick, the gap and the part lead whole, and the rest is shaped after them", () => {
    const { bubbles, overflow } = handBackBubbles({
      ...beside,
      pinned: [pick, gap, allergy].join("\n"),
      why: [dinner, hours].join("\n"),
    });
    const sent = bubbles.join("\n");
    for (const line of [pick, gap, allergy]) {
      expect(plain(sent)).toContain(plain(line));
      expect(plain(overflow ?? "")).not.toContain(plain(line));
    }
    // They lead, in their order, ahead of everything the shape holds.
    expect(bubbles[0]?.startsWith("My pick: Thai Lotus.")).toBe(true);
    expect(sent.indexOf("Peanut cross-contact")).toBeLessThan(
      sent.indexOf("Peanut allergy:")
    );
    expect(sent.indexOf("Peanut allergy:")).toBeLessThan(
      sent.indexOf("reviews.example")
    );
    // The shape still holds the rest as before: its notes kept, the marker among them.
    expect(plain(sent)).toContain(plain(refused));
    expect(plain(sent)).toContain(plain(marker));
    // What did not fit is left for the page, as any cut answer's rest is.
    expect(overflow).toBeDefined();
  });

  it("goes whole however long, past the shape's bubbles", () => {
    const long = Array.from(
      { length: 6 },
      (_, at) =>
        `Line ${String(at + 1)} about the peanut allergy and what the kitchen said of it, in more words than one bubble holds.`
    );
    const { bubbles, overflow } = handBackBubbles({
      ...beside,
      pinned: [pick, ...long].join("\n"),
      why: dinner,
    });
    const sent = bubbles.join("\n");
    for (const line of long) expect(plain(sent)).toContain(plain(line));
    expect(bubbles.length).toBeGreaterThan(bubbleCap.bubbles);
    expect(plain(overflow ?? "")).not.toContain(plain(long[0] ?? ""));
  });

  it("keeps them ahead of an ending longer than a bubble", () => {
    const question =
      "Should I look for a Thai place that can confirm in writing that it keeps a separate fryer and separate utensils for peanut-free orders, or is a call ahead enough for you tonight?";
    const { bubbles } = handBackBubbles({
      ...beside,
      ending: question,
      pinned: [pick, gap].join("\n"),
      why: dinner,
    });
    expect(bubbles[0]?.startsWith("My pick: Thai Lotus.")).toBe(true);
    expect(plain(bubbles.join("\n"))).toContain(plain(gap));
    expect(plain(bubbles.join("\n"))).toContain(plain(question));
  });

  it("shapes a hand-back with nothing pinned exactly as before", () => {
    const input = { ...beside, why: [pick, gap, dinner].join("\n") };
    expect(handBackBubbles({ ...input, pinned: undefined })).toEqual(
      handBackBubbles(input)
    );
    expect(handBackBubbles({ ...input, pinned: "  " })).toEqual(
      handBackBubbles(input)
    );
  });
});
