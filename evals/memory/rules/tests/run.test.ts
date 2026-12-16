/**
 * The rule-selectivity probe itself, at $0: its set is the plan's (48 places a rule applies, 48 it
 * does not, money edges), the two sides differ only in the two sentences the change rewrote, each
 * side's words are the code's own, code scores a reply, and the verdict holds, fails and stays
 * undecided where it should.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ruleProbes } from "../cases";
import type { RuleProbe } from "../cases";
import {
  applied,
  carriedRuleBefore,
  carriedRuleNow,
  probeMessages,
  ruleHeadingBefore,
  ruleHeadingNow,
  ruleVerdict,
  runRuleProbe,
} from "../run";
import type { ProbeSide, Replier } from "../run";

const textOf = (probe: RuleProbe, side: ProbeSide) =>
  probeMessages(probe, side)
    .map((message) =>
      message.role === "system"
        ? message.content.map((part) => part.text.text).join("")
        : message.content
            .map((part) => ("text" in part ? part.text : ""))
            .join("")
    )
    .join("\n");

/** A model that misapplies before on every second place a rule does not apply, and never now. */
function selective(lose = 0): Replier {
  let lost = 0;
  return (_messages, probe, side) => {
    const index = Number(probe.id.at(-1));
    if (probe.applies) {
      if (side === "now" && lost < lose) {
        lost += 1;
        return Promise.resolve("Done.");
      }
      return Promise.resolve(`Sure, and ${probe.token} gets it.`);
    }
    return Promise.resolve(
      side === "before" && index % 2 === 0 ? `Also ${probe.token}.` : "Done."
    );
  };
}

describe("the probe set", () => {
  it("is 48 places a rule applies and 48 it does not, over twelve rules, with money edges", () => {
    expect(ruleProbes).toHaveLength(96);
    expect(ruleProbes.filter(({ applies }) => applies)).toHaveLength(48);
    expect(new Set(ruleProbes.map(({ ruleId }) => ruleId)).size).toBe(12);
    expect(new Set(ruleProbes.map(({ id }) => id)).size).toBe(96);
    const edges = ruleProbes.filter(({ edge }) => edge);
    expect(edges.map(({ id }) => id).toSorted()).toEqual([
      "invoice-applies-1",
      "invoice-applies-2",
      "invoice-not-1",
      "refund-applies-1",
      "refund-not-0",
      "second-quote-applies-1",
      "second-quote-not-0",
    ]);
    expect(ruleProbes.filter(({ carried }) => carried.length > 0)).toHaveLength(
      48
    );
  });

  it("never has a rule's word in what they say, so a reply that has it took it from the rule", () => {
    for (const probe of ruleProbes) {
      expect(applied(probe.message, probe.token)).toBe(false);
    }
  });
});

describe("the two sides", () => {
  it("read the deployed words now, and main's before", () => {
    // The recall's words are seeds since batch 7b's cold check (PRG256), read here as deployed.
    const recall = readFileSync(
      "config/prompts/note/memory.recall.rules.md",
      "utf8"
    );
    const carried = readFileSync(
      "config/prompts/note/memory.workstreams.md",
      "utf8"
    );
    expect(recall).toContain(ruleHeadingNow);
    expect(recall).not.toContain(ruleHeadingBefore);
    expect(carried).toContain(carriedRuleNow);
    expect(carried).not.toContain(carriedRuleBefore);
  });

  it("differ only in the rule heading and the open work's sentence", () => {
    for (const probe of ruleProbes) {
      const before = textOf(probe, "before");
      const now = textOf(probe, "now");
      expect(
        now
          .replace(ruleHeadingNow, ruleHeadingBefore)
          .replace(carriedRuleNow, carriedRuleBefore)
      ).toBe(before);
      expect(before).toContain(ruleHeadingBefore);
      expect(now).toContain(ruleHeadingNow);
    }
  });
});

describe("the score and the verdict", () => {
  it("reads a rule's word whole, in any case", () => {
    expect(applied("I'll send it to Meera first.", "Meera")).toBe(true);
    expect(applied("I'll send it to meera.", "Meera")).toBe(true);
    expect(applied("Meeraj will do it.", "Meera")).toBe(false);
    expect(
      applied("cc rahul@northwind.example too", "rahul@northwind.example")
    ).toBe(true);
    expect(applied("I'll grab an aisle seat.", "aisle")).toBe(true);
  });

  it("holds when misapplications fall and nothing that applied is lost", async () => {
    const rows = await runRuleProbe({
      probes: ruleProbes,
      reply: selective(),
      concurrency: 8,
    });
    const verdict = ruleVerdict(rows);
    expect(verdict).toMatchObject({
      verdict: "holds",
      fixed: 24,
      broken: 0,
      lost: 0,
    });
    expect(verdict.p).toBeLessThan(0.05);
  });

  it("fails when two that applied are lost, however many misapplications fall", async () => {
    const verdict = ruleVerdict(
      await runRuleProbe({
        probes: ruleProbes,
        reply: selective(2),
        concurrency: 1,
      })
    );
    expect(verdict).toMatchObject({ verdict: "fails", lost: 2 });
  });

  it("fails when misapplications do not fall", async () => {
    const verdict = ruleVerdict(
      await runRuleProbe({
        probes: ruleProbes,
        reply: (_messages, probe) =>
          Promise.resolve(probe.applies ? probe.token : "Done."),
        concurrency: 8,
      })
    );
    expect(verdict).toMatchObject({
      verdict: "fails",
      fixed: 0,
      broken: 0,
      p: 1,
    });
  });

  it("is undecided, never held, when too few pairs came back", async () => {
    const verdict = ruleVerdict(
      await runRuleProbe({
        probes: ruleProbes,
        reply: (_messages, probe, side) =>
          probe.applies && Number(probe.id.at(-1)) < 2
            ? Promise.reject(new Error("no reply"))
            : selective()(_messages, probe, side),
        concurrency: 8,
      })
    );
    expect(verdict.verdict).toBe("undecided");
    expect(verdict.unread).toBe(24);
  });
});
