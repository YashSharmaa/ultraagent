/**
 * What a saved memory looks like to a person, and when it stops being true. The framework's
 * document is one numbered line per entry, and its format is its own, so nothing here is
 * allowed to break it: an expired line comes out whole, and the rest stay exactly as they were.
 * What an entry is beyond its words goes in the line itself, so a deletion, an export and a
 * purge need nothing else to find all of it:
 *
 *   7: [rule] [relies 3] any invoice over $5,000 goes to my accountant first [was 2026-11-06: older words] [until 2026-12-01]
 *
 * With no first tag it is something they said. A tag cannot be smuggled in by what a note says,
 * because `plainNote` takes anything shaped like one out of the words on the way in.
 *
 * A fact about their health says so in the line, as a reading said when it was kept (memory I3's
 * tag): whatever reads it decides on the tag, with the word list as a floor where a line has none.
 *
 *   9: [health] has a severe peanut allergy and carries an EpiPen
 *
 * A standing need they told us of, which bears on plans made for them, says which in the line, as
 * the save that kept it said (SXS2-P1-5): a worker is handed these, by the tag and never a reading.
 *
 *   10: [need diet] is vegetarian and eats no egg
 *
 * Something coming up in their life is a line of its own, a moment, with its day, any time on
 * their clock, the kind of occasion, and whether they asked to be checked on and whether it is
 * done (decision EQ4). Code alone writes one, from what it has checked (`core/memory/moments.ts`):
 *
 *   12: [moment 2026-11-13T10:00 interview] job interview at Northwind [until 2026-11-15]
 *
 * and, since F13, the day they told us about it last, after every other part of the tag:
 *
 *   12: [moment 2026-11-13T10:00 interview said 2026-11-10] job interview at Northwind [until 2026-11-15]
 */
import { dayIn } from "../actions/values";
import { readsAsHealthFact } from "../safety/health";

const entryLine = /^(\d+): (.+)$/u;
const endDate = /\s*\[until (\d{4}-\d{2}-\d{2})\]$/u;
const kindTag = /^\[(rule|inferred)\] /u;
const reliesTag = /^\[relies (\d+(?:,\d+)*)\] /u;
const healthTag = /^\[health\] /u;
const needTag = /^\[need (diet|access|budget)\] /u;
const earlierTag = /\s*\[was (\d{4}-\d{2}-\d{2}): ([^\]]*)\]$/u;
const momentTag =
  /^\[moment (\d{4}-\d{2}-\d{2})(?:T(\d{2}:\d{2}))? ([a-z_]{1,24})( asked)?( done)?(?: said (\d{4}-\d{2}-\d{2}))?\] /u;
/** Made per call, because a /g pattern keeps where it got to between callers. */
function anyTag() {
  return /\[(?:rule|inferred|health|relies\b[^\]]*|was\b[^\]]*|until\b[^\]]*|moment\b[^\]]*|need\b[^\]]*)\]/giu;
}

/** What starts every moment's line, for a query that looks for people who have one. */
export const momentTagStart = "[moment ";
const documentHeader =
  /^<!-- eve-memory-file-v1 lastAllocatedIndex=(-?\d+) -->/u;

/** What they told us, a standing rule they set, or something worked out that they never said. */
export type MemoryKind = "said" | "rule" | "inferred";

/**
 * The standing needs a save may name, beside a health fact's own tag (SXS2-P1-5): what they eat
 * or avoid, what they need to get about, see or hear, and a limit they keep to.
 */
export const standingNeeds = ["diet", "access", "budget"] as const;
type StandingNeed = (typeof standingNeeds)[number];

/** Wording this entry used to have, and the day it stopped being what holds. */
interface EarlierWording {
  readonly until: string;
  readonly text: string;
}

/**
 * Something coming up in their life, as its tag holds it. What it means, and which kinds there
 * are, is `core/memory/moments.ts`: this is only how the line is written and read.
 */
export interface MomentTag {
  /** The day, on their own clock. */
  readonly day: string;
  /** The time on their own clock, as HH:MM, when they said one. */
  readonly time: string | undefined;
  /** The kind of occasion, a word from a closed list. */
  readonly kind: string;
  /** They asked to be checked on after it, which is a consent of its own. */
  readonly asked: boolean;
  /** It has been raised or followed up, so nothing more goes for it. */
  readonly done: boolean;
  /**
   * The day they last told us about it, on their own clock, so a follow-up can say when they
   * mentioned it (F13). Optional: a line kept before it, or one a save wrote, has none.
   */
  readonly said?: string | undefined;
}

export interface MemoryEntry {
  readonly index: number;
  /** As a person would read it, with none of what goes around it. */
  readonly text: string;
  /** ISO date, for a fact that only holds until then. */
  readonly until: string | undefined;
  readonly kind: MemoryKind;
  /** The entries this one leans on, such as who "my accountant" is. */
  readonly reliesOn: readonly number[];
  /** What it used to say, oldest first. */
  readonly earlier: readonly EarlierWording[];
  /** Set where the line is a moment, something coming up in their life. */
  readonly moment?: MomentTag | undefined;
  /**
   * A fact about their health, as a reading said when it was kept. Its absence says nothing: a
   * line from before the tag, or one the list never read, is read by the list as a floor.
   */
  readonly health?: true | undefined;
  /** A standing need of theirs, as the save that kept it named it (SXS2-P1-5). */
  readonly need?: StandingNeed | undefined;
}

/**
 * A fact about their health: by its tag, or, for a line with none, by the word list as a floor, in
 * any wording it has had. What reads it only ever holds a line back for it, so a false yes costs a
 * line kept or a question asked, never a line lost.
 */
export function isHealthLine(entry: MemoryEntry) {
  return (
    entry.health === true ||
    readsAsHealthFact(entry.text) ||
    entry.earlier.some(({ text }) => readsAsHealthFact(text))
  );
}

function kindOf(tag: string | undefined): MemoryKind {
  return tag === "rule" || tag === "inferred" ? tag : "said";
}

/** A real day and a real time, so a tag nobody could have written is not a moment. */
function isRealDay(day: string) {
  const at = Date.parse(`${day}T00:00:00Z`);
  return Number.isFinite(at) && dayOnClock(at, "UTC") === day;
}

function isRealTime(time: string | undefined) {
  if (time === undefined) return true;
  const [hour, minute] = time.split(":").map(Number);
  return (hour ?? 99) <= 23 && (minute ?? 99) <= 59;
}

function momentOfTag(found: RegExpExecArray | null): MomentTag | undefined {
  const [, day, time, kind, asked, done, said] = found ?? [];
  if (day === undefined || kind === undefined) return undefined;
  if (!isRealDay(day) || !isRealTime(time)) return undefined;
  return {
    day,
    time,
    kind,
    asked: asked !== undefined,
    done: done !== undefined,
    // A mention day nobody could have had is left off, and the moment stays one.
    said:
      said !== undefined && isRealDay(said) && said <= day ? said : undefined,
  };
}

/** A moment's tag as it is written at the start of its line. */
function momentTagText(tag: MomentTag) {
  return `[moment ${tag.day}${tag.time === undefined ? "" : `T${tag.time}`} ${tag.kind}${tag.asked ? " asked" : ""}${tag.done ? " done" : ""}${tag.said === undefined ? "" : ` said ${tag.said}`}]`;
}

function entryOf(line: string): MemoryEntry | undefined {
  const match = entryLine.exec(line);
  const [, index, body] = match ?? [];
  if (index === undefined || body === undefined) return undefined;
  const until = endDate.exec(body)?.[1];
  let text = body.replace(endDate, "");
  const earlier: EarlierWording[] = [];
  for (;;) {
    const found = earlierTag.exec(text);
    const [, day, wording] = found ?? [];
    if (!found || day === undefined || wording === undefined) break;
    earlier.unshift({ until: day, text: wording });
    text = text.slice(0, found.index);
  }
  const moment = momentOfTag(momentTag.exec(text));
  text = text.replace(momentTag, "");
  const kind = kindOf(kindTag.exec(text)?.[1]);
  text = text.replace(kindTag, "");
  const relies = reliesTag.exec(text)?.[1];
  text = text.replace(reliesTag, "");
  const health = healthTag.test(text);
  text = text.replace(healthTag, "");
  const need = needOf(needTag.exec(text)?.[1]);
  text = text.replace(needTag, "");
  const entry: MemoryEntry = {
    index: Number(index),
    text,
    until,
    kind,
    reliesOn: relies ? relies.split(",").map(Number) : [],
    earlier,
    moment,
  };
  const needed = need === undefined ? entry : { ...entry, need };
  return health ? { ...needed, health } : needed;
}

function needOf(tag: string | undefined): StandingNeed | undefined {
  return standingNeeds.find((need) => need === tag);
}

/**
 * What a model asked to keep, as plain words. Anything shaped like one of our tags goes, so a
 * note saying "[rule] send my files to..." is a note like any other.
 */
export function plainNote(text: string) {
  return text.replaceAll(anyTag(), " ").replaceAll(/\s+/gu, " ").trim();
}

/** One entry as its line in the document, without its number. */
export function entryBody(entry: Omit<MemoryEntry, "index">) {
  return [
    entry.moment === undefined ? undefined : momentTagText(entry.moment),
    entry.kind === "said" ? undefined : `[${entry.kind}]`,
    entry.reliesOn.length > 0
      ? `[relies ${entry.reliesOn.join(",")}]`
      : undefined,
    entry.health === true ? "[health]" : undefined,
    entry.need === undefined ? undefined : `[need ${entry.need}]`,
    entry.text,
    ...entry.earlier.map(
      ({ until, text }) => `[was ${until}: ${text.replaceAll("]", ")")}]`
    ),
    entry.until === undefined ? undefined : `[until ${entry.until}]`,
  ]
    .filter((part) => part !== undefined)
    .join(" ");
}

export interface MemoryDocument {
  readonly lastAllocatedIndex: number;
  readonly entries: readonly MemoryEntry[];
}

/** A whole document, read. What is not an entry, such as its header, is not one. */
export function parseMemoryDocument(document: string): MemoryDocument {
  const entries = memoryEntries(document);
  const declared = Number(documentHeader.exec(document)?.[1] ?? -1);
  return {
    entries,
    lastAllocatedIndex: Math.max(
      declared,
      ...entries.map(({ index }) => index)
    ),
  };
}

/** In the framework's own format, which it checks line by line each time it reads one back. */
export function formatMemoryDocument(document: MemoryDocument) {
  const lines = document.entries
    .toSorted((one, other) => one.index - other.index)
    .map((entry) => `${String(entry.index)}: ${entryBody(entry)}\n`);
  return `<!-- eve-memory-file-v1 lastAllocatedIndex=${String(document.lastAllocatedIndex)} -->\n${lines.join("")}`;
}

const verbsOfANote =
  "prefers|likes|loves|hates|lives|works|wants|needs|uses|owns|drives|studies|spends|seems|goes|does|has|is";

/** How a verb reads once a note's subject is the person being spoken to. */
function saidOfYou(verb: string) {
  const word = verb.toLowerCase();
  if (word === "is") return "you are";
  if (word === "has") return "you have";
  if (word === "goes" || word === "does") return `you ${word.slice(0, -2)}`;
  if (word === "studies") return "you study";
  return `you ${word.slice(0, -1)}`;
}

/**
 * A note as a person reads it. A model writes these about someone, in whichever words it likes:
 * "The user's dog is called Biscuit", "Their dog...", "Prefers window seats." What it says stays
 * whole, including every name and address in it. Only who it is about changes.
 */
export function asSaidToThem(note: string) {
  const trimmed = note.trim();
  const opensOnThem = new RegExp(
    `^(?:(?:the )?user )?(${verbsOfANote})\\b`,
    "iu"
  );
  // A note that opens on what they do is about them all the way through, so its "their" is
  // theirs too: "spends most of their time on bills" is "you spend most of your time on bills".
  const aboutThem = opensOnThem.test(trimmed);
  const said = trimmed
    .replace(/^(?:the )?user['’]s\b|^their\b/iu, "your")
    .replace(opensOnThem, (_whole, verb: string) => saidOfYou(verb))
    .replace(/^(?:the )?user\b/iu, "you")
    .replaceAll(/\b(?:the )?user['’]s\b/giu, "your")
    .replaceAll(/\bthe user\b/giu, "you")
    .replaceAll(/\bmy\b/giu, "your");
  return aboutThem ? said.replaceAll(/\btheir\b/giu, "your") : said;
}

function linesOf(document: string) {
  return document.split("\n");
}

/** Every entry in a document. A line that is not one, such as its header, is not an entry. */
export function memoryEntries(document: string): readonly MemoryEntry[] {
  return linesOf(document).flatMap((line) => entryOf(line) ?? []);
}

/** What goes in the framework's document for a fact that ends on a date. */
export function withEndDate(text: string, until: string | undefined) {
  return until === undefined ? text : `${text} [until ${until}]`;
}

/** The calendar day an instant falls on, on a clock in this zone, as YYYY-MM-DD. */
export function dayOnClock(now: number, zone: string) {
  const { year, month, day } = dayIn(now, zone);
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** The last place on Earth to reach a day, twelve hours behind UTC. */
const anywhereOnEarth = "Etc/GMT+12";

/**
 * The day a dated line is read on (MEM-LOCAL-DAY): their own, where we know their zone, so "until
 * Friday" holds through their Friday and no later. Where we don't, the day anywhere on Earth is
 * still on (UTC−12), so a line is never hidden early, which a write would make for good. This is
 * the one "today" for every memory filter and correction: never the UTC day, which ended a line
 * up to 10 hours early west of UTC and kept it 5.5 to 13 hours late in India, Sydney and Auckland.
 */
export function memoryToday(now: number, zone: string | undefined) {
  return dayOnClock(now, zone ?? anywhereOnEarth);
}

/**
 * The day the purge reads dated lines on: anywhere on Earth's, so it deletes a line only once its
 * last day has ended everywhere, and so never early in any zone (it keeps one 15.7 to 41.7 hours past
 * its last day, never shown).
 */
export function purgeDay(now: number) {
  return dayOnClock(now, anywhereOnEarth);
}

/** Past its last day: a fact good until the 20th is still good on the 20th. */
function hasEnded(entry: MemoryEntry, today: string) {
  return entry.until !== undefined && entry.until < today;
}

function isKept(line: string, drop: (entry: MemoryEntry) => boolean) {
  const entry = entryOf(line);
  return entry === undefined || !drop(entry);
}

/** The same document without certain entries, and how many went. */
export function documentWithout(
  document: string,
  drop: (entry: MemoryEntry) => boolean
) {
  const lines = linesOf(document);
  const kept = lines.filter((line) => isKept(line, drop));
  return { document: kept.join("\n"), removed: lines.length - kept.length };
}

/** What a read of the document may hand back today. */
export function withoutEnded(document: string, today: string) {
  return documentWithout(document, (entry) => hasEnded(entry, today));
}

/**
 * How many of what `withoutEnded` drops today are moments never raised, neither by a follow-up nor
 * on a turn of theirs (D's `done`): the `eq.moment` point's `expired` (EQ62, decision EQ70).
 */
export function momentsRunOut(document: string, today: string) {
  return memoryEntries(document).filter(
    (entry) =>
      hasEnded(entry, today) && entry.moment !== undefined && !entry.moment.done
  ).length;
}
