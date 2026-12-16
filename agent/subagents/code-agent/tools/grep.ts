import { defineTool } from "eve/tools";
import { grep } from "eve/tools/grep";
import type { GrepToolInput, GrepToolOutput } from "eve/tools/grep";
import { scanForCards } from "@core/safety/card-guard";
import { inCallTrace } from "@agent/lib/messaging/trace-scope";
import { oneResult } from "../lib/final";

/**
 * eve's `grep`, on this job's own machine. A matching line is someone's file, so every card number
 * in what it finds is taken out before the model reads it (S-INJ-2).
 */
export default defineTool<GrepToolInput, GrepToolOutput>({
  ...grep,
  // In its call's trace, as every tool defined through the registry is (BW21).
  execute: (input, context) =>
    inCallTrace(context, async () => {
      const found = await oneResult(grep.execute(input, context));
      return { ...found, content: scanForCards(found.content).scrubbed };
    }),
});
