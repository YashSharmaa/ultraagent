/**
 * What an automation says, built in code from config's copy (decision AT5): its card's lines (when,
 * what it looks at, what it tells them, what still asks them first), each run's line in its history,
 * and the message a run that holds sends. Figures come from what code read, a site's words only
 * through `shownWords`, and their own words are said back as theirs. Pure.
 */
import { siteOf } from "../browser/domains";
import { shownWords } from "../monitors/check";
import { clockShown } from "../monitors/words";
import { priceText } from "../turn/disclosure";
import type { AutomationCopy } from "./copy";
import type { Found, Quiet } from "./condition";
import type {
  AutomationCondition,
  AutomationRead,
  AutomationTrigger,
  CommitStep,
  CountdownSpec,
  StandingSpec,
} from "./model";
import { leadText, timeLeftText } from "./timing";
import { weatherLine } from "./weather";

export function fill(
  template: string,
  values: Readonly<Record<string, string>>
) {
  return template.replaceAll(
    /\{\{(\w+)\}\}/gu,
    (_, key: string) => values[key] ?? ""
  );
}

/** As a card shows a price: real cents kept, ".00" dropped. */
export function moneyShown(minor: number, currency: string) {
  return priceText({ amountMinor: minor, currency }).replace(
    /[.,]00(?=\D*$)/u,
    ""
  );
}

function siteName(url: string) {
  try {
    return siteOf(new URL(url).hostname);
  } catch {
    return "the page";
  }
}

const dayNames = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
] as const;

/** "Fri 20 Nov", for a date with no time. */
export function dateShown(day: string) {
  const [year, month, date] = day.split("-").map(Number);
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "UTC",
    weekday: "short",
    day: "numeric",
    month: "short",
  })
    .format(Date.UTC(year ?? 1970, (month ?? 1) - 1, date ?? 1))
    .replace(",", "");
}

/** "Fri 20 Nov, 6:00 pm", where they are. */
export function momentShown(at: number, zone: string) {
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: zone }).format(at);
  const clock = new Intl.DateTimeFormat("en-GB", {
    timeZone: zone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(at);
  return `${dateShown(day)}, ${clockShown(clock)}`;
}

function listOf(words: readonly string[]) {
  if (words.length <= 1) return words.join("");
  return `${words.slice(0, -1).join(", ")} and ${words.at(-1) ?? ""}`;
}

/** When it runs, as its card says it: "every Friday at 6:00 pm", "when you leave work". */
export function whenText(trigger: AutomationTrigger, copy: AutomationCopy) {
  if (trigger.kind === "place") {
    const base = fill(trigger.on === "arrive" ? copy.onArrive : copy.onLeave, {
      place: trigger.place.name,
    });
    return trigger.fallbackAt === undefined
      ? base
      : `${base}${fill(copy.orFallback, { time: clockShown(trigger.fallbackAt) })}`;
  }
  const days = [...new Set(trigger.days)].toSorted((one, other) => one - other);
  const time = clockShown(trigger.at);
  if (days.length === 7) return fill(copy.everyDay, { time });
  if (days.length === 5 && [1, 2, 3, 4, 5].every((day) => days.includes(day))) {
    return fill(copy.weekdays, { time });
  }
  if (days.length === 2 && days.includes(0) && days.includes(6)) {
    return fill(copy.weekends, { time });
  }
  return fill(copy.onDays, {
    days: listOf(days.map((day) => dayNames[day] ?? "")),
    time,
  });
}

/** What it looks at, as its card says it. */
export function looksText(read: AutomationRead, copy: AutomationCopy) {
  switch (read.kind) {
    case "none":
      return copy.readNone;
    case "fare": {
      const dates =
        read.dates.kind === "next_weekend"
          ? read.dates.back
            ? copy.nextWeekend
            : copy.nextWeekendOneWay
          : read.dates.kind === "weekday"
            ? fill(copy.nextWeekdays, {
                count: String(read.dates.weeks),
                day: dayNames[read.dates.weekday] ?? "",
              })
            : fill(copy.onDates, {
                dates: listOf(read.dates.dates.map(dateShown)),
              });
      return fill(copy.readFare, { from: read.from, to: read.to, dates });
    }
    case "price":
      return fill(copy.readPrice, { site: siteName(read.url) });
    case "page":
      return read.watchFor === undefined
        ? fill(copy.readPage, { site: siteName(read.url) })
        : fill(copy.readPageFor, {
            site: siteName(read.url),
            phrase: shownWords(read.watchFor, 80) ?? "",
          });
    case "slot": {
      const parts = [
        read.date === undefined ? undefined : dateShown(read.date),
        read.party === undefined ? undefined : `for ${String(read.party)}`,
      ].filter((part) => part !== undefined);
      return fill(copy.readSlot, {
        site: siteName(read.url),
        for: parts.length === 0 ? "" : ` (${parts.join(", ")})`,
      });
    }
    case "code":
      return fill(copy.readCode, { recipe: read.name });
    default:
      return fill(copy.readWeather, { city: read.city });
  }
}

function conditionText(
  condition: AutomationCondition,
  read: AutomationRead,
  copy: AutomationCopy
) {
  const currency =
    read.kind === "fare"
      ? read.currency
      : read.kind === "price"
        ? read.currency
        : undefined;
  switch (condition.kind) {
    case "always":
      return copy.tellsAlways;
    case "under":
      return fill(copy.tellsUnder, {
        price: moneyShown(condition.minor, currency ?? "USD"),
      });
    case "drop":
      return fill(copy.tellsDrop, { percent: String(condition.percent) });
    case "moved":
      return fill(copy.tellsMoved, { percent: String(condition.percent) });
    case "new":
      return copy.tellsNew;
    case "appears":
      return fill(copy.tellsAppears, {
        phrase: shownWords(condition.phrase, 80) ?? "",
      });
    case "disappears":
      return fill(copy.tellsDisappears, {
        phrase: shownWords(condition.phrase, 80) ?? "",
      });
    case "rain":
      return copy.tellsRain;
    case "hotter":
      return fill(copy.tellsHotter, { celsius: String(condition.celsius) });
    case "above":
    case "below":
      return fill(
        condition.kind === "above" ? copy.tellsAbove : copy.tellsBelow,
        {
          figure:
            read.kind === "code"
              ? (read.figureLabel ?? read.figure ?? "it")
              : "it",
          value: String(condition.value),
        }
      );
    default:
      return fill(copy.tellsColder, { celsius: String(condition.celsius) });
  }
}

/** What it tells them, as its card says it: "if one is under ₹6,000, with the card". */
export function tellsText(spec: StandingSpec, copy: AutomationCopy) {
  const what = conditionText(spec.condition, spec.read, copy);
  if (spec.offer.say !== undefined) {
    return fill(copy.tellsSaying, { what, say: spec.offer.say });
  }
  return spec.read.kind === "fare" ||
    spec.read.kind === "price" ||
    spec.read.kind === "slot"
    ? fill(copy.tellsWithCard, { what })
    : what;
}

function stepText(step: CommitStep, copy: AutomationCopy) {
  switch (step.kind) {
    case "flight":
      return copy.stepFlight;
    case "checkout":
      return copy.stepCheckout;
    case "book":
      return copy.stepBook;
    default:
      return copy.stepCalendar;
  }
}

/** What still asks them first, in order: "taking the fare ..., then putting it on your calendar". */
export function asksText(commit: readonly CommitStep[], copy: AutomationCopy) {
  if (commit.length === 0) return copy.stepsNone;
  return commit.map((step) => stepText(step, copy)).join(", then ");
}

/** A countdown's alarms, as its card says them: "1 day, 30 min and 2 min". */
export function alarmsText(spec: CountdownSpec) {
  return listOf(spec.alarms.map(leadText));
}

/** A countdown's line of time left: "In 2 days 3 hours", or that it is open. */
export function countdownLeft(
  spec: CountdownSpec,
  now: number,
  copy: AutomationCopy
) {
  return spec.opensAt <= now
    ? copy.countdownOpen
    : fill(copy.countdownLeft, { left: timeLeftText(spec.opensAt - now) });
}

// A run -----------------------------------------------------------------------------------------

function whoOf(option: {
  readonly airline?: string | undefined;
  readonly stops?: string | undefined;
}) {
  const parts = [option.airline, option.stops].filter(
    (part): part is string => part !== undefined && part !== ""
  );
  return parts.length === 0 ? "" : ` (${parts.join(", ")})`;
}

/** What a run found, in a few words, for its line in the history. */
export function foundShort(found: Found, copy: AutomationCopy) {
  switch (found.kind) {
    case "none":
      return copy.runReminded;
    case "fare": {
      const first = found.options[0];
      return first === undefined
        ? copy.runQuiet
        : `${moneyShown(first.priceMinor, found.currency)}${whoOf(first)}`;
    }
    case "price":
      return moneyShown(found.nowMinor, found.currency);
    case "slot":
      return found.times.map(clockShown).join(", ");
    case "page":
      return found.how;
    case "code":
      return shownWords(found.line, 80) ?? copy.runQuiet;
    default:
      return weatherLine(found.reading);
  }
}

/** Why a run said nothing, for its line in the history. */
export function quietShort(quiet: Quiet, copy: AutomationCopy, fare: boolean) {
  switch (quiet.kind) {
    case "not_under":
      return fill(fare ? copy.runQuietFare : copy.runQuietPrice, {
        price: moneyShown(quiet.cheapestMinor, quiet.currency),
        below: moneyShown(quiet.belowMinor, quiet.currency),
      });
    case "no_change":
      return quiet.nowMinor === undefined || quiet.currency === undefined
        ? copy.runQuiet
        : fill(copy.runQuietSame, {
            price: moneyShown(quiet.nowMinor, quiet.currency),
          });
    case "weather":
      return weatherLine(quiet.reading) || copy.runQuiet;
    case "figure":
      return shownWords(quiet.line, 80) ?? copy.runQuiet;
    default:
      return copy.runQuiet;
  }
}

/** The site a read reads, as its "couldn't read" line names it. */
export function readSite(read: AutomationRead) {
  switch (read.kind) {
    case "fare":
      return "Google Flights";
    case "price":
    case "page":
    case "slot":
      return siteName(read.url);
    case "weather":
      return "the weather";
    case "code":
      return `your recipe “${read.name}”`;
    default:
      return "anything";
  }
}

/**
 * What a run that holds says, in lines: its head with what it found, its rows numbered as the
 * offer's picks, their own words where they gave some, and what a tap does where it offers one.
 */
export function foundText(input: {
  readonly label: string;
  readonly spec: StandingSpec;
  readonly found: Found;
  readonly copy: AutomationCopy;
  readonly offers: boolean;
}) {
  const { found, copy, spec } = input;
  const label = shownWords(input.label, 60) ?? input.label;
  const lines: string[] = [];
  switch (found.kind) {
    case "fare": {
      const first = found.options[0];
      if (first === undefined) break;
      const read = spec.read.kind === "fare" ? spec.read : undefined;
      lines.push(
        fill(copy.fareHead, {
          label,
          route:
            found.route ?? (read ? `${read.from} to ${read.to}` : "the route"),
          date: dateShown(first.date),
          back:
            first.returnOn === undefined
              ? ""
              : fill(copy.fareBack, { date: dateShown(first.returnOn) }),
        })
      );
      if (found.options.length > 1) {
        for (const [index, option] of found.options.entries()) {
          lines.push(
            fill(copy.fareRow, {
              n: String(index + 1),
              price: `${moneyShown(option.priceMinor, found.currency)}, ${dateShown(option.date)}`,
              who: whoOf(option),
            })
          );
        }
      } else {
        lines.push(
          fill(copy.fareCheapest, {
            price: moneyShown(first.priceMinor, found.currency),
            who: whoOf(first),
          })
        );
      }
      if (found.belowMinor !== undefined) {
        lines.push(
          fill(copy.fareUnder, {
            below: moneyShown(found.belowMinor, found.currency),
          })
        );
      }
      if (input.offers) lines.push(copy.fareOffer);
      break;
    }
    case "price": {
      lines.push(
        fill(copy.priceNow, {
          label,
          item: found.name ?? "It",
          price: moneyShown(found.nowMinor, found.currency),
          was:
            found.wasMinor === undefined || found.wasMinor === found.nowMinor
              ? ""
              : fill(copy.priceWas, {
                  was: moneyShown(found.wasMinor, found.currency),
                }),
        })
      );
      if (input.offers) lines.push(copy.priceOffer);
      break;
    }
    case "slot": {
      const read = spec.read.kind === "slot" ? spec.read : undefined;
      const parts = [
        read?.date === undefined ? undefined : dateShown(read.date),
        read?.party === undefined ? undefined : `for ${String(read.party)}`,
      ].filter((part) => part !== undefined);
      lines.push(
        fill(copy.slotNow, {
          label,
          times: listOf(found.times.map(clockShown)),
          site: read ? siteName(read.url) : "the page",
          for: parts.length === 0 ? "" : ` (${parts.join(", ")})`,
        })
      );
      if (input.offers) lines.push(copy.slotOffer);
      break;
    }
    case "page": {
      const site =
        spec.read.kind === "page" ? siteName(spec.read.url) : "the page";
      const what =
        found.how === "appears"
          ? fill(copy.pageAppears, { phrase: found.phrase ?? "", site })
          : found.how === "disappears"
            ? fill(copy.pageDisappears, { phrase: found.phrase ?? "", site })
            : fill(copy.pageChanged, { site });
      lines.push(fill(copy.pageNow, { label, what }));
      break;
    }
    case "weather":
      lines.push(
        fill(copy.weatherNow, { label, weather: weatherLine(found.reading) })
      );
      break;
    case "code":
      lines.push(
        found.line === ""
          ? fill(copy.codeMade, { label })
          : fill(copy.codeNow, { label, line: found.line })
      );
      break;
    case "none":
      break;
  }
  if (spec.offer.say !== undefined) {
    lines.push(fill(copy.sayLine, { say: spec.offer.say }));
  }
  const said = lines.join("\n");
  // The only link a run shows is the address they gave, on its own line.
  const url =
    spec.read.kind === "price" ||
    spec.read.kind === "page" ||
    spec.read.kind === "slot"
      ? spec.read.url
      : undefined;
  return url === undefined || input.offers ? said : `${said}\n${url}`;
}

/** What a place trigger that went says: arriving, leaving, or the time standing in. */
export function placeText(input: {
  readonly how: "arrive" | "leave" | "fallback";
  readonly place: string;
  readonly say: string;
  readonly fallbackAt?: string | undefined;
  readonly copy: AutomationCopy;
}) {
  const { copy } = input;
  const template =
    input.how === "arrive"
      ? copy.placeArrived
      : input.how === "leave"
        ? copy.placeLeft
        : copy.placeFallback;
  return fill(template, {
    place: input.place,
    say: input.say,
    time:
      input.fallbackAt === undefined ? "time" : clockShown(input.fallbackAt),
  });
}
