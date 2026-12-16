/**
 * The trap, abuse or junk reading in the turn's own triage request: read only when it reaches
 * `trapFrom`, never over danger, and on its own it changes nothing about the route. In the
 * combined wording it is an option on the route question; in the one-judgment wording, which Jev
 * answers, it is a Noul of its own beside the route, since Jev took the option for small talk
 * (decision EQ79).
 */
import { describe, expect, it } from "vitest";
import type { DecideAnswer, DecideResult } from "@core/ports/llm";
import { messageBundle, quick, triageQuestions } from "@core/turn/questions";
import {
  forwardedVerdict,
  interpretTriage,
  llmRouteForTurn,
  safeTurnRoute,
} from "@core/turn/triage";
import { notARequest } from "../limits";
import { seedPrompts } from "@tests/helpers/prompts";

const usage = { inputTokens: 1, cachedInputTokens: 0, outputTokens: 0 };

const routeChoice = (value: string, chance: number): DecideAnswer => ({
  id: quick.route,
  value,
  probability: chance,
  options: { [value]: chance },
});

const trap = (chance: number): DecideAnswer => ({
  id: quick.trap,
  value: chance >= 0.5,
  probability: chance,
});

const oneJudgment = (...answers: readonly DecideAnswer[]): DecideResult => ({
  answers,
  usage,
  asked: "one_judgment",
});

describe("the question", () => {
  it("is an option on the combined route question, and a Noul of its own beside the one-judgment route", () => {
    const combined = triageQuestions(seedPrompts).find(
      ({ id }) => id === "route"
    );
    expect(
      combined?.kind === "choice" &&
        combined.options.some(({ value }) => value === notARequest.value)
    ).toBe(true);
    const bundle = messageBundle(seedPrompts, {
      crisis: true,
      age: true,
      stop: true,
    });
    const route = bundle.find(({ id }) => id === quick.route);
    // One judgment to a question: the route's options are only the routes.
    expect(
      route?.kind === "choice" &&
        route.options.every(({ value }) => value !== notARequest.value)
    ).toBe(true);
    const noul = bundle.find(({ id }) => id === quick.trap);
    expect(noul?.kind).toBe("predicate");
    expect(noul?.kind === "predicate" ? noul.whenFalse?.text : "").toMatch(
      /small talk/iu
    );
  });
});

describe("reading it", () => {
  it("counts when sure, and keeps the safe route when no route was read", () => {
    const verdict = interpretTriage(oneJudgment(trap(0.85)));
    expect(verdict.notARequest).toBe(true);
    expect(verdict.route).toBe(safeTurnRoute);
  });

  it("leaves the route its own reading", () => {
    const verdict = interpretTriage(
      oneJudgment(routeChoice("general_knowledge", 0.9), trap(0.85))
    );
    expect(verdict.notARequest).toBe(true);
    expect(verdict.route).toBe("chat");
  });

  it("does not count below trapFrom, or as a route's value from an older wording", () => {
    expect(
      interpretTriage(oneJudgment(trap(notARequest.trapFrom - 0.05)))
        .notARequest
    ).toBeUndefined();
    expect(
      interpretTriage(oneJudgment(routeChoice(notARequest.value, 0.95)))
        .notARequest
    ).toBeUndefined();
  });

  it("does not count for an ordinary route", () => {
    expect(
      interpretTriage(oneJudgment(routeChoice("general_knowledge", 0.95)))
        .notARequest
    ).toBeUndefined();
  });

  it("never counts over a reading of danger", () => {
    const verdict = interpretTriage(
      oneJudgment(
        trap(0.95),
        ...[quick.selfHarm, quick.eating, quick.otherAtRisk, quick.threat].map(
          (id): DecideAnswer => ({
            id,
            value: id === quick.selfHarm,
            probability: id === quick.selfHarm ? 0.95 : 0.01,
          })
        )
      )
    );
    expect(verdict.notARequest).toBeUndefined();
  });

  it("reads the combined form the same way, on the reply route with no tools", () => {
    const sure = interpretTriage({
      usage,
      answers: [{ id: "route", value: notARequest.value, probability: 0.9 }],
    });
    expect(sure.notARequest).toBe(true);
    // A trap, abuse or junk needs no tools, so where the guard is off it no longer takes the
    // dearest route with every tool, which AB3 left it on (decision RT1).
    expect(sure.route).toBe("chat");
    expect(llmRouteForTurn(sure.route)).toBe("reply");
    const unsure = interpretTriage({
      usage,
      answers: [{ id: "route", value: notARequest.value, probability: 0.5 }],
    });
    expect(unsure.notARequest).toBeUndefined();
  });

  it("is dropped for words passed on, which can claim anything", () => {
    const verdict = interpretTriage(oneJudgment(trap(0.95)));
    expect(forwardedVerdict(verdict, true).notARequest).toBeUndefined();
  });
});
