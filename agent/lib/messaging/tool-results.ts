/**
 * The turn's own model, with every tool result it reads held to one bound, and a parked result's
 * next slice put where `read_parked` asked for it (`core/turn/tool-results.ts`). Only the prompt
 * on its way to the vendor changes: the session, the transcript and every hook keep each result
 * whole. Whether the rest can be read on depends on whether this call carries `read_parked`.
 */
import type { EveLanguageModel } from "eve";
import { z } from "zod";
import {
  boundToolResults,
  promptSchema,
  readParkedTool,
} from "@core/turn/tool-results";
import { noteTurnParked } from "./tool-counts";
import { recordTag } from "./trace";

/** The framework's call stays opaque to an app. These are the two fields read. */
const callSchema = z.looseObject({
  prompt: promptSchema,
  tools: z.array(z.looseObject({ name: z.string().optional() })).optional(),
});

function bounded<T>(options: T, turnKey: string | undefined): T {
  const call = callSchema.safeParse(options);
  if (!call.success) return options;
  const canReadOn = (call.data.tools ?? []).some(
    ({ name }) => name === readParkedTool
  );
  const { prompt, parked, parkedResults } = boundToolResults(call.data.prompt, {
    canReadOn,
  });
  if (prompt === call.data.prompt) return options;
  if (parked > 0 && turnKey) {
    recordTag(turnKey, "tool_result_parked", String(parked));
    noteTurnParked(turnKey, parkedResults);
  }
  // The same call, with its prompt replaced by one of the same shape, part for part.
  return Object.assign({}, options, { prompt });
}

export function withToolResultsBounded(
  model: EveLanguageModel,
  turnKey: string | undefined
): EveLanguageModel {
  return {
    ...model,
    doGenerate: (options) => model.doGenerate(bounded(options, turnKey)),
    doStream: (options) => model.doStream(bounded(options, turnKey)),
  };
}
