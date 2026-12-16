import { describe, expect, it } from "vitest";
import {
  decideWithdrawal,
  consentOptionId,
  decideOnboarding,
  isStopRequest,
  onboardingSignal,
  proofTagOf,
  provedConsentOptionId,
  provedConsentTagOf,
  withdrawalSignal,
} from "../onboarding";
import type {
  OnboardingSignal,
  OnboardingStage,
  OnboardingState,
} from "../onboarding";

const now = Date.parse("2026-11-10T12:00:00Z");
const longAgo = now - 60_000;

function state(
  stage: OnboardingStage,
  overrides: Partial<OnboardingState> = {}
): OnboardingState {
  return {
    stage,
    prompts: 1,
    promptedAt: longAgo,
    consented: false,
    ...overrides,
  };
}

function step(
  current: OnboardingState | undefined,
  signal: OnboardingSignal,
  hasIdentity = false
) {
  return decideOnboarding({ state: current, signal, hasIdentity, now });
}

describe("first contact", () => {
  it.each(["start", "other", "help", "wrong_contact"] as const)(
    "%s gets the disclosure and the consent tap",
    (signal) => {
      expect(step(undefined, signal)).toEqual({
        action: "ask_consent",
        move: { stage: "consent_asked", prompts: 1 },
      });
    }
  );

  it("does not use a number that arrives before they said yes", () => {
    expect(step(undefined, "evidence").action).toBe("ask_consent");
    expect(step(state("consent_asked"), "evidence").action).toBe(
      "remind_consent"
    );
  });

  it("has nothing to stop yet, and says nothing about it", () => {
    expect(step(undefined, "stop")).toEqual({ action: "silent" });
  });

  it("fails closed for someone with an identity and no record of consent", () => {
    expect(step(undefined, "other", true).action).toBe("ask_consent");
  });
});

describe("waiting for consent", () => {
  it("moves on to asking for a number once they tap", () => {
    expect(step(state("consent_asked"), "consent")).toEqual({
      action: "ask_contact",
      move: { stage: "contact_asked", prompts: 1, consent: "give" },
    });
  });

  it("reminds once, then declines, and never asks a third time", () => {
    const first = step(state("consent_asked", { prompts: 1 }), "other");
    expect(first).toEqual({
      action: "remind_consent",
      move: { stage: "consent_asked", prompts: 2 },
    });
    const second = step(state("consent_asked", { prompts: 2 }), "other");
    expect(second).toEqual({
      action: "refuse",
      move: { stage: "closed", prompts: 2 },
    });
    expect(step(state("closed", { prompts: 2 }), "other")).toEqual({
      action: "silent",
    });
  });

  it("does not count what crossed the prompt on the wire as a refusal", () => {
    const justAsked = state("consent_asked", { promptedAt: now - 2000 });
    expect(step(justAsked, "other")).toEqual({ action: "silent" });
  });

  it("starts over on /start, which is a request and not a refusal", () => {
    expect(
      step(state("consent_asked", { prompts: 2 }), "start").move?.prompts
    ).toBe(1);
  });

  it("lets them stop", () => {
    expect(step(state("consent_asked"), "stop")).toMatchObject({
      action: "stop",
      move: { stage: "revoked", consent: "revoke" },
    });
  });

  it("answers /help without spending their prompts", () => {
    expect(step(state("consent_asked", { prompts: 2 }), "help")).toEqual({
      action: "help",
    });
  });
});

describe("waiting for a number", () => {
  const asked = state("contact_asked", { consented: true });

  it("sends a proven number to the market gate", () => {
    expect(step(asked, "evidence")).toEqual({ action: "admit" });
  });

  it("reminds once, then declines", () => {
    expect(step(asked, "other").action).toBe("remind_contact");
    expect(step({ ...asked, prompts: 2 }, "other")).toEqual({
      action: "refuse",
      move: { stage: "closed", prompts: 2 },
    });
  });

  it("counts someone else's card at once, because it cannot have crossed the prompt", () => {
    const justAsked = { ...asked, promptedAt: now - 2000 };
    expect(step(justAsked, "wrong_contact").action).toBe("remind_contact");
    expect(step(justAsked, "other")).toEqual({ action: "silent" });
  });

  it("takes a second tap on the consent button as nothing", () => {
    expect(step(asked, "consent")).toEqual({ action: "silent" });
  });

  it("gives nothing away to a language code or any other message", () => {
    expect(step(asked, "other").action).not.toBe("pass");
    expect(step(asked, "other").action).not.toBe("admit");
  });
});

describe("told no", () => {
  const closed = state("closed", { prompts: 2, consented: true });

  it("stays silent, whatever they write", () => {
    expect(step(closed, "other")).toEqual({ action: "silent" });
    expect(step(closed, "wrong_contact")).toEqual({ action: "silent" });
  });

  it("still takes what was asked for, because now there is evidence", () => {
    expect(step(closed, "evidence")).toEqual({ action: "admit" });
    expect(step({ ...closed, consented: false }, "consent").action).toBe(
      "ask_contact"
    );
  });

  it("does not use a number from someone who never said yes", () => {
    expect(step({ ...closed, consented: false }, "evidence").action).toBe(
      "ask_consent"
    );
  });

  it("restarts on /start, at the step they had reached", () => {
    expect(step(closed, "start").action).toBe("ask_contact");
    expect(step({ ...closed, consented: false }, "start").action).toBe(
      "ask_consent"
    );
  });

  it("records a stop without saying anything more", () => {
    expect(step(closed, "stop")).toMatchObject({
      action: "silent",
      move: { stage: "revoked" },
    });
  });
});

describe("in", () => {
  const admitted = state("admitted", { prompts: 0, consented: true });

  it("lets a message through to a turn", () => {
    expect(step(admitted, "other", true)).toEqual({ action: "pass" });
  });

  it("lets someone else's contact through, because now it is just a contact", () => {
    expect(step(admitted, "wrong_contact", true)).toEqual({ action: "pass" });
  });

  it("stops at once on a stop", () => {
    expect(step(admitted, "stop", true)).toEqual({
      action: "stop",
      move: { stage: "revoked", prompts: 0, consent: "revoke" },
    });
  });

  it("does not spend a model on /start or /help", () => {
    expect(step(admitted, "start", true).action).toBe("welcome_back");
    expect(step(admitted, "help", true).action).toBe("help");
  });

  it("ignores a button still on their screen", () => {
    expect(step(admitted, "consent", true)).toEqual({ action: "silent" });
    expect(step(admitted, "evidence", true)).toEqual({ action: "silent" });
  });

  it("starts again if the person behind the row was erased", () => {
    expect(step(admitted, "other", false).action).toBe("ask_consent");
  });
});

describe("stopped", () => {
  const revoked = state("revoked", { prompts: 0 });

  it("is silent, and passes nothing to a model", () => {
    for (const signal of [
      "other",
      "stop",
      "evidence",
      "wrong_contact",
    ] as const) {
      expect(step(revoked, signal, true)).toEqual({ action: "silent" });
    }
  });

  it("comes back only by asking: /start needs a fresh tap", () => {
    expect(step(revoked, "start", true).action).toBe("ask_consent");
  });

  it("a fresh tap gives consent again, and needs no second number for someone known", () => {
    expect(step(revoked, "consent", true)).toEqual({
      action: "welcome_back",
      move: { stage: "admitted", prompts: 0, consent: "give" },
    });
    expect(step(revoked, "consent", false).action).toBe("ask_contact");
  });
});

describe("a natural-language stop", () => {
  it.each([
    "stop",
    "STOP",
    "Stop.",
    "stop!",
    "stop it",
    "please stop",
    "ok stop",
    "stop please",
    "stop messaging me",
    "stop texting me please",
    "don't text me",
    "don’t text me",
    "dont message me",
    "do not contact me again",
    "don't message me anymore",
    "never text me again",
    "leave me alone",
    "go away",
    "no more messages",
    "unsubscribe",
    "opt out",
    "opt-out",
    "opt me out",
    "I revoke my consent",
    "withdraw consent",
    "I don't consent",
    "/stop",
    "/stop@agent_bot",
  ])("hears %j", (text) => {
    expect(isStopRequest(text)).toBe(true);
  });

  it.each([
    "stop the timer",
    "don't stop",
    "how do I stop a leak?",
    "can you stop at the store",
    "i want to stop smoking",
    "the bus stop near me",
    "stop, i meant tuesday",
    "leave me alone with the report for an hour",
    "don't text me back until you have the answer",
    "no",
    "",
    "/stopwatch",
  ])("does not mistake %j for one", (text) => {
    expect(isStopRequest(text)).toBe(false);
  });

  it("reads the words themselves, alone and in any case", () => {
    for (const word of ["stop", "STOP", "Stop.", "quit", "end", "cancel"]) {
      expect(isStopRequest(word)).toBe(true);
    }
  });

  it("leaves a request to stop something to a model", () => {
    for (const asked of ["stop the timer", "end the call", "cancel my order"]) {
      expect(isStopRequest(asked)).toBe(false);
    }
  });

  // The words the seed says always count, and what people type instead.
  it.each([
    "quit",
    "end",
    "cancel",
    "revoke",
    "Quit.",
    "END",
    "unsubscribe",
    "opt out",
    "stopall",
    "stop all",
    "stahp",
    "no more texts",
    "no more messages",
    "remove me",
    "please remove me",
    "remove me from your list",
    "take me off your list",
    "delete my number",
    "lose my number",
    "stop sending messages",
    "stop sending me these",
    "stop text me",
    "stop msg me",
    "dont msg me",
    "don't msg me",
    "no thanks, stop",
    "who is this? stop",
    "wrong number",
    "i want to stop",
    "i don't want these messages",
    "i don't want to hear from you",
    "🛑",
    "stop 🛑",
  ])("reads %j as one", (text) => {
    expect(isStopRequest(text)).toBe(true);
  });

  it.each([
    "stop the timer",
    "how do i stop a leak",
    "don't stop",
    "can't stop laughing",
    "stop by the store later",
    "stop the music at 9",
    "i can't stop thinking about it",
    "stop light on main street is broken",
    "i'm going to stop at the bank",
    "what time does the last bus stop",
    "cancel my dentist appointment",
    "cancel the reservation",
    "end the call",
    "end of day works",
    "quit my job today",
    "should i quit my job",
    "go away for the weekend",
    "remove the second paragraph",
    "unsubscribe me from that newsletter please",
    "no more than two",
    "leave me alone for an hour while i nap",
    "don't text my mom yet",
    "opt out of the survey for me",
    "😀",
  ])("leaves %j to a model", (text) => {
    expect(isStopRequest(text)).toBe(false);
  });
});

describe("reading what someone did", () => {
  const conversation = { channel: "telegram" as const, conversationId: "1" };
  const base = {
    type: "message.in" as const,
    conversation,
    eventId: "1",
    occurredAt: "2026-11-10T12:00:00Z",
    message: { conversation, messageId: "1" },
    senderId: "1",
    transport: "telegram" as const,
    text: "",
    attachments: [],
  };

  it("takes a number only when the channel vouches for it", () => {
    expect(onboardingSignal({ ...base, verifiedPhone: "+12025550123" })).toBe(
      "evidence"
    );
    expect(
      onboardingSignal({
        ...base,
        shared: {
          kind: "contact",
          name: "Someone",
          phone: "+12025550123",
          isSender: false,
        },
      })
    ).toBe("wrong_contact");
  });

  it("knows the commands, in the forms a client sends them", () => {
    expect(onboardingSignal({ ...base, text: "/start" })).toBe("start");
    expect(onboardingSignal({ ...base, text: "/start ref-123" })).toBe("start");
    expect(onboardingSignal({ ...base, text: "/start@agent_bot" })).toBe(
      "start"
    );
    expect(onboardingSignal({ ...base, text: "/help" })).toBe("help");
    expect(onboardingSignal({ ...base, text: "stop" })).toBe("stop");
    expect(onboardingSignal({ ...base, text: "/starting" })).toBe("other");
  });

  it("reads a start link that only carries a code as that code, never a fresh start (RH11, CR2, WD15)", () => {
    // A link to connect opened in Telegram arrives as `/start pc-…`: read as a start, someone
    // already in heard "welcome back" and the link was never opened (the cold check, WD15).
    const carried = [
      "/start pc-abcdefghjkmn",
      "/start@agent_bot pc-abcdefghjkmn",
      "/start LINK-123456",
      "/start CIRCLE-12345678",
    ];
    expect(carried.map((text) => onboardingSignal({ ...base, text }))).toEqual(
      carried.map(() => "other")
    );
    expect(carried.map((text) => withdrawalSignal({ text }, false))).toEqual(
      carried.map(() => "other")
    );
    const admitted = state("admitted", { consented: true });
    expect(
      step(
        admitted,
        onboardingSignal({ ...base, text: "/start pc-abcdefghjkmn" }),
        true
      ).action
    ).toBe("pass");
    // Anything else after `/start` is still a start: a code of another shape, or one with more.
    expect(onboardingSignal({ ...base, text: "/start pc-abcdefghjkm" })).toBe(
      "start"
    );
    expect(
      onboardingSignal({ ...base, text: "/start pc-abcdefghjkmn please" })
    ).toBe("start");
  });

  it("takes only the consent button as consent", () => {
    const tap = {
      type: "choice.in" as const,
      conversation,
      eventId: "1",
      occurredAt: "2026-11-10T12:00:00Z",
      message: { conversation, messageId: "1" },
      senderId: "1",
      transport: "telegram" as const,
    };
    expect(onboardingSignal({ ...tap, optionId: consentOptionId })).toBe(
      "consent"
    );
    expect(onboardingSignal({ ...tap, optionId: "something-else" })).toBe(
      "other"
    );
  });

  // The yes under the ask that names the proved number carries that proof's tag (SMS10), so a yes
  // can be matched to the one number its own words named.
  it("reads the proved ask's yes as its own signal, with the tag of the proof it named", () => {
    const tap = {
      type: "choice.in" as const,
      conversation,
      eventId: "1",
      occurredAt: "2026-11-10T12:00:00Z",
      message: { conversation, messageId: "1" },
      senderId: "1",
      transport: "telegram" as const,
    };
    const tag = proofTagOf("ab".repeat(32));
    expect(tag).toBe("ab".repeat(8));
    const yes = { ...tap, optionId: provedConsentOptionId(tag) };
    expect(onboardingSignal(yes)).toBe("consent_proved");
    expect(provedConsentTagOf(yes)).toBe(tag);
    expect(provedConsentTagOf({ ...tap, optionId: consentOptionId })).toBe(
      undefined
    );
    // Short enough for Telegram's 64 bytes of button data, with its own prefix.
    expect(
      new TextEncoder().encode(provedConsentOptionId(tag)).byteLength
    ).toBeLessThanOrEqual(62);
  });
});

const decide = (
  withdrawn: boolean,
  signal: "start" | "help" | "stop" | "other",
  hasIdentity = true
) => decideWithdrawal({ withdrawn, signal, hasIdentity });

describe("the stop, on a channel with no consent step", () => {
  it("lets everything through until someone says stop", () => {
    for (const signal of ["start", "help", "other"] as const) {
      expect(decide(false, signal).action).toBe("pass");
    }
  });

  it("stops at once, and records that consent went with it", () => {
    expect(decide(false, "stop")).toMatchObject({
      action: "stop",
      move: { stage: "revoked", consent: "revoke" },
    });
  });

  it("has nothing to stop for someone it never met, and says nothing", () => {
    expect(decide(false, "stop", false)).toEqual({ action: "silent" });
  });

  it("stays stopped, reading nothing, however often they write", () => {
    expect(decide(true, "other")).toEqual({ action: "silent" });
    expect(decide(true, "stop")).toEqual({ action: "silent" });
  });

  it("can explain itself, and comes back only when asked to", () => {
    expect(decide(true, "help")).toEqual({ action: "help" });
    expect(decide(true, "start")).toMatchObject({
      action: "welcome_back",
      move: { stage: "admitted", consent: "give" },
    });
  });
});

describe("what a message says about stopping", () => {
  it("counts a plain start only from someone who stopped", () => {
    expect(withdrawalSignal({ text: "START" }, true)).toBe("start");
    expect(withdrawalSignal({ text: "start" }, false)).toBe("other");
    expect(withdrawalSignal({ text: "/start" }, false)).toBe("start");
  });

  it("is a whole message, and a longer one is a request", () => {
    expect(withdrawalSignal({ text: "please stop" }, false)).toBe("stop");
    expect(withdrawalSignal({ text: "stop the timer" }, false)).toBe("other");
    expect(withdrawalSignal({ text: "/help" }, false)).toBe("help");
  });
});

describe("the one-tap way in, consent and the number together (design 3.2, decision FI4)", () => {
  function merged(
    current: OnboardingState | undefined,
    signal: OnboardingSignal,
    hasIdentity = false
  ) {
    return decideOnboarding({
      state: current,
      signal,
      hasIdentity,
      now,
      merged: true,
    });
  }

  it.each(["start", "other", "help", "wrong_contact"] as const)(
    "%s from someone new gets the disclosure and one question, agreed to by sharing the number",
    (signal) => {
      expect(merged(undefined, signal)).toEqual({
        action: "ask_agree_and_share",
        move: { stage: "contact_asked", prompts: 1 },
      });
    }
  );

  it("records nothing until the button's number comes back, and then the number is the yes", () => {
    const asked = state("contact_asked", { consented: false });
    expect(merged(asked, "evidence")).toEqual({
      action: "admit",
      consentWithNumber: true,
    });
  });

  it("someone asked the old way, who said yes first, is admitted on the number alone", () => {
    const asked = state("contact_asked", { consented: true });
    expect(merged(asked, "evidence")).toEqual({ action: "admit" });
  });

  it("reminds once with the same button, then says what is missing", () => {
    const asked = state("contact_asked", { consented: false });
    expect(merged(asked, "other")).toEqual({
      action: "remind_agree_and_share",
      move: { stage: "contact_asked", prompts: 2 },
    });
    expect(merged({ ...asked, prompts: 2 }, "other")).toEqual({
      action: "refuse",
      move: { stage: "closed", prompts: 2 },
    });
  });

  it("the button still on their screen after a refusal is the agreement it says", () => {
    const closed = state("closed", { consented: false, prompts: 2 });
    expect(merged(closed, "evidence")).toEqual({
      action: "admit",
      consentWithNumber: true,
    });
    expect(merged(closed, "start")).toEqual({
      action: "ask_agree_and_share",
      move: { stage: "contact_asked", prompts: 1 },
    });
    // Off, the same button asks for consent first, as before.
    expect(step(closed, "evidence")).toEqual({
      action: "ask_consent",
      move: { stage: "consent_asked", prompts: 1 },
    });
  });

  it("someone we know who comes back is asked the old way, since their consent is on record", () => {
    expect(merged(undefined, "start", true)).toEqual({
      action: "ask_consent",
      move: { stage: "consent_asked", prompts: 1 },
    });
  });

  it("a stop still stops, and someone turned away can start again with one tap", () => {
    const asked = state("contact_asked", { consented: false });
    expect(merged(asked, "stop").action).toBe("stop");
    expect(merged(state("declined"), "start")).toEqual({
      action: "ask_agree_and_share",
      move: { stage: "contact_asked", prompts: 1 },
    });
  });
});

/**
 * A chat opened from the sign-up page's link after its code by text proved the number (the founder,
 * 2026-11-26; SMS1): only a yes is asked, never the share-number button, and the yes admits them
 * with the proved number. Without the proof, nothing changes.
 */
describe("a number the page proved by its code by text (SMS1, SMS10)", () => {
  const proved = (
    current: OnboardingState | undefined,
    signal: OnboardingSignal,
    options: {
      readonly hasIdentity?: boolean;
      readonly merged?: boolean;
      /** The tap answers the ask that named the proof still waiting. */
      readonly provedYes?: boolean;
    } = {}
  ) =>
    decideOnboarding({
      state: current,
      signal,
      hasIdentity: options.hasIdentity ?? false,
      now,
      merged: options.merged ?? true,
      provedNumber: true,
      provedYes: options.provedYes ?? signal === "consent_proved",
    });

  it("asks only the yes on the link's first message, even where the yes and the number go in one tap", () => {
    expect(proved(undefined, "start")).toEqual({
      action: "ask_consent",
      move: { stage: "consent_asked", prompts: 1 },
    });
    expect(
      decideOnboarding({
        state: undefined,
        signal: "start",
        hasIdentity: false,
        now,
        merged: true,
      }).action
    ).toBe("ask_agree_and_share");
  });

  it("admits on the yes under the ask that named the number, with the proved number and the yes recorded together", () => {
    for (const current of [
      undefined,
      state("consent_asked"),
      state("contact_asked"),
      state("contact_asked", { consented: true }),
      state("closed"),
      state("declined"),
    ]) {
      expect(proved(current, "consent_proved")).toEqual({
        action: "admit",
        numberFromProof: true,
        consentByTap: true,
      });
    }
  });

  // The cold check's bearer link: a proved link opened by someone else's chat must not admit it on
  // a yes that never named the number, so the person sees the number before it is theirs here.
  it("never admits on a proof by a yes that named no number, or by the link alone after a yes given before", () => {
    for (const current of [
      undefined,
      state("consent_asked"),
      state("contact_asked"),
      state("closed"),
      state("declined"),
    ]) {
      expect(proved(current, "consent")).not.toHaveProperty("numberFromProof");
    }
    // A plain yes is still a yes to the words they read: the share-number button proves a number.
    expect(proved(state("consent_asked"), "consent")).toMatchObject({
      action: "ask_contact",
      move: { consent: "give" },
    });
    for (const current of [
      state("contact_asked", { consented: true }),
      state("closed", { consented: true }),
    ]) {
      expect(proved(current, "start")).toEqual({
        action: "ask_consent",
        move: { stage: "consent_asked", prompts: 1 },
      });
    }
  });

  it("asks again, naming the waiting number, on a yes under an ask that named another", () => {
    expect(
      proved(state("consent_asked"), "consent_proved", { provedYes: false })
    ).toEqual({
      action: "ask_consent",
      move: { stage: "consent_asked", prompts: 1 },
    });
  });

  it("takes the named ask's yes as a plain yes once its proof is gone", () => {
    expect(
      decideOnboarding({
        state: state("consent_asked"),
        signal: "consent_proved",
        hasIdentity: false,
        now,
        merged: true,
        provedYes: true,
      })
    ).toMatchObject({ action: "ask_contact", move: { consent: "give" } });
  });

  it("asks nothing new of someone already known: their yes is a welcome back", () => {
    expect(
      proved(state("consent_asked"), "consent", { hasIdentity: true })
    ).toMatchObject({ action: "welcome_back" });
    expect(
      proved(state("consent_asked"), "consent_proved", { hasIdentity: true })
    ).toMatchObject({ action: "welcome_back" });
  });

  it("still stops on a stop, and passes nothing to a turn before they are in", () => {
    expect(proved(state("consent_asked"), "stop").action).toBe("stop");
    expect(proved(state("consent_asked"), "other").action).not.toBe("pass");
    expect(proved(undefined, "other").action).toBe("ask_consent");
  });

  it("changes nothing for a chat with no proof", () => {
    for (const [current, signal] of [
      [undefined, "start"],
      [state("consent_asked"), "consent"],
      [state("contact_asked", { consented: true }), "start"],
      [state("closed"), "consent"],
    ] as const) {
      const without = decideOnboarding({
        state: current,
        signal,
        hasIdentity: false,
        now,
        merged: true,
      });
      expect(without).not.toHaveProperty("numberFromProof");
    }
  });
});
