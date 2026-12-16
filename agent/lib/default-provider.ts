/**
 * Eve and the AI SDK resolve a string model id through a global default provider and
 * fall back to Vercel's gateway when there is none. So there always is one, and it
 * knows exactly one kind of id: a logical route such as `route/browserWorker/us`.
 * Anything else throws, which means no model call can reach the gateway by accident.
 */
import type { EveLanguageModel } from "eve";
import { productionComposition } from "@compose/production";
import { llmRouteSchema } from "@core/control-plane/types";
import { parseLogicalRouteId } from "@core/ports/llm";
import { ownEntry } from "@core/control-plane/decide";
import { populationOf } from "@core/telemetry/population";
import { workOfLogicalRoute } from "@core/telemetry/work";
import { promptCacheKey } from "./messaging/prompt-version";
import { withToolResultsBounded } from "./messaging/tool-results";
import { unwrapRuntimeModel } from "./runtime-model";

export class UnroutableModelError extends Error {
  constructor(kind: string, id: string) {
    super(`Refused to resolve ${kind} "${id}": it is not a logical route.`);
    this.name = "UnroutableModelError";
  }
}

const refuse = (kind: string) => (id: string) => {
  throw new UnroutableModelError(kind, id);
};

/**
 * `languageModel` must answer synchronously, and the gate is async. So this hands back
 * a stand-in that goes through the market's gate on each call, which also means a
 * toggle applies to a worker that is already running.
 *
 * Every tool result its model reads is held to the same one bound as the turn's own
 * (contract section 12, row 17; decision HX28), so a subagent's tools, the framework's
 * `bash` and `read_file` among them, are cut where the coordinator's are. There is no
 * turn here to tag, and `read_parked` reads on wherever the call offers it.
 */
function logicalModel(id: string): EveLanguageModel & {
  readonly supportedUrls: Readonly<Record<string, readonly RegExp[]>>;
} {
  const parsed = parseLogicalRouteId(id);
  const route = llmRouteSchema.safeParse(parsed?.route);
  if (!parsed || !route.success) {
    throw new UnroutableModelError("model", id);
  }
  // The turn that started this worker was admitted, so the beta check already ran.
  const stack = productionComposition.stackFor(parsed.market, {
    asDeployment: true,
  });
  const resolve = async () => {
    // What a logical route's calls served and for which group, so the cost row says so (OV4,
    // OV26). The person is not on the id: the row takes the identity's own ref when written.
    const population = await productionComposition.source
      .effective()
      .then(({ plane }) =>
        populationOf({
          subject: parsed.subject,
          standing: ownEntry(plane.markets, parsed.market)?.status,
          internal: productionComposition.internalSubjects().hashes,
        })
      )
      // A dimension on a cost row is never why a call failed.
      .catch(() => (parsed.subject ? ("tester" as const) : ("none" as const)));
    const binding = await stack.llm.runtimeModel(
      {
        route: route.data,
        // A subagent's session, which its parent writes into and no person does (PRG225).
        noPerson: true,
        // One stable key per route, so a new worker reads the cache like a new session.
        promptCacheKey: `${promptCacheKey}-${route.data}`,
      },
      {
        market: parsed.market,
        signal: new AbortController().signal,
        correlationHash: parsed.subject,
        trace: parsed.traceId
          ? {
              traceId: parsed.traceId,
              work: workOfLogicalRoute(route.data),
              population,
            }
          : undefined,
      }
    );
    return withToolResultsBounded(unwrapRuntimeModel(binding.model), undefined);
  };
  return {
    specificationVersion: "v4",
    provider: "logical-route",
    modelId: id,
    supportedUrls: {},
    doGenerate: async (options) => (await resolve()).doGenerate(options),
    doStream: async (options) => (await resolve()).doStream(options),
  };
}

export const guardedDefaultProvider = {
  languageModel: logicalModel,
  chatModel: refuse("chat model"),
  textEmbeddingModel: refuse("embedding model"),
  embeddingModel: refuse("embedding model"),
  imageModel: refuse("image model"),
  transcriptionModel: refuse("transcription model"),
  speechModel: refuse("speech model"),
  rerankingModel: refuse("reranking model"),
  videoModel: refuse("video model"),
  decisionModel: refuse("decision model"),
};

/** Called as the runtime loads. Idempotent, since modules can load more than once. */
export function installGuardedDefaultProvider() {
  Reflect.set(globalThis, "AI_SDK_DEFAULT_PROVIDER", guardedDefaultProvider);
}
