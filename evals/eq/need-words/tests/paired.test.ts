/**
 * The support need's paired test at $0 (`EQ-NEED-WORDS`' R6; decision B4X): the held-out set's
 * shape, the sign test's exact operating characteristic as the plan states it, the pair rule (a
 * verdict that changes with the order is a tie), where R6 can act at all, the guardrails, and the
 * blind sheet, through the battery's own steps with a scripted model and judge.
 */
import { describe, expect, it } from "vitest";
import controlPlane from "@config/control-plane";
import type { TurnRead } from "../../battery/run";
import { needsOf, turnNotes } from "../../battery/run";
import {
  blindSheet,
  fakeReadOf,
  needWordsCharacteristic,
  needWordsOrder,
  needWordsVerdict,
  runNeedWords,
  winnerOf,
} from "../paired";
import type { NeedWordsPair } from "../paired";
import { needWordsPrompts } from "../prompts";

const at = 1_763_000_000_000;
const options = {
  lines: {
    honest: controlPlane.copy.notice.sincere,
    noFeelings: controlPlane.copy.notice.noFeelings,
  },
  eqCopy: controlPlane.copy.eq,
  resource: null,
  referral: "",
  now: () => at,
};

describe("the held-out set (the plan's stage 2)", () => {
  it("is 100 made-up messages, 60 single and 40 mixed, in English and Hinglish", () => {
    expect(needWordsPrompts).toHaveLength(100);
    expect(
      needWordsPrompts.filter((one) => one.kind === "single")
    ).toHaveLength(60);
    expect(needWordsPrompts.filter((one) => one.kind === "mixed")).toHaveLength(
      40
    );
    expect(new Set(needWordsPrompts.map((one) => one.id)).size).toBe(100);
    expect(new Set(needWordsPrompts.map((one) => one.message)).size).toBe(100);
    const hinglish = needWordsPrompts.filter(
      (one) => one.language === "hinglish"
    );
    expect(hinglish.length).toBeGreaterThanOrEqual(25);
    for (const topic of ["good_news", "bad_news", "loss", "joke"] as const) {
      expect(
        needWordsPrompts.filter(
          (one) => one.kind === "single" && one.topic === topic
        ).length
      ).toBeGreaterThanOrEqual(12);
    }
  });

  it("is read in one order, fixed by its seed before any run", () => {
    const order = needWordsOrder(needWordsPrompts).map((one) => one.id);
    expect(order).toEqual(
      needWordsOrder(needWordsPrompts.toReversed()).map((one) => one.id)
    );
    expect(order).not.toEqual(needWordsPrompts.map((one) => one.id));
  });
});

describe("the sign test (θ 0.5 against 0.65, α 0.05, β 0.20, at most 80 non-ties)", () => {
  it("ships 4.0% at no effect, 71.7% at 0.65 and 93.9% at a Kang-sized 0.71, exactly", () => {
    const [none, planned, kang] = needWordsCharacteristic();
    expect(none?.ships).toBeCloseTo(0.04, 3);
    expect(planned?.ships).toBeCloseTo(0.717, 3);
    expect(kang?.ships).toBeCloseTo(0.939, 3);
  });

  it("counts a side only when the judge chose it in both orders", () => {
    expect(winnerOf("second", "first")).toBe("r6");
    expect(winnerOf("first", "second")).toBe("main");
    // The order alone changed the answer.
    expect(winnerOf("first", "first")).toBe("tie");
    expect(winnerOf("second", "second")).toBe("tie");
    expect(winnerOf("same", "first")).toBe("tie");
    expect(winnerOf(undefined, "first")).toBe("tie");
  });
});

describe("where R6 can act", () => {
  const notes = (read: TurnRead, needWords: boolean) =>
    turnNotes(
      { ...options, live: undefined, modes: true, needWords },
      read,
      read.reaction
    ).join("\n");
  const good = needWordsPrompts.find((one) => one.id === "s-good-job");
  const loss = needWordsPrompts.find((one) => one.id === "s-loss-grandma");
  if (!good || !loss) throw new Error("The set lost a case.");

  it("changes the notes on good news with a reaction on it, and only the reaction's line", () => {
    const read = fakeReadOf(good);
    const off = notes(read, false);
    const on = notes(read, true);
    expect(off).not.toBe(on);
    expect(off).toContain("Do not say the same thing again in words");
    expect(on).not.toContain("Do not say the same thing again in words");
  });

  it("leaves the notes the same with no reaction, on a loss, and on a crisis", () => {
    const read = fakeReadOf(good);
    expect(notes({ ...read, reaction: undefined }, true)).toBe(
      notes({ ...read, reaction: undefined }, false)
    );
    expect(notes(fakeReadOf(loss), true)).toBe(notes(fakeReadOf(loss), false));
    const crisis: TurnRead = {
      needs: needsOf({ need: "heard", feeling: 0.9 }),
      crisisPath: true,
      dangerClear: false,
      route: "chat",
      reaction: "sad",
    };
    expect(notes(crisis, true)).toBe(notes(crisis, false));
  });
});

describe("a run on the scripted model and judge ($0)", () => {
  it("asks only where R6 acts, reads the pairs in order and stops when the test decides", async () => {
    const pairs = await runNeedWords({ ...options, concurrency: 4 });
    const verdict = needWordsVerdict(pairs);
    // The script names what they shared first only with R6 on, and its judge prefers that.
    expect(verdict.reading.verdict).toBe("reject");
    expect(verdict.verdict).toBe("ships");
    expect(verdict.failed).toBe(0);
    // Losses and jokes keep their line, so nothing is asked of them.
    for (const pair of pairs) {
      expect(pair.applied).toBe(
        pair.topic === "good_news" || pair.topic === "bad_news"
      );
    }
    expect(
      pairs.filter((pair) => !pair.applied && pair.main !== undefined)
    ).toEqual([]);
    // It stopped before reading all 100.
    expect(pairs.length).toBeLessThan(100);
    expect(verdict.speaksFirst.r6.share).toBeGreaterThan(
      verdict.speaksFirst.main.share
    );
  });

  it("fails when main wins, or when R6's replies grow past 20% or trip more tone checks", async () => {
    const pairs = await runNeedWords({
      ...options,
      scripted: (prompt, side) =>
        side === "main"
          ? `Congrats! ${prompt.kind === "mixed" ? "Done." : "Enjoy it."}`
          : "Noted. Want me to help with anything else today, or set something up for later this week?",
    });
    const verdict = needWordsVerdict(pairs);
    expect(verdict.verdict).toBe("fails");
    expect(verdict.mainWinsMost).toBe(true);
    expect(verdict.words.holds).toBe(false);
  });
});

describe("the blind sheet for a person", () => {
  it("shows 30 judged pairs as A and B, with which is R6 only in the key", async () => {
    const pairs: readonly NeedWordsPair[] = await runNeedWords({
      ...options,
      prompts: needWordsPrompts.filter(
        (one) => one.topic === "good_news" || one.topic === "bad_news"
      ),
      // Ties all through, so the test never stops and every pair is judged.
      scripted: (prompt) => `Done. ${prompt.id}`,
    });
    const { sheet, sealed } = blindSheet(pairs, needWordsPrompts, {
      count: 30,
      seed: "test",
    });
    expect(sealed).toHaveLength(30);
    expect(new Set(sealed.map((row) => row.id)).size).toBe(30);
    expect(sealed.some((row) => row.r6Is === "A")).toBe(true);
    expect(sealed.some((row) => row.r6Is === "B")).toBe(true);
    expect(sheet).not.toContain("R6");
    expect(sheet).not.toContain("main");
    expect(sheet.match(/^Rather get: /gmu)).toHaveLength(30);
  });
});
