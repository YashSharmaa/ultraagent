/**
 * The meeting-prep brief (GAP-65, decision WT12): 30 minutes before a meeting with someone from
 * outside, or when they ask "prep me for my 2pm", one brief that fits a phone's screen. Who is
 * coming, the last email with each, the CRM's deal and last note (7G's read), one news item with
 * its link, and what is open with them. Every line is built here from what was read, with config's
 * words, and what could not be found is said in one line, never filled in. The invite's own words
 * are someone else's: its title and agenda are cleaned (`shownWords`) and never followed. Pure.
 */
import type { CalendarEvent } from "../ports/calendar";
import { shownWords } from "../monitors/check";
import { clockShown } from "../monitors/words";
import type { HelpCopy } from "./help";

/** One person coming, and the last email with them, when there was one. */
export interface PrepPerson {
  readonly name: string;
  readonly email: string;
  /** Their role, as the CRM records it. */
  readonly role?: string | undefined;
  readonly lastMail?:
    | {
        readonly subject?: string | undefined;
        /** Epoch ms. */
        readonly at: number;
      }
    | undefined;
}

/** The CRM's view of them, through 7G's read: the open deal and its last note. */
interface PrepDeal {
  readonly name: string;
  readonly stage?: string | undefined;
  readonly lastNote?: string | undefined;
}

interface PrepNews {
  readonly headline: string;
  readonly url: string;
}

/** What a prep brief is made of. `missing` names what was looked for and not found. */
export interface PrepParts {
  readonly meeting: {
    readonly title: string;
    readonly start: string;
    readonly location?: string | undefined;
    readonly agenda?: string | undefined;
  };
  readonly people: readonly PrepPerson[];
  readonly deal?: PrepDeal | undefined;
  readonly news?: PrepNews | undefined;
  /** Open with them: chasers waiting, replies owed. Two at most are shown. */
  readonly open: readonly string[];
  readonly missing: readonly ("mail" | "crm" | "news")[];
}

/** At most this many lines, so it fits a phone's screen (W-21). */
export const prepMostLines = 12;
const peopleShown = 4;

function fill(template: string, values: Readonly<Record<string, string>>) {
  return template.replaceAll(
    /\{\{(\w+)\}\}/gu,
    (_, key: string) => values[key] ?? ""
  );
}

function clockIn(at: number, zone: string) {
  return clockShown(
    new Intl.DateTimeFormat("en-GB", {
      timeZone: zone,
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).format(at)
  );
}

function dateIn(at: number, zone: string) {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    month: "short",
    day: "numeric",
  }).format(at);
}

/** "at 10:00 am, in 30 minutes", or "at 2:00 pm" when it is further off. */
function whenOf(start: number, now: number, zone: string) {
  const minutes = Math.round((start - now) / 60_000);
  const clock = `at ${clockIn(start, zone)}`;
  if (minutes > 0 && minutes <= 90)
    return `${clock}, in ${String(minutes)} minutes`;
  return clock;
}

const missingWords: Readonly<Record<PrepParts["missing"][number], string>> = {
  mail: "past email with them",
  crm: "a CRM record",
  news: "recent news",
};

/** The brief as it goes, at most `prepMostLines` lines. */
export function prepText(input: {
  readonly parts: PrepParts;
  readonly copy: HelpCopy;
  readonly zone: string;
  readonly now: number;
}) {
  const { parts, copy, zone, now } = input;
  const start = Date.parse(parts.meeting.start);
  const where = shownWords(parts.meeting.location, 60);
  const lines: string[] = [
    fill(copy.prepHead, {
      title: shownWords(parts.meeting.title, 80) ?? "Your meeting",
      when: Number.isNaN(start) ? "soon" : whenOf(start, now, zone),
      where: where === undefined ? "" : `, ${where}`,
    }),
  ];
  const shown = parts.people.slice(0, peopleShown);
  if (shown.length > 0) {
    const names = shown.map((person) =>
      person.role
        ? `${person.name} (${shownWords(person.role, 40) ?? ""})`
        : person.name
    );
    const more = parts.people.length - shown.length;
    lines.push(
      fill(copy.prepWho, {
        people:
          more > 0
            ? `${names.join(", ")} and ${String(more)} more`
            : names.join(", "),
      })
    );
  }
  for (const person of shown) {
    if (person.lastMail === undefined) continue;
    const subject = shownWords(person.lastMail.subject, 60);
    lines.push(
      fill(copy.prepLastMail, {
        who: person.name.split(" ")[0] ?? person.name,
        date: dateIn(person.lastMail.at, zone),
        subject: subject === undefined ? "" : `, "${subject}"`,
      })
    );
  }
  if (parts.deal) {
    const stage = shownWords(parts.deal.stage, 40);
    lines.push(
      fill(copy.prepDeal, {
        deal: shownWords(parts.deal.name, 60) ?? "Open deal",
        stage: stage === undefined ? "" : ` (${stage})`,
      })
    );
    const note = shownWords(parts.deal.lastNote, 120);
    if (note !== undefined) lines.push(fill(copy.prepNote, { note }));
  }
  if (parts.news) {
    lines.push(
      fill(copy.prepNews, {
        headline: `${shownWords(parts.news.headline, 100) ?? "a recent story"} ${parts.news.url}`,
      })
    );
  }
  const agenda = shownWords(parts.meeting.agenda, 120);
  if (agenda !== undefined) lines.push(fill(copy.prepAgenda, { agenda }));
  const open = parts.open
    .slice(0, 2)
    .flatMap((item) => shownWords(item, 80) ?? []);
  if (open.length > 0)
    lines.push(fill(copy.prepOpen, { items: open.join("; ") }));
  if (parts.missing.length > 0) {
    const what = parts.missing.map((each) => missingWords[each]);
    lines.push(
      fill(copy.prepMissing, {
        what:
          what.length > 1
            ? `${what.slice(0, -1).join(", ")} or ${what.at(-1) ?? ""}`
            : (what[0] ?? ""),
      })
    );
  }
  return lines.slice(0, prepMostLines).join("\n");
}

// Who is coming, from the invite -------------------------------------------------------------

/** The domain an address is at, lower case. */
export function domainOf(address: string) {
  return (address.split("@")[1] ?? "").toLowerCase().trim();
}

/** Mail providers whose addresses say nothing about which company someone is from. */
export const freeMail: ReadonlySet<string> = new Set([
  "gmail.com",
  "googlemail.com",
  "outlook.com",
  "hotmail.com",
  "live.com",
  "yahoo.com",
  "icloud.com",
  "me.com",
  "proton.me",
  "protonmail.com",
  "rediffmail.com",
]);

/** A name read from an address, written as a name: "neha.rao" is "Neha Rao" (WV1). */
function nameOfAddress(address: string) {
  const local = address.split("@")[0] ?? address;
  return local
    .replaceAll(/[._-]+/gu, " ")
    .replaceAll(/\d+/gu, " ")
    .trim()
    .replaceAll(/\s+/gu, " ")
    .replaceAll(/\b\p{Ll}/gu, (letter) => letter.toUpperCase());
}

/**
 * The people in a meeting other than them, and whether any is from outside: an address at another
 * company's domain than theirs. Two people on free mail are outside to each other, since nothing
 * says they share a company.
 */
export function attendeesOf(event: CalendarEvent, mine: ReadonlySet<string>) {
  const own = new Set(
    [...mine].map(domainOf).filter((domain) => !freeMail.has(domain))
  );
  const others = event.attendees
    .map((each) => each.toLowerCase().trim())
    .filter((each) => each.includes("@") && !mine.has(each));
  const unique = [...new Set(others)];
  const outside = unique.some((address) => {
    const domain = domainOf(address);
    return freeMail.has(domain) || !own.has(domain);
  });
  return {
    people: unique.map((email) => ({ email, name: nameOfAddress(email) })),
    outside,
  };
}

/** A company's name from its domain, for a news search: "northwind.example" is "Northwind". */
export function companyOf(domain: string) {
  const name = domain.split(".")[0] ?? domain;
  return name.length < 2
    ? undefined
    : name.replace(/^\p{Ll}/u, (letter) => letter.toUpperCase());
}
