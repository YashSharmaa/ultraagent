/**
 * What a job read of their own calendar and mail, said by our code alone where every claim it made
 * was cut (decisions ORL1 to ORL3): which of theirs was read, how many items, and each item's own
 * title, day and time on their clock (for mail: its sender as shown, subject and day), the first
 * few and how many more. Only from our connector door's own record of each read
 * (`connectorReadSource`), never a worker's words, and nothing that judges: no "needs a reply", no
 * "you're free" beyond the times our own finder found. A list the read's own answer did not prove
 * whole is never said to hold nothing. Pure.
 */
import { connectorReadSource } from "../compute/work-out";
import type { RegistryView } from "../control-plane/registry/snapshot";
import type { RegisteredText } from "../ports/registered-text";
import type { EvidenceItem } from "../orchestration/report";
import { readWhen, whenRangeShownIn, whenShownIn } from "../safety/when-said";
import { languageKeyOf } from "../turn/language";
import { z } from "zod";
import { plainName, sayableSubject } from "./lines";

/** One read of theirs, as our connector door kept it. */
type OwnRead =
  | {
      readonly kind: "calendar";
      /** How many events it held, any the screen held back included. */
      readonly total: number;
      /** The calendar's own word that no event was left on another page (OWN217). */
      readonly whole: boolean;
      readonly items: readonly {
        readonly title: string;
        readonly start: string;
        readonly end: string | undefined;
      }[];
    }
  | {
      readonly kind: "free";
      readonly total: number;
      readonly whole: true;
      readonly items: readonly {
        readonly start: string;
        readonly end: string;
      }[];
    }
  | {
      readonly kind: "mail";
      readonly total: number;
      /** The mailbox's own word that the search handed over all it matched (OWN196). */
      readonly whole: boolean;
      readonly items: readonly {
        readonly from: string;
        readonly subject: string;
        readonly at: number | undefined;
      }[];
    };

const words = z.string().trim().min(1);

const eventSchema = z.looseObject({
  summary: words,
  start: words,
  end: z.string().nullish(),
});

const slotSchema = z.looseObject({ start: words, end: words });

const messageSchema = z.looseObject({
  threadId: words,
  from: z.string().nullish(),
  subject: z.string().nullish(),
  date: z.string().nullish(),
  receivedAt: z.number().nullish(),
});

const readSchema = z.looseObject({
  events: z.array(z.unknown()).optional(),
  slots: z.array(z.unknown()).optional(),
  found: z.boolean().optional(),
  messages: z.array(z.unknown()).optional(),
  /** Our finder's own keys (`findMeetingTimes`), which a site's slots have not. */
  insideEveryonesHours: z.boolean().optional(),
  unseenCalendars: z.array(z.string()).optional(),
  /** A chat's read (Slack, Teams) names its conversation; a mail search names none. */
  conversation: z.unknown().optional(),
  listed_whole: z.array(z.string()).optional(),
});

/**
 * A From line as the records' lines say a sender (`whoOf`, QCN5): a plain name where it has one,
 * else its address.
 */
function senderShown(from: string) {
  const parts = /^\s*"?([^"<]*?)"?\s*<([^>]*)>\s*$/u.exec(from);
  const name = parts?.[1]?.trim();
  if (plainName(name)) return name.trim();
  return (parts?.[2] ?? from).trim();
}

/** One read of theirs from its kept record, or undefined where it is no calendar or mail list. */
function ownReadOf(text: string): OwnRead | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  const read = readSchema.safeParse(parsed).data;
  if (read === undefined) return undefined;
  const whole = new Set(read.listed_whole ?? []);
  if (read.events !== undefined) {
    return {
      kind: "calendar",
      total: read.events.length,
      whole: whole.has("events"),
      items: read.events.flatMap((event) => {
        // A title said as a subject is (OWN2): on one line, cut at a word, none with a link.
        const shown = eventSchema.safeParse(event).data;
        const title = sayableSubject(shown?.summary);
        return shown === undefined || title === undefined
          ? []
          : [{ title, start: shown.start, end: shown.end ?? undefined }];
      }),
    };
  }
  // Our own finder's free times (`calendar-find-times`): every slot it found, so always whole.
  if (
    read.slots !== undefined &&
    read.found !== undefined &&
    read.insideEveryonesHours !== undefined &&
    read.unseenCalendars !== undefined
  ) {
    const items = read.slots.flatMap((slot) => {
      const shown = slotSchema.safeParse(slot).data;
      return shown === undefined
        ? []
        : [{ start: shown.start, end: shown.end }];
    });
    return { kind: "free", total: items.length, whole: true, items };
  }
  // A mail search's messages each carry their thread's id, one the screen held back included.
  const mail =
    read.messages !== undefined &&
    read.conversation === undefined &&
    read.messages.every(
      (message) => z.looseObject({ threadId: words }).safeParse(message).success
    );
  if (read.messages !== undefined && mail) {
    return {
      kind: "mail",
      total: read.messages.length,
      whole: whole.has("messages"),
      items: read.messages.flatMap((message) => {
        const shown = messageSchema.safeParse(message).data;
        const subject = sayableSubject(shown?.subject ?? undefined) ?? "";
        const from = shown?.from?.trim() ?? "";
        if (shown === undefined || (subject === "" && from === "")) return [];
        const at = shown.receivedAt ?? Date.parse(shown.date ?? "");
        return [
          {
            from: from === "" ? "" : senderShown(from),
            subject,
            at: Number.isFinite(at) ? at : undefined,
          },
        ];
      }),
    };
  }
  return undefined;
}

/** Every read of their calendar and mail on these items, as our connector door kept each. */
export function ownReadsIn(
  evidence: readonly EvidenceItem[]
): readonly OwnRead[] {
  return evidence.flatMap((item) => {
    if (item.kind !== "connector" || item.source !== connectorReadSource) {
      return [];
    }
    const read = ownReadOf(item.text);
    return read === undefined ? [] : [read];
  });
}

/** A day on their clock: "Wed 9 Dec". A date alone is its own day, in no zone. */
function dayShown(at: number, zone: string | undefined) {
  const when = readWhen(new Date(at).toISOString());
  if (when?.kind !== "once") return undefined;
  return whenShownIn({ ...when, minutes: undefined }, zone);
}

/** An event's or a slot's day and times on their clock, its zone named: "Wed 9 Dec, 10:00-10:30 am IST". */
function stretchShown(
  start: string,
  end: string | undefined,
  zone: string | undefined
) {
  const from = readWhen(start);
  if (from?.kind !== "once") return undefined;
  // An all-day event's date is a day of its own, on no clock (`whenShownIn` with no zone).
  if (from.minutes === undefined) return whenShownIn(from, undefined);
  const to = end === undefined ? undefined : readWhen(end);
  return whenRangeShownIn(from, to, zone);
}

/** The ids of the lines said, English first and then Hinglish, each a seed of its own. */
const lineIds = {
  calendar: [
    "message/own-records.calendar",
    "message/own-records.calendar-hinglish",
  ],
  calendarNone: [
    "message/own-records.calendar-none",
    "message/own-records.calendar-none-hinglish",
  ],
  free: ["message/own-records.free", "message/own-records.free-hinglish"],
  freeNone: [
    "message/own-records.free-none",
    "message/own-records.free-none-hinglish",
  ],
  mail: ["message/own-records.mail", "message/own-records.mail-hinglish"],
  mailNone: [
    "message/own-records.mail-none",
    "message/own-records.mail-none-hinglish",
  ],
  more: ["message/own-records.more", "message/own-records.more-hinglish"],
} as const;

/**
 * One of the seeded lines (ORL1), in English or, where they wrote in Hinglish, its Hinglish seed:
 * a kind's line with how many were read, or how many more past those listed.
 */
export function ownRecordsCountWords(
  prompts: RegistryView,
  line: "calendar" | "free" | "mail" | "more",
  hinglish: boolean,
  count: number
): RegisteredText {
  return prompts.text(lineIds[line][hinglish ? 1 : 0], { count });
}

/** The same for a read that held nothing: a whole list, or our finder's empty search. */
export function ownRecordsNoneWords(
  prompts: RegistryView,
  line: "calendarNone" | "freeNone" | "mailNone",
  hinglish: boolean
): RegisteredText {
  return prompts.text(lineIds[line][hinglish ? 1 : 0]);
}

/** Items of one kind read more than once, each said once, in the order first read. */
function distinct<T>(items: readonly T[], key: (item: T) => string) {
  const seen = new Set<string>();
  return items.filter((item) => {
    const its = key(item);
    if (seen.has(its)) return false;
    seen.add(its);
    return true;
  });
}

/**
 * How many items of these reads have no words to list (one the screen held back keeps none): the
 * most any one read held, since two reads of one window hold the same ones.
 */
function unlisted(
  reads: readonly { total: number; items: readonly unknown[] }[]
) {
  return Math.max(0, ...reads.map(({ total, items }) => total - items.length));
}

/**
 * The lines our code says of their own reads (ORL1): for each of their calendar, our finder's free
 * times and their mail that was read, its line with how many it read, then each item, the first
 * `most` and how many more. A read that held nothing is said so only where its list was proved
 * whole. Undefined where nothing here can be said, and the line before goes.
 */
export function ownReadLines(input: {
  readonly prompts: RegistryView;
  /** Their own words, for the language the lines are said in. */
  readonly request: string;
  readonly reads: readonly OwnRead[];
  /** Their zone, for every day and time; unknown, each time names its own offset. */
  readonly zone: string | undefined;
  /** The most items said of one kind; the rest are counted. */
  readonly most: number;
}): string | undefined {
  const { prompts, reads, zone, most } = input;
  const hinglish = languageKeyOf(input.request) === "hinglish";
  const counted = (
    line: "calendar" | "free" | "mail" | "more",
    count: number
  ) => ownRecordsCountWords(prompts, line, hinglish, count).text;
  const none = (line: "calendarNone" | "freeNone" | "mailNone") =>
    ownRecordsNoneWords(prompts, line, hinglish).text;
  const more = (count: number) => (count > 0 ? [counted("more", count)] : []);
  const blocks: string[] = [];
  const calendars = reads.flatMap((read) =>
    read.kind === "calendar" ? [read] : []
  );
  if (calendars.length > 0) {
    const events = distinct(
      calendars
        .flatMap((read) => read.items)
        .flatMap((event) => {
          const when = stretchShown(event.start, event.end, zone);
          return when === undefined
            ? []
            : [
                {
                  line: `• ${event.title}, ${when}`,
                  at: Date.parse(event.start),
                },
              ];
        })
        .toSorted((a, b) => (a.at || 0) - (b.at || 0)),
      ({ line }) => line
    );
    const total = events.length + unlisted(calendars);
    if (total > 0) {
      const said = events.slice(0, most);
      blocks.push(
        [
          counted("calendar", total),
          ...said.map(({ line }) => line),
          ...more(total - said.length),
        ].join("\n")
      );
    } else if (calendars.every((read) => read.whole)) {
      blocks.push(none("calendarNone"));
    }
  }
  const frees = reads.flatMap((read) => (read.kind === "free" ? [read] : []));
  if (frees.length > 0) {
    const slots = distinct(
      frees.flatMap((read) =>
        read.items.flatMap((slot) => {
          const when = stretchShown(slot.start, slot.end, zone);
          return when === undefined ? [] : [`• ${when}`];
        })
      ),
      (line) => line
    );
    if (slots.length > 0) {
      const said = slots.slice(0, most);
      blocks.push(
        [
          counted("free", slots.length),
          ...said,
          ...more(slots.length - said.length),
        ].join("\n")
      );
    } else {
      blocks.push(none("freeNone"));
    }
  }
  const mails = reads.flatMap((read) => (read.kind === "mail" ? [read] : []));
  if (mails.length > 0) {
    const messages = distinct(
      mails.flatMap((read) => read.items),
      ({ from, subject, at: when }) =>
        `${from}\u0000${subject}\u0000${String(when)}`
    ).map(({ from, subject, at: when }) => {
      const day = when === undefined ? undefined : dayShown(when, zone);
      return `• ${[from, subject === "" ? "" : `"${subject}"`, day ?? ""]
        .filter((part) => part !== "")
        .join(", ")}`;
    });
    const total = messages.length + unlisted(mails);
    if (total > 0) {
      const said = messages.slice(0, most);
      blocks.push(
        [counted("mail", total), ...said, ...more(total - said.length)].join(
          "\n"
        )
      );
    } else if (mails.every((read) => read.whole)) {
      blocks.push(none("mailNone"));
    }
  }
  return blocks.length === 0 ? undefined : blocks.join("\n\n");
}
