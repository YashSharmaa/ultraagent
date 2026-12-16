/**
 * Our span and metric names, as OpenTelemetry's GenAI conventions spell them. This is the only
 * place anything outside this repository's own names appears, because those conventions are
 * still in Development and change under us (decision 30). Nothing in the database depends on
 * these names, so following a new revision is an edit to this file and nothing else.
 *
 * Pinned to open-telemetry/semantic-conventions-genai at the commit below, read 2026-11-05.
 * The repository has no releases, so a commit is the only stable thing to name. Content
 * attributes (`gen_ai.input.messages` and the like) are not mapped, and cannot be: nothing on
 * our side holds a value for them.
 */
import type {
  MetricName,
  SpanAttributeName,
  SpanName,
} from "@core/ports/telemetry";

export const pinnedConventionsCommit =
  "7ee94bbe6cde544f78a3598218da1ef7c78ed7bf";

/** Spans the conventions have a name for. Everything else exports under our own name. */
const spanOperations: Readonly<Partial<Record<SpanName, string>>> = {
  turn: "invoke_agent",
  "triage.decide": "chat",
  "voice.transcribe": "generate_content",
  "memory.search": "search_memory",
  "memory.write": "upsert_memory",
  "model.call": "chat",
  "tool.execute": "execute_tool",
  "subagent.run": "invoke_agent",
  "search.query": "retrieval",
  "browser.session": "execute_tool",
  "browser.step": "execute_tool",
  "vault.fill": "execute_tool",
  "connector.call": "execute_tool",
  "job.background": "invoke_workflow",
};

export function exportedSpanName(
  name: SpanName,
  attributes: {
    readonly model?: string | number | boolean | undefined;
    readonly tool_name?: string | number | boolean | undefined;
  }
) {
  const operation = spanOperations[name];
  if (!operation) return name;
  if (operation === "chat" && attributes.model !== undefined) {
    return `chat ${String(attributes.model)}`;
  }
  if (operation === "execute_tool" && attributes.tool_name !== undefined) {
    return `execute_tool ${String(attributes.tool_name)}`;
  }
  return operation;
}

export function operationOf(name: SpanName) {
  return spanOperations[name];
}

/** Attributes the conventions name. Everything else goes under `agent.` as itself. */
const attributeNames: Readonly<Partial<Record<SpanAttributeName, string>>> = {
  model: "gen_ai.request.model",
  adapter: "gen_ai.provider.name",
  input_tokens: "gen_ai.usage.input_tokens",
  output_tokens: "gen_ai.usage.output_tokens",
  cached_tokens: "gen_ai.usage.cache_read.input_tokens",
  reasoning_tokens: "gen_ai.usage.reasoning.output_tokens",
  finish_reason: "gen_ai.response.finish_reasons",
  provider_response_id: "gen_ai.response.id",
  tool_name: "gen_ai.tool.name",
  tool_call_id: "gen_ai.tool.call.id",
  prompt_version: "gen_ai.prompt.version",
  reasoning_level: "gen_ai.request.reasoning.level",
};

export function exportedAttributeName(name: SpanAttributeName) {
  return attributeNames[name] ?? `agent.${name}`;
}

const metricNames: Readonly<Partial<Record<MetricName, string>>> = {
  "turn.ttft": "gen_ai.client.inference.time_to_first_chunk",
};

export function exportedMetricName(name: MetricName) {
  return metricNames[name] ?? `agent.${name}`;
}
