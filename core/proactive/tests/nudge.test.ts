import { describe, expect, it } from "vitest";
import { nudgeDue, nudgeStageDue } from "../nudge";

const hour = 60 * 60_000;
const joinedAt = Date.parse("2026-11-01T10:00:00Z");

describe("the nudge a day after joining", () => {
  it("is due a day later, and not before", () => {
    expect(nudgeDue({ joinedAt, now: joinedAt + 23 * hour, turns: 0 })).toBe(
      false
    );
    expect(nudgeDue({ joinedAt, now: joinedAt + 24 * hour, turns: 0 })).toBe(
      true
    );
  });

  it("is never due to someone who has asked for anything", () => {
    expect(nudgeDue({ joinedAt, now: joinedAt + 30 * hour, turns: 1 })).toBe(
      false
    );
  });

  it("goes only in the day after the first day: from 24 hours to 48 (F16, C3B4)", () => {
    expect(nudgeDue({ joinedAt, now: joinedAt + 47 * hour, turns: 0 })).toBe(
      true
    );
    expect(nudgeDue({ joinedAt, now: joinedAt + 48 * hour, turns: 0 })).toBe(
      false
    );
    expect(
      nudgeStageDue({ joinedAt, now: joinedAt + 5 * 24 * hour, turns: 0 })
    ).toBeUndefined();
  });

  it("is too late to be a follow-up after a week", () => {
    expect(
      nudgeDue({ joinedAt, now: joinedAt + 7 * 24 * hour, turns: 0 })
    ).toBe(false);
  });
});

describe("the same day's nudge, then the day's (V-24)", () => {
  it("is the first at about four hours, the second at a day, and nothing before or after", () => {
    const at = (hours: number) =>
      nudgeStageDue({ joinedAt, now: joinedAt + hours * hour, turns: 0 });
    expect(at(3)).toBeUndefined();
    expect(at(4)).toBe("first");
    expect(at(23)).toBe("first");
    expect(at(24)).toBe("second");
    expect(at(7 * 24)).toBeUndefined();
    expect(
      nudgeStageDue({ joinedAt, now: joinedAt + 5 * hour, turns: 1 })
    ).toBeUndefined();
  });
});
