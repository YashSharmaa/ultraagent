/**
 * Care reminders, their keys and their words (wave 9, 9A; F4, CR-01, decisions CR5 to CR7): the next
 * time on the person's own clock, a tap on the open occurrence only, a window a snooze does not move,
 * buttons that fit Telegram's 64 bytes, and the "about" lines of an ETA. Made up.
 */
import { describe, expect, it } from "vitest";
import {
  agoSaid,
  careClockShown,
  escalationDueAt,
  nextCareAt,
  tapOnCare,
  windowSaid,
} from "../care";
import { circleKey, readCircleKey, shortId, uuidPrefixOf } from "../keys";
import type { CircleTap } from "../keys";
import { etaMinutes, etaOf, etaWatchFires, minutesSaid } from "../eta";
import {
  asksForCircle,
  circleCodeIn,
  shownCircleCode,
  simpleModeIn,
} from "../words";
import { withdrawalSignal } from "../../turn/onboarding";

const minute = 60_000;
// 2026-11-11 07:00 in Asia/Kolkata.
const morning = Date.parse("2026-11-11T01:30:00Z");

describe("when a care reminder goes", () => {
  it("is the next time on their own clock, today if it has not passed", () => {
    expect(
      nextCareAt({
        at: "08:00",
        days: [],
        zone: "Asia/Kolkata",
        after: morning,
      })
    ).toBe(Date.parse("2026-11-11T02:30:00Z"));
    expect(
      nextCareAt({
        at: "06:30",
        days: [],
        zone: "Asia/Kolkata",
        after: morning,
      })
    ).toBe(Date.parse("2026-11-12T01:00:00Z"));
  });

  it("keeps to the weekdays given", () => {
    // 2026-11-11 is a Wednesday; Fridays only.
    expect(
      nextCareAt({
        at: "08:00",
        days: [5],
        zone: "Asia/Kolkata",
        after: morning,
      })
    ).toBe(Date.parse("2026-11-13T02:30:00Z"));
  });

  it("says its time as a clock", () => {
    expect(careClockShown("08:00")).toBe("8:00 am");
    expect(careClockShown("21:15")).toBe("9:15 pm");
  });
});

describe("a tap on a care reminder", () => {
  const open = { dueAt: 1000, sentAt: 1000, snoozes: 0 };

  it("settles only the occurrence it was under", () => {
    expect(
      tapOnCare({ open, tapped: 1000, action: "done", now: 5000 })
    ).toEqual({
      outcome: "done",
      at: 5000,
    });
    expect(tapOnCare({ open, tapped: 999, action: "done", now: 5000 })).toEqual(
      {
        outcome: "passed",
      }
    );
    expect(
      tapOnCare({
        open: { ...open, doneAt: 2000 },
        tapped: 1000,
        action: "done",
        now: 5000,
      })
    ).toEqual({ outcome: "already_done" });
  });

  it("snoozes ten minutes, three times at most", () => {
    expect(
      tapOnCare({ open, tapped: 1000, action: "snooze", now: 5000 })
    ).toEqual({
      outcome: "snoozed",
      until: 5000 + 10 * minute,
    });
    expect(
      tapOnCare({
        open: { ...open, snoozes: 3 },
        tapped: 1000,
        action: "snooze",
        now: 5000,
      })
    ).toEqual({ outcome: "passed" });
  });

  it("is escalated a window after it first went, whatever was snoozed", () => {
    expect(escalationDueAt(1000, 60)).toBe(1000 + 60 * minute);
    expect(windowSaid(60, "en")).toBe("an hour");
    expect(windowSaid(60, "hi")).toBe("एक घंटे");
    expect(windowSaid(45, "hinglish")).toBe("45 minute");
    expect(agoSaid(62 * minute, "en")).toBe("an hour");
  });
});

describe("a circle's buttons", () => {
  const id = "8f3a1c2e-77aa-4b1c-9d0e-123456789abc";
  const taps: readonly CircleTap[] = [
    { kind: "invite_toggle", id, line: 11 },
    { kind: "invite_yes", id },
    { kind: "invite_no", id },
    { kind: "invite_language", id, language: "hi" },
    { kind: "invite_language", id, language: "en" },
    { kind: "confirm_yes", id },
    { kind: "confirm_no", id },
    { kind: "care_done", id, occurrence: Date.parse("2026-11-12T02:30:00Z") },
    { kind: "care_snooze", id, occurrence: Date.parse("2026-11-12T02:30:00Z") },
    { kind: "spend_yes", id },
    { kind: "spend_no", id },
    { kind: "spend_go", id },
    { kind: "time_yes", id },
    { kind: "time_other", id },
    { kind: "time_no", id },
    { kind: "scope_yes", id },
    { kind: "scope_no", id },
    { kind: "parent_mode", language: "hinglish" },
    { kind: "parent_mode", language: "off" },
  ];

  it("read back as what they were, each within Telegram's callback bytes", () => {
    for (const tap of taps) {
      const key = circleKey(tap);
      expect(new TextEncoder().encode(key).byteLength).toBeLessThanOrEqual(62);
      const read = readCircleKey(key);
      expect(read).toEqual("id" in tap ? { ...tap, id: shortId(tap.id) } : tap);
    }
  });

  it("name a row by a prefix of its id, and nothing else", () => {
    expect(shortId(id)).toBe("8f3a1c2e77aa");
    expect(id.startsWith(uuidPrefixOf(shortId(id)))).toBe(true);
    expect(readCircleKey("k:z123456789abc:y")).toBeUndefined();
    expect(readCircleKey("k:i8f3a1c2e77aa:t")).toBeUndefined();
    expect(readCircleKey("p:abc:y")).toBeUndefined();
    expect(readCircleKey("k:m:fr")).toBeUndefined();
  });
});

describe("circle words at the door", () => {
  it("reads a code typed or from a start link, and nothing looser", () => {
    expect(circleCodeIn("CIRCLE 1234 5678")).toBe("12345678");
    expect(circleCodeIn("/start CIRCLE-12345678")).toBe("12345678");
    expect(circleCodeIn("circle: 1234-5678.")).toBe("12345678");
    expect(circleCodeIn("my circle code is 1234 5678")).toBeUndefined();
    expect(circleCodeIn("12345678")).toBeUndefined();
    expect(shownCircleCode("12345678")).toBe("CIRCLE 1234 5678");
    // An invite's start link brings its card to someone already here, and is no fresh start.
    expect(withdrawalSignal({ text: "/start CIRCLE-12345678" }, false)).toBe(
      "other"
    );
    expect(withdrawalSignal({ text: "/start" }, false)).toBe("start");
  });

  it("turns simple mode on in the language it was said in, and off", () => {
    expect(simpleModeIn("सरल मोड")).toEqual({ on: true, language: "hi" });
    expect(simpleModeIn("Saral mode chalu karo")).toEqual({
      on: true,
      language: "hinglish",
    });
    expect(simpleModeIn("Simple mode")).toEqual({ on: true, language: "en" });
    expect(simpleModeIn("normal mode.")).toEqual({ on: false });
    expect(simpleModeIn("what is simple mode?")).toBeUndefined();
    expect(asksForCircle("My circle")).toBe(true);
    expect(asksForCircle("मेरा सर्कल")).toBe(true);
    expect(asksForCircle("add Mum to my circle")).toBe(false);
  });
});

describe("an ETA from a straight line", () => {
  const home = { latitude: 28.4595, longitude: 77.0266 };

  it("is always about, from the line and a city's pace", () => {
    expect(etaMinutes(4000, "drive")).toBe(14);
    expect(etaMinutes(1000, "walk")).toBe(18);
    expect(minutesSaid(14, "en")).toBe("14 minutes");
    expect(minutesSaid(2, "hi")).toBe("कुछ मिनट");
    expect(minutesSaid(60, "hinglish")).toBe("ek ghanta");
    expect(minutesSaid(150, "en")).toBe("2.5 hours");
  });

  it("fires once, on a fresh point, at the minutes named or on arrival", () => {
    const far = etaOf({ latitude: 28.55, longitude: 77.1 }, home, "drive");
    const near = etaOf({ latitude: 28.47, longitude: 77.03 }, home, "drive");
    expect(far.minutes).toBeGreaterThan(10);
    expect(near.minutes).toBeLessThanOrEqual(10);
    expect(
      etaWatchFires({
        reading: far,
        withinMinutes: 10,
        fresh: true,
        firedAt: undefined,
      })
    ).toBe(false);
    expect(
      etaWatchFires({
        reading: near,
        withinMinutes: 10,
        fresh: true,
        firedAt: undefined,
      })
    ).toBe(true);
    expect(
      etaWatchFires({
        reading: near,
        withinMinutes: 10,
        fresh: false,
        firedAt: undefined,
      })
    ).toBe(false);
    expect(
      etaWatchFires({
        reading: near,
        withinMinutes: 10,
        fresh: true,
        firedAt: 1,
      })
    ).toBe(false);
    expect(etaOf(home, home, "walk").arrived).toBe(true);
  });
});
