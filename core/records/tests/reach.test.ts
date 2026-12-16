/**
 * OWN2, the step's cold checks: what a read of their records reached whole. A newest-first listing
 * that stopped short, or could not read one it listed, covers only from its oldest message read
 * whole; both sides of a mailbox are read on until the stretch read on every side is as long as
 * the calls allow; and a calendar that lists earliest first is still read newest first, so a busy
 * year's last months are the ones read. Made-up times and ids only.
 */
import { describe, expect, it } from "vitest";
import { dayEndIn, dayStartIn, dayStartOn } from "../lines";
import {
  readCalendarNewestFirst,
  readMailNewestFirst,
  wholeDayFrom,
  wholeOfListing,
} from "../reach";

const day = 86_400_000;
const now = Date.UTC(2026, 10, 28, 6);

interface Item {
  readonly id: string;
  readonly at: number;
}
const orderAt = (item: Item) => item.at;

describe("what a listing read whole (OWN2)", () => {
  it("covers the whole window where it did not stop short, and from just after its oldest where it did", () => {
    const window = { from: now - 100 * day, until: now };
    const found = [
      { id: "a", at: now - day },
      { id: "b", at: now - 2 * day },
      { id: "c", at: now - 3 * day },
    ];
    expect(
      wholeOfListing({ found, asked: 10, more: false }, window, orderAt).from
    ).toBe(window.from);
    const cut = wholeOfListing(
      { found, asked: 3, more: true },
      window,
      orderAt
    );
    expect(cut.from).toBe(now - 3 * day + 1);
    expect(cut.whole.map(({ id }) => id)).toEqual(["a", "b"]);
    // One it could not read: nothing past it counts as read whole.
    const unread = wholeOfListing(
      { found, asked: 10, more: false, wholeFirst: 1 },
      window,
      orderAt
    );
    expect(unread.from).toBe(now - day + 1);
    const none = wholeOfListing(
      { found, asked: 10, more: false, wholeFirst: 0 },
      window,
      orderAt
    );
    expect(none.from).toBeGreaterThan(window.until);
  });

  it("reads on the side whose read stops latest, so a busy sent side never stands beside a whole inbox", async () => {
    const sent = Array.from({ length: 900 }, (_, at) => ({
      id: `s${String(at)}`,
      at: now - at * 3_600_000,
    }));
    const inbox = Array.from({ length: 40 }, (_, at) => ({
      id: `i${String(at)}`,
      at: now - at * 9 * day,
    }));
    const window = { from: now - 365 * day, until: now };
    const asked: string[] = [];
    const reach = await readMailNewestFirst({
      window,
      sides: ["sent", "inbox"],
      most: 3,
      orderAt,
      idOf: ({ id }) => id,
      list: (side, span, first) => {
        asked.push(side);
        const most = first ? 250 : 500;
        const all = (side === "sent" ? sent : inbox).filter(
          (item) => item.at >= span.from && item.at <= span.until
        );
        return Promise.resolve({
          found: all.slice(0, most),
          asked: most,
          more: all.length > most,
        });
      },
    });
    expect(asked).toEqual(["sent", "inbox", "sent"]);
    // 749 of the 900 sent were listed apart: the stretch read on both sides begins just after
    // the oldest of them, which is left to the next read.
    expect(reach.from).toBe(now - 748 * 3_600_000 + 1);
    expect(reach.complete).toBe(false);
    expect(
      reach.sides.get("inbox")?.every((item) => item.at >= reach.from)
    ).toBe(true);
    expect(reach.sides.get("sent")?.length).toBe(748);
  });
});

describe("a busy calendar, read newest first though it lists earliest first (OWN2)", () => {
  /** 25 meetings a week over a year, as the cold check's probe had them. */
  function busyYear() {
    const events: Item[] = [];
    for (let at = now - 365 * day; at < now; at += Math.floor((7 * day) / 25)) {
      events.push({ id: `e${String(events.length)}`, at });
    }
    return events;
  }

  it("reads today's end first, at most its calls, and says where what it read whole begins", async () => {
    const events = busyYear();
    const windows: { from: number; until: number }[] = [];
    const read = await readCalendarNewestFirst({
      window: { from: now - 365 * day, until: now },
      page: 250,
      most: 6,
      eventsMost: 2500,
      startOf: orderAt,
      idOf: ({ id }) => id,
      list: (span) => {
        windows.push(span);
        return Promise.resolve(
          events
            .filter((event) => event.at >= span.from && event.at <= span.until)
            .slice(0, 250)
        );
      },
    });
    expect(windows.length).toBeLessThanOrEqual(6);
    const newest = Math.max(...read.events.map(({ at }) => at));
    expect(newest).toBe(Math.max(...events.map(({ at }) => at)));
    // Every event from where it says it read whole to today was read.
    expect(read.events.length).toBe(
      events.filter((event) => event.at >= read.from).length
    );
    expect(read.from).toBeLessThan(now - 90 * day);
  });

  it("reads a quiet calendar whole in one call", async () => {
    const events = busyYear().filter((_, at) => at % 10 === 0);
    let calls = 0;
    const read = await readCalendarNewestFirst({
      window: { from: now - 365 * day, until: now },
      page: 250,
      most: 6,
      eventsMost: 2500,
      startOf: orderAt,
      idOf: ({ id }) => id,
      list: (span) => {
        calls += 1;
        return Promise.resolve(
          events.filter(
            (event) => event.at >= span.from && event.at <= span.until
          )
        );
      },
    });
    expect(calls).toBe(1);
    expect(read.complete).toBe(true);
    expect(read.events.length).toBe(events.length);
  });
});

/** Where a day began in Sydney. */
function sydney(at: number) {
  return dayStartOn(at, "Australia/Sydney");
}

describe("days on their own clock (OWN2)", () => {
  it("starts a day they named at their midnight, and a stretch said by days on a whole one", () => {
    // 1 September 2026 began at 04:00 UTC in New York, and at 14:00 UTC on 31 August in Sydney.
    expect(dayStartIn("2026-09-01", "America/New_York")).toBe(
      Date.UTC(2026, 8, 1, 4)
    );
    expect(dayStartIn("2026-09-01", "Australia/Sydney")).toBe(
      Date.UTC(2026, 7, 31, 14)
    );
    expect(dayEndIn("2026-09-01", "America/New_York")).toBe(
      Date.UTC(2026, 8, 2, 4) - 1
    );
    expect(dayStartIn("2026-09-01", undefined)).toBe(Date.UTC(2026, 8, 1));
    // 3 pm on 8 August in Sydney: the first whole day is the 9th.
    expect(wholeDayFrom(Date.UTC(2026, 7, 8, 5), sydney)).toBe(
      Date.UTC(2026, 7, 8, 14)
    );
    expect(wholeDayFrom(Date.UTC(2026, 7, 8, 14), sydney)).toBe(
      Date.UTC(2026, 7, 8, 14)
    );
  });
});
