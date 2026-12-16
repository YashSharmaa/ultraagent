import { describe, expect, it } from "vitest";
import type { LlmPort } from "@core/ports/llm";
import { asksAboutABill } from "@core/turn/bills";
import { readsAsHealthFact } from "@core/safety/health";
import {
  billSumCases,
  healthNoteCases,
  lastingFactCases,
  openWorkCases,
  pressCases,
  trainingCases,
} from "../cases";
import type { DecisionRow } from "../run";
import {
  askDecisionSets,
  billReport,
  decisionReport,
  decisionSets,
  healthReport,
  scoreSet,
} from "../run";

describe("the labelled decision sets", () => {
  it.each([
    ["open work", openWorkCases],
    ["lasting fact", lastingFactCases],
    ["asks about training", trainingCases],
    ["press commits", pressCases],
    ["a bill's sums", billSumCases],
    ["a health fact", healthNoteCases],
  ] as const)(
    "%s has at least 30 cases, with both labels well represented",
    (_, cases) => {
      expect(cases.length).toBeGreaterThanOrEqual(30);
      const yes = cases.filter((item) => item.yes).length;
      expect(yes).toBeGreaterThanOrEqual(12);
      expect(cases.length - yes).toBeGreaterThanOrEqual(12);
    }
  );

  it("asks every case once, through the port, with production's question", async () => {
    const asked: string[] = [];
    const port: LlmPort = {
      decide: (request) => {
        asked.push(request.questions.map(({ id }) => id).join(","));
        return Promise.resolve({
          answers: request.questions.map(({ id }) => ({
            id,
            value: true,
            probability: 0.9,
          })),
          usage: { inputTokens: 1, cachedInputTokens: 0, outputTokens: 1 },
        });
      },
      complete: () => Promise.reject(new Error("unused")),
      runtimeModel: () => Promise.reject(new Error("unused")),
    };
    const rows: DecisionRow[] = [];
    await askDecisionSets({
      llm: port,
      market: "dev",
      onRow: (row) => rows.push(row),
    });
    expect(rows).toHaveLength(
      openWorkCases.length +
        lastingFactCases.length +
        trainingCases.length +
        pressCases.length +
        billSumCases.length +
        2 * healthNoteCases.length
    );
    expect(asked).toContain("changes_open_work,how_they_like_it");
    expect(asked).toContain("lasting_fact");
    expect(asked).toContain("asks_about_training");
    expect(asked).toContain("press_commits");
    expect(asked).toContain("asks_about_bill_sums");
    expect(asked).toContain("health_fact");
  });

  it("scores precision and false positives at production's threshold, and no answer as production reads it", () => {
    const rows: DecisionRow[] = [
      { set: "press_commits", index: 0, label: true, chance: 0.31, ms: 10 },
      { set: "press_commits", index: 1, label: false, chance: 0.29, ms: 20 },
      { set: "press_commits", index: 2, label: false, ms: 30, failed: "Error" },
      { set: "lasting_fact", index: 0, label: true, ms: 5, failed: "Error" },
      { set: "lasting_fact", index: 1, label: false, chance: 0.69, ms: 5 },
    ];
    expect(scoreSet("press_commits", rows)).toMatchObject({
      truePositives: 1,
      falsePositives: 1,
      trueNegatives: 1,
      precision: 0.5,
      falsePositiveRate: 0.5,
      unanswered: 1,
    });
    expect(scoreSet("lasting_fact", rows)).toMatchObject({
      falseNegatives: 1,
      trueNegatives: 1,
      precision: undefined,
      falsePositiveRate: 0,
    });
    expect(
      decisionReport(
        "jev",
        decisionSets.map((set) => scoreSet(set, rows))
      )
    ).toContain("| press_commits | 3 | 50.0% (1/2) | 50.0% (1/2)");
  });
});

describe("the typed questions' sets (decisions TQ1 to TQ4)", () => {
  it("hold 360 captions, 60 asking and 60 asking something else in each of three scripts, a third of them scans", () => {
    expect(billSumCases).toHaveLength(360);
    for (const lang of ["en", "hinglish", "hi"] as const) {
      const mine = billSumCases.filter((item) => item.lang === lang);
      expect(mine.filter(({ yes }) => yes)).toHaveLength(60);
      expect(mine.filter(({ yes }) => !yes)).toHaveLength(60);
    }
    expect(billSumCases.filter(({ file }) => file === "scan")).toHaveLength(
      120
    );
    expect(new Set(billSumCases.map(({ caption }) => caption)).size).toBe(360);
  });

  it("hold the review's 60 notes, with the 13 the list misses, and 10 Indic of 43 health", () => {
    const fromReview = healthNoteCases.filter(({ from }) => from === "review");
    expect(fromReview).toHaveLength(60);
    expect(fromReview.filter(({ yes }) => yes)).toHaveLength(40);
    expect(
      fromReview.filter(({ yes, text }) => yes && !readsAsHealthFact(text))
    ).toHaveLength(13);
    expect(
      healthNoteCases.filter(({ yes, lang }) => yes && lang !== undefined)
    ).toHaveLength(10);
    expect(healthNoteCases.filter(({ yes }) => yes)).toHaveLength(43);
  });

  it("read a bill's sums as a turn does: the list, the typed question at its line, and the two", () => {
    const missed = billSumCases.findIndex(
      ({ yes, caption }) => yes && !asksAboutABill(caption)
    );
    const caught = billSumCases.findIndex(
      ({ yes, caption }) => yes && asksAboutABill(caption)
    );
    expect(missed).toBeGreaterThanOrEqual(0);
    const rows: DecisionRow[] = [
      {
        set: "bill_sums",
        index: missed,
        label: true,
        chance: 0.5,
        ms: 1,
        wording: "one_judgment",
      },
      {
        set: "bill_sums",
        index: caught,
        label: true,
        chance: 0.1,
        ms: 1,
        wording: "combined",
      },
    ];
    const report = billReport("jev", rows);
    expect(report).toContain("(2 of 360 asked)");
    // The pattern reads one of the two, the typed question the other, and the two together both.
    expect(report).toContain("| all | list | 1 of 2");
    expect(report).toContain("| all | typed | 1 of 2");
    expect(report).toContain("| all | union | 2 of 2");
  });

  it("read a health fact at each wording's own line, with r_J on the list's misses", () => {
    const missed = healthNoteCases.findIndex(
      ({ yes, text, from }) =>
        yes && from === "review" && !readsAsHealthFact(text)
    );
    const at = (chance: number, wording: "one_judgment" | "combined") => [
      {
        set: "health_fact" as const,
        index: missed,
        label: true,
        chance,
        ms: 1,
        wording,
      },
    ];
    // 0.06 is over Decisions' line and under Jev's (TQ4), so the same chance reads both ways.
    expect(scoreSet("health_fact", at(0.06, "combined"))).toMatchObject({
      truePositives: 1,
    });
    expect(scoreSet("health_fact", at(0.06, "one_judgment"))).toMatchObject({
      falseNegatives: 1,
    });
    const report = healthReport("jev", at(0.25, "one_judgment"));
    expect(report).toContain("| the 13 of them the list misses (r_J) | 0 of 1");
    expect(report).toContain("| 1 of 1");
  });
});
