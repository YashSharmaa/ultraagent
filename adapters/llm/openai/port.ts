import { createOpenAI } from "@ai-sdk/openai";
import type { OpenAIProvider } from "@ai-sdk/openai";
import type { DataHandling } from "@core/control-plane/types";
import {
  noResponseReason,
  PortError,
  registryWordsFor,
} from "@core/ports/common";
import type { AdapterDeps, CallUsage } from "@core/ports/common";
import { LlmUnavailableError } from "@core/ports/llm";
import type { LlmPort } from "@core/ports/llm";
import { createRoutePort } from "@core/ports/llm-route/port";
import {
  DecisionKeys,
  decisionBody,
  decisionNeedsWords,
  decisionResponseSchema,
  decisionResult,
} from "./decisions";
import { openaiDecisionPrice } from "./prices";
import { openaiVendor, saysOutOfCredit } from "./runtime-model";
import { guardedFetch } from "./wire";

const apiBase = "https://api.openai.com/v1";
function requireKey(deps: AdapterDeps) {
  const key = deps.env.OPENAI_API_KEY;
  if (!key) {
    throw new PortError("openai.missing_key", "OPENAI_API_KEY is not set.", {
      retryable: true,
    });
  }
  return key;
}

export function createOpenaiPort(
  handling: DataHandling,
  deps: AdapterDeps
): LlmPort {
  const egress = guardedFetch(handling, deps.fetch);
  const decisionKeys = new DecisionKeys();
  // Lazy, so creating the adapter touches nothing, and it stays cheap per process.
  let provider: OpenAIProvider | undefined;
  const openai = () =>
    (provider ??= createOpenAI({
      apiKey: requireKey(deps),
      // Explicit, or the SDK would read an ambient OPENAI_BASE_URL behind our back.
      baseURL: apiBase,
      name: "openai",
      fetch: egress,
    }));

  const routes = createRoutePort({
    deps,
    vendor: () => openaiVendor(openai()),
  });

  return {
    ...routes,

    /**
     * Fast classification on `POST /v1/decisions`, which the AI SDK does not cover. When
     * it is unavailable the same questions go through Responses with a JSON schema.
     */
    async decide(request, ctl) {
      const spec = deps.routeFor(request.route, ctl.market);
      const startedAt = deps.now();
      const account = (usage: Omit<CallUsage, "kind">) => {
        ctl.account?.({
          kind: "model",
          model: spec.model,
          route: request.route,
          attempt: "first",
          startedAt,
          endedAt: deps.now(),
          ...usage,
        });
      };
      const namedKey = request.promptCacheKey ?? "decide";
      // The registry's words, read only where the evidence holds a file, whose line is theirs
      // (`wire-note/file-attached`, PRG201); none in reach is no call (fail closed).
      const words = decisionNeedsWords(request)
        ? await registryWordsFor(deps.prompts, ctl)
        : undefined;
      // Built before anything is sent, so a line the seed cannot hold sends nothing.
      const body = JSON.stringify(
        decisionBody(
          { ...request, promptCacheKey: decisionKeys.keyFor(namedKey) },
          spec.model,
          words
        )
      );
      let response: Response | undefined;
      try {
        response = await egress(`${apiBase}/decisions`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${requireKey(deps)}`,
            "content-type": "application/json",
          },
          body,
          signal: ctl.signal,
        });
      } catch (error) {
        if (error instanceof PortError) throw error;
        // Sent and not answered. Nobody here can say it was not billed, and they got nothing.
        account({ state: "abandoned", reason: noResponseReason });
        if (ctl.signal.aborted) throw error;
      }
      if (response?.status === 401 || response?.status === 403) {
        throw new LlmUnavailableError("auth");
      }
      // Asking the same account again by another way cannot help with this one.
      if (response?.status === 429 || response?.status === 402) {
        const said = await response
          .clone()
          .text()
          .catch(() => "");
        if (response.status === 402 || saysOutOfCredit(said)) {
          throw new LlmUnavailableError("billing");
        }
      }
      if (response?.ok) {
        decisionKeys.note(
          namedKey,
          Number(response.headers.get("openai-processing-ms") ?? Number.NaN)
        );
        const answered = decisionResponseSchema.parse(await response.json());
        const used = {
          inputTokens: answered.usage?.input_tokens,
          cachedInputTokens:
            answered.usage?.input_tokens_details?.cached_tokens,
          cacheWriteTokens:
            answered.usage?.input_tokens_details?.cache_write_tokens,
          outputTokens: answered.usage?.output_tokens,
        };
        // Decisions has a table of its own, priced here: its output is free, which no model's
        // list price says (observability plan 3.3.3).
        account({
          state: "finished",
          ...used,
          costMicros: openaiDecisionPrice(used),
        });
        return decisionResult(answered, spec.model);
      }
      if (response && response.status >= 500) {
        account({ state: "abandoned", reason: noResponseReason });
      }
      return routes.decide(request, ctl);
    },
  };
}
