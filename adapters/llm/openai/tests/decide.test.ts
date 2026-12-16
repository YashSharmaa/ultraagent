import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { seedPrompts } from "@tests/helpers/prompts";
import { z } from "zod";
import { dataHandlingSchema } from "@core/control-plane/types";
import { noResponseReason } from "@core/ports/common";
import type { CallUsage } from "@core/ports/common";
import type { DecideRequest } from "@core/ports/llm";
import { startFakeOpenai } from "@tests/helpers/fake-openai";
import type { FakeOpenai } from "@tests/helpers/fake-openai";
import { DecisionKeys } from "../decisions";
import { openaiDefinition } from "../definition";
import { createOpenaiPort } from "../port";
import { testQuestion } from "@tests/helpers/questions";

const handling = dataHandlingSchema.parse(openaiDefinition.handling);

let fake: FakeOpenai;
beforeAll(async () => {
  fake = await startFakeOpenai();
});
beforeEach(() => {
  fake.requests.length = 0;
});
afterAll(async () => {
  await fake.close();
});

function port() {
  return createOpenaiPort(handling, {
    env: { OPENAI_API_KEY: "test-key" },
    fetch: fake.fetch,
    now: Date.now,
    // The deployed seeds' words for the route's notes (registry batch 6, PRG190).
    prompts: () => Promise.resolve(seedPrompts),
    routeFor: () => ({ model: "decide-model", budgetMs: 2000 }),
  });
}

const request: DecideRequest = {
  route: "triage",
  promptCacheKey: "triage-v1",
  input: [
    {
      role: "assistant",
      content: [{ type: "text", text: "want me to book?" }],
    },
    { role: "user", content: [{ type: "text", text: "yes please" }] },
  ],
  questions: [
    testQuestion({
      id: "route",
      kind: "choice",
      prompt: "Which route?",
      options: [
        { value: "chat", description: "Just talk." },
        { value: "work" },
      ],
    }),
    testQuestion({ id: "react", kind: "predicate", prompt: "React?" }),
  ],
};

const ctl = () => ({ market: "us", signal: new AbortController().signal });

describe("which key a call carries", () => {
  it("stays on a key that answers quickly", () => {
    const keys = new DecisionKeys();
    for (const ms of [80, 300, 90, 300, 70]) keys.note("triage", ms);
    expect(keys.keyFor("triage")).toBe("triage");
  });

  it("moves on from one that is slow twice running", () => {
    const keys = new DecisionKeys();
    keys.note("triage", 300);
    expect(keys.keyFor("triage")).toBe("triage");
    keys.note("triage", 300);
    expect(keys.keyFor("triage")).toBe("triage-1");
    keys.note("triage", 300);
    keys.note("triage", 300);
    expect(keys.keyFor("triage")).toBe("triage-2");
    keys.note("triage", 80);
    keys.note("triage", 300);
    expect(keys.keyFor("triage")).toBe("triage-2");
  });

  it("comes round again, keeps each named key apart, and ignores a missing time", () => {
    const keys = new DecisionKeys();
    for (let run = 0; run < 24; run += 1) keys.note("triage", 300);
    expect(keys.keyFor("triage")).toBe("triage");
    keys.note("picture", Number.NaN);
    keys.note("picture", Number.NaN);
    expect(keys.keyFor("picture")).toBe("picture");
  });

  it("is on the wire, and moves from what the server says it took", async () => {
    const seen: string[] = [];
    const wire = createOpenaiPort(handling, {
      env: { OPENAI_API_KEY: "test-key" },
      fetch: (_input, init) => {
        const body = z
          .object({ prompt_cache_key: z.string() })
          .parse(JSON.parse(z.string().parse(init?.body)));
        seen.push(body.prompt_cache_key);
        return Promise.resolve(
          Response.json(
            { answers: [] },
            { headers: { "openai-processing-ms": "400" } }
          )
        );
      },
      now: Date.now,
      // The deployed seeds' words for the route's notes (registry batch 6, PRG190).
      prompts: () => Promise.resolve(seedPrompts),
      routeFor: () => ({ model: "decide-model", budgetMs: 2000 }),
    });
    await wire.decide(request, ctl());
    await wire.decide(request, ctl());
    await wire.decide(request, ctl());
    expect(seen).toEqual(["triage-v1", "triage-v1", "triage-v1-1"]);
  });
});

describe("decide", () => {
  it("speaks the Decisions wire format", async () => {
    fake.script({
      kind: "json",
      body: {
        answers: [
          { type: "choice", name: "route", choice: "work", confidence: 0.97 },
          { type: "predicate", name: "react", probability: 0.2 },
        ],
        usage: {
          input_tokens: 40,
          input_tokens_details: { cached_tokens: 10 },
          output_tokens: 0,
        },
      },
    });
    const result = await port().decide(request, ctl());

    expect(result.answers).toEqual([
      { id: "route", value: "work", probability: 0.97 },
      { id: "react", value: false, probability: 0.2 },
    ]);
    expect(result.usage).toEqual({
      inputTokens: 40,
      cachedInputTokens: 10,
      outputTokens: 0,
    });
    // The response names no model, so the one asked for is named, and a judge's verdict can say
    // which model reached it (ES-PRODUCT-JUDGE, BH7; its eval run had kept none, B3Y).
    expect(result.model).toBe("decide-model");
    const [sent] = fake.requests;
    expect(sent?.path).toBe("/v1/decisions");
    expect(sent?.headers.authorization).toBe("Bearer test-key");
    expect(sent?.body).toEqual({
      model: "decide-model",
      prompt_cache_key: "triage-v1",
      input: [
        {
          role: "assistant",
          content: [{ type: "output_text", text: "want me to book?" }],
        },
        {
          role: "user",
          content: [{ type: "input_text", text: "yes please" }],
        },
      ],
      questions: [
        {
          type: "choice",
          name: "route",
          instructions: "Which route?",
          choices: [
            { value: "chat", description: "Just talk." },
            { value: "work" },
          ],
        },
        { type: "predicate", name: "react", instructions: "React?" },
      ],
    });
  });

  it("names the model the response names, where it names one", async () => {
    fake.script({
      kind: "json",
      body: { answers: [], model: "decide-model-2026-11-01" },
    });
    const result = await port().decide(request, ctl());
    expect(result.model).toBe("decide-model-2026-11-01");
  });

  it("never sends store to an endpoint that rejects it", async () => {
    fake.script({ kind: "json", body: { answers: [] } });
    await port().decide(request, ctl());
    expect(fake.requests[0]?.body.store).toBeUndefined();
  });

  it("says a question was refused, and gives it no value", async () => {
    fake.script({
      kind: "json",
      body: { answers: [{ type: "refusal", name: "route" }] },
    });
    expect((await port().decide(request, ctl())).answers).toEqual([
      { id: "route", value: "", refused: true },
    ]);
  });

  it.each([
    [429, { error: { code: "insufficient_quota", message: "No credit." } }],
    [402, { error: { code: "payment_required" } }],
  ])(
    "does not ask the same account another way on a %d that says it has nothing left",
    async (status, body) => {
      fake.script({ kind: "http", status, body });
      await expect(port().decide(request, ctl())).rejects.toMatchObject({
        code: "llm.billing",
        reason: "billing",
      });
      expect(fake.requests).toHaveLength(1);
    }
  );

  it.each([404, 400, 500, 429])(
    "falls back to structured output on a %d",
    async (status) => {
      fake.script(
        { kind: "http", status },
        { kind: "text", text: '{"route":"chat","react":true}' }
      );
      const result = await port().decide(request, ctl());
      expect(result.answers).toEqual([
        { id: "route", value: "chat" },
        { id: "react", value: true },
      ]);
      const fallback = fake.requests[1];
      expect(fallback?.path).toBe("/v1/responses");
      expect(fallback?.body).toMatchObject({
        store: false,
        text: {
          format: { type: "json_schema", strict: true, name: "decision" },
        },
      });
    }
  );

  it.each([500, 504])(
    "leaves a %d as no response, so a vendor failing is not charged to anyone",
    async (status) => {
      fake.script(
        { kind: "http", status },
        { kind: "text", text: '{"route":"chat","react":true}' }
      );
      const used: CallUsage[] = [];
      await port().decide(request, {
        ...ctl(),
        account: (usage) => {
          used.push(usage);
        },
      });
      expect(used[0]).toMatchObject({
        state: "abandoned",
        reason: noResponseReason,
      });
    }
  );

  it("does not fall back on an auth failure", async () => {
    fake.script({ kind: "http", status: 401 });
    await expect(port().decide(request, ctl())).rejects.toMatchObject({
      reason: "auth",
    });
    expect(fake.requests).toHaveLength(1);
  });

  it("does not fall back after the caller gave up", async () => {
    fake.script({ kind: "hang" });
    const controller = new AbortController();
    const running = port().decide(request, {
      market: "us",
      signal: controller.signal,
    });
    setTimeout(() => {
      controller.abort();
    }, 50);
    await expect(running).rejects.toBeDefined();
    expect(fake.requests).toHaveLength(1);
  });
});
