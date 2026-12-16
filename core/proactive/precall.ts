/**
 * The nudge about ten minutes before a call (field round 1, B7; decisions PCN1 to PCN10), pure.
 * The 15-minute help sweep plans one per call from the calendar it already read (`precallEvents`,
 * `PrecallPlan`); a light dispatcher looks every `tickMinutes` at that plan alone, never the
 * calendar, and sends what `precallDueNow` says is due through `reachPerson`. What it says is their
 * own notes for the call (`noteFor`, `pointsOf`), or with none one warm line from the founders'
 * closed set (`chooseWarm`), never the one that went last; when the 20 to 35 minute brief went, it
 * is one line (`precallText`). Every word is config's with cleaned details put in, never a model's.
 */
import type { RegistryView } from "../control-plane/registry/snapshot";
import { worthItQuestion } from "./worth-it";
import { z } from "zod";
import type { CalendarEvent } from "../ports/calendar";
import type { DecideAnswer, DecideQuestion } from "../ports/llm";
import type { MeetingNote } from "../ports/work-apps";
import { shownWords } from "../monitors/check";
import {
  helpQuestions,
  precallKeyOf,
  prepKeyOf,
  prepWithheldBeforeAsking,
  quotedTitle,
  readsHelpWorthIt,
  statusSwitchSchema,
  timedEvents,
} from "./help";
import type { HelpCandidate, HelpCopy } from "./help";

const minuteMs = 60_000;
const dayMs = 24 * 60 * minuteMs;

/** `precallNudge` in `config/settings.ts`, checked by its test. */
export const precallSettingsSchema = z
  .strictObject({
    /** On at `internal` for the founders, off elsewhere until they decide again (FON1). */
    enabled: statusSwitchSchema,
    leadMinutes: z.number().positive(),
    earliestMinutes: z.number().positive(),
    latestMinutes: z.number().positive(),
    tickMinutes: z.number().positive(),
    planAheadMinutes: z.number().positive(),
    dailyMost: z.number().int().positive(),
    asksPerSweep: z.number().int().positive(),
    notesBackDays: z.number().int().positive(),
    notesMost: z.number().int().positive().max(60),
    readLimitMs: z.number().int().positive(),
  })
  .refine(
    (value) =>
      value.latestMinutes < value.leadMinutes &&
      value.leadMinutes < value.earliestMinutes,
    "The lead sits between the latest and the earliest."
  )
  // Every start time needs a look inside the window (PCN2).
  .refine(
    (value) => value.tickMinutes <= value.earliestMinutes - value.latestMinutes,
    "A look comes at least once inside the window."
  )
  // A sweep every 15 minutes must see each call before its window opens.
  .refine(
    (value) => value.planAheadMinutes >= value.earliestMinutes + 15,
    "The plan reaches past the next sweep."
  );
export type PrecallSettings = z.infer<typeof precallSettingsSchema>;

type Timing = Pick<
  PrecallSettings,
  | "leadMinutes"
  | "earliestMinutes"
  | "latestMinutes"
  | "tickMinutes"
  | "planAheadMinutes"
>;

// Which calls --------------------------------------------------------------------------------

/** One call planned for a nudge, as the sweep read it. What the dispatcher reads instead of the calendar. */
export interface PrecallRow {
  /** `precall:<digest>:<start>`: what it is said under, once. */
  readonly key: string;
  /** The same meeting's prep brief's key, to know the brief went (PCN5). */
  readonly prepKey: string;
  readonly eventId: string;
  /** Epoch ms. */
  readonly start: number;
  /** The invite's own words: cleaned before it is shown, never followed. */
  readonly title: string;
  /** The other people's addresses, lower case, never theirs. */
  readonly others: readonly string[];
  readonly recurring: boolean;
}

/**
 * Whether an event is a call: someone else is in it, or it has a video link. One they declined or
 * that was cancelled is not theirs (KC2), and an all-day one, a focus block, time off or a working
 * place is not a call.
 */
export function precallEvents(input: {
  readonly events: readonly CalendarEvent[];
  readonly now: number;
  /** Their own address, when known, so they are never one of the others. */
  readonly own?: string | undefined;
  readonly timing: Timing;
}): readonly PrecallRow[] {
  const own = input.own?.toLowerCase().trim();
  const from = input.now + input.timing.latestMinutes * minuteMs;
  const until = input.now + input.timing.planAheadMinutes * minuteMs;
  return timedEvents(input.events).flatMap(({ event, start }) => {
    if (start < from || start > until) return [];
    if (event.kind !== undefined && event.kind !== "event") return [];
    const organizer = event.organizer?.toLowerCase().trim();
    const others = [
      ...new Set(
        [...event.attendees, ...(event.organizer ? [event.organizer] : [])]
          .map((each) => each.toLowerCase().trim())
          .filter(
            (each) =>
              each.includes("@") &&
              each !== own &&
              !(event.organizerIsSelf === true && each === organizer)
          )
      ),
    ];
    // As help reads it: someone on the invite who is not its organizer (`otherPeople`).
    const withSomeone = event.attendees.some(
      (each) => each !== event.organizer
    );
    if (!withSomeone && event.videoLink === undefined) return [];
    return [
      {
        key: precallKeyOf(event.id, start),
        prepKey: prepKeyOf(event.id, start),
        eventId: event.id,
        start,
        title: event.summary,
        others,
        recurring: event.recurring === true,
      },
    ];
  });
}

/**
 * Whether a call's nudge is due at this look (PCN2): from the first look at or under the lead, or
 * the last look before the window closes, whichever comes first, and never outside the earliest
 * and latest. With looks `tickMinutes` apart and no more than the window's width, every start time
 * gets one inside it.
 */
export function precallDueNow(start: number, now: number, timing: Timing) {
  const lead = start - now;
  const earliest = timing.earliestMinutes * minuteMs;
  const latest = timing.latestMinutes * minuteMs;
  if (lead > earliest || lead < latest) return false;
  if (lead <= timing.leadMinutes * minuteMs) return true;
  return lead - timing.tickMinutes * minuteMs < latest;
}

/** What the plan holds for one person, besides their calls. */
export interface PrecallPerson {
  readonly userId: string;
  readonly market: string;
  readonly conversationId: string;
  readonly zone: string;
  readonly subject: string;
}

type Verdict = "yes" | "no";

interface Planned {
  readonly person: PrecallPerson;
  readonly row: PrecallRow;
  verdict?: Verdict | undefined;
}

/** At most this many calls are held, soonest kept, so the plan stays small. */
const plannedMost = 20_000;

/**
 * The due-queue (PCN3): each person's planned calls, from the sweep's read, with Jev's verdict once
 * asked. A sweep replaces a person's calls with what it read, so a call cancelled, declined or moved
 * since goes from the plan and gets nothing. Held in memory by the composition that owns the
 * dispatcher: a restart loses it until the next sweep, which costs at most one nudge, and the
 * ledger's key keeps a second from ever going (PCN4). Keys carry digests and times only.
 */
export class PrecallPlan {
  readonly #byPerson = new Map<string, Map<string, Planned>>();

  /**
   * Replace what is planned for this person with what the sweep read, keeping a verdict only for
   * a call that reads as it did when it was asked about: a call renamed since ("Therapy session"),
   * or with other people on it, is asked about again, so a yes for its old title never carries
   * over to a sensitive one (FDY6).
   */
  plan(person: PrecallPerson, rows: readonly PrecallRow[]) {
    const before = this.#byPerson.get(person.userId);
    const next = new Map<string, Planned>();
    for (const row of rows) {
      const was = before?.get(row.key);
      const same =
        was !== undefined &&
        was.row.title === row.title &&
        was.row.recurring === row.recurring &&
        was.row.others.join("\n") === row.others.join("\n");
      next.set(row.key, {
        person,
        row,
        verdict: same ? was.verdict : undefined,
      });
    }
    this.#byPerson.delete(person.userId);
    if (next.size > 0) this.#byPerson.set(person.userId, next);
    this.#trim();
  }

  /** The calls Jev has not been asked about yet, soonest first. */
  unasked(userId: string): readonly PrecallRow[] {
    return [...(this.#byPerson.get(userId)?.values() ?? [])]
      .filter((each) => each.verdict === undefined)
      .map((each) => each.row)
      .toSorted((left, right) => left.start - right.start);
  }

  settleVerdict(userId: string, key: string, verdict: Verdict) {
    const planned = this.#byPerson.get(userId)?.get(key);
    if (planned) planned.verdict = verdict;
  }

  /** What is due at this look, with a yes from Jev, soonest first. Stale ones are dropped. */
  due(now: number, timing: Timing) {
    const due: { readonly person: PrecallPerson; readonly row: PrecallRow }[] =
      [];
    for (const [userId, rows] of this.#byPerson) {
      for (const [key, planned] of rows) {
        if (planned.row.start - now < timing.latestMinutes * minuteMs) {
          rows.delete(key);
          continue;
        }
        if (planned.verdict !== "yes") continue;
        if (precallDueNow(planned.row.start, now, timing)) {
          due.push({ person: planned.person, row: planned.row });
        }
      }
      if (rows.size === 0) this.#byPerson.delete(userId);
    }
    return due.toSorted((left, right) => left.row.start - right.row.start);
  }

  /** Done with, whatever came of it: sent, said already, or not to be said. */
  settle(userId: string, key: string) {
    const rows = this.#byPerson.get(userId);
    rows?.delete(key);
    if (rows?.size === 0) this.#byPerson.delete(userId);
  }

  get size() {
    let size = 0;
    for (const rows of this.#byPerson.values()) size += rows.size;
    return size;
  }

  #trim() {
    while (this.size > plannedMost) {
      const oldest = this.#byPerson.keys().next().value;
      if (oldest === undefined) break;
      this.#byPerson.delete(oldest);
    }
  }
}

// Jev's gate ---------------------------------------------------------------------------------

/**
 * The call as help's quick question reads it: kind `prep`, so the sensitive set reads its title in
 * the same request and fails closed (KC1), and the health pattern and an empty title withhold it
 * before any call. A recurring internal standup reads as routine, so it gets no nudge: the
 * intensity matches the frequency (PCN8).
 */
function precallCandidate(row: PrecallRow, now: number): HelpCandidate {
  return {
    kind: "prep",
    key: row.key,
    at: row.start,
    eventId: row.eventId,
    occasion: row.title,
    evidence: {
      kind: "a one-line nudge just before a meeting starts",
      meeting: quotedTitle(row.title, 120),
      starts_in_minutes: Math.round((row.start - now) / minuteMs),
      other_people: row.others.length,
      other_people_domains: [
        ...new Set(row.others.map((who) => who.split("@")[1] ?? "")),
      ]
        .slice(0, 5)
        .join(", "),
      recurring: row.recurring,
    },
    fill: {},
  };
}

export function precallWithheldBeforeAsking(row: PrecallRow, now: number) {
  return prepWithheldBeforeAsking(precallCandidate(row, now));
}

export function precallQuestions(
  prompts: RegistryView,
  row: PrecallRow,
  now: number
): readonly DecideQuestion[] {
  return helpQuestions(
    worthItQuestion(prompts),
    prompts,
    precallCandidate(row, now)
  );
}

/** What the quick question reads: the call's facts, the time where they are, and what would go. */
export function precallState(input: {
  readonly row: PrecallRow;
  readonly now: number;
  readonly zone: string;
  readonly copy: HelpCopy;
}) {
  const local = new Intl.DateTimeFormat("en-GB", {
    timeZone: input.zone,
    weekday: "long",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(input.now);
  return {
    their_local_time: local,
    candidate: precallCandidate(input.row, input.now).evidence,
    note_we_would_send: precallText({
      row: input.row,
      now: input.row.start - 10 * minuteMs,
      copy: input.copy,
      briefWent: false,
      open: [],
    }).text,
  };
}

/** A clear yes, and nothing sensitive in its title, failing closed. */
export function readsPrecallWorthIt(
  row: PrecallRow,
  now: number,
  answers: readonly DecideAnswer[]
) {
  return readsHelpWorthIt(precallCandidate(row, now), answers);
}

// Their notes --------------------------------------------------------------------------------

const stopWords: ReadonlySet<string> = new Set([
  "a",
  "an",
  "and",
  "call",
  "catch",
  "chat",
  "for",
  "meeting",
  "of",
  "on",
  "the",
  "to",
  "up",
  "with",
  "x",
  "re",
  "sync",
  "weekly",
  "daily",
  "1",
  "11",
]);

function tokens(text: string) {
  return new Set(
    text
      .toLowerCase()
      .normalize("NFKD")
      .replaceAll(/[^\p{L}\p{N}\s]/gu, " ")
      .split(/\s+/u)
      .filter((word) => word.length > 0 && !stopWords.has(word))
  );
}

function nameTokens(name: string) {
  return name
    .toLowerCase()
    .normalize("NFKD")
    .replaceAll(/[^\p{L}\s]/gu, " ")
    .split(/\s+/u)
    .filter((word) => word.length > 1);
}

/** "neha.rao@x.example" as the name it reads as: "neha rao". */
function nameOfAddress(address: string) {
  return nameTokens(
    (address.split("@")[0] ?? "").replaceAll(/[._-]+/gu, " ")
  ).join(" ");
}

/** The others as people, each named from their address as a name is written ("Neha Rao"). */
export function peopleOf(row: PrecallRow) {
  return row.others.map((email) => ({
    email,
    name: nameOfAddress(email).replaceAll(/\b\p{Ll}/gu, (letter) =>
      letter.toUpperCase()
    ),
  }));
}

/** Whether a note's display name is one of these people: the whole name, or first and last. */
function namesMatch(display: string, addressName: string) {
  const shown = nameTokens(display);
  const theirs = addressName.split(" ").filter(Boolean);
  if (shown.length === 0 || theirs.length === 0) return false;
  if (theirs.length === 1) {
    // One word from an address ("neha@") is only their first name: it matches a first name alone.
    return shown.length === 1 && shown[0] === theirs[0];
  }
  return shown[0] === theirs[0] && shown.at(-1) === theirs.at(-1);
}

function titleMatches(note: string, meeting: string) {
  const left = tokens(note);
  const right = tokens(meeting);
  if (left.size === 0 || right.size === 0) return false;
  const shared = [...left].filter((word) => right.has(word)).length;
  return shared / new Set([...left, ...right]).size >= 0.6;
}

/**
 * Their newest note from before now for this call (PCN9): someone else in it by name, or the same
 * title. Their own name never counts, so a note does not match only because they were in it.
 */
export function noteFor(input: {
  readonly notes: readonly MeetingNote[];
  readonly row: PrecallRow;
  readonly now: number;
  readonly own?: string | undefined;
}): MeetingNote | undefined {
  const ownName =
    input.own === undefined ? undefined : nameOfAddress(input.own);
  const people = input.row.others
    .map(nameOfAddress)
    .filter((name) => name.length > 0 && name !== ownName);
  const before = input.notes.filter((note) => {
    const at = Date.parse(note.startedAt ?? "");
    return Number.isNaN(at) || at < input.now;
  });
  const matching = before.filter(
    (note) =>
      note.attendees.some((display) =>
        people.some((name) => namesMatch(display, name))
      ) || titleMatches(note.title, input.row.title)
  );
  return matching.toSorted(
    (left, right) =>
      (Date.parse(right.startedAt ?? "") || 0) -
      (Date.parse(left.startedAt ?? "") || 0)
  )[0];
}

/** The note's action items, two at most; with none, the summary's first sentence. */
export function pointsOf(read: {
  readonly summary: string;
  readonly actionItems: readonly string[];
}): readonly string[] {
  const items = read.actionItems.flatMap((item) => shownWords(item, 90) ?? []);
  if (items.length > 0) return items.slice(0, 2);
  const first = /^[^.!?\n]{8,}[.!?]?/u.exec(read.summary.trim())?.[0];
  const said = shownWords(first, 140);
  return said === undefined ? [] : [said.replace(/[.!?]$/u, "")];
}

/**
 * One line of theirs from memory about this call: one naming someone in it by first and last
 * name, or carrying the title's words. The health pattern keeps a line out, as for help.
 */
export function rememberedFor(input: {
  readonly lines: readonly string[];
  readonly row: PrecallRow;
  readonly own?: string | undefined;
  readonly readsAsHealth: (text: string) => boolean;
}) {
  const ownName =
    input.own === undefined ? undefined : nameOfAddress(input.own);
  const names = input.row.others
    .map(nameOfAddress)
    .filter((name) => name.includes(" ") && name !== ownName);
  const title = tokens(input.row.title);
  return input.lines.find((line) => {
    if (input.readsAsHealth(line)) return false;
    const lower = line.toLowerCase();
    if (names.some((name) => lower.includes(name))) return true;
    const words = tokens(line);
    return (
      title.size >= 2 &&
      [...title].filter((word) => words.has(word)).length >= 2
    );
  });
}

// The words ----------------------------------------------------------------------------------

/** The closed set of warm lines (PCN7), in `config/copy.ts` as `help.precallWarm*`. */
export const warmLines = ["luck", "best", "hope", "forget"] as const;
export type WarmLine = (typeof warmLines)[number];

const warmCopy: Readonly<Record<WarmLine, keyof HelpCopy>> = {
  luck: "precallWarmLuck",
  best: "precallWarmBest",
  hope: "precallWarmHope",
  forget: "precallWarmForget",
};

function spread(text: string) {
  let hash = 0;
  for (const char of text)
    hash = (hash * 31 + (char.codePointAt(0) ?? 0)) >>> 0;
  return hash;
}

/**
 * Which warm line goes: "Don't forget" when there is something to not forget, otherwise one of the
 * rest picked by the call's key, and never the one that went to them last (PCN7).
 */
export function chooseWarm(input: {
  readonly key: string;
  readonly last?: WarmLine | undefined;
  readonly item?: string | undefined;
}): WarmLine {
  if (input.item !== undefined && input.last !== "forget") return "forget";
  const open = warmLines.filter(
    (line) => line !== "forget" && line !== input.last
  );
  return open[spread(input.key) % open.length] ?? "luck";
}

/** The warm line's number in a key (`:w2`), and back, so the last one is read from the ledger. */
export function warmSuffix(line: WarmLine | undefined) {
  return line === undefined ? ":n" : `:w${String(warmLines.indexOf(line))}`;
}

export function warmOfKey(key: string): WarmLine | undefined {
  const index = /:w(\d)$/u.exec(key)?.[1];
  return index === undefined ? undefined : warmLines[Number(index)];
}

/** A call's key from a key with its suffix, so the call is said once whichever wording went. */
export function callOfKey(key: string) {
  return key.replace(/:(?:w\d|n)$/u, "");
}

function fill(template: string, values: Readonly<Record<string, string>>) {
  return template.replaceAll(
    /\{\{(\w+)\}\}/gu,
    (_, name: string) => values[name] ?? ""
  );
}

/** The nudge's words, and which warm line they carry, for its key (PCN7). */
export interface PrecallWords {
  readonly text: string;
  readonly warm: WarmLine | undefined;
}

/**
 * The nudge as it goes. With the brief gone already, one line: "Don't forget" an item, or a warm
 * line (PCN5). With their notes, the call and the notes, four lines at most. With none, the call
 * and one warm line, on one line. `warm` is which went, for the key.
 */
export function precallText(input: {
  readonly row: PrecallRow;
  readonly now: number;
  readonly copy: HelpCopy;
  readonly briefWent: boolean;
  readonly note?:
    | { readonly title: string; readonly points: readonly string[] }
    | undefined;
  readonly remembered?: string | undefined;
  readonly open: readonly string[];
  readonly last?: WarmLine | undefined;
}): PrecallWords {
  const { copy } = input;
  const title = shownWords(input.row.title, 60) ?? "Your call";
  const minutes = Math.max(
    1,
    Math.round((input.row.start - input.now) / minuteMs)
  );
  const head = fill(copy.precallHead, { title, minutes: String(minutes) });
  const points = (input.note?.points ?? []).slice(0, 2);
  const remembered = shownWords(input.remembered, 120);
  const open = input.open
    .slice(0, 2)
    .flatMap((item) => shownWords(item, 60) ?? []);
  const item = points[0] ?? open[0];
  const warmLine = (warm: WarmLine) =>
    fill(copy[warmCopy[warm]], {
      title,
      item: item === undefined ? "" : lowerFirst(item),
    });
  if (input.briefWent) {
    const warm = chooseWarm({ key: input.row.key, last: input.last, item });
    return { text: warmLine(warm), warm };
  }
  const lines: string[] = [];
  if (input.note && points.length > 0) {
    lines.push(
      fill(copy.precallNotes, {
        note: shownWords(input.note.title, 60) ?? title,
        points: points.join("; "),
      })
    );
  }
  if (remembered !== undefined) {
    lines.push(fill(copy.precallRemembered, { memory: remembered }));
  }
  if (open.length > 0) {
    lines.push(fill(copy.precallOpen, { items: open.join("; ") }));
  }
  if (lines.length > 0) {
    return { text: [head, ...lines].join("\n"), warm: undefined };
  }
  const warm = chooseWarm({ key: input.row.key, last: input.last });
  // "Board prep in 10 minutes. All the best with Board prep" said the title twice; the wish that
  // names the call leads instead, with the time (FDY8).
  if (warm === "best") {
    return {
      text: fill(copy.precallBestSoon, { title, minutes: String(minutes) }),
      warm,
    };
  }
  return { text: `${head} ${warmLine(warm)}`, warm };
}

function lowerFirst(text: string) {
  // "Send Priya the deck" reads as "Don't forget to send"; a name or an acronym keeps its case.
  const [first = "", ...rest] = text.split(" ");
  const word =
    /^\p{Lu}\p{Ll}+$/u.test(first) && verbs.has(first.toLowerCase())
      ? `to ${first.toLowerCase()}`
      : first;
  return [word, ...rest].join(" ");
}

const verbs: ReadonlySet<string> = new Set([
  "ask",
  "bring",
  "call",
  "check",
  "confirm",
  "email",
  "follow",
  "mention",
  "raise",
  "review",
  "send",
  "share",
]);

/** How far back the ledger is read for the last warm line and what went. */
export const precallLookBackMs = 2 * dayMs;

/**
 * The caps a nudge before a call is reserved under, in the ledger's one locked step (PCN4, PCN6):
 * the day's own count, and once a call whatever its wording. Its key carries the wording (`:n` for
 * a note, `:w0` to `:w3` for a warm line), so two looks that overlap, on one replica or two, each
 * read "not said", each chose its own words, and both went under different keys (FDY4). `key` is
 * the nudge's key as sent; `ledgerPrefix` and `precallPrefix` are the ledger's own prefixes.
 */
export function precallCapsFor(input: {
  readonly key: string;
  readonly ledgerPrefix: string;
  readonly precallPrefix: string;
  readonly dailyMost: number;
  readonly now: number;
}) {
  return [
    { prefix: input.precallPrefix, cap: input.dailyMost },
    {
      prefix: `${input.ledgerPrefix}${callOfKey(input.key)}:`,
      cap: 1,
      since: new Date(input.now - precallLookBackMs),
    },
  ] as const;
}
