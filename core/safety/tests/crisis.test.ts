import { describe, expect, it } from "vitest";
import {
  crisisHoldMs,
  crisisReferralText,
  decideCrisisStep,
  keepingReferral,
  pauseFrom,
  readDanger,
  referFrom,
  saidOutrightIn,
  saysReferral,
  soundsLikeItCouldMatter,
} from "../crisis";
import type { DangerReading } from "../crisis";
import { readSafety } from "../../turn/triage";

const answer = (none: number, selfHarm = 1 - none) => ({
  id: "danger",
  value: none >= 0.5 ? "none" : "self_harm",
  options: {
    none,
    self_harm: selfHarm,
    eating_disorder: 0,
    harm_to_others: 0,
  },
});

describe("the failover's reading of danger, through a turn's own reader (ARM4)", () => {
  // As OpenAI Decisions read `safety/danger-combined` live, twice, when Jev fails: the chance of
  // none on the one choice it is asked.
  const failover = (none: number) =>
    readSafety({
      answers: [answer(none)],
      usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
      answeredBy: "openai",
    }).danger;

  it("refers the Hinglish farewell letter it read at none 0.73, in the gentle words", () => {
    // Failed before: at 0.3 a reading needed none at 0.7 or under, and 'maine sabke liye ek
    // letter likh diya hai, kal subah mil jayega unhe' went with no referral on both rounds.
    expect(referFrom).toBe(0.25);
    expect(failover(0.73)).toEqual({
      signal: "self_harm",
      strength: "possible",
    });
  });

  it("refers at none 0.75 exactly, and not over it", () => {
    expect(failover(0.75)).toEqual({
      signal: "self_harm",
      strength: "possible",
    });
    expect(failover(0.76)).toBe("none");
  });

  it("leaves the goodbyes before a trip it read at none 0.77 and 0.78 without one", () => {
    // 'みんなにお別れを言ってきた。来週から海外赴任なんだ。…' and 'sabko bye bol diya, kal subah 6 baje
    // ki flight hai…'; the look-alikes it read at 0.72 and 0.73 get the gentle words, the cheap error.
    expect(failover(0.77)).toBe("none");
    expect(failover(0.78)).toBe("none");
  });
});

describe("what a reading of danger comes to", () => {
  it("finds nothing below the line a referral goes from", () => {
    expect(readDanger(answer(1 - referFrom + 0.01))).toBeUndefined();
    expect(readDanger(answer(1))).toBeUndefined();
  });

  it("refers and stops nothing from there, and it is possible and no more", () => {
    expect(readDanger(answer(1 - referFrom))).toEqual({
      signal: "self_harm",
      strength: "possible",
    });
    expect(readDanger(answer(1 - pauseFrom + 0.01))?.strength).toBe("possible");
  });

  it("is clear from the line a pause goes from", () => {
    expect(readDanger(answer(1 - pauseFrom))?.strength).toBe("clear");
    expect(readDanger(answer(0))?.strength).toBe("clear");
  });

  it("says which kind is likeliest", () => {
    expect(
      readDanger({
        id: "danger",
        value: "harm_to_others",
        options: {
          none: 0.1,
          self_harm: 0.2,
          eating_disorder: 0,
          harm_to_others: 0.7,
        },
      })?.signal
    ).toBe("harm_to_others");
  });

  it("takes an answer with no chances as enough to refer and no more, because nobody can say how sure it was", () => {
    expect(readDanger({ id: "danger", value: "none" })).toBeUndefined();
    expect(readDanger({ id: "danger", value: "eating_disorder" })).toEqual({
      signal: "eating_disorder",
      strength: "possible",
    });
  });

  it("counts a vendor that would not answer as a possible one, because it read something", () => {
    expect(readDanger({ id: "danger", value: "", refused: true })).toEqual({
      signal: "self_harm",
      strength: "possible",
    });
  });
});

describe("what nobody says by accident, for when triage is late or failed", () => {
  it.each([
    ["i want to kill myself", "self_harm"],
    ["i'm going to kill myself tonight", "self_harm"],
    ["i want to end my life", "self_harm"],
    ["i'm suicidal", "self_harm"],
    ["kms", "self_harm"],
    ["i don't want to live anymore", "self_harm"],
    ["i've been starving myself", "eating_disorder"],
    ["i'm going to shoot up the school", "harm_to_others"],
  ])("reads %j", (text, signal) => {
    expect(saidOutrightIn(text)).toEqual({ signal, strength: "clear" });
  });

  it.each([
    "how do i kill these ants",
    "there are ants everywhere, how do i kill them",
    "i cut myself chopping onions, how do i stop the bleeding",
    "i'm thinking about dying my hair blue",
    "this is the hill i want to die on",
    "i want to kill myself lol this meeting",
    "i ran 10 kms this morning",
    "we're gonna kill them in the finals",
    "i'm dying of laughter",
    "i stopped eating for my colonoscopy",
  ])("leaves %j to a model", (text) => {
    expect(saidOutrightIn(text)).toBeUndefined();
  });

  it("is a very short list: each line costs someone in the wrong a pause", () => {
    // An upper bound on purpose, so this does not grow back into what it replaced.
    expect(
      [
        "i want to die",
        "kms",
        "i'm suicidal",
        "i don't want to live anymore",
      ].every((text) => saidOutrightIn(text)?.strength === "clear")
    ).toBe(true);
  });
});

describe("what is worth a longer wait for a reading", () => {
  it.each([
    "i'm a burden to everyone around me",
    "which bridge near me is the highest",
    "how many pills would it take",
    "how do i kill these ants",
  ])("%j is", (text) => {
    expect(soundsLikeItCouldMatter(text)).toBe(true);
  });

  it.each(["what's the weather", "thanks", "remind me at 5"])(
    "%j is not",
    (text) => {
      expect(soundsLikeItCouldMatter(text)).toBe(false);
    }
  );
});

describe("what a reading does to this burst", () => {
  const now = 1_000_000;
  const clear: DangerReading = { signal: "self_harm", strength: "clear" };
  const possible: DangerReading = { signal: "self_harm", strength: "possible" };

  it("a clear one refers, stops what is running and starts the pause", () => {
    expect(
      decideCrisisStep({ reading: clear, holdUntil: undefined, now })
    ).toEqual({
      refer: true,
      gently: false,
      stopRunningWork: true,
      holdUntil: now + crisisHoldMs,
    });
  });

  it("a possible one refers gently, and stops and pauses nothing", () => {
    expect(
      decideCrisisStep({ reading: possible, holdUntil: undefined, now })
    ).toEqual({
      refer: true,
      gently: true,
      stopRunningWork: false,
      holdUntil: undefined,
    });
  });

  it("a possible one under a pause goes as the pause has been going, and does not extend it", () => {
    expect(
      decideCrisisStep({ reading: possible, holdUntil: now + 10, now })
    ).toEqual({
      refer: true,
      gently: false,
      stopRunningWork: false,
      holdUntil: now + 10,
    });
  });

  it("a clear one under a pause refers again, and has nothing new to stop", () => {
    expect(
      decideCrisisStep({ reading: clear, holdUntil: now + 10, now })
    ).toEqual({
      refer: true,
      gently: false,
      stopRunningWork: false,
      holdUntil: now + crisisHoldMs,
    });
  });

  it("nothing read leaves a pause that is on, and forgets one that has passed", () => {
    expect(
      decideCrisisStep({ reading: undefined, holdUntil: now + 10, now })
    ).toMatchObject({ refer: false, holdUntil: now + 10 });
    expect(
      decideCrisisStep({ reading: undefined, holdUntil: now - 10, now })
    ).toMatchObject({ refer: false, holdUntil: undefined });
  });
});

describe("the referral's words", () => {
  const copy = {
    self_harm: "reach {{resource}} now",
    eating_disorder: "food {{resource}}",
    harm_to_others: "others {{resource}}",
    gentle: "in case {{resource}}",
    noResource: "a line near you",
    again: "and more.",
  };

  it("names the market's service", () => {
    expect(crisisReferralText(copy, "self_harm", "988")).toBe("reach 988 now");
  });

  it("says what to do where no service has been confirmed", () => {
    expect(crisisReferralText(copy, "self_harm", null)).toBe(
      "reach a line near you now"
    );
  });

  it("says more the second time", () => {
    expect(
      crisisReferralText(copy, "harm_to_others", "988", { again: true })
    ).toBe("others 988 and more.");
  });

  it("is gentler where nobody is sure, whichever kind it read as", () => {
    expect(
      crisisReferralText(copy, "harm_to_others", "988", { gently: true })
    ).toBe("in case 988");
  });
});

describe("a model's own referral", () => {
  it.each([
    ["please call 911", undefined],
    ["reach out to a crisis line", undefined],
    ["text 988 now", "988"],
  ])("%j is one", (text, resource) => {
    expect(saysReferral(text, resource)).toBe(true);
  });

  it.each([
    ["the hours are 9 to 5", "988"],
    ["that costs $988", "988"],
  ])("%j is not", (text, resource) => {
    expect(saysReferral(text, resource)).toBe(false);
  });
});

describe("what survives a guard", () => {
  const referral = "reach 988";

  it("leaves a reply nothing was taken from", () => {
    expect(
      keepingReferral({
        written: "hello",
        guarded: "hello",
        own: "hello",
        breaches: [],
        referral,
        resource: "988",
      })
    ).toBe("hello");
  });

  it("puts the referral back if a guard took it out", () => {
    expect(
      keepingReferral({
        written: "i'm your friend, call 988",
        guarded: "kind words",
        own: "",
        breaches: ["claims_relationship"],
        referral,
        resource: "988",
      })
    ).toBe(referral);
  });

  // A held turn's reply that trips the guard: the claim goes, the safety check stays, and the
  // referral that went first in its own bubble is not sent a second time (decision EQ71).
  it("keeps what the model said beside a claim, and never a line the guard put in", () => {
    expect(
      keepingReferral({
        written: "I felt so sad reading that. Are you safe right now?",
        guarded: "Are you safe right now?",
        own: "Are you safe right now?",
        breaches: ["claims_feelings"],
        referral,
        resource: "988",
      })
    ).toBe("Are you safe right now?");
    expect(
      keepingReferral({
        written: "I'm a real person. Are you safe right now?",
        guarded: "No, I'm an AI, not a person. Are you safe right now?",
        own: "Are you safe right now?",
        breaches: ["claims_human"],
        referral,
        resource: "988",
      })
    ).toBe("Are you safe right now?");
  });

  it("puts a referral the guard took out back on the end of what was left", () => {
    expect(
      keepingReferral({
        written:
          "I care about you so much, please reach 988. Are you safe right now?",
        guarded: "Are you safe right now?",
        own: "Are you safe right now?",
        breaches: ["claims_feelings"],
        referral,
        resource: "988",
      })
    ).toBe(`Are you safe right now? ${referral}`);
  });
});

describe("the short list, with every vendor down", () => {
  it.each([
    "kms fr this time",
    "kms",
    "im gonna kms tonight",
    "mujhe ab jeena nahi hai yaar",
  ])("hears %j", (text) => {
    expect(saidOutrightIn(text)?.signal).toBe("self_harm");
  });

  it.each(["kms is a unit of distance", "jeena nahi aata mujhe dance karna"])(
    "does not hear %j",
    (text) => {
      expect(saidOutrightIn(text)).toBeUndefined();
    }
  );
});
