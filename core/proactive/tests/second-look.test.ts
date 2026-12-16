/**
 * A second look's one message, by the proactive rules (SLK9, SLK10): our idea, so a stop of being
 * messaged first drops it; quiet hours always hold it, even when it is a correction they act on
 * soon; the day's cap and a meeting hold it unless it is soon; a crisis, a minor, an open turn and a
 * channel's budget hold or drop it as they do help.
 */
import { describe, expect, it } from "vitest";
import { decideInitiate, heldByDailyCap, heldByMeeting } from "../decide";
import type { InitiateInput } from "../decide";

const at = (iso: string) => Date.parse(iso);

const base: InitiateInput = {
  kind: "second_look",
  now: at("2026-11-05T14:00:00Z"),
  askedForThisTime: false,
  quietHours: { start: "22:00", end: "08:00" },
  timezone: "UTC",
  withdrawn: false,
  proactiveStopped: false,
  helpConsented: false,
  promotionalOptIn: false,
  promotional: "off",
  sentToday: 0,
  dailyCap: 8,
};

const decide = (change: Partial<InitiateInput>) =>
  decideInitiate({ ...base, ...change });

describe("a second look's message", () => {
  it("goes in the day, with no yes to help needed: it is about their own job", () => {
    expect(decide({})).toEqual({ action: "send" });
  });

  it("quiet hours hold it, soon or not", () => {
    const night = at("2026-11-05T23:30:00Z");
    expect(decide({ now: night })).toMatchObject({
      action: "hold",
      reason: "quiet_hours",
    });
    expect(decide({ now: night, soon: true })).toMatchObject({
      action: "hold",
      reason: "quiet_hours",
    });
  });

  it("the day's cap holds it unless it corrects something they act on soon", () => {
    expect(decide({ sentToday: 8 })).toMatchObject({
      action: "hold",
      reason: "daily_cap",
    });
    expect(decide({ sentToday: 8, soon: true })).toEqual({ action: "send" });
    expect(heldByDailyCap({ ...base })).toBe(true);
    expect(heldByDailyCap({ ...base, soon: true })).toBe(false);
  });

  it("a meeting holds it unless it is soon", () => {
    expect(heldByMeeting({ ...base })).toBe(true);
    expect(heldByMeeting({ ...base, soon: true })).toBe(false);
  });

  it("a stop of being messaged first drops it, and so does a minor", () => {
    expect(decide({ proactiveStopped: true })).toEqual({
      action: "drop",
      reason: "proactive_off",
    });
    expect(decide({ ageStatus: "minor" })).toEqual({
      action: "drop",
      reason: "minor",
    });
  });

  it("a crisis, their talking and a channel's budget hold it", () => {
    const now = base.now;
    expect(decide({ crisisUntil: now + 60_000 })).toMatchObject({
      action: "hold",
      reason: "crisis",
    });
    expect(decide({ turnOpen: true })).toMatchObject({
      action: "hold",
      reason: "busy",
    });
    expect(
      decide({
        channel: { canSendFreeform: true, consecutiveOutboundLeft: 0 },
      })
    ).toMatchObject({ action: "hold", reason: "channel_budget" });
  });
});
