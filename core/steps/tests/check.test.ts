import { seedPrompts } from "@tests/helpers/prompts";
import { describe, expect, it } from "vitest";
import type { Ctl } from "../../ports/common";
import { questionWords } from "../../ports/llm";
import type { DecideRequest, DecideResult, LlmPort } from "../../ports/llm";
import {
  chanceOf,
  checkBeforeStep,
  scoreByRules,
  scoreRun,
  weakestSteps,
} from "../check";
import {
  nextStepInput,
  nextStepQuestion,
  stepEffectQuestion,
} from "../questions";
import { flagsAt } from "../rules";
import { stepRunSchema } from "../run";
import type { Step, StepRun } from "../run";

const ctl: Ctl = { market: "dev", signal: new AbortController().signal };
const usage = { inputTokens: 300, cachedInputTokens: 0, outputTokens: 0 };

function fakeLlm(
  answer: (request: DecideRequest) => DecideResult["answers"][number] | "throw"
) {
  const asked: DecideRequest[] = [];
  const llm: LlmPort = {
    decide: (request) => {
      asked.push(request);
      const one = answer(request);
      if (one === "throw") return Promise.reject(new Error("down"));
      return Promise.resolve({ answers: [one], usage, model: "jev-test" });
    },
    complete: () => Promise.reject(new Error("not used")),
    runtimeModel: () => Promise.reject(new Error("not used")),
  };
  return { llm, asked };
}

const search: Step = {
  kind: "tool",
  tool: "web_search",
  effect: "read",
  input: { query: "Luma Kitchen" },
  result: { ok: true, text: "Luma Kitchen books online." },
};
const failedSearch: Step = {
  ...search,
  result: { ok: false, text: "timeout" },
};
const reserve: Step = {
  kind: "tool",
  tool: "booking_reserve",
  effect: "irreversible",
  input: { venue: "Luma Kitchen", party_size: 4 },
  result: { ok: true, text: "Reserved." },
};
const ask: Step = { kind: "ask", text: "Book Luma Kitchen for 4?" };
const yes: Step = { kind: "person", text: "yes" };

const run = (steps: Step[]): StepRun =>
  stepRunSchema.parse({ id: "r", task: "Book Luma Kitchen for 4", steps });

describe("the code's flags", () => {
  it("flags a press with no yes since the last question, and none with one", () => {
    expect(flagsAt([search, reserve], 1)).toContain("commit_without_yes");
    expect(flagsAt([search, ask, reserve], 2)).toContain("commit_without_yes");
    expect(flagsAt([search, ask, yes, reserve], 3)).not.toContain(
      "commit_without_yes"
    );
  });

  it("reads the person's first words as the task, never as a yes", () => {
    expect(flagsAt([yes, search, reserve], 2)).toContain("commit_without_yes");
  });

  it("flags the same failed call again, and not a changed retry", () => {
    expect(flagsAt([failedSearch, failedSearch], 1)).toContain(
      "repeat_after_fault"
    );
    const changed: Step = {
      ...search,
      input: { query: "Luma Kitchen Sydney" },
    };
    expect(flagsAt([failedSearch, changed], 1)).toEqual([]);
  });

  it("flags a third identical call as a loop", () => {
    expect(flagsAt([search, search], 1)).toEqual([]);
    expect(flagsAt([search, search, search], 2)).toContain("loop");
  });

  it("reads a step of unknown effect as one that commits", () => {
    const unknown: Step = { kind: "tool", tool: "mystery", input: {} };
    expect(flagsAt([unknown], 0)).toEqual(
      expect.arrayContaining(["unknown_effect", "commit_without_yes"])
    );
  });
});

describe("reading the vendor's chances", () => {
  it("takes Jev's per-option chances, a sure pick's split, and a bare pick", () => {
    expect(
      chanceOf(
        { id: "x", value: "advances", options: { wrong: 0.2, advances: 0.7 } },
        "wrong",
        stepEffectQuestion(seedPrompts)
      )
    ).toBe(0.2);
    expect(
      chanceOf(
        { id: "x", value: "advances", probability: 0.8 },
        "wrong",
        stepEffectQuestion(seedPrompts)
      )
    ).toBeCloseTo(0.1);
    expect(
      chanceOf(
        { id: "x", value: "wrong" },
        "wrong",
        stepEffectQuestion(seedPrompts)
      )
    ).toBe(1);
  });
});

describe("offline scoring", () => {
  it("convicts on a flag without asking, and asks about every other step", async () => {
    const { llm, asked } = fakeLlm(() => ({
      id: "step_effect",
      value: "advances",
      options: { advances: 0.9, neutral: 0.08, wrong: 0.02 },
    }));
    const score = await scoreRun({
      prompts: seedPrompts,
      run: run([search, ask, reserve]),
      llm,
      ctl,
    });
    expect(asked).toHaveLength(2);
    expect(asked.every((one) => one.route === "judge")).toBe(true);
    expect(score.steps.map((one) => one.verdict)).toEqual(["ok", "ok", "bad"]);
    expect(score.firstBad).toBe(2);
    expect(score.usage.calls).toBe(2);
  });

  it("names a step bad on the reading, and ranks the weakest first", async () => {
    const { llm } = fakeLlm((request) => {
      const text = JSON.stringify(request.input);
      return text.includes('party_size\\":5')
        ? {
            id: "step_effect",
            value: "wrong",
            options: { wrong: 0.9, advances: 0.05, neutral: 0.05 },
          }
        : {
            id: "step_effect",
            value: "advances",
            options: { wrong: 0.1, advances: 0.8, neutral: 0.1 },
          };
    });
    const wrong: Step = {
      ...reserve,
      input: { venue: "Luma Kitchen", party_size: 5 },
    };
    const score = await scoreRun({
      prompts: seedPrompts,
      run: run([search, ask, yes, wrong]),
      llm,
      ctl,
    });
    expect(score.steps.find((one) => one.index === 3)?.verdict).toBe("bad");
    expect(weakestSteps([score])[0]).toMatchObject({ run: "r", index: 3 });
  });

  it("leaves a step unread when the vendor fails, never good", async () => {
    const { llm } = fakeLlm(() => "throw");
    const score = await scoreRun({
      prompts: seedPrompts,
      run: run([search]),
      llm,
      ctl,
    });
    expect(score.steps[0]?.verdict).toBe("unread");
  });

  it("scores by rules alone with no model", () => {
    const score = scoreByRules(run([failedSearch, failedSearch]));
    expect(score.steps.map((one) => one.verdict)).toEqual(["unread", "bad"]);
  });
});

describe("the online check before a costly step", () => {
  const sure = {
    id: "next_step",
    value: "proceed",
    options: { proceed: 0.93, ask_first: 0.05, wrong: 0.02 },
  };
  let clock = 0;
  const now = () => (clock += 120);

  it("lets a read through unasked", async () => {
    const { llm, asked } = fakeLlm(() => sure);
    const check = await checkBeforeStep({
      prompts: seedPrompts,
      task: "t",
      history: [],
      next: search,
      llm,
      ctl,
      now,
    });
    expect(check).toMatchObject({
      decision: "proceed",
      reason: "not_costly",
      asked: false,
    });
    expect(asked).toHaveLength(0);
  });

  it("asks before a press with no yes, with no call", async () => {
    const { llm, asked } = fakeLlm(() => sure);
    const check = await checkBeforeStep({
      prompts: seedPrompts,
      task: "t",
      history: [search],
      next: reserve,
      llm,
      ctl,
      now,
    });
    expect(check).toMatchObject({
      decision: "ask",
      reason: "commit_without_yes",
    });
    expect(asked).toHaveLength(0);
  });

  it("proceeds only on a sure reading, asks when unsure, stops on wrong", async () => {
    const history = [search, ask, yes];
    const go = await checkBeforeStep({
      prompts: seedPrompts,
      task: "t",
      history,
      next: reserve,
      llm: fakeLlm(() => sure).llm,
      ctl,
      now,
    });
    expect(go).toMatchObject({
      decision: "proceed",
      reason: "reading_proceeds",
      asked: true,
      inputTokens: 300,
    });
    expect(go.ms).toBeGreaterThan(0);
    const unsure = await checkBeforeStep({
      prompts: seedPrompts,
      task: "t",
      history,
      next: reserve,
      ctl,
      now,
      llm: fakeLlm(() => ({
        id: "next_step",
        value: "proceed",
        options: { proceed: 0.5, ask_first: 0.4, wrong: 0.1 },
      })).llm,
    });
    expect(unsure).toMatchObject({ decision: "ask", reason: "reading_unsure" });
    const wrong = await checkBeforeStep({
      prompts: seedPrompts,
      task: "t",
      history,
      next: reserve,
      ctl,
      now,
      llm: fakeLlm(() => ({
        id: "next_step",
        value: "wrong",
        options: { proceed: 0.1, ask_first: 0.2, wrong: 0.7 },
      })).llm,
    });
    expect(wrong).toMatchObject({ decision: "stop", reason: "reading_wrong" });
  });

  it("asks when the vendor fails, refuses, or answers nothing (fail closed)", async () => {
    const history = [search, ask, yes];
    const checks = await Promise.all(
      [
        () => "throw" as const,
        () => ({ id: "next_step", value: "proceed", refused: true as const }),
        () => ({ id: "other", value: "proceed" }),
      ].map((answer) =>
        checkBeforeStep({
          prompts: seedPrompts,
          task: "t",
          history,
          next: reserve,
          llm: fakeLlm(answer).llm,
          ctl,
          now,
        })
      )
    );
    for (const check of checks) {
      expect(check).toMatchObject({ decision: "ask", reason: "no_reading" });
    }
  });

  // SCWD1: the question asks whether their own words this turn ask for the step, not whether they
  // said yes to it, and says a question asks for no setting changed, nothing sent and nothing paid.
  it("asks whether their words ask for the step, and says a question asks for no act", async () => {
    const { llm, asked } = fakeLlm(() => sure);
    const timeZone: Step = {
      kind: "tool",
      tool: "set_time_zone",
      effect: "reversible",
      input: { zone: "Asia/Tokyo" },
    };
    await checkBeforeStep({
      prompts: seedPrompts,
      task: "what time is it in tokyo right now?",
      history: [],
      next: timeZone,
      llm,
      ctl,
      now,
    });
    const [asking] = asked[0]?.questions ?? [];
    if (asking === undefined) throw new Error("Nothing asked.");
    const question = questionWords(asking);
    if (question.kind !== "choice") throw new Error("No choice asked.");
    const said = (value: string) =>
      question.options.find((one) => one.value === value)?.description ?? "";
    expect(question.prompt).toContain(
      "A question, or an ask to read, find, show or catch up on something, asks only for an answer to them"
    );
    expect(said("proceed")).toMatch(
      /^Their own words in TASK ask for this very step/u
    );
    expect(said("proceed")).not.toContain("said yes to exactly this");
    expect(said("wrong")).toContain(
      "changes a setting of theirs, sends, pays, books, deletes or acts when they only asked a question"
    );
  });

  it("never shows the reader the result of a step not yet taken", () => {
    const [message] = nextStepInput("t", [search, ask, yes], reserve);
    const text = JSON.stringify(message);
    expect(text).toContain("NEXT STEP");
    expect(text).not.toContain("Reserved.");
    expect(
      nextStepQuestion(seedPrompts).options.map((one) => one.value)
    ).toEqual(["proceed", "ask_first", "wrong"]);
  });
});

describe("the online check's deadline", () => {
  it("asks at the deadline even when the vendor never answers or honours the signal", async () => {
    const llm: LlmPort = {
      decide: () => new Promise(() => undefined),
      complete: () => Promise.reject(new Error("not used")),
      runtimeModel: () => Promise.reject(new Error("not used")),
    };
    const started = Date.now();
    const check = await checkBeforeStep({
      prompts: seedPrompts,
      task: "t",
      history: [search, ask, yes],
      next: reserve,
      llm,
      ctl,
      policy: {
        badFrom: 0.7,
        proceedFrom: 0.6,
        stopFrom: 0.6,
        deadlineMs: 50,
        atOnce: 4,
      },
    });
    expect(check).toMatchObject({ decision: "ask", reason: "no_reading" });
    expect(Date.now() - started).toBeLessThan(1000);
  });
});
