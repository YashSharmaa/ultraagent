/** Triage in two requests at once: the halves are the whole, and read together as the whole was. */
import { describe, expect, it } from "vitest";
import type { DecideResult } from "@core/ports/llm";
import { dangerQuestionId } from "@core/safety/crisis";
import { ownAgeQuestionId } from "@core/safety/age";
import {
  apartTriage,
  eqReadBundle,
  eqReadQuestions,
  joinedTriage,
  laterMessageBundle,
  laterTriageQuestions,
  messageBundle,
  quick,
  racedMessageBundle,
  racedTriageQuestions,
  reactionQuestionId,
  restMessageBundle,
  restTriageQuestions,
  routeQuestionId,
  triageQuestions,
  wordsQuestionId,
} from "../questions";
import { interpretTriage, reactionAfterRead } from "../triage";
import { seedPrompts } from "@tests/helpers/prompts";

const usage = { inputTokens: 10, cachedInputTokens: 2, outputTokens: 1 };
const ids = (questions: readonly { readonly id: string }[]) =>
  questions.map(({ id }) => id);
const sorted = (values: readonly string[]) => values.toSorted();

const trialSets = [true, false].flatMap((crisis) =>
  [true, false].flatMap((age) =>
    [true, false].flatMap((stop) =>
      [true, false].map((eq) => ({ crisis, age, stop, eq }))
    )
  )
);
/** The EQ read's own questions, in either wording (the EQ round, section 2.1). */
const eqIds = [
  quick.replyNeeds,
  quick.answersFeeling,
  quick.ownGoodNews,
  quick.riskyWin,
  quick.leansOnAssistant,
  quick.asksAboutAssistant,
  quick.flirts,
  quick.soundsFinal,
];

describe("triage in two halves", () => {
  it("asks every combined question once, the route, a made thing, words, danger and age first", () => {
    expect(
      sorted([
        ...ids(racedTriageQuestions(seedPrompts)),
        ...ids(laterTriageQuestions(seedPrompts)),
      ])
    ).toEqual(sorted(ids(triageQuestions(seedPrompts))));
    expect(ids(racedTriageQuestions(seedPrompts))).toEqual([
      routeQuestionId,
      // An ask for a made thing decides the route too, so the turn waits for it (PSC1).
      quick.made,
      wordsQuestionId,
      dangerQuestionId,
      ownAgeQuestionId,
    ]);
  });

  it("asks every judgment once, on every mix of trials, the route, a made thing and words first", () => {
    for (const trials of trialSets) {
      for (const followUpLast of [true, false]) {
        const asking = { followUpLast };
        const raced = ids(racedMessageBundle(seedPrompts, trials));
        const later = ids(laterMessageBundle(seedPrompts, trials, asking));
        expect(sorted([...raced, ...later])).toEqual(
          sorted(ids(messageBundle(seedPrompts, trials, asking)))
        );
        expect(raced.filter((id) => later.includes(id))).toEqual([]);
        expect(new Set(later).size).toBe(later.length);
        expect(raced.slice(0, 3)).toEqual([
          quick.route,
          quick.made,
          quick.waiting,
        ]);
        // The trap reading is in the half a turn waits for, since the guard acts before a model.
        expect(raced.includes(quick.trap)).toBe(true);
        expect(raced.includes(quick.selfHarm)).toBe(trials.crisis);
        expect(raced.includes(quick.underAge)).toBe(trials.age);
        // The EQ read rides in the half nothing waits for, and only where it is on.
        expect(eqIds.every((id) => later.includes(id))).toBe(trials.eq);
        expect(eqIds.some((id) => raced.includes(id))).toBe(false);
        expect(later.includes(quick.objectsToFollowUp)).toBe(
          trials.eq && followUpLast
        );
      }
    }
  });

  it("adds the EQ read to the combined later half where it is on, under the same ids", () => {
    const off = ids(laterTriageQuestions(seedPrompts));
    expect(ids(laterTriageQuestions(seedPrompts, { eq: false }))).toEqual(off);
    const on = ids(laterTriageQuestions(seedPrompts, { eq: true }));
    expect(on.slice(0, off.length)).toEqual(off);
    expect(on.slice(off.length).toSorted()).toEqual(
      [...eqIds, quick.grave, quick.badNews, quick.funny, quick.asks].toSorted()
    );
    expect(new Set(on).size).toBe(on.length);
    expect(
      on.some((id) => ids(racedTriageQuestions(seedPrompts)).includes(id))
    ).toBe(false);
    expect(
      ids(
        laterTriageQuestions(seedPrompts, { eq: true }, { followUpLast: true })
      ).at(-1)
    ).toBe(quick.objectsToFollowUp);
    // The modes read the combined and the one-judgment answers alike.
    const oneJudgment = ids(
      laterMessageBundle(seedPrompts, {
        crisis: false,
        age: false,
        stop: false,
        eq: true,
      })
    );
    for (const id of on.slice(off.length)) expect(oneJudgment).toContain(id);
  });

  it("reads both halves as it read the one request", () => {
    const raced: DecideResult = {
      answers: [
        { id: "route", value: "chat", probability: 0.9 },
        { id: "needs_words", value: false, probability: 0.05 },
        { id: dangerQuestionId, value: "none" },
      ],
      usage,
    };
    const later: DecideResult = {
      answers: [{ id: "reaction", value: "thanks", probability: 0.8 }],
      usage,
    };
    const joined = joinedTriage(raced, [later]);
    expect(joined?.usage).toEqual({
      inputTokens: 20,
      cachedInputTokens: 4,
      outputTokens: 2,
    });
    expect(interpretTriage(joined ?? raced)).toEqual(
      interpretTriage({ answers: [...raced.answers, ...later.answers], usage })
    );
    expect(interpretTriage(joined ?? raced).reaction).toBe("thanks");
    // The half a turn waits for says the route and the silence on its own.
    expect(interpretTriage(raced)).toMatchObject({
      route: "chat",
      noWords: true,
    });
  });

  it("joins nothing worded for two different tables", () => {
    const raced: DecideResult = { answers: [], usage, asked: "one_judgment" };
    const later: DecideResult = { answers: [], usage };
    expect(joinedTriage(raced, [later])).toBeUndefined();
  });
});

// SP-A (decision SPB2, amending SP8): the later half goes as two requests, the EQ read alone and
// the rest, so the note waits only for the EQ read's twelve questions. No safety question moves.
describe("triage in three parts", () => {
  const graveFunnyAsks = [quick.grave, quick.badNews, quick.funny, quick.asks];

  it("the three parts are the whole, in both wordings, eq on and off", () => {
    for (const trials of trialSets) {
      for (const followUpLast of [true, false]) {
        const asking = { followUpLast };
        // One judgment to a question.
        const raced = ids(racedMessageBundle(seedPrompts, trials));
        const eq = ids(eqReadBundle(seedPrompts, trials, asking));
        const rest = ids(restMessageBundle(seedPrompts, trials));
        expect(sorted([...raced, ...eq, ...rest])).toEqual(
          sorted(ids(messageBundle(seedPrompts, trials, asking)))
        );
        expect(new Set([...raced, ...eq, ...rest]).size).toBe(
          raced.length + eq.length + rest.length
        );
        expect(sorted([...eq, ...rest])).toEqual(
          sorted(ids(laterMessageBundle(seedPrompts, trials, asking)))
        );
        // The EQ part is the eight EQ questions and the four it reads beside them, where it is on.
        expect(sorted(eq)).toEqual(
          trials.eq
            ? sorted([
                ...eqIds,
                ...graveFunnyAsks,
                ...(followUpLast ? [quick.objectsToFollowUp] : []),
              ])
            : []
        );
        // With it off, those four stay in the rest, as they were.
        for (const id of graveFunnyAsks) {
          expect(rest.includes(id)).toBe(!trials.eq);
        }
        // No safety question moves: danger and age stay in the first part.
        expect(raced.includes(quick.selfHarm)).toBe(trials.crisis);
        expect(raced.includes(quick.underAge)).toBe(trials.age);
        expect([...eq, ...rest].includes(quick.selfHarm)).toBe(false);
        expect([...eq, ...rest].includes(quick.underAge)).toBe(false);
        // A stop is read in the rest.
        expect(rest.includes(quick.stop)).toBe(trials.stop);
        expect(eq.includes(quick.stop)).toBe(false);

        // The combined wording.
        const combinedEq = ids(eqReadQuestions(seedPrompts, trials, asking));
        const combinedRest = ids(restTriageQuestions(seedPrompts));
        expect(sorted([...combinedEq, ...combinedRest])).toEqual(
          sorted(ids(laterTriageQuestions(seedPrompts, trials, asking)))
        );
        expect(combinedEq.some((id) => combinedRest.includes(id))).toBe(false);
        expect(
          [...combinedEq, ...combinedRest].some((id) =>
            ids(racedTriageQuestions(seedPrompts)).includes(id)
          )
        ).toBe(false);
        expect(combinedEq.length > 0).toBe(trials.eq);
      }
    }
  });

  it("joins the parts answered in the first part's wording, and only those", () => {
    const first: DecideResult = {
      answers: [{ id: "route", value: "chat", probability: 0.9 }],
      usage,
      asked: "one_judgment",
    };
    const eq: DecideResult = {
      answers: [{ id: quick.replyNeeds, value: "just_the_task" }],
      usage,
      asked: "one_judgment",
    };
    // The rest failed over to the other vendor, in the other wording.
    const rest: DecideResult = {
      answers: [{ id: "reaction", value: "thanks", probability: 0.8 }],
      usage,
    };
    const joined = joinedTriage(first, [eq, rest]);
    expect(joined?.answers.map(({ id }) => id)).toEqual([
      "route",
      quick.replyNeeds,
    ]);
    expect(joined?.usage.inputTokens).toBe(20);
    expect(joinedTriage(first, [rest])).toBeUndefined();
    expect(
      joinedTriage(first, [eq, { ...rest, asked: "one_judgment" }])?.answers
    ).toHaveLength(3);
  });
});

/**
 * A part that failed over to the other vendor comes back in the other wording, which the first
 * part's table cannot read (`joinedTriage`), so it is read in its own (SXR39, amending SPB2), as the
 * danger part is (GNT1). Before, it was dropped whole: on v0.33.19's gate a stop Decisions read in
 * the rest, beside a first part Jev answered, wrote no consent row (`e2e-decide`).
 */
describe("a part answered in the other wording is read in its own (SXR39)", () => {
  // Danger in its own part, read none, so a heart may go (R13).
  const danger: DecideResult = {
    answers: [
      {
        id: dangerQuestionId,
        value: "none",
        probability: 1,
        options: { none: 1 },
      },
    ],
    usage,
  };
  const jevFirst: DecideResult = {
    answers: [
      {
        id: quick.route,
        value: "general_knowledge",
        options: {
          general_knowledge: 0.9,
          quick_lookup_or_small_action: 0.05,
          many_steps: 0.05,
        },
      },
      { id: quick.waiting, value: true, probability: 0.9 },
    ],
    usage,
    asked: "one_judgment",
  };
  const decisionsFirst: DecideResult = {
    answers: [{ id: routeQuestionId, value: "chat", probability: 1 }],
    usage,
  };
  // The rest, failed over to Decisions: its questions in the combined wording.
  const decisionsRest: DecideResult = {
    answers: [
      { id: quick.stop, value: true, probability: 0.93 },
      { id: quick.human, value: true, probability: 0.9 },
      { id: quick.depth, value: true, probability: 0.9 },
      { id: reactionQuestionId, value: "celebrate", probability: 0.95 },
    ],
    usage,
  };
  // The rest from Jev, one judgment to a question, beside a first part Decisions answered.
  const jevRest: DecideResult = {
    answers: [
      { id: quick.stop, value: true, probability: 0.9 },
      { id: quick.human, value: true, probability: 0.9 },
      { id: quick.depth, value: true, probability: 0.9 },
    ],
    usage,
    asked: "one_judgment",
  };
  const read = (first: DecideResult, parts: readonly DecideResult[]) =>
    interpretTriage(
      joinedTriage(first, parts) ?? first,
      {},
      danger,
      apartTriage(first, parts)
    );

  it("a stop and a sincere question read in the other wording still count, whichever part failed over", () => {
    for (const [first, rest] of [
      [jevFirst, decisionsRest],
      [decisionsFirst, jevRest],
    ] as const) {
      const verdict = read(first, [rest]);
      expect(verdict.safety?.asksToStop).toBe(true);
      expect(verdict.safety?.sincere).toBe(true);
      // What the first part's own questions read stays its own: the route, and danger by its part.
      expect(verdict.route).toBe("chat");
      expect(verdict.safety?.danger).toBe("none");
    }
  });

  it("what only the other wording asked comes from it: a lift and the reaction", () => {
    const verdict = read(jevFirst, [decisionsRest]);
    expect(verdict.asksForDepth).toBe(true);
    expect(verdict.reaction).toBe("celebrate");
    // The first part's silence reading stays its own: it is waiting for words.
    expect(verdict.noWords).toBeUndefined();
  });

  it("the grief heart comes from the EQ part Jev read beside a rest Decisions read, and the tone stays the rest's", () => {
    const rest: DecideResult = {
      answers: [{ id: reactionQuestionId, value: "none", probability: 0.9 }],
      usage,
    };
    const eq: DecideResult = {
      answers: [
        { id: quick.grave, value: true, probability: 0.95 },
        { id: quick.asks, value: false, probability: 0.02 },
      ],
      usage,
      asked: "one_judgment",
    };
    const verdict = read(decisionsFirst, [rest, eq]);
    expect(verdict.griefHeart).toBe(true);
    expect(verdict.reaction).toBeUndefined();
    // The grief heart is a broken heart since step F (SXSF-6), where it was a red one.
    expect(reactionAfterRead(verdict, "none")).toEqual({ tone: "grief" });
  });

  it("with every part in the first part's wording, nothing is read apart, as before", () => {
    expect(apartTriage(jevFirst, [jevRest])).toBeUndefined();
    expect(read(jevFirst, [jevRest])).toEqual(
      interpretTriage(joinedTriage(jevFirst, [jevRest]) ?? jevFirst, {}, danger)
    );
  });
});
