/**
 * A date picker's day, known by the page's own markup (C3): the acceptance run asked "That commits
 * you" for two days of Google Flights' calendar, "27 $547" and "25 $421" (28). The in-page reader
 * gives a press the ISO date its cell writes on itself, where the grid round it runs seven days or
 * more through it, and nothing for numbers that carry no date, such as a train's seat map. Real
 * Chromium through the local-chromium adapter, on made-up pages under public-looking names.
 */
import { describe, expect, it } from "vitest";
import { dayOfAGrid } from "@core/browser/commit";
import type { BrowserPort } from "@core/ports/browser";
import type { Ctl } from "@core/ports/common";
import { createLocalChromiumPort } from "../port";
import { chromiumForSuite } from "@tests/helpers/chromium";

const chromiumPath = chromiumForSuite("a date picker's day") ?? "";
const have = chromiumPath !== "";
const ctl: Ctl = { market: "us", signal: new AbortController().signal };

/** Fares for each day from 21 December, as a flight search's date grid draws them. */
const fares = [500, 510, 480, 530, 421, 600, 547, 590, 610] as const;
const firstDay = 21;

/** Each day a cell of the grid with its date on it, the day's number and its fare inside. */
const flightGrid = `<!doctype html><html><head><title>Flights</title></head><body>
<h1>Delhi to Sydney</h1>
<div role="dialog" aria-label="Departure date">
<div>December 2026</div>
<div>S M T W T F S</div>
<div role="grid"><div role="row">${fares
  .map(
    (fare, at) =>
      `<div role="gridcell" tabindex="-1" data-iso="2026-12-${String(firstDay + at)}"><div>${String(firstDay + at)}</div><div>$${String(fare)}</div></div>`
  )
  .join("")}</div></div>
<button>Done</button></div></body></html>`;

/** A hotel's calendar: a button per night inside a table cell that carries its date. */
const hotelGrid = `<!doctype html><html><head><title>Stays</title></head><body>
<table><caption>January 2027</caption><tr><th>Mo</th><th>Tu</th><th>We</th><th>Th</th><th>Fr</th><th>Sa</th><th>Su</th></tr>
<tr>${[11, 12, 13, 14, 15, 16, 17]
  .map(
    (day) =>
      `<td data-date="2027-01-${String(day)}"><button>${String(day)} ₹6,240</button></td>`
  )
  .join("")}</tr></table></body></html>`;

/** A train's seat map: numbers with a fare and no date on any of them. */
const seatMap = `<!doctype html><html><head><title>Seats</title></head><body>
<h1>Coach B4, Fri 25 Dec 2026</h1>
<div class="seats">${[21, 22, 23, 24, 25, 26, 27, 28]
  .map((seat) => `<button class="seat">${String(seat)} ₹150</button>`)
  .join("")}</div></body></html>`;

/** A grid whose dates do not run seven days in a row: a list of chosen days, not a month. */
const scattered = `<!doctype html><html><head><title>Days</title></head><body>
<div role="grid">${[
  "2026-12-01",
  "2026-12-03",
  "2026-12-05",
  "2026-12-08",
  "2026-12-12",
  "2026-12-15",
  "2026-12-20",
  "2026-12-27",
]
  .map(
    (date) =>
      `<div role="gridcell" tabindex="-1" data-iso="${date}">${String(Number(date.slice(8)))} $99</div>`
  )
  .join("")}</div></body></html>`;

/** Each made-up site's one page, by its host. */
const pages = new Map([
  ["flights.example", flightGrid],
  ["stays.example", hotelGrid],
  ["rail.example", seatMap],
  ["days.example", scattered],
]);

function port(): BrowserPort {
  return createLocalChromiumPort({
    env: { CHROMIUM_PATH: chromiumPath },
    fetch,
    routeFor: () => ({ model: "none" }),
    now: Date.now,
    pinnedEgress: {
      resolve: (host) =>
        host.endsWith(".example")
          ? Promise.resolve([{ address: "93.184.216.34", family: 4 as const }])
          : Promise.reject(new Error("no")),
      fetch: (url) =>
        Promise.resolve(
          new Response(pages.get(url.hostname) ?? "<p>ok</p>", {
            status: 200,
            headers: { "content-type": "text/html; charset=utf-8" },
          })
        ),
    },
  });
}

/** The target each press of that label is, as the gate reads it. */
async function pressedOn(host: string, label: string) {
  const p = port();
  const s = await p.create(
    {
      workspaceId: `days-${host}`,
      persistProfile: false,
      takeoverExpected: false,
      startUrl: `http://${host}/`,
    },
    ctl
  );
  try {
    const snap = await p.observe(s.id, ctl);
    const ref = snap.elements.find((element) => element.name === label)?.ref;
    if (ref === undefined) throw new Error(`no "${label}" on ${host}`);
    return await p.target(s.id, { ref }, ctl);
  } finally {
    await p.destroy(s.id, ctl);
  }
}

describe.skipIf(!have)(
  "a date picker's day, by the page's own markup (C3)",
  () => {
    it("gives a flight grid's day its date, and the gate reads it as navigation", async () => {
      const day = await pressedOn("flights.example", "25 $421");
      expect(day?.dayOf).toBe("2026-12-25");
      expect(day ? dayOfAGrid(day) : false).toBe(true);
    }, 60_000);

    it("gives a hotel calendar's night its date from the cell it sits in", async () => {
      const night = await pressedOn("stays.example", "12 ₹6,240");
      expect(night?.dayOf).toBe("2027-01-12");
      expect(night ? dayOfAGrid(night) : false).toBe(true);
    }, 60_000);

    it("gives a seat map's numbers no date, and days that do not run a week none either", async () => {
      const seat = await pressedOn("rail.example", "25 ₹150");
      expect(seat?.dayOf).toBeUndefined();
      expect(seat ? dayOfAGrid(seat) : true).toBe(false);
      const scatteredDay = await pressedOn("days.example", "27 $99");
      expect(scatteredDay?.dayOf).toBeUndefined();
    }, 60_000);
  }
);
