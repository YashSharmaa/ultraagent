/**
 * What an incident owes, and to whom. Every clock is read from a regime's seed for the
 * markets affected, and nothing here knows a number of its own, so correcting a seed moves
 * every deadline. It computes and lists. A person decides and sends: nothing goes out from
 * here. These are readings for counsel, not legal advice.
 */
import { dayOf } from "./ladder";
import { obligationKey } from "./regime";
import type { NotificationClock, Regime } from "./regime";

const hourMs = 60 * 60 * 1000;
const dayMs = 24 * hourMs;

/** Monday to Friday, in UTC, with no public holidays. Counting a holiday only errs early. */
function addBusinessDays(from: number, days: number) {
  let at = from;
  let left = days;
  while (left > 0) {
    at += dayMs;
    const weekday = new Date(at).getUTCDay();
    if (weekday !== 0 && weekday !== 6) left -= 1;
  }
  return at;
}

/** Which moment a clock runs out, or null where the seed gives no number. */
export function clockDeadline(
  clock: Pick<NotificationClock, "amount" | "unit">,
  noticedAt: number
) {
  if (clock.amount === null) return null;
  switch (clock.unit) {
    case "hours":
      return noticedAt + clock.amount * hourMs;
    case "calendar_days":
      return noticedAt + clock.amount * dayMs;
    case "business_days":
      return addBusinessDays(noticedAt, clock.amount);
    default:
      return null;
  }
}

export interface IncidentClock {
  /** `regime/obligation` */
  readonly obligation: string;
  readonly to: string;
  /** Null when the seed gives no number, so the words are all there is to go by. */
  readonly deadlineAt: number | null;
  /** The seed's own words. */
  readonly words: string;
  /** What the clock runs from. Anything later than noticing is counted from noticing. */
  readonly from: NotificationClock["from"];
  readonly source: string;
  /** Which of the affected markets this reaches. */
  readonly markets: readonly string[];
}

/**
 * Each regime's clocks for the markets affected, soonest first, with the ones that give no
 * number ahead of those. A regime only proposed, or not yet in force when this was noticed,
 * owes nothing for it.
 */
export function incidentClocks(input: {
  readonly regimes: readonly Regime[];
  readonly markets: readonly {
    readonly id: string;
    readonly regimes: readonly string[];
  }[];
  readonly noticedAt: number;
}): readonly IncidentClock[] {
  const { regimes, markets, noticedAt } = input;
  const day = dayOf(noticedAt);
  const clocks = regimes.flatMap((regime) => {
    const reached = markets
      .filter((market) => market.regimes.includes(regime.id))
      .map((market) => market.id);
    if (reached.length === 0 || regime.status === "proposed") return [];
    return regime.obligations.flatMap((obligation) => {
      if (obligation.inForceFrom !== null && obligation.inForceFrom > day) {
        return [];
      }
      return (obligation.clocks ?? []).map((clock) => ({
        obligation: obligationKey(regime.id, obligation.id),
        to: clock.to,
        deadlineAt: clockDeadline(clock, noticedAt),
        words: clock.words,
        from: clock.from,
        source: obligation.source,
        markets: reached,
      }));
    });
  });
  return clocks.toSorted(
    (left, right) =>
      (left.deadlineAt ?? Number.NEGATIVE_INFINITY) -
      (right.deadlineAt ?? Number.NEGATIVE_INFINITY)
  );
}

/** Everyone a person has to think about telling, once each, soonest first. */
export function whoMustBeTold(clocks: readonly IncidentClock[]) {
  return [...new Set(clocks.map((clock) => clock.to))];
}
