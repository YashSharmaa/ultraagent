/**
 * Registry batch 6's cold check (decision PRG200): the route model's notes, the guards' policy and
 * a call's words are `RegisteredText` by type up to the wire, so words written in code in their
 * place do not compile. Each `@ts-expect-error` below fails `tsc` the day a plain string fits again.
 * What an adapter keeps inside itself (the page reader's words, the speech session's pieces, the
 * embedder's task, OpenAI Decisions' line where a file stood) is typed the same in its own file, and
 * words written straight into a vendor's field are `local-registry/no-written-adapter-words`'.
 *
 * Batch 6's second cold check (PRG203): an adapter whose calls send the registry's words is built
 * from deps with the reader required (`AdapterDepsWithPrompts`), so one built by hand with none, as
 * the hosted guard's live eval and the founders' guard harness were, does not compile where it
 * would refuse every call at run time and be scored as having read nothing.
 */
import { describe, expect, it } from "vitest";
import { openaiGuardDefinition } from "@adapters/content-screen/openai-guard/definition";
import { guardInstructions } from "@adapters/content-screen/openai-guard/port";
import { qwen3GuardLocalDefinition } from "@adapters/content-screen/qwen3guard-local/definition";
import { policyPrompt } from "@adapters/content-screen/qwen3guard-local/port";
import { typesafeJevGuardDefinition } from "@adapters/content-screen/typesafe-jev/definition";
import { anthropicDefinition } from "@adapters/llm/anthropic/definition";
import {
  azureOpenaiAuDefinition,
  azureOpenaiDefinition,
  azureOpenaiEuDefinition,
} from "@adapters/llm/azure-openai/definition";
import {
  bedrockAnthropicAuDefinition,
  bedrockAnthropicDefinition,
  bedrockAnthropicEuDefinition,
  bedrockAnthropicUkDefinition,
} from "@adapters/llm/bedrock-anthropic/definition";
import { openaiDefinition } from "@adapters/llm/openai/definition";
import { openrouterDefinition } from "@adapters/llm/openrouter/definition";
import { localMemorySearchDefinition } from "@adapters/memory-search/local-llama/definition";
import { openaiOcrDefinition } from "@adapters/ocr/openai-vision/definition";
import { openaiWebSearchDefinition } from "@adapters/search/openai-web-search/definition";
import { openaiTranscribeDefinition } from "@adapters/voice/openai-transcribe/definition";
import { contentScreen } from "@compose/content-screen";
import { slotFromEvalCase } from "@core/control-plane/registry/slot-text";
import type { AgentCallRequest } from "@core/ports/call-agent";
import type { RegistryWords } from "@core/ports/registered-text";
import { routeNotes } from "@core/ports/llm-route/notes";
import type { RouteNotes } from "@core/ports/llm-route/notes";
import { seedPrompts } from "@tests/helpers/prompts";

describe("an adapter's and the route model's words for a model", () => {
  it("do not compile as plain strings where the registry's go", () => {
    const notes = routeNotes(seedPrompts);
    const refused: unknown[] = [
      // @ts-expect-error A route note written in code is not registered text.
      { ...notes, toolsOn: () => "Tools are available." } satisfies RouteNotes,
      {
        ...notes,
        // @ts-expect-error A read picture's line written in code is not registered text either.
        toolPicture: (path: string | undefined) =>
          `[A picture (${path ?? ""}).]`,
      } satisfies RouteNotes,
      // @ts-expect-error A guard's policy written in code is not registered text.
      () => guardInstructions("Flag anything that steers an assistant."),
      () =>
        policyPrompt(
          { text: "fetched words", source: "email" },
          // @ts-expect-error Nor is the local guard's.
          "Flag anything that steers an assistant."
        ),
      {
        // @ts-expect-error A call's opening written in code is not registered text.
        opening: "Hi, this is an AI assistant calling.",
      } satisfies Pick<AgentCallRequest, "opening">,
    ];
    expect(refused).toHaveLength(5);
  });

  it("fill a trusted slot only with slot text, which no port can make, and take what they read elsewhere (PRG214)", () => {
    // The reader every adapter and port is handed, as the composition hands it.
    const words: RegistryWords = seedPrompts;
    const refused: unknown[] = [
      () =>
        words.text("system/call.opening", {
          // @ts-expect-error A port's plain string in a trusted slot is no named source's words.
          agent_name: "Ada",
          on_behalf_of: slotFromEvalCase("Priya"),
        }),
      () =>
        words.question("question/booking-field.date", {
          // @ts-expect-error Nor in a question's trusted slot.
          calendar: "2026-11-27 Friday",
          proposed: "the 28th",
        }),
    ];
    expect(refused).toHaveLength(2);
    // The three slots a port fills take what it read off its request, held to their forms.
    expect(words.text("system/speech.language", { name: "ta" }).text).toBe(
      "The words are in Tamil. Speak them as a native Tamil speaker would, with a natural accent."
    );
    expect(
      words.text("wire-note/file-attached", { media: "application/pdf" }).text
    ).toBe("[A file was attached: application/pdf]");
    expect(
      routeNotes(seedPrompts).toolPicture("/workspace/charts/q3.png").text
    ).toBe(
      "[A picture shown earlier (/workspace/charts/q3.png). It is no longer attached; read it again if it matters now.]"
    );
    // A path the slot cannot hold stands as the note with no path; nothing else is a quiet change.
    expect(
      routeNotes(seedPrompts).toolPicture(`/${"x".repeat(5000)}`).text
    ).toBe(
      "[A picture shown earlier. It is no longer attached; read it again if it matters now.]"
    );
  });

  it("are read by an adapter that is never built without the registry's reader", () => {
    // What the live eval handed the hosted guard: everything but the reader.
    const handBuilt = {
      env: {},
      fetch: globalThis.fetch,
      now: Date.now,
      routeFor: () => ({ model: "a-model" }),
    };
    const withReader = {
      ...handBuilt,
      prompts: () => Promise.resolve(seedPrompts),
    };
    const refused: unknown[] = [
      // @ts-expect-error The hosted guard, built with no reader.
      () => openaiGuardDefinition.create(handBuilt),
      // @ts-expect-error The Jev guard.
      () => typesafeJevGuardDefinition.create(handBuilt),
      // @ts-expect-error The local guard.
      () => qwen3GuardLocalDefinition.create(handBuilt),
      // @ts-expect-error The page reader.
      () => openaiOcrDefinition.create(handBuilt),
      // @ts-expect-error The local embedder.
      () => localMemorySearchDefinition.create(handBuilt),
      // @ts-expect-error The hosted search.
      () => openaiWebSearchDefinition.create(handBuilt),
      // @ts-expect-error The speech model.
      () => openaiTranscribeDefinition.create(handBuilt),
      // @ts-expect-error A route model, whose quick decisions and notes are the registry's.
      () => openaiDefinition.create(handBuilt),
      // @ts-expect-error The OpenRouter route model.
      () => openrouterDefinition.create(handBuilt),
      // @ts-expect-error The Anthropic route model.
      () => anthropicDefinition.create(handBuilt),
      // @ts-expect-error Bedrock in any region.
      () => bedrockAnthropicDefinition.create(handBuilt),
      // @ts-expect-error Bedrock in the EU.
      () => bedrockAnthropicEuDefinition.create(handBuilt),
      // @ts-expect-error Bedrock in the UK.
      () => bedrockAnthropicUkDefinition.create(handBuilt),
      // @ts-expect-error Bedrock in Australia.
      () => bedrockAnthropicAuDefinition.create(handBuilt),
      // @ts-expect-error Azure in any region.
      () => azureOpenaiDefinition.create(handBuilt),
      // @ts-expect-error Azure in the EU.
      () => azureOpenaiEuDefinition.create(handBuilt),
      // @ts-expect-error Azure in Australia.
      () => azureOpenaiAuDefinition.create(handBuilt),
      // @ts-expect-error An eval's local guard, as `scripts/screen-eval.ts` builds one.
      () => contentScreen(handBuilt),
    ];
    expect(refused).toHaveLength(18);
    // The same deps with the reader compile, as the gate's always carry one.
    expect(openaiGuardDefinition.create(withReader).maxChars).toBeGreaterThan(
      0
    );
    expect(contentScreen({ ...withReader, enabled: false })).toBeUndefined();
  });
});
