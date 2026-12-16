/**
 * The reaper's two-way reconciliation (HX64, S-COST-5), pure: an orphan and a machine past its
 * deadline are destroyed, a claim whose machine is gone is marked so, a claim in flight is left
 * its grace, a warm machine is the runner's own, and a runner that did not answer is never read
 * as having nothing.
 */
import { describe, expect, it } from "vitest";
import { reconcileMachines } from "../reconcile";

const now = Date.UTC(2026, 10, 10, 12);
const minute = 60_000;
const name = (n: number) => n.toString(16).padStart(32, "0");
const options = {
  now,
  graceMs: 2 * minute,
  marginMs: 5 * minute,
  ended: new Set<string>(),
};

describe("reconciling a runner with the app", () => {
  it("destroys a machine the app ended that is still there, and leaves an unknown one to its runner", () => {
    const listed = [
      {
        id: "m1",
        name: name(1),
        state: "running" as const,
        createdAt: now - 10 * minute,
        deadlineAt: now + 60 * minute,
      },
      {
        id: "m2",
        name: name(2),
        state: "running" as const,
        createdAt: now - 30_000,
        deadlineAt: now + 60 * minute,
      },
    ];
    expect(
      reconcileMachines({
        ...options,
        held: [],
        ended: new Set([name(1), name(2)]),
        listed,
      })
    ).toEqual([{ kind: "destroy", id: "m1", name: name(1), why: "orphan" }]);
    // No record of it at all: its runner's dead-man switch ends it, and so does this past its deadline.
    expect(reconcileMachines({ ...options, held: [], listed })).toEqual([]);
    expect(
      reconcileMachines({
        ...options,
        now: now + 2 * 60 * minute,
        held: [],
        listed,
      })
    ).toEqual([
      { kind: "destroy", id: "m1", name: name(1), why: "deadline" },
      { kind: "destroy", id: "m2", name: name(2), why: "deadline" },
    ]);
  });

  it("destroys a machine past its deadline even while it is held", () => {
    const held = [
      {
        name: name(3),
        claimedAt: now - 3 * 60 * minute,
        deadlineAt: now - 10 * minute,
      },
    ];
    const listed = [
      {
        id: "m3",
        name: name(3),
        state: "running" as const,
        createdAt: now - 3 * 60 * minute,
        deadlineAt: now + 60 * minute,
      },
    ];
    expect(reconcileMachines({ ...options, held, listed })).toEqual([
      { kind: "destroy", id: "m3", name: name(3), why: "deadline" },
    ]);
  });

  it("marks a held machine gone when no runner has it, after the grace", () => {
    const held = [
      {
        name: name(4),
        claimedAt: now - 10 * minute,
        deadlineAt: now + 60 * minute,
      },
      { name: name(5), claimedAt: now - 10_000, deadlineAt: now + 60 * minute },
    ];
    expect(reconcileMachines({ ...options, held, listed: [] })).toEqual([
      { kind: "ended", name: name(4), why: "gone" },
    ]);
  });

  it("reads a runner that did not answer as unknown, ending only what is past its deadline", () => {
    const held = [
      {
        name: name(6),
        claimedAt: now - 10 * minute,
        deadlineAt: now + 60 * minute,
      },
      {
        name: name(7),
        claimedAt: now - 300 * minute,
        deadlineAt: now - 60 * minute,
      },
    ];
    expect(reconcileMachines({ ...options, held, listed: undefined })).toEqual([
      { kind: "ended", name: name(7), why: "deadline" },
    ]);
  });

  it("leaves a warm machine to its runner", () => {
    const listed = [
      {
        id: "w",
        name: "warm-1",
        state: "running" as const,
        createdAt: now - 60 * minute,
        deadlineAt: now + minute,
      },
      {
        id: "a",
        name: name(8),
        state: "running" as const,
        createdAt: now,
        deadlineAt: now + minute,
      },
      {
        id: "b",
        name: name(9),
        state: "paused" as const,
        createdAt: now,
        deadlineAt: now + minute,
      },
      {
        id: "c",
        name: name(10),
        state: "stopped" as const,
        createdAt: now,
        deadlineAt: now + minute,
      },
    ];
    expect(reconcileMachines({ ...options, held: [], listed })).toEqual([]);
  });
});
