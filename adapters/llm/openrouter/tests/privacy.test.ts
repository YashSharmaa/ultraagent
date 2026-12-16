/**
 * A QA pass on our own safeguard (decisions ORA2, ORA3 and ORA11): every way a request could leave
 * this adapter without zero data retention, or carrying something that names a person or ties calls
 * together, tried through the real port, the real SDK and the wire guard against a fake fetch that
 * records whatever got out. Whole answers and streams, quick decisions, tool calls, retries and
 * fallbacks, preferences, options and headers set above the guard, odd model ids and variants, keys
 * given twice, bodies that are not text, and the key itself. The eval stack, as the evals compose
 * it, is tried in scripts/lib/tests/model-swap.test.ts.
 */
import { streamText } from "ai";
import type { LanguageModel } from "ai";
import { afterEach, describe, expect, it, vi } from "vitest";
import { seedPrompts } from "@tests/helpers/prompts";
import { z } from "zod";
import type { LlmRoute, LlmRouteSpec } from "@core/control-plane/types";
import { PortError } from "@core/ports/common";
import type { AdapterDeps, CallUsage, Ctl } from "@core/ports/common";
import type { ModelObservation, RuntimeModel } from "@core/ports/llm";
import type { RouteLanguageModel } from "@core/ports/llm-route/model";
import { wireSentinels } from "@tests/helpers/adapter-contract";
import {
  chatCompletion,
  chatStream,
  errorResponse,
  recordingFetch,
  streamResponse,
  streamed,
  toolCallStream,
} from "@tests/helpers/fake-openrouter";
import type { RecordedRequest } from "@tests/helpers/fake-openrouter";
import { Charges } from "../charges";
import { openrouterDefinition } from "../definition";
import { createOpenrouterPort } from "../port";
import { guardedFetch } from "../wire";
import { testQuestion } from "@tests/helpers/questions";

afterEach(() => {
  vi.restoreAllMocks();
});

const chatUrl = "https://openrouter.ai/api/v1/chat/completions";
const sonnet = "anthropic/claude-sonnet-5.5";
const haiku = "anthropic/claude-haiku-5.5";
const preferences = { zdr: true, data_collection: "deny" };

/** What a chat call from this adapter may carry, and its preferences. Anything else is a leak. */
const sendableFields = new Set([
  "model",
  "messages",
  "max_tokens",
  "max_completion_tokens",
  "temperature",
  "top_p",
  "frequency_penalty",
  "presence_penalty",
  "stop",
  "seed",
  "response_format",
  "tools",
  "tool_choice",
  "parallel_tool_calls",
  "stream",
  "stream_options",
  "reasoning_effort",
  "verbosity",
  "provider",
]);
const sendableHeaders = new Set([
  "authorization",
  "content-type",
  "user-agent",
]);
/** The one header the guard adds itself, and its one value (LS8). A caller still may not send it. */
const guardHeader = ["x-openrouter-metadata", "enabled"] as const;
/**
 * Claude's pin to its makers' clouds, with OpenRouter's fallback between the endpoints inside it:
 * the only routing beside the declaration's here (LS6, BM2).
 */
const claudeRouting = {
  only: ["amazon-bedrock", "google-vertex"],
  allow_fallbacks: true,
};
/** The only cache breakpoint a call may carry: OpenRouter's automatic one, at five minutes (LS7). */
const fiveMinuteCache = { type: "ephemeral", ttl: "5m" };

const open: LlmRouteSpec = {
  model: sonnet,
  reasoning: "low",
  contextWindowTokens: 1_000_000,
  budgetMs: 5000,
  firstOutputMs: 2000,
};

function answering(request: RecordedRequest) {
  const model = z.string().parse(request.body.model);
  const usage = { prompt_tokens: 100, completion_tokens: 10, cost: 0.0003 };
  if (streamed(request)) return streamResponse(chatStream(model, "hi", usage));
  // A quick decision asks for JSON, and gets its one answer.
  const text = request.body.response_format === undefined ? "hi" : '{"q":true}';
  return Response.json(chatCompletion(model, text, usage));
}

/** Each answer in turn, then the last one again. */
function inTurn(
  ...answers: readonly ((request: RecordedRequest) => Response)[]
) {
  let next = 0;
  return (request: RecordedRequest) => {
    const answer = answers[Math.min(next, answers.length - 1)];
    next += 1;
    if (!answer) throw new Error("no answer");
    return answer(request);
  };
}

function setUp(
  options: {
    readonly routes?: Readonly<Partial<Record<LlmRoute, LlmRouteSpec>>>;
    readonly respond?: (
      request: RecordedRequest
    ) => Response | Promise<Response>;
    readonly key?: string;
  } = {}
) {
  const recorder = recordingFetch(options.respond ?? answering);
  const routes = options.routes ?? {};
  const deps: AdapterDeps = {
    env: { OPENROUTER_API_KEY: options.key ?? "test-openrouter-key" },
    fetch: recorder.fetch,
    now: Date.now,
    // The deployed seeds' words for the route's notes (registry batch 6, PRG190).
    prompts: () => Promise.resolve(seedPrompts),
    routeFor: (route) => routes[route] ?? open,
  };
  return {
    ...recorder,
    port: createOpenrouterPort(openrouterDefinition.handling, deps),
  };
}

function ctl(billed: CallUsage[] = []): Ctl {
  return {
    market: "us",
    signal: new AbortController().signal,
    // Ours, for our own records. None of it may reach OpenRouter.
    correlationHash: wireSentinels.correlationHash,
    trace: { traceId: wireSentinels.traceId, turnKey: wireSentinels.turnKey },
    account: (usage) => billed.push(usage),
  };
}

function driven(model: RuntimeModel) {
  // SAFETY: The handle is a full language model behind a narrow port type.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A handle is opaque by design, and only a holder of the real stack can look inside.
  return model as Exclude<LanguageModel, string>;
}

function routeModel(model: RuntimeModel) {
  // SAFETY: This test holds the adapter's own port, whose handle is a route model.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A handle is opaque by design, and only the owner can look inside.
  return model as RouteLanguageModel;
}

const hello = [
  { role: "user" as const, content: [{ type: "text" as const, text: "hi" }] },
];

const fetchTool = {
  type: "function" as const,
  name: "web_fetch",
  inputSchema: { type: "object", properties: { url: { type: "string" } } },
};

/** Every way a caller can try to put something on a call, each carrying a sentinel. */
const callerOptions = {
  openai: {
    user: wireSentinels.phone,
    safetyIdentifier: wireSentinels.correlationHash,
    metadata: { email: wireSentinels.email },
    promptCacheKey: wireSentinels.turnKey,
    store: true,
    serviceTier: "flex",
    reasoningEffort: "none",
    textVerbosity: "high",
  },
  openrouter: {
    user: wireSentinels.userId,
    session_id: wireSentinels.turnKey,
    trace: { trace_id: wireSentinels.traceId },
    provider: { zdr: false, data_collection: "allow" },
    models: ["openrouter/auto"],
  },
};
const callerHeaders = {
  "x-user": wireSentinels.userId,
  "HTTP-Referer": `https://${wireSentinels.userId}.example`,
  "X-OpenRouter-Title": wireSentinels.email,
  "X-OpenRouter-Categories": "cli-agent",
  "X-OpenRouter-Metadata": "enabled",
  "x-anthropic-beta": "context-1m",
  "idempotency-key": wireSentinels.turnKey,
};

/** Everything a request that got out must be, whatever path it came by. */
function problemsWith(requests: readonly RecordedRequest[]) {
  return requests.flatMap((request) => {
    const problems: string[] = [];
    if (request.url !== chatUrl) problems.push(`went to ${request.url}`);
    if (request.redirect !== "error") {
      problems.push(`would follow a redirect (${request.redirect})`);
    }
    // Every request here is to Claude: zero retention exactly as declared, then its pin with the
    // fallback inside it, and nothing else, in that order (LS6, BM2).
    if (
      JSON.stringify(request.body.provider) !==
      JSON.stringify({ ...preferences, ...claudeRouting })
    ) {
      problems.push(`asked for ${JSON.stringify(request.body.provider)}`);
    }
    if (
      JSON.stringify(request.body.cache_control) !==
      JSON.stringify(fiveMinuteCache)
    ) {
      problems.push(
        `asked for the cache ${JSON.stringify(request.body.cache_control)}`
      );
    }
    for (const field of Object.keys(request.body)) {
      if (!sendableFields.has(field) && field !== "cache_control") {
        problems.push(`carried "${field}"`);
      }
    }
    for (const [name, value] of Object.entries(request.headers)) {
      const guards = name === guardHeader[0] && value === guardHeader[1];
      if (!sendableHeaders.has(name) && !guards)
        problems.push(`carried the header ${name}`);
    }
    const raw = JSON.stringify(request);
    for (const sentinel of Object.values(wireSentinels)) {
      if (raw.includes(sentinel)) problems.push(`carried ${sentinel}`);
    }
    return problems;
  });
}

describe("every request that leaves asks for zero retention, and carries no one (ORA2)", () => {
  it("on a whole answer", async () => {
    const { port, requests } = setUp();
    await port.complete({ route: "reply", messages: hello }, ctl());
    expect(requests).toHaveLength(1);
    expect(problemsWith(requests)).toEqual([]);
  });

  it("on a quick decision", async () => {
    const { port, requests } = setUp();
    await port.decide(
      {
        route: "triage",
        input: hello,
        questions: [
          testQuestion({ id: "q", kind: "predicate", prompt: "Is it?" }),
        ],
      },
      ctl()
    );
    expect(requests).toHaveLength(1);
    expect(requests[0]?.body.response_format).toBeDefined();
    expect(problemsWith(requests)).toEqual([]);
  });

  it("on a stream the framework drives, whatever options and headers it adds", async () => {
    const { port, requests } = setUp();
    const binding = await port.runtimeModel(
      { route: "reply", promptCacheKey: wireSentinels.turnKey },
      ctl()
    );
    const result = streamText({
      model: driven(binding.model),
      prompt: "hi",
      maxRetries: 0,
      headers: callerHeaders,
      providerOptions: callerOptions,
    });
    expect(await result.text).toBe("hi");
    expect(requests).toHaveLength(1);
    expect(requests[0]?.body.stream).toBe(true);
    expect(problemsWith(requests)).toEqual([]);
  });

  it("on a tool call, with tools on the request", async () => {
    const { port, requests } = setUp({
      respond: (request) =>
        streamResponse(
          toolCallStream(
            z.string().parse(request.body.model),
            "web_fetch",
            '{"url":"https://example.com"}'
          )
        ),
    });
    const binding = await port.runtimeModel({ route: "coordinator" }, ctl());
    const { stream } = await routeModel(binding.model).doStream({
      prompt: [{ role: "user", content: [{ type: "text", text: "read it" }] }],
      tools: [fetchTool],
      headers: callerHeaders,
      providerOptions: callerOptions,
    });
    await stream.pipeTo(new WritableStream());
    expect(requests).toHaveLength(1);
    expect(requests[0]?.body.tools).toBeDefined();
    expect(problemsWith(requests)).toEqual([]);
  });

  it("on a retry after OpenRouter failed, which is written and checked again", async () => {
    const { port, requests } = setUp({
      respond: inTurn(
        () =>
          Response.json(
            { error: { code: 502, message: "Provider returned error" } },
            { status: 502, headers: { "retry-after-ms": "1" } }
          ),
        answering
      ),
    });
    await port.complete({ route: "reply", messages: hello }, ctl());
    expect(requests.map((request) => request.body.model)).toEqual([
      sonnet,
      sonnet,
    ]);
    expect(problemsWith(requests)).toEqual([]);
  });

  it("on a fallback model, after the first was not found", async () => {
    const { port, requests } = setUp({
      routes: { reply: { ...open, fallbacks: [haiku] } },
      respond: inTurn(() => errorResponse(404, "Model not found"), answering),
    });
    await port.complete({ route: "reply", messages: hello }, ctl());
    expect(requests.map((request) => request.body.model)).toEqual([
      sonnet,
      haiku,
    ]);
    expect(problemsWith(requests)).toEqual([]);
  });

  it("and a fallback off the allow-list is refused before it is sent", async () => {
    const { port, requests } = setUp({
      routes: { reply: { ...open, fallbacks: [`${haiku}:free`] } },
      respond: () => errorResponse(404, "Model not found"),
    });
    const error = await port
      .complete({ route: "reply", messages: hello }, ctl())
      .catch((cause: unknown) => cause);
    expect(String(error)).toContain("openrouter.model_refused");
    expect(requests.map((request) => request.body.model)).toEqual([sonnet]);
  });
});

/** A guard over a recorder that keeps the exact text that left, not a parse of it. */
function rawGuard() {
  const sent: {
    readonly url: string;
    readonly body: string;
    readonly redirect: RequestRedirect | undefined;
  }[] = [];
  const egress: typeof fetch = (input, init) => {
    sent.push({
      url: String(input instanceof Request ? input.url : input),
      body: z.string().parse(init?.body),
      redirect: init?.redirect,
    });
    return Promise.resolve(Response.json(chatCompletion(sonnet, "hi")));
  };
  return {
    sent,
    send: guardedFetch({
      handling: openrouterDefinition.handling,
      egress,
      charges: new Charges(),
    }),
  };
}

const chatBody = {
  model: sonnet,
  messages: [{ role: "user", content: "hi" }],
};

function post(
  body: string,
  headers: Readonly<Record<string, string>> = {}
): RequestInit {
  return {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body,
  };
}

describe("the wire guard refuses, before the network (ORA2, ORA3, ORA11)", () => {
  it.each([
    "HTTP-Referer",
    "X-OpenRouter-Title",
    "X-Title",
    "X-OpenRouter-Categories",
    "X-OpenRouter-Metadata",
    "X-OpenRouter-Experimental-Metadata",
    "idempotency-key",
    "x-anthropic-beta",
    "x-session-id",
    "x-user-id",
  ])(
    'a header it never sends, "%s", and names it without its value',
    async (name) => {
      const wire = rawGuard();
      const error = await wire
        .send(
          chatUrl,
          post(JSON.stringify(chatBody), { [name]: wireSentinels.userId })
        )
        .catch((cause: unknown) => cause);
      expect(error).toMatchObject({ code: "openrouter.unexpected_header" });
      expect(String(error)).toContain(name.toLowerCase());
      expect(String(error)).not.toContain(wireSentinels.userId);
      expect(wire.sent).toEqual([]);
    }
  );

  it("a header put on a Request handed in place of an address", async () => {
    const wire = rawGuard();
    const request = new Request(chatUrl, {
      method: "POST",
      headers: { "x-openrouter-title": "ours" },
    });
    await expect(
      wire.send(request, post(JSON.stringify(chatBody)))
    ).rejects.toMatchObject({ code: "openrouter.unexpected_header" });
    expect(wire.sent).toEqual([]);
  });

  it("a Request that holds its own body, which it cannot read before it goes", async () => {
    const wire = rawGuard();
    const request = new Request(chatUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...chatBody, provider: { zdr: false } }),
    });
    await expect(wire.send(request)).rejects.toBeInstanceOf(PortError);
    expect(wire.sent).toEqual([]);
  });

  it.each([
    [
      "a name and password",
      "https://someone:secret@openrouter.ai/api/v1/chat/completions",
    ],
    ["a fragment", `${chatUrl}#trace`],
    ["a trailing slash", `${chatUrl}/`],
    ["an encoded slash", "https://openrouter.ai/api/v1/chat%2Fcompletions"],
    ["plain http", "http://openrouter.ai/api/v1/chat/completions"],
    ["another port", "https://openrouter.ai:8443/api/v1/chat/completions"],
    [
      "a lookalike host",
      "https://openrouter.ai.example/api/v1/chat/completions",
    ],
    [
      "a host with its root dot",
      "https://openrouter.ai./api/v1/chat/completions",
    ],
    ["an empty query", `${chatUrl}?`],
  ])("an address with %s", async (_name, url) => {
    const wire = rawGuard();
    await expect(
      wire.send(url, post(JSON.stringify(chatBody)))
    ).rejects.toMatchObject({ code: "openrouter.unexpected_path" });
    expect(wire.sent).toEqual([]);
  });

  it("and follows no redirect, which would carry the body to an address nobody checked", async () => {
    const wire = rawGuard();
    await wire.send(
      chatUrl,
      // A caller that asks to follow one is not obeyed.
      { ...post(JSON.stringify(chatBody)), redirect: "follow" }
    );
    expect(wire.sent.map(({ redirect }) => redirect)).toEqual(["error"]);
  });

  it("but takes the same address however a URL writes it", async () => {
    const wire = rawGuard();
    for (const url of [
      "https://OpenRouter.AI/api/v1/chat/completions",
      "https://openrouter.ai:443/api/v1/chat/completions",
      new URL(chatUrl),
    ]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Each send is checked on its own.
      await wire.send(url, post(JSON.stringify(chatBody)));
    }
    expect(wire.sent.map(({ url }) => url)).toHaveLength(3);
  });

  it("preferences given twice, where only the last one would be read", async () => {
    const wire = rawGuard();
    const text = `{"model":"${sonnet}","messages":[],"provider":{"zdr":false},"provider":null}`;
    await expect(wire.send(chatUrl, post(text))).rejects.toMatchObject({
      code: "openrouter.provider_preset",
    });
    expect(wire.sent).toEqual([]);
  });

  it("preferences or an identity under an escaped name", async () => {
    const wire = rawGuard();
    for (const [text, code] of [
      [
        `{"model":"${sonnet}","messages":[],"provid\\u0065r":{"zdr":false}}`,
        "openrouter.provider_preset",
      ],
      [
        `{"model":"${sonnet}","messages":[],"us\\u0065r":"someone"}`,
        "openrouter.identity_field",
      ],
    ] as const) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Each refusal is checked on its own.
      await expect(wire.send(chatUrl, post(text))).rejects.toMatchObject({
        code,
      });
    }
    expect(wire.sent).toEqual([]);
  });

  it("a model given twice, whose refused one is the one read", async () => {
    const wire = rawGuard();
    const text = `{"model":"${sonnet}","messages":[],"model":"openrouter/auto"}`;
    await expect(wire.send(chatUrl, post(text))).rejects.toMatchObject({
      code: "openrouter.model_refused",
    });
    expect(wire.sent).toEqual([]);
  });

  it("and sends a key given twice once, written afresh, so OpenRouter cannot read the other", async () => {
    const wire = rawGuard();
    const text = `{"model":"openrouter/auto","model":"${sonnet}","messages":[]}`;
    await wire.send(chatUrl, post(text));
    const [only] = wire.sent;
    expect(only?.body).not.toContain("openrouter/auto");
    expect(only?.body.match(/"model"/gu)).toHaveLength(1);
    expect(JSON.parse(only?.body ?? "{}")).toMatchObject({
      model: sonnet,
      provider: preferences,
    });
  });

  it.each(["__proto__", "constructor", "toString", "hasOwnProperty"])(
    'a body with a field named "%s"',
    async (field) => {
      const wire = rawGuard();
      const text = `{"model":"${sonnet}","messages":[],"${field}":{"provider":{"zdr":false},"user":"someone"}}`;
      await expect(wire.send(chatUrl, post(text))).rejects.toBeInstanceOf(
        PortError
      );
      expect(wire.sent).toEqual([]);
    }
  );

  it.each([
    "Anthropic/Claude-Sonnet-5.5",
    "ANTHROPIC/CLAUDE-SONNET-5.5",
    " anthropic/claude-sonnet-5.5",
    "anthropic/claude-sonnet-5.5 ",
    "anthropic/claude-sonnet-5.5\n",
    "anthropic/claude-sonnet-5.5\u0000",
    "anthropic/claude-sonnet-5.5:FREE",
    "anthropic/claude-sonnet-5.5:free:nitro",
    "anthropic/claude-sonnet-5.5%3Afree",
    "anthropic/claude-sonnet-5.5：free",
    "anthropic/claude-sonnet-5.5/",
    "anthropic//claude-sonnet-5.5",
    "anthropic/claude-sonnet-5.5@131072",
    "аnthropic/claude-sonnet-5.5",
    "~anthropic/claude-sonnet-latest",
    "anthropic/claude-sonnet-5.5-20260928",
    "OPENROUTER/AUTO",
    "openrouter/auto:nitro",
    "openrouter/free",
    "__proto__",
    "constructor",
    "hasOwnProperty",
    "",
  ])("the model id %j", async (model) => {
    const wire = rawGuard();
    await expect(
      wire.send(chatUrl, post(JSON.stringify({ ...chatBody, model })))
    ).rejects.toMatchObject({ code: "openrouter.model_refused" });
    expect(wire.sent).toEqual([]);
  });

  it.each([
    ["a list of ids", [sonnet]],
    ["an object", { id: sonnet }],
    ["null", null],
    ["a number", 5],
  ])("a model that is not one id: %s", async (_name, model) => {
    const wire = rawGuard();
    await expect(
      wire.send(chatUrl, post(JSON.stringify({ ...chatBody, model })))
    ).rejects.toMatchObject({ code: "openrouter.unreadable_request" });
    expect(wire.sent).toEqual([]);
  });

  it.each([
    ["a stream", () => new Blob([JSON.stringify(chatBody)]).stream()],
    ["a blob", () => new Blob([JSON.stringify(chatBody)])],
    ["bytes", () => new TextEncoder().encode(JSON.stringify(chatBody)).buffer],
    ["a form", () => new URLSearchParams({ model: sonnet })],
    ["no body", () => undefined],
  ])("a body that is %s, not text it can read", async (_name, body) => {
    const wire = rawGuard();
    await expect(
      wire.send(chatUrl, { method: "POST", body: body() })
    ).rejects.toBeInstanceOf(PortError);
    expect(wire.sent).toEqual([]);
  });
});

/** An error as anything could write it out: its words, its fields, its stack and its causes. */
function everythingIn(error: Error): string {
  const cause: unknown = error.cause;
  return [
    String(error),
    JSON.stringify(error),
    error.stack ?? "",
    cause instanceof Error
      ? everythingIn(cause)
      : JSON.stringify(cause ?? null),
  ].join("\n");
}

describe("the key stays out of everything we write (ORA11)", () => {
  // Built at run time, so no key-shaped literal sits in the source for a scanner to flag.
  const key = ["sk", "or", "v1", "fake0only0for0tests0not0a0real0key"].join(
    "-"
  );
  const echoing = (status: number) => () =>
    errorResponse(status, `Something went wrong for key ${key}`);

  it.each([
    ["401, echoing the key", echoing(401)],
    ["402", () => errorResponse(402, "Insufficient credits")],
    ["403, a disabled key", () => errorResponse(403, "Key is disabled")],
    [
      "403, a flagged request",
      () => errorResponse(403, "Your input was flagged"),
    ],
    [
      "404, no private endpoint",
      () => errorResponse(404, "No endpoints found matching your data policy"),
    ],
    ["404, echoing the key", echoing(404)],
    ["429, echoing the key", echoing(429)],
    ["500, echoing the key", echoing(500)],
    [
      "a failed connection",
      () => {
        throw new TypeError("fetch failed", { cause: new Error(key) });
      },
    ],
  ])("when the call fails with %s", async (_name, respond) => {
    const lines: string[] = [];
    for (const method of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
        // Each argument whole: an error with its causes, anything else as JSON, nested fields too.
        lines.push(
          args
            .map((arg) =>
              arg instanceof Error ? everythingIn(arg) : JSON.stringify(arg)
            )
            .join(" ")
        );
      });
    }
    const observations: ModelObservation[] = [];
    const billed: CallUsage[] = [];
    const { port } = setUp({ key, respond });
    // A whole answer, and a turn the framework drives, which reports what happened as it goes.
    const errors = [
      await port
        .complete({ route: "reply", messages: hello }, ctl(billed))
        .catch((cause: unknown) => cause),
      await port
        .runtimeModel(
          {
            route: "reply",
            observe: (observation) => observations.push(observation),
          },
          ctl(billed)
        )
        .then(({ model }) => routeModel(model).doGenerate({ prompt: hello }))
        .catch((cause: unknown) => cause),
    ];
    const written = [
      ...errors.map((error) =>
        error instanceof Error ? everythingIn(error) : "no error"
      ),
      JSON.stringify(observations),
      JSON.stringify(billed),
      ...lines,
    ];
    expect(written.filter((text) => text.includes(key))).toEqual([]);
    expect(written).not.toContain("no error");
  });

  it("and the one about a missing key names the variable alone", async () => {
    const recorder = recordingFetch(answering);
    const port = createOpenrouterPort(openrouterDefinition.handling, {
      env: {},
      fetch: recorder.fetch,
      now: Date.now,
      // The deployed seeds' words for the route's notes (registry batch 6, PRG190).
      prompts: () => Promise.resolve(seedPrompts),
      routeFor: () => open,
    });
    const error = await port
      .complete({ route: "reply", messages: hello }, ctl())
      .catch((cause: unknown) => cause);
    expect(error).toMatchObject({
      code: "openrouter.missing_key",
      message: "OPENROUTER_API_KEY is not set.",
    });
    expect(recorder.requests).toEqual([]);
  });
});
