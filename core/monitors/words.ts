/**
 * What a monitor says, built in code from config's copy: the alert, the line that says it has
 * stopped, the list of what is being watched, and the two chat commands that need no model
 * ("my monitors", "stop all monitors"). Whole messages in English, as a stop is (decision T2):
 * anything worded another way reaches a model, which has the same tools. Decision MN8.
 */
import { moneyCurrencySchema } from "../money/model";
import { protectionAlert } from "../money/protect";
import { readsAsPromotion } from "../proactive/words";
import { priceText } from "../turn/disclosure";
import { shownWords } from "./check";
import type { ErrandHit, MonitorHit } from "./check";
import { referenceShown } from "./errand";
import { monitorLimits } from "./model";
import type { MonitorCopy, MonitorTarget } from "./model";

export function fill(
  template: string,
  values: Readonly<Record<string, string>>
) {
  return template.replaceAll(
    /\{\{(\w+)\}\}/gu,
    (_, key: string) => values[key] ?? ""
  );
}

function money(minor: number, currency: string | undefined) {
  return priceText({ amountMinor: minor, currency: currency ?? "USD" });
}

/** A time as they would read it, in their zone, or the date of an all-day event. */
export function timeShown(at: string, zone: string, now: number) {
  if (/^\d{4}-\d{2}-\d{2}$/u.test(at)) {
    const [year, month, day] = at.split("-").map(Number);
    return new Intl.DateTimeFormat("en-US", {
      timeZone: "UTC",
      weekday: "short",
      month: "short",
      day: "numeric",
    }).format(Date.UTC(year ?? 1970, (month ?? 1) - 1, day ?? 1));
  }
  const instant = Date.parse(at);
  if (Number.isNaN(instant)) return at;
  const dayOf = (value: number) =>
    new Intl.DateTimeFormat("en-CA", { timeZone: zone }).format(value);
  const clock = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    hour: "numeric",
    minute: "2-digit",
  }).format(instant);
  if (dayOf(instant) === dayOf(now)) return `${clock} today`;
  if (dayOf(instant) === dayOf(now + 24 * 60 * 60_000)) {
    return `${clock} tomorrow`;
  }
  const date = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    weekday: "short",
    month: "short",
    day: "numeric",
  }).format(instant);
  return `${clock} ${date}`;
}

/** The site a page is on, as a person says it. */
export function siteOf(url: string) {
  try {
    return new URL(url).hostname.replace(/^www\./u, "");
  } catch {
    return "that page";
  }
}

/**
 * A product's name as the page gave it, unless it reads as an ad, in which case "It": an alert
 * they asked for is not a vehicle for a store's "limited time offer" (and would be dropped as one).
 */
function nameOf(name: string | undefined, fallback: string) {
  if (name === undefined || readsAsPromotion(name, "report")) return fallback;
  return name;
}

/** A date as they would read it, with today and tomorrow said so. */
function dueShown(due: string, copy: MonitorCopy, zone: string, now: number) {
  const date = timeShown(due, zone, now);
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: zone }).format(
    now
  );
  if (due <= today) return copy.filedDueToday;
  const tomorrow = new Date(Date.parse(`${today}T00:00:00Z`) + 86_400_000)
    .toISOString()
    .slice(0, 10);
  return fill(due === tomorrow ? copy.filedDueTomorrow : copy.filedDueOn, {
    date,
  });
}

/** A filed trip that changed, or a filed bill that is due (decision AM14). */
function filedText(
  hit: Extract<MonitorHit, { kind: "filed" }>,
  copy: MonitorCopy,
  zone: string,
  now: number
) {
  if (hit.how === "due") {
    return fill(copy.filedBillDue, {
      item: hit.amount ? `${hit.item} (${hit.amount})` : hit.item,
      when: dueShown(hit.due ?? "", copy, zone, now),
    });
  }
  if (hit.how === "check_in") {
    return fill(copy.filedCheckIn, {
      item: hit.item,
      when: hit.due === undefined ? "" : `, ${timeShown(hit.due, zone, now)}`,
    });
  }
  if (hit.how === "arrives") {
    return fill(copy.filedArrives, { item: hit.item });
  }
  if (hit.how === "cancel_by") {
    return fill(copy.filedCancelBy, {
      item: hit.item,
      when: dueShown(hit.due ?? "", copy, zone, now),
    });
  }
  const what = {
    date: copy.filedWhatDate,
    endDate: copy.filedWhatEnd,
    from: copy.filedWhatFrom,
    to: copy.filedWhatTo,
  };
  const shown = (field: string, value: string | undefined) =>
    value === undefined
      ? ""
      : field === "date" || field === "endDate"
        ? timeShown(value, zone, now)
        : (shownWords(value, 60) ?? "");
  const changes = (hit.changes ?? []).map((change) =>
    fill(copy.filedChange, {
      what: what[change.field],
      now: shown(change.field, change.now),
      was: shown(change.field, change.was),
    })
  );
  return fill(copy.filedChanged, {
    item: hit.item,
    changes: changes.join("; "),
  });
}

/** A date as an alert says it: "Fri, Dec 4". */
function dateShown(date: string) {
  // A bare date is shown as a date, wherever and whenever it is read.
  return timeShown(date, "UTC", 0);
}

/** A time of day as a person reads it: "8:00 pm". */
export function clockShown(clock: string) {
  const [hours = "0", minutes = "0"] = clock.split(":");
  const hour = Number(hours);
  const half = hour >= 12 ? "pm" : "am";
  const twelve = hour % 12 === 0 ? 12 : hour % 12;
  return `${String(twelve)}:${minutes} ${half}`;
}

/** Times in a line: "8:00 pm", "7:30 pm and 8:00 pm", "6:30 pm, 7:00 pm and 8:00 pm". */
function timesShown(times: readonly string[]) {
  const shown = times.map(clockShown);
  if (shown.length <= 1) return shown.join("");
  return `${shown.slice(0, -1).join(", ")} and ${shown.at(-1) ?? ""}`;
}

/** Who has not replied, about what, and since the day their mail went, where they are. */
function chaseHeadOf(
  hit: Extract<MonitorHit, { kind: "chase" }>,
  copy: MonitorCopy,
  zone: string
) {
  const about = hit.about ? fill(copy.chaseAbout, { about: hit.about }) : "";
  if (hit.sentAt === undefined) {
    return fill(copy.chaseHeadNoDate, { who: hit.from, about });
  }
  const since = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    weekday: "short",
    month: "short",
    day: "numeric",
  }).format(hit.sentAt);
  return fill(copy.chaseHead, { who: hit.from, about, since });
}

/** A fare that went under their line, or down 5% or more (WT2). */
function fareText(
  hit: Extract<MonitorHit, { kind: "fare" }>,
  copy: MonitorCopy
) {
  const who =
    hit.airline !== undefined && hit.stops !== undefined
      ? fill(copy.fareWho, { airline: hit.airline, stops: hit.stops })
      : "";
  return fill(hit.how === "under" ? copy.fareUnder : copy.fareDrop, {
    route: hit.route,
    date: dateShown(hit.date),
    price: money(hit.nowMinor, hit.currency),
    was: money(hit.wasMinor, hit.currency),
    below: money(hit.belowMinor ?? hit.wasMinor, hit.currency),
    who,
  });
}

/** Times that opened on a booking page (WT3). */
function slotText(
  hit: Extract<MonitorHit, { kind: "slot" }>,
  target: MonitorTarget,
  copy: MonitorCopy
) {
  const site = target.kind === "slot" ? siteOf(target.url) : "the page";
  const what = [
    target.kind === "slot" && target.date !== undefined
      ? dateShown(target.date)
      : undefined,
    target.kind === "slot" && target.party !== undefined
      ? fill(copy.slotParty, { count: String(target.party) })
      : undefined,
  ].filter((part) => part !== undefined);
  return fill(copy.slotOpen, {
    times: timesShown(hit.times),
    site,
    for: what.length === 0 ? "" : fill(copy.slotFor, { what: what.join(", ") }),
  });
}

/** A reference as a line says it: " (ref 4821)", or " (ref ending 4821)" for a long one. */
export function refShown(ref: string | undefined, copy: MonitorCopy) {
  if (ref === undefined) return "";
  const shown = referenceShown(ref);
  return fill(shown.ending ? copy.errandRefEnding : copy.errandRef, {
    ref: shown.ref,
  });
}

/**
 * An errand reply's line, by its kind, from typed fields only (ae-r1, AE6; core-build, AE125):
 * who (their own name or domain, cleaned), the kind, a code-checked reference, a promise on their
 * clock, and an answer's gist of 120 characters or fewer, already cleaned. One reply, one line.
 */
function errandLine(input: {
  readonly errand: ErrandHit;
  readonly who: string;
  readonly subject: string | undefined;
  readonly copy: MonitorCopy;
  readonly zone: string;
  readonly now: number;
}) {
  const { errand, who, copy } = input;
  const gist = errand.gist;
  const subject = input.subject ?? "";
  const ref = refShown(errand.ref, copy);
  const due =
    errand.dueAt === undefined
      ? undefined
      : timeShown(new Date(errand.dueAt).toISOString(), input.zone, input.now);
  // Never theirs (er-r4, EC3): nothing of what it says is relayed, only that it asks and whence.
  if (errand.claimed !== undefined) {
    return fill(copy.errandClaimed, { who, domain: errand.claimed.domain });
  }
  if (errand.someoneElse === true) {
    return gist === undefined
      ? fill(copy.errandSomeoneElseNoGist, { who, subject })
      : fill(copy.errandSomeoneElse, { who, gist });
  }
  switch (errand.how) {
    case "acknowledged":
    case "away":
      // No follow-up is promised here (er-nofu, EM1): whether a chaser can go is not known yet.
      return due === undefined
        ? fill(copy.errandAckNoDue, { who, ref })
        : fill(copy.errandAck, { who, ref, due });
    case "bounce":
      return fill(copy.errandBounce, { who });
    case "partial":
      return gist === undefined
        ? fill(copy.errandAnswerNoGist, { who, subject })
        : fill(copy.errandPartial, { who, gist });
    case "needs_you":
      return gist === undefined
        ? fill(copy.errandAnswerNoGist, { who, subject })
        : fill(copy.errandNeedsYou, { who, gist });
    case "declined":
      return gist === undefined
        ? fill(copy.errandAnswerNoGist, { who, subject })
        : fill(copy.errandDeclined, { who, gist });
    case "answer":
      break;
  }
  return gist === undefined
    ? fill(copy.errandAnswerNoGist, { who, subject })
    : fill(copy.errandAnswer, { who, gist });
}

/**
 * A subject watch's first line (R7-12), in fixed words: who sent it where their mail names them,
 * and its subject, or how many came and the latest's subject.
 */
function subjectMailLine(
  hit: Extract<MonitorHit, { kind: "reply" }>,
  copy: MonitorCopy
) {
  const subject = hit.subject ?? hit.words ?? "";
  if (hit.count > 1) {
    return fill(copy.subjectMailMore, {
      count: String(hit.count),
      words: hit.words ?? "",
      subject,
    });
  }
  return hit.from === ""
    ? fill(copy.subjectMailNoName, { subject })
    : fill(copy.subjectMail, { from: hit.from, subject });
}

/** A reply watch's first line, in fixed words: who replied, and the subject or how many came. */
function replyLine(
  hit: Extract<MonitorHit, { kind: "reply" }>,
  copy: MonitorCopy
) {
  const template =
    hit.count > 1
      ? copy.replyMore
      : hit.subject === undefined
        ? copy.replyNoSubject
        : copy.reply;
  return fill(template, {
    from: hit.from,
    subject: hit.subject ?? "",
    count: String(hit.count),
  });
}

/** A thing they asked to have read out, in their words as an alert may quote them. */
const fieldNamed = (field: string) => shownWords(field, 40) ?? field;

/**
 * What a reply watch read out of its mail (R7-13): a line for each thing the mail says word for
 * word, under their own name for it, and one line naming every thing it does not, or could not be
 * read for. Never a value of a model's own.
 */
function pulledLines(
  pulled: NonNullable<Extract<MonitorHit, { kind: "reply" }>["pulled"]>,
  copy: MonitorCopy
) {
  const found = pulled.flatMap(({ field, value }) => {
    if (value === undefined) return [];
    const name = fieldNamed(field);
    return [
      fill(copy.pulledValue, {
        field: `${name.slice(0, 1).toUpperCase()}${name.slice(1)}`,
        value,
      }),
    ];
  });
  const missing = pulled
    .filter(({ value, unchecked }) => value === undefined && unchecked !== true)
    .map(({ field }) => fieldNamed(field));
  // A mail that could not be checked in time was never read for them, so it is said so (TKC13).
  const unchecked = pulled
    .filter(({ value, unchecked: was }) => value === undefined && was === true)
    .map(({ field }) => fieldNamed(field));
  return [
    ...found,
    ...(missing.length === 0
      ? []
      : [fill(copy.pulledMissing, { fields: missing.join(", ") })]),
    ...(unchecked.length === 0
      ? []
      : [fill(copy.pulledUnchecked, { fields: unchecked.join(", ") })]),
  ];
}

/**
 * The alert. The link is the address they gave, never one a page or a mail supplied, on its own
 * line. An offer to act is a question and nothing more (MN3).
 */
export function alertText(input: {
  readonly hit: MonitorHit;
  readonly target: MonitorTarget;
  readonly copy: MonitorCopy;
  readonly zone: string;
  readonly now: number;
  readonly offer: "none" | "buy" | "book";
  readonly ends: boolean;
}) {
  const { hit, target, copy } = input;
  const lines: string[] = [];
  /** A reply watch's read-out says its own stop, on a line of its own (R7-13). */
  let doneSaid = false;
  switch (hit.kind) {
    case "price": {
      const name = nameOf(
        hit.name,
        target.kind === "price" ? siteOf(target.url) : "It"
      );
      const price = money(hit.nowMinor, hit.currency);
      const template =
        hit.how === "restock"
          ? copy.restock
          : hit.how === "under"
            ? copy.priceUnder
            : copy.priceDrop;
      // A purchase's price protection says what it dropped inside its window, and how to claim.
      const protect = target.kind === "price" ? target.protect : undefined;
      lines.push(
        protect !== undefined &&
          hit.how === "under" &&
          isMoneyCurrency(hit.currency)
          ? protectionAlert({
              item: name,
              site: siteOf(target.kind === "price" ? target.url : ""),
              paidMinor: protect.paidMinor,
              nowMinor: hit.nowMinor,
              currency: hit.currency,
              until: protect.until,
            })
          : fill(template, {
              item: name,
              price,
              was: money(hit.wasMinor, hit.currency),
              below: money(hit.belowMinor ?? hit.wasMinor, hit.currency),
            })
      );
      if (input.offer === "buy") lines.push(copy.offerBuy);
      if (input.offer === "book") lines.push(copy.offerBook);
      break;
    }
    case "reply": {
      if (hit.errand !== undefined) {
        lines.push(
          errandLine({
            errand: hit.errand,
            who: hit.from,
            subject: hit.subject,
            copy,
            zone: input.zone,
            now: input.now,
          })
        );
        // What the notify gate kept quiet since the last message rides as one line (EC2).
        if (hit.errand.rider !== undefined) lines.push(hit.errand.rider);
        break;
      }
      const head =
        hit.words === undefined
          ? replyLine(hit, copy)
          : subjectMailLine(hit, copy);
      if (hit.pulled === undefined) {
        lines.push(head, copy.replyOffer);
        break;
      }
      // Each thing read out on a line of its own, and that it stopped after them (R7-13), on a
      // subject watch's mail or a reply from the one they named (round 7's cold check).
      lines.push(
        [
          head,
          ...pulledLines(hit.pulled, copy),
          ...(input.ends ? [copy.doneNote] : []),
        ].join("\n")
      );
      doneSaid = true;
      break;
    }
    case "calendar": {
      const template =
        hit.how === "moved"
          ? copy.calendarMoved
          : hit.how === "place"
            ? copy.calendarPlace
            : copy.calendarGone;
      lines.push(
        fill(template, {
          summary: hit.summary,
          was: timeShown(hit.wasStart, input.zone, input.now),
          now:
            hit.nowStart === undefined
              ? ""
              : timeShown(hit.nowStart, input.zone, input.now),
          location: hit.location ?? "",
        })
      );
      break;
    }
    case "filed": {
      lines.push(filedText(hit, copy, input.zone, input.now));
      break;
    }
    case "fare": {
      lines.push(fareText(hit, copy));
      if (input.offer !== "none") lines.push(copy.fareOffer);
      break;
    }
    case "slot": {
      lines.push(slotText(hit, target, copy));
      if (input.offer !== "none") lines.push(copy.slotOffer);
      break;
    }
    case "chase": {
      // A chaser's own message is `chaseText`'s; the alert path names it in a line.
      lines.push(chaseHeadOf(hit, copy, input.zone));
      break;
    }
    case "place": {
      // Their own words, said back at the moment they asked for (AT9).
      if (target.kind !== "place") break;
      const template =
        hit.how === "arrive"
          ? copy.placeArrived
          : hit.how === "leave"
            ? copy.placeLeft
            : copy.placeFallback;
      lines.push(
        fill(template, {
          place: target.place.name,
          say: target.say,
          time:
            target.fallbackAt === undefined
              ? ""
              : clockShown(target.fallbackAt),
        })
      );
      break;
    }
    case "page": {
      const site = target.kind === "page" ? siteOf(target.url) : "the page";
      // A change that held says what the line said before and what it says now (XH4); a line
      // only gone says so; one only added is quoted.
      const template =
        hit.how === "appears"
          ? copy.pageAppears
          : hit.how === "disappears"
            ? copy.pageDisappears
            : hit.before !== undefined && hit.after !== undefined
              ? copy.pageChangedFrom
              : hit.before !== undefined
                ? copy.pageDisappears
                : hit.line === undefined
                  ? copy.pageChanged
                  : copy.pageChangedLine;
      lines.push(
        fill(template, {
          site,
          phrase: hit.phrase ?? hit.before ?? "",
          line: hit.line ?? "",
          before: hit.before ?? "",
          after: hit.after ?? "",
        })
      );
      if (hit.how === "changed" && (hit.more ?? 0) > 0) {
        lines.push(fill(copy.pageMoreChanges, { count: String(hit.more) }));
      }
      break;
    }
  }
  // A place reminder is said once and is done, which needs no line of its own.
  if (input.ends && hit.kind !== "place" && !doneSaid) {
    lines.push(copy.doneNote);
  }
  const said = lines.join(" ");
  if (
    target.kind === "price" ||
    target.kind === "page" ||
    target.kind === "slot"
  ) {
    return `${said}\n${target.url}`;
  }
  return said;
}

/**
 * A chaser, ready to go (WT6): who has not replied and since when, then the draft as it would go,
 * with the address it goes to named, so [Send] is a yes to exactly what it shows. With no draft,
 * the line asks whether they want one.
 */
export function chaseText(input: {
  readonly hit: Extract<MonitorHit, { kind: "chase" }>;
  readonly draft: string | undefined;
  readonly copy: MonitorCopy;
  readonly zone: string;
  readonly now: number;
}) {
  const { hit, copy } = input;
  const head = chaseHeadOf(hit, copy, input.zone);
  if (input.draft === undefined || hit.to === undefined) {
    return `${head} ${fill(copy.chaseNoDraft, { who: hit.from })}`;
  }
  return [head, fill(copy.chaseDraft, { to: hit.to }), "", input.draft].join(
    "\n"
  );
}

/** How often, as the list says it. */
export function everyShown(minutes: number, copy: MonitorCopy) {
  if (minutes === monitorLimits.defaultEveryMinutes) return copy.hourly;
  if (minutes === 24 * 60) return copy.daily;
  if (minutes > 60 && minutes % 60 === 0) {
    return fill(copy.everyHours, { hours: String(minutes / 60) });
  }
  return fill(copy.everyMinutes, { minutes: String(minutes) });
}

const dayNames = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

/** When a brief goes, as the list says it: "weekdays at 8:00 am", "Fri at 5:00 pm". */
export function briefShown(
  target: Extract<MonitorTarget, { kind: "brief" }>,
  copy: MonitorCopy
) {
  const days = [...new Set(target.days)].toSorted((one, other) => one - other);
  const weekdays = [1, 2, 3, 4, 5];
  const named =
    days.length === 7
      ? copy.everyDay
      : days.length === 5 && weekdays.every((day) => days.includes(day))
        ? copy.weekdays
        : days.map((day) => dayNames[day] ?? "").join(", ");
  return fill(copy.briefTag, { days: named, time: clockShown(target.at) });
}

/** When a place reminder goes, as the list says it: "when you leave work, or at 6:00 pm". */
function placeShown(
  target: Extract<MonitorTarget, { kind: "place" }>,
  copy: MonitorCopy
) {
  const base = fill(
    target.on === "arrive" ? copy.placeArriveTag : copy.placeLeaveTag,
    { place: target.place.name }
  );
  return target.fallbackAt === undefined
    ? base
    : `${base}${fill(copy.placeFallbackTag, { time: clockShown(target.fallbackAt) })}`;
}

export function listText(
  monitors: readonly {
    readonly label: string;
    readonly everyMinutes: number;
    readonly status: string;
    readonly kind?: string | undefined;
    readonly target?: MonitorTarget | undefined;
  }[],
  copy: MonitorCopy
) {
  if (monitors.length === 0) return copy.listNone;
  const tagOf = (monitor: (typeof monitors)[number]) => {
    if (monitor.status === "paused") return copy.pausedTag;
    if (monitor.status === "waiting") return copy.waitingTag;
    // A trip or bill followed from their mail is not something they set a pace for.
    if (monitor.kind === "filed") return copy.filedTag;
    if (monitor.kind === "unconfirmed") return copy.unconfirmedTag;
    if (monitor.target?.kind === "brief")
      return briefShown(monitor.target, copy);
    if (monitor.target?.kind === "place")
      return placeShown(monitor.target, copy);
    return everyShown(monitor.everyMinutes, copy);
  };
  return [
    copy.listHead,
    ...monitors.map((monitor, index) =>
      fill(copy.listLine, {
        n: String(index + 1),
        label: monitor.label,
        every: tagOf(monitor),
      })
    ),
    copy.listFoot,
  ].join("\n");
}

export function stoppedText(
  stopped: readonly { readonly label: string }[],
  copy: MonitorCopy
) {
  const [only] = stopped;
  if (stopped.length === 0 || only === undefined) return copy.stoppedNone;
  return stopped.length === 1
    ? fill(copy.stoppedOne, { label: only.label })
    : fill(copy.stoppedAll, { count: String(stopped.length) });
}

export function cantReadText(input: {
  readonly target: MonitorTarget;
  readonly label: string;
  readonly copy: MonitorCopy;
}) {
  const { target, copy } = input;
  if (
    target.kind === "price" ||
    target.kind === "page" ||
    target.kind === "slot"
  ) {
    return fill(copy.cantRead, { site: siteOf(target.url) });
  }
  if (target.kind === "fare") {
    return fill(copy.cantRead, { site: "Google Flights" });
  }
  if (target.kind === "filed") {
    return fill(copy.cantReadFiled, { label: input.label });
  }
  return fill(copy.cantReadMail, {
    what: target.kind === "reply" ? "email" : "calendar",
    label: input.label,
    // The account it reads, never Google for someone on Outlook (OLK29).
    account:
      "mailbox" in target && target.mailbox === "microsoft"
        ? "Outlook"
        : "Google",
  });
}

export function expiredText(input: {
  readonly label: string;
  readonly days: number;
  readonly copy: MonitorCopy;
}) {
  return fill(input.copy.expired, {
    label: input.label,
    days: String(input.days),
  });
}

// Chat commands --------------------------------------------------------------------

function plain(text: string) {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replaceAll(/[‘’`]/gu, "'")
    .replaceAll(/[^\p{L}\p{N}/' -]+/gu, " ")
    .replaceAll(/\s+/gu, " ")
    .trim()
    .replace(/^(?:(?:please|pls|ok|okay|hey|can you|could you)\s+)+/u, "")
    .replace(/(?:\s+(?:please|pls|thanks|thank you|now))+$/u, "");
}

const things =
  "(?:monitors?|watches|watchers|watch ?list|price alerts?|trackers?)";

const listing = [
  /^\/monitors?$/u,
  new RegExp(
    `^(?:list|show|see)(?: me)?(?: all)?(?: my| the)? ${things}$`,
    "u"
  ),
  new RegExp(`^(?:my|all my) ${things}$`, "u"),
  /^what (?:are|r) (?:you|u) (?:watching|tracking|monitoring)(?: for me)?$/u,
  /^what am i (?:watching|tracking)$/u,
] as const;

const stoppingAll = [
  /^\/monitors? stop$/u,
  new RegExp(
    `^(?:stop|cancel|end|delete|remove|clear|turn off)(?: all)?(?: of)?(?: my| the)? ${things}$`,
    "u"
  ),
  /^stop (?:watching|tracking|monitoring) (?:everything|it all|all of (?:it|them))$/u,
] as const;

/**
 * A whole message that asks to see what is watched, or to stop all of it, in so many words. A
 * forwarded message is never theirs to command with.
 */
export function monitorCommandOf(
  text: string
): "list" | "stop_all" | undefined {
  const said = plain(text);
  if (said.length > 60) return undefined;
  if (listing.some((pattern) => pattern.test(said))) return "list";
  if (stoppingAll.some((pattern) => pattern.test(said))) return "stop_all";
  return undefined;
}

/** Whether a price's currency is one the money desk writes. */
function isMoneyCurrency(
  currency: string | undefined
): currency is "INR" | "AUD" | "USD" | "CAD" | "EUR" | "GBP" | "SGD" {
  return moneyCurrencySchema.safeParse(currency).success;
}
