/**
 * An eval's stack and model flags (decision ORA9): what they put in the file, the adapter's own
 * refusal of an id it would not send, before anything is spent, and what such a file composes,
 * whose every request still goes through the wire guard (ORA2, ORA11).
 */
import { streamText } from "ai";
import type { LanguageModel } from "ai";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import { chainCandidates } from "@core/control-plane/decide";
import type { RuntimeModel } from "@core/ports/llm";
import {
  chatCompletion,
  chatStream,
  recordingFetch,
  streamed,
  streamResponse,
} from "@tests/helpers/fake-openrouter";
import type { RecordedRequest } from "@tests/helpers/fake-openrouter";
import { textStreamEvents } from "@tests/helpers/fake-openai";
import type { CostLedgerRow } from "@compose/metering";
import {
  assertSwapsSendable,
  fellBack,
  fellBackLines,
  modelSwaps,
  pinEdits,
  planeWith,
  servedPlane,
  swapEdits,
} from "../model-swap";
import type { ModelSwap } from "../model-swap";

function onEvalStack(swaps: readonly ModelSwap[]) {
  return planeWith(
    controlPlane,
    swapEdits({
      plane: controlPlane,
      market: "dev",
      stackId: "openrouter-eval",
      swaps,
    })
  );
}

describe("an eval's model flags (ORA9)", () => {
  it("reads one model per route, with a window where one is given, and leaves a bare --model alone", () => {
    expect(
      modelSwaps([
        "--model",
        "reply=anthropic/claude-sonnet-5.5",
        "--model",
        "coordinator=openai/gpt-oss-120b@131072",
        "--model",
        "claude-opus-5-5",
      ])
    ).toEqual([
      {
        route: "reply",
        model: "anthropic/claude-sonnet-5.5",
        contextWindowTokens: undefined,
      },
      {
        route: "coordinator",
        model: "openai/gpt-oss-120b",
        contextWindowTokens: 131_072,
      },
    ]);
    expect(() => modelSwaps(["--model", "chat=some/model"])).toThrow(
      "<route>=<model id>"
    );
  });

  it("puts an internal-only stack on as the market's internal stack, and each model on its route's adapter", () => {
    const file = onEvalStack([
      { route: "reply", model: "openai/gpt-6.1-terra" },
    ]);
    expect(file.markets.dev?.status).toBe("internal");
    expect(file.markets.dev?.internalStack).toBe("openrouter-eval");
    expect(
      file.markets.dev?.overrides.llm?.routes?.openrouter?.reply?.model
    ).toBe("openai/gpt-6.1-terra");
    expect(servedPlane(file).markets.dev?.stack).toBe("openrouter-eval");
  });

  it("puts any other stack on as the market's own", () => {
    const edits = swapEdits({
      plane: controlPlane,
      market: "dev",
      stackId: "openai-best",
      swaps: [],
    });
    expect(edits).toEqual([["markets.dev.stack", "openai-best"]]);
  });

  it.each([
    ["openrouter/auto", "routers"],
    ["anthropic/claude-sonnet-5.5:free", "variant"],
    ["google/gemini-4-carbon", "Safety Retention"],
    ["some/unlisted-model", "not on this adapter's list"],
  ])('refuses "%s" before anything is spent (%s)', (model, why) => {
    const swaps = [{ route: "reply" as const, model }];
    expect(() => {
      assertSwapsSendable(onEvalStack(swaps), "dev", swaps);
    }).toThrow(why);
  });

  it("refuses a model that holds less context than the route counts on, until its window is given", () => {
    const bare = [
      { route: "coordinator" as const, model: "openai/gpt-oss-120b" },
    ];
    expect(() => {
      assertSwapsSendable(onEvalStack(bare), "dev", bare);
    }).toThrow("131072");
    const sized = [
      {
        route: "coordinator" as const,
        model: "openai/gpt-oss-120b",
        contextWindowTokens: 131_072,
      },
    ];
    expect(() => {
      assertSwapsSendable(onEvalStack(sized), "dev", sized);
    }).not.toThrow();
  });

  it("lets every model on the list through on reply", () => {
    for (const model of [
      "anthropic/claude-sonnet-5.5",
      "openai/gpt-6.1-sol",
      "z-ai/glm-5.3",
    ]) {
      const swaps = [{ route: "reply" as const, model }];
      expect(() => {
        assertSwapsSendable(onEvalStack(swaps), "dev", swaps);
      }).not.toThrow();
    }
  });

  it("leaves OpenRouter alone on the chain, its swapped model kept, so no other vendor answers for it", () => {
    const swapped = onEvalStack([
      { route: "reply", model: "openai/gpt-6.1-terra" },
    ]);
    const pinned = servedPlane(
      planeWith(swapped, pinEdits(swapped, "dev", "openrouter"))
    );
    for (const route of ["reply", "coordinator", "deep"] as const) {
      expect(
        chainCandidates(pinned, "dev", "llm", undefined, undefined, route).map(
          ({ adapter }) => adapter
        )
      ).toEqual(["openrouter"]);
    }
    expect(
      pinned.markets.dev?.overrides.llm?.routes?.openrouter?.reply?.model
    ).toBe("openai/gpt-6.1-terra");
    // Quick questions stay where they were: on Jev, with Decisions behind it.
    expect(
      chainCandidates(pinned, "dev", "llm", undefined, "message").map(
        ({ adapter }) => adapter
      )
    ).toEqual(["typesafe", "openai"]);
  });
});

function driven(model: RuntimeModel) {
  // SAFETY: A composed stack's handle is a full language model behind a narrow port type.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A handle is opaque by design, and only a holder of the real stack can look inside.
  return model as Exclude<LanguageModel, string>;
}

function answering(request: RecordedRequest) {
  const asked = z.string().parse(request.body.model);
  return streamed(request)
    ? streamResponse(chatStream(asked, "fine"))
    : Response.json(chatCompletion(asked, "fine"));
}

/** OpenRouter's data-policy miss for every model, and OpenAI's own answer behind it. */
function noPrivateEndpointThenOpenai(request: RecordedRequest) {
  if (new URL(request.url).host !== "openrouter.ai") {
    return new Response(
      textStreamEvents(
        z.string().parse(request.body.model),
        "from openai"
      ).join(""),
      { headers: { "content-type": "text/event-stream" } }
    );
  }
  return Response.json(
    {
      error: {
        code: 404,
        message:
          "No endpoints available matching your guardrail restrictions and data policy.",
      },
    },
    { status: 404 }
  );
}

describe("what an eval composes still goes through the wire guard (ORA2, ORA9, ORA11)", () => {
  /**
   * The file `pnpm eval:providers` runs a model on, composed as it composes it: OpenRouter alone on
   * the chain. Unpinned, it is the stack as served, with OpenAI behind OpenRouter.
   */
  function composedFor(
    model: string,
    routes: readonly ("reply" | "coordinator")[],
    options: {
      readonly pinned?: boolean;
      readonly respond?: (request: RecordedRequest) => Response;
      readonly writeCost?: (row: CostLedgerRow) => Promise<void>;
    } = {}
  ) {
    const swaps = routes.map((route) => ({ route, model }));
    const swapped = onEvalStack(swaps);
    assertSwapsSendable(swapped, "dev", swaps);
    const recorder = recordingFetch(options.respond ?? answering);
    const keys = new Map([
      ["OPENROUTER_API_KEY", "test-openrouter-key"],
      ["OPENAI_API_KEY", "test-openai-key"],
    ]);
    const composition = createComposition({
      file:
        options.pinned === false
          ? swapped
          : planeWith(swapped, pinEdits(swapped, "dev", "openrouter")),
      registry: adapterRegistry,
      production: false,
      readEnv: (name) => keys.get(name),
      fetch: recorder.fetch,
      writeCost: options.writeCost,
    });
    return {
      llm: composition.stackFor("dev", { asDeployment: true }).llm,
      requests: recorder.requests,
      composition,
    };
  }

  it("ends the call naming the model when no private endpoint serves it and OpenRouter is alone, as an eval measures it (ORA5)", async () => {
    const { llm, requests } = composedFor(
      "anthropic/claude-sonnet-5.5",
      ["reply"],
      { respond: noPrivateEndpointThenOpenai }
    );
    const binding = await llm.runtimeModel(
      { route: "reply" },
      { market: "dev", signal: new AbortController().signal }
    );
    // The framework hears a failed stream through `onError`, as a turn would.
    let error: unknown;
    const result = streamText({
      model: driven(binding.model),
      prompt: "hi",
      maxRetries: 0,
      onError: ({ error: cause }) => {
        error = cause;
      },
    });
    await expect(result.text).rejects.toThrow("No output generated");
    expect(error).toMatchObject({
      reason: "no_private_endpoint",
      modelOnly: true,
    });
    expect(String(error)).toContain('"anthropic/claude-sonnet-5.5"');
    expect(requests.map(({ url }) => new URL(url).host)).toEqual([
      "openrouter.ai",
    ]);
  });

  // The founder's design (decision BM3): when everything on OpenRouter fails, OpenAI behind it
  // answers. On the eval stack as served that is a run measuring the wrong model, and LS9 says so.
  it("moves to OpenAI behind it on the stack as served, and the run counts the call as fallen back (BM3, LS9)", async () => {
    const answered: CostLedgerRow[] = [];
    const { llm, requests, composition } = composedFor(
      "anthropic/claude-sonnet-5.5",
      ["reply"],
      {
        pinned: false,
        respond: noPrivateEndpointThenOpenai,
        writeCost: (row) => {
          answered.push(row);
          return Promise.resolve();
        },
      }
    );
    const binding = await llm.runtimeModel(
      { route: "reply" },
      { market: "dev", signal: new AbortController().signal }
    );
    const text = await streamText({
      model: driven(binding.model),
      prompt: "hi",
      maxRetries: 0,
    }).text;
    expect(text).toBe("from openai");
    expect(requests.map(({ url }) => new URL(url).host)).toEqual([
      "openrouter.ai",
      "api.openai.com",
    ]);
    await composition.meter.flush();
    const checks = fellBack(answered, [
      { route: "reply", model: "anthropic/claude-sonnet-5.5" },
    ]);
    expect(checks[0]?.calls).toBeGreaterThan(0);
    expect(fellBackLines(checks)[0]).toMatch(
      /^FELL BACK: reply was answered by gpt-6\.1-terra on openai/u
    );
  });

  it("sends the swapped model on each route with zero retention asked for, and to OpenRouter alone", async () => {
    const { llm, requests } = composedFor("openai/gpt-6-astra", [
      "reply",
      "coordinator",
    ]);
    /* oxlint-disable eslint/no-await-in-loop -- One route at a time, as the eval runs them. */
    for (const route of ["reply", "coordinator"] as const) {
      const binding = await llm.runtimeModel(
        { route },
        { market: "dev", signal: new AbortController().signal }
      );
      const text = await streamText({
        model: driven(binding.model),
        prompt: "hi",
        maxRetries: 0,
      }).text;
      expect(text).toBe("fine");
    }
    /* oxlint-enable eslint/no-await-in-loop */
    expect(
      requests.map(({ url, headers, body, redirect }) => [
        url,
        Object.keys(headers).toSorted(),
        body.model,
        body.provider,
        redirect,
      ])
    ).toEqual(
      Array.from({ length: 2 }, () => [
        "https://openrouter.ai/api/v1/chat/completions",
        // The guard's own ask for routing metadata, beside the SDK's three (LS8).
        [
          "authorization",
          "content-type",
          "user-agent",
          "x-openrouter-metadata",
        ],
        "openai/gpt-6-astra",
        // Zero retention as declared, and GPT pinned to Azure with the fallback inside it (LS6, BM2).
        {
          zdr: true,
          data_collection: "deny",
          only: ["azure"],
          allow_fallbacks: true,
        },
        "error",
      ])
    );
  });

  it.each([
    "Anthropic/Claude-Sonnet-5.5",
    "anthropic/claude-sonnet-5.5:nitro",
    "anthropic/claude-sonnet-5.5:extended",
    "openrouter/auto",
    "~anthropic/claude-sonnet-latest",
  ])(
    'refuses "%s" from a flag before anything is composed or spent',
    (model) => {
      const [swap] = modelSwaps(["--model", `reply=${model}`]);
      expect(swap?.model).toBe(model);
      expect(() => composedFor(model, ["reply"])).toThrow(model);
    }
  );
});

describe("a run that fell back to another model says so (LS9)", () => {
  const swaps = [
    { route: "reply" as const, model: "anthropic/claude-sonnet-5.5" },
    { route: "coordinator" as const, model: "z-ai/glm-5.3" },
  ];

  it("counts the calls on a swapped route that another model answered, by who answered", () => {
    const rows = [
      {
        port: "llm",
        adapter: "openrouter",
        route: "reply",
        model: "anthropic/claude-sonnet-5.5",
      },
      {
        port: "llm",
        adapter: "openai",
        route: "reply",
        model: "gpt-6.1-terra",
      },
      {
        port: "llm",
        adapter: "openai",
        route: "reply",
        model: "gpt-6.1-terra",
      },
      {
        port: "llm",
        adapter: "openrouter",
        route: "coordinator",
        model: "z-ai/glm-5.3",
      },
      // Another route, and another port, are none of its business.
      { port: "llm", adapter: "openai", route: "triage", model: "gpt-6-luna" },
      { port: "search", adapter: "brave", route: "reply" },
    ];
    expect(fellBack(rows, swaps)).toEqual([
      {
        route: "reply",
        model: "anthropic/claude-sonnet-5.5",
        calls: 2,
        of: 3,
        by: { "gpt-6.1-terra on openai": 2 },
      },
      { route: "coordinator", model: "z-ai/glm-5.3", calls: 0, of: 1, by: {} },
    ]);
    expect(fellBackLines(fellBack(rows, swaps))).toEqual([
      "FELL BACK: reply was answered by gpt-6.1-terra on openai (2) on 2 of 3 calls, so this run does not measure anthropic/claude-sonnet-5.5 there.",
    ]);
  });

  it("prints nothing when every call was the swapped model's", () => {
    expect(
      fellBackLines(
        fellBack(
          [
            {
              adapter: "openrouter",
              route: "reply",
              model: "anthropic/claude-sonnet-5.5",
            },
          ],
          swaps
        )
      )
    ).toEqual([]);
  });
});
