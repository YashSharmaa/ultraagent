/**
 * What the CRM tools work out from a list the CRM handed back (DCRM1, DCRM5): the pipeline by
 * stage and by owner, with each currency's amounts kept apart, and a task's due day on the
 * person's own clock. Only the CRM tools use it. Nothing here reads a record's words to decide
 * anything: stages and owners are grouped by the labels the CRM gave, as given.
 */
import type { CrmDeal } from "@core/ports/crm";
import { offsetMinutes } from "@core/turn/timezone/clock";

interface Amount {
  readonly currency: string | null;
  readonly total: number;
}

interface Group {
  readonly deals: number;
  readonly amounts: readonly Amount[];
  /** How many of them had no amount, so a total never reads as covering them. */
  readonly noAmount: number;
}

function grouped(deals: readonly CrmDeal[]): Group {
  const totals = new Map<string | null, number>();
  let noAmount = 0;
  for (const deal of deals) {
    if (deal.amount === undefined) {
      noAmount += 1;
      continue;
    }
    const currency = deal.amount.currency ?? null;
    totals.set(currency, (totals.get(currency) ?? 0) + deal.amount.amount);
  }
  return {
    deals: deals.length,
    amounts: [...totals].map(([currency, total]) => ({
      currency,
      total: Math.round(total * 100) / 100,
    })),
    noAmount,
  };
}

/**
 * The deals read, by stage in the CRM's own order (a stage no deal is in is left out) and by
 * owner, most deals first. A deal whose stage is not in the CRM's list comes last, as it is.
 */
export function pipelineOf(
  deals: readonly CrmDeal[],
  stages: readonly string[]
) {
  const stageOrder = new Map(stages.map((stage, at) => [stage, at]));
  const byStage = new Map<string | null, CrmDeal[]>();
  const byOwner = new Map<string | null, CrmDeal[]>();
  for (const deal of deals) {
    const stage = deal.stage ?? null;
    byStage.set(stage, [...(byStage.get(stage) ?? []), deal]);
    const owner = deal.owner ?? null;
    byOwner.set(owner, [...(byOwner.get(owner) ?? []), deal]);
  }
  const rank = (stage: string | null) =>
    stage === null
      ? Number.MAX_SAFE_INTEGER
      : (stageOrder.get(stage) ?? Number.MAX_SAFE_INTEGER - 1);
  return {
    all: grouped(deals),
    byStage: [...byStage]
      .toSorted(([left], [right]) => rank(left) - rank(right))
      .map(([stage, held]) => Object.assign({ stage }, grouped(held))),
    byOwner: [...byOwner]
      .toSorted(([, left], [, right]) => right.length - left.length)
      .map(([owner, held]) => Object.assign({ owner }, grouped(held))),
  };
}

/** The day an instant falls on, YYYY-MM-DD, on this clock, or UTC's where nobody knows theirs. */
export function dayIn(at: number, zone: string | undefined) {
  const shifted =
    zone === undefined ? at : at + offsetMinutes(at, zone) * 60_000;
  return new Date(shifted).toISOString().slice(0, 10);
}

/** The last instant of a day on this clock, RFC 3339. */
export function endOfDayIn(day: string, zone: string | undefined) {
  const asIfUtc = Date.parse(`${day}T23:59:59.999Z`);
  const offset = zone === undefined ? 0 : offsetMinutes(asIfUtc, zone);
  return new Date(asIfUtc - offset * 60_000).toISOString();
}

/**
 * A task's due day on their clock. A CRM that keeps a due date and no time (Salesforce) hands it
 * back as that day's midnight, UTC, and that day is the day, wherever they are.
 */
export function dueDayOf(dueAt: string, zone: string | undefined) {
  return dueAt.endsWith("T00:00:00.000Z")
    ? dueAt.slice(0, 10)
    : dayIn(Date.parse(dueAt), zone);
}
