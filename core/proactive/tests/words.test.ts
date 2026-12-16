import { describe, expect, it } from "vitest";
import {
  isCheckinsResume,
  isCheckinsStop,
  isProactiveResume,
  isProactiveStop,
  namesCheckins,
  proactiveText,
  readsAsPromotion,
  stopNamesCheckins,
} from "../words";

describe("not being messaged first", () => {
  it.each([
    "stop reminding me",
    "Stop reminding me!",
    "no more reminders",
    "cancel my reminders",
    "turn off notifications",
    "please stop the reminders",
    "don't remind me",
    "don't text me first",
    "dont message me unless i ask",
    "stop messaging me first",
    "only text me when i ask",
    "no more reminders please",
  ])("hears %j", (text) => {
    expect(isProactiveStop(text)).toBe(true);
  });

  it.each([
    "stop",
    "stop the timer",
    "can you stop my reminder for mom",
    "remind me to stop at the store",
    "what reminders do i have",
    "",
  ])("not %j", (text) => {
    expect(isProactiveStop(text)).toBe(false);
  });

  it.each([
    "resume reminders",
    "turn my reminders back on",
    "turn on notifications",
    "you can text me first again",
  ])("hears %j as coming back", (text) => {
    expect(isProactiveResume(text)).toBe(true);
  });
});

describe("selling", () => {
  it.each([
    "Upgrade to our premium plan today",
    "Use code SAVE20",
    "Sponsored: try this",
    "Act now, limited time",
  ])("%j goes, whoever asked", (text) => {
    expect(readsAsPromotion(text, "report")).toBe(true);
    expect(readsAsPromotion(text, "reminder")).toBe(true);
  });

  it("lets through a price they asked to be told about", () => {
    expect(
      readsAsPromotion("The fare dropped to $200, a 20% off deal", "report")
    ).toBe(false);
  });

  it("does not let the agent's own idea do the same", () => {
    expect(readsAsPromotion("There's a 20% off deal on flights", "help")).toBe(
      true
    );
  });
});

describe("a health fact on a lock screen", () => {
  const withoutHealth = "It's time for the reminder you set.";

  it("takes it out and says only that it is time", () => {
    expect(proactiveText({ text: "Take your insulin", withoutHealth })).toEqual(
      { text: withoutHealth, healthRemoved: true }
    );
  });

  it("leaves anything else as it is", () => {
    expect(proactiveText({ text: "Call mom", withoutHealth })).toEqual({
      text: "Call mom",
      healthRemoved: false,
    });
  });
});

describe("check-ins (decision EQ7)", () => {
  /** Every phrase that stops everything today, check-ins named or not. */
  const stopsEverything = [
    "no more check-ins",
    "stop check-ins",
    "Stop checkins",
    "turn off check-ins",
    "pause the check-ins",
    "cancel my check-ins",
    "mute check-ins",
    "stop all check-ins please",
    "stop reminding me",
    "don't message me first",
  ];

  const narrow = [
    "no check-ins",
    "No checkins!",
    "no check ins please",
    "no check-in",
    "no more checking in",
    "stop checking in",
    "stop checking in on me",
    "quit checking in",
    "don't check in on me",
    "dont check in on me anymore",
    "do not check in on me",
    "never check in on me",
    "no need to check in on me",
    "check-in mat karo",
    "check in mat karo",
    "checkin mat karo",
    "check in band karo",
    "check-ins band kar do",
    "mujhe check-in nahi chahiye",
  ];

  it.each(narrow)("hears %j as the narrow stop", (text) => {
    expect(isCheckinsStop(text)).toBe(true);
  });

  it.each(narrow)(
    "%j stopped nothing before, so the narrow stop takes nothing from a wider one",
    (text) => {
      expect(isProactiveStop(text)).toBe(false);
    }
  );

  it.each(stopsEverything)("%j still stops everything", (text) => {
    expect(isProactiveStop(text)).toBe(true);
    expect(isCheckinsStop(text)).toBe(false);
  });

  it("stops everything on a spaced spelling too, never only the check-ins", () => {
    expect(isProactiveStop("stop check ins")).toBe(true);
    expect(isProactiveStop("no more check ins")).toBe(true);
    expect(isCheckinsStop("stop check ins")).toBe(false);
  });

  it("names check-ins in a stop of everything that does, for its reply", () => {
    expect(stopNamesCheckins("stop check-ins")).toBe(true);
    expect(stopNamesCheckins("pause the check ins")).toBe(true);
    expect(stopNamesCheckins("no more checkins")).toBe(true);
    expect(stopNamesCheckins("stop reminders")).toBe(false);
    expect(stopNamesCheckins("don't message me first")).toBe(false);
    // The narrow stop is not a stop of everything at all.
    expect(stopNamesCheckins("no check-ins")).toBe(false);
  });

  it.each([
    "check in again",
    "Check in again!",
    "you can check in again",
    "check in on me again",
    "start checking in again",
    "go back to checking in",
    "resume check-ins",
    "turn on check-ins",
    "turn check-ins back on",
    "check-ins back on",
    "checkins on",
    "check in phir se karo",
    "check-in wapas chalu karo",
  ])("hears %j as check-ins back", (text) => {
    expect(isCheckinsResume(text)).toBe(true);
    // Only check-ins: a way back from a stop of everything is still its own phrase.
    expect(isProactiveResume(text)).toBe(false);
  });

  it.each([
    "check in",
    "check in for my flight",
    "can you check in again for my flight tomorrow",
    "check in on the order",
    "resume reminders",
    "",
  ])("leaves %j to a turn", (text) => {
    expect(isCheckinsStop(text)).toBe(false);
    expect(isCheckinsResume(text)).toBe(false);
  });

  it("finds check-ins named in their own words, and nothing else", () => {
    expect(namesCheckins("yes, check in on me after things")).toBe(true);
    expect(namesCheckins("you can do the check-ins")).toBe(true);
    expect(namesCheckins("send me a follow up after events")).toBe(true);
    expect(namesCheckins('the "hope it went well" thing is fine')).toBe(true);
    expect(namesCheckins("yes")).toBe(false);
    expect(namesCheckins("sure go ahead")).toBe(false);
    expect(namesCheckins("message me first")).toBe(false);
  });
});
