import { describe, expect, it } from "vitest";
import { findSlots, instantAt, shownIn, slotAt, stretchSaid } from "../slots";

const yash = { name: "Yash", zone: "Asia/Kolkata" };
const dhruv = { name: "Dhruv", zone: "Australia/Sydney" };
const sarah = { name: "Sarah", zone: "America/Los_Angeles" };
const now = Date.parse("2026-11-09T03:10:00.000Z");
const nextWeek = {
  from: Date.parse("2026-11-15T18:30:00.000Z"),
  to: Date.parse("2026-11-20T18:30:00.000Z"),
};

describe("finding a time across three zones", () => {
  it("says no slot sits in everyone's day, and offers the fairest three on three days", () => {
    const found = findSlots({
      people: [{ ...yash, busy: [] }, { ...dhruv, busy: [] }, sarah],
      ...nextWeek,
      minutes: 45,
      count: 3,
      now,
    });
    expect(found.everyoneInHours).toBe(false);
    expect(found.slots).toHaveLength(3);
    const days = new Set(
      found.slots.map((slot) => slot.people[0]?.shown.slice(0, 10))
    );
    expect(days.size).toBe(3);
    for (const slot of found.slots) {
      expect(slot.people.map((view) => view.stretch)).not.toContain("night");
      expect(slot.people.map((view) => view.stretch)).not.toContain("weekend");
      expect(slot.people[1]?.inHours).toBe(true);
    }
    const [first] = found.slots;
    expect(first?.people[0]?.shown).toBe("Tue 17 Nov, 8:00 am IST");
    expect(first?.people[1]?.shown).toBe("Tue 17 Nov, 1:30 pm AEDT");
    expect(first?.people[2]?.shown).toBe("Mon 16 Nov, 6:30 pm PST");
    expect(first?.people.flatMap((view) => stretchSaid(view) ?? [])).toEqual([
      "early for Yash",
      "late for Sarah",
    ]);
  });

  it("never puts a slot on something a calendar it can see holds", () => {
    const busy = [
      {
        start: Date.parse("2026-11-17T02:00:00.000Z"),
        end: Date.parse("2026-11-17T04:00:00.000Z"),
      },
    ];
    const found = findSlots({
      people: [{ ...yash, busy }, { ...dhruv, busy: [] }, sarah],
      ...nextWeek,
      minutes: 45,
      count: 3,
      now,
    });
    const [block] = busy;
    for (const slot of found.slots) {
      expect(
        slot.start < (block?.end ?? 0) && slot.end > (block?.start ?? 0)
      ).toBe(false);
    }
  });

  it("finds a slot inside everyone's day when two zones share one", () => {
    const found = findSlots({
      people: [yash, dhruv],
      ...nextWeek,
      minutes: 30,
      count: 2,
      now,
    });
    expect(found.everyoneInHours).toBe(true);
    expect(
      found.slots.every((slot) => slot.people.every((view) => view.inHours))
    ).toBe(true);
  });

  it("reads Thursday 9am on Yash's clock, and says it back on everyone's", () => {
    const at = instantAt(
      { year: 2026, month: 11, day: 12, minutes: 9 * 60 },
      "Asia/Kolkata"
    );
    expect(new Date(at).toISOString()).toBe("2026-11-12T03:30:00.000Z");
    const slot = slotAt([yash, sarah, dhruv], at, 45);
    expect(slot.people.map((view) => view.shown)).toEqual([
      "Thu 12 Nov, 9:00 am IST",
      "Wed 11 Nov, 7:30 pm PST",
      "Thu 12 Nov, 2:30 pm AEDT",
    ]);
    expect(shownIn(at, "UTC")).toBe("Thu 12 Nov, 3:30 am UTC");
  });
});
