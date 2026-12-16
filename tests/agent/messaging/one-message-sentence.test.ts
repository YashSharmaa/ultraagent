/**
 * A send's bubbles as one message (ONR4) never split a sentence (decision JDG16): where the shape
 * cut one at its words (F3Y5), its later words go on after a space, never after a blank line.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("@compose/production", () => ({ productionComposition: {} }));
vi.mock("@db", () => ({ db: {} }));

const { asOneMessage } = await import("@agent/lib/messaging/one-reply");

describe("one message from a reply's bubbles (JDG16)", () => {
  it("goes on with a sentence the shape cut, and keeps a blank line between whole ones", () => {
    expect(
      asOneMessage([
        "When is the VAT return due: Form VAT3 is filed every two months, by the 23rd day of the month after",
        "the period.",
        "Want the rest?",
      ])
    ).toEqual([
      "When is the VAT return due: Form VAT3 is filed every two months, by the 23rd day of the month after the period.\n\nWant the rest?",
    ]);
  });
});
