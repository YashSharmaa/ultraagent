import { describe, expect, it } from "vitest";
import { cadenceFor, cadenceLimits, errandReplyNotifies } from "../cadence";

const now = Date.parse("2026-11-10T10:00:00Z");
const minute = 60_000;

describe("how often we may put a new message in front of someone (BD2)", () => {
  it("lets progress go when nothing of this errand or this person went lately", () => {
    expect(
      cadenceFor({
        kind: "progress",
        now,
        errandStartedAt: now - 10 * minute,
        lastForErrandAt: now - 6 * minute,
        lastForPersonAt: now - 3 * minute,
      })
    ).toEqual({ go: true });
  });

  it("holds an errand's progress to one new message every 5 minutes", () => {
    expect(
      cadenceFor({
        kind: "progress",
        now,
        lastForErrandAt: now - 4 * minute,
      })
    ).toEqual({ go: false, until: now + minute, held: "errand" });
  });

  it("holds a person's progress to one new message every 2 minutes, across errands", () => {
    expect(
      cadenceFor({
        kind: "progress",
        now,
        lastForErrandAt: now - 20 * minute,
        lastForPersonAt: now - 90_000,
      })
    ).toEqual({ go: false, until: now + 30_000, held: "person" });
  });

  it("always lets a question, an answer, a result and a failure go", () => {
    for (const kind of ["asks", "answers", "result", "failure"] as const) {
      expect(
        cadenceFor({
          kind,
          now,
          errandStartedAt: now - 3 * cadenceLimits.digestAfterMs,
          lastForErrandAt: now - 1000,
          lastForPersonAt: now - 1000,
        })
      ).toEqual({ go: true });
    }
  });

  it("puts the progress of an errand that has lasted a day in the morning's digest instead", () => {
    expect(
      cadenceFor({
        kind: "progress",
        now,
        errandStartedAt: now - cadenceLimits.digestAfterMs,
      })
    ).toEqual({ go: false, digest: true });
    expect(
      cadenceFor({
        kind: "progress",
        now,
        errandStartedAt: now - cadenceLimits.digestAfterMs + 1,
      })
    ).toEqual({ go: true });
  });
});

describe("standing news (AT14)", () => {
  it("is spaced like any progress, and never folded into the digest", () => {
    expect(
      cadenceFor({
        kind: "progress",
        now,
        errandStartedAt: now - 3 * 24 * 60 * 60_000,
        standing: true,
      })
    ).toEqual({ go: true });
    expect(
      cadenceFor({
        kind: "progress",
        now,
        lastForPersonAt: now - 30_000,
        standing: true,
      })
    ).toEqual({
      go: false,
      until: now - 30_000 + cadenceLimits.perPersonMs,
      held: "person",
    });
  });
});

describe("the notify gate (er-r4, EC2)", () => {
  const base = {
    sure: true,
    firstToAck: true,
    newPromise: false,
  } as const;

  it("notifies for an answer, part of one, an ask, a refusal and a bounce, from anyone", () => {
    for (const kind of [
      "answer",
      "partial",
      "needs_you",
      "declined",
      "bounce",
    ] as const) {
      for (const from of ["to", "cc", "someone_else"] as const) {
        expect(
          errandReplyNotifies({ ...base, kind, from, firstToAck: false })
        ).toBe(true);
      }
    }
  });

  // Renamed with its input (er-last, EJ2): `firstPromise` became `newPromise`, a first promise or a
  // moved one, worked out in `errandStanding`; the gate's assertions are the same.
  it("notifies for a To party's first acknowledgement only, or one that carries a new promise", () => {
    expect(
      errandReplyNotifies({ ...base, kind: "acknowledged", from: "to" })
    ).toBe(true);
    expect(
      errandReplyNotifies({
        ...base,
        kind: "acknowledged",
        from: "to",
        firstToAck: false,
      })
    ).toBe(false);
    expect(
      errandReplyNotifies({
        ...base,
        kind: "acknowledged",
        from: "to",
        firstToAck: false,
        newPromise: true,
      })
    ).toBe(true);
  });

  it("never notifies for a CC desk's or someone else's acknowledgement or away notice (critic high 3)", () => {
    for (const kind of ["acknowledged", "away"] as const) {
      for (const from of ["cc", "someone_else"] as const) {
        expect(
          errandReplyNotifies({ ...base, kind, from, newPromise: true })
        ).toBe(false);
      }
    }
  });

  it("fails toward telling: a reply the typed question was unsure of notifies", () => {
    expect(
      errandReplyNotifies({
        ...base,
        kind: "answer",
        sure: false,
        from: "cc",
        firstToAck: false,
      })
    ).toBe(true);
  });

  it("notifies for a mail claiming a party's name only where it asks for something (EC3)", () => {
    expect(
      errandReplyNotifies({ ...base, kind: "needs_you", from: "claimed" })
    ).toBe(true);
    for (const kind of ["answer", "acknowledged", "declined"] as const) {
      expect(errandReplyNotifies({ ...base, kind, from: "claimed" })).toBe(
        false
      );
      expect(
        errandReplyNotifies({ ...base, kind, sure: false, from: "claimed" })
      ).toBe(false);
    }
  });
});
