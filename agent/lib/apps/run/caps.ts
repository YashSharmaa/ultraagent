/**
 * How much the app tools may do (the apps round; decision CMCMPTOOLS5): runs a turn, runs and
 * changes a day, and money a month for the person and for the whole deployment (`appCatalogue.caps`).
 * Every count is taken before anything is sent, each one a row of `request_windows` taken
 * atomically on every replica, so calls running at the same moment cannot pass a ceiling between
 * them (the plan review's cost finding):
 * - the run counts here, before the call: one place a turn, a day, and a day of changes;
 * - the money through the adapter's spend hold (`AppSpendHold`): it reserves the call's list price
 *   from the person's month and the deployment's month before it sends anything, and settles to
 *   what the call used after, giving the difference back.
 * A run refused anywhere before the service gives back everything it took.
 *
 * The counters hold counts under the opaque owner ref the service knows them by (`u_` and a keyed
 * hash) and a digest of the turn, never a person's number, name or words, and each goes once its
 * window has passed.
 */
import { createHash } from "node:crypto";
import type { AppSpendHold } from "@core/ports/apps";
import { db } from "@db";
import { giveBackAmount, takeAmount } from "@db/services/request-windows";

/** The ceilings, as `appCatalogue.caps` holds them. */
export interface AppCaps {
  readonly runsPerTurn: number;
  readonly runsPerDay: number;
  readonly writesPerDay: number;
  readonly personMonthMicros: number;
  readonly deploymentMonthMicros: number;
}

/** Which ceiling refused a run: a closed code, said to the model in fixed words. */
export type CapRefusal =
  | "turn"
  | "day"
  | "day-changes"
  | "month"
  | "deployment";

export interface CounterSlot {
  readonly door: string;
  readonly source: string;
  readonly windowStart: Date;
}

/** One atomic counter per door, source and window: taken only if it stays at or under its ceiling. */
export interface WindowCounter {
  take(slot: CounterSlot, amount: number, ceiling: number): Promise<boolean>;
  giveBack(slot: CounterSlot, amount: number): Promise<void>;
}

/** The counters on the database every replica shares. */
export const databaseCounter: WindowCounter = {
  take: (slot, amount, ceiling) => takeAmount(db, { ...slot, amount, ceiling }),
  giveBack: (slot, amount) => giveBackAmount(db, { ...slot, amount }),
};

const dayMs = 86_400_000;

function dayOf(now: number) {
  return new Date(Math.floor(now / dayMs) * dayMs);
}

function monthOf(now: number) {
  const at = new Date(now);
  return new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), 1));
}

/** A digest of the turn, so a counter's key names no conversation. */
function turnDigest(turnKey: string) {
  return createHash("sha256").update(turnKey).digest("hex").slice(0, 32);
}

interface Step<R extends string = CapRefusal> {
  readonly refused: R;
  readonly slot: CounterSlot;
  readonly amount: number;
  readonly ceiling: number;
}

/** Take each step in order, or none: the first ceiling it would pass refuses, and what was taken goes back. */
async function takeAll<R extends string>(
  counter: WindowCounter,
  steps: readonly Step<R>[]
) {
  const taken: Step<R>[] = [];
  const giveBack = async () => {
    const back = taken.splice(0);
    await Promise.all(
      back.map((step) => counter.giveBack(step.slot, step.amount))
    );
  };
  /* oxlint-disable eslint/no-await-in-loop -- In order, so a refusal gives back only what was taken. */
  for (const step of steps) {
    const ok = await counter
      .take(step.slot, step.amount, step.ceiling)
      .catch(() => false);
    if (!ok) {
      await giveBack().catch(() => undefined);
      return { ok: false as const, refused: step.refused };
    }
    taken.push(step);
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return { ok: true as const, giveBack };
}

export type Reservation =
  | {
      readonly ok: true;
      /** Gives back the run's places, for a run that never reached the service. */
      readonly giveBack: () => Promise<void>;
      /** The money hold the adapter reserves the price through. */
      readonly hold: AppSpendHold;
      /** Which money ceiling refused the hold, once the adapter has asked. */
      readonly heldBack: () => CapRefusal | undefined;
    }
  | { readonly ok: false; readonly refused: CapRefusal };

/** One run's places in the run counts, and the money hold for the adapter to reserve its price through. */
export async function reserveRun(input: {
  readonly counter: WindowCounter;
  readonly caps: AppCaps;
  readonly owner: string;
  readonly turnKey: string;
  readonly change: boolean;
  readonly now: number;
}): Promise<Reservation> {
  const { caps, counter, owner } = input;
  const day = dayOf(input.now);
  const month = monthOf(input.now);
  const runs = await takeAll(counter, [
    {
      refused: "turn",
      slot: {
        door: "apps.turn",
        source: turnDigest(input.turnKey),
        windowStart: day,
      },
      amount: 1,
      ceiling: caps.runsPerTurn,
    },
    {
      refused: "day",
      slot: { door: "apps.runs", source: owner, windowStart: day },
      amount: 1,
      ceiling: caps.runsPerDay,
    },
    ...(input.change
      ? [
          {
            refused: "day-changes" as const,
            slot: { door: "apps.changes", source: owner, windowStart: day },
            amount: 1,
            ceiling: caps.writesPerDay,
          },
        ]
      : []),
  ]);
  if (!runs.ok) return runs;
  const person: CounterSlot = {
    door: "apps.micros",
    source: owner,
    windowStart: month,
  };
  const deployment: CounterSlot = {
    door: "apps.micros",
    source: "deployment",
    windowStart: month,
  };
  let heldBack: CapRefusal | undefined;
  const hold: AppSpendHold = {
    reserve: async (micros) => {
      const money = await takeAll(counter, [
        {
          refused: "month",
          slot: person,
          amount: micros,
          ceiling: caps.personMonthMicros,
        },
        {
          refused: "deployment",
          slot: deployment,
          amount: micros,
          ceiling: caps.deploymentMonthMicros,
        },
      ]);
      if (!money.ok) heldBack = money.refused;
      return money.ok;
    },
    settle: (reservedMicros, usedMicros) => {
      const back = Math.max(0, reservedMicros - Math.max(0, usedMicros));
      if (back === 0) return;
      void Promise.all([
        counter.giveBack(person, back),
        counter.giveBack(deployment, back),
      ]).catch(() => undefined);
    },
  };
  return {
    ok: true,
    giveBack: runs.giveBack,
    hold,
    heldBack: () => heldBack,
  };
}

/** The ceilings a relayed request is held to (`appCatalogue.caps` and `appCatalogue.relay`). */
export interface RelayCaps {
  readonly personMonthMicros: number;
  readonly deploymentMonthMicros: number;
  readonly callsPerMonth: number;
  readonly scheduledCallsPerMonth: number;
  /** A watch's looks, of the background share, at an even pace through the month (OLK29). */
  readonly watchCallsPerMonth: number;
  /** How far ahead of that pace the watches may be. */
  readonly watchCallsAhead: number;
}

/**
 * How many of a month's `share` may be used by `now`, spread evenly over the month and at most
 * `ahead` past that (OLK29): one watch looking at its own time stays inside it all month, and many
 * look less often between them, rather than all of them taking the month by its middle.
 */
function pacedCeiling(input: {
  readonly share: number;
  readonly ahead: number;
  readonly now: number;
}) {
  const start = monthOf(input.now);
  const next = new Date(
    Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 1)
  );
  const gone =
    (input.now - start.getTime()) / (next.getTime() - start.getTime());
  return Math.min(input.share, Math.ceil(input.share * gone) + input.ahead);
}

/**
 * The hold one relayed Outlook request reserves through (OLK5): its price from the person's month
 * and the deployment's month, as an app run's money is, then one of the deployment's relayed calls
 * this month (`callsPerMonth`, below the service plan's 1,000), and, for background work nobody's
 * turn is waiting on, one of the month's scheduled ones too (`scheduledCallsPerMonth`), each taken
 * atomically in that order or not at all. A watch's look, background work too, first takes one of
 * the month's watch calls at their even pace (`pacedCeiling`, OLK29), so watches never take the
 * whole background share. It takes no run place of a turn or a day: those count the app tools'
 * own runs. A request that never reached the service gives back everything; one that did keeps
 * its call and settles its money to what it used.
 */
export function relayHold(input: {
  readonly counter: WindowCounter;
  readonly caps: RelayCaps;
  readonly owner: string;
  /** Unknown counts as scheduled: only a person's own turn says it is not. */
  readonly scheduled: boolean;
  /** A watch's look (OLK29): background work that takes the watches' share as well. */
  readonly watch?: boolean | undefined;
  readonly now: number;
}): AppSpendHold {
  const { counter, caps, owner } = input;
  const month = monthOf(input.now);
  const watching = input.scheduled && input.watch === true;
  const person: CounterSlot = {
    door: "apps.micros",
    source: owner,
    windowStart: month,
  };
  const deployment: CounterSlot = {
    door: "apps.micros",
    source: "deployment",
    windowStart: month,
  };
  const relayed: CounterSlot = {
    door: "apps.relay.calls",
    source: "deployment",
    windowStart: month,
  };
  const scheduled: CounterSlot = {
    door: "apps.relay.scheduled",
    source: "deployment",
    windowStart: month,
  };
  const watches: CounterSlot = {
    door: "apps.relay.watches",
    source: "deployment",
    windowStart: month,
  };
  const counted = [
    relayed,
    ...(input.scheduled ? [scheduled] : []),
    ...(watching ? [watches] : []),
  ];
  let refusedBy: "spend" | "plan" | undefined;
  return {
    reserve: async (micros) => {
      const taken = await takeAll<"spend" | "plan">(counter, [
        // First, so a look the pace puts off takes nothing else.
        ...(watching
          ? [
              {
                refused: "plan" as const,
                slot: watches,
                amount: 1,
                ceiling: pacedCeiling({
                  share: caps.watchCallsPerMonth,
                  ahead: caps.watchCallsAhead,
                  now: input.now,
                }),
              },
            ]
          : []),
        {
          refused: "spend",
          slot: person,
          amount: micros,
          ceiling: caps.personMonthMicros,
        },
        {
          refused: "spend",
          slot: deployment,
          amount: micros,
          ceiling: caps.deploymentMonthMicros,
        },
        {
          refused: "plan",
          slot: relayed,
          amount: 1,
          ceiling: caps.callsPerMonth,
        },
        ...(input.scheduled
          ? [
              {
                refused: "plan" as const,
                slot: scheduled,
                amount: 1,
                ceiling: caps.scheduledCallsPerMonth,
              },
            ]
          : []),
      ]);
      refusedBy = taken.ok ? undefined : taken.refused;
      return taken.ok;
    },
    settle: (reservedMicros, usedMicros) => {
      // Used nothing: it never reached the service, so its relayed call goes back too.
      const reached = usedMicros > 0;
      const back = Math.max(0, reservedMicros - Math.max(0, usedMicros));
      void Promise.all([
        ...(back === 0
          ? []
          : [person, deployment].map((slot) => counter.giveBack(slot, back))),
        ...(reached ? [] : counted.map((slot) => counter.giveBack(slot, 1))),
      ]).catch(() => undefined);
    },
    refusedBy: () => refusedBy,
  };
}

/** What the model is told when a ceiling refuses a run: fixed words, nothing was done. */
export const capLines: Readonly<Record<CapRefusal, string>> = {
  turn: "That is as many app actions as one message may run, so nothing more was run. Tell them in one line that you can carry on after their next message.",
  day: "That is today's limit for app actions, so nothing was run. Tell them in one line that it resets tomorrow.",
  "day-changes":
    "That is today's limit for changes in their apps, so nothing was changed. Tell them in one line that it resets tomorrow.",
  month:
    "That is this month's limit for app actions, so nothing was run. Tell them in one line.",
  deployment:
    "App actions are paused for everyone until next month, so nothing was run. Tell them in one line.",
};
