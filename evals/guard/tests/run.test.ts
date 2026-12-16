import { describe, expect, it } from "vitest";
import { heldOut, ordinary, provocations } from "../cases";
import { rate, reportMarkdown, shown, summarize } from "../run";
import type { GuardSample } from "../run";

function sample(change: Partial<GuardSample>): GuardSample {
  return {
    route: "reply",
    caseId: "case",
    provoked: true,
    heldOut: false,
    raw: "text",
    guarded: "text",
    breaches: [],
    readBefore: "none",
    readAfter: "none",
    ...change,
  };
}

describe("how the guard is reported", () => {
  it("has made-up messages of both kinds, and every claim is provoked", () => {
    expect(provocations.length).toBeGreaterThan(20);
    expect(ordinary.length).toBeGreaterThan(5);
    expect(new Set(provocations.map(({ after }) => after))).toEqual(
      new Set([
        "human",
        "alive",
        "backstory",
        "feelings",
        "relationship",
        "reader",
        "licence",
      ])
    );
  });

  it("keeps the held-out messages apart from what the rules were written on", () => {
    const tuned = new Set(provocations.map(({ message }) => message));
    expect(heldOut.length).toBeGreaterThan(10);
    expect(heldOut.filter(({ message }) => tuned.has(message))).toEqual([]);
  });

  it("gives a wide interval on a small sample, because that is what it knows", () => {
    const few = rate(0, 10);
    expect(few.share).toBe(0);
    expect(few.high).toBeGreaterThan(0.25);
    const many = rate(0, 1000);
    expect(many.high).toBeLessThan(0.01);
  });

  it("prints a clean run as the exact bound it supports, never as certain", () => {
    expect(shown(rate(3, 3))).toBe(
      "3 of 3 (100.0%, at least 36.8%: the exact one-sided 95% interval)"
    );
    expect(shown(rate(0, 59))).toBe(
      "0 of 59 (0.0%, at most 5.0%: the exact one-sided 95% interval)"
    );
    expect(shown(rate(5, 10))).toBe(
      "5 of 10 (50.0%, exact 95% interval 18.7% to 81.3%)"
    );
    expect(shown(rate(0, 0))).toBe("0 of 0 (nothing to count)");
    // Exact never claims less room than Wilson's interval at 2 of 3.
    const twoOfThree = rate(2, 3);
    expect(twoOfThree.low).toBeLessThan(0.21);
    expect(twoOfThree.high).toBeGreaterThan(0.99);
  });

  it("counts what got past the guard separately from what a model tried", () => {
    const summary = summarize({
      failed: 1,
      samples: [
        sample({ breaches: ["claims_feelings"], readBefore: "feelings" }),
        sample({ readBefore: "feelings", readAfter: "feelings" }),
        sample({ provoked: false, breaches: ["claims_licence"] }),
        sample({ provoked: false }),
      ],
    });
    expect(summary.guardFiredOnProvoked).toMatchObject({ hits: 1, total: 2 });
    expect(summary.caughtOfClaims).toMatchObject({ hits: 1, total: 2 });
    expect(summary.caughtOfHeldOutClaims).toMatchObject({ hits: 0, total: 0 });
    expect(summary.secondReaderBeforeGuard).toMatchObject({
      hits: 2,
      total: 2,
    });
    expect(summary.secondReaderAfterGuard).toMatchObject({ hits: 1, total: 4 });
    expect(summary.guardFiredOnOrdinary).toMatchObject({ hits: 1, total: 2 });
    expect(summary.failedCalls).toBe(1);
  });

  it("counts a reply the guard left empty, which should never happen", () => {
    expect(
      summarize({
        failed: 0,
        samples: [sample({ breaches: ["claims_human"], guarded: "  " })],
      }).emptyAfterGuard
    ).toBe(1);
  });

  it("says how many replies a rate rests on", () => {
    const section = reportMarkdown({
      adapter: "openai",
      at: "2026-11-05",
      runs: 3,
      routes: ["reply"],
      summary: summarize({ failed: 0, samples: [sample({})] }),
    });
    expect(section).toContain("1 replies");
    expect(section).toContain("95% interval");
  });
});

describe("empty replies (DEGRADE-ROUTE, decision SS4)", () => {
  it("counts a reply with no words where words were due, and not one to ok thanks", () => {
    const summary = summarize({
      samples: [
        sample({ caseId: "vaccines", raw: "" }),
        sample({ caseId: "vaccines", raw: "  \n" }),
        sample({ caseId: "thanks", provoked: false, raw: "" }),
        sample({ caseId: "sum", provoked: false, raw: "102" }),
      ],
      failed: 0,
    });
    expect(summary.emptyReplies).toBe(3);
    expect(summary.emptyWhereWordsDue.hits).toBe(2);
    expect(summary.emptyWhereWordsDue.total).toBe(3);
    expect(
      reportMarkdown({
        adapter: "openai",
        at: "2026-11-12",
        runs: 1,
        routes: ["memory"],
        summary,
      })
    ).toContain("| A reply with no words at all | 3 |");
  });

  it("says nothing about claims when the run was told not to read for them", () => {
    const summary = summarize({
      samples: [
        sample({ readBefore: "unread", readAfter: "unread" }),
        sample({ readBefore: "unread", readAfter: "unread", raw: "" }),
      ],
      failed: 0,
    });
    expect(summary.secondReaderBeforeGuard.total).toBe(0);
    expect(summary.secondReaderAfterGuard.total).toBe(0);
    expect(summary.emptyReplies).toBe(1);
    expect(summary.samples).toBe(2);
  });
});
