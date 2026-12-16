/**
 * One reader per item, on this job's own machine (plan 2 "parallel fan-out", SR16, decision HX181).
 * A model that reads 200 long applications in one context drifts; here each item gets its own
 * child (`subagents/item-agent`), a fresh context with that one item and the same task, so the last
 * is read as closely as the first. The children share this job's machine (`defineParentSandbox`),
 * never one each, and run a few at a time. What each answers counts only after our code finds its
 * quotes in the item and the judge weighs it; an item that tells its reader to do something is
 * flagged and read again with those words taken out, so what it asked for never reaches its score.
 *
 * Every child spends from the job's one budget, so each batch goes only if the money fits it and
 * the code agent's own write-up after (CH-FANOUT-MONEY, decision CJ1): a fan-out the money cannot
 * finish stops between batches and hands back what it read, "Read N of M", with the rest listed,
 * where before it read on until the code agent's next call was refused and nothing came back.
 *
 * This body reaches nothing but its steps, eve's primitives and the pure checks: the workflow's
 * bundle may hold no Node.js API (`agent/lib/compute/fan-out/steps.ts`).
 */
import { defineWorkflowTool } from "eve/tools";
import type { WorkflowToolContext } from "eve/tools";
import { z } from "zod";
import { askAgent, listedLeftover } from "@agent/lib/registry/eve-brands";
import {
  batchFits,
  childAnswerSchema,
  childMessage,
  fanOutFieldSchema,
  fanOutLimits,
  fanOutMoney,
  itemsTheMoneyHolds,
  withoutInstructions,
} from "@core/compute/fan-out";
import type { FanOutField } from "@core/compute/fan-out";
import { workerKinds } from "@core/orchestration/kinds";
import {
  checkChild,
  fanOutMoneyNow,
  itemWords,
  listItems,
  writeResults,
} from "@agent/lib/compute/fan-out/steps";
import type { FanOutItem, ItemOutcome } from "@agent/lib/compute/fan-out/steps";

const inputSchema = z.object({
  items: z
    .string()
    .trim()
    .min(1)
    .max(400)
    .describe(
      "The items under /workspace, one file each: a folder, or a pattern such as /workspace/work/applications/*.txt. Split a big file into one file an item with your code first."
    ),
  task: z
    .string()
    .trim()
    .min(1)
    .max(6000)
    .describe(
      "What to do with each item, in full: the rubric, the scale and what each field means. Each reader sees this and its one item, and nothing else."
    ),
  fields: z
    .array(fanOutFieldSchema)
    .min(1)
    .max(fanOutLimits.maxFields)
    .describe("What each item is answered on, one column each."),
});

/** The child's typed reply, as a plain JSON Schema so it stays serializable across steps. */
const answerSchema = z
  .record(z.string(), z.json())
  .parse(z.toJSONSchema(childAnswerSchema));

/** One child, one message, its typed answer or nothing. */
async function askChild(ctx: WorkflowToolContext, message: string) {
  const child = ctx.agent("item-agent");
  const response = await askAgent(
    child,
    { row: "PRG55", words: message },
    { schema: { row: "PRG55", schema: answerSchema }, signal: ctx.abortSignal }
  );
  const result = await response.result();
  if (result.status !== "completed") return undefined;
  const answer = childAnswerSchema.safeParse(result.data);
  return answer.success ? answer.data : undefined;
}

/** One item: read, checked, and read again without its instructions when it carried any. */
async function oneItem(
  ctx: WorkflowToolContext,
  input: {
    readonly task: string;
    readonly fields: readonly FanOutField[];
    readonly item: FanOutItem;
    readonly position: number;
    readonly of: number;
  }
): Promise<ItemOutcome> {
  const words = await itemWords(ctx, input.item.path);
  const asked = {
    task: input.task,
    fields: input.fields,
    path: input.item.path,
    position: input.position,
    of: input.of,
  };
  const first = await checkChild(ctx, {
    path: input.item.path,
    position: input.position,
    fields: input.fields,
    answer: await askChild(ctx, childMessage({ ...asked, inline: words })),
    words,
    rescored: false,
    flagged: [],
  });
  if (words === undefined || first.instructions.length === 0) return first;
  // What it asked of its reader never reaches its score: a fresh reader, with those words gone.
  const cleaned = withoutInstructions(words, first.instructions);
  return checkChild(ctx, {
    path: input.item.path,
    position: input.position,
    fields: input.fields,
    answer: await askChild(
      ctx,
      childMessage({ ...asked, inline: cleaned, again: true })
    ),
    words: cleaned,
    rescored: true,
    flagged: first.instructions,
  });
}

export default defineWorkflowTool({
  // Words in code that wait for the workflow-tool wrapper (registry batch 7b, PRG232).
  description: listedLeftover(
    "PRG55",
    "Read many items one at a time, each by its own reader on this machine with the same task, so the last item gets as close a reading as the first: applications against a rubric, receipts, contracts, rows that need judgement. Use it when there are more items than you can read closely yourself (about 10 or more). Give the items as files under /workspace (one file each), the task in full, and the fields each item is answered on. Every answer is checked against its item's own words before it counts, and any item that tells its reader to do something is flagged and read again with those words taken out. It returns a table under /workspace/fanout to merge with your own code."
  ),
  inputSchema,
  label: { start: () => "Read each item on its own" },
  async *execute(input, ctx) {
    "use workflow";
    const listed = await listItems(ctx, input.items);
    if ("refused" in listed)
      return { status: "refused", message: listed.refused };
    const outcomes: ItemOutcome[] = [];
    const total = listed.items.length;
    // The dearest item so far: before any is read, twice the job's first step; then what each
    // batch really cost an item, its re-reads included, never lowered below the dearest seen.
    let perItem = workerKinds.code.firstStepMicros * fanOutMoney.firstItemSteps;
    let measured = false;
    let money = await fanOutMoneyNow(ctx);
    let stoppedAt: number | undefined;
    /* oxlint-disable eslint/no-await-in-loop -- A few children at a time, so a hundred never run at once on one machine. */
    for (let start = 0; start < total; start += fanOutLimits.concurrency) {
      const batch = listed.items.slice(start, start + fanOutLimits.concurrency);
      if (
        money === undefined ||
        !batchFits(money, { size: batch.length, perItemMicros: perItem })
      ) {
        stoppedAt = start;
        break;
      }
      outcomes.push(
        ...(await Promise.all(
          batch.map((item, offset) =>
            oneItem(ctx, {
              task: input.task,
              fields: input.fields,
              item,
              position: start + offset + 1,
              of: total,
            })
          )
        ))
      );
      const after = await fanOutMoneyNow(ctx);
      if (after !== undefined) {
        const each = Math.ceil(
          (after.spentMicros - money.spentMicros) / batch.length
        );
        if (measured) perItem = Math.max(perItem, each);
        else if (each > 0) {
          perItem = each;
          measured = true;
        }
      }
      money = after;
      yield { status: "running", read: outcomes.length, of: total };
    }
    /* oxlint-enable eslint/no-await-in-loop */
    return await writeResults(ctx, {
      fields: input.fields,
      outcomes,
      more: listed.more,
      unread: stoppedAt === undefined ? [] : listed.items.slice(stoppedAt),
      moneyHolds: money === undefined ? 0 : itemsTheMoneyHolds(money, perItem),
    });
  },
});
