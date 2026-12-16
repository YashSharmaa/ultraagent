import { describe, expect, it } from "vitest";
import { warmthHeldUntilFrom, warmthHoldMs, warmthHoldOf } from "../holds";

const hour = 60 * 60 * 1000;
const day = 24 * hour;
const t = Date.parse("2026-11-11T14:00:00Z");

describe("the warmth hold (decision EQ19)", () => {
  it("runs seven days, and no less", () => {
    expect(warmthHoldMs).toBe(7 * day);
    expect(warmthHeldUntilFrom(t)).toBe(t + 7 * day);
  });

  it("holds for seven days after any referral, and not a moment longer", () => {
    expect(warmthHoldOf({ lastReferralAt: t, now: t + hour })).toEqual({
      held: true,
      until: t + 7 * day,
    });
    expect(warmthHoldOf({ lastReferralAt: t, now: t + 7 * day - 1 }).held).toBe(
      true
    );
    expect(warmthHoldOf({ lastReferralAt: t, now: t + 7 * day })).toEqual({
      held: false,
    });
  });

  it("holds until what a grave turn set", () => {
    expect(warmthHoldOf({ heldUntil: t + day, now: t })).toEqual({
      held: true,
      until: t + day,
    });
    expect(warmthHoldOf({ heldUntil: t - 1, now: t })).toEqual({
      held: false,
    });
  });

  it("runs to the later of the two, whichever came first", () => {
    const referral = t;
    const grave = t + 3 * day + 7 * day;
    expect(
      warmthHoldOf({ lastReferralAt: referral, heldUntil: grave, now: t })
    ).toEqual({ held: true, until: grave });
    expect(
      warmthHoldOf({
        lastReferralAt: t + 5 * day,
        heldUntil: t + day,
        now: t + 2 * day,
      })
    ).toEqual({ held: true, until: t + 12 * day });
  });

  it("is not held with nothing to count from", () => {
    expect(warmthHoldOf({ now: t })).toEqual({ held: false });
    expect(warmthHoldOf({ heldUntil: Number.NaN, now: t })).toEqual({
      held: false,
    });
  });
});
