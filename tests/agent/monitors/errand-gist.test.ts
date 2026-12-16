/**
 * fd-fix, OWN194: an errand reply's one-line summary that rephrases the reply is read on the
 * decision layer, as a job's gaps are (OWN182), and said on its clear yes, never lost to the subject
 * line; one with a figure the reply does not write is never asked, and stays out. The mailbox, the
 * screen and the model are stood in for at their boundaries. Made-up replies.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { seedPrompts } from "@tests/helpers/prompts";
import type { DecideRequest, DecideResult } from "@core/ports/llm";
import type { ScreenLike } from "@agent/lib/messaging/screen";

interface State {
  body: string;
  gist: string;
  /** The chance of yes by question id; unset is no answer. */
  chances: Record<string, number>;
  asked: DecideRequest[];
  held: ReadonlySet<string>;
}

const state = vi.hoisted((): State => ({
  body: "",
  gist: "",
  chances: {},
  asked: [],
  held: new Set(),
}));

vi.mock("@db", () => ({ db: {} }));
vi.mock("@compose/production", () => ({
  productionComposition: {
    stackFor: () => ({
      contentScreen: {},
      llm: {
        decide: (request: DecideRequest): Promise<DecideResult> => {
          state.asked.push(request);
          return Promise.resolve({
            answers: request.questions.flatMap(({ id }) => {
              const chance = state.chances[id];
              return chance === undefined
                ? []
                : [{ id, value: chance >= 0.5, probability: chance }];
            }),
            usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
            answeredBy: "typesafe",
          });
        },
      },
    }),
  },
}));
vi.mock("@agent/lib/messaging/screen", async () => ({
  ...(await import("@tests/helpers/background-screen")).backgroundScreen({
    held: (text) => [...state.held].some((words) => text.includes(words)),
  }),
  readThroughScreen: (_screen: ScreenLike, input: { readonly text: string }) =>
    Promise.resolve({
      read: { text: input.text, status: "clean", note: undefined },
      outcome: undefined,
    }),
}));
vi.mock("@agent/lib/google-workspace/client", () => ({
  onConnectedAccount: () =>
    Promise.resolve({
      id: "thread",
      messages: [{ id: "r1", threadId: "thread", body: state.body }],
    }),
}));
vi.mock("@agent/lib/registry/turn", () => ({
  turnPrompts: () => Promise.resolve(seedPrompts),
}));
vi.mock("@agent/lib/registry/call", () => ({
  callPrompts: () => Promise.resolve(seedPrompts),
}));
vi.mock("@agent/lib/messaging/trace", () => ({
  logFailure: () => undefined,
  traceMetric: () => undefined,
  auditLater: () => undefined,
}));

const { gistOf } = await import("@agent/lib/monitors/errand");

const stack = {
  contentScreen: {},
  llm: { complete: () => Promise.resolve({ text: state.gist }) },
};

const gist = () =>
  gistOf({
    // SAFETY: the stand-in has the two ports a gist uses.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a stack's two ports alone.
    stack: stack as never,
    market: "au",
    userId: "user-1",
    subject: "Re: Deposit for the hall",
    message: { id: "r1", threadId: "thread" },
  });

beforeEach(() => {
  state.asked = [];
  state.chances = {};
  state.held = new Set();
  state.body = "Hi, thanks for asking. Deposit: A$200, due before the booking.";
});

describe("an errand reply's summary, read on the decision layer where it rephrases (OWN194)", () => {
  it("says a gist the reply states by form on the line question's clear yes, asking no figure", async () => {
    state.gist = "Deposit: A$200, due before the booking.";
    state.chances = { line_rests_on_facts_1: 0.95 };
    expect(await gist()).toBe(state.gist);
    // What changed (fd-close, the verifier's low): the gist is read once on whether it agrees
    // with the reply, the reply's words handed on as its facts.
    expect(
      state.asked.map(({ questions }) => questions.map(({ id }) => id))
    ).toEqual([["line_rests_on_facts_1"]]);
    expect(JSON.stringify(state.asked[0]?.input)).toContain(
      "Deposit: A$200, due before the booking."
    );
  });

  it("says a true rephrasing on the decision layer's clear yes, the figure asked as what the gist says it is", async () => {
    state.gist = "They need A$200 as a deposit.";
    state.chances = { working_holds_1: 0.95, line_rests_on_facts_1: 0.95 };
    expect(await gist()).toBe(state.gist);
    expect(state.asked).toHaveLength(2);
    const input = JSON.stringify(state.asked[0]?.input);
    expect(input).toContain("They need A$200 as a deposit.");
    expect(input).toContain("Deposit: A$200");
  });

  it.each([
    ["They agreed to 10% off.", "Hi. We can't do 10% off."],
    ["You pay A$200 a month.", "Hi. We pay you A$200 a month."],
    [
      "They'll refund the A$200 deposit.",
      "Hi. We won't refund the A$200 deposit.",
    ],
  ])(
    "leaves out %s where its figures stand by form but the line question says no (fd-close)",
    async (said, reply) => {
      state.body = reply;
      state.gist = said;
      state.chances = { line_rests_on_facts_1: 0.1 };
      expect(await gist()).toBeUndefined();
      expect(state.asked).toHaveLength(1);
      // The same gist, read as agreeing, is said: only the line question's word holds it.
      state.asked = [];
      state.chances = { line_rests_on_facts_1: 0.95 };
      expect(await gist()).toBe(said);
    }
  );

  it.each([
    ["a doubt", { line_rests_on_facts_1: 0.7 }],
    ["no answer", {}],
  ])("leaves a gist out on %s of the line question", async (_, chances) => {
    state.gist = "Deposit: A$200, due before the booking.";
    state.chances = chances;
    expect(await gist()).toBeUndefined();
  });

  it.each([
    ["a no", { working_holds_1: 0.1 }],
    ["a doubt", { working_holds_1: 0.7 }],
    ["no answer", {}],
  ])(
    "leaves the rephrasing out on %s, so the line says the subject",
    async (_, chances) => {
      state.gist = "They need A$200 as a deposit.";
      state.chances = chances;
      expect(await gist()).toBeUndefined();
    }
  );

  it("hands the decision layer only the screen's notice of reply words it held, never the words", async () => {
    state.gist = "They need A$200 as a deposit.";
    state.chances = { working_holds_1: 0.95 };
    state.held = new Set(["Deposit: A$200"]);
    await gist();
    expect(JSON.stringify(state.asked)).not.toContain("Deposit: A$200");
  });

  it("leaves it out where the screen holds the gist's own words", async () => {
    state.gist = "They need A$200 as a deposit.";
    state.chances = { working_holds_1: 0.95 };
    state.held = new Set(["They need A$200"]);
    expect(await gist()).toBeUndefined();
  });

  it("never asks of a gist with a figure the reply does not write, or money in words", async () => {
    state.chances = { working_holds_1: 0.95, claim_stated_1: 0.95 };
    state.gist = "They need A$2,000 as a deposit.";
    expect(await gist()).toBeUndefined();
    state.gist = "They need two hundred dollars as a deposit.";
    expect(await gist()).toBeUndefined();
    expect(state.asked).toEqual([]);
  });
});
