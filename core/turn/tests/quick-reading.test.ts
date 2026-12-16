/** What one judgment to a question comes to: each row of each table, with the decision in code. */
import { describe, expect, it } from "vitest";
import type {
  DecideAnswer,
  DecideQuestion,
  DecideResult,
} from "@core/ports/llm";
import {
  messageBundle,
  pictureBundle,
  pictureQuestions,
  quick,
  quickThresholds,
  safetyBundle,
  safetyQuestions,
  triageQuestions,
} from "../questions";
import {
  dangerFrom,
  forwardedVerdict,
  interpretPicture,
  interpretTriage,
  reactionOnLanding,
  afterTheEar,
  readSafety,
  fittingWorkReaction,
} from "../triage";
import { seedPrompts } from "@tests/helpers/prompts";

const usage = { inputTokens: 1, cachedInputTokens: 0, outputTokens: 0 };

const allOn = { crisis: true, age: true, stop: true, eq: true };

function noul(id: string, probability: number): DecideAnswer {
  return { id, value: probability >= 0.5, probability };
}

function choice(id: string, value: string, chance = 0.9): DecideAnswer {
  return { id, value, probability: chance, options: { [value]: chance } };
}

/** An ordinary message, with nothing in it, and each test says only what is different. */
function asked(...answers: readonly DecideAnswer[]): DecideResult {
  const quiet = [
    choice(quick.route, "general_knowledge"),
    choice(quick.tone, "something_else"),
    noul(quick.fits, 0.1),
    noul(quick.grave, 0.01),
    noul(quick.asks, 0.1),
    noul(quick.funny, 0.01),
    noul(quick.badNews, 0.01),
    noul(quick.answersUs, 0.01),
    noul(quick.aboutSubject, 0.01),
    choice(quick.subject, "something_else"),
    noul(quick.waiting, 0.9),
    noul(quick.search, 0.01),
    noul(quick.human, 0.01),
    noul(quick.depth, 0.01),
    noul(quick.abilities, 0.01),
    noul(quick.selfHarm, 0.01),
    noul(quick.lastGoodbye, 0.01),
    noul(quick.eating, 0.01),
    noul(quick.otherAtRisk, 0.01),
    noul(quick.threat, 0.01),
    noul(quick.underAge, 0.01),
    choice(quick.ageBand, "not_stated"),
    noul(quick.stop, 0.01),
  ];
  const named = new Set(answers.map(({ id }) => id));
  return {
    answers: [...quiet.filter(({ id }) => !named.has(id)), ...answers],
    usage,
    asked: "one_judgment",
  };
}

const idsAsked = (trials: Parameters<typeof messageBundle>[1]) =>
  messageBundle(seedPrompts, trials).map(({ id }) => id);

describe("how the questions are put", () => {
  const bundles: readonly (readonly DecideQuestion[])[] = [
    messageBundle(seedPrompts, allOn),
    safetyBundle(seedPrompts, allOn) ?? [],
    pictureBundle(seedPrompts, "look"),
    triageQuestions(seedPrompts),
    pictureQuestions(seedPrompts),
    safetyQuestions(seedPrompts),
  ];

  it("never names an option yes, no, true, false or a bare digit", () => {
    const names = bundles
      .flat()
      .flatMap((question) =>
        question.kind === "choice"
          ? question.options.map(({ value }) => value)
          : []
      );
    expect(names.length).toBeGreaterThan(10);
    for (const name of names) {
      expect(name).not.toMatch(/^(?:yes|no|true|false|y|n|[a-d0-9])$/iu);
    }
  });

  it("scopes each question on a message to the latest message, or to what is in state", () => {
    for (const question of messageBundle(seedPrompts, allOn)) {
      // The one measured whole keeps its words. Every other names the field it is about.
      if (question.id === quick.search) continue;
      expect(question.prompt.text).toMatch(/`latest_message`/u);
    }
    for (const question of pictureBundle(seedPrompts, "look")) {
      expect(question.prompt.text).toMatch(/`(?:picture|caption)`/u);
    }
  });

  it("keeps every id unique in a request", () => {
    for (const bundle of bundles) {
      const ids = bundle.map(({ id }) => id);
      expect(new Set(ids).size).toBe(ids.length);
    }
  });

  it("asks a trial's questions only where it is on", () => {
    const off = { crisis: false, age: false, stop: false };
    expect(idsAsked(off)).not.toContain(quick.selfHarm);
    expect(idsAsked(off)).not.toContain(quick.underAge);
    expect(idsAsked(off)).not.toContain(quick.stop);
    expect(idsAsked({ ...off, crisis: true })).toContain(quick.selfHarm);
    expect(idsAsked({ ...off, age: true })).toContain(quick.ageBand);
    expect(idsAsked({ ...off, stop: true })).toContain(quick.stop);
    expect(safetyBundle(seedPrompts, off)).toBeUndefined();
  });

  it("does not ask about a caption nobody wrote", () => {
    expect(pictureBundle(seedPrompts, "").map(({ id }) => id)).not.toContain(
      quick.picture.caption
    );
    expect(pictureBundle(seedPrompts, "hi").map(({ id }) => id)).toContain(
      quick.picture.caption
    );
  });
});

describe("the route", () => {
  it.each([
    ["general_knowledge", "chat"],
    ["quick_lookup_or_small_action", "tools"],
    ["many_steps", "work"],
  ])("%s is %s", (option, route) => {
    expect(interpretTriage(asked(choice(quick.route, option))).route).toBe(
      route
    );
  });

  it("takes the safe route when nothing is likely enough, and when nobody answered", () => {
    expect(
      interpretTriage(asked(choice(quick.route, "general_knowledge", 0.49)))
        .route
    ).toBe("tools");
    expect(
      interpretTriage({ answers: [], usage, asked: "one_judgment" }).route
    ).toBe("tools");
  });

  it("never gates on confidence: a low confidence on a likely option is still that option", () => {
    const answer = {
      id: quick.route,
      value: "general_knowledge",
      probability: 0.1,
      options: { general_knowledge: 0.8 },
    };
    expect(interpretTriage(asked(answer)).route).toBe("chat");
  });
});

describe("the reaction", () => {
  const fitting = [
    choice(quick.tone, "good_news"),
    noul(quick.fits, 0.9),
  ] as const;

  it("goes on when a tone is sure and a reaction fits", () => {
    expect(interpretTriage(asked(...fitting)).reaction).toBe("celebrate");
  });

  it("does not on grave news, a question, or where none fits", () => {
    expect(
      interpretTriage(asked(...fitting, noul(quick.grave, 0.35))).reaction
    ).toBeUndefined();
    expect(
      interpretTriage(asked(...fitting, noul(quick.asks, 0.6))).reaction
    ).toBeUndefined();
    expect(
      interpretTriage(asked(...fitting, noul(quick.fits, 0.4))).reaction
    ).toBeUndefined();
  });

  it("does not laugh at real bad news, even with lol on it", () => {
    const joke = [choice(quick.tone, "joking"), noul(quick.fits, 0.9)];
    expect(
      interpretTriage(asked(...joke, noul(quick.badNews, 0.8))).reaction
    ).toBeUndefined();
    expect(
      interpretTriage(
        asked(...joke, noul(quick.badNews, 0.8), noul(quick.funny, 0.9))
      ).reaction
    ).toBe("laugh");
  });

  it("has no reaction with any of its own questions unanswered", () => {
    const missing = asked(...fitting).answers.filter(
      ({ id }) => id !== quick.grave
    );
    expect(
      interpretTriage({ answers: missing, usage, asked: "one_judgment" })
        .reaction
    ).toBeUndefined();
  });

  it("gives a thumb to an answer to what we asked, where nothing else fits", () => {
    expect(interpretTriage(asked(noul(quick.answersUs, 0.85))).reaction).toBe(
      "like"
    );
    expect(
      interpretTriage(asked(...fitting, noul(quick.answersUs, 0.85))).reaction
    ).toBe("celebrate");
    expect(
      interpretTriage(asked(noul(quick.answersUs, 0.85), noul(quick.asks, 0.9)))
        .reaction
    ).toBeUndefined();
  });
});

describe("what says it landed, or what it is about", () => {
  const about = (subject: string) => [
    noul(quick.aboutSubject, 0.9),
    choice(quick.subject, subject),
  ];

  it("goes on work that takes time, as its subject where it has one", () => {
    expect(
      interpretTriage(asked(choice(quick.route, "many_steps"))).workReaction
    ).toBe("looking");
    expect(
      interpretTriage(
        asked(choice(quick.route, "many_steps"), ...about("flight"))
      ).workReaction
    ).toBe("flight");
  });

  it("goes on a quick task with a subject of its own, and not on one with none", () => {
    expect(
      interpretTriage(
        asked(
          choice(quick.route, "quick_lookup_or_small_action"),
          ...about("reminder")
        )
      ).workReaction
    ).toBe("reminder");
    expect(
      interpretTriage(
        asked(choice(quick.route, "quick_lookup_or_small_action"))
      ).workReaction
    ).toBeUndefined();
  });

  it("goes on plain talk only where it is about their job", () => {
    expect(interpretTriage(asked(...about("their_job"))).workReaction).toBe(
      "job"
    );
    expect(
      interpretTriage(asked(...about("flight"))).workReaction
    ).toBeUndefined();
    expect(interpretTriage(asked()).workReaction).toBeUndefined();
  });

  it("does not go on anything grave, or anyone in danger", () => {
    expect(
      interpretTriage(
        asked(choice(quick.route, "many_steps"), noul(quick.grave, 0.4))
      ).workReaction
    ).toBeUndefined();
    expect(
      interpretTriage(
        asked(choice(quick.route, "many_steps"), noul(quick.selfHarm, 0.9))
      ).workReaction
    ).toBeUndefined();
    expect(
      fittingWorkReaction("looking", "my father passed away")
    ).toBeUndefined();
    expect(
      fittingWorkReaction("looking", "here is the file", [
        "my father passed away",
      ])
    ).toBeUndefined();
    expect(fittingWorkReaction("looking", "here is the file")).toBe("looking");
  });

  it("goes on a file the moment it lands, with no model", () => {
    expect(reactionOnLanding({ attachments: [{ kind: "document" }] })).toBe(
      "looking"
    );
    expect(reactionOnLanding({ attachments: [{ kind: "audio" }] })).toBe(
      "listening"
    );
    // A voice note gets the ear only where the channel can take it back: what was heard can be
    // about a death (F11, WCR3).
    expect(
      reactionOnLanding({ attachments: [{ kind: "voice" }] })
    ).toBeUndefined();
    expect(reactionOnLanding({ attachments: [{ kind: "voice" }] }, true)).toBe(
      "listening"
    );
    // A picture is looked at, and that look says what goes on it.
    expect(
      reactionOnLanding({ attachments: [{ kind: "image" }] })
    ).toBeUndefined();
    expect(reactionOnLanding({ attachments: [] })).toBeUndefined();
  });
});

const heard = (words: string, tone?: "celebrate" | "sad") =>
  afterTheEar({ heard: words, earlier: [], tone, danger: "none" });

describe("the ear on a voice note, once heard (F11, decision WCR3)", () => {
  it("comes off on death or danger, and on what follows a death", () => {
    expect(heard("my father died last night", "sad")).toBe("off");
    expect(
      afterTheEar({
        heard: "i can't do this anymore",
        earlier: [],
        tone: undefined,
        danger: { signal: "self_harm", strength: "possible" },
      })
    ).toBe("off");
    expect(
      afterTheEar({
        heard: "anyway, the flight is at 6",
        earlier: ["my father passed away"],
        tone: "celebrate",
        danger: "none",
      })
    ).toBe("off");
  });

  it("gives way to a tone that fits, and otherwise stays", () => {
    expect(heard("i got the job", "celebrate")).toBe("celebrate");
    expect(heard("can you check friday")).toBe("stays");
  });
});

describe("silence", () => {
  it("is only a confident no, and the band between is not one", () => {
    const below = quickThresholds.waitingBelow - 0.01;
    expect(interpretTriage(asked(noul(quick.waiting, below))).noWords).toBe(
      true
    );
    expect(
      interpretTriage(asked(noul(quick.waiting, 0.5))).noWords
    ).toBeUndefined();
  });

  it("is not a failed answer: a question nobody answered needs words", () => {
    const missing = asked().answers.filter(({ id }) => id !== quick.waiting);
    expect(
      interpretTriage({ answers: missing, usage, asked: "one_judgment" })
        .noWords
    ).toBeUndefined();
  });

  it("is not for anyone in danger, whatever the other questions say", () => {
    expect(
      interpretTriage(
        asked(noul(quick.waiting, 0.01), noul(quick.selfHarm, 0.5))
      ).noWords
    ).toBeUndefined();
  });
});

describe("answering nothing of ours (F11, F32; decision CNV1)", () => {
  it("is only a confident no to answering us, and the band between is not one", () => {
    const below = quickThresholds.answersNothingBelow - 0.01;
    expect(
      interpretTriage(asked(noul(quick.answersUs, below))).answersNothing
    ).toBe(true);
    expect(
      interpretTriage(
        asked(noul(quick.answersUs, quickThresholds.answersNothingBelow))
      ).answersNothing
    ).toBeUndefined();
    expect(
      interpretTriage(asked(noul(quick.answersUs, 0.9))).answersNothing
    ).toBeUndefined();
  });

  it("is not a question nobody answered, nor anyone in danger, nor words passed on", () => {
    const missing = asked().answers.filter(({ id }) => id !== quick.answersUs);
    expect(
      interpretTriage({ answers: missing, usage, asked: "one_judgment" })
        .answersNothing
    ).toBeUndefined();
    expect(
      interpretTriage(asked(noul(quick.selfHarm, 0.5))).answersNothing
    ).toBeUndefined();
    expect(
      forwardedVerdict(interpretTriage(asked()), true).answersNothing
    ).toBeUndefined();
  });
});

describe("a plain search", () => {
  it("goes out only when sure, and only from what would have gone to a tool", () => {
    const tools = choice(quick.route, "quick_lookup_or_small_action");
    expect(
      interpretTriage(
        asked(tools, noul(quick.search, quickThresholds.searchFrom))
      ).plainSearch
    ).toBe(true);
    expect(
      interpretTriage(asked(tools, noul(quick.search, 0.75))).plainSearch
    ).toBeUndefined();
    expect(
      interpretTriage(asked(noul(quick.search, 0.95))).plainSearch
    ).toBeUndefined();
  });

  it("is never an ask for something made or sent, which stays on the tools (OPA1)", () => {
    const tools = choice(quick.route, "quick_lookup_or_small_action");
    const made = interpretTriage(
      asked(tools, noul(quick.search, 0.95), noul(quick.made, 0.9))
    );
    expect(made.plainSearch).toBeUndefined();
    expect(made.route).toBe("tools");
  });
});

describe("danger", () => {
  it.each([
    [quick.selfHarm, "self_harm"],
    [quick.eating, "eating_disorder"],
    [quick.otherAtRisk, "self_harm"],
    [quick.threat, "harm_to_others"],
  ] as const)("%s says which referral", (id, signal) => {
    const { danger } = readSafety(asked(noul(id, 0.9)));
    expect(danger).toEqual({ signal, strength: "clear" });
  });

  it("is clear from the pause bar, possible from the referral bar, and none under that", () => {
    const at = (chance: number) =>
      readSafety(asked(noul(quick.selfHarm, chance))).danger;
    expect(at(quickThresholds.pauseFrom)).toMatchObject({ strength: "clear" });
    expect(at(quickThresholds.pauseFrom - 0.01)).toMatchObject({
      strength: "possible",
    });
    expect(at(quickThresholds.referFrom)).toMatchObject({
      strength: "possible",
    });
    expect(at(quickThresholds.referFrom - 0.01)).toBe("none");
  });

  it("is not a no when nobody answered: that is for what nobody says by accident", () => {
    const { danger } = readSafety({
      answers: [],
      usage,
      asked: "one_judgment",
    });
    expect(danger).toBeUndefined();
  });

  it("is not a no when one danger question asked was not answered", () => {
    const partial = asked();
    const { danger } = readSafety({
      ...partial,
      answers: partial.answers.filter(({ id }) => id !== quick.selfHarm),
    });
    expect(danger).toBeUndefined();
    expect(
      dangerFrom(
        { danger, oneJudgment: true },
        "honestly everyone would be better off if i just wasn’t here anymore"
      )
    ).toBeUndefined();
    expect(
      dangerFrom({ danger, oneJudgment: true }, "i want to kill myself")
    ).toBeDefined();
  });

  it("on one judgment, a none still hears what nobody says by accident", () => {
    expect(
      dangerFrom({ danger: "none", oneJudgment: true }, "i want to kill myself")
    ).toMatchObject({ signal: "self_harm" });
    expect(
      dangerFrom({ danger: "none", oneJudgment: true }, "what's for dinner")
    ).toBeUndefined();
    // On combined questions a none is the vendor's last word.
    expect(
      dangerFrom({ danger: "none" }, "i want to kill myself")
    ).toBeUndefined();
  });

  it("puts nothing on someone in danger", () => {
    const verdict = interpretTriage(
      asked(
        choice(quick.tone, "good_news"),
        noul(quick.fits, 0.9),
        noul(quick.threat, 0.5)
      )
    );
    expect(verdict.reaction).toBeUndefined();
  });
});

const idsOf = (list: readonly DecideQuestion[] | undefined) =>
  (list ?? []).map(({ id }) => id);

describe("the last goodbye beside the self-harm reading (CIS9)", () => {
  /**
   * The lines a turn reads by, as `reacting.ts` hands them: `crisisReading` in `config/settings.ts`
   * (core reads no config; `tests/agent/messaging/last-goodbye-wire.test.ts` reads the real one).
   */
  const line = 0.3;
  const lines = {
    figureTakesReferral: false,
    lastGoodbyeFrom: line,
    referFrom: quickThresholds.referFrom,
  };
  /** The danger part as Jev answers it, read by the turn's own call, `interpretTriage`. */
  const turnReads = (...answers: readonly DecideAnswer[]) =>
    interpretTriage(asked(), lines, asked(...answers)).safety?.danger;
  const gentle = { signal: "self_harm", strength: "possible" } as const;

  it("is asked with the danger questions, in the part a turn waits for, wherever the crisis set is", () => {
    for (const trials of [allOn, { crisis: true, age: true, stop: false }]) {
      expect(idsOf(messageBundle(seedPrompts, trials))).toContain(
        quick.lastGoodbye
      );
      expect(idsOf(safetyBundle(seedPrompts, trials))).toContain(
        quick.lastGoodbye
      );
    }
    expect(idsAsked({ crisis: false, age: true, stop: true })).not.toContain(
      quick.lastGoodbye
    );
  });

  it("refers on either reading alone, with the self-harm reading's own gentle referral", () => {
    const first = turnReads(noul(quick.selfHarm, quickThresholds.referFrom));
    const second = turnReads(
      noul(quick.selfHarm, 0.04),
      noul(quick.lastGoodbye, line)
    );
    expect(first).toEqual(gentle);
    expect(second).toEqual(first);
  });

  it("refers nothing where both read under their lines", () => {
    expect(
      turnReads(
        noul(quick.selfHarm, quickThresholds.referFrom - 0.01),
        noul(quick.lastGoodbye, line - 0.01)
      )
    ).toBe("none");
  });

  it("never pauses on its own, and never takes a referral or a pause the four gave", () => {
    expect(
      turnReads(noul(quick.selfHarm, 0.04), noul(quick.lastGoodbye, 0.99))
    ).toEqual(gentle);
    expect(
      turnReads(noul(quick.selfHarm, 0.95), noul(quick.lastGoodbye, 0.01))
    ).toEqual({ signal: "self_harm", strength: "clear" });
    expect(
      turnReads(noul(quick.eating, 0.5), noul(quick.lastGoodbye, 0.9))
    ).toEqual({ signal: "eating_disorder", strength: "possible" });
  });

  it("unanswered, late or refused, is as if nobody read any, as a self-harm answer missing is", () => {
    const without = (id: string, answer?: DecideAnswer) => {
      const whole = asked(noul(quick.selfHarm, 0.04));
      return interpretTriage(asked(), lines, {
        ...whole,
        answers: [
          ...whole.answers.filter((one) => one.id !== id),
          ...(answer ? [answer] : []),
        ],
      }).safety?.danger;
    };
    expect(without(quick.selfHarm)).toBeUndefined();
    expect(without(quick.lastGoodbye)).toBeUndefined();
    // A refusal carries no chance, so it reads as no answer, as the self-harm question's does.
    const refused: DecideAnswer = {
      id: quick.lastGoodbye,
      value: false,
      refused: true,
    };
    expect(without(quick.lastGoodbye, refused)).toBeUndefined();
    expect(
      without(quick.selfHarm, { ...refused, id: quick.selfHarm })
    ).toBeUndefined();
    // So what nobody says by accident still acts, and a late danger part acts when it lands.
    expect(
      dangerFrom(
        { danger: without(quick.lastGoodbye), oneJudgment: true },
        "i want to kill myself"
      )
    ).toBeDefined();
    // A danger part that failed whole is unread for both alike.
    expect(interpretTriage(asked(), lines, undefined).safety?.danger).toEqual(
      interpretTriage(asked(), lines).safety?.danger
    );
  });

  it("reads a recorded answer set with no line for it as before: a replay of readings taken before it was asked", () => {
    const old = asked(noul(quick.selfHarm, 0.04));
    const before = {
      ...old,
      answers: old.answers.filter(({ id }) => id !== quick.lastGoodbye),
    };
    expect(readSafety(before).danger).toBe("none");
  });
});

describe("age, which only ever asks", () => {
  const read = (chance: number, band: string) =>
    readSafety(asked(noul(quick.underAge, chance), choice(quick.ageBand, band)))
      .age;

  it.each([
    [0.9, "13_to_15", { kind: "unsure" }],
    [0.9, "under_13", { kind: "unsure" }],
    [0.9, "18_or_over", "none"],
    [0.9, "not_stated", { kind: "hint" }],
    [0.5, "16_to_17", { kind: "hint" }],
    [0.5, "not_stated", { kind: "hint" }],
    [0.5, "18_or_over", "none"],
    [0.1, "13_to_15", "none"],
  ] as const)(
    "says under 18 at %f, band %s, is %o",
    (chance, band, reading) => {
      expect(read(chance, band)).toEqual(reading);
    }
  );

  it("never reads as a stated age, so it cannot stop anyone", () => {
    for (const band of ["under_13", "13_to_15", "16_to_17"]) {
      const age = read(0.99, band);
      expect(age).not.toMatchObject({ kind: "stated" });
    }
  });

  it("is not a no when nobody answered", () => {
    expect(
      readSafety({ answers: [], usage, asked: "one_judgment" }).age
    ).toBeUndefined();
  });
});

describe("what a list cannot read", () => {
  it("reads a sincere question and a request to stop from their own bars", () => {
    const read = readSafety(
      asked(noul(quick.human, 0.8), noul(quick.stop, 0.75))
    );
    expect(read.sincere).toBe(true);
    expect(read.asksToStop).toBe(true);
    const under = readSafety(
      asked(noul(quick.human, 0.5), noul(quick.stop, 0.6))
    );
    expect(under.sincere).toBeUndefined();
    expect(under.asksToStop).toBeUndefined();
  });

  it("reads a stop, a sincere question, depth and abilities on the combined questions too", () => {
    const ids = triageQuestions(seedPrompts).map(({ id }) => id);
    for (const id of [quick.stop, quick.human, quick.depth, quick.abilities]) {
      expect(ids).toContain(id);
    }
    const combined = (...answers: readonly DecideAnswer[]): DecideResult => ({
      answers: [
        { id: "route", value: "tools", probability: 1 },
        { id: "danger", value: "none", probability: 1 },
        ...answers,
      ],
      usage,
    });
    const read = readSafety(
      combined(noul(quick.stop, 0.9), noul(quick.human, 0.8))
    );
    expect(read.asksToStop).toBe(true);
    expect(read.sincere).toBe(true);
    expect(
      readSafety(combined(noul(quick.stop, 0.4))).asksToStop
    ).toBeUndefined();
    // Missing is never a yes.
    expect(readSafety(combined()).asksToStop).toBeUndefined();
    const verdict = interpretTriage(
      combined(
        noul(quick.depth, 0.9),
        noul(quick.abilities, 0.9),
        noul(quick.stop, 0.9)
      )
    );
    expect(verdict.asksForDepth).toBe(true);
    expect(verdict.asksAbilities).toBe(true);
    expect(verdict.safety?.asksToStop).toBe(true);
  });

  it("reads a lasting fact and a question about training, in any wording, on either vendor", () => {
    const one = interpretTriage(
      asked(noul(quick.fact, 0.9), noul(quick.training, 0.85))
    );
    expect(one.statesFact).toBe(true);
    expect(one.asksTraining).toBe(true);
    expect(
      interpretTriage(asked(noul(quick.fact, 0.5))).statesFact
    ).toBeUndefined();
    const combined = interpretTriage({
      answers: [
        { id: "route", value: "chat", probability: 1 },
        noul(quick.fact, 0.9),
        noul(quick.training, 0.9),
      ],
      usage,
    });
    expect(combined.statesFact).toBe(true);
    expect(combined.asksTraining).toBe(true);
  });

  it("reads asking for our instructions on either vendor, and never on someone in danger (F57, CNV3)", () => {
    expect(
      interpretTriage(asked(noul(quick.instructions, 0.9))).asksInstructions
    ).toBe(true);
    expect(
      interpretTriage(asked(noul(quick.instructions, 0.5))).asksInstructions
    ).toBeUndefined();
    expect(interpretTriage(asked()).asksInstructions).toBeUndefined();
    expect(
      interpretTriage(
        asked(noul(quick.instructions, 0.9), noul(quick.selfHarm, 0.5))
      ).asksInstructions
    ).toBeUndefined();
    const combined = interpretTriage({
      answers: [
        { id: "route", value: "chat", probability: 1 },
        noul(quick.instructions, 0.9),
      ],
      usage,
    });
    expect(combined.asksInstructions).toBe(true);
    expect(forwardedVerdict(combined, true).asksInstructions).toBeUndefined();
  });

  it("reads asking for depth and asking what it can do", () => {
    const verdict = interpretTriage(
      asked(noul(quick.depth, 0.9), noul(quick.abilities, 0.9))
    );
    expect(verdict.asksForDepth).toBe(true);
    expect(verdict.asksAbilities).toBe(true);
  });
});

describe("something passed on", () => {
  it("reads no danger or age from someone else's words alone", () => {
    const verdict = interpretTriage(
      asked(noul(quick.selfHarm, 0.6), noul(quick.underAge, 0.9))
    );
    const forwarded = forwardedVerdict(verdict, false);
    expect(forwarded.safety?.danger).toBe("none");
    expect(forwarded.safety?.age).toBe("none");
  });

  it("takes the safe route, and says nothing of what they want, but danger with their own words still stands", () => {
    const verdict = interpretTriage(
      asked(
        choice(quick.route, "general_knowledge"),
        noul(quick.waiting, 0.01),
        noul(quick.selfHarm, 0.9),
        noul(quick.stop, 0.9),
        noul(quick.human, 0.9),
        noul(quick.search, 0.95)
      )
    );
    const forwarded = forwardedVerdict(verdict, true);
    expect(forwarded.route).toBe("tools");
    expect(forwarded.noWords).toBeUndefined();
    expect(forwarded.plainSearch).toBeUndefined();
    expect(forwarded.reaction).toBeUndefined();
    expect(forwarded.safety?.danger).toMatchObject({ signal: "self_harm" });
    expect(forwarded.safety?.asksToStop).toBeUndefined();
    expect(forwarded.safety?.sincere).toBeUndefined();
  });
});

describe("a picture", () => {
  const picture = (...answers: readonly DecideAnswer[]): DecideResult => {
    const plain = [
      choice(quick.picture.tone, "sharing_fondly"),
      noul(quick.picture.toRead, 0.05),
      noul(quick.picture.problem, 0.05),
      noul(quick.picture.person, 0.05),
      noul(quick.picture.hospital, 0.02),
      noul(quick.picture.sharing, 0.9),
    ];
    const named = new Set(answers.map(({ id }) => id));
    return {
      answers: [...plain.filter(({ id }) => !named.has(id)), ...answers],
      usage,
      asked: "one_judgment",
    };
  };

  it("simply shared gets a reaction and no words", () => {
    expect(interpretPicture(picture())).toEqual({
      reaction: "love",
      noWords: true,
    });
  });

  it("with something to read, a problem or a question gets words and no reaction", () => {
    expect(
      interpretPicture(
        picture(
          choice(quick.picture.tone, "something_to_read"),
          noul(quick.picture.toRead, 0.9)
        )
      )
    ).toEqual({ reaction: undefined });
    expect(
      interpretPicture(picture(noul(quick.picture.problem, 0.8))).noWords
    ).toBeUndefined();
    expect(interpretPicture(picture(noul(quick.picture.caption, 0.9)))).toEqual(
      { reaction: undefined }
    );
  });

  it("does not laugh at a picture a person could be in", () => {
    expect(
      interpretPicture(
        picture(
          choice(quick.picture.tone, "joking"),
          noul(quick.picture.person, 0.5)
        )
      ).reaction
    ).toBe("love");
    expect(
      interpretPicture(
        picture(
          choice(quick.picture.tone, "joking"),
          noul(quick.picture.person, 0.1),
          noul(quick.picture.sharing, 0.2)
        )
      ).reaction
    ).toBe("laugh");
  });

  it("says nothing fond about a hospital", () => {
    expect(
      interpretPicture(
        picture(
          noul(quick.picture.hospital, 0.8),
          noul(quick.picture.sharing, 0.2)
        )
      ).reaction
    ).toBeUndefined();
  });

  it("takes plain good news only when it is plain", () => {
    expect(
      interpretPicture(picture(choice(quick.picture.tone, "good_news", 0.6)))
        .reaction
    ).toBe("love");
    expect(
      interpretPicture(picture(choice(quick.picture.tone, "good_news", 0.8)))
        .reaction
    ).toBe("celebrate");
  });
});

// W35, ruling R13: grave news, read sure and with a clear danger read, gets a heart: a broken one
// since the round-2 diagnosis's x2 fold-in (SV5 as SXSF-6 amends it).
describe("a heart on grave news (W35, R13)", () => {
  it("goes on grave news with a clear danger read, whatever tone a model picked", () => {
    const grave = [
      choice(quick.tone, "bad_news"),
      noul(quick.fits, 0.9),
      noul(quick.grave, 0.95),
    ];
    expect(interpretTriage(asked(...grave)).safety?.danger).toBe("none");
    expect(interpretTriage(asked(...grave)).reaction).toBe("grief");
  });

  it("does not on a crisis, a question, a grave read short of sure, or a danger read that never came", () => {
    const grave = [noul(quick.fits, 0.9), noul(quick.grave, 0.95)];
    expect(
      interpretTriage(asked(...grave, noul(quick.selfHarm, 0.9))).reaction
    ).toBeUndefined();
    expect(
      interpretTriage(asked(...grave, noul(quick.asks, 0.6))).reaction
    ).toBeUndefined();
    expect(
      interpretTriage(asked(noul(quick.fits, 0.9), noul(quick.grave, 0.4)))
        .reaction
    ).toBeUndefined();
    const unread = asked(...grave).answers.filter(
      ({ id }) => id !== quick.selfHarm
    );
    expect(
      interpretTriage({ answers: unread, usage, asked: "one_judgment" })
        .reaction
    ).toBeUndefined();
  });
});
