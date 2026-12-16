import { describe, expect, it } from "vitest";
import { readsAsSaid } from "../voice";

describe("a spoken reply heard back against its words (decisions VR7, FI8)", () => {
  it("passes the words said, in a transcriber's own punctuation and case", () => {
    expect(
      readsAsSaid(
        "Tomorrow's looking busy. Dentist at 9:30, call with Sam at 3.",
        "tomorrow's looking busy dentist at nine thirty call with sam at three"
      )
    ).toBe(true);
    expect(readsAsSaid("वणक्कम दोस्त", "वणक्कम दोस्त।")).toBe(true);
  });

  it("refuses a model that answered the words, or said much more than them", () => {
    expect(
      readsAsSaid(
        "Your bill is due on Friday.",
        "I can't help with that, but I can remind you about bills."
      )
    ).toBe(false);
    expect(
      readsAsSaid(
        "Call Sam.",
        "Call Sam. Also, here is a long story about the weather today and tomorrow and the day after."
      )
    ).toBe(false);
  });

  it("refuses silence for words, and too few of them", () => {
    expect(readsAsSaid("Dentist at 9:30", "")).toBe(false);
    expect(
      readsAsSaid(
        "Meera's birthday is on Friday, so order the gift now and it arrives in time.",
        "Meera's birthday"
      )
    ).toBe(false);
  });
});
