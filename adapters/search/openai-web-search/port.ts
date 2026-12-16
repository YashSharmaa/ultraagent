/**
 * OpenAI's hosted search, reached as a search adapter of its own: one call with one
 * sanitized query, on the fast route, unstored. The model answering a person never lists
 * this tool, so a kill on this adapter is a kill on hosted search. What it is told is the prompt
 * registry's (`system/web-search`, registry batch 6, decision PRG193), read for each search from
 * the words the composition hands this adapter.
 */
import { z } from "zod";
import type { DataHandling } from "@core/control-plane/types";
import {
  assertRequiredParams,
  PortError,
  registryWordsFor,
  withRequiredParams,
} from "@core/ports/common";
import type { AdapterDeps, CallUsage } from "@core/ports/common";
import { registeredWords } from "@core/ports/registered-text";
import type { SearchHit, SearchPort } from "@core/ports/search";

/**
 * $10 per thousand searches plus the tokens, from OpenAI's pricing page on 2026-11-04, in
 * millionths of a dollar. It runs on the fast route's model, whose tokens are priced here.
 * Any other model has no figure, and goes down as an unknown cost.
 */
const searchTokenPrices = {
  "gpt-6-luna": { input: 0.1, cached: 0.01, cacheWrite: 0.125, output: 0.5 },
} as const satisfies Readonly<
  Record<
    string,
    {
      readonly input: number;
      readonly cached: number;
      readonly cacheWrite: number;
      readonly output: number;
    }
  >
>;
const microsPerSearch = 10_000;

export function openaiWebSearchPrice(usage: CallUsage) {
  const price = Object.entries(searchTokenPrices).find(
    ([model]) => model === usage.model
  )?.[1];
  const { inputTokens, outputTokens } = usage;
  if (!price || inputTokens === undefined || outputTokens === undefined) {
    return undefined;
  }
  const cached = usage.cachedInputTokens ?? 0;
  const written = usage.cacheWriteTokens ?? 0;
  return Math.ceil(
    microsPerSearch * (usage.calls ?? 1) +
      Math.max(0, inputTokens - cached - written) * price.input +
      cached * price.cached +
      written * price.cacheWrite +
      outputTokens * price.output
  );
}

const endpoint = "https://api.openai.com/v1/responses";
const searchLimitMs = 20_000;

const responseSchema = z.looseObject({
  usage: z
    .looseObject({
      input_tokens: z.number().optional(),
      input_tokens_details: z
        .looseObject({
          cached_tokens: z.number().optional(),
          cache_write_tokens: z.number().optional(),
        })
        .optional(),
      output_tokens: z.number().optional(),
    })
    .optional(),
  output: z.array(
    z.looseObject({
      type: z.string(),
      content: z
        .array(
          z.looseObject({
            type: z.string(),
            text: z.string().optional(),
            annotations: z
              .array(
                z.looseObject({
                  type: z.string(),
                  url: z.string().optional(),
                  title: z.string().optional(),
                })
              )
              .optional(),
          })
        )
        .optional(),
    })
  ),
});

function resultsFrom(body: z.infer<typeof responseSchema>, limit: number) {
  const parts = body.output.flatMap((item) => item.content ?? []);
  const answer = parts
    .map((part) => part.text ?? "")
    .join(" ")
    .trim();
  const seen = new Set<string>();
  const hits: SearchHit[] = [];
  for (const part of parts) {
    for (const note of part.annotations ?? []) {
      if (note.type === "url_citation" && note.url && !seen.has(note.url)) {
        seen.add(note.url);
        hits.push({
          url: note.url,
          title: note.title ?? note.url,
          // The summary is what the model answers from, so it goes with the first source.
          snippet: hits.length === 0 ? answer : "",
        });
      }
    }
  }
  // A live feed, as for the weather, answers with no citation, and a hit needs an address.
  return hits.length > 0
    ? { hits: hits.slice(0, limit) }
    : { hits, answer: answer === "" ? undefined : answer };
}

export function createOpenaiWebSearchPort(
  handling: DataHandling,
  deps: AdapterDeps
): SearchPort {
  return {
    async search(query, ctl) {
      const key = deps.env.OPENAI_API_KEY;
      if (!key) {
        throw new PortError(
          "search.missing_key",
          "OPENAI_API_KEY is not set.",
          {
            retryable: true,
          }
        );
      }
      const started = deps.now();
      const model = deps.routeFor("triage", ctl.market).model;
      // The registry's words for this search; none in reach is no search (fail closed).
      const words = await registryWordsFor(deps.prompts, ctl);
      const body = withRequiredParams(handling, {
        model,
        instructions: registeredWords(words.text("system/web-search")),
        input: query.text,
        tools: [{ type: "web_search" }],
        // Stated, because the default thinks longer and searching is the point. In a small
        // live sample every effort took 7 to 10 seconds, and most of that is the search.
        reasoning: { effort: "low" },
        stream: false,
      });
      assertRequiredParams(handling, body);
      const response = await deps
        .fetch(endpoint, {
          method: "POST",
          headers: {
            authorization: `Bearer ${key}`,
            "content-type": "application/json",
          },
          body: JSON.stringify(body),
          signal: AbortSignal.any([
            ctl.signal,
            AbortSignal.timeout(searchLimitMs),
          ]),
        })
        .catch((cause: unknown) => {
          throw new PortError("search.unreachable", "Search did not answer.", {
            retryable: true,
            cause,
          });
        });
      if (!response.ok) {
        throw new PortError(
          "search.status",
          `Search answered ${String(response.status)}.`,
          { retryable: response.status >= 429 }
        );
      }
      const parsed = responseSchema.parse(await response.json());
      ctl.account?.({
        kind: "search",
        model,
        calls: 1,
        inputTokens: parsed.usage?.input_tokens,
        cachedInputTokens: parsed.usage?.input_tokens_details?.cached_tokens,
        cacheWriteTokens:
          parsed.usage?.input_tokens_details?.cache_write_tokens,
        outputTokens: parsed.usage?.output_tokens,
        state: "finished",
      });
      return {
        ...resultsFrom(parsed, query.maxResults ?? 6),
        latencyMs: deps.now() - started,
      };
    },
  };
}
