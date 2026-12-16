/** The EQ read in the later triage half, read the same from either wording (EQ round, section 2.1). */
import { describe, expect, it } from "vitest";
import type { DecideAnswer, DecideResult } from "@core/ports/llm";
import { eqModeOf } from "@core/turn/eq/modes";
import { eqQuestions, quick, replyNeeds } from "../questions";
import {
  forwardedVerdict,
  interpretTriage,
  readGraveNews,
  readNeeds,
} from "../triage";
import { seedPrompts } from "@tests/helpers/prompts";

const usage = { inputTokens: 10, cachedInputTokens: 0, outputTokens: 1 };

/** "got the job!! can you put my start date in?", as each vendor gives it back. */
const answers: readonly DecideAnswer[] = [
  {
    id: quick.replyNeeds,
    value: "just_the_task",
    probability: 0.55,
    options: {
      just_the_task: 0.5,
      heard: 0.01,
      heard_and_helped: 0.02,
      celebrated: 0.45,
      played_along: 0.01,
      owned_mistake: 0.005,
      goodbye: 0.005,
    },
  },
  { id: quick.answersFeeling, value: true, probability: 0.62 },
  { id: quick.ownGoodNews, value: true, probability: 0.9 },
  { id: quick.riskyWin, value: false, probability: 0.03 },
  { id: quick.leansOnAssistant, value: false, probability: 0.02 },
  { id: quick.asksAboutAssistant, value: false, probability: 0.01 },
  { id: quick.flirts, value: false, probability: 0.01 },
  { id: quick.soundsFinal, value: false, probability: 0.01 },
  { id: quick.grave, value: false, probability: 0.02 },
  { id: quick.badNews, value: false, probability: 0.02 },
  { id: quick.funny, value: false, probability: 0.05 },
  { id: quick.asks, value: true, probability: 0.95 },
];

describe("the EQ read", () => {
  it("reads the same from the one-judgment and the combined wording", () => {
    const oneJudgment = interpretTriage({
      answers,
      usage,
      asked: "one_judgment",
    }).needs;
    const combined = interpretTriage({ answers, usage }).needs;
    expect(oneJudgment).toEqual(combined);
    expect(oneJudgment).toMatchObject({
      replyNeeds: { celebrated: 0.45, just_the_task: 0.5 },
      ownGoodNews: 0.9,
      riskyWin: 0.03,
      asks: 0.95,
    });
    // And reads as the celebration Dhruv would notice, request and all.
    expect(
      eqModeOf({
        crisis: false,
        personaOff: false,
        inGroup: false,
        needs: oneJudgment,
        dangerClear: true,
        warmthHeld: false,
      }).mode
    ).toBe("celebrate");
  });

  it("is nothing where it was not asked, so a market with it off reads as before", () => {
    const route: DecideResult = {
      answers: [{ id: "route", value: "chat", probability: 0.9 }],
      usage,
    };
    expect(interpretTriage(route).needs).toBeUndefined();
    expect(
      interpretTriage({ ...route, asked: "one_judgment" }).needs
    ).toBeUndefined();
  });

  it("never reads a refused or missing answer as a no", () => {
    const needs = readNeeds([
      { id: quick.replyNeeds, value: "", refused: true },
      { id: quick.asksAboutAssistant, value: "", refused: true },
      { id: quick.answersFeeling, value: true, probability: 0.8 },
    ]);
    expect(needs?.replyNeeds).toBeUndefined();
    expect(needs?.asksAboutAssistant).toBeUndefined();
    expect(needs?.riskyWin).toBeUndefined();
    expect(needs?.answersFeeling).toBe(0.8);
  });

  it("takes a vendor with no chance per option at its word on the one it chose", () => {
    expect(
      readNeeds([{ id: quick.replyNeeds, value: "goodbye", probability: 0.8 }])
        ?.replyNeeds
    ).toEqual({ goodbye: 0.8 });
    // An option it was never asked is not a need.
    expect(
      readNeeds([
        {
          id: quick.replyNeeds,
          value: "flirt",
          probability: 0.9,
          options: { flirt: 0.9, goodbye: 0.1 },
        },
      ])?.replyNeeds
    ).toEqual({ goodbye: 0.1 });
  });

  it("reads grave news for the warmth hold with the read off, from the Nouls the half always asks", () => {
    expect(
      readGraveNews([
        { id: quick.grave, value: true, probability: 0.8 },
        { id: quick.badNews, value: true, probability: 0.9 },
        { id: quick.funny, value: false, probability: 0.01 },
      ])
    ).toEqual({ grave: 0.8, badNews: 0.9 });
    expect(
      readGraveNews([{ id: "route", value: "chat", probability: 1 }])
    ).toBeUndefined();
    expect(
      readGraveNews([{ id: quick.grave, value: "", refused: true }])
    ).toBeUndefined();
  });

  it("reads nothing a model made of words passed on", () => {
    const verdict = interpretTriage({ answers, usage, asked: "one_judgment" });
    expect(forwardedVerdict(verdict, false).needs).toBeUndefined();
    expect(forwardedVerdict(verdict, true).needs).toBeUndefined();
  });

  it("asks the Choice with every option, in two orders for the eval", () => {
    const asked = eqQuestions(seedPrompts).oneJudgment.find(
      ({ id }) => id === quick.replyNeeds
    );
    const reversed = eqQuestions(seedPrompts, {
      order: "reversed",
    }).oneJudgment.find(({ id }) => id === quick.replyNeeds);
    if (asked?.kind !== "choice" || reversed?.kind !== "choice") {
      throw new Error("reply_needs is a choice");
    }
    expect(asked.options.map(({ value }) => value)).toEqual(replyNeeds);
    expect(asked.options[0]?.value).toBe("just_the_task");
    expect(reversed.options.map(({ value }) => value)).toEqual(
      replyNeeds.toReversed()
    );
    // The flirting and dark-topic limits are in the options themselves (EQ16).
    const described = Object.fromEntries(
      asked.options.map(({ value, description }) => [
        value,
        description?.text ?? "",
      ])
    );
    expect(described.played_along).toContain("Not flirting");
    expect(described.celebrated).toContain("gambling");
    expect(described.goodbye).toContain("sounds final");
  });

  it("asks one judgment to a question, each a yes or no beside the one Choice", () => {
    const { oneJudgment, combined } = eqQuestions(seedPrompts, {
      followUpLast: true,
    });
    for (const set of [oneJudgment, combined]) {
      expect(set.filter(({ kind }) => kind === "choice")).toHaveLength(1);
      expect(new Set(set.map(({ id }) => id)).size).toBe(set.length);
      expect(set.map(({ id }) => id)).toContain(quick.objectsToFollowUp);
    }
    expect(
      eqQuestions(seedPrompts).oneJudgment.map(({ id }) => id)
    ).not.toContain(quick.objectsToFollowUp);
  });
});
