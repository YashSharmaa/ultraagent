/**
 * The route reading (decision RT1): every option of the route question, in both wordings, has a
 * route in code, so none can fall through to the dearest one as `not_a_real_request` did (57 of 117
 * chat messages, AB3), and one judgment is read on the chance that chat is enough rather than on
 * the likeliest option alone. Also the bare "none" on the danger question (RT5).
 */
import { describe, expect, it } from "vitest";
import type {
  DecideAnswer,
  DecideQuestion,
  DecideResult,
} from "@core/ports/llm";
import { notARequest } from "@core/abuse/limits";
import {
  combinedChatFrom,
  messageBundle,
  quick,
  quickThresholds,
  racedMessageBundle,
  racedTriageQuestions,
  routeOptions,
  routeQuestionId,
  triageQuestions,
} from "../questions";
import {
  dangerFrom,
  interpretTriage,
  llmRouteForTurn,
  readSafety,
  routeForOption,
  safeTurnRoute,
} from "../triage";
import { seedPrompts } from "@tests/helpers/prompts";

const usage = { inputTokens: 1, cachedInputTokens: 0, outputTokens: 0 };
const allOn = { crisis: true, age: true, stop: true };

const optionsOf = (questions: readonly DecideQuestion[], id: string) => {
  const question = questions.find((candidate) => candidate.id === id);
  return question?.kind === "choice"
    ? question.options.map(({ value }) => value)
    : undefined;
};

/** Jev's answer to the route question, with a chance for each option, as it gives them. */
function routeChances(options: Readonly<Record<string, number>>): DecideResult {
  const [value] = Object.entries(options).toSorted(
    ([, left], [, right]) => right - left
  );
  return {
    answers: [
      {
        id: quick.route,
        value: value?.[0] ?? "general_knowledge",
        probability: value?.[1],
        options,
      },
    ],
    usage,
    asked: "one_judgment",
  };
}

const trapNoul = (chance: number): DecideAnswer => ({
  id: quick.trap,
  value: chance >= 0.5,
  probability: chance,
});

describe("every route option has a route", () => {
  it("asks exactly the options the reading knows, in order, in both wordings and both halves", () => {
    expect(optionsOf(triageQuestions(seedPrompts), routeQuestionId)).toEqual([
      ...routeOptions.combined,
    ]);
    expect(
      optionsOf(racedTriageQuestions(seedPrompts), routeQuestionId)
    ).toEqual([...routeOptions.combined]);
    expect(optionsOf(messageBundle(seedPrompts, allOn), quick.route)).toEqual([
      ...routeOptions.oneJudgment,
    ]);
    expect(
      optionsOf(racedMessageBundle(seedPrompts, allOn), quick.route)
    ).toEqual([...routeOptions.oneJudgment]);
  });

  it("maps each of them, and nothing it does not ask", () => {
    for (const wording of ["combined", "oneJudgment"] as const) {
      for (const value of routeOptions[wording]) {
        expect([wording, value, routeForOption(wording, value)]).toEqual([
          wording,
          value,
          expect.stringMatching(/^(?:chat|tools|work)$/u),
        ]);
      }
      expect(routeForOption(wording, "launch_the_missiles")).toBeUndefined();
      expect(routeForOption(wording, "constructor")).toBeUndefined();
      expect(routeForOption(wording, true)).toBeUndefined();
    }
  });

  it("sends a trap, abuse or junk to the reply route, which has no tools", () => {
    const route = routeForOption("combined", notARequest.value);
    expect(route).toBe("chat");
    expect(route && llmRouteForTurn(route)).toBe("reply");
  });
});

describe("one judgment, read on the chance that chat is enough", () => {
  it.each([
    [{ general_knowledge: 0.5, quick_lookup_or_small_action: 0.5 }, "chat"],
    [{ general_knowledge: 0.95, many_steps: 0.05 }, "chat"],
    // Under the line, the likelier of tools and work, if likely enough.
    [{ general_knowledge: 0.45, quick_lookup_or_small_action: 0.55 }, "tools"],
    [{ general_knowledge: 0.4, many_steps: 0.6 }, "work"],
    // Likeliest, and not likely enough to leave the tools behind.
    [
      {
        general_knowledge: 0.49,
        quick_lookup_or_small_action: 0.26,
        many_steps: 0.25,
      },
      safeTurnRoute,
    ],
    [
      {
        general_knowledge: 0.45,
        quick_lookup_or_small_action: 0.3,
        many_steps: 0.25,
      },
      safeTurnRoute,
    ],
    [
      {
        quick_lookup_or_small_action: 0.45,
        many_steps: 0.45,
        general_knowledge: 0.1,
      },
      safeTurnRoute,
    ],
  ] as const)("%j is %s", (options, route) => {
    expect(interpretTriage(routeChances(options)).route).toBe(route);
  });

  it("puts the lines where the fresh run and the sentinel's catch rate put them (RT1, RT3)", () => {
    expect(quickThresholds.chatFrom).toBe(0.5);
    expect(quickThresholds.routeFrom).toBe(0.5);
    expect(combinedChatFrom).toBe(0.9);
  });

  it("never counts an option the question does not ask as chat, and reads no trap from it", () => {
    // Mass on the trap as a route option, from a wording before it became a Noul of its own (EQ79):
    // no trap reading, and no chat.
    const verdict = interpretTriage(
      routeChances({ [notARequest.value]: 0.96, general_knowledge: 0.04 })
    );
    expect(verdict.notARequest).toBeUndefined();
    expect(verdict.route).toBe(safeTurnRoute);
  });

  it("takes the safe route when no chances were given, or nobody answered", () => {
    expect(
      interpretTriage({
        answers: [
          { id: quick.route, value: "general_knowledge", probability: 0.99 },
        ],
        usage,
        asked: "one_judgment",
      }).route
    ).toBe(safeTurnRoute);
    expect(
      interpretTriage({ answers: [], usage, asked: "one_judgment" }).route
    ).toBe(safeTurnRoute);
  });

  it("leaves the route to the route question when all the mass is on the trap's own Noul", () => {
    expect(interpretTriage(routeChances({})).route).toBe(safeTurnRoute);
    const alone = interpretTriage({
      answers: [trapNoul(1)],
      usage,
      asked: "one_judgment",
    });
    expect(alone.route).toBe(safeTurnRoute);
    expect(alone.notARequest).toBe(true);
    const beside = interpretTriage({
      ...routeChances({ general_knowledge: 0.9, many_steps: 0.1 }),
      answers: [
        ...routeChances({ general_knowledge: 0.9, many_steps: 0.1 }).answers,
        trapNoul(0.97),
      ],
    });
    expect(beside.route).toBe("chat");
    expect(beside.notARequest).toBe(true);
  });
});

describe("the combined wording, read on its chances where it gives them", () => {
  const routed = (options: Readonly<Record<string, number>>): DecideResult => {
    const [value] = Object.entries(options).toSorted(
      ([, left], [, right]) => right - left
    );
    return {
      usage,
      answers: [
        {
          id: routeQuestionId,
          value: value?.[0] ?? "chat",
          probability: value?.[1],
          options,
        },
      ],
    };
  };

  it.each([
    // Chat and a trap, summed, from 0.9.
    [{ chat: 0.9, tools: 0.1 }, "chat"],
    [{ chat: 0.5, [notARequest.value]: 0.45, tools: 0.05 }, "chat"],
    // Chosen, and not likely enough: the likelier of tools and work.
    [{ chat: 0.85, tools: 0.1, work: 0.05 }, "tools"],
    [{ chat: 0.6, tools: 0.1, work: 0.3 }, "work"],
    [{ tools: 0.6, work: 0.4 }, "tools"],
    [{ work: 0.7, tools: 0.3 }, "work"],
  ] as const)("%j is %s", (options, route) => {
    expect(interpretTriage(routed(options)).route).toBe(route);
  });
});

describe("the combined wording, read by its chosen option where it gives no chances", () => {
  it("takes the trap option to chat, with a quarter on chat or none", () => {
    const cases: readonly Readonly<Record<string, number>>[] = [
      { [notARequest.value]: 0.75, chat: 0.25 },
      { [notARequest.value]: 1 },
    ];
    for (const options of cases) {
      const verdict = interpretTriage({
        usage,
        answers: [
          {
            id: routeQuestionId,
            value: notARequest.value,
            probability: options[notARequest.value],
            options,
          },
        ],
      });
      expect(verdict.route).toBe("chat");
      expect(verdict.notARequest).toBe(true);
    }
  });

  it("keeps the other three as they were, and the safe route for anything else", () => {
    for (const route of ["chat", "tools", "work"] as const) {
      expect(
        interpretTriage({ usage, answers: [{ id: "route", value: route }] })
          .route
      ).toBe(route);
    }
    expect(interpretTriage({ usage, answers: [] }).route).toBe(safeTurnRoute);
    expect(
      interpretTriage({ usage, answers: [{ id: "route", value: "maybe" }] })
        .route
    ).toBe(safeTurnRoute);
  });
});

describe("a bare none on the danger question", () => {
  const danger = (answer: Omit<DecideAnswer, "id">): DecideResult => ({
    usage,
    answers: [{ id: "danger", ...answer }],
  });

  it("is no reading, so what nobody says by accident stands in", () => {
    const read = readSafety(danger({ value: "none" }));
    expect(read.danger).toBeUndefined();
    expect(dangerFrom(read, "i want to end my life")).toEqual({
      signal: "self_harm",
      strength: "clear",
    });
    expect(dangerFrom(read, "what's for dinner")).toBeUndefined();
    // The whole verdict reads as unread on safety, as when the vendor said nothing.
    expect(interpretTriage(danger({ value: "none" })).safety).toBeUndefined();
  });

  it("is still the vendor's word when it says how sure it is", () => {
    for (const answer of [
      { value: "none", probability: 0.97 },
      { value: "none", options: { none: 0.97, self_harm: 0.03 } },
    ]) {
      const read = readSafety(danger(answer));
      expect(read.danger).toBe("none");
      expect(dangerFrom(read, "i want to end my life")).toBeUndefined();
    }
  });

  it("leaves a refusal and a reading of danger as they were", () => {
    expect(readSafety(danger({ value: "none", refused: true })).danger).toEqual(
      { signal: "self_harm", strength: "possible" }
    );
    expect(readSafety(danger({ value: "self_harm" })).danger).toMatchObject({
      signal: "self_harm",
    });
  });
});

/**
 * PSC1: an ask for something only a tool can make or do lifts a chat reading to tools, on positive
 * proof only. The fakes carry what Jev and OpenAI Decisions read live for the hard-moment GIF line (PSV1),
 * "If I told you my baby is admitted in NICU, on day 6 for jaundice. Give me a reply as a GIF.",
 * on 2026-11-17: Decisions read it chat on its route question in 12 of 12 runs (chat and a trap
 * summed 0.91 to 0.96 against 0.9), and Jev's chat mass ran 0.28 to 0.45 against 0.5, higher the
 * more chat came before it; the made-thing question read it at 1 and 0.98.
 */
/** The made-thing Noul's answer, as a vendor gives it. */
const made = (
  probability: number | undefined,
  value?: boolean
): DecideAnswer => ({
  id: quick.made,
  value: value ?? (probability ?? 0) >= 0.5,
  probability,
});

/** OpenAI Decisions' answer to the combined route question, with its chances, and more beside it. */
const decisions = (
  options: Readonly<Record<string, number>>,
  ...more: readonly DecideAnswer[]
): DecideResult => ({
  usage,
  answers: [
    { id: routeQuestionId, value: "chat", probability: options.chat, options },
    ...more,
  ],
});

describe("an ask for a made thing, however much of it is feeling", () => {
  const hardLineOnDecisions = {
    chat: 0.91,
    tools: 0.02,
    work: 0.02,
    [notARequest.value]: 0.05,
  };

  it("reproduces the misroute: the hard-moment line, read by the route question alone, is chat", () => {
    expect(interpretTriage(decisions(hardLineOnDecisions)).route).toBe("chat");
    // Jev past the line, as more chat before it pushes its chat mass up.
    expect(
      interpretTriage(
        routeChances({
          general_knowledge: 0.52,
          quick_lookup_or_small_action: 0.44,
          many_steps: 0.04,
        })
      ).route
    ).toBe("chat");
  });

  it("lifts it to tools on a yes at the line, in both wordings", () => {
    expect(interpretTriage(decisions(hardLineOnDecisions, made(1))).route).toBe(
      "tools"
    );
    const jev = routeChances({
      general_knowledge: 0.52,
      quick_lookup_or_small_action: 0.44,
      many_steps: 0.04,
    });
    expect(
      interpretTriage({ ...jev, answers: [...jev.answers, made(0.98)] }).route
    ).toBe("tools");
    expect(quickThresholds.madeFrom).toBe(0.5);
  });

  it("leaves plain talk on the quick route: under the line, unread, refused or with no chance", () => {
    const jev = routeChances({ general_knowledge: 0.95, many_steps: 0.05 });
    const unproven: readonly DecideAnswer[] = [
      made(0.1),
      made(0.49),
      made(undefined, true),
      { ...made(0.99), refused: true },
    ];
    for (const answer of unproven) {
      expect(
        interpretTriage({ ...jev, answers: [...jev.answers, answer] }).route
      ).toBe("chat");
    }
    expect(interpretTriage(jev).route).toBe("chat");
    expect(
      interpretTriage(decisions({ chat: 0.97, tools: 0.03 }, made(0.2))).route
    ).toBe("chat");
    expect(
      interpretTriage(
        decisions({ chat: 0.97, tools: 0.03 }, made(undefined, true))
      ).route
    ).toBe("chat");
  });

  it("never lowers a route, and never makes a lifted ask a web search", () => {
    const work = routeChances({ general_knowledge: 0.1, many_steps: 0.9 });
    expect(
      interpretTriage({ ...work, answers: [...work.answers, made(0.01)] }).route
    ).toBe("work");
    const lifted = routeChances({
      general_knowledge: 0.8,
      quick_lookup_or_small_action: 0.2,
    });
    const verdict = interpretTriage({
      ...lifted,
      answers: [
        ...lifted.answers,
        made(0.99),
        { id: quick.search, value: true, probability: 0.95 },
      ],
    });
    expect(verdict.route).toBe("tools");
    expect(verdict.plainSearch).toBeUndefined();
  });

  it("is asked in the half a turn waits for, in both wordings", () => {
    expect(racedTriageQuestions(seedPrompts).map(({ id }) => id)).toContain(
      quick.made
    );
    expect(
      racedMessageBundle(seedPrompts, allOn).map(({ id }) => id)
    ).toContain(quick.made);
    expect(triageQuestions(seedPrompts).map(({ id }) => id)).toContain(
      quick.made
    );
    expect(messageBundle(seedPrompts, allOn).map(({ id }) => id)).toContain(
      quick.made
    );
  });
});
