/**
 * A card of other flights when a flight is cancelled or two hours late (decision TR6, FL-08). The
 * flights port gives the day's results page for the same route, which is read as a fare watch reads
 * it (WT2): the plain reader first, our browser where the page draws itself, and code that keeps only
 * a page of that route's results. The flights that leave later that day, soonest first, are offered
 * as picks of a `flight` offer (CC1, ER6): a tap or "the second one" is their yes to take that one as
 * far as the step before payment, where the commit gate asks again at the exact total (BK1). Nothing
 * is booked or paid from here, and their own airline's site is named for moving them instead.
 */
import { currencyOfCountry } from "@core/browser/market-search";
import type { ResultPick } from "@core/errands/model";
import type { OfferDraft } from "@core/errands/model";
import { readFarePage } from "@core/monitors/fare";
import type { FareRead } from "@core/monitors/fare";
import type { Ctl } from "@core/ports/common";
import { cityOf } from "@core/trips/airports";
import { flightOf, tripLimits } from "@core/trips/model";
import type { TripLeg } from "@core/trips/model";
import { clockOfWords } from "@core/trips/ticket";
import { clockOfWall, minutesOfClock } from "@core/trips/time";
import { clockWords, fillTrip, optionLine, tripWords } from "@core/trips/words";
import { readFareDate, readWatchedPage } from "../monitors/read";
import { logFailure } from "../messaging/trace";
import type { Stack } from "./context";
import { siteOf, workspaceOf } from "./context";
import { airlineSiteOf } from "./pinned";

const hourMs = 60 * 60_000;

/** The day's results for the leg's route, read in code: plain first, then our browser. */
async function readRoute(input: {
  readonly stack: Stack;
  readonly leg: TripLeg;
  readonly market: string;
  readonly userId: string;
  readonly ctl: Ctl;
  readonly browser: boolean;
}): Promise<{ readonly read: FareRead; readonly link: string | undefined }> {
  const { leg } = input;
  const currency = currencyOfCountry(input.market) ?? "USD";
  const day = leg.departs.slice(0, 10);
  const found = await input.stack.flights.search(
    { from: leg.from, to: leg.to, departOn: day, adults: 1, cabin: "economy" },
    input.ctl
  );
  const link = found.offers.find((offer) => offer.link)?.link;
  if (!link)
    return { read: { outcome: "unreadable", reason: "not_results" }, link };
  const plain = await readWatchedPage(input.stack, link, input.ctl)
    .then((page) =>
      readFarePage({
        text: page.text,
        title: page.title,
        from: leg.from,
        to: leg.to,
        currency,
      })
    )
    .catch((cause: unknown) => {
      logFailure("trip options read", cause);
      return undefined;
    });
  if (plain?.outcome === "read" || !input.browser) {
    return {
      read: plain ?? { outcome: "unreadable", reason: "not_results" },
      link,
    };
  }
  return readFareDate({
    stack: input.stack,
    target: {
      kind: "fare",
      from: leg.from,
      to: leg.to,
      dates: [day],
      adults: 1,
      cabin: "economy",
      currency,
    },
    date: day,
    workspaceId: workspaceOf(input.userId),
    ctl: input.ctl,
  });
}

export interface RebookCard {
  readonly text: string;
  readonly offer?: OfferDraft | undefined;
}

/**
 * The card for a leg that is cancelled or long delayed: the flights leaving later that day on its
 * route, as picks of one offer, and the airline's own site for moving them. Never throws.
 */
export async function rebookCard(input: {
  readonly stack: Stack;
  readonly legs: readonly TripLeg[];
  readonly index: number;
  readonly market: string;
  readonly userId: string;
  readonly errandId?: string | undefined;
  readonly ctl: Ctl;
  readonly now: number;
  readonly browser: boolean;
}): Promise<RebookCard> {
  const leg = input.legs[input.index];
  if (!leg) return { text: "" };
  const city = cityOf(leg.to);
  const airline = airlineSiteOf(leg.carrier);
  const moves =
    airline?.site === undefined
      ? undefined
      : fillTrip(tripWords.airlineMoves, {
          airline: airline.name,
          site: airline.site,
        });
  const looked = await readRoute({ ...input, leg }).catch((cause: unknown) => {
    logFailure("trip options", cause);
    return undefined;
  });
  const scheduled = minutesOfClock(clockOfWall(leg.departs));
  const rows =
    looked?.read.outcome === "read"
      ? looked.read.rows.flatMap((row) => {
          const clock = clockOfWords(row.departs);
          if (clock === undefined) return [];
          const at = minutesOfClock(clock);
          // Later that day than it was meant to leave, and not this very flight.
          const same =
            at === scheduled &&
            (row.airline ?? "")
              .toLowerCase()
              .includes((airline?.name ?? "\u0000").toLowerCase());
          return at > scheduled && !same ? [{ ...row, clock, at }] : [];
        })
      : [];
  const picked = rows
    .toSorted((one, other) => one.at - other.at)
    .slice(0, tripLimits.options);
  const link = looked?.link;
  const site = link === undefined ? undefined : siteOf(link);
  if (picked.length === 0 || link === undefined || site === undefined) {
    return {
      text: [fillTrip(tripWords.noOptions, { city }), moves]
        .filter(Boolean)
        .join("\n"),
    };
  }
  const picks: ResultPick[] = picked.map((row, at) => ({
    number: at + 1,
    title: optionLine({
      departs: clockWords(row.clock),
      airline: row.airline,
      stops: row.stops,
      price: "",
    }).slice(0, 120),
    site: site.slice(0, 80),
    link,
    price: row.priceShown.slice(0, 40),
    facts: `${flightOf(leg)} alternative, ${cityOf(leg.from)} to ${city}`.slice(
      0,
      120
    ),
  }));
  const text = [
    fillTrip(tripWords.options, { city, site }),
    ...picks.map((pick) =>
      `${String(pick.number)}. ${pick.title}, ${pick.price ?? ""}`.replace(
        /, $/u,
        ""
      )
    ),
    tripWords.optionsTail,
    moves,
  ]
    .filter(Boolean)
    .join("\n");
  return {
    text,
    offer: {
      source: "watch",
      action: "flight",
      label: `Other flights to ${city}`.slice(0, 60),
      line: text,
      picks,
      errandId: input.errandId,
      standsMs: 12 * hourMs,
    },
  };
}
