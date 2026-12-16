/**
 * The booking lifecycle on made-up replicas of the six booking sites (decisions BKR4, BKR6,
 * BKR10): book, change and cancel each succeed with the site's own confirmation as proof, and a
 * fault never books twice or books wrongly. Every press that commits goes through a stand-in for
 * the commit gate that refuses one not bound to the person's yes.
 */
import { describe, expect, it } from "vitest";
import type { Ctl } from "@core/ports/common";
import { BookingDesk } from "@core/bookings/desk";
import type { BookingYes, SiteHands } from "@core/bookings/desk";
import { MemoryBookingLedger } from "@core/bookings/ledger";
import type { BookingAsk, BookingRecord } from "@core/bookings/model";
import { routesFor } from "@core/bookings/routes";
import { profileById } from "@core/bookings/sites/profiles";
import { flowsOf } from "@core/bookings/sites/profile";
import type { PlannedReminder } from "@core/bookings/reminders";
import { evening, ReplicaSite, replicaSpecs } from "../replicas/site";
import type { Fault } from "../replicas/site";

const ctl: Ctl = { market: "us", signal: new AbortController().signal };
const now = Date.parse("2026-11-14T10:00:00Z");
const guest = {
  givenName: "Standin",
  familyName: "Placeholder",
  email: "stand-in@example.com",
  phone: "+1 202 555 0100",
};

const zones = {
  opentable: { zone: "America/New_York", currency: "USD", country: "US" },
  thefork: { zone: "Europe/Paris", currency: "EUR", country: "FR" },
  resy: { zone: "America/New_York", currency: "USD", country: "US" },
  zomato: { zone: "Asia/Kolkata", currency: "INR", country: "IN" },
  eazydiner: { zone: "Asia/Kolkata", currency: "INR", country: "IN" },
  "swiggy-dineout": { zone: "Asia/Kolkata", currency: "INR", country: "IN" },
} as const;

function harness(id: string, faults: readonly Fault[] = []) {
  const spec = replicaSpecs.find((one) => one.id === id);
  const profile = profileById(id);
  if (!spec || !profile) throw new Error(`no replica or profile for ${id}`);
  const site = new ReplicaSite(
    spec,
    [{ slug: "lupa", name: "Lupa Osteria", open: evening }],
    faults
  );
  const yeses = new Map<string, BookingYes>();
  const reminders: PlannedReminder[] = [];
  const presses: string[] = [];
  const hands: SiteHands = {
    open: () =>
      Promise.resolve({
        port: site.port(),
        sessionId: "s1",
        close: () => Promise.resolve(),
      }),
    mayShare: () => true,
    mayGo: (address) => Promise.resolve(new URL(address).host === spec.host),
    // A stand-in for the commit gate: a press goes only with a yes bound to exactly this.
    press: (sessionId, press, pressCtl) => {
      const yes = yeses.get(press.binding.approvalId);
      if (
        !yes ||
        yes.at !== press.binding.at ||
        yes.partySize !== press.binding.partySize ||
        yes.venueName !== press.binding.venueName
      ) {
        return Promise.reject(new Error("gate: no yes for this press"));
      }
      presses.push(press.target.name);
      return site.port().act(sessionId, press.action, pressCtl);
    },
  };
  const { zone, currency, country } = Object.entries(zones).find(
    ([known]) => known === id
  )?.[1] ?? { zone: "UTC", currency: "USD", country: "US" };
  let serial = 0;
  const desk = new BookingDesk({
    ledger: new MemoryBookingLedger(),
    now: () => now,
    newId: () => `bk${String((serial += 1))}`,
    reminders: ({ drop, add }) => {
      for (const key of drop) {
        const at = reminders.findIndex((one) => one.key === key);
        if (at >= 0) reminders.splice(at, 1);
      }
      reminders.push(...add);
      return Promise.resolve();
    },
    site: hands,
    partners: [],
    agentName: "Agent",
    currency,
  });
  const ask: BookingAsk = {
    vertical: "table",
    venue: {
      name: "Lupa Osteria",
      page: site.venuePage("lupa"),
      timeZone: zone,
    },
    at: "2026-11-20T19:30",
    partySize: 2,
  };
  const routes = routesFor(ask.venue, {
    partners: [],
    profile,
    siteAllowed: true,
    callsOn: false,
    onlineBooking: true,
    country,
  });
  const yes = (over: Partial<BookingYes> = {}): BookingYes => {
    const made: BookingYes = {
      action: "book",
      venueName: ask.venue.name,
      at: ask.at,
      partySize: ask.partySize,
      approvalId: `y${String(yeses.size + 1)}`,
      ...over,
    };
    yeses.set(made.approvalId, made);
    return made;
  };
  const book = (given: BookingYes, over: Partial<BookingAsk> = {}) =>
    desk.book({
      ownerRef: "p1",
      ask: { ...ask, ...over },
      yes: given,
      guest,
      routes,
      ctl,
    });
  return { site, desk, ask, routes, yes, book, presses, reminders, profile };
}

const ids = replicaSpecs.map((spec) => spec.id);

describe.each(ids)("the %s replica", (id) => {
  it("books, proves it by the site's own confirmation, remembers it and plans a reminder before it", async () => {
    const run = harness(id);
    const result = await run.book(run.yes());
    expect(result.kind).toBe("booked");
    if (result.kind !== "booked") return;
    expect(run.site.booked()).toHaveLength(1);
    const made = run.site.booked()[0];
    expect(made).toMatchObject({ day: "2026-11-20", clock: "19:30", party: 2 });
    expect(result.record).toMatchObject({
      status: "confirmed",
      confirmationCode: made?.code,
      at: "2026-11-20T19:30",
      partySize: 2,
      route: "site",
      via: id,
    });
    expect(result.record.howToChange.link).toBe(
      run.site.managePage(made?.code ?? "")
    );
    expect(result.receipt.lines[0]).toMatch(
      /^Booked: Lupa Osteria, Fri 20 Nov, 7:30 pm, 2 people\.$/u
    );
    expect(result.receipt.code).toBe(made?.code);
    const before = run.reminders.find((one) => one.kind === "before");
    expect(before).toBeDefined();
    const startsAt = Date.parse(new Date(Date.UTC(2026, 10, 20)).toISOString());
    expect(before?.dueAt).toBeGreaterThan(startsAt - 2 * 86_400_000);
    // The final press, and only that, went through the gate.
    expect(run.presses).toEqual([run.profile.labels.book]);
  });

  it("moves it to 8 in place, proved on the manage page, and re-plans the reminder", async () => {
    const run = harness(id);
    const booked = await run.book(run.yes());
    if (booked.kind !== "booked") throw new Error(booked.kind);
    const oldKey = run.reminders.find((one) => one.kind === "before")?.key;
    const changed = await run.desk.change({
      record: booked.record,
      to: { at: "2026-11-20T20:00", partySize: 2 },
      yes: run.yes({
        action: "change",
        bookingId: booked.record.id,
        at: "2026-11-20T20:00",
      }),
      guest,
      ctl,
    });
    expect(changed.kind).toBe("changed");
    if (changed.kind !== "changed") return;
    expect(run.site.booked()).toHaveLength(1);
    expect(run.site.booked()[0]).toMatchObject({ clock: "20:00", party: 2 });
    expect(changed.record.at).toBe("2026-11-20T20:00");
    expect(changed.receipt.lines[0]).toMatch(
      /^Moved: Lupa Osteria, Fri 20 Nov, 8:00 pm, 2 people \(was Fri 20 Nov, 7:30 pm\)\.$/u
    );
    expect(run.reminders.some((one) => one.key === oldKey)).toBe(false);
    expect(run.reminders.find((one) => one.kind === "before")?.key).toContain(
      "20:00"
    );
  });

  it("cancels it, proved by the site's cancelled page, and drops its reminders", async () => {
    const run = harness(id);
    const booked = await run.book(run.yes());
    if (booked.kind !== "booked") throw new Error(booked.kind);
    const cancelled = await run.desk.cancel({
      record: booked.record,
      yes: run.yes({ action: "cancel", bookingId: booked.record.id }),
      guest,
      ctl,
    });
    expect(cancelled.kind).toBe("cancelled");
    expect(run.site.booked()).toHaveLength(0);
    expect(run.site.reservations[0]?.status).toBe("cancelled");
    expect(run.reminders).toHaveLength(0);
    if (cancelled.kind !== "cancelled") throw new Error(cancelled.kind);
    expect(cancelled.receipt.lines[0]).toMatch(/^Cancelled: Lupa Osteria/u);
  });

  it("never presses without a yes bound to the booking, nor on one for another time", async () => {
    const run = harness(id);
    expect(
      await run.desk.book({
        ownerRef: "p1",
        ask: run.ask,
        yes: undefined,
        guest,
        routes: run.routes,
        ctl,
      })
    ).toMatchObject({ kind: "needs_yes", reason: "no_yes" });
    expect(await run.book(run.yes({ at: "2026-11-20T20:00" }))).toMatchObject({
      kind: "needs_yes",
      reason: "yes_differs",
    });
    expect(run.site.commits).toHaveLength(0);
  });

  it("a slot taken while they looked books nothing and offers the times still there", async () => {
    const run = harness(id);
    run.site.take("lupa", "2026-11-20", "19:30");
    const result = await run.book(run.yes());
    if (result.kind !== "not_done") throw new Error(result.kind);
    expect(result.reason).toBe("slot_gone");
    expect(result.alternatives).toContain("19:00");
    expect(result.alternatives).toContain("20:00");
    expect(run.site.reservations).toHaveLength(0);
    expect(run.site.commits).toHaveLength(0);
  });

  it("a slot gone at the final press books nothing and is never pressed twice", async () => {
    const run = harness(id, ["slot_gone_at_commit"]);
    const given = run.yes();
    expect(await run.book(given)).toMatchObject({
      kind: "not_done",
      reason: "page_says_not_booked",
    });
    expect(await run.book(given)).toMatchObject({ kind: "not_done" });
    expect(run.site.reservations).toHaveLength(0);
    expect(run.site.commits).toHaveLength(1);
  });

  it("a deposit asked stops before the press, and books with it once they agree to that amount", async () => {
    const run = harness(id, ["deposit"]);
    const first = await run.book(run.yes());
    expect(first).toMatchObject({ kind: "needs_yes", reason: "deposit_asked" });
    if (first.kind !== "needs_yes") return;
    expect(first.deposit?.amountMinor).toBe(5000);
    expect(run.site.commits).toHaveLength(0);
    const deposit = first.deposit;
    const again = await run.book(run.yes({ deposit }), { deposit });
    expect(again.kind).toBe("booked");
    expect(run.site.booked()).toHaveLength(1);
    if (again.kind !== "booked") throw new Error(again.kind);
    expect(
      again.receipt.lines.filter((line) => line.startsWith("Deposit: "))
    ).toHaveLength(1);
  });

  it("a form whose label changed stops the replay before anything is pressed, for the model to explore", async () => {
    const run = harness(id, ["form_changed"]);
    expect(await run.book(run.yes())).toMatchObject({ kind: "explore" });
    expect(run.site.commits).toHaveLength(0);
  });

  it("an answer lost after the site booked is proved from the page, and booked once", async () => {
    const run = harness(id, ["answer_lost"]);
    const given = run.yes();
    expect((await run.book(given)).kind).toBe("booked");
    expect((await run.book(given)).kind).toBe("booked");
    expect(run.site.reservations).toHaveLength(1);
    expect(run.site.commits).toHaveLength(1);
  });

  it("an answer lost on an error page is unclear, read back by the same yes, and never pressed again", async () => {
    const run = harness(id, ["answer_lost_blank"]);
    const given = run.yes();
    const first = await run.book(given);
    expect(first.kind).toBe("unclear");
    const second = await run.book(given);
    expect(second.kind).toBe("unclear");
    expect(run.site.commits).toHaveLength(1);
    expect(run.site.reservations).toHaveLength(1);
    // Unclear is never shown as booked, and plans no reminder.
    expect(run.reminders).toHaveLength(0);
  });

  it("a site that booked another time is a mismatch, said plainly, never 'booked'", async () => {
    const run = harness(id, ["wrong_time"]);
    const result = await run.book(run.yes());
    expect(result.kind).toBe("mismatch");
    if (result.kind !== "mismatch") return;
    expect(result.record).toMatchObject({
      status: "mismatch",
      at: "2026-11-20T20:00",
    });
    expect(result.receipt.lines[0]).toMatch(/^Booked, but not as asked/u);
    expect(run.site.reservations).toHaveLength(1);
  });

  it("a cancel the site refuses leaves the booking standing and says so", async () => {
    const run = harness(id, ["cancel_fails"]);
    const booked = await run.book(run.yes());
    if (booked.kind !== "booked") throw new Error(booked.kind);
    const result = await run.desk.cancel({
      record: booked.record,
      yes: run.yes({ action: "cancel", bookingId: booked.record.id }),
      guest,
      ctl,
    });
    expect(result).toMatchObject({
      kind: "not_done",
      reason: "page_says_not_cancelled",
    });
    expect(run.site.booked()).toHaveLength(1);
  });
});

describe("the six recipes as data", () => {
  it("each has a recorded commit as the last step of book, change and cancel, and holds no person's value", () => {
    for (const id of ids) {
      const profile = profileById(id);
      if (!profile) throw new Error(`no profile for ${id}`);
      const flows = flowsOf(profile.labels);
      for (const flow of ["book", "change", "cancel"] as const) {
        expect(flows[flow].steps.at(-1)).toMatchObject({
          kind: "click",
          commit: true,
        });
      }
      expect(JSON.stringify(flows)).not.toMatch(/standin|example\.com|555/iu);
    }
  });
});

export type { BookingRecord };
