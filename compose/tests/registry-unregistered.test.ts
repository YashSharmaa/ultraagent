/**
 * The prompt registry's runtime gate (design 5.3, decision PRG20): every model call counts the
 * texts it carries that came in as plain words rather than as registered text, by kind, through the
 * real gate, and the call still goes on. A count, never a word: batch 6 turns it into a refusal.
 */
import { describe, expect, it, vi } from "vitest";
import { seedPrompts } from "@tests/helpers/prompts";
import { z } from "zod";
import { createComposition } from "@compose/stack";
import { defineAdapter } from "@core/ports/common";
import type { Ctl } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import type {
  DecideQuestion,
  LlmMessage,
  LlmPort,
  LlmTool,
  ModelCallInspection,
} from "@core/ports/llm";
import { createRouteModel } from "@core/ports/llm-route/model";
import { sessionWordsDigest } from "@core/ports/session-words";

/** A ledger key for these calls, as the composition derives one: 32 bytes (PRG266). */
const ledgerKey = Uint8Array.from({ length: 32 }, (_, index) => index + 1);
/** One paragraph's keyed digest, as the gate hands the route its digest (PRG266). */
const digestOf = (words: string) => sessionWordsDigest(ledgerKey, words);
import { llmRouteSpecSchema } from "@core/control-plane/types";
import type { MetricLabels } from "@core/ports/telemetry";
import { closeCounterLabels } from "@core/telemetry/counters";
import { testHandling, testPlane } from "@tests/helpers/control-plane";
import { fixturePrompts, fixtureText } from "@tests/helpers/registered-text";
import { testQuestion } from "@tests/helpers/questions";

const fakeVendorModel = {
  specificationVersion: "v3",
  provider: "fake",
  modelId: "fake",
  supportedUrls: {},
  doStream: () => Promise.reject(new Error("unused")),
  doGenerate: () =>
    Promise.resolve({
      content: [],
      finishReason: { unified: "stop" },
      usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } },
    }),
};

/**
 * What a bound model's framework call hands the gate: three system parts and two described tools,
 * and on a session no person writes into, the two messages our code sent it (PRG225), by digest,
 * which no ledger in this composition holds (PRG246).
 */
const framedCall = (noPerson: boolean): ModelCallInspection => ({
  features: [],
  hostedTools: [],
  tools: ["look", "spend"],
  codeTexts: {
    system: 3,
    describedTools: ["look", "spend"],
    session: noPerson
      ? [
          digestOf("They asked: a kettle."),
          digestOf("Carry on with that in mind."),
        ]
      : [],
    // A person's own turn's texts, which this case's calls carry none of (PRG257).
    person: [],
  },
});

function compose() {
  const calls: string[] = [];
  const port: LlmPort = {
    decide: (request) => {
      calls.push("decide");
      return Promise.resolve({
        answers: request.questions.map((question) => ({
          id: question.id,
          value: true,
          probability: 0.9,
        })),
        usage: { inputTokens: 1, cachedInputTokens: 0, outputTokens: 0 },
      });
    },
    complete: () => {
      calls.push("complete");
      return Promise.resolve({
        text: "done",
        toolCalls: [],
        usage: { inputTokens: 1, cachedInputTokens: 0, outputTokens: 1 },
        finishReason: "stop",
      });
    },
    // A bound model, as the root's turns, the code agent and the default provider bind one: the
    // framework's call is admitted by the gate before it goes, as the route model admits it.
    runtimeModel: async (request) => {
      calls.push("runtimeModel");
      await request.admitCall?.(framedCall(request.noPerson === true));
      return {
        model: { provider: "fake", modelId: "fake" },
        modelContextWindowTokens: 1000,
        reasoning: "none",
        modelOptions: {},
      };
    },
  };
  const fake: AdapterFor<"llm"> = defineAdapter({
    handling: testHandling("llm-a", "llm"),
    create: () => port,
  });
  const composition = createComposition({
    // Both of the bound call's tools are listed reads, so only a grant takes one off.
    file: testPlane((input) => {
      input.tools = {
        look: { effectClass: "read", reads: "own" },
        spend: { effectClass: "read", reads: "own" },
      };
    }),
    registry: [fake],
    readEnv: () => undefined,
    production: false,
    // The test words its own questions and texts as fixtures, which the gate holds here alone
    // (decision PRG95).
    measuredPrompts: fixturePrompts,
  });
  const points: { value: number; labels: MetricLabels }[] = [];
  vi.spyOn(composition.telemetry, "metric").mockImplementation(
    (name, value, labels = {}) => {
      if (name === "registry.unregistered") points.push({ value, labels });
    }
  );
  return { calls, points, llm: composition.stackFor("us").llm };
}

const ctl = (): Ctl => ({
  market: "us",
  signal: AbortSignal.timeout(10_000),
});

const text = (words: string) => [{ type: "text" as const, text: words }];

/**
 * A system message with plain words, as one comes round the type that has refused them since batch
 * 2 (PRG40): by `any`, which this stands in for, unchecked. The gate is what catches it.
 */
const roundTheType = (words: string) =>
  z.custom<LlmMessage>().parse({ role: "system", content: text(words) });

/**
 * A `complete()` tool described in plain words, as one comes round the type that has refused them
 * since the registry release's fix (PRG214): by `any`, which this stands in for, unchecked.
 */
const describedRoundTheType = (name: string, words: string) =>
  z.custom<LlmTool>().parse({ name, description: words, parameters: {} });

describe("the registry's runtime gate", () => {
  it("counts a call's system parts and tool descriptions that are plain words, and refuses the call (PRG197, PRG211)", async () => {
    const { calls, points, llm } = compose();
    const sent = llm.complete(
      {
        route: "reply",
        messages: [
          roundTheType("Answer briefly."),
          roundTheType("Never name a vendor."),
          // Registered text is what the type takes, and is never counted.
          {
            role: "system",
            content: [
              { type: "text", text: fixtureText("gate", "Registered.") },
            ],
          },
          // A person's words are data, not the code's: never counted.
          { role: "user", content: text("what's on today") },
        ],
        tools: [describedRoundTheType("look", "Look it up.")],
      },
      ctl()
    );
    await expect(sent).rejects.toThrow(/not the prompt registry's/u);
    expect(calls).toEqual([]);
    expect(points.map(({ value, labels }) => [labels.kind, value])).toEqual([
      ["system", 2],
      ["tool", 1],
    ]);
    for (const { labels } of points) {
      expect(closeCounterLabels("registry.unregistered", labels)).toMatchObject(
        { notAllowed: 0, offList: 0 }
      );
    }
  });

  it("refuses a call whose one plain text is a tool's description, and sends one the registry described (PRG214)", async () => {
    const { calls, points, llm } = compose();
    const asked = { role: "user" as const, content: text("what's on today") };
    await expect(
      llm.complete(
        {
          route: "reply",
          messages: [asked],
          tools: [describedRoundTheType("look", "Look it up.")],
        },
        ctl()
      )
    ).rejects.toThrow(/not the prompt registry's/u);
    expect(calls).toEqual([]);
    expect(points.map(({ value, labels }) => [labels.kind, value])).toEqual([
      ["tool", 1],
    ]);
    // The same tool, its words the registry's, goes and counts nothing.
    await llm.complete(
      {
        route: "reply",
        messages: [asked],
        tools: [
          {
            name: "look",
            description: fixtureText("gate", "Registered."),
            parameters: {},
          },
        ],
      },
      ctl()
    );
    expect(calls).toEqual(["complete"]);
    expect(points).toHaveLength(1);
  });

  it("counts no word of a quick question, which is registered text by type (PRG81)", async () => {
    const { calls, points, llm } = compose();
    await llm.decide(
      {
        route: "reply",
        input: [{ role: "user", content: text("draft me a note") }],
        holdsNoPersonWords: true,
        questions: [
          testQuestion({
            id: "signs",
            kind: "predicate",
            prompt: "Will they sign it?",
            whenTrue: "Theirs.",
            whenFalse: "Someone else's.",
          }),
          testQuestion({
            id: "tone",
            kind: "choice",
            prompt: "Which tone?",
            options: [
              { value: "warm", description: "Warm." },
              { value: "plain" },
            ],
          }),
        ],
      },
      ctl()
    );
    expect(calls).toEqual(["decide"]);
    expect(points).toEqual([]);
  });

  it("still counts a question's plain words that reached it past the type, and refuses the call (PRG197, PRG211)", async () => {
    const { calls, points, llm } = compose();
    // Plain words where registered text belongs, as a caller through `any` would hand them: a
    // parse that checks nothing gives the question's type to whatever it is handed.
    const plain = z
      .custom<DecideQuestion>(() => true)
      .parse({
        id: "signs",
        kind: "predicate",
        prompt: "Will they sign it?",
        whenTrue: "Theirs.",
        whenFalse: "Someone else's.",
      });
    await expect(
      llm.decide(
        {
          route: "reply",
          input: [{ role: "user", content: text("draft me a note") }],
          holdsNoPersonWords: true,
          questions: [plain],
        },
        ctl()
      )
    ).rejects.toThrow(/not the prompt registry's/u);
    expect(calls).toEqual([]);
    expect(points.map(({ value, labels }) => [labels.kind, value])).toEqual([
      ["question", 3],
    ]);
  });

  it("counts a bound model's call too: its system parts, and the descriptions of the tools it keeps", async () => {
    const { calls, points, llm } = compose();
    await llm.runtimeModel(
      { route: "coordinator", withoutTools: ["spend"] },
      ctl()
    );
    expect(calls).toEqual(["runtimeModel"]);
    // `spend` is not this caller's to hold, so it comes off the call and its words never go.
    expect(points.map(({ value, labels }) => [labels.kind, value])).toEqual([
      ["system", 3],
      ["tool", 1],
    ]);
    for (const { labels } of points) {
      expect(labels).toMatchObject({ market: "us" });
      expect(closeCounterLabels("registry.unregistered", labels)).toMatchObject(
        { notAllowed: 0, offList: 0 }
      );
    }
  });

  it("counts the messages our code sent a session no person writes into, on its bound model's call (PRG225)", async () => {
    const { calls, points, llm } = compose();
    await llm.runtimeModel(
      { route: "coordinator", noPerson: true, withoutTools: ["spend"] },
      ctl()
    );
    expect(calls).toEqual(["runtimeModel"]);
    expect(points.map(({ value, labels }) => [labels.kind, value])).toEqual([
      ["system", 3],
      ["tool", 1],
      ["session", 2],
    ]);
    for (const { labels } of points) {
      expect(closeCounterLabels("registry.unregistered", labels)).toMatchObject(
        { notAllowed: 0, offList: 0 }
      );
    }
  });

  it("finds each message on a session no person writes into, at the route model, and on a person's every one (PRG225, PRG257, PRG265)", async () => {
    const seen: ModelCallInspection[] = [];
    const bound = (noPerson: boolean, keyed = true) =>
      createRouteModel({
        vendor: {
          open: () => fakeVendorModel,
          prepare: ({ call }) => ({ call, degraded: [] }),
          bindingOptions: () => ({}),
        },
        market: "us",
        spec: llmRouteSpecSchema.parse({ model: "fake" }),
        words: seedPrompts,
        toolsSpec: () => llmRouteSpecSchema.parse({ model: "fake" }),
        now: Date.now,
        noPerson,
        ledgerDigest: keyed ? digestOf : undefined,
        admitCall: (inspection) => {
          seen.push(inspection);
          return Promise.resolve({ deniedFeatures: [], droppedTools: [] });
        },
      });
    const prompt = [
      { role: "system" as const, content: "You are a worker." },
      // A worker's first message, a steered change as two parts, and a message with no words.
      { role: "user" as const, content: text("They asked: a kettle.") },
      {
        role: "user" as const,
        content: [
          { type: "text" as const, text: "They just changed this: blue." },
          { type: "text" as const, text: "Carry on with that in mind." },
        ],
      },
      { role: "user" as const, content: [] },
    ];
    await bound(true).doGenerate({ prompt });
    await bound(false).doGenerate({ prompt });
    // Handed no ledger key, each text stands as one the ledger lacks, by its place (fail closed).
    await bound(true, false).doGenerate({ prompt });
    const digests = [
      "They asked: a kettle.",
      "They just changed this: blue.",
      "Carry on with that in mind.",
    ].map((words) => digestOf(words));
    expect(seen.map((inspection) => inspection.codeTexts)).toEqual([
      { system: 1, describedTools: [], session: digests, person: [] },
      // A person's session: the same three, every user text it carries, which the door puts on the
      // ledger as it hands them (PRG257, PRG265).
      { system: 1, describedTools: [], session: [], person: digests },
      {
        system: 1,
        describedTools: [],
        session: [0, 1, 2].map(
          (place) => `swk-${place.toString(16).padStart(64, "0")}`
        ),
        person: [],
      },
    ]);
  });

  it("finds where the code's words stand on a framework call, at the route model", async () => {
    const seen: ModelCallInspection[] = [];
    const model = createRouteModel({
      vendor: {
        // A fake vendor at the route's edge, answering with nothing.
        open: () => fakeVendorModel,
        prepare: ({ call }) => ({ call, degraded: [] }),
        bindingOptions: () => ({}),
      },
      market: "us",
      spec: llmRouteSpecSchema.parse({ model: "fake" }),
      // The registry's words for the route's own notes (registry batch 6, PRG190).
      words: seedPrompts,
      toolsSpec: () => llmRouteSpecSchema.parse({ model: "fake" }),
      now: Date.now,
      ledgerDigest: digestOf,
      admitCall: (inspection) => {
        seen.push(inspection);
        return Promise.resolve({ deniedFeatures: [], droppedTools: [] });
      },
    });
    await model.doGenerate({
      prompt: [
        { role: "system", content: "You are helpful." },
        { role: "system", content: "   " },
        { role: "system", content: text("Be brief.") },
        // A person's words go by their digest, which the door put on the ledger as they came in,
        // so the gate reads them as theirs (PRG257).
        { role: "user", content: text("hi") },
      ],
      tools: [
        { type: "function", name: "look", description: "Look it up." },
        { type: "function", name: "bare" },
        { type: "provider", name: "web_search", id: "vendor.web_search" },
      ],
    });
    expect(seen.map((inspection) => inspection.codeTexts)).toEqual([
      {
        system: 2,
        describedTools: ["look"],
        session: [],
        person: [digestOf("hi")],
      },
    ]);
  });

  it("takes no point for a call with nothing of the code's in it", async () => {
    const { points, llm } = compose();
    await llm.complete(
      { route: "reply", messages: [{ role: "user", content: text("hi") }] },
      ctl()
    );
    expect(points).toEqual([]);
  });
});
