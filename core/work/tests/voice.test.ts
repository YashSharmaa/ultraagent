import { describe, expect, it } from "vitest";
import {
  checkDraft,
  firstNameOf,
  fitDraft,
  learnStyle,
  ownWords,
  styleNoteText,
} from "../voice";

const names = ["Ana", "Neha", "Raj", "Sarah", "Vikram"];
const middle = (n: number) =>
  Array.from(
    { length: n },
    (_, at) =>
      ["sounds", "good", "to", "me", "and", "we", "can", "sort", "the", "rest"][
        at % 10
      ]
  ).join(" ");

/** Fifty replies the way Yash writes: "Hi Ana,", about 45 words, "Cheers,\nYash", no "!". */
const sent = Array.from({ length: 50 }, (_, at) =>
  [
    `Hi ${names[at % names.length] ?? "Ana"},`,
    "",
    `${middle(40 + (at % 11))}.`,
    "",
    "Cheers,",
    "Yash",
    "",
    "On Mon, 2 Nov 2026 at 10:00, Someone <someone@example.com> wrote:",
    "> I hope this email finds you well! Can we meet?",
  ].join("\n")
);

describe("the style note", () => {
  it("is learnt from their own words, never from the thread they quoted", () => {
    expect(ownWords(sent[0] ?? "")).not.toContain("finds you well");
    const note = learnStyle(sent);
    expect(note).toEqual(
      expect.objectContaining({
        greeting: "Hi {first name},",
        signOff: "Cheers, Yash",
        exclamations: "never",
        learntFrom: 50,
      })
    );
    expect(note.medianWords).toBeGreaterThanOrEqual(42);
    expect(note.medianWords).toBeLessThanOrEqual(48);
    expect(note.avoid).toContain("I hope this email finds you well");
    expect(styleNoteText(note)).toContain('sign off "Cheers, Yash"');
  });

  it("holds a model's draft to it: greeting, sign-off, no stock lines, no exclamation marks", () => {
    const note = learnStyle(sent);
    const draft = [
      "Dear Ana,",
      "",
      "I hope this email finds you well! Thursday 3pm works for me. Could you bring the PO along so we can sign it off then?",
      "",
      "Best regards,",
      "Yash Sharma",
    ].join("\n");
    const fitted = fitDraft(
      draft,
      note,
      firstNameOf("Ana Gomez <ana@acme.example>")
    );
    expect(fitted.body.split("\n")[0]).toBe("Hi Ana,");
    expect(fitted.body.endsWith("Cheers,\nYash")).toBe(true);
    expect(fitted.body).not.toContain("!");
    expect(fitted.body).not.toContain("finds you well");
    expect(fitted.fixed).toEqual(
      expect.arrayContaining(["greeting", "sign-off", "stock lines"])
    );
    expect(checkDraft(fitted.body, note, "Ana")).toEqual({
      greeting: true,
      signOff: true,
      length: true,
      exclamations: true,
      stock: [],
    });
  });

  it("says when it found no pattern rather than inventing one", () => {
    const note = learnStyle(["ok", "fine thanks"]);
    expect(note.greeting).toBeUndefined();
    expect(styleNoteText(note)).toContain("couldn't see a pattern");
  });
});
