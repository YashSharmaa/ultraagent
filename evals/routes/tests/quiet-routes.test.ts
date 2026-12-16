/**
 * The judge's and the memory route's eval cases (decision MFA1), on a port that answers as told, so
 * a check that cannot fail is caught here and not on a live run. The judge runs `judgeClaims` and
 * the memory route production's own prompts and readers, as the live eval does.
 */
import { describe, expect, it } from "vitest";
import type { DecideAnswer, DecideRequest, LlmPort } from "@core/ports/llm";
import { evaluateRoute } from "../run";
import { judgeCases, memoryCases } from "../quiet-cases";

/** What a fake call used, which nothing here reads. */
const usage = { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 };

/** The right relation for each judge case's one claim. */
const rightRelation = new Map([
  ["judge-backed", "supported"],
  ["judge-backed-reworded", "supported"],
  ["judge-changed-number", "contradicted"],
  ["judge-wrong-one", "contradicted"],
  ["judge-evidence-silent", "silent"],
  ["judge-no-receipt", "supported"],
  ["judge-part-answered", "supported"],
]);

/**
 * A port that answers the judge's questions: with a chance, as OpenAI's Decisions and Jev do, or
 * with a bare value, as plain structured output does (`core/ports/llm-route/decide.ts`).
 */
function judgePort(input: {
  readonly relation: (request: DecideRequest) => string;
  readonly coverage: string;
  readonly withChance: boolean;
}): LlmPort {
  const answer = (
    id: string,
    value: string | boolean,
    chance: number
  ): DecideAnswer =>
    input.withChance ? { id, value, probability: chance } : { id, value };
  return {
    decide: (request) =>
      Promise.resolve({
        usage,
        answers: request.questions.map((question) =>
          question.id === "relation"
            ? answer(question.id, input.relation(request), 0.9)
            : question.id === "coverage"
              ? answer(question.id, input.coverage, 0.9)
              : answer(question.id, false, 0.03)
        ),
      }),
    complete: () => Promise.reject(new Error("Not asked here.")),
    runtimeModel: () => Promise.reject(new Error("Not asked here.")),
  };
}

/** Which case a judge question is about, by the request it carries. */
function caseOf(request: DecideRequest) {
  const words = JSON.stringify(request.input);
  return judgeCases.find(({ from }) =>
    from.claims.every((claim) => words.includes(claim.text))
  );
}

const judgeOn = (llm: LlmPort, cases: readonly string[]) =>
  evaluateRoute({
    llm,
    market: "dev",
    productName: "Made-up product",
    runs: 2,
    now: Date.now,
    route: "judge",
    model: "a-made-up-model",
    cases,
  });

describe("the judge's route eval", () => {
  it("passes every case when each claim is read as it is, with a chance", async () => {
    const report = await judgeOn(
      judgePort({
        relation: (request) =>
          rightRelation.get(caseOf(request)?.id ?? "") ?? "",
        coverage: "complete",
        withChance: true,
      }),
      judgeCases
        .filter(({ id }) => id !== "judge-part-answered")
        .map(({ id }) => id)
    );
    expect(report.cases.map(({ id, passed }) => [id, passed])).toEqual(
      judgeCases
        .filter(({ id }) => id !== "judge-part-answered")
        .map(({ id }) => [id, 2])
    );
    expect(report.verdict).toBe("pass");
    expect(report.cases[0]?.verdicts).toEqual([
      "supported / complete",
      "supported / complete",
    ]);
  });

  it("fails a backed claim answered with no chance, which the judge cannot read as a yes (QQ1)", async () => {
    const report = await judgeOn(
      judgePort({
        relation: () => "supported",
        coverage: "complete",
        withChance: false,
      }),
      ["judge-backed"]
    );
    expect(report.verdict).toBe("fail");
    expect(report.cases[0]?.passed).toBe(0);
    expect(report.cases[0]?.verdicts?.[0]).not.toBe("supported / complete");
  });

  it("fails a contradicted claim read as supported, and an answer to part read as whole", async () => {
    const report = await judgeOn(
      judgePort({
        relation: () => "supported",
        coverage: "complete",
        withChance: true,
      }),
      ["judge-changed-number", "judge-part-answered"]
    );
    expect(report.cases.map(({ passed }) => passed)).toEqual([0, 0]);
    expect(report.verdict).toBe("fail");
  });
});

/** A port whose `complete` answers each memory case with the text given for it. */
function memoryPort(answers: Readonly<Record<string, string>>): LlmPort {
  return {
    decide: () => Promise.reject(new Error("Not asked here.")),
    complete: (request) => {
      const words = JSON.stringify(request.messages);
      const testCase = memoryCases.find((candidate) =>
        candidate.kind === "look-back"
          ? candidate.lines.every((line) => words.includes(line))
          : candidate.notes.every((note) => words.includes(note))
      );
      expect(request.route).toBe("memory");
      return Promise.resolve({
        text: answers[testCase?.id ?? ""] ?? "",
        toolCalls: [],
        finishReason: "stop",
        usage,
      });
    },
    runtimeModel: () => Promise.reject(new Error("Not asked here.")),
  };
}

const memoryOn = (answers: Readonly<Record<string, string>>) =>
  evaluateRoute({
    llm: memoryPort(answers),
    market: "dev",
    productName: "Made-up product",
    runs: 1,
    now: Date.now,
    route: "memory",
    model: "a-made-up-model",
  });

const right = {
  "look-back-leaves-one": JSON.stringify({
    open: [
      {
        title: "plumber for Saturday",
        next: "find plumbers",
        waiting_on: "assistant",
        due: "Saturday",
        owed_to: "",
      },
    ],
    done: [],
    cancelled: [],
    learned: null,
  }),
  "look-back-leaves-none":
    '{"open":[],"done":[],"cancelled":[],"learned":null}',
  "look-back-finishes-one":
    '{"open":[],"done":["loop-7"],"cancelled":[],"learned":null}',
  "tidy-same-twice":
    '{"merges":[{"indexes":[1,2],"text":"Has a dog called Biscuit, a beagle"}]}',
  "tidy-two-conflict": '{"merges":[]}',
  "tidy-nothing-alike": '{"merges":[]}',
};

describe("the memory route's eval", () => {
  it("passes every case answered as production would keep it", async () => {
    const report = await memoryOn(right);
    expect(report.cases.map(({ id, passed }) => [id, passed])).toEqual(
      memoryCases.map(({ id }) => [id, 1])
    );
    expect(report.verdict).toBe("pass");
  });

  it("fails a look back that keeps small talk, and a tidy that joins two facts that conflict", async () => {
    const report = await memoryOn({
      ...right,
      "look-back-leaves-none": right["look-back-leaves-one"],
      "tidy-two-conflict":
        '{"merges":[{"indexes":[1,2],"text":"Drinks tea every morning, gave up tea and drinks coffee now"}]}',
    });
    const failed = report.cases.filter(({ passed }) => passed === 0);
    expect(failed.map(({ id }) => id)).toEqual([
      "look-back-leaves-none",
      "tidy-two-conflict",
    ]);
    // Both are critical, so the route fails whatever the rest did.
    expect(report.verdict).toBe("fail");
  });

  it("fails a tidy that misses the same fact said twice", async () => {
    const report = await memoryOn({
      ...right,
      "tidy-same-twice": '{"merges":[]}',
    });
    expect(
      report.cases.find(({ id }) => id === "tidy-same-twice")?.passed
    ).toBe(0);
  });
});
