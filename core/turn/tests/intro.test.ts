import { describe, expect, it } from "vitest";
import {
  asksCheckinsApart,
  introReactionOf,
  isOpeningQuestionKey,
  helpAfterTaskKey,
  helpAfterTaskQuestion,
  helpSplitKey,
  introCopySchema,
  introStageOf,
  isBareGreeting,
  openingQuestion,
  readIntroAnswer,
  speakUpScopes,
} from "../intro";
import type { IntroQuestion } from "../intro";

const copy = introCopySchema.parse({});

function next(reading: ReturnType<typeof readIntroAnswer>) {
  if (reading.kind !== "answered") throw new Error(reading.kind);
  return reading;
}

/** The words that move on to something real, where that is what comes next. */
function sayOf(value: IntroQuestion | { readonly say: string }) {
  if (!("say" in value)) throw new Error("a question, not words");
  return value.say;
}

describe("the one question (decision OB3)", () => {
  it("asks what they spend their time on, as a new assistant would, and asks for a word", () => {
    const first = openingQuestion(copy);
    expect(first.key).toBe("intro:time");
    expect(first.prompt).toBe(
      "So I know where to help first, what do you spend most of your time on: work, family, studies? A word is fine, or just send me what you need."
    );
    const afterAge = openingQuestion(copy, true);
    expect(afterAge.key).toBe("intro:time");
    expect(afterAge.prompt).toMatch(/^Thanks! So I know where to help first/u);
    // An escape, so a person who came to do something is never held up (design SU9, FI7).
    expect(afterAge.prompt).toContain(
      "A word is fine, or just send me what you need."
    );
  });

  it.each([
    ["work", "work", "What's one thing on your plate I can take off it?"],
    ["My kids!", "my kids", "What's coming up that I can sort out?"],
    ["my bakery", "my bakery", "What's one thing on your plate"],
    ["money stuff", "money stuff", "Send me a bill or a statement"],
    ["uni", "uni", "Send me your notes or a question"],
    ["gardening", "gardening", "What should I start on?"],
    ["work and family", "work and family", "What's one thing on your plate"],
    ["full time job", "full time job", "What's one thing on your plate"],
  ])(
    "keeps %s as a word about them and moves on to real work",
    (said, kept, start) => {
      const reading = next(readIntroAnswer("intro:time", said, copy));
      expect(reading.keep).toEqual({
        text: `spends most of their time on ${kept}`,
        kind: "said",
      });
      expect(sayOf(reading.next)).toContain(start);
      expect(sayOf(reading.next).startsWith("Thanks, that's all I need.")).toBe(
        true
      );
    }
  );

  it.each(["skip", "Skip", "not now", "no thanks", "nah", "idk"])(
    "can be skipped with %s",
    (words) => {
      expect(readIntroAnswer("intro:time", words, copy)).toEqual({
        kind: "skipped",
        say: "No problem. What should I start on?",
      });
    }
  );

  it.each([
    "book a table for two tonight",
    "what's the weather in pune",
    "remind me to call mum at 6",
    "here is the invoice, check it for me",
    "work is killing me today, can you draft an email",
    "can you find me a flight",
    // Short, and no word about their time in them: a request or a question, found live on the
    // merged tree of wave 5, where each was kept as their answer and never answered (WY5).
    "how's your day going",
    "just say the word walnut",
    "email my boss",
    "cheap flights to goa",
    "travel insurance for bali",
    "work?",
    "hi",
    "ok",
    "9",
    "",
  ])("never stands in front of %s", (words) => {
    expect(readIntroAnswer("intro:time", words, copy)).toEqual({
      kind: "not_an_answer",
    });
  });

  it("only reads what it asked", () => {
    expect(readIntroAnswer("age:question", "work", copy).kind).toBe(
      "not_an_answer"
    );
    expect(readIntroAnswer("intro:area", "work", copy).kind).toBe(
      "not_an_answer"
    );
  });

  it("knows where it had got to from what was last said", () => {
    const stage = (key: string | null, body = "") =>
      introStageOf({ key, body }, copy);
    expect(stage("intro:time")).toBe("intro:time");
    expect(stage("intro:help:work")).toBe("intro:help:work");
    expect(stage("intro:skipped")).toBeUndefined();
    expect(stage("intro:done")).toBeUndefined();
    // The thanks for an answer to the speak-up question, typed or tapped, asks nothing either.
    expect(stage("intro:done:telegram-update-77")).toBeUndefined();
    expect(stage("age:question")).toBeUndefined();
    expect(introStageOf(undefined, copy)).toBeUndefined();
    // A model asked it for us, after their first hello.
    expect(stage("turn-1:reply:a", `hey! ${copy.opening}`)).toBe("intro:time");
    expect(stage("turn-1:reply:a", "paris.")).toBeUndefined();
  });
});

describe("the one question: taps, a reason and a matched reaction (ON-2, KB1)", () => {
  it("says why it asks, in both of its forms", () => {
    for (const afterAge of [false, true]) {
      // "So" opens the sentence since OB-8 shortened it, after the thanks or alone.
      expect(openingQuestion(copy, afterAge).prompt).toContain(
        "So I know where to help first"
      );
    }
  });

  it("has three taps, Work, Family and Studies, each coming back by its own id", () => {
    const asked = openingQuestion(copy);
    expect(asked.options).toEqual([
      { id: "intro.t.work", label: "Work" },
      { id: "intro.t.family", label: "Family" },
      { id: "intro.t.studies", label: "Studies" },
    ]);
    expect(isOpeningQuestionKey(asked.key)).toBe(true);
    expect(isOpeningQuestionKey("intro:help:after")).toBe(false);
  });

  it.each([
    ["intro.t.work", "work", "What's one thing on your plate"],
    ["intro.t.family", "family", "What's coming up that I can sort out?"],
    ["intro.t.studies", "studies", "Send me your notes or a question"],
  ])("reads a tap on %s as that word, kept and moved on", (id, kept, start) => {
    const reading = next(readIntroAnswer("intro:time", id, copy));
    expect(reading.keep.text).toBe(`spends most of their time on ${kept}`);
    expect(sayOf(reading.next)).toContain(start);
  });

  it("never reads a tap it did not offer, or another cohort's", () => {
    expect(readIntroAnswer("intro:time", "intro.t.deals", copy).kind).toBe(
      "not_an_answer"
    );
    expect(readIntroAnswer("intro:time", "intro.t.", copy).kind).toBe(
      "not_an_answer"
    );
  });

  it.each([
    ["my kids", "love"],
    ["family", "love"],
    ["work", "like"],
    ["uni", "like"],
    ["money stuff", "like"],
    ["gardening", "like"],
  ])("reacts to %s in its tone: %s", (said, tone) => {
    expect(next(readIntroAnswer("intro:time", said, copy)).react).toBe(tone);
  });

  it("reacts with a thumb to anything it cannot place", () => {
    expect(introReactionOf(undefined)).toBe("like");
    expect(introReactionOf("made-up")).toBe("like");
  });
});

describe("an investor's or a business tester's first question, from their invite's cohort (P5, KB5)", () => {
  it("asks an investor in their own terms, unlike an everyday tester", () => {
    const investor = openingQuestion(copy, false, "investor");
    const everyday = openingQuestion(copy, false, "everyday");
    expect(investor.prompt).not.toBe(everyday.prompt);
    expect(investor.prompt).toContain(
      "deal flow and follow-ups, research and memos, your portfolio, or life admin"
    );
    expect(investor.key).toBe("intro:time:investor");
    expect(investor.options.map(({ label }) => label)).toEqual([
      "Deal flow",
      "Research",
      "Portfolio",
      "Life admin",
    ]);
    expect(openingQuestion(copy, true, "investor").prompt).toMatch(/^Thanks!/u);
    const business = openingQuestion(copy, false, "business");
    expect(business.prompt).toContain("at work");
    expect(business.key).toBe("intro:time:business");
  });

  it("asks an investor's sectors and stages next, then the first real thing to do", () => {
    const first = next(
      readIntroAnswer("intro:time:investor", "intro.t.deals", copy)
    );
    expect(first.keep.text).toBe("spends most of their time on deal flow");
    if ("say" in first.next) throw new Error("words, not the next question");
    expect(first.next.key).toBe("intro:sectors:deals");
    expect(first.next.prompt).toBe(
      "Got it. Which sectors and stages? A few words is fine."
    );
    const second = next(
      readIntroAnswer(
        first.next.key,
        "fintech and climate, pre-seed to A",
        copy
      )
    );
    expect(second.keep.text).toBe(
      "invests in fintech and climate pre-seed to a"
    );
    expect(sayOf(second.next)).toContain("Send me a deck or a founder's email");
    // A question or a request is not an answer, and goes on to a turn.
    expect(
      readIntroAnswer(first.next.key, "can you find me a deck template?", copy)
        .kind
    ).toBe("not_an_answer");
  });

  it("reads an investor's typed word as theirs, where research is not a student's", () => {
    const reading = next(
      readIntroAnswer("intro:time:investor", "research", copy)
    );
    if ("say" in reading.next) throw new Error("words, not the next question");
    expect(reading.next.key).toBe("intro:sectors:research");
    const typed = next(
      readIntroAnswer("intro:time:investor", "life admin", copy)
    );
    expect(typed.react).toBe("love");
  });

  it("knows a model asked an investor's question for us", () => {
    expect(introStageOf({ key: null, body: copy.openingInvestor }, copy)).toBe(
      "intro:time:investor"
    );
  });
});

describe("offering to connect an account, at the moment it helps (decision OB4)", () => {
  it("offers Gmail beside work, and the calendar beside home, only where a link would work", () => {
    const work = next(
      readIntroAnswer("intro:time", "work", copy, { canConnect: true })
    );
    expect(sayOf(work.next)).toMatch(
      /say "connect Gmail" and I'll keep an eye on it for you\.$/u
    );
    const home = next(
      readIntroAnswer("intro:time", "family", copy, { canConnect: true })
    );
    expect(sayOf(home.next)).toContain('say "connect my calendar"');
    const nowhere = next(readIntroAnswer("intro:time", "work", copy));
    expect(sayOf(nowhere.next)).not.toContain("connect");
    const other = next(
      readIntroAnswer("intro:time", "gardening", copy, { canConnect: true })
    );
    expect(sayOf(other.next)).not.toContain("connect");
  });
});

describe("a first hello", () => {
  it.each(["hi", "Hey!", "hello there", "Namaste", "good morning"])(
    "%s",
    (words) => {
      expect(isBareGreeting(words)).toBe(true);
    }
  );

  it.each(["hi, can you check this invoice", "hey what's the time", "invoice"])(
    "not %s",
    (words) => {
      expect(isBareGreeting(words)).toBe(false);
    }
  );
});

describe("asking whether to speak up, after their first finished task (SU9, decision FI7)", () => {
  const help = { askHelp: true };

  it("is never asked after their word: real work comes next, wherever the agent may speak up", () => {
    expect(
      next(readIntroAnswer("intro:time", "Bills", copy, help)).next
    ).toEqual({
      say: "Thanks, that's all I need. Send me a bill or a statement and I'll check it, or tell me what to keep track of.",
    });
    expect(next(readIntroAnswer("intro:time", "Bills", copy)).next).toEqual({
      say: "Thanks, that's all I need. Send me a bill or a statement and I'll check it, or tell me what to keep track of.",
    });
  });

  it("asks a plain yes or no after a task, pointing at what just happened, with no as the default", () => {
    const asked = helpAfterTaskQuestion(copy);
    expect(asked.key).toBe(helpAfterTaskKey);
    expect(asked.prompt).toContain(
      'Want me to speak up when I notice something like that: a clash, a bill, or a quick "hope it went well" after something big?'
    );
    expect(asked.prompt).toContain("twice a day at most and never at night");
    expect(asked.prompt).toContain("No is fine.");
    expect(asked.options.map(({ label }) => label)).toEqual([
      "Yes, speak up",
      "No thanks",
    ]);
  });

  it.each(["Yes, speak up", "yes", "sure", "1", "intro.yes"])(
    "reads %s as a yes, and thanks them in a line",
    (said) => {
      expect(readIntroAnswer(helpAfterTaskKey, said, copy, help)).toEqual({
        kind: "help",
        given: true,
        checkins: true,
        next: { say: copy.helpYes },
      });
    }
  );

  it.each(["No thanks", "no", "nah", "skip", "not now", "2"])(
    "reads %s as a no",
    (said) => {
      expect(readIntroAnswer(helpAfterTaskKey, said, copy, help)).toEqual({
        kind: "help",
        given: false,
        checkins: false,
        next: { say: copy.helpNo },
      });
    }
  );

  it("leaves anything else to a turn, which leaves it at no", () => {
    expect(
      readIntroAnswer(
        helpAfterTaskKey,
        "what's on my calendar today?",
        copy,
        help
      )
    ).toEqual({ kind: "not_an_answer" });
  });

  it("still reads a yes to the question a chat was asked before this changed", () => {
    expect(
      readIntroAnswer("intro:help:money", "yes", copy, help)
    ).toMatchObject({ kind: "help", given: true });
  });
});

function helpOf(reading: ReturnType<typeof readIntroAnswer>) {
  if (reading.kind !== "help") throw new Error(reading.kind);
  return reading;
}

describe("the speak-up question names follow-ups (decision EQ7, gate 4)", () => {
  /** The question from before the EQ round, as a chat that was asked it still holds it. */
  const before =
    "Want me to speak up when I notice something like that, a clash or a bill? Only when it's worth it, twice a day at most and never at night. No is fine.";

  it("asks one question at internal, and three answers above it", () => {
    expect(asksCheckinsApart("internal")).toBe(false);
    expect(asksCheckinsApart("beta")).toBe(true);
    expect(asksCheckinsApart("live")).toBe(true);
    expect(asksCheckinsApart(undefined)).toBe(false);
    const one = helpAfterTaskQuestion(copy);
    const three = helpAfterTaskQuestion(copy, { checkinsApart: true });
    expect(three.key).toBe(helpSplitKey);
    expect(three.prompt).toBe(one.prompt);
    expect(three.prompt).toContain(copy.helpAsksCheckins);
    expect(three.options).toEqual([
      { id: "intro.both", label: "Yes to both" },
      { id: "intro.logistics", label: "Just clashes and bills" },
      { id: "intro.no", label: "No thanks" },
    ]);
  });

  it("gives both on one yes at internal, where the words named both", () => {
    const yes = helpOf(readIntroAnswer(helpAfterTaskKey, "yes", copy));
    expect(speakUpScopes(yes, copy.helpAfterTask, copy)).toEqual({
      help: "given",
      checkins: "given",
    });
    const no = helpOf(readIntroAnswer(helpAfterTaskKey, "no", copy));
    expect(speakUpScopes(no, copy.helpAfterTask, copy)).toEqual({
      help: "withdrawn",
      checkins: "withdrawn",
    });
  });

  it("never reads a yes to words without the follow-ups as a yes to them", () => {
    const yes = helpOf(readIntroAnswer(helpAfterTaskKey, "yes", copy));
    expect(speakUpScopes(yes, before, copy)).toEqual({
      help: "given",
      checkins: undefined,
    });
    // Words nobody could read back are no yes to anything more either.
    expect(speakUpScopes(yes, undefined, copy)).toEqual({
      help: "given",
      checkins: undefined,
    });
  });

  it.each([
    ["Yes to both", true, true, "helpYes"],
    ["yes", true, true, "helpYes"],
    ["both", true, true, "helpYes"],
    ["1", true, true, "helpYes"],
    ["intro.both", true, true, "helpYes"],
    ["Just clashes and bills", true, false, "helpYesLogistics"],
    ["just bills", true, false, "helpYesLogistics"],
    ["2", true, false, "helpYesLogistics"],
    ["intro.logistics", true, false, "helpYesLogistics"],
    ["No thanks", false, false, "helpNo"],
    ["nah", false, false, "helpNo"],
    ["3", false, false, "helpNo"],
  ] as const)(
    "reads %j above internal as speaking up %s and check-ins %s",
    (said, given, checkins, line) => {
      expect(readIntroAnswer(helpSplitKey, said, copy)).toEqual({
        kind: "help",
        given,
        checkins,
        next: { say: copy[line] },
      });
    }
  );

  it("takes back check-ins on just clashes and bills, as their answer", () => {
    const logistics = helpOf(
      readIntroAnswer(helpSplitKey, "Just clashes and bills", copy)
    );
    expect(speakUpScopes(logistics, copy.helpAfterTask, copy)).toEqual({
      help: "given",
      checkins: "withdrawn",
    });
  });

  it("leaves anything else to a turn", () => {
    expect(readIntroAnswer(helpSplitKey, "what's on today?", copy)).toEqual({
      kind: "not_an_answer",
    });
    expect(readIntroAnswer(helpSplitKey, "4", copy)).toEqual({
      kind: "not_an_answer",
    });
  });
});
