import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { generateText, streamText } from "ai";
import { z } from "zod";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import type { Composition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import { validateControlPlane } from "@core/control-plane/define";
import { controlPlaneTree, setAtPath } from "@core/control-plane/overrides";
import { startFakeBedrock } from "@tests/helpers/fake-claude";
import { startFakeOpenai } from "@tests/helpers/fake-openai";
import type { FakeOpenai } from "@tests/helpers/fake-openai";

interface HoistedComposition {
  composition?: Composition;
}

const state = vi.hoisted((): HoistedComposition => ({}));

vi.mock("@compose/production", () => ({
  get productionComposition() {
    return state.composition;
  },
}));

const {
  guardedDefaultProvider,
  installGuardedDefaultProvider,
  UnroutableModelError,
} = await import("@agent/lib/default-provider");

let fake: FakeOpenai;

beforeEach(async () => {
  fake = await startFakeOpenai();
  state.composition = createComposition({
    file: controlPlane,
    registry: adapterRegistry,
    production: false,
    now: () => Date.parse("2026-11-10T12:00:00Z"),
    readEnv: (name) => (name === "OPENAI_API_KEY" ? "test-key" : undefined),
    fetch: fake.fetch,
  });
  installGuardedDefaultProvider();
});

afterEach(async () => {
  await fake.close();
  Reflect.deleteProperty(globalThis, "AI_SDK_DEFAULT_PROVIDER");
});

describe("the guarded default provider", () => {
  it.each([
    "openai/gpt-6.1-sol-fast",
    "meta/muse-spark-1.3",
    "gpt-6.1-terra",
    "route/browserWorker",
    "route/notARoute/dev",
    "route/browserWorker/dev/extra",
    "",
  ])("refuses %j outright, so nothing can reach a gateway", (model) => {
    expect(() => streamText({ model, prompt: "hello", maxRetries: 0 })).toThrow(
      UnroutableModelError
    );
    expect(fake.requests).toEqual([]);
  });

  it("refuses to resolve anything but a language model", () => {
    const { embeddingModel, imageModel, decisionModel } =
      guardedDefaultProvider;
    expect(() => embeddingModel("x")).toThrow(UnroutableModelError);
    expect(() => imageModel("x")).toThrow(UnroutableModelError);
    expect(() => decisionModel("x")).toThrow(UnroutableModelError);
  });

  it("resolves a logical route through the market's gate, to the direct route", async () => {
    fake.script({ kind: "text", text: "from the worker route" });
    const result = streamText({
      model: "route/browserWorker/dev",
      prompt: "hello",
      maxRetries: 0,
    });
    expect(await result.text).toBe("from the worker route");
    expect(fake.requests).toHaveLength(1);
    const body = fake.requests[0]?.body;
    expect(body?.store).toBe(false);
    expect(body?.reasoning).toEqual({ effort: "low" });
  });

  // A new worker should read the cache like a new session does. Its first call had none.
  it("gives a worker's calls a prompt cache key, stable per route", async () => {
    for (const prompt of ["one", "two"]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Two calls, one after the other.
      await generateText({
        model: "route/browserWorker/dev",
        prompt,
        maxRetries: 0,
      });
    }
    const keys = fake.requests.map((request) =>
      z.string().parse(request.body.prompt_cache_key)
    );
    expect(keys).toHaveLength(2);
    expect(keys[1]).toBe(keys[0]);
    expect(keys[0]).toContain("browserWorker");
  });

  // A subagent's tools, the framework's `bash` and `read_file` among them, are held to the same
  // one bound as the turn's own (row 17, decision HX28). Only the prompt sent changes.
  it("holds every tool result its model reads to the one bound, as the turn's own are", async () => {
    fake.script({ kind: "text", text: "read it" });
    const long = "x".repeat(40_000);
    await generateText({
      model: "route/browserWorker/dev",
      messages: [
        { role: "user", content: "what does the page say?" },
        {
          role: "assistant",
          content: [
            {
              type: "tool-call",
              toolCallId: "call-1",
              toolName: "browser_snapshot",
              input: { session_id: "s1" },
            },
          ],
        },
        {
          role: "tool",
          content: [
            {
              type: "tool-result",
              toolCallId: "call-1",
              toolName: "browser_snapshot",
              output: { type: "text", value: long },
            },
          ],
        },
      ],
      maxRetries: 0,
    });
    const sent = z
      .array(z.looseObject({ type: z.string().optional() }))
      .parse(fake.requests[0]?.body.input)
      .find((item) => item.type === "function_call_output");
    const { output } = z.looseObject({ output: z.string() }).parse(sent);
    expect(output.startsWith("x".repeat(32_000))).toBe(true);
    expect(output).not.toContain("x".repeat(32_001));
    expect(output).toContain(
      "This result was cut at 32000 of 40000 characters"
    );
  });

  it("works for a call that does not stream", async () => {
    fake.script({ kind: "text", text: "fine" });
    const { text } = await generateText({
      model: "route/compaction/dev",
      prompt: "hello",
      maxRetries: 0,
    });
    expect(text).toBe("fine");
  });

  it("will not serve a market that is off, even from a logical route", async () => {
    const result = streamText({
      model: "route/browserWorker/eu",
      prompt: "hello",
      maxRetries: 0,
      onError: () => undefined,
    });
    await expect(result.text).rejects.toBeDefined();
    expect(fake.requests).toEqual([]);
  });
});

describe("the guarded default provider, on a market that moved to Claude", () => {
  async function onClaude() {
    const bedrock = await startFakeBedrock();
    bedrock.script({ kind: "text", text: "from claude" });
    const edited = validateControlPlane(
      setAtPath(
        controlPlaneTree(controlPlane),
        "markets.dev.stack",
        "bedrock-claude-eu"
      )
    );
    if (!edited.ok) throw new Error(edited.issues.join("\n"));
    const env = new Map([
      ["AWS_ACCESS_KEY_ID", "AKIATESTTESTTEST"],
      ["AWS_SECRET_ACCESS_KEY", "test-secret"],
      ["AWS_REGION", "eu-central-1"],
    ]);
    state.composition = createComposition({
      file: edited.plane,
      registry: adapterRegistry,
      production: false,
      now: () => Date.parse("2026-11-10T12:00:00Z"),
      readEnv: (name) => env.get(name),
      fetch: bedrock.fetch,
    });
    return bedrock;
  }

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("goes to that vendor through the gate, and nothing goes anywhere else", async () => {
    const bedrock = await onClaude();
    // The fake server sits on this machine, so anything else went looking for a gateway.
    const realFetch = globalThis.fetch;
    const elsewhere = vi.fn<(hostname: string) => void>();
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
      const { hostname } = new URL(
        input instanceof Request ? input.url : input
      );
      if (hostname !== "127.0.0.1") elsewhere(hostname);
      return realFetch(input, init);
    });
    const result = streamText({
      model: "route/browserWorker/dev",
      prompt: "hello",
      maxRetries: 0,
    });
    expect(await result.text).toBe("from claude");
    expect(bedrock.modelRequests()[0]?.path).toBe(
      "/model/eu.anthropic.claude-sonnet-5-5/invoke-with-response-stream"
    );
    expect(elsewhere).not.toHaveBeenCalled();
    await bedrock.close();
  });

  it.each([
    "anthropic/claude-sonnet-5-5",
    "bedrock/eu.anthropic.claude-sonnet-5-5",
    "eu.anthropic.claude-sonnet-5-5",
    "claude-sonnet-5-5",
    "azure/gpt-6.1-terra",
  ])(
    "still refuses %j, so a vendor's own id cannot find a gateway",
    async (model) => {
      const bedrock = await onClaude();
      expect(() =>
        streamText({ model, prompt: "hello", maxRetries: 0 })
      ).toThrow(UnroutableModelError);
      expect(bedrock.requests).toEqual([]);
      await bedrock.close();
    }
  );
});
