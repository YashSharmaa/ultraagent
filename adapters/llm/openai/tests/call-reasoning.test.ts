/**
 * A one-off call that names its own reasoning effort is sent that effort in place of its route's,
 * on every model the call reaches: the route's next model when the first cannot answer, and the
 * re-run with tools that a tools-off route hands over to (SXS4-6, the cold check of step x4).
 * SXS4-1 moved the chat reply to `low`, and every `complete` on that route went with it: the job
 * hand-back composer's 250 tokens, the pick line's 120 and the draft writer's 900, each sized when
 * the route did not think, while a route's cap counts the thinking (AB4). A call that names no
 * effort keeps its route's, and a route that states no effort is sent what it always was, as a
 * depth turn's verbosity raises only a route that sends one (W37).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { LlmRoute, LlmRouteSpec } from "@core/control-plane/types";
import { dataHandlingSchema } from "@core/control-plane/types";
import type { AdapterDeps } from "@core/ports/common";
import { workSentinel } from "@core/ports/llm";
import type { CompleteRequest, LlmMessage } from "@core/ports/llm";
import { startFakeOpenai } from "@tests/helpers/fake-openai";
import type { FakeOpenai } from "@tests/helpers/fake-openai";
import { seedPrompts } from "@tests/helpers/prompts";
import { fixtureText } from "@tests/helpers/registered-text";
import { openaiDefinition } from "../definition";
import { createOpenaiPort } from "../port";

const handling = dataHandlingSchema.parse(openaiDefinition.handling);

/** The chat reply as SXS4-1 left it: Terra at `low`, tools off, Luna behind it. */
const replyRoute: LlmRouteSpec = {
  model: "gpt-6.1-terra",
  reasoning: "low",
  verbosity: "low",
  toolChoice: "none",
  listTools: false,
  contextWindowTokens: 1000,
  fallbacks: ["gpt-6-luna"],
  budgetMs: 3000,
  firstOutputMs: 1000,
};

/** Where a tools-off call goes when its model says the request needs tools. */
const coordinatorRoute: LlmRouteSpec = {
  model: "gpt-6.1-terra",
  reasoning: "low",
  contextWindowTokens: 1000,
  budgetMs: 3000,
  firstOutputMs: 1000,
};

/** A route that states no effort, as `triage` does. */
const plainRoute: LlmRouteSpec = {
  model: "gpt-6-luna",
  budgetMs: 3000,
  firstOutputMs: 1000,
};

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

const routes: Readonly<Partial<Record<LlmRoute, LlmRouteSpec>>> = {
  reply: replyRoute,
  coordinator: coordinatorRoute,
  triage: plainRoute,
};

function testPort() {
  const deps: AdapterDeps = {
    env: { OPENAI_API_KEY: "test-key" },
    fetch: fake.fetch,
    now: Date.now,
    routeFor: (route) => {
      const spec = routes[route];
      if (!spec) throw new Error(`no route ${route}`);
      return spec;
    },
    // The registry's words, as the composition hands every adapter them: a re-run's note is one.
    prompts: () => Promise.resolve(seedPrompts),
  };
  return createOpenaiPort(handling, deps);
}

const ctl = () => ({ market: "us", signal: new AbortController().signal });

/** A hand-back composer's call, as the job's fan-in makes it, in made-up words. */
const messages: readonly LlmMessage[] = [
  {
    role: "system",
    content: [
      {
        type: "text",
        text: fixtureText(
          "call-reasoning",
          "Write the answer from these findings, in at most 55 words."
        ),
      },
    ],
  },
  {
    role: "user",
    content: [
      {
        type: "text",
        text: "Findings:\n- Granola Business costs $14 a seat a month.\n- Fireflies deletes recordings automatically on Enterprise only.",
      },
    ],
  },
];

function complete(request: Partial<CompleteRequest>) {
  return testPort().complete(
    { route: "reply", messages, maxOutputTokens: 250, ...request },
    ctl()
  );
}

describe("a call's own reasoning effort (SXS4-6)", () => {
  it("goes in place of the route's, with the call's own cap, and the route's goes where it names none", async () => {
    fake.script({ kind: "text", text: "Granola Business fits." });
    const said = await complete({ reasoning: "none" });
    expect(said.text).toBe("Granola Business fits.");
    expect(fake.requests[0]?.body).toMatchObject({
      model: "gpt-6.1-terra",
      reasoning: { effort: "none" },
      max_output_tokens: 250,
    });
    fake.requests.length = 0;
    fake.script({ kind: "text", text: "Granola Business fits." });
    await complete({});
    expect(fake.requests[0]?.body.reasoning).toEqual({ effort: "low" });
  });

  it("goes to the route's next model when the first cannot answer", async () => {
    fake.script(
      { kind: "http", status: 404 },
      { kind: "text", text: "From the next model." }
    );
    const said = await complete({ reasoning: "none" });
    expect(said.text).toBe("From the next model.");
    expect(
      fake.requests.map((request) => [
        request.body.model,
        request.body.reasoning,
      ])
    ).toEqual([
      ["gpt-6.1-terra", { effort: "none" }],
      ["gpt-6-luna", { effort: "none" }],
    ]);
  });

  it("goes to the re-run with tools a tools-off call hands over to", async () => {
    fake.script(
      { kind: "text", text: workSentinel },
      { kind: "text", text: "Done with tools." }
    );
    const said = await complete({ reasoning: "none" });
    expect(said.text).toBe("Done with tools.");
    expect(fake.requests).toHaveLength(2);
    expect(fake.requests[1]?.body.reasoning).toEqual({ effort: "none" });
  });

  it("leaves a route that states no effort as it always was", async () => {
    fake.script({ kind: "text", text: "plain" });
    await complete({ route: "triage" });
    const asSent = fake.requests[0]?.body.reasoning;
    fake.requests.length = 0;
    fake.script({ kind: "text", text: "plain" });
    await complete({ route: "triage", reasoning: "low" });
    expect(fake.requests[0]?.body.reasoning).toEqual(asSent);
    expect(asSent).toEqual({ effort: "none" });
  });
});
