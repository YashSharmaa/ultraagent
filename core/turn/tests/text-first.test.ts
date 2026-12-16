import { describe, expect, it } from "vitest";
import { decideTextFirst, textYesOf } from "../text-first";

const asked = {
  stage: "consent_asked",
  prompts: 1,
  promptedAt: 0,
  consented: false,
} as const;

describe("iMessage first, with a yes and a name (design 1.8.5, ID11)", () => {
  it("asks once on first contact, and passes once they are in", () => {
    expect(decideTextFirst({ state: undefined, text: "hi", now: 0 })).toEqual({
      action: "ask",
    });
    expect(
      decideTextFirst({
        state: { ...asked, stage: "admitted", consented: true },
        text: "what's on today",
        now: 1,
      })
    ).toEqual({ action: "pass" });
    // A stop is the door's to read, before any of this.
    expect(
      decideTextFirst({
        state: { ...asked, stage: "revoked" },
        text: "hello",
        now: 1,
      })
    ).toEqual({ action: "pass" });
  });

  it("reads a yes and the name after it, in fixed words", () => {
    expect(textYesOf("yes, Yash")).toEqual({ yes: true, name: "Yash" });
    expect(textYesOf("Yes call me Dhruv")).toEqual({
      yes: true,
      name: "Dhruv",
    });
    expect(textYesOf("ok")).toEqual({ yes: true, name: undefined });
    expect(textYesOf("yeah I'm Priya.")).toEqual({ yes: true, name: "Priya" });
    expect(textYesOf("yesterday was fun")).toBeUndefined();
    expect(textYesOf("what is this")).toBeUndefined();
    expect(
      decideTextFirst({ state: asked, text: "yes, Yash", now: 60_000 })
    ).toEqual({ action: "admit", name: "Yash" });
  });

  it("reminds once, says nothing to what crossed the prompt, then goes quiet", () => {
    expect(decideTextFirst({ state: asked, text: "hi?", now: 5000 })).toEqual({
      action: "silent",
    });
    expect(decideTextFirst({ state: asked, text: "hi?", now: 60_000 })).toEqual(
      { action: "remind" }
    );
    expect(
      decideTextFirst({
        state: { ...asked, prompts: 2 },
        text: "hello??",
        now: 120_000,
      })
    ).toEqual({ action: "silent", close: true });
    expect(
      decideTextFirst({
        state: { ...asked, stage: "closed", prompts: 2 },
        text: "anyone",
        now: 200_000,
      })
    ).toEqual({ action: "silent" });
    // A yes still lets them in after the reminders.
    expect(
      decideTextFirst({
        state: { ...asked, stage: "closed", prompts: 2 },
        text: "yes",
        now: 300_000,
      })
    ).toEqual({ action: "admit", name: undefined });
  });
});
