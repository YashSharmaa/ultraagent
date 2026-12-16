/**
 * Code as a chain's step (workspace round, HX-F; decision HX86): a `job` step whose worker is
 * `code` plans like any other, its estimate from the code kind's own budget, and is said back in
 * the same fixed words. Made-up plans.
 */
import { describe, expect, it } from "vitest";
import { workerKinds } from "@core/orchestration/kinds";
import { validateChainPlan } from "@core/errands/plan";

const now = Date.parse("2026-11-16T03:30:00.000Z");

describe("a code step in a chain", () => {
  it("plans a statement's arrival, a code job over it, and a tell", () => {
    const decided = validateChainPlan(
      {
        label: "Card statement check",
        steps: [
          {
            kind: "watch",
            label: "the bank's statement mail",
            target: { kind: "reply", from: "statements@bank.example" },
            days: 40,
          },
          {
            kind: "job",
            label: "the statement checked",
            worker: "code",
            assignment:
              "Their newest card statement PDF is in this conversation. Total the spend by category and list anything charged twice.",
            from: 1,
          },
          { kind: "tell", label: "what the check found", from: 2 },
        ],
      },
      { now, status: "internal" }
    );
    expect(decided.ok).toBe(true);
    if (!decided.ok) return;
    expect(decided.estimateMicros).toBe(workerKinds.code.budgetMicros);
    expect(decided.grants).toEqual([]);
  });

  it("counts a long code job's legs against its budget, and refuses one that costs too much", () => {
    const decided = validateChainPlan(
      {
        label: "The big reconciliation",
        steps: [
          {
            kind: "job",
            label: "a year of exports reconciled",
            worker: "code",
            assignment: "Reconcile every export against the ledger.",
            legs: 6,
          },
          { kind: "tell", label: "what it found", from: 1 },
        ],
      },
      { now, status: "internal" }
    );
    expect(decided.ok && decided.estimateMicros).toBe(
      workerKinds.code.budgetMicros * 6
    );
    const repeating = validateChainPlan(
      {
        label: "Every evening, all of it",
        repeat: { every: "day", at: "21:00", until: "2026-12-15" },
        steps: [
          {
            kind: "job",
            label: "the exports",
            worker: "code",
            assignment: "Reconcile.",
            legs: 6,
            only: "new",
          },
          { kind: "tell", label: "what's new", from: 1, only: "new" },
        ],
      },
      { now, status: "internal" }
    );
    expect(
      repeating.ok || repeating.problems.map((problem) => problem.code)
    ).toContain("too_costly");
  });
});
