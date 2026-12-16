/**
 * One line our code writes for each row of their records, and the line that says what was read
 * (decision OWN2): "Neha Rao (acme.example): 9 email threads before 1 June 2026 and none since;
 * your last mail to them is dated 12 May 2026." Each figure and date in it is one our code
 * counted from their own mailbox's folders and dates, so a line said as it was written stands with
 * no model asked (`recordsBacked`, OWN3), and a line is never a model's words.
 *
 * No template says anything was done: a line reports what their records show, and never reads as
 * a send, a booking or a payment of ours (`actionClaimedIn` is run over every template and every
 * filled line in its test). A person is said as their own mail shows them (QCN5): a plain name, with
 * their domain, or with their address where two rows show the same name; their address where the
 * mail shows no plain name; "someone at" their domain only where the screen held both. Pure.
 */
import type { ContactRow, DealRow } from "./normalize";
import type { LeftOut, QuietKinds, RosterRow } from "./roster";
import type { QuietScope } from "./scope";

/** The fixed words a row's line is made of, from the copy (`recordsRow`), in one language. */
export interface RowWords {
  readonly line: string;
  readonly someoneAt: string;
  readonly threadCount: string;
  readonly threadCountOne: string;
  readonly threadCountNone: string;
  readonly threadsSplit: string;
  readonly lastSent: string;
  readonly lastReceived: string;
  readonly awaiting: string;
  /** Their last word unanswered: the person wrote last and heard nothing back (QCN1). */
  readonly unanswered: string;
  /** The subject of the thread a row turns on, as their mail shows it (QCN4). */
  readonly subject: string;
  /** Mail to them bounced (OWN80). */
  readonly bounced: string;
  /**
   * What a row no person writes from is, said first in its line where the count's scope made it a
   * row (QCN52): a list or a newsletter, or a notice or a machine.
   */
  readonly senderList: string;
  readonly senderAutomated: string;
  readonly meetingCount: string;
  readonly meetingCountOne: string;
  readonly meetingsLast: string;
  readonly meetingsSplit: string;
  readonly meetingsIn: string;
  /** A count of meetings with how long they ran and their forms (OWN59): "2 meetings (3.5 hours)". */
  readonly meetingDetails: string;
  readonly meetingHours: string;
  readonly meetingHoursOne: string;
  readonly meetingVideo: string;
  readonly meetingPlace: string;
  /** Their own team's row, by its domain alone (OWN59). */
  readonly ownTeam: string;
  readonly contactNone: string;
  readonly dealStage: string;
  readonly dealActivity: string;
  readonly dealClose: string;
  readonly dealClosed: string;
  readonly dealUnnamed: string;
}

/** The fixed words of the line that says what was read (`recordsRead`), in one language. */
export interface ReadWords {
  readonly mail: string;
  readonly calendar: string;
  readonly contacts: string;
  readonly deals: string;
  readonly until: string;
  readonly reach: string;
  readonly leftOut: string;
  readonly ownDomain: string;
  readonly oneWay: string;
  readonly lists: string;
  readonly merged: string;
  readonly cancelled: string;
  readonly declined: string;
  readonly allDay: string;
  readonly and: string;
  /** What a read of theirs does not count, by its nature, said in one line (`skippedWhat`). */
  readonly skipped: string;
  readonly skippedCategories: string;
  readonly skippedOutsideInbox: string;
  /** A read of the mail they sent alone (OWN60): no count of what came in is said. */
  readonly mailSent: string;
  /** How many have gone quiet each way (QCN1), and the days a last word waits to count. */
  readonly quiet: string;
  readonly quietOwed: string;
  readonly quietUnanswered: string;
  /** Of those they never wrote to, how many the decision layer's second read did not check (QCN14). */
  readonly quietUnchecked: string;
  /** A relayed read that lists the newest alone, cut short (RLY21): how many it read, and more exist. */
  readonly newest: string;
  /** Who wrote and were never written to, left out of a count of people they wrote to (QCN52). */
  readonly firstTime: string;
  /** Those owed a reply, where none counted is someone they never wrote to (QCN52). */
  readonly quietOwedInTouch: string;
  /** Lists, newsletters, notices and machines whose last mail has no answer, under `everything`. */
  readonly quietSenders: string;
  /** Which the count counted, and the one way to widen or narrow it (QCN53). */
  readonly scopeInTouch: string;
  readonly scopeAnyone: string;
  readonly scopeEverything: string;
}

/**
 * What a read does not count, by its nature (decision OWN2): Gmail's own tabs for bulk mail, which
 * a received read leaves out; and an Outlook listing's mail filed outside the inbox. Whom they
 * copied is read on Outlook too since OWN60 (`ccRecipients` on its headers-only listing).
 */
const skippedWhat = ["categories", "outside_inbox"] as const;
export type Skipped = (typeof skippedWhat)[number];

/** The most a name may run to and still be said as one. */
const nameMost = { chars: 60, words: 5 } as const;

/**
 * Whether words read as a plain name, and only that: letters, marks, spaces and . ' - & alone, at
 * most 60 characters and 5 words. A name that carries anything else (a link, a figure, an order)
 * is never said: its row says "someone at" its domain instead.
 */
export function plainName(name: string | undefined): name is string {
  if (name === undefined) return false;
  const trimmed = name.trim();
  if (trimmed === "" || trimmed.length > nameMost.chars) return false;
  if (trimmed.split(/\s+/u).length > nameMost.words) return false;
  return /^[\p{L}\p{M}][\p{L}\p{M} .'’&-]*$/u.test(trimmed);
}

/** A template with each `{{slot}}` filled; a slot with no value stays as written. */
function filledLine(
  template: string,
  values: Readonly<Record<string, string>>
) {
  return template.replaceAll(
    /\{\{(\w+)\}\}/gu,
    (whole, name: string) => values[name] ?? whole
  );
}

/** A day as their market writes it, on their own clock: "12 May 2026", or "May 12, 2026". */
export function dayOnTheirClock(
  at: number,
  zone: string | undefined,
  market: string
) {
  return new Intl.DateTimeFormat(market === "us" ? "en-US" : "en-GB", {
    timeZone: zone ?? "UTC",
    day: "numeric",
    month: "long",
    year: "numeric",
  }).format(at);
}

const dayMs = 86_400_000;
const minuteMs = 60_000;

/** Minutes east of UTC on a zone's clock at an instant; none for a name that is not a zone. */
function offsetMinutesAt(at: number, zone: string) {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    }).formatToParts(at);
    const part = (type: Intl.DateTimeFormatPartTypes) =>
      Number(parts.find((one) => one.type === type)?.value ?? Number.NaN);
    const wall = Date.UTC(
      part("year"),
      part("month") - 1,
      part("day"),
      part("hour"),
      part("minute"),
      part("second")
    );
    const offset = Math.round((wall - Math.floor(at / 1000) * 1000) / minuteMs);
    return Number.isFinite(offset) ? offset : 0;
  } catch {
    return 0;
  }
}

/** The instant a wall time on their clock stands for, across a change of the clock. */
function instantOfWall(wall: number, zone: string | undefined) {
  if (zone === undefined) return wall;
  const first = offsetMinutesAt(wall, zone);
  return wall - offsetMinutesAt(wall - first * minuteMs, zone) * minuteMs;
}

/**
 * A day they named, as `2026-09-01`, from its first moment on their own clock (decision OWN2): "since
 * September" said to someone in New York is their 1 September, never the evening of 31 August
 * that midnight in UTC is there.
 */
export function dayStartIn(written: string, zone: string | undefined) {
  return instantOfWall(Date.parse(`${written}T00:00:00Z`), zone);
}

/** A day they named, as `2026-06-30`, to its last moment on their own clock. */
export function dayEndIn(written: string, zone: string | undefined) {
  return instantOfWall(Date.parse(`${written}T00:00:00Z`) + dayMs, zone) - 1;
}

/** Where the day an instant falls on began, on their own clock. */
export function dayStartOn(at: number, zone: string | undefined) {
  const wall =
    at + (zone === undefined ? 0 : offsetMinutesAt(at, zone)) * minuteMs;
  return instantOfWall(wall - (((wall % dayMs) + dayMs) % dayMs), zone);
}

/**
 * Who a row is, as its line says it (QCN5): a plain name with its domain, or with its address
 * where another row shows the same name; the address where no plain name came through; someone at
 * the domain only where neither did.
 */
function whoOf(
  row: RosterRow,
  words: RowWords,
  name: string | undefined,
  address: string | undefined,
  nameShared: boolean
) {
  if (row.internal === true) {
    return filledLine(words.ownTeam, { domain: row.domain });
  }
  if (!row.key.includes("@")) return row.key;
  if (plainName(name)) {
    return `${name.trim()} (${nameShared && address !== undefined ? address : row.domain})`;
  }
  return address ?? filledLine(words.someoneAt, { domain: row.domain });
}

function threadsSaid(count: number, words: RowWords) {
  if (count === 0) return words.threadCountNone;
  return count === 1
    ? words.threadCountOne
    : filledLine(words.threadCount, { count: String(count) });
}

/** Hours from minutes, as a person says them: "3", "3.5", rounded to the half hour's tenth. */
function hoursOf(minutes: number) {
  const hours = Math.round((minutes / 60) * 10) / 10;
  return Number.isInteger(hours) ? String(hours) : hours.toFixed(1);
}

function meetingsSaid(
  count: number,
  words: RowWords,
  time?: {
    readonly minutes: number | undefined;
    readonly video: number;
    readonly place: number;
  }
) {
  const meetings =
    count === 1
      ? words.meetingCountOne
      : filledLine(words.meetingCount, { count: String(count) });
  if (time === undefined || count === 0) return meetings;
  // How long they ran, where every one has its end, and their forms, counted by code (OWN59).
  const details = [
    ...(time.minutes === undefined || time.minutes === 0
      ? []
      : [
          time.minutes === 60
            ? words.meetingHoursOne
            : filledLine(words.meetingHours, { hours: hoursOf(time.minutes) }),
        ]),
    ...(time.video === 0
      ? []
      : [filledLine(words.meetingVideo, { count: String(time.video) })]),
    ...(time.place === 0
      ? []
      : [filledLine(words.meetingPlace, { count: String(time.place) })]),
  ];
  return details.length === 0
    ? meetings
    : filledLine(words.meetingDetails, {
        meetings,
        details: details.join("; "),
      });
}

/**
 * A roster row's line. `name` is its name as the screen let it through, or undefined where the
 * screen held it or read no further: then the row is said by its domain alone.
 */
export function rosterLine(input: {
  readonly row: RosterRow;
  readonly words: RowWords;
  readonly name: string | undefined;
  /** Its address as the screen let it through (QCN5), or undefined where it held it. */
  readonly address?: string | undefined;
  /** Another row of the read shows the same name: the address tells them apart. */
  readonly nameShared?: boolean | undefined;
  /** Its subject as the screen let it through (QCN4), or undefined. */
  readonly subject?: string | undefined;
  readonly day: (at: number) => string;
  readonly split?: number | undefined;
  readonly windows?:
    | readonly {
        readonly label: string;
        readonly from: number;
        readonly until: number;
      }[]
    | undefined;
  /**
   * Where the stretch read whole up to today begins (`core/records/reach.ts`): a mail or a meeting
   * is said as the last only inside it, since one after it outside could not be seen. Undefined:
   * nothing read reaches today, and none is said as the last.
   */
  readonly liveFrom: number | undefined;
}) {
  const { row, words, day } = input;
  const live = (at: number | undefined): at is number =>
    at !== undefined && input.liveFrom !== undefined && at >= input.liveFrom;
  const clauses: string[] = [];
  // What a row no person writes from is, first (QCN52): it is never said as a person.
  if (row.sender !== undefined) {
    clauses.push(
      row.sender === "list" ? words.senderList : words.senderAutomated
    );
  }
  if (live(row.awaitingSince)) {
    clauses.push(filledLine(words.awaiting, { date: day(row.awaitingSince) }));
  }
  // A failure naming them came in after their last mail: likely gone (OWN80).
  if (row.bouncedSince !== undefined) {
    clauses.push(filledLine(words.bounced, { date: day(row.bouncedSince) }));
  }
  const mailed = row.sent.messages + row.received.messages > 0;
  if (mailed) {
    clauses.push(
      input.split !== undefined && row.before !== undefined && row.since
        ? filledLine(words.threadsSplit, {
            threads: threadsSaid(row.before.threads, words),
            split: day(input.split),
            since: threadsSaid(row.since.threads, words),
          })
        : threadsSaid(row.threads, words)
    );
    // Their silence after the person's own last mail is said as that (QCN1); else when it went.
    if (live(row.unansweredSince) && row.unansweredSince === row.lastSent) {
      clauses.push(
        filledLine(words.unanswered, { date: day(row.unansweredSince) })
      );
    } else if (live(row.lastSent)) {
      clauses.push(filledLine(words.lastSent, { date: day(row.lastSent) }));
    }
    if (live(row.lastReceived)) {
      clauses.push(
        filledLine(words.lastReceived, { date: day(row.lastReceived) })
      );
    }
  }
  if (row.meetings > 0) {
    const counted = (input.windows ?? []).flatMap((window) => {
      const found = row.windows.find(({ label }) => label === window.label);
      return found === undefined
        ? []
        : [
            filledLine(words.meetingsIn, {
              meetings: meetingsSaid(found.meetings, words, found),
              from: day(window.from),
              until: day(window.until),
            }),
          ];
    });
    if (counted.length > 0) {
      clauses.push(...counted);
    } else if (
      input.split !== undefined &&
      row.meetingsBefore !== undefined &&
      row.meetingsSince !== undefined
    ) {
      clauses.push(
        filledLine(words.meetingsSplit, {
          before: meetingsSaid(row.meetingsBefore, words),
          split: day(input.split),
          since: meetingsSaid(row.meetingsSince, words),
        })
      );
    } else {
      clauses.push(meetingsSaid(row.meetings, words, row));
    }
    if (live(row.lastMeeting)) {
      clauses.push(
        filledLine(words.meetingsLast, { date: day(row.lastMeeting) })
      );
    }
  }
  if (input.subject !== undefined && mailed) {
    clauses.push(filledLine(words.subject, { subject: input.subject }));
  }
  return filledLine(words.line, {
    who: whoOf(
      row,
      words,
      input.name,
      input.address,
      input.nameShared === true
    ),
    clauses: clauses.join("; "),
  });
}

/** The most of a subject a line says, in characters. */
const subjectMost = 90;

/**
 * A subject as a line may say it (QCN4): one line of at most `subjectMost` characters, cut at a
 * word with an ellipsis, and none that carries a link or an address, which a line never says.
 */
export function sayableSubject(subject: string | undefined) {
  if (subject === undefined) return undefined;
  const plain = subject
    .replaceAll(/[\p{Cc}\p{Cf}]+/gu, " ")
    .replaceAll(/\s+/gu, " ")
    .trim();
  if (plain === "" || /https?:|www\.|@/iu.test(plain)) return undefined;
  if (plain.length <= subjectMost) return plain;
  const cut = plain.slice(0, subjectMost);
  const at = cut.lastIndexOf(" ");
  return `${(at > subjectMost / 2 ? cut.slice(0, at) : cut).trimEnd()}…`;
}

/**
 * A contact's line, joined to the mail they sent (A04's shape): when they last wrote to each of
 * its addresses, or that none is in the sent mail read, back to how far the read reached.
 */
export function contactLine(input: {
  readonly contact: ContactRow;
  readonly words: RowWords;
  readonly name: string | undefined;
  readonly organization: string | undefined;
  readonly lastSent: number | undefined;
  readonly reachedBack: number | undefined;
  readonly day: (at: number) => string;
}) {
  const { contact, words, day } = input;
  const domain = (contact.emails[0] ?? "").split("@")[1] ?? "";
  const named = plainName(input.name)
    ? input.name.trim()
    : filledLine(words.someoneAt, { domain });
  const who = plainName(input.organization)
    ? `${named} (${input.organization.trim()})`
    : named;
  // With no sent mail read whole up to today, nothing is said of their mail at all.
  const clause =
    input.lastSent !== undefined
      ? filledLine(words.lastSent, { date: day(input.lastSent) })
      : input.reachedBack === undefined
        ? undefined
        : filledLine(words.contactNone, { date: day(input.reachedBack) });
  return clause === undefined
    ? `${who}.`
    : filledLine(words.line, { who, clauses: clause });
}

/** A deal's line: its stage, its money, its last activity and its close date, as the CRM keeps them. */
export function dealLine(input: {
  readonly deal: DealRow;
  readonly words: RowWords;
  /** Its name as the screen let it through, or undefined: then it is said by its stage alone. */
  readonly name: string | undefined;
  readonly day: (at: number) => string;
}) {
  const { deal, words, day } = input;
  const clauses = [
    ...(deal.stage === undefined || !plainName(deal.stage)
      ? []
      : [filledLine(words.dealStage, { stage: deal.stage })]),
    ...(deal.amount === undefined ? [] : [deal.amount]),
    ...(deal.lastActivityAt === undefined
      ? []
      : [filledLine(words.dealActivity, { date: day(deal.lastActivityAt) })]),
    ...(deal.closeDate === undefined
      ? []
      : [
          filledLine(deal.open ? words.dealClose : words.dealClosed, {
            date: day(Date.parse(`${deal.closeDate}T00:00:00Z`)),
          }),
        ]),
  ];
  const who =
    input.name !== undefined && input.name.trim() !== ""
      ? input.name.trim()
      : filledLine(words.dealUnnamed, { id: deal.id });
  return filledLine(words.line, { who, clauses: clauses.join("; ") });
}

/** What a read was, for its one line: which account, how far back, and what was left out. */
export interface ReadOfRecords {
  readonly source: "mail" | "calendar" | "contacts" | "deals";
  /** Their own product's name for it ("Outlook"). */
  readonly account: string;
  readonly counts: Readonly<Record<string, number>>;
  /** Where what was read whole begins and ends (`core/records/reach.ts`). */
  readonly reach: { readonly from: number | undefined; readonly until: number };
  /** Each window asked, as far as each was read whole, where windows were asked. */
  readonly spans?:
    | readonly { readonly from: number; readonly until: number }[]
    | undefined;
  /** Everything in the window was read; false where a cap or the mailbox stopped short. */
  readonly complete: boolean;
  /**
   * How many messages a read that lists the newest alone read, where it was cut short (RLY21):
   * said with the reach, so a cut read is never said as all of them.
   */
  readonly newest?: number | undefined;
  readonly leftOut?: LeftOut | undefined;
  /** What it does not count, by its nature. */
  readonly skipped?: readonly Skipped[] | undefined;
  /** Mail read from what they sent alone (OWN60): its line names no mail that came in. */
  readonly sentOnly?: boolean | undefined;
  /** How many have gone quiet each way (QCN1), and after how many days a last word counts. */
  readonly quiet?:
    | (QuietKinds & {
        readonly days: number;
        /**
         * Of the first-time senders counted as owed a reply, how many the decision layer's second
         * read did not check (QCN14): past its cap or its time, or with no answer. Undefined where
         * no second read applies.
         */
        readonly unchecked?: number | undefined;
      })
    | undefined;
  /**
   * Whom a count of who went quiet included, where the person chose or their words said it
   * (QCN52): said in plain words with the one way to widen or narrow it (QCN53). None for any other
   * count, whose line is as before.
   */
  readonly scope?: QuietScope | undefined;
}

/** The line that says what was read and what was left out, from code's own record of the read. */
export function readLine(input: {
  readonly read: ReadOfRecords;
  readonly words: ReadWords;
  readonly day: (at: number) => string;
  readonly today: string;
  readonly now: number;
}) {
  const { read, words, day } = input;
  const template =
    read.source === "mail" && read.sentOnly === true
      ? words.mailSent
      : words[read.source];
  const untilSaid = (at: number) =>
    Math.abs(at - input.now) < 86_400_000 ? input.today : day(at);
  const listed = (items: readonly string[]) =>
    items.length <= 1
      ? (items[0] ?? "")
      : `${items.slice(0, -1).join(", ")} ${words.and} ${items.at(-1) ?? ""}`;
  const counted = Object.fromEntries(
    Object.entries(read.counts).map(([name, value]) => [name, String(value)])
  );
  // Each window as far as it was read whole, or the one stretch read.
  const window =
    read.spans !== undefined && read.spans.length > 0
      ? listed(
          read.spans.map((span) =>
            filledLine(words.until, {
              from: day(span.from),
              until: untilSaid(span.until),
            })
          )
        )
      : read.reach.from === undefined
        ? untilSaid(read.reach.until)
        : filledLine(words.until, {
            from: day(read.reach.from),
            until: untilSaid(read.reach.until),
          });
  const opening = filledLine(template, {
    ...counted,
    account: read.account,
    window,
  });
  const skippedWords: Readonly<Record<Skipped, string>> = {
    categories: words.skippedCategories,
    outside_inbox: words.skippedOutsideInbox,
  };
  const skipped = listed(
    skippedWhat
      .filter((what) => read.skipped?.includes(what) === true)
      .map((what) => skippedWords[what])
  );
  const left = read.leftOut;
  const items =
    left === undefined
      ? []
      : [
          ...(left.own_domain > 0
            ? [filledLine(words.ownDomain, { count: String(left.own_domain) })]
            : []),
          ...((left.first_time ?? 0) > 0
            ? [
                filledLine(words.firstTime, {
                  count: String(left.first_time ?? 0),
                }),
              ]
            : []),
          ...(left.one_way > 0
            ? [filledLine(words.oneWay, { count: String(left.one_way) })]
            : []),
          ...(left.lists > 0
            ? [filledLine(words.lists, { count: String(left.lists) })]
            : []),
          ...(left.cancelled > 0
            ? [filledLine(words.cancelled, { count: String(left.cancelled) })]
            : []),
          ...(left.declined > 0
            ? [filledLine(words.declined, { count: String(left.declined) })]
            : []),
          ...(left.all_day > 0
            ? [filledLine(words.allDay, { count: String(left.all_day) })]
            : []),
          ...(left.merged > 0
            ? [filledLine(words.merged, { count: String(left.merged) })]
            : []),
        ];
  const leftOut = listed(items);
  const quiet = read.quiet;
  const quietItems =
    quiet === undefined
      ? []
      : [
          ...(quiet.owed > 0
            ? [
                // A count of people they wrote to holds nobody they never wrote to (QCN52).
                read.scope === "in_touch" && quiet.firstTime === 0
                  ? filledLine(words.quietOwedInTouch, {
                      count: String(quiet.owed),
                    })
                  : filledLine(words.quietOwed, {
                      count: String(quiet.owed),
                      first: String(quiet.firstTime),
                    }),
              ]
            : []),
          ...(quiet.unanswered > 0
            ? [
                filledLine(words.quietUnanswered, {
                  count: String(quiet.unanswered),
                }),
              ]
            : []),
          ...((quiet.senders ?? 0) > 0
            ? [
                filledLine(words.quietSenders, {
                  count: String(quiet.senders ?? 0),
                }),
              ]
            : []),
        ];
  const scopeSaid: Readonly<Record<QuietScope, string>> = {
    in_touch: words.scopeInTouch,
    anyone: words.scopeAnyone,
    everything: words.scopeEverything,
  };
  return [
    opening,
    ...(read.complete ? [] : [words.reach]),
    ...(read.complete || read.newest === undefined
      ? []
      : [filledLine(words.newest, { count: String(read.newest) })]),
    ...(quietItems.length === 0 || quiet === undefined
      ? []
      : [
          filledLine(words.quiet, {
            items: listed(quietItems),
            days: String(quiet.days),
          }),
          // Said only where the second read left someone unchecked: the count says nothing more
          // than it checked (QCN14).
          ...((quiet.unchecked ?? 0) > 0
            ? [
                filledLine(words.quietUnchecked, {
                  count: String(quiet.unchecked),
                }),
              ]
            : []),
        ]),
    ...(leftOut === "" ? [] : [filledLine(words.leftOut, { items: leftOut })]),
    ...(skipped === "" ? [] : [filledLine(words.skipped, { items: skipped })]),
    // Last, which was counted and the one way to change it (QCN53): only a count of mail.
    ...(read.scope === undefined || read.source !== "mail"
      ? []
      : [scopeSaid[read.scope]]),
  ].join(" ");
}
