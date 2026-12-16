/**
 * OpenRouter's chat completions answers in its own shapes, and a fetch that records every request
 * it is handed, so a test sees the exact bytes the wire guard let out. The shapes follow
 * OpenRouter's API reference and OpenAPI document, read 2026-11-13: usage on the last chunk of a
 * stream, with `cost` in credits, and its processing comments between chunks. No live call made them.
 */
import { z } from "zod";
import { routingFor } from "@adapters/llm/openrouter/routing";
import { jsonObjectSchema } from "@core/control-plane/types";
import type { JsonObject } from "@core/control-plane/types";

export interface FakeUsage {
  readonly prompt_tokens: number;
  readonly completion_tokens: number;
  readonly cached_tokens?: number;
  /** In credits, which are dollars. Left out, the answer says no cost at all. */
  readonly cost?: number;
}

const defaultUsage: FakeUsage = {
  prompt_tokens: 12,
  completion_tokens: 3,
  cached_tokens: 0,
};

function usageOf(usage: FakeUsage): JsonObject {
  const counted: JsonObject = {
    prompt_tokens: usage.prompt_tokens,
    completion_tokens: usage.completion_tokens,
    total_tokens: usage.prompt_tokens + usage.completion_tokens,
    prompt_tokens_details: { cached_tokens: usage.cached_tokens ?? 0 },
    completion_tokens_details: { reasoning_tokens: 0 },
  };
  if (usage.cost === undefined) return counted;
  return { ...counted, cost: usage.cost, is_byok: false, cost_details: {} };
}

const created = 1_794_560_000;

/** A whole answer, as a call that did not stream gets it. */
export function chatCompletion(
  model: string,
  text: string,
  usage: FakeUsage = defaultUsage,
  id = "gen-fake-whole"
) {
  return {
    id,
    provider: servingName(model),
    model,
    object: "chat.completion",
    created,
    choices: [
      {
        index: 0,
        finish_reason: "stop",
        native_finish_reason: "stop",
        message: { role: "assistant", content: text, refusal: null },
      },
    ],
    usage: usageOf(usage),
  };
}

function chunk(id: string, model: string, rest: JsonObject) {
  return `data: ${JSON.stringify({
    id,
    provider: servingName(model),
    model,
    object: "chat.completion.chunk",
    created,
    ...rest,
  })}\n\n`;
}

/** A streamed answer: a processing comment, the text in pieces, the stop, then the usage. */
export function chatStream(
  model: string,
  text: string,
  usage: FakeUsage = defaultUsage,
  id = "gen-fake-stream"
) {
  const half = Math.ceil(text.length / 2);
  return [
    ": OPENROUTER PROCESSING\n\n",
    chunk(id, model, {
      choices: [
        {
          index: 0,
          delta: { role: "assistant", content: text.slice(0, half) },
          finish_reason: null,
        },
      ],
    }),
    chunk(id, model, {
      choices: [
        { index: 0, delta: { content: text.slice(half) }, finish_reason: null },
      ],
    }),
    chunk(id, model, {
      choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
    }),
    chunk(id, model, { choices: [], usage: usageOf(usage) }),
    "data: [DONE]\n\n",
  ].join("");
}

/** A stream whose model calls one tool. */
export function toolCallStream(
  model: string,
  name: string,
  args: string,
  usage: FakeUsage = defaultUsage
) {
  const id = "gen-fake-tool";
  return [
    chunk(id, model, {
      choices: [
        {
          index: 0,
          delta: {
            role: "assistant",
            content: null,
            tool_calls: [
              {
                index: 0,
                id: "call_fake",
                type: "function",
                function: { name, arguments: "" },
              },
            ],
          },
          finish_reason: null,
        },
      ],
    }),
    chunk(id, model, {
      choices: [
        {
          index: 0,
          delta: { tool_calls: [{ index: 0, function: { arguments: args } }] },
          finish_reason: null,
        },
      ],
    }),
    chunk(id, model, {
      choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
    }),
    chunk(id, model, { choices: [], usage: usageOf(usage) }),
    "data: [DONE]\n\n",
  ].join("");
}

/** A stream whose model declines, in the field OpenAI's own models use for it. */
export function refusalStream(model: string) {
  const id = "gen-fake-refusal";
  return [
    chunk(id, model, {
      choices: [
        {
          index: 0,
          delta: { role: "assistant", content: null, refusal: "I can't." },
          finish_reason: null,
        },
      ],
    }),
    chunk(id, model, {
      choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
    }),
    chunk(id, model, { choices: [], usage: usageOf(defaultUsage) }),
    "data: [DONE]\n\n",
  ].join("");
}

/** OpenRouter's error body, with its status. */
export function errorResponse(status: number, message: string) {
  return Response.json({ error: { code: status, message } }, { status });
}

export function streamResponse(body: string) {
  return new Response(body, {
    headers: { "content-type": "text/event-stream" },
  });
}

export interface RecordedRequest {
  readonly url: string;
  readonly method: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: JsonObject;
  /** Whether a redirect would be followed. The wire guard says `error`: never (ORA11). */
  readonly redirect: RequestRedirect;
}

/** A fetch that keeps what it was handed and answers as `respond` says. */
export function recordingFetch(
  respond: (request: RecordedRequest) => Response | Promise<Response>
) {
  const requests: RecordedRequest[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    const recorded: RecordedRequest = {
      url: request.url,
      method: request.method,
      headers: Object.fromEntries(request.headers.entries()),
      body: jsonObjectSchema.parse(JSON.parse(await request.text())),
      redirect: request.redirect,
    };
    requests.push(recorded);
    return respond(recorded);
  };
  return { fetch, requests };
}

/** Whether a recorded request asked for a stream. */
export const streamed = (request: RecordedRequest) =>
  request.body.stream === true;

/** OpenRouter's names for a few providers, as its routing metadata gives them (2026-11-13 list). */
const providerNames = {
  "amazon-bedrock": "Amazon Bedrock",
  "google-vertex": "Google",
  azure: "Azure",
  deepinfra: "DeepInfra",
  groq: "Groq",
  "z-ai": "Z.AI",
  baseten: "BaseTen",
  akashml: "AkashML",
  cloudflare: "Cloudflare",
  novita: "Novita",
} as const satisfies Readonly<Record<string, string>>;

function listed(table: Readonly<Record<string, string>>, key: string) {
  return Object.hasOwn(table, key) ? table[key] : undefined;
}

/** The name the router gives a slug, or the slug itself for one this fake does not know. */
function providerNameOf(slug: string): string {
  return listed(providerNames, slug) ?? slug;
}

/**
 * The provider an answer names: the first inside the model's own pin, as OpenRouter serves it (each
 * of OpenAI's models from Azure, read live 2026-11-17, ORV2), and Google for a model the table does
 * not pin, which the wire guard never sends.
 */
function servingName(model: string): string {
  const [first] = routingFor(model)?.only ?? [];
  return first === undefined ? "Google" : providerNameOf(first);
}

const cacheLife = 5 * 60_000;

/** What the fake router reads of a call: its model, whether it streams, its pin and its cache ask. */
const routedCallSchema = z.looseObject({
  model: z.string().catch("unknown"),
  stream: z.boolean().optional(),
  messages: z.array(z.unknown()).catch([]),
  cache_control: z.unknown().optional(),
  provider: z.looseObject({ only: z.array(z.string()).optional() }).optional(),
});

/** The usage a call reports: about a token for four characters, and a Claude prompt's cache. */
function usageFor(prompt: number, cache: "warm" | "written" | "none") {
  const cached = Math.floor(prompt * 0.9);
  const details: JsonObject = {
    cached_tokens: cache === "warm" ? cached : 0,
  };
  if (cache === "written") details.cache_write_tokens = cached;
  return {
    prompt_tokens: prompt,
    completion_tokens: 8,
    total_tokens: prompt + 8,
    prompt_tokens_details: details,
    completion_tokens_details: { reasoning_tokens: 0 },
  };
}

/**
 * A stand-in for OpenRouter's router, for a run that must cost nothing (`eval:providers --fake`):
 * it serves each call from the first provider the call is pinned to, says so in the routing
 * metadata when asked, takes a second attempt on every seventh call, and keeps a Claude call's
 * prompt in a five-minute cache when the call asks for one, so cached and written tokens show. Its
 * words are always the same made-up line; a case that needs a tool is a miss here, which is fine:
 * this proves the instrument, never a model.
 */
export function fakeRouter(input: { readonly now?: () => number } = {}) {
  const now = input.now ?? Date.now;
  const cache = new Map<string, number>();
  let served = 0;
  const recorder = recordingFetch((request) => {
    served += 1;
    const body = routedCallSchema.parse(request.body);
    const { model } = body;
    const prompt = Math.ceil(JSON.stringify(body.messages).length / 4);
    const asked =
      body.cache_control !== undefined && model.startsWith("anthropic/");
    const key = JSON.stringify(body.messages.slice(0, 1));
    const warm = asked && (cache.get(key) ?? 0) > now() - cacheLife;
    if (asked) cache.set(key, now());
    const usage = usageFor(prompt, warm ? "warm" : asked ? "written" : "none");
    const slug = body.provider?.only?.[0] ?? "";
    const answer: JsonObject = { choices: [], usage };
    if (request.headers["x-openrouter-metadata"] === "enabled") {
      answer.openrouter_metadata = {
        requested: model,
        strategy: "direct",
        region: "iad",
        summary: "fake",
        is_byok: false,
        attempt: served % 7 === 0 ? 2 : 1,
        endpoints: {
          available: [
            { model, provider: providerNameOf(slug), selected: true },
          ],
          total: 1,
        },
      };
    }
    const text = "Sure, here is a made-up answer.";
    if (body.stream !== true) {
      const { choices: _none, ...rest } = answer;
      return Response.json({ ...chatCompletion(model, text), ...rest });
    }
    const id = `gen-fake-router-${String(served)}`;
    return streamResponse(
      [
        chunk(id, model, {
          choices: [
            {
              index: 0,
              delta: { role: "assistant", content: text },
              finish_reason: null,
            },
          ],
        }),
        chunk(id, model, {
          choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
        }),
        chunk(id, model, answer),
        "data: [DONE]\n\n",
      ].join("")
    );
  });
  return recorder;
}
