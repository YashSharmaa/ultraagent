/**
 * The quiet spell's proof at $0 (CX-QUIET-COMPACT, decision CS4): the context review's bursty
 * model, replayed turn by turn through both of the channel's rules on the production spell, at
 * the review's parameters. Pass: chat turns that wait behind a summary 0.60% today, at most 0.19%
 * after; tool turns 4.45% today, at most 1.9% after. A deterministic run: seeded, 400,000 turns a
 * row, so a change of a tenth of a point is real.
 */
import { describe, expect, it } from "vitest";
import { quietSpellMs } from "@core/turn/compaction";
import { burstyArrivals, replayQuiet, seeded, totalOf } from "../quiet";
import type { QuietPolicy } from "../quiet";

const turns = 400_000;
/** A conversation is a day of these, so a cap and a spell can both come round in it. */
const perConversation = 400;

/**
 * The review's rows (rank 3): how many turns until the usual line after a compaction (4.9 per
 * 100 chat turns, 36.2 per 100 tool turns at the founders' parameters), and how many turns of
 * room the conservative cap of 18,880 leaves: ⌊(18,880 − 10,500)/τ⌋ at τ = 400 and 1,500.
 */
const rows = {
  chat: { turnsToSoon: 20, roomTurns: 20, today: 0.006, passAt: 0.0019 },
  tool: { turnsToSoon: 3, roomTurns: 5, today: 0.0445, passAt: 0.019 },
  heavy: { turnsToSoon: 3, roomTurns: 2, today: 0.089, passAt: undefined },
} as const;

/** The review's two parameter sets: a burst share, the gap inside one, and a summary's time. */
const parameterSets = [
  { burstShare: 0.8, burstGapMs: 60_000, summaryMs: 10_000 },
  { burstShare: 0.8, burstGapMs: 120_000, summaryMs: 20_000 },
] as const;

function share(
  row: (typeof rows)[keyof typeof rows],
  parameters: (typeof parameterSets)[number],
  policy: QuietPolicy
) {
  const random = seeded(20_261_112);
  const results = Array.from({ length: turns / perConversation }, () =>
    replayQuiet({
      arrivals: burstyArrivals({
        turns: perConversation,
        burstShare: parameters.burstShare,
        burstGapMs: parameters.burstGapMs,
        // Hours between bursts: the rest of a day.
        longGapMs: 3 * 60 * 60_000,
        turnMs: 0,
        random,
      }),
      turnMs: 0,
      summaryMs: parameters.summaryMs,
      // In turns: each adds one, and the lines are counted in turns from a compaction.
      growth: () => 1,
      afterSummary: 0,
      soonAt: row.turnsToSoon,
      capAt: row.turnsToSoon + row.roomTurns,
      lineAt: row.turnsToSoon + row.roomTurns,
      policy,
      quietMs: quietSpellMs,
    })
  );
  const total = totalOf(results);
  return { ...total, waitShare: total.waited / total.turns };
}

describe("turns that wait behind a summary, today and after the quiet spell (CS4)", () => {
  it.each(parameterSets)(
    "chat turns, at a burst share of $burstShare, gaps of $burstGapMs ms and summaries of $summaryMs ms",
    (parameters) => {
      const today = share(rows.chat, parameters, "at_once");
      const after = share(rows.chat, parameters, "quiet");
      // Today is the review's 0.60%, within a tenth of a point.
      expect(Math.abs(today.waitShare - rows.chat.today)).toBeLessThan(0.001);
      expect(after.waitShare).toBeLessThanOrEqual(rows.chat.passAt);
      expect(after.pastTheLine).toBe(0);
    }
  );

  it.each(parameterSets)(
    "tool turns, at a burst share of $burstShare, gaps of $burstGapMs ms and summaries of $summaryMs ms",
    (parameters) => {
      const today = share(rows.tool, parameters, "at_once");
      const after = share(rows.tool, parameters, "quiet");
      // Today: one compaction every third turn, so 4.1% here against the review's 4.45% at 2.76.
      expect(today.waitShare).toBeGreaterThan(0.04);
      expect(after.waitShare).toBeLessThanOrEqual(rows.tool.passAt);
      expect(after.pastTheLine).toBe(0);
    }
  );

  it("still never lets a heavy stretch run past the framework's own line", () => {
    for (const parameters of parameterSets) {
      const after = share(rows.heavy, parameters, "quiet");
      expect(after.pastTheLine).toBe(0);
      expect(after.waitShare).toBeLessThan(
        share(rows.heavy, parameters, "at_once").waitShare
      );
    }
  });
});

describe("the replay itself", () => {
  // In tokens, as a replay of real gaps reads it: the usual 10,500, and a cap of 18,880 with the
  // framework's line one full-size tool result past it.
  const base = {
    turnMs: 2000,
    summaryMs: 10_000,
    growth: () => 3000,
    afterSummary: 8000,
    soonAt: 10_500,
    capAt: 18_880,
    lineAt: 26_880,
    quietMs: quietSpellMs,
  } as const;

  it("makes a message three seconds after a long turn wait seven today, and not at all after", () => {
    const arrivals = [0, 5000];
    const today = replayQuiet({ ...base, arrivals, policy: "at_once" });
    const after = replayQuiet({ ...base, arrivals, policy: "quiet" });
    expect(today).toMatchObject({ waited: 1, waitedMs: 7000 });
    expect(after).toMatchObject({ waited: 0, waitedMs: 0 });
  });

  it("compacts once the spell has passed, and at once at the cap", () => {
    const quiet = replayQuiet({
      ...base,
      arrivals: [0, quietSpellMs * 2],
      policy: "quiet",
    });
    expect(quiet.compactions).toBe(1);
    // Four turns a few seconds apart reach the cap (8,000 + 4 × 3,000 is past 18,880), and the
    // fourth's end compacts at once; the fifth, sent while the summary is written, waits.
    const capped = replayQuiet({
      ...base,
      arrivals: [0, 5000, 10_000, 15_000, 20_000],
      policy: "quiet",
    });
    expect(capped).toMatchObject({ compactions: 1, waited: 1, pastTheLine: 0 });
  });

  it("counts a turn that ran past the framework's own line, where it compacts while they wait", () => {
    // One huge result in one turn: past the line however soon the channel would have asked.
    const over = replayQuiet({
      ...base,
      arrivals: [0],
      growth: () => 20_000,
      policy: "quiet",
    });
    expect(over.pastTheLine).toBe(1);
  });
});
