import { defineWorkflowTool } from "eve/tools";
import { z } from "zod";
import { browserGate, browserPrompt } from "@agent/lib/messaging/taint";
import { taskCompletionSchema } from "@agent/subagents/browser-agent/lib/completion";
import { withoutStandInLinks } from "@core/browser/stand-ins";
import {
  optionsOfTask,
  stageOfTask,
} from "@agent/lib/orchestration/browser-stage";
import { finePrintOfTask } from "@agent/lib/commerce/fine-print/task";
import { askAgent, listedLeftover } from "@agent/lib/registry/eve-brands";

export default defineWorkflowTool({
  // Words in code that wait for the workflow-tool wrapper (registry batch 7b, PRG232).
  description: listedLeftover(
    "PRG55",
    "Execute one bounded browser assignment and return a verified result with optional private image artifacts. Start each assignment with `Task: ` and at most ten words, then a blank line and everything it needs, as the worker cannot see this conversation. No password or card number in it. A result is done only when it says what was verified. Pass taskId to continue an idle worker with its browser state and context. To change a running worker, cancel it, then send the full new assignment. The completion schema is supplied automatically."
  ),
  inputSchema: z.object({
    message: z.string().min(1),
  }),
  // A browser goes anywhere, so after reading something it waits for the person's say.
  approval: {
    request: browserGate,
    prompt: browserPrompt,
  },
  // Each task keeps one browser-agent session, so later calls with the same
  // taskId continue that worker instead of starting a fresh one.
  async serve(receive, ctx) {
    "use workflow";
    const worker = ctx.agent("browser-agent");
    // A plain JSON Schema stays serializable across workflow steps.
    const outputSchema = z
      .record(z.string(), z.json())
      .parse(z.toJSONSchema(taskCompletionSchema));
    /* oxlint-disable eslint/no-await-in-loop -- A serve task handles its calls one at a time, in order. */
    for (;;) {
      const { input, abortSignal } = await receive();
      try {
        const response = await askAgent(
          worker,
          { row: "PRG222", words: input.message },
          {
            schema: { row: "PRG185", schema: outputSchema },
            signal: abortSignal,
          }
        );
        const result = await response.result();
        if (result.status === "failed") {
          ctx.reply(
            taskCompletionSchema.parse({
              images: [],
              message: `Browser worker failed: ${result.error.message}`,
              status: "failure",
            })
          );
          continue;
        }
        if (result.status === "cancelled") continue;
        const done = taskCompletionSchema.parse(result.data);
        // Where a booking got to, read by code off the browser's own pages, beside what its model
        // wrote, so the worker says it from that and not from a free-text claim (decision VC2).
        const stage = await stageOfTask(ctx.session.auth);
        // A link to a page that showed stand-ins is a dead session, never one to pass on (VB2).
        // No route serves a worker's picture link, and a worker sends its pictures to them itself,
        // so none reaches the coordinator to pass on or claim (A2B12).
        const reply = {
          ...done,
          images: [],
          message:
            withoutStandInLinks(done.message) ||
            "It stopped on a page that held placeholder details.",
        };
        // What the store's own policy pages say against the page it would buy from (FP5).
        const finePrint = await finePrintOfTask(ctx.session.auth);
        // The options it read, as code kept them off its pages, kept for the result's card (RV3, PCM25).
        const options = await optionsOfTask(ctx.session.auth);
        ctx.reply({
          ...reply,
          stage: stage ?? undefined,
          fine_print: finePrint.length > 0 ? finePrint : undefined,
          options: options ?? undefined,
        });
      } catch (error) {
        // A cancelled stretch returns to receive() so the worker stays available.
        if (!abortSignal.aborted) throw error;
      }
    }
    /* oxlint-enable eslint/no-await-in-loop */
  },
});
