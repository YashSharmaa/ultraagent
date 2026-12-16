/**
 * The briefs at a time of theirs (GAP-43, GAP-89, decisions WT9 and WT10): the morning brief, the
 * working day's ("every weekday at 8am, brief me") and the week's ("every Friday at 5pm, sum up my
 * week"). Code puts each together from what code read, with config's words around it, so nothing
 * in it is a model's and nothing a mail said reaches it but a cleaned name or subject: the judge's
 * job, holding a claim to what was read, is done by building every line from what was read. A part
 * with nothing in it is left out, each part shows its first three and counts the rest, and the
 * whole fits a phone's screen. Pure.
 */
import { shownWords } from "../monitors/check";
import type { MonitorCopy } from "../monitors/model";
import { clockShown } from "../monitors/words";

export type BriefKind = "morning" | "day" | "week";

/** A meeting of theirs today, as the calendar gave it. */
export interface BriefMeeting {
  readonly eventId: string;
  readonly title: string;
  /** ISO instants. */
  readonly start: string;
  readonly end: string;
  /** Who else is in it, as names: "Neha Rao", "Vikram". */
  readonly people: readonly string[];
  /** Someone from outside their own company is in it, so it is worth a prep. */
  readonly outside: boolean;
}

/** A thread waiting on them: a person wrote, and they have not answered. */
export interface BriefOwed {
  readonly from: string;
  readonly subject?: string | undefined;
  /** Epoch ms. */
  readonly receivedAt: number;
  /** Its thread, and the mailbox it is in, for the [Draft n] under it (F63, CWK9). */
  readonly threadId: string;
  readonly mailbox: "google" | "microsoft";
}

/** A chaser of theirs due today, one that closed because they replied, or one that slipped. */
export interface BriefChaser {
  readonly who: string;
  readonly about?: string | undefined;
  /** Epoch ms: when it fires, or fired. */
  readonly at: number;
}

/** A bill due or a trip coming up, from what they filed or what their mail had. */
export interface BriefDue {
  readonly what: string;
  /** ISO date. */
  readonly on: string;
  readonly amount?: string | undefined;
}

/** A watch's last reading, for the morning: "Sony XM5 on amazon.in: ₹19,989". */
export interface BriefWatch {
  readonly label: string;
  readonly now: string;
}

/** A deal that moved since the last brief, as the CRM says it (7G's read, wired at integration). */
interface BriefDeal {
  readonly name: string;
  readonly change: string;
}

/** What the week came to, all counted from the ledger and the calendar, never from a model. */
export interface BriefWeekCounts {
  readonly mailSent: number;
  readonly meetingsHeld: number;
  readonly crmChanges: number;
  readonly chasersSent: number;
}

export interface BriefParts {
  readonly meetings: readonly BriefMeeting[];
  readonly owed: readonly BriefOwed[];
  readonly chasersDue: readonly BriefChaser[];
  readonly replied: readonly BriefChaser[];
  readonly due: readonly BriefDue[];
  readonly watching: readonly BriefWatch[];
  readonly deals: readonly BriefDeal[];
  /** For the week's: what got done, and the chasers that fired and still have no reply. */
  readonly week?: BriefWeekCounts | undefined;
  readonly slipped?: readonly BriefChaser[] | undefined;
  /**
   * For the morning's: today's weather where they are, read in code from the search we already
   * have (8B, AT8), figures only, and only where the text gave them.
   */
  readonly weather?:
    | { readonly city: string; readonly line: string }
    | undefined;
}

/** Each part shows this many, and counts the rest. */
const perPart = 3;
const dayMs = 24 * 60 * 60_000;

function fill(template: string, values: Readonly<Record<string, string>>) {
  return template.replaceAll(
    /\{\{(\w+)\}\}/gu,
    (_, key: string) => values[key] ?? ""
  );
}

function clockIn(at: number, zone: string) {
  const local = new Intl.DateTimeFormat("en-GB", {
    timeZone: zone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(at);
  return clockShown(local);
}

/** "Tue, Nov 10", where they are. */
function dayShown(at: number, zone: string) {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    weekday: "short",
    month: "short",
    day: "numeric",
  }).format(at);
}

function dateShown(on: string) {
  const [year, month, day] = on.split("-").map(Number);
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "UTC",
    weekday: "short",
    month: "short",
    day: "numeric",
  }).format(Date.UTC(year ?? 1970, (month ?? 1) - 1, day ?? 1));
}

function localDate(at: number, zone: string) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: zone }).format(at);
}

/** "today", "tomorrow" or the date, for something due. */
function dueWhen(on: string, now: number, zone: string) {
  const today = localDate(now, zone);
  const tomorrow = localDate(now + dayMs, zone);
  if (on <= today) return "today";
  if (on === tomorrow) return "tomorrow";
  return dateShown(on);
}

/** "2 days", "5 hours": how long a thread has waited on them. */
function waited(since: number, now: number) {
  const hours = Math.max(1, Math.round((now - since) / (60 * 60_000)));
  if (hours < 24) return `${String(hours)} hour${hours === 1 ? "" : "s"}`;
  const days = Math.round(hours / 24);
  return `${String(days)} day${days === 1 ? "" : "s"}`;
}

function people(names: readonly string[], copy: MonitorCopy) {
  const [first, ...rest] = names;
  if (first === undefined) return "";
  return rest.length === 0
    ? `, with ${first}`
    : `, with ${first} ${fill(copy.briefMore, { count: String(rest.length) })}`;
}

/** A part: its heading, its first few lines as bullets, and a count of the rest. */
function part<T>(
  heading: string,
  items: readonly T[],
  line: (item: T) => string,
  copy: MonitorCopy
) {
  if (items.length === 0) return [];
  const shown = items.slice(0, perPart).map((item) => `• ${line(item)}`);
  const more = items.length - shown.length;
  return [
    heading,
    ...shown,
    ...(more > 0 ? [`• ${fill(copy.briefMore, { count: String(more) })}`] : []),
  ];
}

function quoted(subject: string | undefined) {
  const shown = shownWords(subject, 60);
  return shown === undefined ? "" : `: "${shown}"`;
}

/**
 * One brief, as it goes. `meetings` comes back too, the ones with someone from outside in the order
 * they were shown, so a [Prep 1] under it knows which meeting it means (WT11), and the replies owed
 * that were shown, so a [Draft 1] knows which thread (F63).
 */
export function briefText(input: {
  readonly kind: BriefKind;
  readonly parts: BriefParts;
  readonly copy: MonitorCopy;
  readonly zone: string;
  readonly now: number;
  /** For the week's: the Monday it started on, epoch ms. */
  readonly weekFrom?: number | undefined;
}) {
  const { parts, copy, zone, now } = input;
  const day = dayShown(now, zone);
  const shownMeetings = parts.meetings.slice(0, perPart);
  const prepped = shownMeetings.filter((meeting) => meeting.outside);
  // Each reply owed that is shown gets its [Draft n], in the order shown (F63, CWK9).
  const drafted = parts.owed.slice(0, perPart);
  const owedLine = (owed: BriefOwed) => {
    const at = drafted.indexOf(owed);
    const tag =
      at === -1 ? "" : ` ${fill(copy.briefDraftTag, { n: String(at + 1) })}`;
    return `${owed.from}${quoted(owed.subject)} (${waited(owed.receivedAt, now)})${tag}`;
  };
  const meetingLine = (meeting: BriefMeeting) => {
    const prep = prepped.indexOf(meeting);
    const tag = prep === -1 ? "" : ` [${String(prep + 1)}]`;
    return `${clockIn(Date.parse(meeting.start), zone)} ${shownWords(meeting.title, 60) ?? "Meeting"}${people(meeting.people, copy)}${tag}`;
  };
  const lines: string[] = [];
  if (input.kind === "week") {
    const from = input.weekFrom ?? now - 4 * dayMs;
    lines.push(
      fill(copy.briefWeek, {
        range: `${dayShown(from, zone)} to ${dayShown(now, zone)}`,
      })
    );
    const counts = parts.week;
    const done = counts
      ? [
          counts.mailSent > 0
            ? `${String(counts.mailSent)} email${counts.mailSent === 1 ? "" : "s"} sent`
            : undefined,
          counts.meetingsHeld > 0
            ? `${String(counts.meetingsHeld)} meeting${counts.meetingsHeld === 1 ? "" : "s"} held`
            : undefined,
          counts.chasersSent > 0
            ? `${String(counts.chasersSent)} chaser${counts.chasersSent === 1 ? "" : "s"} sent`
            : undefined,
          counts.crmChanges > 0
            ? `${String(counts.crmChanges)} CRM update${counts.crmChanges === 1 ? "" : "s"}`
            : undefined,
        ].filter((each) => each !== undefined)
      : [];
    if (done.length > 0) lines.push(copy.briefDone, `• ${done.join(", ")}`);
    lines.push(
      ...part(
        copy.briefSlipped,
        parts.slipped ?? [],
        (chaser) =>
          `${chaser.who}${chaser.about ? `, about ${chaser.about}` : ""}: no reply`,
        copy
      ),
      ...part(copy.briefOwed, parts.owed, owedLine, copy),
      ...part(
        copy.briefDeals,
        parts.deals,
        (deal) => `${deal.name}: ${deal.change}`,
        copy
      )
    );
  } else {
    lines.push(
      fill(input.kind === "morning" ? copy.briefMorning : copy.briefDay, {
        day,
      })
    );

    lines.push(
      ...part(copy.briefMeetings, parts.meetings, meetingLine, copy),
      ...part(copy.briefOwed, parts.owed, owedLine, copy),
      ...part(
        copy.briefChasers,
        parts.chasersDue,
        (chaser) =>
          `${chaser.who}${chaser.about ? `, about ${chaser.about}` : ""}, at ${clockIn(chaser.at, zone)}`,
        copy
      ),
      ...part(
        copy.briefReplied,
        parts.replied,
        (chaser) =>
          `${chaser.who}${chaser.about ? `, about ${chaser.about}` : ""}`,
        copy
      ),
      ...part(
        copy.briefDue,
        parts.due,
        (due) =>
          `${shownWords(due.what, 60) ?? "Something"}${due.amount ? ` (${due.amount})` : ""} ${dueWhen(due.on, now, zone)}`,
        copy
      ),
      ...part(
        copy.briefDeals,
        parts.deals,
        (deal) => `${deal.name}: ${deal.change}`,
        copy
      ),
      ...(input.kind === "morning"
        ? part(
            copy.briefWatching,
            parts.watching,
            (watch) => `${watch.label}: ${watch.now}`,
            copy
          )
        : [])
    );
  }
  // The morning's weather goes under its first line, whatever else the day holds (AT8).
  const weather =
    input.kind === "morning" && parts.weather !== undefined
      ? fill(copy.briefWeather, {
          city: parts.weather.city,
          weather: parts.weather.line,
        })
      : undefined;
  // Nothing in any part: one line that says so, rather than silence at a time they named.
  const said =
    lines.length === 1
      ? [fill(copy.briefClear, { day: input.kind === "week" ? "week" : "day" })]
      : lines;
  const text = (
    weather === undefined ? said : [said[0] ?? "", weather, ...said.slice(1)]
  ).join("\n");
  return { text, prepMeetings: prepped, draftOwed: drafted };
}
