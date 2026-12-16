/**
 * Triage's fifth part's eval (decision SXS2-S2-15) on a port that answers as told, so a check that
 * cannot fail is caught here and not on a live run: a reading right every time passes; one that
 * says the weather for everything, one that never clears its bar, and one nobody answers each
 * fail; and what it asks is the part production asks, outside the route eval's label.
 */
import { describe, expect, it } from "vitest";
import type { DecideAnswer, DecideRequest, LlmPort } from "@core/ports/llm";
import { quick } from "@core/turn/questions";
import {
  evaluateFifthPart,
  fifthPartCases,
  fifthPartMarkdown,
} from "../fifth-part";
import type { FifthPartCase } from "../fifth-part";

const usage = { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 };

/** Which case a request is about, by the one message it carries. */
function caseOf(request: DecideRequest) {
  const words = JSON.stringify(request.input);
  return fifthPartCases.find(({ message }) =>
    words.includes(JSON.stringify(message).slice(1, -1))
  );
}

/** A port that answers the part in the combined wording, with the chances a case is given. */
function portOf(
  answer: (testCase: FifthPartCase | undefined) => {
    readonly weather: number;
    readonly lookup: number;
    readonly demo: number;
  }
): LlmPort {
  return {
    decide: (request) => {
      const chances = answer(caseOf(request));
      const answers: DecideAnswer[] = [
        {
          id: "first_read",
          value:
            chances.weather >= chances.lookup ? "weather" : "public_lookup",
          options: {
            weather: chances.weather,
            public_lookup: chances.lookup,
            none: Math.max(0, 1 - chances.weather - chances.lookup),
          },
        },
        {
          id: quick.demo,
          value: chances.demo >= 0.5,
          probability: chances.demo,
        },
      ];
      return Promise.resolve({ usage, answers });
    },
    complete: () => Promise.reject(new Error("Not asked here.")),
    runtimeModel: () => Promise.reject(new Error("Not asked here.")),
  };
}

const run = (llm: LlmPort) =>
  evaluateFifthPart({
    llm,
    market: "dev",
    productName: "Made-up product",
    runs: 2,
    now: Date.now,
  });

describe("triage's fifth part's eval", () => {
  it("passes a reading right every time, and asks the part production asks", async () => {
    const asked: string[][] = [];
    const oracle = portOf((testCase) => ({
      weather: testCase?.read === "weather" ? 0.92 : 0.02,
      lookup: testCase?.read === "public_lookup" ? 0.91 : 0.02,
      demo: testCase?.demo === true ? 0.9 : 0.05,
    }));
    const report = await run({
      ...oracle,
      decide: (request, ctl) => {
        asked.push(request.questions.map(({ id }) => id));
        return oracle.decide(request, ctl);
      },
    });
    expect(report.verdict).toBe("pass");
    expect(report.kinds.weather).toEqual({
      said: 12,
      right: 12,
      wanted: 12,
      found: 12,
    });
    expect(report.demo.right).toBe(report.demo.said);
    expect(report.failed).toBe(0);
    expect(new Set(asked.map((ids) => ids.join(",")))).toEqual(
      new Set([`first_read,${quick.demo}`])
    );
    expect(fifthPartMarkdown(report)).toContain("read first: weather");
  });

  it("fails a reading that says the weather for everything, or a demo for every ask", async () => {
    const always = await run(
      portOf(() => ({ weather: 0.95, lookup: 0.01, demo: 0.9 }))
    );
    expect(always.verdict).toBe("fail");
    expect(always.kinds.weather?.said).toBe(always.runs);
  });

  it("fails a reading that never clears its bar where it was wanted, and one nobody answered", async () => {
    const timid = await run(
      portOf((testCase) => ({
        weather: testCase?.read === "weather" ? 0.6 : 0.01,
        lookup: testCase?.read === "public_lookup" ? 0.75 : 0.01,
        demo: testCase?.demo === true ? 0.65 : 0.01,
      }))
    );
    expect(timid.verdict).toBe("fail");
    const down: LlmPort = {
      decide: () => Promise.reject(new Error("The vendor is down.")),
      complete: () => Promise.reject(new Error("Not asked here.")),
      runtimeModel: () => Promise.reject(new Error("Not asked here.")),
    };
    const unanswered = await run(down);
    expect(unanswered.verdict).toBe("fail");
    expect(unanswered.failed).toBe(unanswered.runs);
  });
});
