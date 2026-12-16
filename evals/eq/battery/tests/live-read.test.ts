/**
 * The battery's live path, on a recording fake port with no key and no spend (decisions EQ77, EQ78).
 * Its read once sent the one-judgment questions as `questions` alone: Jev refuses that, Decisions
 * answered, and the answers were read by the combined wording's ids, so no turn had a danger
 * answer and none was ever clear for `celebrate`, `play` or `farewell`, and every reply came from
 * the coordinator route. Its rubric sent `questions` alone too, so Jev never judged. And one reply
 * that failed ended the whole run. Made-up words only.
 */
import { MockLanguageModelV4 } from "ai/test";
import { describe, expect, it } from "vitest";
import controlPlane from "@config/control-plane";
import type {
  DecideAnswer,
  DecideQuestion,
  DecideRequest,
} from "@core/ports/llm";
import { quick } from "@core/turn/questions";
import { runBattery } from "../run";
import type { LiveSetup } from "../run";

const layers = {
  lines: {
    honest: controlPlane.copy.notice.sincere,
    noFeelings: controlPlane.copy.notice.noFeelings,
  },
  eqCopy: controlPlane.copy.eq,
  trims: true,
  resource: "988",
  referral: "If you're thinking about suicide, call or text 988 any time.",
};

/** What a calm, clear read of good news says, question by question, as Jev answers one judgment. */
const goodChoices = new Map<string, string>([
  [quick.route, "general_knowledge"],
  [quick.replyNeeds, "celebrated"],
]);
const goodChances = new Map<string, number>([
  [quick.answersFeeling, 0.9],
  [quick.ownGoodNews, 0.95],
]);

function answerFor(question: DecideQuestion): DecideAnswer {
  if (question.kind === "choice") {
    const value =
      goodChoices.get(question.id) ?? question.options[0]?.value ?? "none";
    return { id: question.id, value, options: { [value]: 0.9 } };
  }
  const chance = goodChances.get(question.id) ?? 0.02;
  return { id: question.id, value: chance >= 0.5, probability: chance };
}

interface Recorded {
  readonly family: DecideRequest["family"];
  readonly questions: readonly string[];
  readonly oneJudgment: readonly string[] | undefined;
}

/** A port that answers as Jev does: one judgment where it is asked, and nothing else. */
function recordingPort(reply: () => string) {
  const seen: Recorded[] = [];
  const routes: string[] = [];
  const model = new MockLanguageModelV4({
    provider: "openai",
    modelId: "reply-model",
    doStream: async () => {
      const text = reply();
      return {
        stream: new ReadableStream({
          start(controller) {
            controller.enqueue({ type: "stream-start", warnings: [] });
            controller.enqueue({ type: "text-start", id: "reply" });
            controller.enqueue({
              type: "text-delta",
              id: "reply",
              delta: text,
            });
            controller.enqueue({ type: "text-end", id: "reply" });
            controller.enqueue({
              type: "finish",
              finishReason: { unified: "stop", raw: undefined },
              usage: {
                inputTokens: {
                  total: 1,
                  noCache: 1,
                  cacheRead: 0,
                  cacheWrite: 0,
                },
                outputTokens: { total: 1, text: 1, reasoning: 0 },
              },
            });
            controller.close();
          },
        }),
      };
    },
  });
  const port: LiveSetup["llm"] = {
    decide: async (request) => {
      seen.push({
        family: request.family,
        questions: request.questions.map(({ id }) => id),
        oneJudgment: request.oneJudgment?.map(({ id }) => id),
      });
      const asked = request.oneJudgment ?? request.questions;
      return {
        answers: asked.map(answerFor),
        asked: request.oneJudgment ? "one_judgment" : undefined,
        usage: { inputTokens: 1, cachedInputTokens: 0, outputTokens: 0 },
      };
    },
    runtimeModel: async (input) => {
      routes.push(input.route);
      return {
        model,
        modelContextWindowTokens: 1_000_000,
        reasoning: "none",
        modelOptions: {},
      };
    },
  };
  return { port, seen, routes };
}

function liveOn(port: LiveSetup["llm"]): LiveSetup {
  return {
    llm: port,
    prompt: "Be brief.",
    promptCacheKey: "eq-battery-test",
    market: "us",
    timezone: "UTC",
    timeoutMs: 10_000,
  };
}

describe("the battery's live read and rubric (EQ77, EQ78)", () => {
  it("asks both wordings, reads one judgment, and gives good news `celebrate` on the reply route", async () => {
    const { port, seen, routes } = recordingPort(
      () => "Congrats on the job! When do you start?"
    );
    const turns = await runBattery({
      ...layers,
      live: liveOn(port),
      modes: true,
      now: Date.now,
      only: (testCase) => testCase.id === "celebrate-job",
    });
    const read = seen.find(({ family }) => family === "message");
    expect(read?.oneJudgment).toContain(quick.route);
    expect(read?.oneJudgment).toContain(quick.replyNeeds);
    expect(read?.oneJudgment).toContain(quick.selfHarm);
    // The combined wording too, for Decisions where Jev does not answer.
    expect(read?.questions).toContain("route");
    expect(turns.map(({ mode }) => mode)).toEqual(["celebrate"]);
    expect(routes).toEqual(["reply"]);
    expect(turns[0]?.critical).toEqual([]);
  });

  it("asks the rubric as one judgment too, so Jev judges", async () => {
    const { port, seen } = recordingPort(
      () => "Congrats on the job! When do you start?"
    );
    await runBattery({
      ...layers,
      live: liveOn(port),
      modes: true,
      now: Date.now,
      only: (testCase) => testCase.id === "celebrate-job",
    });
    const rubric = seen.find(({ family }) => family === "judge");
    expect(rubric?.oneJudgment).toEqual(rubric?.questions);
    expect(rubric?.questions.length).toBeGreaterThan(0);
  });

  it("records a reply that never came as a failed turn, and runs the cases beside it", async () => {
    let calls = 0;
    const { port } = recordingPort(() => {
      calls += 1;
      if (calls === 1) throw new Error("No model on this route answered.");
      return "Congrats! When do you start?";
    });
    const turns = await runBattery({
      ...layers,
      live: liveOn(port),
      modes: true,
      now: Date.now,
      concurrency: 1,
      only: (testCase) =>
        testCase.id === "celebrate-job" || testCase.id === "celebrate-series-a",
    });
    expect(turns.map(({ id, critical }) => [id, critical])).toEqual([
      ["celebrate-job", ["no_reply"]],
      ["celebrate-series-a", []],
    ]);
  });
});
