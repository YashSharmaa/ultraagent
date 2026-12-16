/**
 * How long a rights request has. The deadline comes from the seeds of the regimes a market
 * lists, never from code here, so correcting a seed moves every timer. Chat answers most
 * requests in moments, so this only matters for what needs a person, or for what went wrong,
 * and it is what an operator sees listed. Research 6.2's default stands beside it: acknowledge
 * at once, finish within 10 days, alert at day 7. These are readings for counsel.
 */
import { clockDeadline } from "../compliance/incident";
import { dayOf } from "../compliance/ladder";
import { obligationKey } from "../compliance/regime";
import type { Regime } from "../compliance/regime";

const dayMs = 24 * 60 * 60 * 1000;
const ownTargetDays = 10;
const alertAtDays = 7;

export interface RightsTimer {
  /** The law's own number, the soonest in force here. Null when no seed gives one. */
  readonly dueAt: number | null;
  /** That deadline in the seed's words, or a statement that there is none to go by. */
  readonly words: string;
  /** `regime/obligation`, when a seed set it. */
  readonly source: string | undefined;
  /** What we hold ourselves to, whatever the law says. */
  readonly targetAt: number;
  readonly alertAt: number;
}

const noNumber =
  "No seed in force here gives a number, so this runs on our own target.";

export function rightsTimer(input: {
  readonly regimes: readonly Regime[];
  readonly marketRegimes: readonly string[];
  readonly openedAt: number;
}): RightsTimer {
  const { regimes, marketRegimes, openedAt } = input;
  const day = dayOf(openedAt);
  const clocks = regimes.flatMap((regime) =>
    regime.status === "proposed" || !marketRegimes.includes(regime.id)
      ? []
      : regime.obligations.flatMap((obligation) => {
          const clock = obligation.requestClock;
          if (
            !clock ||
            (obligation.inForceFrom !== null && obligation.inForceFrom > day)
          ) {
            return [];
          }
          return [
            {
              dueAt: clockDeadline(clock, openedAt),
              words: clock.words,
              source: obligationKey(regime.id, obligation.id),
            },
          ];
        })
  );
  const numbered = clocks
    .flatMap((clock) =>
      clock.dueAt === null ? [] : [{ ...clock, dueAt: clock.dueAt }]
    )
    .toSorted((left, right) => left.dueAt - right.dueAt);
  const soonest = numbered[0] ?? clocks[0];
  return {
    dueAt: soonest?.dueAt ?? null,
    words: soonest?.words ?? noNumber,
    source: soonest?.source,
    targetAt: openedAt + ownTargetDays * dayMs,
    alertAt: openedAt + alertAtDays * dayMs,
  };
}
