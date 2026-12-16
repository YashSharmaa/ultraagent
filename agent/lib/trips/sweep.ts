/**
 * Travelling with them (decisions TR4 to TR8): every five minutes, each trip whose time to look has
 * come is held by one replica and looked at once, in code with no model. Check-in is said when it
 * opens, once a journey (TR4). On the day, from six hours before a flight, its status page is read
 * hourly, or every 15 minutes once they said yes to that, asked once with the reason hourly is the
 * default (TR5, MN2); a page that cannot be read is tried again twice and four times as late, and
 * after six failures in a row the watch stops and says so once (MN6). What a read changes is said
 * with the page and the time it was read, and a long delay or a cancellation brings a card of other
 * flights, booking nothing (TR6). With their live location shared, the time to leave is said half an
 * hour before it (TR7). When the trip is over it is unpinned, and its receipts offered as a workbook
 * (TR8). The itinerary changes in place after every look that changed anything.
 */
import { createHash } from "node:crypto";
import { productionComposition } from "@compose/production";
import { airportWords, cityOf } from "@core/trips/airports";
import { checkInDue, checkInOpensAt, journeyStarts } from "@core/trips/checkin";
import { tripKey } from "@core/trips/itinerary";
import { judgeStatus } from "@core/trips/judge";
import { aboutDistance } from "@core/presence/latest";
import { flightOf, tripLimits } from "@core/trips/model";
import type { TripLeg, TripState, TripView } from "@core/trips/model";
import { departsAt, zoneAt } from "@core/trips/time";
import {
  clockWords,
  fillTrip,
  instantClock,
  newsLines,
  receiptsWords,
  tripWords,
  wallWords,
} from "@core/trips/words";
import { db } from "@db";
import { errandOfSource } from "@db/services/errands";
import {
  claimDueTrips,
  claimTrip,
  releaseTrip,
  setTripStatus,
} from "@db/services/trips";
import type { TripRow } from "@db/services/trips";
import { reachPerson } from "../messaging/proactive";
import {
  logFailure,
  newTraceId,
  traceMetric,
  withTrace,
} from "../messaging/trace";
import { ctlOf, ownerOf, tripsOn, viewOf } from "./context";
import type { TripOwner } from "./context";
import {
  airlineSiteOf,
  checkInHoursOf,
  expensesOf,
  leaveByNow,
  showTrip,
} from "./pinned";
import { mayRunFor } from "../rights/may-run";
import { rebookCard } from "./rebook";
import { readLegStatus } from "./status-read";

const minuteMs = 60_000;
const hourMs = 60 * minuteMs;
const leaseMs = 2 * minuteMs;
const perSweep = 50;
/** Said this long before the time to leave, once. */
const leaveByAheadMs = 30 * minuteMs;

/** A state no longer mentioning a leg's place twice. */
function withIndex(list: readonly number[], index: number): number[] {
  return list.includes(index) ? [...list] : [...list, index];
}

async function say(
  owner: TripOwner,
  input: {
    readonly key: string;
    readonly text: string;
    readonly urgent?: boolean | undefined;
    readonly asked?: boolean | undefined;
    readonly buttons?: Parameters<typeof reachPerson>[0]["buttons"];
    readonly offerDraft?: Parameters<typeof reachPerson>[0]["offerDraft"];
    readonly kind: string;
  }
) {
  const reached = await reachPerson({
    kind: "report",
    conversationId: owner.conversationId,
    key: input.key,
    text: input.text,
    askedForThisTime: input.asked === true,
    urgent: input.urgent,
    buttons: input.buttons,
    offerDraft: input.offerDraft,
    whole: true,
  }).catch((cause: unknown) => {
    logFailure("trip line", cause);
    return undefined;
  });
  const sent =
    reached !== undefined && "outcome" in reached && reached.outcome === "sent";
  traceMetric("trip.said", 1, {
    kind: input.kind,
    outcome: sent ? "sent" : "held",
  });
  return sent;
}

/** Check-in has opened for a journey: once, with the airline's own site where we know it. */
async function sayCheckIn(
  row: TripRow,
  owner: TripOwner,
  trip: TripView,
  index: number
) {
  const leg = trip.legs[index];
  if (!leg) return false;
  const site = airlineSiteOf(leg.carrier);
  // What an errand about the trip settled rides the day's line (er-r56): its newest answer.
  const answer = trip.state.answers.at(-1);
  const checkIn = fillTrip(tripWords.checkIn, {
    flight: flightOf(leg),
    city: cityOf(leg.to),
    when: wallWords(leg.departs),
    terminal: leg.terminal === undefined ? "" : ` from ${leg.terminal}`,
    reference:
      trip.reference === undefined
        ? ""
        : ` Your booking reference is ${trip.reference}.`,
  });
  return say(owner, {
    key: `trip:${row.id}:checkin:${String(index)}`,
    kind: "checkin",
    text:
      answer === undefined
        ? checkIn
        : `${checkIn}\n\n${fillTrip(tripWords.errandAnswer, { said: answer.said })}`,
    buttons:
      site?.url === undefined
        ? undefined
        : [
            [
              {
                kind: "url",
                label: fillTrip(tripWords.checkInButton, {
                  site: site.site ?? site.name,
                }).slice(0, 64),
                value: site.url,
              },
            ],
          ],
  });
}

/** On the day: once, whether to read its page every 15 minutes, with why hourly is the default. */
function askFaster(
  row: TripRow,
  owner: TripOwner,
  leg: TripLeg,
  index: number,
  answering: boolean
) {
  const line = fillTrip(tripWords.askFaster, {
    flight: flightOf(leg),
    city: cityOf(leg.to),
    time: clockWords(leg.departs.slice(11, 16)),
  });
  return say(owner, {
    key: `trip:${row.id}:faster:${String(index)}`,
    kind: "faster",
    text: line,
    // Asked as part of answering what they just did, it goes now; on the sweep, it waits its turn.
    asked: answering,
    buttons: [
      [
        {
          kind: "callback",
          label: tripWords.fasterButton,
          value: tripKey(row.id, "faster"),
        },
        {
          kind: "callback",
          label: tripWords.hourlyButton,
          value: tripKey(row.id, "hourly"),
        },
      ],
    ],
  });
}

/** On the day, a leg with no page to read: once, asking for its link. */
function askForPage(
  row: TripRow,
  owner: TripOwner,
  leg: TripLeg,
  index: number,
  answering: boolean
) {
  const site = airlineSiteOf(leg.carrier);
  return say(owner, {
    key: `trip:${row.id}:page:${String(index)}`,
    kind: "page",
    asked: answering,
    text: fillTrip(tripWords.askPage, {
      flight: flightOf(leg),
      city: cityOf(leg.to),
      time: clockWords(leg.departs.slice(11, 16)),
      airline: site?.name ?? row.airline ?? "the airline",
    }),
    buttons:
      site?.url === undefined
        ? undefined
        : [
            [
              {
                kind: "url",
                label: `Open ${site.site ?? site.name}`.slice(0, 64),
                value: site.url,
              },
            ],
          ],
  });
}

/** A leg whose status read is still worth making: it has not left, landed or been cancelled. */
function stillToFly(state: TripState, index: number) {
  const last = state.status[String(index)]?.state;
  return (
    last === undefined ||
    !["departed", "landed", "cancelled", "diverted"].includes(last)
  );
}

/** One status read of one leg, and whatever it is worth saying. The state that follows. */
async function readOneLeg(input: {
  readonly row: TripRow;
  readonly owner: TripOwner;
  readonly trip: TripView;
  readonly state: TripState;
  readonly index: number;
  readonly now: number;
}): Promise<TripState> {
  const { row, owner, trip, index, now } = input;
  let state = input.state;
  const leg = trip.legs[index];
  if (!leg) return state;
  const stack = productionComposition.stackFor(owner.market);
  const ctl = ctlOf(owner, 60_000);
  const result = await readLegStatus({
    stack,
    leg,
    userId: row.userId,
    ctl,
    now,
    browser: true,
  });
  if (result.outcome === "waiting") return state;
  // A try, read or not: the next keeps to the interval from here (MN2, MN6).
  state = { ...state, triedAt: { ...state.triedAt, [String(index)]: now } };
  if (result.outcome === "unreadable") {
    const failures = state.failures + 1;
    traceMetric("trip.status", 1, { kind: "unreadable", outcome: "failed" });
    if (failures >= tripLimits.failuresToStop && !state.watchStopped) {
      await say(owner, {
        key: `trip:${row.id}:stopped`,
        kind: "stopped",
        text: fillTrip(tripWords.watchStopped, { flight: flightOf(leg) }),
      });
      return { ...state, failures, watchStopped: true };
    }
    return { ...state, failures };
  }
  traceMetric("trip.status", 1, { kind: result.read.state, outcome: "read" });
  const judged = judgeStatus({
    legs: trip.legs,
    index,
    read: result.read,
    told: state.told[String(index)],
    site: result.site,
    now,
    zone: row.zone,
  });
  if (!judged) return state;
  state = {
    ...state,
    failures: 0,
    status: { ...state.status, [String(index)]: judged.status },
    told: { ...state.told, [String(index)]: judged.told },
  };
  if (judged.news.length === 0 && !judged.card) return state;
  const lines = newsLines({
    legs: trip.legs,
    index,
    news: judged.news,
    status: judged.status,
    zone: zoneAt(leg.from, row.zone),
  });
  const errand = await errandOfSource(db, {
    kind: "trip",
    sourceId: row.id,
  }).catch(() => undefined);
  const card = judged.card
    ? await rebookCard({
        stack,
        legs: trip.legs,
        index,
        market: owner.market,
        userId: row.userId,
        errandId: errand?.id,
        ctl: ctlOf(owner, 90_000),
        now,
        browser: true,
      })
    : undefined;
  const text = [lines.join("\n"), card?.text]
    .filter((part) => part !== undefined && part !== "")
    .join("\n\n");
  if (text !== "") {
    const digest = createHash("sha256").update(text).digest("hex").slice(0, 12);
    await say(owner, {
      key: `trip:${row.id}:status:${String(index)}:${digest}`,
      kind: judged.card ? "card" : (judged.news[0]?.kind ?? "status"),
      text,
      // The day of a flight they asked to be looked after: it goes now, night or not.
      urgent: true,
      asked: true,
      offerDraft: card?.offer,
    });
  }
  return state;
}

/** The time to leave, said half an hour before it, once a flight, with their location shared. */
async function sayLeaveBy(
  row: TripRow,
  owner: TripOwner,
  trip: TripView,
  state: TripState,
  now: number
) {
  const leaving = await leaveByNow({
    trip,
    userId: row.userId,
    zone: row.zone,
    now,
  });
  if (!leaving || state.leaveBySaid.includes(leaving.index)) return state;
  if (now < leaving.leaveBy.leaveAt - leaveByAheadMs) return state;
  const { leg, leaveBy } = leaving;
  const values = {
    flight: flightOf(leg),
    departs: clockWords(leg.departs.slice(11, 16)),
    time: instantClock(leaveBy.leaveAt, leaving.zone),
    distance: aboutDistance(leaveBy.distanceM).replace(/^about /u, ""),
    airport: airportWords(leg.from),
  };
  const sent = await say(owner, {
    key: `trip:${row.id}:leave:${String(leaving.index)}`,
    kind: "leave_by",
    text: fillTrip(
      leaveBy.late ? tripWords.leaveByLate : tripWords.leaveBy,
      values
    ),
    urgent: true,
    asked: true,
  });
  return sent
    ? { ...state, leaveBySaid: [...state.leaveBySaid, leaving.index] }
    : state;
}

/** The trip is over: unpinned, and its receipts offered as a workbook. */
async function endTrip(row: TripRow, owner: TripOwner, now: number) {
  const ended = await setTripStatus(db, {
    id: row.id,
    status: "done",
    from: ["active"],
    now,
  });
  if (!ended) return;
  await showTrip(row.id, { now });
  const receipts = await expensesOf(row.id).catch(() => undefined);
  const count = receipts?.rows.length ?? 0;
  await say(owner, {
    key: `trip:${row.id}:ended`,
    kind: "ended",
    text:
      count === 0
        ? fillTrip(tripWords.ended, { title: row.title })
        : fillTrip(tripWords.endedWithExpenses, {
            title: row.title,
            count: receiptsWords(count),
            totals: receipts?.totals ?? "an amount I couldn't read",
          }),
    buttons:
      count === 0
        ? undefined
        : [
            [
              {
                kind: "callback",
                label: tripWords.workbookButton,
                value: tripKey(row.id, "workbook"),
              },
            ],
          ],
  });
}

/**
 * How long until a leg's page is read again: their interval, twice and then four times as long
 * after failures (MN6). A look made for another reason never reads it sooner.
 */
function readIntervalMs(row: Pick<TripRow, "everyMinutes">, state: TripState) {
  return row.everyMinutes * minuteMs * 2 ** Math.min(state.failures, 2);
}

/** Whether a leg's page is due a read now: never tried, or its interval has gone by. */
function readDue(input: {
  readonly row: Pick<TripRow, "everyMinutes">;
  readonly state: TripState;
  readonly index: number;
  readonly now: number;
}) {
  const tried = input.state.triedAt[String(input.index)];
  // A minute's slack, so a sweep a little early on its five-minute tick still reads.
  return (
    tried === undefined ||
    input.now >= tried + readIntervalMs(input.row, input.state) - minuteMs
  );
}

/** When to look next: the soonest of check-in opening, a watch starting or due, leaving, the end. */
function nextLookAt(input: {
  readonly row: Pick<
    TripRow,
    "zone" | "endsAt" | "everyMinutes" | "fasterAgreed"
  >;
  readonly trip: Pick<TripView, "legs">;
  readonly state: TripState;
  readonly now: number;
}) {
  const { row, trip, state, now } = input;
  const times: number[] = [row.endsAt.getTime() + tripLimits.endsAfterMs];
  for (const index of journeyStarts(trip.legs, row.zone)) {
    const leg = trip.legs[index];
    if (!leg || state.checkInSaid.includes(index)) continue;
    const opens = checkInOpensAt(leg, row.zone, checkInHoursOf(leg.carrier));
    if (opens !== undefined) times.push(opens);
  }
  for (const [index, leg] of trip.legs.entries()) {
    const leaves = departsAt(leg, row.zone);
    if (leaves === undefined || !stillToFly(state, index)) continue;
    const from = leaves - tripLimits.watchFromMs;
    if (now < from) {
      times.push(from);
      continue;
    }
    if (now > leaves + tripLimits.watchUntilMs) continue;
    if (leg.statusPage !== undefined && !state.watchStopped) {
      times.push(
        (state.triedAt[String(index)] ?? now) + readIntervalMs(row, state)
      );
    }
    // A question held back (they were mid-conversation) is tried again soon, not at the next read.
    const asking =
      leg.statusPage === undefined
        ? !state.pageAsked.includes(index)
        : !row.fasterAgreed && !state.fasterAsked.includes(index);
    if (asking && now < leaves) times.push(now + 5 * minuteMs);
    // Their location can arrive at any time on the day: the leave-by time is looked for often.
    if (!state.leaveBySaid.includes(index) && now < leaves)
      times.push(now + 10 * minuteMs);
  }
  return Math.max(Math.min(...times), now + minuteMs);
}

/** One look at one trip, held by this replica. */
async function lookAtTrip(row: TripRow, now: number, answering = false) {
  // A trip held by its id (`lookAtTripNow`) may be paused, stopped or over: it is not looked after,
  // so nothing is said and it stays off the sweep until it is resumed (cold audit 69).
  if (row.status !== "active" && row.status !== "offered") {
    await releaseTrip(db, { id: row.id, nextCheckAt: null, now });
    return;
  }
  if (!(await tripsOn(row.market))) {
    await releaseTrip(db, { id: row.id, nextCheckAt: now + hourMs, now });
    return;
  }
  // Their account paused (F51), or a pause nobody could read: no flight is looked up and nothing
  // is said or ended, and the trip is looked at again a little later, so it goes on once they
  // resume (SAF42).
  const standing = await mayRunFor([row.userId], now);
  if (!standing.runs) {
    await releaseTrip(db, { id: row.id, nextCheckAt: standing.until, now });
    return;
  }
  const owner = await ownerOf(row, now);
  if (!owner) {
    await releaseTrip(db, { id: row.id, nextCheckAt: null, now });
    return;
  }
  if (row.status === "offered") {
    // Offered from their mail and never taken up: it goes once its first flight has left.
    if (now >= row.startsAt.getTime()) {
      await setTripStatus(db, {
        id: row.id,
        status: "cancelled",
        from: ["offered"],
        now,
      });
    } else {
      await releaseTrip(db, {
        id: row.id,
        nextCheckAt: row.startsAt.getTime(),
        now,
      });
    }
    return;
  }
  if (now >= row.endsAt.getTime() + tripLimits.endsAfterMs) {
    await endTrip(row, owner, now);
    return;
  }
  const trip = viewOf(row);
  let state = trip.state;
  const before = JSON.stringify(state);
  const due = checkInDue({
    legs: trip.legs,
    said: state.checkInSaid,
    now,
    zone: row.zone,
    hoursFor: checkInHoursOf,
  });
  if (due !== undefined && (await sayCheckIn(row, owner, trip, due))) {
    state = { ...state, checkInSaid: withIndex(state.checkInSaid, due) };
  }
  for (const [index, leg] of trip.legs.entries()) {
    const leaves = departsAt(leg, row.zone);
    if (leaves === undefined || !stillToFly(state, index)) continue;
    if (
      now < leaves - tripLimits.watchFromMs ||
      now > leaves + tripLimits.watchUntilMs
    )
      continue;
    if (leg.statusPage === undefined) {
      if (!state.pageAsked.includes(index) && now < leaves) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- A leg or two a trip, in order.
        if (await askForPage(row, owner, leg, index, answering)) {
          state = { ...state, pageAsked: withIndex(state.pageAsked, index) };
        }
      }
      continue;
    }
    if (
      !row.fasterAgreed &&
      !state.fasterAsked.includes(index) &&
      now < leaves
    ) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
      if (await askFaster(row, owner, leg, index, answering)) {
        state = { ...state, fasterAsked: withIndex(state.fasterAsked, index) };
      }
    }
    if (state.watchStopped || !readDue({ row, state, index, now })) continue;
    // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
    state = await readOneLeg({ row, owner, trip, state, index, now });
  }
  state = await sayLeaveBy(row, owner, trip, state, now);
  await releaseTrip(db, {
    id: row.id,
    state,
    nextCheckAt: nextLookAt({ row, trip, state, now }),
    now,
  });
  if (JSON.stringify(state) !== before) await showTrip(row.id, { now });
}

/** One look at every trip that is due, each by one replica. How many were looked at. */
export async function sweepTrips(now = Date.now()) {
  return withTrace({ traceId: newTraceId(), work: "monitor" }, async () => {
    const due = await claimDueTrips(db, { now, leaseMs, limit: perSweep });
    /* oxlint-disable eslint/no-await-in-loop -- One trip after another, each held by its lease. */
    for (const row of due) {
      try {
        await lookAtTrip(row, now);
      } catch (cause) {
        logFailure("trip look", cause);
        await releaseTrip(db, {
          id: row.id,
          nextCheckAt: now + 15 * minuteMs,
          now,
        }).catch(() => undefined);
      }
    }
    /* oxlint-enable eslint/no-await-in-loop */
    return due.length;
  });
}

/**
 * One trip looked at now, whatever its time: after a tap or a tool changed what it watches. What it
 * asks then answers what they just did, so it goes at once rather than waiting its turn.
 */
export async function lookAtTripNow(tripId: string, now = Date.now()) {
  const row = await claimTrip(db, { id: tripId, now, leaseMs });
  if (!row) return false;
  await withTrace({ traceId: newTraceId(), work: "monitor" }, () =>
    lookAtTrip(row, now, true)
  ).catch(async (cause: unknown) => {
    logFailure("trip look", cause);
    await releaseTrip(db, {
      id: row.id,
      nextCheckAt: now + 15 * minuteMs,
      now,
    });
  });
  return true;
}
