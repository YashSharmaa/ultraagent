/**
 * Every word the trip copilot says, in the wave 3d voice: sentence case, short, warm, and nothing a
 * model wrote (decisions TR1 to TR9). A value from a ticket, a page or a receipt reaches a line only
 * as a flight, an airport, a time, a gate or a short name that code read and checked. Every status
 * line cites the site and the time it was read. Pure.
 */
import { airportWords, cityOf } from "./airports";
import type { StatusNews } from "./judge";
import { flightOf, tripLimits } from "./model";
import type { LegStatus, TripLeg } from "./model";

export const tripWords = {
  made: "{{title}} is pinned at the top: {{legs}}. I'll send check-in when it opens and watch the flight on the day.",
  madeAgain: "That's {{title}}, already pinned at the top.",
  unread:
    "I couldn't read a flight off that. Forward the e-ticket itself, or send its PDF, and I'll pin the trip.",
  past: "{{title}} has already flown, so there's nothing to look after.",
  fileNotKept:
    "I can't read that file's ticket here. Forward the e-ticket's words instead and I'll pin the trip.",
  nothingToRead:
    "I don't see a ticket here. Forward the e-ticket or the booking mail, or send its PDF, and I'll pin the trip.",
  offered:
    "I saw {{title}} in your mail: {{legs}}. Want me to look after it? I'll pin it, send check-in when it opens and watch the flight on the day.",
  offerYes: "Yes, look after it",
  offerNo: "No thanks",
  offerTaken:
    "{{title}} is pinned at the top. I'll send check-in when it opens and watch the flight on the day.",
  offerDeclined: "Okay, I'll leave {{title}} alone.",
  checkIn:
    "Check-in for {{flight}} to {{city}} is open: it leaves {{when}}{{terminal}}.{{reference}}",
  checkInButton: "Check in on {{site}}",
  /** What an errand about this trip settled (er-r56), repeated on its day under the check-in line. */
  errandAnswer: "From your email: {{said}}",
  askFaster:
    "{{flight}} to {{city}} leaves at {{time}} today. Want me to check its status every 15 minutes until it leaves? Hourly is the default, since a site can flag fast checks.",
  fasterButton: "Every 15 min",
  hourlyButton: "Hourly is fine",
  fasterSet: "I'll check {{flight}} every 15 minutes until it leaves.",
  hourlySet: "I'll check {{flight}} every hour until it leaves.",
  askPage:
    "{{flight}} to {{city}} leaves at {{time}} today. I can't read {{airline}}'s status page by myself yet: send me its link and I'll watch it until it leaves.",
  pageSet: "I'll watch {{flight}} on {{site}} until it leaves.",
  watchStopped:
    "I couldn't read {{flight}}'s status page for a while, so I've stopped watching it. The trip is still pinned.",
  cited: "per {{site}} at {{time}}",
  delayed:
    "{{flight}} to {{city}} is delayed {{delay}}: it now leaves at {{time}} (was {{was}}), {{cited}}.",
  delayedNoTime: "{{flight}} to {{city}} is delayed {{delay}}, {{cited}}.",
  cancelled: "{{flight}} to {{city}} is cancelled, {{cited}}.",
  diverted: "{{flight}} to {{city}} has been diverted, {{cited}}.",
  backOnTime: "{{flight}} to {{city}} is on time again, {{cited}}.",
  gate: "{{flight}} now leaves from gate {{gate}} (was {{was}}), {{cited}}.",
  connection: "Your {{city}} connection ({{next}} at {{time}}) is at risk.",
  connectionGone:
    "Your {{city}} connection ({{next}} at {{time}}) leaves before this one lands now.",
  options: "Other flights to {{city}} today, from {{site}}:",
  optionsTail:
    "Tap one and I'll take it as far as the step before payment. Nothing is booked or paid without you.",
  noOptions: "I couldn't read other flights to {{city}} just now.",
  airlineMoves: "{{airline}} can move you to a later flight: {{site}}.",
  leaveBy:
    "Leave by about {{time}} for {{flight}} at {{departs}}: you're about {{distance}} from {{airport}} as the crow flies, and traffic isn't counted.",
  leaveByLate:
    "To be at {{airport}} on time for {{flight}} at {{departs}}, you'd have left by about {{time}}: you're about {{distance}} away as the crow flies.",
  leaveByNoPoint:
    "Share your live location and I'll work out when to leave for {{flight}}.",
  leaveByFar:
    "You're more than 150 km from {{airport}}, so I can't give a time to leave for {{flight}}.",
  noTripToday: "You have no flight today that I'm looking after.",
  ended: "{{title}} is over, so I've unpinned it.",
  endedWithExpenses:
    "{{title}} is over, so I've unpinned it. Your {{count}} came to {{totals}}. Want them as a workbook?",
  workbookButton: "Make the workbook",
  expenseAdded:
    "Added to {{title}}'s expenses: {{line}}. {{count}} so far{{totals}}.",
  expenseUndoButton: "Not for the trip",
  expenseRemoved: "Taken off {{title}}'s expenses.",
  expensesNone:
    "{{title}} has no receipts yet. Send me a photo of one while you travel and I'll add it.",
  expensesShown: "{{title}}: {{count}}{{totals}}.",
  workbookStarted:
    "Making {{title}}'s expenses workbook from {{count}}. It comes here when it's done.",
  workbookNoCode:
    "I can't make the workbook here right now, but every receipt is kept with the trip.",
  workbookNoBudget:
    "Today's budget for work is used up, so the workbook waits for tomorrow. Every receipt is kept with the trip.",
  stopped: "Stopped {{title}} and unpinned it.",
  paused: "Paused {{title}}: nothing is checked or said until you resume it.",
  resumed: "{{title}} is back on.",
  groupAsk:
    "Pin {{title}} in {{group}}? Everyone there sees the flights and times, never your booking reference.",
  groupShared: "Pinned {{title}} in {{group}}.",
  groupPaused:
    "{{group}} is paused for you (you left it, or I was taken out), so nothing goes there.",
  groupNotPosted: "I couldn't post {{title}} in {{group}} just now.",
  groupNone: "I'm not in any group of yours yet. Add me to the group first.",
  groupWhich: "Which group? I'm in {{groups}}.",
  groupCalled: "That group is called {{group}}. Ask again with that name.",
  retimed: "{{title}}: your flight now leaves {{time}}, not {{was}}.",
  groupNotPinned:
    "Posted {{title}} in {{group}}. I can't pin there until someone makes me an admin who can pin messages.",
  groupHeld:
    "Trip details are hidden here while the group changed. {{owner}} can put them back.",
  groupHeldAsk:
    "Someone new joined {{group}}, so I took {{title}}'s flights off the itinerary there. Put them back?",
  groupShowButton: "Put it back",
  groupHideButton: "Keep it off",
  groupShown: "{{title}}'s flights are back in {{group}}.",
  groupKeptOff: "Okay, {{title}}'s flights stay off {{group}}.",
  gone: "That trip isn't one I'm looking after any more.",
} as const;

export function fillTrip(
  template: string,
  values: Readonly<Record<string, string | undefined>>
) {
  return template.replaceAll(
    /\{\{(\w+)\}\}/gu,
    (_, key: string) => values[key] ?? ""
  );
}

const monthsShort = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;
const weekdaysShort = [
  "Sun",
  "Mon",
  "Tue",
  "Wed",
  "Thu",
  "Fri",
  "Sat",
] as const;

/** "9:15 am", from "09:15". */
export function clockWords(clock: string) {
  const [hours = "0", minutes = "00"] = clock.split(":");
  const hour = Number(hours);
  const shown = hour % 12 === 0 ? 12 : hour % 12;
  return `${String(shown)}:${minutes} ${hour < 12 ? "am" : "pm"}`;
}

/** "Thu 12 Nov", from "2026-11-12". */
export function dayWords(day: string) {
  const at = Date.parse(`${day}T00:00:00Z`);
  if (Number.isNaN(at)) return day;
  const date = new Date(at);
  return `${weekdaysShort[date.getUTCDay()] ?? ""} ${String(date.getUTCDate())} ${monthsShort[date.getUTCMonth()] ?? ""}`;
}

/**
 * A day's parts as `dayWords` says them, its weekday, date and month by UTC, for a seed's slots
 * (registry batch 7b, decision PRG239): "Thu", 12 and "Nov".
 */
export function dayPartsOf(at: Date) {
  return {
    day: weekdaysShort[at.getUTCDay()] ?? "",
    date: at.getUTCDate(),
    month: monthsShort[at.getUTCMonth()] ?? "",
  };
}

/** "Thu 12 Nov, 9:15 am", from a leg's wall time. */
export function wallWords(wall: string) {
  return `${dayWords(wall.slice(0, 10))}, ${clockWords(wall.slice(11, 16))}`;
}

/** "40 min", "2h 10m", "3h". */
function delayWords(minutes: number) {
  if (minutes < 60) return `${String(minutes)} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0
    ? `${String(hours)}h`
    : `${String(hours)}h ${String(rest)}m`;
}

/** A moment on a clock: "8:02 am". */
export function instantClock(at: number, zone: string) {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: zone,
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  })
    .format(at)
    .replace(/ |\s/gu, " ")
    .toLowerCase();
}

/** "QF401 Thu 12 Nov 9:15 am, Sydney to Melbourne": a leg in a line. */
function legLine(leg: TripLeg) {
  return `${flightOf(leg)} ${wallWords(leg.departs).replace(",", "")}, ${cityOf(leg.from)} to ${cityOf(leg.to)}`;
}

/**
 * A leg as a list of their trips gives it, with all the ticket said: "BA1386 Thu 12 Nov 10:15 am,
 * London (LHR) to Manchester (MAN), from T5, landing 11:20 am". The live "what time is my flight
 * out?" had the time and not the terminal or the landing (XJ10).
 */
export function legListed(leg: TripLeg) {
  const terminal = leg.terminal === undefined ? "" : `, from ${leg.terminal}`;
  const lands =
    leg.arrives === undefined
      ? ""
      : `, landing ${
          leg.arrives.slice(0, 10) === leg.departs.slice(0, 10)
            ? clockWords(leg.arrives.slice(11, 16))
            : wallWords(leg.arrives)
        }`;
  return `${flightOf(leg)} ${dayWords(leg.departs.slice(0, 10))} ${clockWords(leg.departs.slice(11, 16))}, ${airportWords(leg.from)} to ${airportWords(leg.to)}${terminal}${lands}`;
}

/** The legs, for the line that says a trip was made: at most three, then how many more. */
export function legsLine(legs: readonly TripLeg[]) {
  const shown = legs.slice(0, 3).map(legLine);
  const more = legs.length - shown.length;
  return more > 0
    ? `${shown.join("; ")} and ${String(more)} more`
    : shown.join("; ");
}

/** The citation every status line ends with. */
function citedOf(status: Pick<LegStatus, "site" | "readAt">, zone: string) {
  return fillTrip(tripWords.cited, {
    site: status.site,
    time: instantClock(status.readAt, zone),
  });
}

/** What a status read's news says, in one message's lines (TR5, TR6). */
export function newsLines(input: {
  readonly legs: readonly TripLeg[];
  readonly index: number;
  readonly news: readonly StatusNews[];
  readonly status: LegStatus;
  /** The clock it is read on: the airport it leaves from. */
  readonly zone: string;
}) {
  const leg = input.legs[input.index];
  if (!leg) return [];
  const flight = flightOf(leg);
  const city = cityOf(leg.to);
  const cited = citedOf(input.status, input.zone);
  return input.news
    .map((item) => {
      switch (item.kind) {
        case "cancelled":
          return fillTrip(tripWords.cancelled, { flight, city, cited });
        case "diverted":
          return fillTrip(tripWords.diverted, { flight, city, cited });
        case "delayed":
          return item.departs === undefined
            ? fillTrip(tripWords.delayedNoTime, {
                flight,
                city,
                delay: delayWords(item.delayMinutes),
                cited,
              })
            : fillTrip(tripWords.delayed, {
                flight,
                city,
                delay: delayWords(item.delayMinutes),
                time: clockWords(item.departs),
                was: clockWords(leg.departs.slice(11, 16)),
                cited,
              });
        case "back_on_time":
          return fillTrip(tripWords.backOnTime, { flight, city, cited });
        case "gate":
          return fillTrip(tripWords.gate, {
            flight,
            gate: item.gate,
            was: item.was ?? "",
            cited,
          });
        case "connection": {
          const next = input.legs[item.next];
          if (!next) return "";
          return fillTrip(
            item.minutes < 0 ? tripWords.connectionGone : tripWords.connection,
            {
              city: cityOf(next.to),
              next: flightOf(next),
              time: clockWords(next.departs.slice(11, 16)),
            }
          );
        }
        default:
          return "";
      }
    })
    .filter((line) => line !== "");
}

/** A leg's status, as the itinerary shows it under the leg. */
export function statusShort(status: LegStatus, zone: string) {
  const cited = `${status.site}, ${instantClock(status.readAt, zone)}`;
  const gate = status.gate === undefined ? "" : `, gate ${status.gate}`;
  switch (status.state) {
    case "cancelled":
      return `Cancelled (${cited})`;
    case "diverted":
      return `Diverted (${cited})`;
    case "landed":
      return `Landed (${cited})`;
    case "departed":
      return `Departed${status.departs ? ` ${clockWords(status.departs)}` : ""} (${cited})`;
    case "boarding":
      return `Boarding${gate} (${cited})`;
    case "delayed":
      return `Delayed${status.delayMinutes ? ` ${delayWords(status.delayMinutes)}` : ""}${status.departs ? `, leaves ${clockWords(status.departs)}` : ""}${gate} (${cited})`;
    default:
      return `On time${gate} (${cited})`;
  }
}

/** One other flight on the card, as a line: "9:40 am Virgin Australia, nonstop, A$189". */
export function optionLine(option: {
  readonly departs?: string | undefined;
  readonly airline?: string | undefined;
  readonly stops?: string | undefined;
  readonly price: string;
}) {
  return [option.departs, option.airline, option.stops, option.price]
    .filter((part) => part !== undefined && part !== "")
    .join(", ");
}

/** "3 receipts", "1 receipt". */
export function receiptsWords(count: number) {
  return `${String(count)} receipt${count === 1 ? "" : "s"}`;
}

/** Whether a trip has room for one more open, as words for a refusal. */
export const tooManyTrips = `You have ${String(tripLimits.open)} trips open already. Stop one and I'll take this on.`;
