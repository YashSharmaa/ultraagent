/**
 * The code agent's `keep_money_items` (9B; decision MO10): the subscriptions a statement job found,
 * kept for the person's money desk, read off the job's own machine by our code and never from a
 * model's words. The bank skill's `review.py` writes them to `/workspace/work/<name>/
 * subscriptions.json`; each one's source line is then held to the statement itself, read back off
 * the machine by a reader that is not the script (the very line of a CSV, a PDF's or a workbook's
 * words through the document port), and only those that hold are kept, each with that line. The
 * person is the job's own, from its task row (S-LEAK-5). Mounted in the code agent as
 * `agent/subagents/code-agent/tools/keep_money_items.ts`.
 */
import { z } from "zod";
import { productionComposition } from "@compose/production";
import { moneyCurrencySchema } from "@core/money/model";
import {
  sourceLineHolds,
  statementSubscriptionsSchema,
} from "@core/money/subscriptions";
import { moneyDeskOf } from "@db/services/money";
import { jobScope, outsideAJob } from "@agent/lib/compute/scope";
import { logFailure } from "@agent/lib/messaging/trace";
import { recordEvidence } from "@agent/lib/orchestration/worker";
import { moneyDeskOn } from "./place";
import { keepStatementSubscriptions } from "./subscriptions";
import { registeredTool, toolWords } from "@agent/lib/registry/define";

const keepMoneyItemsWords = toolWords("tool/keep-money-items");

/** A statement's file name as the script names it: a name in /workspace/in, nothing that climbs. */
const fileName = /^[\w][\w .()-]{0,198}$/u;

/** The statement's words, as a reader that is not the script reads them. */
async function statementText(bytes: Uint8Array, name: string, market: string) {
  const lower = name.toLowerCase();
  if (lower.endsWith(".pdf") || lower.endsWith(".xlsx")) {
    const back = await productionComposition
      .stackFor(market)
      .document.readBack(
        { format: lower.endsWith(".pdf") ? "pdf" : "xlsx", bytes },
        { market, signal: AbortSignal.timeout(20_000) }
      );
    return back.text;
  }
  // A CSV or text export: its own lines, in UTF-8 or as Windows wrote it.
  try {
    return new TextDecoder("utf-8", { fatal: true })
      .decode(bytes)
      .replace(/^﻿/u, "");
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

export default registeredTool("tool/keep-money-items", {
  inputSchema: z.object({
    name: z
      .string()
      .trim()
      .regex(/^[\w.-]{1,60}$/u)
      .default("bank-review")
      .describe(keepMoneyItemsWords.parameter("name")),
  }),
  async execute(input, context) {
    const scope = await jobScope(context.session.auth);
    if (!scope) return { kept: 0, note: outsideAJob };
    if (!(await moneyDeskOn(scope.market))) {
      return {
        kept: 0,
        note: "The money desk is not offered where they are, so nothing was kept for it. Say so in a line.",
      };
    }
    const sandbox = await context.getSandbox();
    const text = await Promise.resolve(
      sandbox.readTextFile({
        path: `/workspace/work/${input.name}/subscriptions.json`,
      })
    ).catch(() => null);
    if (text === null) {
      return {
        kept: 0,
        note: `There is no /workspace/work/${input.name}/subscriptions.json: run the bank skill's review.py with --name ${input.name} first.`,
      };
    }
    let parsed;
    try {
      parsed = statementSubscriptionsSchema.safeParse(JSON.parse(text));
    } catch {
      parsed = undefined;
    }
    if (!parsed?.success) {
      return {
        kept: 0,
        note: "That file is not the bank skill's subscriptions file.",
      };
    }
    const currency = moneyCurrencySchema.safeParse(
      parsed.data.currency ?? undefined
    );
    if (!currency.success) {
      return {
        kept: 0,
        note: "The statement's currency is not one the money desk keeps; say so and keep nothing.",
      };
    }
    // Each statement read once, by its own name in /workspace/in.
    const statements = new Map<string, string | undefined>();
    const holding = [];
    for (const subscription of parsed.data.subscriptions) {
      const name = subscription.source.file;
      if (!fileName.test(name)) continue;
      if (!statements.has(name)) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- A statement or three, one after another.
        const bytes = await Promise.resolve(
          sandbox.readBinaryFile({ path: `/workspace/in/${name}` })
        ).catch(() => null);
        statements.set(
          name,
          bytes === null
            ? undefined
            : // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
              await statementText(bytes, name, scope.market).catch(
                (cause: unknown) => {
                  logFailure("money statement read", cause);
                  return undefined;
                }
              )
        );
      }
      const statement = statements.get(name);
      if (
        statement !== undefined &&
        sourceLineHolds({
          where: subscription.source.where,
          text: subscription.source.text,
          statement,
          // The payee and the amount kept are the line's own, not only the line (finding 220).
          payee: subscription.payee,
          lastMinor: subscription.last_minor,
        })
      ) {
        holding.push(subscription);
      }
    }
    const desk = await moneyDeskOf(scope.userId);
    const fresh = await keepStatementSubscriptions(
      {
        userId: scope.userId,
        conversationId: scope.conversationId,
        market: scope.market,
        subjectHash: desk?.subjectHash ?? scope.task.subjectHash,
      },
      holding,
      currency.data,
      scope.rootId
    );
    const evidenceId = await recordEvidence(context, {
      kind: "file_readback",
      source: "keep_money_items",
      text: `Subscriptions kept for the money desk, each with its statement line checked: ${holding
        .map((sub) => `${sub.payee} (${sub.source.file}, ${sub.source.where})`)
        .join("; ")}`,
    }).catch(() => undefined);
    return {
      kept: holding.length,
      new: fresh,
      not_kept: parsed.data.subscriptions.length - holding.length,
      evidence_id: evidenceId,
      note:
        holding.length === parsed.data.subscriptions.length
          ? "Each one's line in the statement checked out. Say how many are on their money card, in one line."
          : "Some lines did not check out against the statement and were not kept. Say how many were kept, in one line.",
    };
  },
});
