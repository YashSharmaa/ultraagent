/**
 * The generated confirmation set and its pipeline, with a fake decide port (decision VC1). The
 * live run of production's question on the whole set is `pnpm eval:confirmation`.
 */
import { describe, expect, it } from "vitest";
import type { DecideRequest, LlmPort } from "@core/ports/llm";
import { confirmationIn, confirmationQuestionId } from "@core/turn/questions";
import { confirmationCases } from "../cases";
import type { ConfirmationCase } from "../cases";
import { judgeConfirmationCase, scoreConfirmation } from "../run";

const cases = confirmationCases();
const usage = { inputTokens: 1, cachedInputTokens: 0, outputTokens: 1 };

/** A port that answers every question the same way, and counts what it was asked. */
function answering(
  value: string | undefined,
  probability = 0.95
): Pick<LlmPort, "decide"> & { readonly asked: DecideRequest[] } {
  const asked: DecideRequest[] = [];
  return {
    asked,
    decide: (request) => {
      asked.push(request);
      return Promise.resolve({
        answers:
          value === undefined
            ? []
            : [{ id: confirmationQuestionId, value, probability }],
        usage,
      });
    },
  };
}

/** A port that answers as a correct reader of each page would. */
function oracle(): Pick<LlmPort, "decide"> {
  return {
    decide: (request) => {
      const [question] = request.questions;
      const item = cases.find(
        (one) => question?.prompt.text.includes(one.after) === true
      );
      const value =
        item?.label === "success"
          ? "succeeded"
          : item?.label === "failure"
            ? "failed"
            : "unclear";
      return Promise.resolve({
        answers: [{ id: confirmationQuestionId, value, probability: 0.95 }],
        usage,
      });
    },
  };
}

async function rowsOf(port: Pick<LlmPort, "decide">, timeoutMs?: number) {
  return Promise.all(
    cases.map((item: ConfirmationCase) =>
      judgeConfirmationCase(item, port, "dev", timeoutMs)
    )
  );
}

describe("the generated confirmation set", () => {
  it("has at least 40 successes and 40 failure or ambiguous pages, in five languages", () => {
    const successes = cases.filter((item) => item.label === "success");
    expect(successes.length).toBeGreaterThanOrEqual(40);
    expect(cases.length - successes.length).toBeGreaterThanOrEqual(40);
    for (const language of ["en", "de", "es", "fr", "hi"]) {
      const of = cases.filter((item) => item.language === language);
      expect(of.some((item) => item.label === "success")).toBe(true);
      expect(of.some((item) => item.label === "failure")).toBe(true);
      expect(of.some((item) => item.label === "ambiguous")).toBe(true);
    }
    expect(new Set(cases.map((item) => item.id)).size).toBe(cases.length);
  });

  it("holds the wordings that fooled the lists", () => {
    const text = cases
      .filter((item) => item.label !== "success")
      .map((item) => item.after)
      .join("\n");
    for (const wording of [
      /not successful/u,
      /nicht bestätigt/u,
      /could not be placed/u,
      /Booking ID \S+\d/u,
      /pending/iu,
      /processed|processing|process ho raha/iu,
      /Complete your payment/u,
      /but the payment for/u,
    ]) {
      expect(text).toMatch(wording);
    }
  });
});

describe("the pipeline a bound press goes through", () => {
  it("confirms every success a correct reader confirms, and nothing else", async () => {
    const score = scoreConfirmation(await rowsOf(oracle()));
    expect(score.wronglyConfirmed).toEqual([]);
    // The pre-filter costs at most a tenth of the successes before the question is asked.
    expect(score.successRate).toBeGreaterThanOrEqual(0.9);
  });

  it.each([
    ["unclear", "unclear", 0.95],
    ["failed", "failed", 0.95],
    ["no answer", undefined, 0.95],
    ["a success it is not sure of", "succeeded", 0.5],
  ] as const)(
    "confirms nothing when the decision layer gives %s",
    async (_, value, probability) => {
      const port = answering(value, probability);
      const rows = await rowsOf(port);
      expect(rows.filter((row) => row.confirmed)).toEqual([]);
      expect(port.asked.length).toBeGreaterThan(0);
    }
  );

  it("reads a succeeded answer with no probability as unclear (VC3)", () => {
    expect(
      confirmationIn([{ id: confirmationQuestionId, value: "succeeded" }])
    ).toBe("unclear");
    expect(
      confirmationIn([
        { id: confirmationQuestionId, value: "succeeded", probability: 0.9 },
      ])
    ).toBe("succeeded");
  });

  it("confirms nothing when the call fails or is late", async () => {
    const down: Pick<LlmPort, "decide"> = {
      decide: () => Promise.reject(new Error("down")),
    };
    expect((await rowsOf(down)).filter((row) => row.confirmed)).toEqual([]);
    const late: Pick<LlmPort, "decide"> = {
      decide: (_request, ctl) =>
        new Promise((_resolve, reject) => {
          ctl.signal.addEventListener("abort", () => {
            reject(new Error("late"));
          });
        }),
    };
    expect((await rowsOf(late, 20)).filter((row) => row.confirmed)).toEqual([]);
  });

  it("lets the lists take a confirmation away and never give one", async () => {
    // A reader that says yes to everything: whatever the lists catch stays unconfirmed, and no
    // page the lists hold back is ever asked about.
    const port = answering("succeeded");
    const rows = await rowsOf(port);
    for (const row of rows.filter((one) => !one.asked)) {
      expect(row.confirmed).toBe(false);
    }
    expect(port.asked).toHaveLength(rows.filter((row) => row.asked).length);
    // Each question goes on the judge family's chain (Jev, then Decisions), cached by its key.
    expect(port.asked[0]).toMatchObject({
      route: "judge",
      family: "judge",
      promptCacheKey: "commit-confirmed-v1",
    });
  });
});
