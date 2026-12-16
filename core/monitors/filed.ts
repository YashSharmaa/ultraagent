/**
 * Following what a person forwarded (decision AM14): a filed trip, for a later mail under its
 * reference that gives its dates or places differently, and a filed bill, for the day before it
 * is due. Read from `filed_items` and judged here, in code and with no model, as every monitor's
 * check is (MN5). Every value it compares or says was found word for word in a mail (AM6), and
 * what it says goes through `shownWords` as a monitor's alert does (MN7). Pure.
 */
import type { FiledFacts, FiledKind } from "../agent-mail/filing";
import { shownWords } from "./check";
import type { FiledChange, MonitorJudgement } from "./check";
import { monitorLimits } from "./model";
import type { MonitorState, MonitorTarget } from "./model";

/** A filed item as a check reads it. */
export interface FiledSeen {
  readonly id: string;
  readonly kind: FiledKind;
  readonly facts: FiledFacts;
  /** Epoch ms. */
  readonly receivedAt: number;
}

const dayMs = 24 * 60 * 60_000;
/** A reminder goes from this hour where they are, the day before. */
const remindFromHour = 9;

/** The date it is where they are, as YYYY-MM-DD. */
export function dayIn(zone: string, now: number) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: zone }).format(now);
}

function hourIn(zone: string, now: number) {
  return Number(
    new Intl.DateTimeFormat("en-GB", {
      timeZone: zone,
      hour: "2-digit",
      hourCycle: "h23",
    }).format(now)
  );
}

export function addDays(day: string, days: number) {
  return new Date(Date.parse(`${day}T00:00:00Z`) + days * dayMs)
    .toISOString()
    .slice(0, 10);
}

/** How a filed item is named when it is talked about: its title, and its reference. */
export function filedName(facts: FiledFacts) {
  const name = shownWords(facts.title, 120) ?? "booking";
  return facts.reference ? `${name} #${facts.reference}` : name;
}

type Followed = NonNullable<MonitorState["filed"]>;
type FollowedFacts = Omit<Followed, "seen" | "reminded">;

/** The facts it follows, each only where the mail gave it, so a gap never overwrites one. */
function followedFacts(facts: {
  readonly date?: string | undefined;
  readonly endDate?: string | undefined;
  readonly from?: string | undefined;
  readonly to?: string | undefined;
  readonly amount?: string | undefined;
  readonly cancelBy?: string | undefined;
}): FollowedFacts {
  const kept: FollowedFacts = {};
  if (facts.cancelBy !== undefined) kept.cancelBy = facts.cancelBy;
  if (facts.date !== undefined) kept.date = facts.date;
  if (facts.endDate !== undefined) kept.endDate = facts.endDate;
  if (facts.from !== undefined) kept.from = facts.from;
  if (facts.to !== undefined) kept.to = facts.to;
  if (facts.amount !== undefined) kept.amount = facts.amount;
  return kept;
}

const tripFacts = (facts: FiledFacts) =>
  followedFacts({
    date: facts.date,
    endDate: facts.endDate,
    from: facts.from,
    to: facts.to,
    cancelBy: facts.cancelBy,
  });

const sameWords = (left: string, right: string) =>
  left.normalize("NFKC").replaceAll(/\s+/gu, " ").trim().toLowerCase() ===
  right.normalize("NFKC").replaceAll(/\s+/gu, " ").trim().toLowerCase();

/**
 * Whether to follow a filed item, until when, and what it starts from: a trip with a reference
 * that is not over, since only a later mail under its reference can say it changed; and a bill
 * due at least two days on, so its reminder is never on the day it was filed. Undefined when
 * there is nothing to follow.
 */
export function followPlan(input: {
  readonly kind: FiledKind;
  readonly facts: FiledFacts;
  readonly zone: string;
  readonly now: number;
}):
  | {
      readonly watch: "trip" | "bill" | "order";
      /** Epoch ms: when it stops, a little after the trip or the due date. */
      readonly until: number;
      readonly state: MonitorState;
    }
  | undefined {
  const today = dayIn(input.zone, input.now);
  const latest = input.now + monitorLimits.filedMaxDays * dayMs;
  const after = (day: string) =>
    Math.min(Date.parse(`${addDays(day, 2)}T00:00:00Z`), latest);
  if (input.kind === "trip") {
    const last = input.facts.endDate ?? input.facts.date;
    // A reference lets a later mail say it changed; a cancel-by day still to come is a line of its
    // own before it passes (F08), so either is worth following.
    const cancelAhead =
      input.facts.cancelBy !== undefined && input.facts.cancelBy >= today;
    if ((!input.facts.reference && !cancelAhead) || !last || last < today) {
      return undefined;
    }
    return {
      watch: "trip",
      until: after(last),
      state: { filed: { ...tripFacts(input.facts), seen: [] } },
    };
  }
  if (input.kind === "bill") {
    const due = input.facts.date;
    if (!due || due < addDays(today, 2)) return undefined;
    return {
      watch: "bill",
      until: after(due),
      state: {
        filed: {
          ...followedFacts({ date: due, amount: input.facts.amount }),
          seen: [],
        },
      },
    };
  }
  // An order with a day it arrives, today or later: a line that morning (WT8).
  if (input.kind === "order") {
    const due = input.facts.date;
    if (!due || due < today) return undefined;
    return {
      watch: "order",
      until: after(due),
      state: { filed: { ...followedFacts({ date: due }), seen: [] } },
    };
  }
  return undefined;
}

/** A trip that is a flight, by the title code made from its phrasing (AM13): "Qantas flight". */
function isFlight(facts: FiledFacts) {
  return /\bflights?\b/iu.test(facts.title);
}

/**
 * A trip's last day to cancel free, near: from 9:00 the day before it, or on the day itself, once
 * for that day, and never once it has passed or the trip has begun (F08).
 */
function cancelByDue(
  filed: Followed,
  today: string,
  hour: number
): string | undefined {
  const { cancelBy } = filed;
  if (cancelBy === undefined || filed.cancelReminded === cancelBy) {
    return undefined;
  }
  if (filed.date !== undefined && filed.date <= today) return undefined;
  const dayBefore = addDays(cancelBy, -1);
  const near =
    today === cancelBy || (today === dayBefore && hour >= remindFromHour);
  return near ? cancelBy : undefined;
}

function judgeTrip(input: {
  readonly state: MonitorState;
  readonly item: FiledSeen;
  readonly related: readonly FiledSeen[];
  readonly today: string;
  readonly hour: number;
}): MonitorJudgement {
  const baseline: Followed = input.state.filed ?? {
    ...tripFacts(input.item.facts),
    seen: [],
  };
  const fresh = input.related
    .filter(
      (each) =>
        each.kind === "trip" &&
        each.id !== input.item.id &&
        !baseline.seen.includes(each.id)
    )
    .toSorted((one, other) => one.receivedAt - other.receivedAt);
  const seen = [...fresh.map((each) => each.id), ...baseline.seen].slice(0, 50);
  const latest = fresh.at(-1);
  if (!latest) {
    const last = baseline.endDate ?? baseline.date;
    if (last !== undefined && addDays(last, 1) < input.today) {
      return { outcome: "ended" };
    }
    // Before its last day to cancel free passes, from what the mail said (F08).
    const cancelBy = cancelByDue(baseline, input.today, input.hour);
    if (cancelBy !== undefined) {
      return {
        outcome: "hit",
        state: {
          ...input.state,
          filed: { ...baseline, seen, cancelReminded: cancelBy },
        },
        hit: {
          kind: "filed",
          how: "cancel_by",
          item: filedName(input.item.facts),
          due: cancelBy,
        },
      };
    }
    // A flight, the day before it leaves, from 9:00 where they are: once (WT8).
    const departs = baseline.date;
    if (
      isFlight(input.item.facts) &&
      baseline.reminded !== true &&
      departs !== undefined &&
      input.today === addDays(departs, -1) &&
      input.hour >= remindFromHour
    ) {
      return {
        outcome: "hit",
        state: {
          ...input.state,
          filed: { ...baseline, seen, reminded: true },
        },
        hit: {
          kind: "filed",
          how: "check_in",
          item: filedName(input.item.facts),
          due: departs,
        },
      };
    }
    return {
      outcome: "quiet",
      state: { ...input.state, filed: { ...baseline, seen } },
    };
  }
  const next = tripFacts(latest.facts);
  const changes: FiledChange[] = [];
  for (const field of ["date", "endDate", "from", "to"] as const) {
    const was = baseline[field];
    const now = next[field];
    // A later mail that leaves a fact out, or gives one first, changes nothing that was said.
    if (was !== undefined && now !== undefined && !sameWords(was, now)) {
      changes.push({ field, was, now });
    }
  }
  const state: MonitorState = {
    ...input.state,
    filed: { ...baseline, ...next, seen },
  };
  if (changes.length === 0) return { outcome: "quiet", state };
  return {
    outcome: "hit",
    state,
    hit: {
      kind: "filed",
      how: "changed",
      item: filedName(input.item.facts),
      changes,
    },
  };
}

function judgeBill(input: {
  readonly state: MonitorState;
  readonly item: FiledSeen;
  readonly related: readonly FiledSeen[];
  readonly today: string;
  readonly hour: number;
}): MonitorJudgement {
  // A later bill under the same reference says when it is due now.
  const latest =
    [input.item, ...input.related.filter((each) => each.kind === "bill")]
      .toSorted((one, other) => one.receivedAt - other.receivedAt)
      .at(-1) ?? input.item;
  const due = latest.facts.date ?? input.state.filed?.date;
  if (due === undefined || due < input.today) return { outcome: "ended" };
  const filed: Followed = {
    ...input.state.filed,
    ...followedFacts({
      date: due,
      amount: latest.facts.amount ?? input.state.filed?.amount,
    }),
    seen: input.state.filed?.seen ?? [],
  };
  if (filed.reminded === true) {
    return { outcome: "quiet", state: { ...input.state, filed } };
  }
  const remindDay = addDays(due, -1);
  const time =
    input.today > remindDay ||
    (input.today === remindDay && input.hour >= remindFromHour);
  if (!time) return { outcome: "quiet", state: { ...input.state, filed } };
  return {
    outcome: "hit",
    state: { ...input.state, filed: { ...filed, reminded: true } },
    hit: {
      kind: "filed",
      how: "due",
      item: filedName(latest.facts),
      amount: shownWords(filed.amount, 40),
      due,
    },
  };
}

/**
 * One check of a filed trip or bill. The item gone (deleted, or past the market's retention) ends
 * it quietly, as does a trip that is over or a bill past its date.
 */
export function judgeFiled(input: {
  readonly target: Extract<MonitorTarget, { kind: "filed" }>;
  readonly state: MonitorState;
  readonly item: FiledSeen | undefined;
  /** Items of theirs filed under the same reference, other than the one it follows. */
  readonly related: readonly FiledSeen[];
  readonly zone: string;
  readonly now: number;
}): MonitorJudgement {
  if (!input.item) return { outcome: "ended" };
  const today = dayIn(input.zone, input.now);
  const hour = hourIn(input.zone, input.now);
  if (input.target.watch === "trip") {
    return judgeTrip({ ...input, item: input.item, today, hour });
  }
  if (input.target.watch === "order") {
    return judgeOrder({ ...input, item: input.item, today, hour });
  }
  return judgeBill({ ...input, item: input.item, today, hour });
}

/** An order, on the morning it is due to arrive: once, and then it is done (WT8). */
function judgeOrder(input: {
  readonly state: MonitorState;
  readonly item: FiledSeen;
  readonly today: string;
  readonly hour: number;
}): MonitorJudgement {
  const due = input.state.filed?.date ?? input.item.facts.date;
  if (due === undefined || due < input.today) return { outcome: "ended" };
  const filed: Followed = {
    ...input.state.filed,
    ...followedFacts({ date: due }),
    seen: input.state.filed?.seen ?? [],
  };
  if (
    filed.reminded === true ||
    input.today !== due ||
    input.hour < remindFromHour
  ) {
    return { outcome: "quiet", state: { ...input.state, filed } };
  }
  return {
    outcome: "hit",
    state: { ...input.state, filed: { ...filed, reminded: true } },
    hit: {
      kind: "filed",
      how: "arrives",
      item: filedName(input.item.facts),
      due,
    },
  };
}
