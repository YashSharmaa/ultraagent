/**
 * What the door, the note and the board read of a chain (wave 8, 8A; decision CH1): its state as
 * a person would put it, what it waits on them for, where it is in fixed words, its steps, when it
 * next goes and its watch's last value, from its own rows. Kept apart from the conductor so the
 * errand reader loads nothing that acts.
 */
import { fillChain } from "@core/errands/chain-copy";
import type { ErrandCopy } from "@core/errands/copy";
import type { ErrandState, ErrandView } from "@core/errands/model";
import type { ChainStatus } from "@core/errands/machine";
import type { ChainPlan } from "@core/errands/plan";
import { priceText } from "@core/turn/disclosure";
import { db } from "@db";
import { chainsWithSteps, findingsOf, planOf } from "@db/services/chains";
import type { ChainRow } from "@db/services/chains";
import type { ErrandRow } from "@db/services/errands";

function minorShown(minor: number | undefined, currency: string | undefined) {
  if (minor === undefined || currency === undefined) return "";
  return priceText({ amountMinor: minor, currency }).replace(
    /[.,]00(?=\D*$)/u,
    ""
  );
}

/** Where a chain is, as a person would put it, for its errand's view. */
function chainState(status: ChainStatus, onWatch: boolean): ErrandState {
  switch (status) {
    case "planned":
    case "waiting":
      return "waiting";
    case "sleeping":
      return "scheduled";
    case "paused":
      return "paused";
    case "running":
      return onWatch ? "watching" : "running";
    case "done":
      return "done";
    case "failed":
      return "failed";
    case "cancelled":
      return "cancelled";
  }
  return "running";
}

/** What it waits on them for, in code's words. */
function questionOf(chain: ChainRow, plan: ChainPlan, copy: ErrandCopy) {
  if (chain.status === "planned") return `start ${plan.label}?`;
  const spec = plan.steps[chain.cursor - 1];
  if (!spec) return undefined;
  if (spec.kind === "ask") return spec.question;
  if (spec.kind === "wait" && spec.for === "paid") return copy.chainDoingPaid;
  if (spec.kind === "act" && spec.action === "mail_send") {
    return `send the email to ${(spec.to ?? []).join(", ")}?`;
  }
  if (spec.kind === "act" && spec.action === "crm_write") {
    return `update ${spec.record?.name ?? "the record"}?`;
  }
  if (spec.kind === "make" && spec.what === "draft")
    return `draft ${spec.label}?`;
  return undefined;
}

/**
 * The view of each chain errand among these rows: its state, what it waits on, where it is in
 * fixed words, its steps, when it next goes and its watch's last value. One read for the door,
 * the note and the board, through `errandsOf`.
 */
export async function chainViewsOf(
  rows: readonly ErrandRow[],
  input: {
    readonly now: number;
    readonly zone?: string | undefined;
    readonly copy: ErrandCopy;
  }
): Promise<ReadonlyMap<string, Partial<ErrandView>>> {
  const chained = rows.filter(({ kind }) => kind === "chain");
  if (chained.length === 0) return new Map();
  const held = await chainsWithSteps(
    db,
    chained.map(({ sourceId }) => sourceId)
  );
  const views = new Map<string, Partial<ErrandView>>();
  for (const { chain, steps } of held) {
    const plan = planOf(chain);
    if (!plan) continue;
    const spec = plan.steps[chain.cursor - 1];
    const onWatch = spec?.kind === "watch" && chain.status === "running";
    const state = chainState(chain.status, onWatch);
    const step = steps.find(({ place }) => place === chain.cursor);
    const lastValue = findingsOf(step ?? { findings: null })?.value;
    const doing =
      chain.status === "sleeping"
        ? fillChain(input.copy.chainDoingNext, {
            when:
              chain.wakeAt?.toISOString().slice(0, 16).replace("T", " ") ?? "",
          })
        : spec?.kind === "watch"
          ? input.copy.chainDoingWatch
          : spec?.kind === "wait"
            ? input.copy.chainDoingPaid
            : spec?.kind === "job" || spec?.kind === "make"
              ? input.copy.chainDoingJob
              : chain.status === "waiting"
                ? input.copy.chainDoingAsk
                : input.copy.chainDoingAct;
    views.set(chain.errandId, {
      state,
      detail: `step ${String(Math.min(chain.cursor, plan.steps.length))} of ${String(plan.steps.length)}, ${doing}`,
      question:
        state === "waiting" ? questionOf(chain, plan, input.copy) : undefined,
      steps: plan.steps.map((one, index) => {
        const row = steps.find(({ place }) => place === index + 1);
        return {
          place: index + 1,
          label: one.label,
          state:
            row?.status === "done"
              ? "done"
              : row?.status === "failed"
                ? "failed"
                : row?.status === "cancelled"
                  ? "cancelled"
                  : row?.status === "running"
                    ? one.kind === "watch"
                      ? "watching"
                      : "running"
                    : row?.status === "waiting"
                      ? "waiting"
                      : "scheduled",
        };
      }),
      nextAt: chain.status === "sleeping" ? chain.wakeAt?.getTime() : undefined,
      lastValue:
        lastValue === undefined
          ? undefined
          : minorShown(lastValue.minor, lastValue.currency),
      endedAt: chain.endedAt?.getTime(),
    });
  }
  return views;
}
