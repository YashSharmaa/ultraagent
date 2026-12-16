/**
 * The real vendor through the real wiring, for what a fake server can only assume: the
 * configured models exist, Decisions accepts our questions, the fallback's schema is one
 * the API takes, and a model that asks for tools gets them. It costs money and needs a
 * key, so it runs only when asked:
 *
 *   LIVE=1 pnpm exec vitest run tests/live
 */
import { streamText } from "ai";
import type { LanguageModel } from "ai";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import type { Ctl } from "@core/ports/common";
import { workSentinel } from "@core/ports/llm";
import { interpretTriage } from "@core/turn/triage";
import { triageQuestions } from "@core/turn/questions";
import { seedPrompts } from "@tests/helpers/prompts";

// oxlint-disable-next-line eslint/no-restricted-properties, turbo/no-undeclared-env-vars -- A live test is switched on from the shell that runs it.
const { LIVE, OPENAI_API_KEY } = process.env;
const enabled = LIVE === "1" && Boolean(OPENAI_API_KEY);

function control(): Ctl {
  return { market: "dev", signal: AbortSignal.timeout(45_000) };
}

const wireBodySchema = z.looseObject({
  store: z.boolean().optional(),
  tool_choice: z.json().optional(),
  reasoning: z.looseObject({ summary: z.json().optional() }).optional(),
});

/** The configured stack on the real network, noting what goes out. */
function realStack(options: { readonly withoutDecisions?: boolean } = {}) {
  const sent: z.infer<typeof wireBodySchema>[] = [];
  const paths: string[] = [];
  const composition = createComposition({
    file: controlPlane,
    registry: adapterRegistry,
    production: false,
    readEnv: (name) => (name === "OPENAI_API_KEY" ? OPENAI_API_KEY : undefined),
    fetch: (input, init) => {
      const { pathname } = new URL(
        input instanceof Request ? input.url : input
      );
      paths.push(pathname);
      sent.push(wireBodySchema.parse(JSON.parse(z.string().parse(init?.body))));
      return options.withoutDecisions && pathname.endsWith("/decisions")
        ? Promise.resolve(new Response(null, { status: 404 }))
        : fetch(input, init);
    },
  });
  return { stack: composition.stackFor("dev"), sent, paths };
}

async function modelFor(stack: ReturnType<typeof realStack>["stack"]) {
  const binding = await stack.llm.runtimeModel({ route: "reply" }, control());
  // SAFETY: The adapter's handle is a full language model behind a narrow port type.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A handle is opaque by design, and only a holder of the real stack can look inside.
  return binding.model as Exclude<LanguageModel, string>;
}

// Listed in the control plane's tools table, or the gate takes it off the request.
const lookupTool = {
  description: "Look up the current price of something.",
  inputSchema: z.object({ query: z.string() }),
};

const triageInput = (text: string) => [
  { role: "user" as const, content: [{ type: "text" as const, text }] },
];

describe.skipIf(!enabled)("OpenAI, for real", () => {
  it(
    "answers the real triage questions, and keeps nothing",
    { timeout: 60_000 },
    async () => {
      const { stack, sent, paths } = realStack();
      const result = await stack.llm.decide(
        {
          route: "triage",
          input: triageInput("what is the price of gold right now?"),
          questions: triageQuestions(seedPrompts),
        },
        control()
      );
      expect(paths).toEqual(["/v1/decisions"]);
      // This API rejects the parameter outright, and keeps no application state.
      expect(sent[0]?.store).toBeUndefined();
      expect(interpretTriage(result).route).not.toBe("chat");
    }
  );

  it(
    "gets the same answer from the fallback when Decisions is down",
    { timeout: 60_000 },
    async () => {
      const { stack, sent, paths } = realStack({ withoutDecisions: true });
      const result = await stack.llm.decide(
        {
          route: "triage",
          input: triageInput("what is the price of gold right now?"),
          questions: triageQuestions(seedPrompts),
        },
        control()
      );
      expect(paths).toEqual(["/v1/decisions", "/v1/responses"]);
      expect(sent[1]?.store).toBe(false);
      expect(interpretTriage(result).route).not.toBe("chat");
    }
  );

  it(
    "streams a chat reply with tools off and no reasoning summary",
    { timeout: 60_000 },
    async () => {
      const { stack, sent, paths } = realStack();
      const result = streamText({
        model: await modelFor(stack),
        instructions: "Reply with the single word: pong",
        prompt: "ping",
        tools: { web_search: lookupTool },
        maxRetries: 0,
      });
      expect((await result.text).toLowerCase()).toContain("pong");
      expect(paths).toEqual(["/v1/responses"]);
      expect(sent[0]).toMatchObject({ store: false, tool_choice: "none" });
      expect(sent[0]?.reasoning?.summary).toBeUndefined();
    }
  );

  it(
    "re-runs with tools on when the model asks, and hides the sentinel",
    { timeout: 90_000 },
    async () => {
      const { stack, sent } = realStack();
      const result = streamText({
        model: await modelFor(stack),
        instructions: `If tools are off and answering needs a lookup, reply with exactly ${workSentinel} and nothing else.`,
        prompt: "What is the price of gold right now?",
        tools: { web_search: lookupTool },
        maxRetries: 0,
      });
      expect(await result.text).not.toContain(workSentinel);
      expect(sent.map((body) => body.tool_choice)).toEqual(["none", "auto"]);
      expect(sent.every((body) => body.store === false)).toBe(true);
      expect((await result.toolCalls).map((call) => call.toolName)).toEqual([
        "web_search",
      ]);
    }
  );
});
