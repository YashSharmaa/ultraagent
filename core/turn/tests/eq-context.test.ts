/** What the EQ round adds to a turn's note (sections 2.3 and 4.3): the mode, what we sent first, the name. */
import { describe, expect, it } from "vitest";
import { modeNoteMarker } from "../eq/modes";
import type { EqRead } from "../eq/modes";
import {
  buildTurnContext,
  modeNotes,
  sentFirstNote,
  tiesNote,
} from "@tests/helpers/turn-notes";

const base = {
  now: Date.parse("2026-11-11T09:12:00Z"),
  route: "tools",
  disclosedThisTurn: false,
  unansweredEarlier: false,
} as const;

const withRead = (read: EqRead, warmthHeld = false) =>
  buildTurnContext({ ...base, eq: { read, warmthHeld } });

const modeLines = (notes: readonly string[]) =>
  notes.filter((note) => note.startsWith(modeNoteMarker));

describe("the mode's line on the turn's note", () => {
  it("puts one line for each mode on the note, near the end", () => {
    for (const mode of [
      "care",
      "heard",
      "steady",
      "celebrate",
      "play",
      "repair",
      "farewell",
    ] as const) {
      const notes = withRead({ mode });
      expect(modeLines(notes)).toEqual([
        `${modeNoteMarker} ${modeNotes[mode]}`,
      ]);
      expect(notes.at(-1)).toBe(`${modeNoteMarker} ${modeNotes[mode]}`);
    }
  });

  it("adds nothing on a plain turn, a late one, a crisis turn, or with no mode at all", () => {
    for (const read of [
      { mode: "plain" },
      { mode: "plain", late: true },
      { mode: "held" },
      {},
    ] as const) {
      expect(modeLines(withRead(read))).toEqual([]);
    }
    expect(modeLines(buildTurnContext(base))).toEqual([]);
  });

  it("never adds one beside a crisis pause or where the persona is off", () => {
    const paused = buildTurnContext({
      ...base,
      crisisPause: { resource: "988", referredNow: true },
      eq: { read: { mode: "heard" }, warmthHeld: false },
    });
    expect(modeLines(paused)).toEqual([]);
    const plainMarket = buildTurnContext({
      ...base,
      withoutPersona: true,
      eq: { read: { mode: "celebrate", ties: true }, warmthHeld: false },
      callName: "Dhruv",
    });
    expect(modeLines(plainMarket)).toEqual([]);
    expect(plainMarket.join("\n")).not.toContain("Dhruv");
  });

  it("puts the ties line on the wire for someone who leans on us, beside the mode", () => {
    const notes = withRead({ mode: "heard", ties: true });
    expect(modeLines(notes)).toEqual([
      `${modeNoteMarker} ${modeNotes.heard} ${tiesNote}`,
    ]);
    expect(withRead({ mode: "plain", ties: true }).join("\n")).toContain(
      "point gently to someone in their life"
    );
  });

  it("drops the emoji from a celebration while warmth waits", () => {
    expect(withRead({ mode: "celebrate" }, true).join("\n")).toContain(
      "with no emoji"
    );
  });

  it("drops it where our reaction already celebrated, so the words never say it again (EQ79)", () => {
    const notes = buildTurnContext({
      ...base,
      reactedWith: "celebrate",
      eq: { read: { mode: "celebrate" }, warmthHeld: false },
    });
    const [line] = modeLines(notes);
    expect(line).toContain("with no emoji");
    expect(line).not.toContain("one emoji or none");
    // The reaction's own line still says not to repeat it, beside the mode's.
    expect(notes.join("\n")).toContain("You already put a celebration");
    // With no reaction of ours, one emoji or none, as before.
    expect(modeLines(withRead({ mode: "celebrate" }))[0]).toContain(
      "one emoji or none"
    );
  });
});

describe("what we sent first, said truly (section 2.3)", () => {
  it("keeps today's words for what they asked to be told", () => {
    expect(
      sentFirstNote([
        { text: "Reminder: call the bank", kind: "reminder" },
        { text: "Your report is ready", kind: "report" },
      ])
    ).toBe(
      "Since they last wrote, you sent them this on your own, because they asked to be told. It is what they may be answering, oldest first:\nReminder: call the bank\nYour report is ready"
    );
  });

  it("never says they asked for help they never asked for", () => {
    const note = sentFirstNote([
      { text: "Your 3pm clashes with the dentist", kind: "help" },
    ]);
    expect(note).toContain(
      "because you noticed it and they said you could speak up"
    );
    expect(note).not.toContain("asked to be told");
  });

  it("says a follow-up came after something in their life, and how to answer one", () => {
    const note = sentFirstNote([
      { text: "Hope the interview went well ❤️", kind: "moment" },
    ]);
    expect(note).toContain(
      "after something in their life, from their calendar or what they told you"
    );
    expect(note).toContain(
      "If they say how it went, answer that, and do the offer if they take it up."
    );
  });

  it("says each line's reason when they differ, and none it does not know", () => {
    const note = sentFirstNote([
      { text: "Reminder: gym", kind: "reminder" },
      { text: "Hope the pitch went well ❤️", kind: "moment" },
      { text: "Something of ours", kind: "other" },
    ]);
    expect(note.split("\n")).toEqual([
      "Since they last wrote, you sent them this on your own. It is what they may be answering, oldest first, each with why it went:",
      "Reminder: gym (because they asked to be told)",
      "Hope the pitch went well ❤️ (after something in their life, from their calendar or what they told you)",
      "Something of ours",
      "If they say how it went, answer that, and do the offer if they take it up.",
    ]);
    expect(sentFirstNote([{ text: "Hi", kind: "other" }])).toBe(
      "Since they last wrote, you sent them this on your own. It is what they may be answering, oldest first:\nHi"
    );
  });

  it("is on the note whenever something went first", () => {
    const notes = buildTurnContext({
      ...base,
      sentFirst: [{ text: "Your 3pm clashes", kind: "help" }],
    });
    expect(notes.join("\n")).toContain("they said you could speak up");
  });
});

describe("their name, sparingly (section 2.3)", () => {
  it("gives the name they go by, for a greeting or a moment that matters only", () => {
    const notes = buildTurnContext({ ...base, callName: "Dhruv" }).join("\n");
    expect(notes).toContain('They go by "Dhruv".');
    expect(notes).toContain("never in routine replies");
  });
});
