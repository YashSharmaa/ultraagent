/**
 * A step near its limit keeps the prompt's cached prefix (decision LQC4). OpenAI caches a request by
 * its prefix, and the tool list goes before the conversation: the live job of 2026-12-02 cut its
 * tools to `finish_task` on its last step, its fixed tokens fell from 10,973 to 6,124 and its tools
 * fingerprint changed, nothing of 40,150 input tokens was read from the cache, and that one call
 * cost 108,204 micros, 3.7 times the step of the same size 26 seconds before it. Here step N goes
 * as any step does and step N+1 is narrowed to its hand-back, and every byte before the
 * conversation's end is the same on both; only `tool_choice` says what N+1 may call.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { seedPrompts } from "@tests/helpers/prompts";
import type { LlmRouteSpec } from "@core/control-plane/types";
import { dataHandlingSchema } from "@core/control-plane/types";
import type { AdapterDeps } from "@core/ports/common";
import type { ModelCallAdmission } from "@core/ports/llm";
import { startFakeOpenai } from "@tests/helpers/fake-openai";
import type { FakeOpenai } from "@tests/helpers/fake-openai";
import { openaiDefinition } from "../definition";
import { createOpenaiPort } from "../port";
import type { ModelCallOptions, ResponsesModel } from "../runtime-model";

const handling = dataHandlingSchema.parse(openaiDefinition.handling);

const deepRoute: LlmRouteSpec = {
  model: "deep-model",
  reasoning: "low",
  contextWindowTokens: 400_000,
  budgetMs: 30_000,
  firstOutputMs: 10_000,
};

const tool = (
  name: string
): NonNullable<ModelCallOptions["tools"]>[number] => ({
  type: "function",
  name,
  description: `The ${name} tool.`,
  inputSchema: { type: "object", properties: {} },
});

/** A connector worker's tools, the same list on every step. */
const tools = ["tally", "gmail-search", "gmail-read-thread", "finish_task"].map(
  tool
);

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

/** The model a worker's step binds, the gate's admission as the chain hands it on. */
async function stepModel(callableTools: readonly string[] | undefined) {
  const deps: AdapterDeps = {
    env: { OPENAI_API_KEY: "test-key" },
    fetch: fake.fetch,
    now: Date.now,
    prompts: () => Promise.resolve(seedPrompts),
    routeFor: () => deepRoute,
  };
  const admission: ModelCallAdmission = {
    deniedFeatures: [],
    droppedTools: [],
    callableTools,
  };
  const binding = await createOpenaiPort(handling, deps).runtimeModel(
    {
      route: "deep",
      promptCacheKey: "job-key",
      admitCall: () => Promise.resolve(admission),
    },
    { market: "us", signal: new AbortController().signal }
  );
  // SAFETY: This test holds the adapter's own port, whose handle is this adapter's model.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A handle is opaque by design, and only the owner can look inside.
  return binding.model as ResponsesModel;
}

const system = { role: "system" as const, content: "You are a job's worker." };
const ask = {
  role: "user" as const,
  content: [{ type: "text" as const, text: "Count what was read." }],
};
const readMore = {
  role: "user" as const,
  content: [{ type: "text" as const, text: "Here is what the read found." }],
};

async function send(
  callableTools: readonly string[] | undefined,
  prompt: ModelCallOptions["prompt"]
) {
  fake.script({ kind: "tool", name: "finish_task", args: "{}" });
  const model = await stepModel(callableTools);
  const { stream } = await model.doStream({
    prompt,
    tools,
    toolChoice: { type: "auto" },
  });
  // Read to its end, so the request is whole.
  await stream.pipeTo(new WritableStream());
  const body = fake.requests.at(-1)?.body;
  if (body === undefined) throw new Error("nothing was sent");
  return body;
}

describe("a step near its limit (LQC4)", () => {
  it("sends the same tools, instructions and conversation head as the step before it", async () => {
    const stepN = await send(undefined, [system, ask]);
    const stepNext = await send(["finish_task"], [system, ask, readMore]);
    // Everything that goes before the conversation is the same, byte for byte.
    expect(JSON.stringify(stepNext.tools)).toBe(JSON.stringify(stepN.tools));
    expect(stepNext.instructions).toEqual(stepN.instructions);
    expect(stepNext.prompt_cache_key).toBe(stepN.prompt_cache_key);
    // And the conversation N sent is the head of what N+1 sends.
    const inputN = JSON.stringify(stepN.input);
    const inputNext = JSON.stringify(stepNext.input);
    expect(inputNext.startsWith(inputN.slice(0, -1))).toBe(true);
  });

  it("says what the step may call in tool_choice alone, the hand-back required", async () => {
    const stepNext = await send(["finish_task"], [system, ask]);
    expect(stepNext.tool_choice).toEqual({
      type: "allowed_tools",
      mode: "required",
      tools: [{ type: "function", name: "finish_task" }],
    });
    const stepN = await send(undefined, [system, ask]);
    expect(stepN.tool_choice).toBe("auto");
  });
});
