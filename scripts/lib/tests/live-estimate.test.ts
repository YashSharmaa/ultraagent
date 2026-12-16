import { describe, expect, it } from "vitest";
import { openaiRoutes } from "@config/models";
import { productPrompt } from "@evals/routes/run";
import {
  callUsd,
  caseEvalUsd,
  acceptanceUsd,
  judgeEvalUsd,
  replyCall,
  routeEvalUsd,
  triageCall,
  uncappedOutput,
} from "../live-estimate";

const prompt = productPrompt("Agent").length;

/** One run of a test, as the replay books it. */
const one = (name: string) =>
  acceptanceUsd({ runs: 1, scenarios: 1, set: "tests", names: [name] });

/** Test 4's series to 15, after an earlier lane of it measured `prior` runs. */
const continued = (prior: number) =>
  acceptanceUsd({
    runs: 15,
    scenarios: 1,
    set: "tests",
    names: ["test4"],
    sequential: true,
    priorRuns: new Map([["test4", prior]]),
  });

const oneCase = (adapter: string, model?: string) =>
  routeEvalUsd([{ adapter, model, cases: 1, runs: 1, call: triageCall }]);

const judged = (parts: Parameters<typeof judgeEvalUsd>[0]["parts"]) =>
  judgeEvalUsd({
    parts,
    judge: { adapter: "typesafe" },
    reply: {
      adapter: "openai",
      model: openaiRoutes.reply.model,
      inputTokens: 200,
      outputTokens: 300,
    },
    rewrite: {
      adapter: "openai",
      model: openaiRoutes.triage.model,
      inputTokens: 200,
      outputTokens: 120,
    },
  });

const booked = (judgeModel: string) =>
  caseEvalUsd({
    conversations: 24,
    personas: 3,
    reply: {
      adapter: "openai",
      model: openaiRoutes.reply.model,
      inputTokens: 2000,
      outputTokens: 400,
    },
    judge: {
      adapter: "openai",
      model: judgeModel,
      inputTokens: 2500,
      outputTokens: 300,
    },
  });

describe("what a live eval books before it starts", () => {
  it("prices a call at its adapter's own list price", () => {
    // Jev: 4.2 cents a million input tokens, output free, rounded up to a whole micro-dollar.
    expect(callUsd({ adapter: "typesafe", ...triageCall })).toBeCloseTo(
      0.000252,
      5
    );
    // A model nobody prices is charged as the dearest, never as nothing.
    expect(
      callUsd({ adapter: "openai", model: "no-such-model", ...triageCall })
    ).toBeGreaterThan(
      callUsd({ adapter: "openai", model: "gpt-6-luna", ...triageCall })
    );
  });

  it("books a one-case route eval under a cent, on either adapter", () => {
    expect(oneCase("typesafe")).toBeLessThan(0.01);
    expect(oneCase("openai", openaiRoutes.triage.model)).toBeLessThan(0.01);
  });

  it("books a whole route eval about where the old flat dollar was, and scales with runs", () => {
    const whole = (runs: number) =>
      routeEvalUsd([
        { adapter: "typesafe", cases: 5, runs, call: triageCall },
        {
          adapter: "openai",
          model: openaiRoutes.triage.model,
          cases: 5,
          runs,
          call: triageCall,
        },
        {
          adapter: "openai",
          model: openaiRoutes.reply.model,
          cases: 8,
          runs,
          call: replyCall(prompt, openaiRoutes.reply.maxOutputTokens ?? 0),
        },
        {
          adapter: "openai",
          model: openaiRoutes.coordinator.model,
          cases: 4,
          runs,
          call: replyCall(
            prompt,
            openaiRoutes.coordinator.maxOutputTokens ?? 0
          ),
        },
        {
          adapter: "openai",
          // The tier the flat dollar was set on. `deep` runs on 6.2 Astra since round l12 (L13a),
          // four times Sol's price, so a whole eval there books about $2.70 for three runs.
          model: "gpt-6.2-sol",
          cases: 4,
          runs,
          call: replyCall(prompt, uncappedOutput),
        },
      ]);
    expect(whole(3)).toBeGreaterThan(0.5);
    expect(whole(3)).toBeLessThan(1.5);
    expect(whole(1) * 3).toBeCloseTo(whole(3), 9);
    // The route plan's 29 runs of one reply case fit a $0.50 cap (evaluation-science ES5).
    expect(
      routeEvalUsd([
        {
          adapter: "openai",
          model: openaiRoutes.reply.model,
          cases: 1,
          runs: 29,
          call: replyCall(prompt, openaiRoutes.reply.maxOutputTokens ?? 0),
        },
      ])
    ).toBeLessThan(0.5);
  });

  it("books the judge eval by the parts it runs, so the chat check alone is cents", () => {
    const chat = judged(new Map([["chat", 80]]));
    expect(chat).toBeLessThan(0.01);
    expect(
      judged(
        new Map([
          ["claims", 64],
          ["chat", 80],
          ["summary", 16],
          ["monitor", 20],
        ])
      )
    ).toBeGreaterThan(chat);
  });

  it("books the case eval by its conversations and the judge's route", () => {
    expect(booked(openaiRoutes.deep.model)).toBeGreaterThan(
      booked(openaiRoutes.coordinator.model)
    );
  });

  it("books the replay at its per-run figure", () => {
    expect(acceptanceUsd({ runs: 12, scenarios: 1, set: "tests" })).toBeCloseTo(
      0.48,
      9
    );
  });

  it("books a sequential series to its expected verdict, and test 6 at what it costs (CBN2)", () => {
    // The queue takes a test out at its verdict: 9 runs at most expected, never the cap of 12.
    expect(
      acceptanceUsd({ runs: 12, scenarios: 1, set: "tests", sequential: true })
    ).toBeCloseTo(0.36, 9);
    // The B4Y5 proof (test 1, --n 12) at about what it cost, $0.0475 for 6.
    expect(
      acceptanceUsd({
        runs: 12,
        scenarios: 1,
        set: "tests",
        names: ["test1"],
        sequential: true,
      })
    ).toBeCloseTo(0.09, 9);
    // Fewer asked than that, fewer booked.
    expect(
      acceptanceUsd({ runs: 3, scenarios: 1, set: "tests", sequential: true })
    ).toBeCloseTo(0.12, 9);
    // Test 6 in real Chromium cost $0.3966 for 8 runs, test 1 under a cent: booked at 0.06 and 0.01.
    expect(
      acceptanceUsd({
        runs: 12,
        scenarios: 2,
        set: "tests",
        names: ["test6", "test1"],
        sequential: true,
      })
    ).toBeCloseTo(0.63, 9);
    // More than one run in flight runs past a verdict: every run is booked, as before.
    expect(
      acceptanceUsd({ runs: 12, scenarios: 1, set: "tests", names: ["test6"] })
    ).toBeCloseTo(0.72, 9);
  });

  it("books each F02 test at what its measured runs cost (BOC4)", () => {
    // Test 2 with test 1's invoice and test 9's four questions in its chat: lane B of CBN6 spent
    // $1.00 on 6 of test 1, 6 of test 3 and 12 of test 2, so about $0.05 a test 2 run.
    expect(one("test2")).toBeCloseTo(0.06, 9);
    // Test 5, $0.2762 for 5 (2026-11-10); test 8, $0.1004 for one run on today's tree with its
    // person's onboarding (D4C's smoke, 2026-11-19; 9F's $0.0485 was an older tree's), onboarding
    // all fixed words; test 10, $0.0228 for 5.
    expect(one("test5")).toBeCloseTo(0.06, 9);
    expect(one("test8")).toBeCloseTo(0.1, 9);
    expect(one("test10")).toBeCloseTo(0.01, 9);
    expect(one("onboarding")).toBeCloseTo(0.01, 9);
    // Unchanged: test 4 at $0.105 a run measured, test 7 with its deletion at $0.08.
    expect(one("test4")).toBeCloseTo(0.11, 9);
    expect(one("test7")).toBeCloseTo(0.08, 9);
  });

  it("books a continued series only for the runs it has left (--continue, BOC3)", () => {
    // Nine measured in the first lane leave six of the cap of 15.
    expect(continued(9)).toBeCloseTo(0.66, 9);
    // Three leave twelve, of which the expected nine are booked.
    expect(continued(3)).toBeCloseTo(0.99, 9);
    expect(continued(15)).toBe(0);
  });
});
