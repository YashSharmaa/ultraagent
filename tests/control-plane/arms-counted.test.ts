/**
 * The one table of which arms' answers count for which question (`armsCounted` in
 * `config/settings.ts`, decision ARM1), and the one helper every caller asks (`countedReading`).
 */
import { describe, expect, it } from "vitest";
import { decideChains } from "@config/models";
import { armsCounted } from "@config/settings";
import { countedReading } from "@core/control-plane/arms-counted";
import { seedPrompts } from "@tests/helpers/prompts";

const rows = Object.entries(armsCounted);
const chainArms = new Set(Object.values(decideChains).flat());

describe("the table of arms counted (ARM1)", () => {
  it("names each question by a registry id, and only arms the decide chains hold", () => {
    for (const [id, row] of rows) {
      expect(seedPrompts.artifact(id).words.question).toBeDefined();
      for (const arm of row.arms) expect(chainArms).toContain(arm);
    }
  });

  it("gives an arm a line of its own only for an arm it counts, on the side its seed marks safe", () => {
    for (const [id, row] of rows) {
      const lines: Readonly<Record<string, Readonly<Record<string, number>>>> =
        "lines" in row ? row.lines : {};
      for (const [arm, own] of Object.entries(lines)) {
        expect(row.arms).toContain(arm);
        for (const [name, value] of Object.entries(own)) {
          const seed =
            seedPrompts.artifact(id).words.question?.thresholds[name];
          expect(seed, `${id} ${name}`).toBeDefined();
          if (seed === undefined) continue;
          // Stricter only: a line where safe is down sits under the seed's, where up over it.
          expect(
            seed.safe === "down" ? value <= seed.value : value >= seed.value
          ).toBe(true);
        }
      }
    }
  });

  it("holds the rows measured so far", () => {
    expect(
      Object.fromEntries(rows.map(([id, row]) => [id, [...row.arms]]))
    ).toEqual({
      "question/taint.own-act": ["typesafe"],
      "question/schedules.asks-change": ["typesafe"],
      // Its yes ends the turn on a reminder's own line, never the failover's (TTL1).
      "question/schedules.asks-only-this": ["typesafe"],
      // Never measured on the failover, so its yes is no reading (RDF6).
      "question/taint.restates": ["typesafe"],
      "question/taint.only-looks": ["typesafe"],
      "question/lead.written-line-invents": ["typesafe"],
      "question/fan-in.says-file-here": ["typesafe"],
      "question/work-out.working-holds": ["typesafe"],
      "question/lead.reason-rests-on-facts": ["typesafe"],
      "question/research.plan-item": ["typesafe"],
      // Its clear no lets the suggestions stand in for their items, never the failover's (PBU3).
      "question/research.plan-names-nothing": ["typesafe"],
      "question/chat-check.names-given": ["typesafe", "openai"],
    });
  });
});

describe("whether an answer counts (countedReading)", () => {
  const names = "question/chat-check.names-given";
  const holds = "question/work-out.working-holds";

  it("counts a listed arm at its own line where the table gives one, else at the seed's", () => {
    expect(
      countedReading(armsCounted, seedPrompts, names, "openai")?.line("yesFrom")
    ).toBe(0.05);
    expect(
      countedReading(armsCounted, seedPrompts, names, "typesafe")?.line(
        "yesFrom"
      )
    ).toBe(0.5);
  });

  it("reads an arm the row leaves out, or an answer naming no arm, as no answer", () => {
    expect(
      countedReading(armsCounted, seedPrompts, holds, "openai")
    ).toBeUndefined();
    expect(
      countedReading(armsCounted, seedPrompts, holds, undefined)
    ).toBeUndefined();
    expect(
      countedReading(armsCounted, seedPrompts, holds, "typesafe")?.line(
        "holdsFrom"
      )
    ).toBe(0.8);
  });

  it("counts every arm, at the seed's lines, for a question the table does not name", () => {
    const stated = "question/own-records.claim-stated";
    for (const arm of ["typesafe", "openai", undefined]) {
      expect(
        countedReading(armsCounted, seedPrompts, stated, arm)?.line(
          "statedFrom"
        )
      ).toBe(0.8);
    }
  });
});
