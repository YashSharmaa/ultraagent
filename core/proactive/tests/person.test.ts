/**
 * A person's own line through the one gate (people messaging, PX5; plan 3.3, D2, D11): never the
 * day's cap or a channel's budget, quietly through quiet hours (a request or a card waits), held
 * by a crisis and by an open turn for at most `busyHoldMs`, and dropped for a minor, a withdrawal
 * and a stop made after they accepted.
 */
import { describe, expect, it } from "vitest";
import {
  decideInitiate,
  heldByDailyCap,
  heldByMeeting,
  stopOutranks,
} from "../decide";
import type { InitiateInput } from "../decide";

const at = (iso: string) => Date.parse(iso);
const busyHoldMs = 60_000;

const base: InitiateInput = {
  kind: "person",
  now: at("2026-11-05T20:00:00Z"),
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
  person: {
    holdQuiet: false,
    firstTriedAt: at("2026-11-05T20:00:00Z"),
    busyHoldMs,
  },
};

const decide = (change: Partial<InitiateInput>) =>
  decideInitiate({ ...base, ...change });

describe("a person's line and the day's cap", () => {
  it("is never held by the cap, however far over it the day is", () => {
    expect(decide({ sentToday: 50, dailyCap: 8 })).toEqual({
      action: "send",
    });
    expect(heldByDailyCap({ kind: "person", askedForThisTime: false })).toBe(
      false
    );
  });

  it("is not held by a channel's budget or a meeting", () => {
    expect(
      decide({
        channel: {
          canSendFreeform: true,
          consecutiveOutboundLeft: 0,
          lineHealth: "flagged",
        },
      })
    ).toEqual({ action: "send" });
    expect(heldByMeeting({ kind: "person", askedForThisTime: false })).toBe(
      false
    );
  });

  it("still holds an ordinary report over the cap (the control)", () => {
    expect(decide({ kind: "report", sentToday: 8 }).action).toBe("hold");
  });
});

describe("quiet hours (D2)", () => {
  const night = at("2026-11-05T23:30:00Z");
  it("sends a message at once, quietly", () => {
    expect(decide({ now: night })).toEqual({ action: "send", quiet: true });
  });

  it("holds a request or a group card until the quiet hours end", () => {
    const decision = decide({
      now: night,
      person: { holdQuiet: true, firstTriedAt: night, busyHoldMs },
    });
    expect(decision).toEqual({
      action: "hold",
      until: at("2026-11-06T08:00:00Z"),
      reason: "quiet_hours",
    });
  });

  it("goes with a sound outside them", () => {
    expect(decide({})).toEqual({ action: "send" });
  });
});

describe("what holds it", () => {
  it("holds during a crisis, until it ends", () => {
    const until = at("2026-11-05T21:00:00Z");
    expect(decide({ crisisUntil: until })).toEqual({
      action: "hold",
      until,
      reason: "crisis",
    });
  });

  it("holds while their turn is open, for at most busyHoldMs from its first try", () => {
    const first = at("2026-11-05T20:00:00Z");
    expect(decide({ turnOpen: true, now: first + 10_000 })).toEqual({
      action: "hold",
      until: first + busyHoldMs,
      reason: "busy",
    });
    // Past busyHoldMs it goes, turn or no turn.
    expect(decide({ turnOpen: true, now: first + busyHoldMs })).toEqual({
      action: "send",
    });
  });

  it("is not held because they wrote a moment ago, only by an open turn", () => {
    expect(decide({ lastInboundAt: base.now - 1000 })).toEqual({
      action: "send",
    });
  });
});

describe("what drops it", () => {
  it("drops for a minor and a withdrawal", () => {
    expect(decide({ ageStatus: "minor" })).toEqual({
      action: "drop",
      reason: "minor",
    });
    expect(decide({ withdrawn: true })).toEqual({
      action: "drop",
      reason: "withdrawn",
    });
  });

  it("drops for a stop made after they accepted, and not one made before (D11)", () => {
    const accepted = at("2026-11-01T10:00:00Z");
    const after = at("2026-11-02T10:00:00Z");
    const before = at("2026-10-30T10:00:00Z");
    expect(stopOutranks(after, accepted)).toBe(true);
    expect(stopOutranks(before, accepted)).toBe(false);
    expect(stopOutranks(undefined, accepted)).toBe(false);
    // With no acceptance on record, any stop wins: fail closed.
    expect(stopOutranks(before, undefined)).toBe(true);
    expect(decide({ proactiveStopped: stopOutranks(after, accepted) })).toEqual(
      { action: "drop", reason: "proactive_off" }
    );
    expect(
      decide({ proactiveStopped: stopOutranks(before, accepted) })
    ).toEqual({ action: "send" });
  });

  it("drops where the channel refuses (WhatsApp past 24 h, D12)", () => {
    expect(decide({ channel: { canSendFreeform: false } })).toEqual({
      action: "drop",
      reason: "channel_refuses",
    });
  });
});
