/**
 * Subscriptions (decision MO10): found in a statement by a code job over the whole file, kept with
 * the line each was read from once that line is checked against the statement itself; and cancelled
 * only by the browser on the service's own site, after a yes that names the service and the site
 * (founder N4, at `internal` where `realSiteCommits` is on). The browser job's press that cancels is
 * asked about again at the commit gate, bound to the site and the button, so the yes here starts
 * the job and never presses anything by itself. A confirmed cancel on that site marks the row.
 */
import { productionComposition } from "@compose/production";
import { moneyDesk as moneyConfig } from "@config/money";
import { ownEntry } from "@core/control-plane/decide";
import { framedFromRecord } from "@core/control-plane/registry/framed";
import { cancelJobWords } from "@core/money/subscriptions";
import type { StatementSubscription } from "@core/money/subscriptions";
import type { MoneyCurrency } from "@core/money/model";
import type { Ctl } from "@core/ports/common";
import { workerKinds } from "@core/orchestration/kinds";
import { db } from "@db";
import {
  cancelsUnderWay,
  keepMoneyItem,
  setMoneyItemStatus,
} from "@db/services/money";
import type { MoneyItemRow } from "@db/services/money";
import { createTask, readTask } from "@db/services/tasks";
import { grantForKind } from "@agent/lib/errands/restart";
import { promptsFor } from "@agent/lib/registry/call";
import { tickSoon } from "@agent/lib/orchestration/control";
import { silenceLaterFor } from "@agent/lib/orchestration/status";
import {
  logFailure,
  newTraceId,
  traceMetric,
} from "@agent/lib/messaging/trace";
import type { MoneyOwner } from "./keep";

/**
 * Starts the browser job that cancels one subscription on its site: its own errand with its #n,
 * the assignment in fixed words, the site vouched for by their yes. False when it could not start.
 */
export async function startCancel(input: {
  readonly row: MoneyItemRow;
  readonly site: string;
  readonly owner: MoneyOwner & {
    readonly conversation: { readonly channel: string };
  };
}) {
  const { row, site, owner } = input;
  const stack = productionComposition.stackFor(owner.market);
  const ctl: Ctl = {
    market: owner.market,
    signal: AbortSignal.timeout(15_000),
    correlationHash: owner.subjectHash,
  };
  const { plane } = await productionComposition.source.effective();
  const market = ownEntry(plane.markets, owner.market);
  if (!market) return false;
  const kind = workerKinds.browser;
  const grantedTools = await grantForKind(stack, ctl, "browser");
  if (grantedTools.length <= 1) return false;
  // The service as the money desk's row keeps it, and the site their yes was to, as the record of
  // it: framed as the record's words (registry batch 7b, PRG239).
  const words = cancelJobWords({
    title: framedFromRecord(row.title),
    site: framedFromRecord(site),
  });
  const label = `Cancel ${row.title}`.slice(0, 60);
  const now = Date.now();
  const created = await createTask(db, {
    conversationId: owner.conversationId,
    userId: owner.userId,
    market: owner.market,
    channel: owner.conversation.channel,
    subjectHash: owner.subjectHash,
    kind: "browser",
    label,
    // Their yes, in our words: the service and the site they agreed to, nothing else.
    asked: words.asked,
    vouchedHosts: [site],
    told: words.told,
    prompts: await promptsFor({ market: owner.market }),
    grantedTools,
    readOnly: kind.readOnly,
    tainted: false,
    stepLimit: kind.stepLimit,
    deadlineAt: new Date(now + kind.deadlineMs),
    askedMicros: kind.budgetMicros,
    // The person's own day, as the meter holds them to it (a tester's at `internal`, CBT4), so a
    // job is never granted money the meter would then cut it off from (PRG212, PRG214).
    ceiling: productionComposition.spendFor(owner.market, owner.subjectHash),
    limits: market.tasks,
    traceIdFor: newTraceId,
    now,
    errand: {
      label,
      plan: { kind: "browser", label, vouchedHosts: [site] },
    },
  }).catch((cause: unknown) => {
    logFailure("money cancel start", cause);
    return undefined;
  });
  if (created === undefined || created.outcome === "refused") return false;
  await setMoneyItemStatus(
    owner.userId,
    row.id,
    { status: "cancel_asked", taskId: created.root.id },
    moneyConfig.keepDays
  );
  silenceLaterFor(created.root.id);
  tickSoon();
  traceMetric("money.cancel", 1, { market: owner.market, outcome: "started" });
  return true;
}

/**
 * A press the browser confirmed as a cancel, in a job that is cancelling one of their
 * subscriptions: that subscription is cancelled. Called from the purchases ledger's own hook
 * (`ledgerOfPress`), so only a press that was asked about, bound, pressed once and shown done
 * reaches here.
 */
export async function noteCancelPressed(taskId: string) {
  const task = await readTask(db, taskId).catch(() => undefined);
  if (!task) return;
  // Only this job's own, read by its ids, so none is missed past a page (finding 134).
  const rows = await cancelsUnderWay([...new Set([task.rootId, task.id])]);
  for (const row of rows) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- One subscription a job, at most a few.
    await setMoneyItemStatus(
      row.userId,
      row.id,
      { status: "cancelled" },
      moneyConfig.keepDays
    );
    traceMetric("money.cancel", 1, { market: row.market, outcome: "done" });
  }
}

/**
 * Cancels whose job ended without a confirmed cancel go back to open, so the card offers [Cancel]
 * again: the job's own result has already told them where it stopped and why.
 */
export async function settleEndedCancels() {
  const rows = await cancelsUnderWay();
  let settled = 0;
  for (const row of rows) {
    if (row.taskId === null) continue;
    // oxlint-disable-next-line eslint/no-await-in-loop -- A handful of cancels at most.
    const task = await readTask(db, row.taskId).catch(() => undefined);
    if (!task || !["done", "failed", "cancelled"].includes(task.status))
      continue;
    // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
    await setMoneyItemStatus(
      row.userId,
      row.id,
      { status: "open" },
      moneyConfig.keepDays
    );
    traceMetric("money.cancel", 1, { market: row.market, outcome: "failed" });
    settled += 1;
  }
  return settled;
}

/**
 * Keeps the subscriptions a statement job found, each with its checked source line, and a price
 * change beside any whose price moved. Returns how many were new.
 */
export async function keepStatementSubscriptions(
  owner: MoneyOwner,
  found: readonly StatementSubscription[],
  currency: MoneyCurrency,
  taskId: string | undefined
) {
  let fresh = 0;
  for (const subscription of found) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- A statement's subscriptions, a dozen at most.
    const kept = await keepMoneyItem(
      {
        ...owner,
        kind: "subscription",
        title: subscription.payee,
        amountMinor: subscription.last_minor,
        currency,
        previousMinor:
          subscription.price_change === null
            ? undefined
            : subscription.price_change.from_minor,
        day: subscription.last_date,
        source: {
          kind: "statement",
          file: subscription.source.file,
          where: subscription.source.where,
          text: subscription.source.text,
        },
        taskId,
      },
      moneyConfig.keepDays
    );
    if (kept?.kept) fresh += 1;
    if (subscription.price_change !== null) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
      await keepMoneyItem(
        {
          ...owner,
          kind: "price_change",
          title: subscription.payee,
          amountMinor: subscription.price_change.to_minor,
          previousMinor: subscription.price_change.from_minor,
          currency,
          day: `${subscription.price_change.month}-01`,
          source: {
            kind: "statement",
            file: subscription.source.file,
            where: subscription.source.where,
            text: subscription.source.text,
          },
          taskId,
        },
        moneyConfig.keepDays
      );
    }
  }
  return fresh;
}
