import type { EveLanguageModel } from "eve";
import { z } from "zod";
import type { RuntimeModel, RuntimeModelBinding } from "@core/ports/llm";

const languageModelSchema = z.looseObject({
  doGenerate: z.instanceof(Function),
  doStream: z.instanceof(Function),
  modelId: z.string(),
  provider: z.string(),
  specificationVersion: z.enum(["v2", "v3", "v4"]),
});

function isLanguageModel(model: RuntimeModel): model is EveLanguageModel {
  return languageModelSchema.safeParse(model).success;
}

/** The one place a port's opaque model handle becomes something the framework can call. */
export function unwrapRuntimeModel(model: RuntimeModel): EveLanguageModel {
  if (!isLanguageModel(model)) {
    throw new TypeError("The LLM port returned something that is not a model.");
  }
  return model;
}

const modelOptionsSchema = z.object({
  providerOptions: z.record(z.string(), z.record(z.string(), z.json())),
});

const frameworkReasoningSchema = z.enum([
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
]);

/** A port binding in the shape the framework's dynamic model function returns. */
export function frameworkSelection(binding: RuntimeModelBinding) {
  return {
    model: unwrapRuntimeModel(binding.model),
    modelContextWindowTokens: binding.modelContextWindowTokens,
    // A route's `max` has no framework name. The adapter sends the route's own value.
    reasoning: frameworkReasoningSchema.catch("xhigh").parse(binding.reasoning),
    modelOptions: modelOptionsSchema.parse(binding.modelOptions),
  };
}
