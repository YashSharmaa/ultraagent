/**
 * What an LLM adapter does once it can open a model: bind a route for the framework,
 * answer a one-off completion, and decide through structured output. An adapter supplies
 * the vendor, and every vendor gets the same budget, sentinel and refusal behaviour.
 */
import { jsonValueSchema } from "../../control-plane/types";
import type { LlmRoute, LlmRouteSpec } from "../../control-plane/types";
import { PortError, registryWordsFor } from "../common";
import type { AdapterDeps, Ctl, RouteIssue } from "../common";
import { nameWithDetail, truncationMarker, workSentinel } from "../llm";
import { registeredWords } from "../registered-text";
import type { RegistryWords } from "../registered-text";
import type {
  CompleteRequest,
  CompleteResult,
  DecideRequest,
  DecideResult,
  LlmMessage,
  LlmPort,
  RuntimeModelBinding,
  RuntimeModelRequest,
  TierDegradation,
} from "../llm";
import { decisionAnswers, decisionPrompt, decisionSchema } from "./decide";
import { createRouteModel, routeBudgetMs, routeFirstOutputMs } from "./model";
import type {
  RouteCall,
  RouteGenerated,
  RoutePart,
  RouteRuntime,
  RouteVendor,
} from "./model";

function toUserContent(message: Exclude<LlmMessage, { role: "system" }>) {
  return message.content.map((part) =>
    part.type === "text"
      ? { type: "text", text: part.text }
      : {
          type: "file",
          mediaType: part.mediaType,
          data: { type: "data", data: part.bytes },
          // The detail rides in the name, which a vendor that knows detail reads (MVQ4).
          filename:
            part.type === "image" && part.detail !== undefined
              ? nameWithDetail(
                  "picture",
                  part.mediaType.split("/")[1] ?? "jpg",
                  part.detail
                )
              : undefined,
        }
  );
}

function textContent(message: Exclude<LlmMessage, { role: "system" }>) {
  return message.content.flatMap((part) =>
    part.type === "text" ? [{ type: "text", text: part.text }] : []
  );
}

/**
 * A system message's words: each part's registered text, as the registry filled it. A part that is
 * not registered text is refused, never sent empty (PRG40).
 */
function systemText(message: Extract<LlmMessage, { role: "system" }>) {
  return message.content.map((part) => registeredWords(part.text)).join("\n");
}

/** The port's neutral messages in the shape a provider takes. */
function toPrompt(messages: readonly LlmMessage[]): RouteCall["prompt"] {
  return messages.flatMap((message): RouteCall["prompt"] => {
    switch (message.role) {
      case "system":
        return [
          {
            role: "system",
            content: systemText(message),
          },
        ];
      case "user":
        return [{ role: "user", content: toUserContent(message) }];
      case "assistant":
        return [{ role: "assistant", content: textContent(message) }];
      case "tool":
        return [
          {
            role: "tool",
            content: [
              {
                type: "tool-result",
                toolCallId: message.toolCallId,
                toolName: "tool",
                output: {
                  type: "text",
                  value: textContent(message)
                    .map((part) => part.text)
                    .join("\n"),
                },
              },
            ],
          },
        ];
      default:
        return [];
    }
  });
}

function finishReasonOf(raw: string): CompleteResult["finishReason"] {
  switch (raw) {
    case "stop":
      return "stop";
    case "tool-calls":
      return "tool_calls";
    case "length":
      return "length";
    case "content-filter":
      return "refused";
    default:
      return "error";
  }
}

function requireContextWindow(spec: LlmRouteSpec, route: LlmRoute) {
  if (spec.contextWindowTokens === undefined || spec.reasoning === undefined) {
    throw new PortError(
      "route.not_runtime",
      `Route "${route}" cannot drive a turn: it needs contextWindowTokens and reasoning.`
    );
  }
  return {
    contextWindowTokens: spec.contextWindowTokens,
    reasoning: spec.reasoning,
  };
}

type TextPart = RoutePart & { readonly type: "text"; readonly text: string };
type ToolCallPart = RoutePart & {
  readonly type: "tool-call";
  readonly toolCallId: string;
  readonly toolName: string;
  readonly input: string;
};

const isTextPart = (part: RoutePart): part is TextPart => part.type === "text";
const isToolCall = (part: RoutePart): part is ToolCallPart =>
  part.type === "tool-call";

function textOf(result: RouteGenerated) {
  return result.content
    .filter(isTextPart)
    .map((part) => part.text)
    .join("");
}

function usageOf(result: RouteGenerated) {
  return {
    inputTokens: result.usage.inputTokens.total ?? 0,
    cachedInputTokens: result.usage.inputTokens.cacheRead ?? 0,
    outputTokens: result.usage.outputTokens.total ?? 0,
  };
}

export interface RoutePortOptions {
  readonly deps: AdapterDeps;
  /** Built on first use, so creating an adapter reads and reaches nothing. */
  readonly vendor: () => RouteVendor;
  /** Room for a decision, where a vendor counts its thinking against this limit. */
  readonly decideMaxOutputTokens?: number;
}

/** A vendor's degradations as the doctor reads them. */
export function degradedIssues(
  modelId: string,
  degraded: readonly TierDegradation[]
): readonly RouteIssue[] {
  return degraded.map(({ setting, asked, sent }) => ({
    kind: "degraded",
    modelId,
    setting,
    asked,
    sent,
  }));
}

/**
 * A one-off call's own effort in place of its route's, where the route states one (SXS4-6): on the
 * route, and so on each of its models, and on the route a re-run with tools goes to.
 */
function thinkingAsAsked(
  spec: LlmRouteSpec,
  reasoning: CompleteRequest["reasoning"]
): LlmRouteSpec {
  return reasoning !== undefined && spec.reasoning !== undefined
    ? { ...spec, reasoning }
    : spec;
}

export function createRoutePort(options: RoutePortOptions): LlmPort {
  const { deps } = options;

  /**
   * The registry's words for this call's notes (registry batch 6, PRG190), where the composition
   * handed any: a call that needs one and has none fails where it needs it.
   */
  function wordsFor(ctl: Ctl): Promise<RegistryWords | undefined> {
    return deps.prompts === undefined
      ? Promise.resolve(undefined)
      : deps.prompts(ctl);
  }

  /** Everything the port does on one route shares this. */
  function routeRuntime(
    route: LlmRoute,
    ctl: Ctl,
    words: RegistryWords | undefined,
    extra: Pick<
      RuntimeModelRequest,
      | "promptCacheKey"
      | "observe"
      | "outputStarted"
      | "admitCall"
      | "admitToolCall"
      | "toolsRoute"
      | "summaryHead"
      | "summaryCallHead"
      | "behindIt"
      | "noPerson"
      | "ledgerDigest"
      | "firstBubble"
      | "handOverAtSentinel"
      | "verbosity"
    > &
      Pick<CompleteRequest, "reasoning"> = {}
  ): RouteRuntime {
    const spec = thinkingAsAsked(
      deps.routeFor(route, ctl.market),
      extra.reasoning
    );
    return {
      vendor: options.vendor(),
      market: ctl.market,
      route,
      // A depth turn's verbosity raises only a route that sends one (W37).
      spec:
        extra.verbosity !== undefined && spec.verbosity !== undefined
          ? { ...spec, verbosity: extra.verbosity }
          : spec,
      toolsSpec: () =>
        thinkingAsAsked(
          deps.routeFor(extra.toolsRoute ?? "coordinator", ctl.market),
          extra.reasoning
        ),
      now: deps.now,
      deadlineAt: ctl.deadlineAt,
      promptCacheKey: extra.promptCacheKey,
      observe: extra.observe,
      outputStarted: extra.outputStarted,
      admitCall: extra.admitCall,
      admitToolCall: extra.admitToolCall,
      summaryHead: extra.summaryHead,
      summaryCallHead: extra.summaryCallHead,
      behindIt: extra.behindIt,
      noPerson: extra.noPerson,
      ledgerDigest: extra.ledgerDigest,
      firstBubble: extra.firstBubble,
      handOverAtSentinel: extra.handOverAtSentinel,
      account: ctl.account,
      words,
    };
  }

  return {
    async decide(request: DecideRequest, ctl): Promise<DecideResult> {
      // The framing line is the registry's, so a decision with no words in reach does not go.
      const words = await registryWordsFor(deps.prompts, ctl);
      const runtime = routeRuntime(request.route, ctl, words, {
        promptCacheKey: request.promptCacheKey,
      });
      const result = await createRouteModel(runtime).doGenerate({
        prompt: decisionPrompt(toPrompt(request.input), words),
        abortSignal: ctl.signal,
        reasoning: runtime.spec.reasoning ?? "none",
        maxOutputTokens: options.decideMaxOutputTokens,
        responseFormat: {
          type: "json",
          name: "decision",
          schema: decisionSchema(request.questions),
        },
      });
      return {
        answers: decisionAnswers(textOf(result), request.questions),
        usage: usageOf(result),
      };
    },

    async complete(request: CompleteRequest, ctl) {
      const runtime = routeRuntime(request.route, ctl, await wordsFor(ctl), {
        behindIt: request.behindIt,
        reasoning: request.reasoning,
      });
      const result = await createRouteModel(runtime).doGenerate({
        prompt: toPrompt(request.messages),
        abortSignal: ctl.signal,
        reasoning: runtime.spec.reasoning ?? "none",
        maxOutputTokens: request.maxOutputTokens,
        tools: request.tools?.map((tool) => ({
          type: "function",
          name: tool.name,
          // The registry's words, or the call's refusal before a byte goes (PRG214).
          description: registeredWords(tool.description),
          inputSchema: tool.parameters,
        })),
      });
      return {
        text: textOf(result)
          .replaceAll(truncationMarker, "")
          .replaceAll(workSentinel, ""),
        toolCalls: result.content.filter(isToolCall).map((part) => ({
          id: part.toolCallId,
          name: part.toolName,
          input: jsonValueSchema.parse(JSON.parse(part.input)),
        })),
        finishReason: finishReasonOf(result.finishReason.unified),
        usage: usageOf(result),
      };
    },

    runtimeModel(request, ctl): Promise<RuntimeModelBinding> {
      // Async by the port's contract. A missing key or route is a rejected call.
      return Promise.resolve()
        .then(() => wordsFor(ctl))
        .then((words) => {
          const runtime = routeRuntime(request.route, ctl, words, request);
          const { contextWindowTokens, reasoning } = requireContextWindow(
            runtime.spec,
            request.route
          );
          return {
            model: createRouteModel(runtime),
            modelContextWindowTokens: contextWindowTokens,
            reasoning,
            modelOptions: runtime.vendor.bindingOptions({
              spec: runtime.spec,
              promptCacheKey: runtime.promptCacheKey,
            }),
            degraded: runtime.vendor.prepare({
              spec: runtime.spec,
              modelId: runtime.spec.model,
              call: { prompt: [] },
              promptCacheKey: runtime.promptCacheKey,
            }).degraded,
            budgetMs: routeBudgetMs(runtime.spec),
            firstOutputMs: routeFirstOutputMs(runtime.spec),
          };
        });
    },
  };
}
