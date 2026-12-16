import { describe, expect, it } from "vitest";
import {
  readReminder,
  reminderAt,
  reminderFramed,
  reminderSay,
  reminderSetLine,
} from "../reminder-words";

describe("a reminder never goes bare (acceptance run 05, 2026-11-26; SXS1-8)", () => {
  it("frames the run's own words as the English path frames its own, a capital verb as a lower one", () => {
    // It went out as "Call the plumber.", nothing to tell it from an order of ours.
    expect(reminderFramed("Call the plumber.")).toBe(
      "⏰ Time to call the plumber."
    );
    expect(reminderFramed("Send the weekly update to the team.")).toBe(
      "⏰ Time to send the weekly update to the team."
    );
    // Only the frame is added: their words end as they were written.
    expect(reminderFramed("take the bins out")).toBe(
      "⏰ Time to take the bins out"
    );
    // The English path's own line is unchanged.
    expect(reminderSay("call the plumber")).toBe(
      "⏰ Time to call the plumber."
    );
  });

  it("puts any other words under the clock as written, in whatever language they are", () => {
    expect(reminderFramed("Meera's birthday is on Sunday")).toBe(
      "⏰ Meera's birthday is on Sunday"
    );
    expect(reminderFramed("Llama al fontanero.")).toBe(
      "⏰ Llama al fontanero."
    );
    expect(reminderFramed("मम्मी को फ़ोन करो")).toBe("⏰ मम्मी को फ़ोन करो");
    // A word that only starts like a verb is no verb: never "Time to check-in opens".
    expect(reminderFramed("Check-in opens at 9.")).toBe(
      "⏰ Check-in opens at 9."
    );
    expect(reminderFramed("Calling hours end at 6.")).toBe(
      "⏰ Calling hours end at 6."
    );
  });

  it("leaves words that already say they are a reminder as they are", () => {
    for (const said of [
      "⏰ Time to call mum.",
      "⏰ Reminder: the dentist appointment.",
      "Reminder: pick up the kids at 3",
      "Don't forget the passport!",
    ]) {
      expect(reminderFramed(said)).toBe(said);
    }
  });
});

// 2026-11-10 10:00 in Perth (UTC+8) is 02:00 UTC.
const now = Date.parse("2026-11-10T02:00:00Z");
const perth = "Australia/Perth";

describe("a plain reminder, read in code (GAP-31, decision FI13)", () => {
  it.each([
    ["remind me in 2 minutes to stretch", 2, "stretch"],
    ["Remind me in 10 mins to check the oven!", 10, "check the oven"],
    ["remind me to drink water in 1 hour", 60, "drink water"],
    ["in 20 min remind me to call back", 20, "call back"],
    ["please remind me in an hour to leave", 60, "leave"],
  ])("%s", (said, minutes, what) => {
    expect(readReminder(said)).toEqual({ when: { kind: "in", minutes }, what });
  });

  it.each([
    ["remind me at 6pm to call mum", 18, 0, "call mum", "today"],
    ["remind me to call mum at 6", 6, 0, "call mum", undefined],
    [
      "remind me tomorrow at 9am to call the bank",
      9,
      0,
      "call the bank",
      "tomorrow",
    ],
    [
      "remind me at 6:30 p.m. to take my pills",
      18,
      30,
      "take my pills",
      "today",
    ],
  ])("%s", (said, hour, minute, what, day) => {
    const read = readReminder(said);
    expect(read?.what).toBe(what);
    const at = read && reminderAt(read.when, now, perth);
    expect(at).toBeDefined();
    const local = new Date((at ?? 0) + 8 * 3_600_000);
    expect(local.getUTCHours()).toBe(
      hour === 6 && day === undefined ? 18 : hour
    );
    expect(local.getUTCMinutes()).toBe(minute);
    expect(local.getUTCDate()).toBe(day === "tomorrow" ? 11 : 10);
  });

  it.each([
    "remind me every day at 9 to stretch",
    "remind me to call +61 412 345 678 at 6",
    "remind me when the parcel arrives",
    "remind Dhruv at 6 to call me",
    "remind me to send the deck to sam at 5",
    "remind me at 6 to open https://example.com",
    "what reminders do I have",
    "remind me in 3 days to renew",
  ])("leaves %s to a model", (said) => {
    expect(readReminder(said)).toBeUndefined();
  });

  it("needs their zone for a clock time, and none for a delay", () => {
    expect(
      reminderAt(
        { kind: "at", hour: 6, minute: 0, day: "next" },
        now,
        undefined
      )
    ).toBeUndefined();
    expect(reminderAt({ kind: "in", minutes: 2 }, now, undefined)).toBe(
      now + 120_000
    );
  });

  it("says it back on their clock, and goes in their own words with nothing a model wrote", () => {
    const ask = readReminder("remind me at 6pm to call mum");
    const at = ask && reminderAt(ask.when, now, perth);
    expect(ask && at && reminderSetLine(ask, at, now, perth)).toBe(
      "⏰ Done. I'll remind you at 6:00 pm to call mum."
    );
    expect(
      reminderSetLine(
        { when: { kind: "in", minutes: 2 }, what: "stretch" },
        now + 120_000,
        now,
        perth
      )
    ).toBe("⏰ Done. I'll remind you in 2 minutes to stretch.");
    expect(reminderSay("call mum")).toBe("⏰ Time to call mum.");
    expect(reminderSay("the dentist appointment")).toBe(
      "⏰ Reminder: the dentist appointment."
    );
  });
});
