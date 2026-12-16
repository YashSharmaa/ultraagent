/**
 * Who they deal with, worked out by our code over every record a read handed back (decision
 * OWN2): each person, or each company by its domain, with how many threads and messages went each
 * way before and since a date, in each window asked, when it began and ended, the last word from
 * each side, a thread of theirs still waiting on a reply, and the meetings held with them.
 *
 * Left out, each counted so the answer can say so in a line: their own addresses; their own
 * organisation's domain, only where their account's own sign-in proves it theirs (`ownDomains`,
 * OWN98), whose meetings with their own team alone are one row of their own (OWN59); anyone they
 * never wrote to in what was read (newsletters,
 * no-reply senders and cold pitches are almost all of these); mail sent to a list; and cancelled,
 * declined and all-day events. Two addresses are one person only where the name each shows and the
 * domain both match, and every merge is counted. Nothing here reads a word of what anyone wrote.
 * Whom a count of who went quiet includes is its `scope` (QCN52): people they wrote to alone, anyone
 * who wrote (as before), or everything, lists, notices and machines too, each said as what it is.
 * Pure.
 */
import { freeMail } from "../proactive/prep";
import { domainOfAddress } from "./normalize";
import type { MailRow, MeetingRow } from "./normalize";
import { quietScopeBefore } from "./scope";
import type { QuietScope } from "./scope";

interface RosterWindow {
  readonly label: string;
  readonly from: number;
  readonly until: number;
}

/** How much went one way: distinct threads, and messages. */
interface Flow {
  readonly threads: number;
  readonly messages: number;
}

export interface RosterRow {
  /** The address, or the domain where they are grouped by company. */
  readonly key: string;
  readonly domain: string;
  /** The name their mail shows for them, where it shows one: other people's words, unscreened. */
  readonly name: string | undefined;
  readonly addresses: readonly string[];
  readonly sent: Flow;
  readonly received: Flow;
  /** Threads in which anything went either way. */
  readonly threads: number;
  /** Before and since the split, where one was asked: threads and messages either way. */
  readonly before?: Flow | undefined;
  readonly since?: Flow | undefined;
  readonly windows: readonly ({
    readonly label: string;
    readonly threads: number;
    readonly messages: number;
    readonly meetings: number;
  } & MeetingTime)[];
  readonly first: number | undefined;
  readonly last: number | undefined;
  readonly lastSent: number | undefined;
  readonly lastReceived: number | undefined;
  /** Their newest message in a thread whose newest message is theirs, with nothing after it. */
  readonly awaitingSince: number | undefined;
  /**
   * The person's own newest mail to them in a thread whose newest message is that mail, with no
   * answer after it (QCN1): they wrote last and heard nothing.
   */
  readonly unansweredSince?: number | undefined;
  /**
   * They wrote to the person and the person never wrote to them or met them in what was read
   * (QCN1): a person by their mail's own headers, never a list, a notice or a machine.
   */
  readonly firstTime?: true | undefined;
  /**
   * Its subject as their mail shows it (QCN4), of the thread the row turns on: the one waiting on
   * the person, else the one they wrote last in, else the newest. Other people's words, unscreened.
   */
  readonly subject?: string | undefined;
  /**
   * That thread's own id in their mailbox (QCN35): the one thread a worker may read after the
   * count to give this row a reason. An id, never words.
   */
  readonly thread?: string | undefined;
  readonly meetings: number;
  readonly meetingsBefore?: number | undefined;
  readonly meetingsSince?: number | undefined;
  readonly lastMeeting: number | undefined;
  /** Their meetings' minutes, video links and places given, over every meeting held (OWN59). */
  readonly minutes: number | undefined;
  readonly video: number;
  readonly place: number;
  /**
   * Meetings with their own team alone, on their own domain (OWN59): one row of its own, said by
   * that domain and none of its people, last, and never one of those they deal with.
   */
  readonly internal?: true | undefined;
  /** One of their own domain, counted where the read asked to include their team (OWN80). */
  readonly colleague?: true | undefined;
  /**
   * No person writes to them from here, by the mail's own headers (QCN2) or the decision layer's
   * second read (QCN14): a list or a newsletter, or a notice or a machine. A row only where the
   * count's scope is `everything` (QCN52), said as what it is; left out and counted otherwise.
   */
  readonly sender?: "list" | "automated" | undefined;
  /**
   * When mail to them first bounced, where a delivery failure naming them came in after the last
   * mail they sent (OWN80): their address likely no longer takes mail.
   */
  readonly bouncedSince?: number | undefined;
}

/**
 * How long a row's meetings ran and in what form (OWN59): the minutes only where every meeting
 * counted has its end, and how many had a video link and how many only a place.
 */
interface MeetingTime {
  readonly minutes: number | undefined;
  readonly video: number;
  readonly place: number;
}

function timeOf(meetings: readonly MeetingRow[]): MeetingTime {
  return {
    minutes: meetings.every(({ minutes }) => minutes !== undefined)
      ? meetings.reduce((sum, { minutes }) => sum + (minutes ?? 0), 0)
      : undefined,
    video: meetings.filter(({ mode }) => mode === "video").length,
    place: meetings.filter(({ mode }) => mode === "place").length,
  };
}

export interface LeftOut {
  readonly own_domain: number;
  readonly one_way: number;
  /**
   * People who wrote to them and were never written to or met, left out where the count's scope is
   * `in_touch` (QCN52). Undefined or 0 otherwise.
   */
  readonly first_time?: number | undefined;
  readonly lists: number;
  readonly merged: number;
  readonly cancelled: number;
  readonly declined: number;
  readonly all_day: number;
}

/**
 * How many people each way a thread has gone quiet (QCN1), counted over every row before the most
 * a read hands back: their last word unanswered by the person, and the person's last word
 * unanswered by them, each at least `quietAfterMs` old; and of the first, how many never had a
 * mail from the person.
 */
export interface QuietKinds {
  readonly owed: number;
  readonly unanswered: number;
  readonly firstTime: number;
  /**
   * Lists, newsletters, notices and machines whose last mail has no answer from them, counted apart
   * from `owed`, where the count's scope is `everything` (QCN52). Undefined or 0 otherwise.
   */
  readonly senders?: number | undefined;
}

export interface Roster {
  readonly rows: readonly RosterRow[];
  readonly quiet: QuietKinds;
  /** Everyone counted, before the most a read hands back. */
  readonly people: number;
  readonly totals: {
    readonly messages: number;
    readonly sent: number;
    readonly received: number;
    readonly meetings: number;
  };
  readonly leftOut: LeftOut;
}

export interface RosterInput {
  readonly mail?: readonly MailRow[] | undefined;
  readonly meetings?: readonly MeetingRow[] | undefined;
  /** Their own addresses, lower case. Those their sent mail came from are added. */
  readonly own?: readonly string[] | undefined;
  /**
   * Their organisation's domains as their account's own sign-in proves them (decision OWN98): a
   * work or school account's domain the provider names (Google's `hd`, a Microsoft work tenant's
   * sign-in), and only one at which an address of theirs stands. Never an address's domain, and
   * never read from a list of free-mail names: a yahoo.co.in or bigpond.com user's strangers were
   * counted as their colleagues. Left out, none: nobody is left out or marked a colleague by domain.
   */
  readonly ownDomains?: readonly string[] | undefined;
  readonly split?: number | undefined;
  readonly windows?: readonly RosterWindow[] | undefined;
  /**
   * Where the stretch read whole up to today begins (`core/records/reach.ts`): a thread waits on
   * them only where its newest message is inside it, since an answer after it could not be seen
   * otherwise. Undefined: nothing read reaches today, and no thread is said to wait.
   */
  readonly liveFrom: number | undefined;
  /**
   * The moment before which a last word left unanswered counts as gone quiet (QCN1): now less
   * `records.quietAfterDays`. Undefined: none is counted as quiet.
   */
  readonly quietBefore?: number | undefined;
  readonly group: "person" | "domain";
  /** Only these, where given: by domain or by address, never by a word. */
  readonly match?:
    | {
        readonly domains?: readonly string[] | undefined;
        readonly addresses?: readonly string[] | undefined;
      }
    | undefined;
  readonly most?: number | undefined;
  /**
   * `include`: people on their own domain are counted, each a row of their own, as anyone they
   * deal with (decision OWN80), for a question about colleagues they stopped writing to or
   * copying. Lists stay apart. Left out, their own domain is left out and counted, as before.
   */
  readonly team?: "include" | undefined;
  /**
   * Whom a count of who went quiet includes (QCN52): `in_touch` leaves out who only wrote, counted;
   * `everything` makes a row of each list, newsletter, notice and machine, said as one; `anyone`,
   * or none given, is the count as it was before the question (QCN1).
   */
  readonly scope?: QuietScope | undefined;
}

/** The most rows a read hands back. */
export const rosterMost = 60;

/**
 * A name as two names are matched: lower case, letters and digits, its words in an order of their
 * own. Only a name of two words or more, so "Support" at one company is never two people made one.
 */
function nameKey(name: string | undefined) {
  if (name === undefined) return undefined;
  const words = name
    .normalize("NFKC")
    .toLowerCase()
    .split(/[^\p{L}\p{M}\p{N}]+/u)
    .filter((word) => word.length > 0)
    .toSorted();
  return words.length < 2 ? undefined : words.join(" ");
}

interface Tally {
  addresses: Set<string>;
  names: Map<string, number>;
  sentThreads: Set<string>;
  receivedThreads: Set<string>;
  sentMessages: number;
  receivedMessages: number;
  threads: Set<string>;
  beforeThreads: Set<string>;
  sinceThreads: Set<string>;
  beforeMessages: number;
  sinceMessages: number;
  windowThreads: Map<string, Set<string>>;
  windowMessages: Map<string, number>;
  windowMeetings: Map<string, number>;
  first: number | undefined;
  last: number | undefined;
  lastSent: number | undefined;
  lastReceived: number | undefined;
  meetings: Set<string>;
  meetingRows: MeetingRow[];
  meetingsBefore: number;
  meetingsSince: number;
  lastMeeting: number | undefined;
  /** A message from them a person wrote to them, by its own headers (QCN2). */
  personal: boolean;
  /** Their messages that came in to a list or as a newsletter, counted only under `everything`. */
  listedIn: number;
  /** Their newest thread, for the subject a row shows where none waits. */
  newestThread: { readonly id: string; readonly at: number } | undefined;
}

function freshTally(): Tally {
  return {
    addresses: new Set(),
    names: new Map(),
    sentThreads: new Set(),
    receivedThreads: new Set(),
    sentMessages: 0,
    receivedMessages: 0,
    threads: new Set(),
    beforeThreads: new Set(),
    sinceThreads: new Set(),
    beforeMessages: 0,
    sinceMessages: 0,
    windowThreads: new Map(),
    windowMessages: new Map(),
    windowMeetings: new Map(),
    first: undefined,
    last: undefined,
    lastSent: undefined,
    lastReceived: undefined,
    meetings: new Set(),
    meetingRows: [],
    meetingsBefore: 0,
    meetingsSince: 0,
    lastMeeting: undefined,
    personal: false,
    listedIn: 0,
    newestThread: undefined,
  };
}

const earlier = (a: number | undefined, b: number) =>
  a === undefined || b < a ? b : a;
const later = (a: number | undefined, b: number) =>
  a === undefined || b > a ? b : a;

/**
 * Who each address is counted as: itself, or another address at the same domain whose shown name
 * is the same, so one person writing from two addresses is one row. Returns the merged count too.
 */
function mergedAddresses(
  namesByAddress: ReadonlyMap<string, string>,
  messagesOf: (address: string) => number
) {
  const into = new Map<string, string>();
  const firstOf = new Map<string, string>();
  let merged = 0;
  // The address with the most mail is the one the others are counted as.
  const ordered = [...namesByAddress.keys()].toSorted(
    (a, b) => messagesOf(b) - messagesOf(a) || a.localeCompare(b)
  );
  for (const address of ordered) {
    const key = nameKey(namesByAddress.get(address));
    if (key === undefined) continue;
    const place = `${key}\u0000${domainOfAddress(address)}`;
    const first = firstOf.get(place);
    if (first === undefined) {
      firstOf.set(place, address);
    } else {
      into.set(address, first);
      merged += 1;
    }
  }
  return { into, merged };
}

/** The later of a thread kept and one more, by when its message came. */
function newer(
  kept: { at: number; thread: string } | undefined,
  at: number,
  thread: string
) {
  return kept === undefined || at > kept.at ? { at, thread } : kept;
}

/** Whether a row went quiet at the split: no mail and no meeting since it. */
function quietSince(row: RosterRow) {
  return row.since?.messages === 0 && (row.meetingsSince ?? 0) === 0;
}

/**
 * Whether a row has gone quiet at the line one way (QCN1, QCN24): that last word, theirs
 * (`awaitingSince`) or the person's (`unansweredSince`), left unanswered since `quietBefore` or
 * earlier, and nothing either way since the line. Someone whose old thread ended with their word
 * but who was written with this week, or who answered the person's mail in a new thread, is still
 * in touch, and is neither counted nor ranked as gone quiet. None is, with no line.
 */
function quietAt(
  row: RosterRow,
  at: number | undefined,
  quietBefore: number | undefined
) {
  return (
    at !== undefined &&
    quietBefore !== undefined &&
    at <= quietBefore &&
    (row.last ?? at) <= quietBefore
  );
}

/**
 * Which way a row has gone quiet at the line, one way only, or none (QCN21, QCN24, QCN43): their
 * last word unanswered by the person (`owed`) or the person's unanswered by them (`unanswered`).
 * Where both are, the later word is the one the conversation stopped on, so a row is counted once:
 * a line that counted both ways had a list that could never say both of someone. Never their own team's row, and with a split never someone in touch since it (QCN49).
 * The one test the read line's counts, the rows' order and the answer's list all go by, so the line
 * and the list can never disagree.
 */
export function quietKindOf(
  row: RosterRow,
  quietBefore: number | undefined
): "owed" | "unanswered" | undefined {
  if (row.internal === true) return undefined;
  // With a split asked, someone who wrote or met since it is still in touch (QCN49): a row carries
  // its split (`since`) only where one was asked, so the line and the list both go by it.
  if (row.since !== undefined && !quietSince(row)) return undefined;
  const owed = quietAt(row, row.awaitingSince, quietBefore);
  const unanswered = quietAt(row, row.unansweredSince, quietBefore);
  if (owed && unanswered) {
    return (row.unansweredSince ?? 0) > (row.awaitingSince ?? 0)
      ? "unanswered"
      : "owed";
  }
  return owed ? "owed" : unanswered ? "unanswered" : undefined;
}

/** Whether a row has gone quiet at the line either way (QCN21, QCN24): `quietKindOf`'s. */
function goneQuiet(row: RosterRow, quietBefore: number | undefined) {
  return quietKindOf(row, quietBefore) !== undefined;
}

/** A first-time sender gone quiet at the line (QCN21): they wrote, and have no answer from them. */
export function owedFirstTime(row: RosterRow, quietBefore: number | undefined) {
  return row.firstTime === true && goneQuiet(row, quietBefore);
}

/**
 * The rows a read hands back, from every row in its order (QCN21). Where there are more than
 * `most`, with a split or none (QCN49: a split cut a first-time sender gone quiet that its line
 * counted from the rows, so the list could not name them), up to half of them are kept for the
 * first-time senders gone quiet, newest first, and the rest for everyone else in the order, either
 * side filling what the other leaves; kept in the order, so anyone they wrote to still comes first.
 * A list, a notice or a machine, a row only where the count includes everything (QCN52), sorts
 * after every person, so a mailbox with more people than `most` cut every one of them, though the
 * person chose to see them (QCN72): up to a quarter of `most` is kept for them first, newest first,
 * still after the people in the order. Only what is handed back: every count stays over every row.
 */
export function handedBack(
  sorted: readonly RosterRow[],
  input: {
    readonly most: number;
    readonly split: number | undefined;
    readonly quietBefore: number | undefined;
  }
): readonly RosterRow[] {
  const most = Math.max(0, input.most);
  if (sorted.length <= most) {
    return sorted.slice(0, most);
  }
  const senders = new Set(
    sorted
      .filter((row) => row.sender !== undefined)
      .slice(0, Math.floor(most / 4))
  );
  const rest = sorted.filter((row) => !senders.has(row));
  const room = most - senders.size;
  const share = new Set(
    rest
      .filter((row) => owedFirstTime(row, input.quietBefore))
      .slice(0, Math.floor(room / 2))
  );
  const kept = new Set([
    ...senders,
    ...share,
    ...rest.filter((row) => !share.has(row)).slice(0, room - share.size),
  ]);
  return sorted.filter((row) => kept.has(row));
}

/**
 * The rows an answer lists (QCN33): those gone quiet at the line either way (`quietKindOf`, the
 * test the read line counts by, QCN43), never their own team's, in the rows' order with QCN21's
 * share for first-time senders, at most `most`, with a split too. With a split, who has been in
 * touch since it is not gone quiet, by the same test (QCN49); a split on the read's own first day
 * is no split (`tally`): on 2026-12-03 a count asked so listed nobody while its line counted 42. `quiet` is every row gone quiet, past the list's own too: a worker that ranks only
 * these answers who went quiet, and one that ranks anyone else answers another ask of the same
 * count, whose ranking stands (QCN40). None where nobody went quiet: the worker's own ranking then
 * stands.
 */
export function listedOf(
  rows: readonly RosterRow[],
  input: {
    readonly most: number;
    readonly split: number | undefined;
    readonly quietBefore: number | undefined;
  }
) {
  const quiet = rows.filter((row) => goneQuiet(row, input.quietBefore));
  return { quiet, listed: handedBack(quiet, input) };
}

/**
 * The roster. Mail and meetings may be given together; with mail read, anyone they never wrote to
 * and never met is left out as one-way.
 */
export function rosterOf(input: RosterInput): Roster {
  const mail = input.mail ?? [];
  const meetings = input.meetings ?? [];
  const own = new Set(
    [
      ...(input.own ?? []),
      ...mail.flatMap((row) =>
        row.direction === "sent" && row.from !== undefined ? [row.from] : []
      ),
    ].map((address) => address.toLowerCase())
  );
  const ownAt = new Set([...own].map(domainOfAddress));
  const ownDomains = new Set(
    (input.ownDomains ?? [])
      .map((domain) => domain.toLowerCase())
      .filter((domain) => ownAt.has(domain))
  );
  const windows = input.windows ?? [];
  const inWindow = (at: number) =>
    windows.filter((window) => at >= window.from && at <= window.until);
  const left = {
    own_domain: new Set<string>(),
    lists: new Set<string>(),
    cancelled: 0,
    declined: 0,
    all_day: 0,
  };
  // Each address's shown name, as its mail most often shows it, for telling one person apart.
  const shownNames = new Map<string, Map<string, number>>();
  const nameSeen = (address: string, name: string | undefined) => {
    if (name === undefined) return;
    const counts = shownNames.get(address) ?? new Map<string, number>();
    counts.set(name, (counts.get(name) ?? 0) + 1);
    shownNames.set(address, counts);
  };
  const team = input.team === "include";
  const scope = input.scope ?? quietScopeBefore;
  const everything = scope === "everything";
  const outside = (address: string) => {
    if (own.has(address)) return false;
    if (!team && ownDomains.has(domainOfAddress(address))) {
      left.own_domain.add(address);
      return false;
    }
    return true;
  };
  // Each address a delivery failure named, and when (OWN80), only on the notice's own proof that
  // it is about their mail (OWN97, sb-fix-1 F15): it went to an address of theirs, it answers a
  // message of their own sent mail by that message's Message-ID, and that message went to the
  // address it names, before it came. A genuine notice of someone else's mail, replayed to them with
  // a contact's address written in, names nobody. The notice itself is one-way.
  const sentById = new Map<string, MailRow[]>();
  for (const row of mail) {
    if (row.direction !== "sent" || row.messageId === undefined) continue;
    sentById.set(row.messageId, [...(sentById.get(row.messageId) ?? []), row]);
  }
  const bounces = new Map<string, number[]>();
  for (const row of mail) {
    if (row.bounced === undefined) continue;
    if (!(row.bounceTo ?? []).some((address) => own.has(address))) continue;
    const answered = (row.bounceRefersTo ?? []).flatMap(
      (id) => sentById.get(id) ?? []
    );
    for (const address of row.bounced) {
      if (
        !answered.some(
          (sent) => sent.at < row.at && sent.counterparts.includes(address)
        )
      ) {
        continue;
      }
      bounces.set(address, [...(bounces.get(address) ?? []), row.at]);
    }
  }
  const counted = mail.filter((row) => {
    if (!row.listed) return true;
    // Under `everything`, a list's or a newsletter's mail that came in is counted, its sender a row
    // said as one (QCN52); what they sent to a list stays apart.
    if (everything && row.direction === "received") return true;
    for (const address of row.counterparts) left.lists.add(address);
    return false;
  });
  // Every address an unlisted message went between, so a list's sender is told apart.
  const inUnlisted = new Set<string>();
  const messagesWith = new Map<string, number>();
  for (const row of counted) {
    for (const address of row.counterparts) {
      inUnlisted.add(address);
      messagesWith.set(address, (messagesWith.get(address) ?? 0) + 1);
      if (outside(address)) nameSeen(address, row.names[address]);
    }
  }
  const held = meetings.filter((meeting) => {
    if (meeting.cancelled) {
      left.cancelled += 1;
      return false;
    }
    if (meeting.declined) {
      left.declined += 1;
      return false;
    }
    if (meeting.allDay) {
      left.all_day += 1;
      return false;
    }
    return true;
  });
  const mostShown = new Map(
    [...shownNames].map(([address, counts]) => [
      address,
      [...counts].toSorted((a, b) => b[1] - a[1])[0]?.[0] ?? "",
    ])
  );
  const { into, merged } = mergedAddresses(
    mostShown,
    (address) => messagesWith.get(address) ?? 0
  );
  const keyOf = (address: string) => {
    const person = into.get(address) ?? address;
    if (input.group === "person") return person;
    const domain = domainOfAddress(person);
    return freeMail.has(domain) ? person : domain;
  };
  const tallies = new Map<string, Tally>();
  const tallyOf = (address: string) => {
    const key = keyOf(address);
    const tally = tallies.get(key) ?? freshTally();
    tallies.set(key, tally);
    tally.addresses.add(address);
    const name = mostShown.get(address);
    if (name !== undefined && name !== "") {
      tally.names.set(name, (tally.names.get(name) ?? 0) + 1);
    }
    return tally;
  };
  // Each thread's messages in time order, for what is still waiting on them.
  const threads = new Map<string, MailRow[]>();
  for (const row of counted) {
    const list = threads.get(row.threadId) ?? [];
    list.push(row);
    threads.set(row.threadId, list);
    const people = new Set(
      row.counterparts.filter(outside).map((address) => tallyOf(address))
    );
    for (const tally of people) {
      tally.threads.add(row.threadId);
      if (tally.newestThread === undefined || row.at > tally.newestThread.at) {
        tally.newestThread = { id: row.threadId, at: row.at };
      }
      // A delivery notice is a machine's, whoever it names (OWN80), and a list's mail no person's.
      if (
        row.direction === "received" &&
        !row.automated &&
        !row.broadcast &&
        !row.listed &&
        row.bounced === undefined
      ) {
        tally.personal = true;
      }
      if (row.direction === "received" && row.listed) tally.listedIn += 1;
      if (row.direction === "sent") {
        tally.sentThreads.add(row.threadId);
        tally.sentMessages += 1;
        tally.lastSent = later(tally.lastSent, row.at);
      } else {
        tally.receivedThreads.add(row.threadId);
        tally.receivedMessages += 1;
        tally.lastReceived = later(tally.lastReceived, row.at);
      }
      if (input.split !== undefined) {
        if (row.at < input.split) {
          tally.beforeThreads.add(row.threadId);
          tally.beforeMessages += 1;
        } else {
          tally.sinceThreads.add(row.threadId);
          tally.sinceMessages += 1;
        }
      }
      for (const window of inWindow(row.at)) {
        const set = tally.windowThreads.get(window.label) ?? new Set<string>();
        set.add(row.threadId);
        tally.windowThreads.set(window.label, set);
        tally.windowMessages.set(
          window.label,
          (tally.windowMessages.get(window.label) ?? 0) + 1
        );
      }
      tally.first = earlier(tally.first, row.at);
      tally.last = later(tally.last, row.at);
    }
  }
  // Their own team's meetings alone, on their own domain, in a row of its own (OWN59).
  const teamTally = freshTally();
  let teamDomain: string | undefined;
  for (const meeting of held) {
    const outsiders = meeting.attendees.filter(outside);
    const colleague = meeting.attendees.find(
      (address) => !own.has(address) && ownDomains.has(domainOfAddress(address))
    );
    const people = new Set(outsiders.map((address) => tallyOf(address)));
    if (outsiders.length === 0 && colleague !== undefined) {
      teamDomain ??= domainOfAddress(colleague);
      people.add(teamTally);
    }
    for (const tally of people) {
      // One meeting held is one meeting, however many of them were asked to it.
      if (tally.meetings.has(meeting.id)) continue;
      tally.meetings.add(meeting.id);
      tally.meetingRows.push(meeting);
      if (input.split !== undefined) {
        if (meeting.at < input.split) tally.meetingsBefore += 1;
        else tally.meetingsSince += 1;
      }
      for (const window of inWindow(meeting.at)) {
        tally.windowMeetings.set(
          window.label,
          (tally.windowMeetings.get(window.label) ?? 0) + 1
        );
      }
      tally.lastMeeting = later(tally.lastMeeting, meeting.at);
      tally.first = earlier(tally.first, meeting.at);
      tally.last = later(tally.last, meeting.at);
    }
  }
  // A thread waits on them where its newest message is theirs, a person's (QCN2), and nothing of
  // the person's follows, inside the stretch read whole up to today. One whose newest message is the
  // person's own, with nothing after it, waits on those it went to (QCN1).
  const awaiting = new Map<Tally, { at: number; thread: string }>();
  const unanswered = new Map<Tally, { at: number; thread: string }>();
  const subjects = new Map<string, string>();
  const readMail = counted.length > 0;
  // Who no person writes to them from (QCN2): with mail read, they never wrote to them or met them,
  // and nothing of theirs that came in was a person's writing.
  const noPerson = (tally: Tally) =>
    readMail &&
    tally.sentMessages === 0 &&
    tally.meetings.size === 0 &&
    !tally.personal;
  // Under `everything` such a sender's own mail is their word in its thread, so the newsletter or
  // the seller they never answered is counted as waiting on them (QCN52). Never an auto-reply to the
  // person's own mail from someone they wrote to, which answers nothing as before.
  const machineWord = (row: MailRow) => {
    if (!everything || row.direction !== "received") return false;
    if (row.bounced !== undefined || row.from === undefined) return false;
    const tally = tallies.get(keyOf(row.from));
    return tally !== undefined && noPerson(tally);
  };
  for (const [thread, list] of threads) {
    const ordered = list.toSorted((a, b) => a.at - b.at);
    const named = ordered.findLast((row) => row.subject !== undefined);
    if (named?.subject !== undefined) subjects.set(thread, named.subject);
    // The newest word a person wrote: an auto-reply or a delivery notice after the person's own
    // mail answers nothing (QCN2); a person's reply to all does (qcn-check).
    const newest = ordered.findLast(
      (row) =>
        row.direction === "sent" ||
        (!row.automated && row.bounced === undefined) ||
        machineWord(row)
    );
    if (newest === undefined) continue;
    if (input.liveFrom === undefined || newest.at < input.liveFrom) continue;
    if (newest.direction === "sent") {
      const people = new Set(
        newest.counterparts
          .filter(outside)
          .flatMap((address) => tallies.get(keyOf(address)) ?? [])
      );
      for (const tally of people) {
        unanswered.set(tally, newer(unanswered.get(tally), newest.at, thread));
      }
      continue;
    }
    const from = newest.from;
    if (from === undefined || !outside(from)) continue;
    const tally = tallies.get(keyOf(from));
    if (tally === undefined) continue;
    awaiting.set(tally, newer(awaiting.get(tally), newest.at, thread));
  }
  // The first failure naming any of a row's addresses after the last mail from them, if any.
  const bouncedSinceOf = (tally: Tally) => {
    const after = tally.lastReceived ?? -Infinity;
    return [...tally.addresses]
      .flatMap((address) => bounces.get(address) ?? [])
      .filter((when) => when > after)
      .toSorted((a, b) => a - b)[0];
  };
  let oneWay = 0;
  let firstOnly = 0;
  const rows: RosterRow[] = [];
  const windowsOf = (tally: Tally) =>
    windows.map((window) => {
      const time = timeOf(
        tally.meetingRows.filter(
          ({ at }) => at >= window.from && at <= window.until
        )
      );
      return {
        label: window.label,
        threads: tally.windowThreads.get(window.label)?.size ?? 0,
        messages: tally.windowMessages.get(window.label) ?? 0,
        meetings: tally.windowMeetings.get(window.label) ?? 0,
        minutes: time.minutes,
        video: time.video,
        place: time.place,
      };
    });
  for (const [key, tally] of tallies) {
    // Someone who only wrote to them is one of those they may owe a reply (QCN1) where a person
    // wrote it; a list, a notice or a machine stays left out and counted.
    const firstTime =
      readMail && tally.sentMessages === 0 && tally.meetings.size === 0;
    // A list or a newsletter, a notice or a machine (QCN2): a row of its own under `everything`,
    // said as what it is (QCN52); left out and counted otherwise, as before.
    const sender = !noPerson(tally)
      ? undefined
      : tally.listedIn > 0
        ? ("list" as const)
        : ("automated" as const);
    if (sender !== undefined && !everything) {
      oneWay += tally.addresses.size;
      continue;
    }
    // Under `in_touch`, someone they never wrote to or met is left out, counted (QCN52).
    if (firstTime && sender === undefined && scope === "in_touch") {
      firstOnly += 1;
      continue;
    }
    const waiting = awaiting.get(tally);
    const noAnswer = unanswered.get(tally);
    const subjectThread =
      waiting?.thread ?? noAnswer?.thread ?? tally.newestThread?.id;
    const name = [...tally.names].toSorted((a, b) => b[1] - a[1])[0]?.[0];
    const [firstAddress = key] = [...tally.addresses].toSorted();
    // Before and since the split, only where one was asked.
    const split =
      input.split === undefined
        ? undefined
        : {
            before: {
              threads: tally.beforeThreads.size,
              messages: tally.beforeMessages,
            },
            since: {
              threads: tally.sinceThreads.size,
              messages: tally.sinceMessages,
            },
          };
    rows.push({
      key,
      domain: domainOfAddress(firstAddress),
      name: input.group === "domain" && !key.includes("@") ? undefined : name,
      addresses: [...tally.addresses].toSorted(),
      sent: { threads: tally.sentThreads.size, messages: tally.sentMessages },
      received: {
        threads: tally.receivedThreads.size,
        messages: tally.receivedMessages,
      },
      threads: tally.threads.size,
      before: split?.before,
      since: split?.since,
      meetingsBefore: split === undefined ? undefined : tally.meetingsBefore,
      meetingsSince: split === undefined ? undefined : tally.meetingsSince,
      windows: windowsOf(tally),
      first: tally.first,
      last: tally.last,
      lastSent: tally.lastSent,
      lastReceived: tally.lastReceived,
      awaitingSince: waiting?.at,
      unansweredSince: noAnswer?.at,
      firstTime: firstTime && sender === undefined ? true : undefined,
      sender,
      subject:
        subjectThread === undefined ? undefined : subjects.get(subjectThread),
      thread: subjectThread,
      meetings: tally.meetings.size,
      lastMeeting: tally.lastMeeting,
      ...timeOf(tally.meetingRows),
      bouncedSince: bouncedSinceOf(tally),
      colleague:
        team && ownDomains.has(domainOfAddress(firstAddress))
          ? true
          : undefined,
    });
  }
  const domains = new Set(
    (input.match?.domains ?? []).map((domain) => domain.toLowerCase())
  );
  const addresses = new Set(
    (input.match?.addresses ?? []).map((address) => address.toLowerCase())
  );
  const matching =
    domains.size === 0 && addresses.size === 0
      ? rows
      : rows.filter(
          (row) =>
            domains.has(row.domain) ||
            row.addresses.some(
              (address) =>
                addresses.has(address) || domains.has(domainOfAddress(address))
            )
        );
  // Someone they wrote to or met who has gone quiet at the line outranks one still in touch, ahead
  // of the longest-waiting reply (QCN21), with a split too (QCN43): the count already knows who
  // went quiet, and every one it counts must be among the rows it hands back before anyone else.
  const quietFirst = (a: RosterRow, b: RosterRow) =>
    goneQuiet(a, input.quietBefore) === goneQuiet(b, input.quietBefore)
      ? 0
      : goneQuiet(a, input.quietBefore)
        ? -1
        : 1;
  const sorted = matching.toSorted((a, b) => {
    // A list, a notice or a machine, where `everything` made them rows, comes after every person,
    // newest first (QCN52).
    if ((a.sender !== undefined) !== (b.sender !== undefined)) {
      return a.sender === undefined ? -1 : 1;
    }
    if (a.sender !== undefined && b.sender !== undefined) {
      return (b.last ?? 0) - (a.last ?? 0);
    }
    // Someone they have written to or met before outranks someone who only wrote (QCN1), who go
    // by how recently they wrote.
    if ((a.firstTime === true) !== (b.firstTime === true)) {
      return a.firstTime === true ? 1 : -1;
    }
    if (a.firstTime === true && b.firstTime === true) {
      return (b.last ?? 0) - (a.last ?? 0);
    }
    const quiet = quietFirst(a, b);
    if (quiet !== 0) return quiet;
    const waitingA = a.awaitingSince;
    const waitingB = b.awaitingSince;
    if (waitingA !== undefined || waitingB !== undefined) {
      if (waitingA === undefined) return 1;
      if (waitingB === undefined) return -1;
      if (waitingA !== waitingB) return waitingA - waitingB;
    }
    if (input.split !== undefined && quietSince(a) !== quietSince(b)) {
      return quietSince(a) ? -1 : 1;
    }
    const weightA =
      (a.before?.threads ?? a.threads) + (a.meetingsBefore ?? a.meetings);
    const weightB =
      (b.before?.threads ?? b.threads) + (b.meetingsBefore ?? b.meetings);
    if (weightA !== weightB) return weightB - weightA;
    return (b.last ?? 0) - (a.last ?? 0);
  });
  // Their own team's row goes last, where no domain or address was asked for (OWN59).
  const teamRow: RosterRow | undefined =
    teamDomain === undefined || domains.size > 0 || addresses.size > 0
      ? undefined
      : {
          key: "internal",
          domain: teamDomain,
          name: undefined,
          addresses: [],
          sent: { threads: 0, messages: 0 },
          received: { threads: 0, messages: 0 },
          threads: 0,
          meetingsBefore:
            input.split === undefined ? undefined : teamTally.meetingsBefore,
          meetingsSince:
            input.split === undefined ? undefined : teamTally.meetingsSince,
          windows: windowsOf(teamTally),
          first: teamTally.first,
          last: teamTally.last,
          lastSent: undefined,
          lastReceived: undefined,
          awaitingSince: undefined,
          meetings: teamTally.meetings.size,
          lastMeeting: teamTally.lastMeeting,
          ...timeOf(teamTally.meetingRows),
          internal: true,
        };
  const quietBefore = input.quietBefore;
  // Counted by the same test the order, the rows handed back and the answer's list go by (QCN24,
  // QCN43): each row one way only, so the two counts add up to the people gone quiet.
  // A list, a notice or a machine gone quiet is counted apart from the people (QCN52).
  const owedAll = matching.filter(
    (row) => quietKindOf(row, quietBefore) === "owed"
  );
  const owed = owedAll.filter((row) => row.sender === undefined);
  return {
    quiet: {
      owed: owed.length,
      unanswered: matching.filter(
        (row) => quietKindOf(row, quietBefore) === "unanswered"
      ).length,
      firstTime: owed.filter((row) => row.firstTime === true).length,
      // Only where the scope can make such rows, so every other count keeps its shape.
      senders: everything ? owedAll.length - owed.length : undefined,
    },
    rows: [
      ...handedBack(sorted, {
        most: (input.most ?? rosterMost) - (teamRow === undefined ? 0 : 1),
        split: input.split,
        quietBefore,
      }),
      ...(teamRow === undefined ? [] : [teamRow]),
    ],
    people: matching.length,
    totals: {
      messages: counted.length,
      sent: counted.filter((row) => row.direction === "sent").length,
      received: counted.filter((row) => row.direction === "received").length,
      meetings: held.length,
    },
    leftOut: {
      own_domain: left.own_domain.size,
      one_way: oneWay,
      first_time: scope === "in_touch" ? firstOnly : undefined,
      lists: [...left.lists].filter((address) => !inUnlisted.has(address))
        .length,
      merged,
      cancelled: left.cancelled,
      declined: left.declined,
      all_day: left.all_day,
    },
  };
}

/**
 * Each contact joined to the mail they sent (A04's shape): when they last wrote to any of its
 * addresses, from the sent rows read, or undefined where none is in them. Every contact is listed,
 * never searched for by a word.
 */
export function lastMailedTo(
  contacts: readonly { readonly emails: readonly string[] }[],
  mail: readonly MailRow[]
): readonly (number | undefined)[] {
  const last = new Map<string, number>();
  for (const row of mail) {
    if (row.direction !== "sent") continue;
    for (const address of row.counterparts) {
      last.set(address, later(last.get(address), row.at));
    }
  }
  return contacts.map((contact) =>
    contact.emails.reduce<number | undefined>((found, email) => {
      const at = last.get(email.toLowerCase());
      return at === undefined ? found : later(found, at);
    }, undefined)
  );
}
