/**
 * Every browser worker tool is defined through here, so what it returns has no card in it before
 * the framework keeps it (F27, decision KE1). A tool's result goes into its run's rows the moment
 * it returns, and a page the worker visits can show a card, so cleaning it on its way to a vendor
 * left it in those rows until the run was purged. Now nothing a worker tool returns holds one: not
 * the step's stored result, the `call.settled` event a hook or trace reads, `toModelOutput`, nor
 * `endsTurn`. `tests/source/browser-tool-results.test.ts` holds every tool to this import, which
 * takes each tool's words from its seed in the prompt registry (batch 4a, PRG51).
 */
import type { ToolDefinition } from "eve/tools";
import { z } from "zod";
import { scrubCardsInResult } from "@core/safety/card-guard";
import { wordedTool } from "@agent/lib/registry/define";
import type { registeredTool as registeredEveTool } from "@agent/lib/registry/define";
import type { RegisteredToolArguments } from "@agent/lib/registry/define";

type AnyExecute = ToolDefinition["execute"];

/** A tool that streams its result hands back something to read a part at a time. */
const streamed = z.custom<AsyncIterable<unknown>>(
  (value) =>
    value !== null &&
    value !== undefined &&
    Symbol.asyncIterator in Object(value)
);

async function* scrubbedEach(parts: AsyncIterable<unknown>) {
  for await (const part of parts) yield scrubCardsInResult(part);
}

async function scrubbedWhenSettled(pending: Promise<unknown>) {
  return scrubCardsInResult(await pending);
}

function scrubbedExecute(execute: AnyExecute): AnyExecute {
  return (input, context) => {
    const returned = execute(input, context);
    const parts = streamed.safeParse(returned);
    if (parts.success) return scrubbedEach(parts.data);
    return returned instanceof Promise
      ? scrubbedWhenSettled(returned)
      : scrubCardsInResult(returned);
  };
}

function scrubbingTool(
  ...registered: RegisteredToolArguments
): ReturnType<typeof wordedTool> {
  const tool = wordedTool(...registered);
  // Taken before the wrapper replaces it on the same object, which would otherwise call itself.
  const execute = tool.execute.bind(tool);
  return Object.assign(tool, { execute: scrubbedExecute(execute) });
}

/**
 * The registry's `registeredTool` (its words from the tool's seed, batch 4a), with every result
 * cleaned of card details. The definition Eve stamps is the same object, so its brand and its key
 * stay its own.
 */
// SAFETY: the registry's own overloads over the same object, whose result passes through a scrub
// that keeps the shape it is handed, so each tool's declared types hold.
export const registeredTool = scrubbingTool as typeof registeredEveTool;
