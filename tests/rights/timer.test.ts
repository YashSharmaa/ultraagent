import { describe, expect, it } from "vitest";
import controlPlane from "@config/control-plane";
import { regimeTable } from "@config/regimes";
import { rightsTimer } from "@core/rights/timer";

const openedAt = Date.parse("2026-11-05T10:00:00Z");
const dayMs = 24 * 60 * 60 * 1000;

function timerFor(market: string, at = openedAt) {
  return rightsTimer({
    regimes: [...regimeTable.values()],
    marketRegimes: controlPlane.markets[market]?.regimes ?? [],
    openedAt: at,
  });
}

describe("when it falls", () => {
  it("falls on the day the seed's clock says, and not a day later", () => {
    // New Zealand's seed says 20 business days, from a Thursday.
    const timer = timerFor("nz");
    expect(timer.source).toContain("nz-privacy-act");
    expect(new Date(timer.dueAt ?? 0).toISOString()).toBe(
      "2026-12-03T10:00:00.000Z"
    );
  });

  it("holds us to our own 10 days, with an alert at 7, whatever the law says", () => {
    const timer = timerFor("us");
    expect(timer.targetAt - openedAt).toBe(10 * dayMs);
    expect(timer.alertAt - openedAt).toBe(7 * dayMs);
  });
});

describe("a clock that has not started", () => {
  const withClock = [...regimeTable.values()].find((regime) =>
    regime.obligations.some((obligation) => obligation.requestClock)
  );
  if (!withClock) throw new Error("No seed has a clock.");
  const later = {
    ...withClock,
    obligations: withClock.obligations.flatMap((obligation) =>
      obligation.requestClock
        ? [Object.assign({}, obligation, { inForceFrom: "2027-05-13" })]
        : []
    ),
  };

  it("sets no deadline before its day, however soon it would run out", () => {
    const timer = rightsTimer({
      regimes: [later],
      marketRegimes: [later.id],
      openedAt: Date.parse("2027-05-12T10:00:00Z"),
    });
    expect(timer.source).toBeUndefined();
    expect(timer.dueAt).toBeNull();
  });

  it("sets it from that day on", () => {
    const timer = rightsTimer({
      regimes: [later],
      marketRegimes: [later.id],
      openedAt: Date.parse("2027-05-13T10:00:00Z"),
    });
    expect(timer.source).toContain(later.id);
  });
});

describe("how long a rights request has", () => {
  it("comes from a seed the market lists, and says which", () => {
    const timer = timerFor("us");
    expect(timer.source).toMatch(/^us-/u);
    expect(timer.dueAt).not.toBeNull();
    expect(timer.words.length).toBeGreaterThan(0);
  });

  it("takes the soonest that binds, across all of a market's regimes", () => {
    const us = timerFor("us");
    // CCPA's 45 days is the first one to run out for an ordinary US person in these seeds.
    expect(us.dueAt).toBeLessThanOrEqual(openedAt + 45 * dayMs);
  });

  it("is the same whatever market lists nothing else, and never a number from code", () => {
    const none = rightsTimer({
      regimes: [...regimeTable.values()],
      marketRegimes: [],
      openedAt,
    });
    expect(none.dueAt).toBeNull();
    expect(none.source).toBeUndefined();
    expect(none.words).toContain("No seed");
  });

  it("holds us to our own 10 days and alerts at 7, whatever the law says", () => {
    const timer = timerFor("us");
    expect(timer.targetAt).toBe(openedAt + 10 * dayMs);
    expect(timer.alertAt).toBe(openedAt + 7 * dayMs);
  });
});
