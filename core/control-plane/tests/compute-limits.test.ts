/**
 * `decideMachine` and the runner's own slots (decisions HX21 and HX65): caps that protect the
 * runner hold at every status, `internal` included, while the throttles on a person follow AB7;
 * a market or a feature that is not open gets no machine; a runner never takes more than it holds,
 * and past that a claim waits with its place; the warm pool never eats a claim's room.
 */
import { describe, expect, it } from "vitest";
import {
  admitToRunner,
  computeThrottlesOn,
  decideMachine,
  slotsFor,
  warmPoolTarget,
} from "../compute-limits";

const now = Date.UTC(2026, 10, 10, 12);
const idle = { machinesOpen: 0, minutesToday: 0 };
const on = { codeExecution: true };

function decide(overrides: Partial<Parameters<typeof decideMachine>[0]> = {}) {
  return decideMachine({
    market: { status: "internal", features: on },
    node: "gp-8-32",
    usage: idle,
    now,
    ...overrides,
  });
}

describe("decideMachine", () => {
  it("gives no machine where the market is not open, or code execution is off", () => {
    for (const status of ["waitlist", "off", "hold", "deny", "unheard-of"]) {
      expect(decide({ market: { status, features: on } })).toEqual({
        allowed: false,
        reason: "market_closed",
      });
    }
    expect(decide({ market: { status: "internal", features: {} } })).toEqual({
      allowed: false,
      reason: "feature_off",
    });
    expect(
      decide({ market: { status: "beta", features: { codeExecution: false } } })
    ).toEqual({
      allowed: false,
      reason: "feature_off",
    });
  });

  it("holds every per-machine cap at internal, where the throttles are off (HX21)", () => {
    const decision = decide({
      usage: { machinesOpen: 50, minutesToday: 10_000 },
    });
    expect(decision.allowed).toBe(true);
    if (!decision.allowed) return;
    expect(decision.throttled).toBe(false);
    expect(decision.limits).toMatchObject({
      cpus: 1,
      memoryMb: 2048,
      pids: 1024,
    });
    expect(decision.limits.diskMb).toBeGreaterThan(0);
    expect(decision.limits.wallMs).toBeLessThanOrEqual(2 * 3_600_000);
    expect(decision.limits.outputBytes).toBe(50 * 1024 * 1024);
  });

  it("turns the throttles on at internal only when asked, to test them", () => {
    const market = {
      status: "internal",
      features: { codeExecution: true, codeExecutionLimitsAtInternal: true },
    };
    expect(computeThrottlesOn(market)).toBe(true);
    expect(
      decide({ market, usage: { machinesOpen: 6, minutesToday: 0 } })
    ).toEqual({
      allowed: false,
      reason: "person_concurrency",
    });
  });

  it("throttles a person at beta by machines at once and minutes a day, with tighter caps", () => {
    const market = { status: "beta", features: on };
    expect(
      decide({ market, usage: { machinesOpen: 2, minutesToday: 0 } })
    ).toEqual({ allowed: false, reason: "person_concurrency" });
    expect(
      decide({ market, usage: { machinesOpen: 0, minutesToday: 60 } })
    ).toEqual({ allowed: false, reason: "daily_minutes" });
    expect(decide({ market, size: "l" })).toEqual({
      allowed: false,
      reason: "size_not_offered",
    });
    const beta = decide({ market });
    expect(beta.allowed && beta.limits).toMatchObject({
      pids: 512,
      diskMb: 2048,
    });
  });

  it("caps a project's disk by the node it lands on, and refuses a size the node cannot hold", () => {
    const small = decide({ node: "gp-8-32", size: "s" });
    const large = decide({ node: "mo-8-64", size: "l" });
    expect(small.allowed && small.limits.diskMb).toBeLessThan(20 * 1024);
    expect(large.allowed && large.limits.diskMb).toBe(20 * 1024);
    expect(decide({ node: "dev-vm", size: "l" })).toEqual({
      allowed: false,
      reason: "node_cannot_hold",
    });
    // A Basic droplet is never a runner (SR1): it is not a node this knows.
    expect(decide({ node: "basic-8-16" })).toEqual({
      allowed: false,
      reason: "node_cannot_hold",
    });
  });

  it("never lets a machine outlive its job's deadline by more than the margin", () => {
    const decision = decide({ deadlineAt: now + 10 * 60_000 });
    expect(decision.allowed && decision.limits.wallMs).toBe(15 * 60_000);
    expect(decision.allowed && decision.limits.idleMs).toBeLessThanOrEqual(
      15 * 60_000
    );
  });
});

describe("a runner's slots", () => {
  it("are what was counted for each node", () => {
    expect([
      slotsFor("gp-8-32", "s"),
      slotsFor("gp-8-32", "m"),
      slotsFor("gp-8-32", "l"),
    ]).toEqual([12, 6, 1]);
    expect([
      slotsFor("mo-8-64", "s"),
      slotsFor("mo-8-64", "m"),
      slotsFor("mo-8-64", "l"),
    ]).toEqual([12, 6, 3]);
    expect(slotsFor("basic-8-16", "s")).toBe(0);
  });

  it("admit a claim while one fits, and past that give a place in line, at every status", () => {
    const empty = { claimed: { s: 0, m: 0, l: 0 }, warm: 0 };
    expect(
      admitToRunner({ node: "gp-8-32", size: "l", load: empty, waiting: 0 })
    ).toEqual({ admitted: true });
    const full = { claimed: { s: 0, m: 0, l: 1 }, warm: 0 };
    expect(
      admitToRunner({ node: "gp-8-32", size: "l", load: full, waiting: 0 })
    ).toEqual({ admitted: false, position: 1 });
    const busy = { claimed: { s: 12, m: 0, l: 0 }, warm: 0 };
    expect(
      admitToRunner({ node: "gp-8-32", size: "s", load: busy, waiting: 3 })
    ).toEqual({ admitted: false, position: 4 });
    // Someone already waiting goes first, even when a slot frees.
    expect(
      admitToRunner({ node: "gp-8-32", size: "s", load: empty, waiting: 1 })
    ).toEqual({ admitted: false, position: 2 });
  });

  it("keep a warm pool of 2 to 8, never more than the free slots", () => {
    const empty = { claimed: { s: 0, m: 0, l: 0 }, warm: 0 };
    expect(warmPoolTarget({ node: "gp-8-32", load: empty })).toBe(2);
    expect(
      warmPoolTarget({
        node: "gp-8-32",
        load: empty,
        claimsPerMinute: 600,
        startSeconds: 2,
      })
    ).toBe(8);
    const nearlyFull = { claimed: { s: 11, m: 0, l: 0 }, warm: 0 };
    expect(
      warmPoolTarget({
        node: "gp-8-32",
        load: nearlyFull,
        claimsPerMinute: 600,
      })
    ).toBe(1);
    const full = { claimed: { s: 12, m: 0, l: 0 }, warm: 0 };
    expect(warmPoolTarget({ node: "gp-8-32", load: full })).toBe(0);
  });
});
