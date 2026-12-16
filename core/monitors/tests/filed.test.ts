/**
 * Filed trips and bills followed from forwarded mail (decision AM14), on a fake clock: a trip's
 * later mail under its reference says its change once, a bill is reminded of the day before it is
 * due, from 9 where they are, and an item that is gone or over ends quietly.
 */
import { describe, expect, it } from "vitest";
import type { FiledFacts } from "../../agent-mail/filing";
import { addDays, dayIn, followPlan, judgeFiled } from "../filed";
import type { FiledSeen } from "../filed";
import { monitorCopySchema, monitorStateSchema } from "../model";
import type { MonitorState, MonitorTarget } from "../model";
import { alertText, cantReadText, listText } from "../words";

const zone = "Australia/Sydney";
/** 10:00 in Sydney on 1 December 2026. */
const now = Date.parse("2026-11-30T23:00:00Z");
const copy = monitorCopySchema.parse({});

function seen(
  id: string,
  kind: FiledSeen["kind"],
  facts: FiledFacts,
  receivedAt = now - 60_000
): FiledSeen {
  return { id, kind, facts, receivedAt };
}

const trip = seen("trip-1", "trip", {
  title: "Flight to Sydney",
  reference: "QF7KX9",
  from: "Melbourne",
  to: "Sydney",
  date: "2026-12-20",
});
const tripTarget: Extract<MonitorTarget, { kind: "filed" }> = {
  kind: "filed",
  itemId: "trip-1",
  watch: "trip",
};
const bill = seen("bill-1", "bill", {
  title: "City Power bill",
  amount: "$142.50",
  date: "2026-12-03",
});
const billTarget: Extract<MonitorTarget, { kind: "filed" }> = {
  kind: "filed",
  itemId: "bill-1",
  watch: "bill",
};

describe("following a filed trip", () => {
  it("is followed only with a reference, and until a little after it", () => {
    const plan = followPlan({ kind: "trip", facts: trip.facts, zone, now });
    expect(plan?.watch).toBe("trip");
    expect(plan?.until).toBe(Date.parse("2026-12-22T00:00:00Z"));
    expect(monitorStateSchema.safeParse(plan?.state).success).toBe(true);
    const { reference: _gone, ...noReference } = trip.facts;
    expect(
      followPlan({ kind: "trip", facts: noReference, zone, now })
    ).toBeUndefined();
    expect(
      followPlan({
        kind: "trip",
        facts: { ...trip.facts, date: "2026-11-20" },
        zone,
        now,
      })
    ).toBeUndefined();
  });

  it("says a later mail's new date and place once, and keeps quiet on the same facts", () => {
    const start = followPlan({ kind: "trip", facts: trip.facts, zone, now });
    const state: MonitorState = start?.state ?? {};
    const later = seen(
      "trip-2",
      "trip",
      { ...trip.facts, date: "2026-12-21", to: "Brisbane" },
      now
    );
    const judged = judgeFiled({
      target: tripTarget,
      state,
      item: trip,
      related: [later],
      zone,
      now,
    });
    expect(judged).toMatchObject({
      outcome: "hit",
      hit: {
        kind: "filed",
        how: "changed",
        item: "Flight to Sydney #QF7KX9",
        changes: [
          { field: "date", was: "2026-12-20", now: "2026-12-21" },
          { field: "to", was: "Sydney", now: "Brisbane" },
        ],
      },
    });
    if (judged.outcome !== "hit") throw new Error("No hit.");
    expect(
      alertText({
        hit: judged.hit,
        target: tripTarget,
        copy,
        zone,
        now,
        offer: "none",
        ends: false,
      })
    ).toBe(
      "Heads up: your Flight to Sydney #QF7KX9 changed: now on Mon, Dec 21 (was Sun, Dec 20); to Brisbane (was Sydney)."
    );
    // The same mail again, or one that says the same, is no change.
    const again = judgeFiled({
      target: tripTarget,
      state: judged.state,
      item: trip,
      related: [later, seen("trip-3", "trip", { ...later.facts }, now + 1)],
      zone,
      now,
    });
    expect(again.outcome).toBe("quiet");
  });

  it("ends quietly once the trip is over, or once it is deleted", () => {
    expect(
      judgeFiled({
        target: tripTarget,
        state: {},
        item: trip,
        related: [],
        zone,
        now: Date.parse("2026-12-23T01:00:00Z"),
      })
    ).toEqual({ outcome: "ended" });
    expect(
      judgeFiled({
        target: tripTarget,
        state: {},
        item: undefined,
        related: [],
        zone,
        now,
      })
    ).toEqual({ outcome: "ended" });
  });
});

describe("following a filed bill", () => {
  it("is followed when it is due two days or more from now", () => {
    expect(
      followPlan({ kind: "bill", facts: bill.facts, zone, now })
    ).toMatchObject({ watch: "bill" });
    expect(
      followPlan({
        kind: "bill",
        facts: { ...bill.facts, date: "2026-12-02" },
        zone,
        now,
      })
    ).toBeUndefined();
  });

  it("reminds the day before it is due, from 9 where they are, once", () => {
    const state = followPlan({
      kind: "bill",
      facts: bill.facts,
      zone,
      now,
    })?.state;
    // 1 December: two days out.
    expect(
      judgeFiled({
        target: billTarget,
        state: state ?? {},
        item: bill,
        related: [],
        zone,
        now,
      }).outcome
    ).toBe("quiet");
    // 2 December at 8:00 in Sydney: the day before, too early.
    const early = Date.parse("2026-12-01T21:00:00Z");
    expect(dayIn(zone, early)).toBe("2026-12-02");
    expect(
      judgeFiled({
        target: billTarget,
        state: state ?? {},
        item: bill,
        related: [],
        zone,
        now: early,
      }).outcome
    ).toBe("quiet");
    // 2 December at 10:00 in Sydney.
    const time = Date.parse("2026-12-01T23:00:00Z");
    const judged = judgeFiled({
      target: billTarget,
      state: state ?? {},
      item: bill,
      related: [],
      zone,
      now: time,
    });
    expect(judged).toMatchObject({
      outcome: "hit",
      hit: {
        how: "due",
        item: "City Power bill",
        amount: "$142.50",
        due: "2026-12-03",
      },
    });
    if (judged.outcome !== "hit") throw new Error("No hit.");
    expect(
      alertText({
        hit: judged.hit,
        target: billTarget,
        copy,
        zone,
        now: time,
        offer: "none",
        ends: true,
      })
    ).toBe(
      "Reminder: your City Power bill ($142.50) is due tomorrow, Thu, Dec 3. I've stopped watching it now."
    );
    expect(
      judgeFiled({
        target: billTarget,
        state: judged.state,
        item: bill,
        related: [],
        zone,
        now: time + 60_000,
      }).outcome
    ).toBe("quiet");
  });

  it("takes a later bill's due date, and ends after it", () => {
    const later = seen(
      "bill-2",
      "bill",
      { ...bill.facts, date: addDays("2026-12-03", 7) },
      now
    );
    const time = Date.parse("2026-12-01T23:00:00Z");
    expect(
      judgeFiled({
        target: billTarget,
        state: {},
        item: bill,
        related: [later],
        zone,
        now: time,
      }).outcome
    ).toBe("quiet");
    expect(
      judgeFiled({
        target: billTarget,
        state: {},
        item: bill,
        related: [],
        zone,
        now: Date.parse("2026-12-04T23:00:00Z"),
      })
    ).toEqual({ outcome: "ended" });
    expect(
      cantReadText({ target: billTarget, label: "City Power bill", copy })
    ).toBe(
      "I couldn't check on City Power bill for a while, so I've stopped following it."
    );
  });
});

describe("a filed item in the list", () => {
  it("is shown as from their email, not at a pace they set", () => {
    expect(
      listText(
        [
          {
            label: "Headphones under $300",
            everyMinutes: 60,
            status: "active",
            kind: "price",
          },
          {
            label: "City Power bill",
            everyMinutes: 60,
            status: "active",
            kind: "filed",
          },
        ],
        copy
      )
    ).toBe(
      [
        "Here's what I'm watching:",
        "1. Headphones under $300 (hourly)",
        "2. City Power bill (from your email)",
        'Say "stop watching" and which one to end it, or "stop all monitors".',
      ].join("\n")
    );
  });
});

/** An hour on a day, in UTC. */
const at = (day: string, hourUtc: number) =>
  Date.parse(`${day}T${String(hourUtc).padStart(2, "0")}:00:00Z`);

describe("a filed trip's last day to cancel free (F08)", () => {
  // 10:00 in Sydney on 1 December 2026; the hotel's free cancellation ends on the 3rd.
  const hotel = seen("trip-9", "trip", {
    title: "Harbour View hotel",
    date: "2026-12-20",
    endDate: "2026-12-22",
    cancelBy: "2026-12-03",
  });
  const target: Extract<MonitorTarget, { kind: "filed" }> = {
    kind: "filed",
    itemId: "trip-9",
    watch: "trip",
  };
  const judge = (
    state: MonitorState,
    when: number,
    related: FiledSeen[] = []
  ) => judgeFiled({ target, state, item: hotel, related, zone, now: when });

  it("is followed for it even with no reference, while the day is still to come", () => {
    const plan = followPlan({ kind: "trip", facts: hotel.facts, zone, now });
    expect(plan?.state.filed?.cancelBy).toBe("2026-12-03");
    expect(monitorStateSchema.safeParse(plan?.state).success).toBe(true);
    expect(
      followPlan({
        kind: "trip",
        facts: { ...hotel.facts, cancelBy: "2026-11-28" },
        zone,
        now,
      })
    ).toBeUndefined();
  });

  it("says it from 9:00 the day before, once, naming the day", () => {
    const state =
      followPlan({ kind: "trip", facts: hotel.facts, zone, now })?.state ?? {};
    // 1 December, 10:00 in Sydney: two days before, so nothing yet.
    expect(judge(state, now).outcome).toBe("quiet");
    // 2 December, 08:00 in Sydney: the day before, but before 9.
    expect(judge(state, at("2026-12-01", 21)).outcome).toBe("quiet");
    // 2 December, 10:00 in Sydney.
    const judged = judge(state, at("2026-12-01", 23));
    expect(judged.outcome).toBe("hit");
    if (judged.outcome !== "hit") return;
    expect(judged.hit).toMatchObject({ how: "cancel_by", due: "2026-12-03" });
    expect(
      alertText({
        hit: judged.hit,
        target,
        copy,
        zone,
        now: at("2026-12-01", 23),
        offer: "none",
        ends: false,
      })
    ).toMatch(/cancel your Harbour View hotel free until tomorrow/u);
    // Once: the next look, and the day itself, say nothing more.
    expect(judge(judged.state, at("2026-12-02", 1)).outcome).toBe("quiet");
    expect(judge(judged.state, at("2026-12-02", 23)).outcome).toBe("quiet");
  });

  it("says it on the day itself where the day before was missed, and never after it", () => {
    const state =
      followPlan({ kind: "trip", facts: hotel.facts, zone, now })?.state ?? {};
    const onTheDay = judge(state, at("2026-12-02", 22));
    expect(onTheDay.outcome === "hit" && onTheDay.hit).toMatchObject({
      how: "cancel_by",
    });
    expect(judge(state, at("2026-12-03", 22)).outcome).toBe("quiet");
  });

  it("says a moved day again, once, after a later mail moves it", () => {
    const state =
      followPlan({ kind: "trip", facts: hotel.facts, zone, now })?.state ?? {};
    const first = judge(state, at("2026-12-01", 23));
    if (first.outcome !== "hit") throw new Error("Expected the first line.");
    const moved = seen(
      "trip-10",
      "trip",
      { ...hotel.facts, cancelBy: "2026-12-06" },
      at("2026-12-02", 0)
    );
    // The later mail is taken in quietly: none of the facts it says changed is a date or place.
    const taken = judge(first.state, at("2026-12-02", 1), [moved]);
    expect(taken.outcome).toBe("quiet");
    const state2 = taken.outcome === "quiet" ? taken.state : {};
    expect(state2.filed?.cancelBy).toBe("2026-12-06");
    const again = judge(state2, at("2026-12-04", 23), [moved]);
    expect(again.outcome === "hit" && again.hit).toMatchObject({
      how: "cancel_by",
      due: "2026-12-06",
    });
  });
});
