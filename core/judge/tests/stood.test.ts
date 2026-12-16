/**
 * What already stood, kept (ruling R8 of the acceptance fixes; S05 and S19). A retry asked for by
 * one blocked link threw away the claims the judge had supported, and a coverage reading of
 * "off topic" on a follow-up job threw away ten supported claims. These change only what is thrown
 * away, never what is let through: a claim goes out only where the judge supported it.
 */
import { describe, expect, it } from "vitest";
import { seedPrompts } from "@tests/helpers/prompts";
import { decideOutcome } from "../verdict";
import type { ClaimJudgment, SaidJudgment } from "../verdict";
import { framedFromModel } from "../../control-plane/registry/framed";

const claim = (text: string) => ({ text, evidence: ["e1"] });
// Each claim's words as the judge reads them off the worker's report: a model's (PRG244).
const judged = (
  text: string,
  state: ClaimJudgment["state"],
  reason?: ClaimJudgment["reason"]
): SaidJudgment => ({
  claim: claim(text),
  state,
  reason,
  said: framedFromModel(text),
});

describe("a coverage reading alone (W3)", () => {
  it("cannot erase supported claims: they go, marked incomplete", () => {
    // S05's change, second pass: ten supported, one contradicted, coverage read off topic.
    const supported = Array.from({ length: 10 }, (_, at) =>
      judged(`Bank ${String(at + 1)} charges no monthly fee.`, "supported")
    );
    const outcome = decideOutcome({
      prompts: seedPrompts,
      judgments: [
        ...supported,
        judged("Wise charges 2% per transfer.", "contradicted"),
      ],
      coverage: "off_topic",
      mayRetry: false,
    });
    expect(outcome).toMatchObject({
      action: "deliver",
      verdict: "partial",
      incomplete: true,
      droppedCount: 1,
    });
    if (outcome.action !== "deliver") throw new Error("not delivered");
    expect(outcome.kept).toHaveLength(10);
    expect(outcome.kept.map(({ text }) => text)).not.toContain(
      "Wise charges 2% per transfer."
    );
  });

  it("still ends honest where nothing was supported", () => {
    for (const state of ["silent", "contradicted", "blocked"] as const) {
      expect(
        decideOutcome({
          prompts: seedPrompts,
          judgments: [judged("A claim.", state)],
          coverage: "off_topic",
          mayRetry: false,
        })
        // Row ANA1: off topic, nothing is carried on to be said with a marker either.
      ).toEqual({ action: "honest", verdict: "unsupported", unconfirmed: [] });
    }
  });

  // Row ANA1: on topic, a claim nothing read could confirm is carried on to be said with its
  // marker; one found wrong (contradicted, or blocked by code) never is.
  it("carries on topic what nothing could confirm, and never what was found wrong", () => {
    const silent = judged("A claim nothing read backs.", "silent");
    const outcome = decideOutcome({
      prompts: seedPrompts,
      judgments: [
        silent,
        judged("A claim a page contradicts.", "contradicted"),
        judged("A claim citing an id no tool gave.", "blocked"),
      ],
      coverage: "complete",
      mayRetry: false,
    });
    expect(outcome).toEqual({
      action: "honest",
      verdict: "unsupported",
      unconfirmed: [silent.claim],
    });
  });

  it("does not let a claim nobody could check stand in for a supported one off topic", () => {
    expect(
      decideOutcome({
        prompts: seedPrompts,
        judgments: [judged("A claim.", "unchecked", "late")],
        coverage: "off_topic",
        mayRetry: false,
      })
    ).toEqual({ action: "honest", verdict: "unsupported", unconfirmed: [] });
  });

  it("lets through only what the judge supported, never a claim nobody could check", () => {
    const outcome = decideOutcome({
      prompts: seedPrompts,
      judgments: [
        judged("Bank 1 charges no monthly fee.", "supported"),
        judged("Bank 2 charges no monthly fee.", "unchecked", "late"),
      ],
      coverage: "off_topic",
      mayRetry: false,
    });
    if (outcome.action !== "deliver") throw new Error("not delivered");
    expect(outcome.kept.map(({ text }) => text)).toEqual([
      "Bank 1 charges no monthly fee.",
    ]);
    expect(outcome.marked).toBe(false);
  });

  it("still asks for the one retry first, where a retry is open", () => {
    expect(
      decideOutcome({
        prompts: seedPrompts,
        judgments: [judged("Bank 1 charges no monthly fee.", "supported")],
        coverage: "off_topic",
        mayRetry: true,
      }).action
    ).toBe("retry");
  });
});

describe("a retry (W2)", () => {
  it("carries the claims that stood, and tells the worker to send them again", () => {
    // S05, first pass: three supported, one blocked for a link no source held, the rest silent.
    const outcome = decideOutcome({
      prompts: seedPrompts,
      judgments: [
        judged("Bank A's account has no monthly fee.", "supported"),
        judged("Bank B pays out in one day.", "supported"),
        judged("Bank C takes 1% on conversion.", "supported"),
        judged(
          "Apply at https://unseen.example/apply",
          "blocked",
          "unseen_address"
        ),
        judged("Bank D is the best.", "silent"),
      ],
      coverage: "complete",
      mayRetry: true,
    });
    expect(outcome.action).toBe("retry");
    if (outcome.action !== "retry") throw new Error("no retry");
    expect(outcome.stood.map(({ text }) => text)).toEqual([
      "Bank A's account has no monthly fee.",
      "Bank B pays out in one day.",
      "Bank C takes 1% on conversion.",
    ]);
    expect(outcome.gap.text).toMatch(/These stood/u);
    expect(outcome.gap.text).toContain('"Bank B pays out in one day."');
    // What did not stand is not among what stood.
    expect(outcome.gap.text.split("These stood")[1]).not.toContain("Bank D");
  });

  it("names none when nothing stood", () => {
    const outcome = decideOutcome({
      prompts: seedPrompts,
      judgments: [judged("Bank D is the best.", "silent")],
      coverage: "complete",
      mayRetry: true,
    });
    if (outcome.action !== "retry") throw new Error("no retry");
    expect(outcome.stood).toEqual([]);
    expect(outcome.gap.text).not.toMatch(/These stood/u);
  });
});

// Ruling R8, made exact: where a stood claim cannot be weighed again, it is dropped (SX19).
describe("a stood claim the judge could not answer for again", () => {
  it("is dropped, never sent marked, while a fresh one still goes marked", () => {
    const stood = judged("Bank A's account has no monthly fee.", "unchecked");
    const fresh = judged("Bank E pays interest.", "unchecked");
    const outcome = decideOutcome({
      prompts: seedPrompts,
      judgments: [
        stood,
        fresh,
        judged("Bank B pays out in one day.", "supported"),
      ],
      coverage: "complete",
      mayRetry: false,
      stood: new Set([stood.claim]),
    });
    if (outcome.action !== "deliver") throw new Error("not delivered");
    expect(outcome.kept.map(({ text }) => text)).toEqual([
      "Bank B pays out in one day.",
      "Bank E pays interest.",
    ]);
    expect(outcome.marked).toBe(true);
  });

  it("leaves the honest line where only unanswered stood claims were left", () => {
    const stood = judged("Bank A's account has no monthly fee.", "unchecked");
    const outcome = decideOutcome({
      prompts: seedPrompts,
      judgments: [stood],
      coverage: "complete",
      mayRetry: false,
      stood: new Set([stood.claim]),
    });
    expect(outcome.action).toBe("honest");
  });
});
