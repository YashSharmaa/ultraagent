/**
 * Their own records, every one in a window, counted by our code (decision OWN2): "who have I not
 * written to in a while", "how often did I meet each customer this quarter", "when did I last mail
 * everyone at a bank". A search hands a model its top results; this reads every message, meeting,
 * contact or deal in the window through the account's own gated door, keeps who and when alone, and
 * hands back one line our code wrote for each person, company, contact or deal, with the counts and
 * dates it worked out. The 2026-11-28 people ask read one search's results and could stand behind
 * none of them.
 *
 * It only reads, and only what they connected, a job's worker alone (`task-worker`). No preview,
 * body, description or place is read into a row: Gmail is asked for From, To, Cc, Date, Subject and
 * the list and machine headers only (QCN2, QCN4), and Outlook's own listing has its preview dropped
 * in code before any row exists. Names, addresses and subjects are other people's words: they are
 * read by the content screen as one text, and a person is said by their name, else their address,
 * and only where the screen held both, or read no further, as "someone at" its domain (QCN5); a
 * held subject is not said. Each call is one evidence item, `connector_records`, which a
 * disconnect and delivery delete; a read that could not be made is kept as one too, with why, so the
 * answer says the step that would let it.
 *
 * A line here stands with no model asked (OWN3), so it is true of their mailbox or calendar and
 * never of a listing a cap cut short (`core/records/reach.ts`): the newest part is read first, and
 * only the stretch read whole on every side is counted, from the first whole day of it, on their
 * own clock. A cap stops short, never quietly: the read's line says how far back it reached. The
 * job's calls and relayed calls are taken under its lock, so two calls of one step share its caps
 * and never a row id, and one call takes `callMs` at most.
 *
 * Its name is `tally`: no tool in the tool table is named for a call, a dial, a phone or a record
 * (`tests/compliance/markets.test.ts`), and this one only counts what they already have.
 */
import type { ToolContext } from "eve/tools";
import { z } from "zod";
import { contentScreenConfig, records as recordsCaps } from "@config/settings";
import { productionComposition } from "@compose/production";
import type { CalendarEvent } from "@core/ports/calendar";
import type { JsonObject } from "@core/control-plane/types";
import { crmProviders } from "@core/ports/connector";
import type {
  ConnectorAbility,
  ConnectorProvider,
} from "@core/ports/connector";
import type { ContactListed } from "@core/ports/contacts";
import type { CrmDeal } from "@core/ports/crm";
import type { MailMessageSummary, MailSearchResult } from "@core/ports/mail";
import { briefOf } from "@core/orchestration/brief";
import { rankingMostItems } from "@core/orchestration/report";
import { fieldsAfterHold, joinFields } from "@core/content-screen/fields";
import { heldBackNotice } from "@core/content-screen/screen";
import { recordsEvidenceText, recordsSource } from "@core/records/evidence";
import {
  contactLine,
  dayEndIn,
  dayOnTheirClock,
  dayStartIn,
  dayStartOn,
  dealLine,
  plainName,
  readLine,
  rosterLine,
  sayableSubject,
} from "@core/records/lines";
import type { ReadOfRecords, Skipped } from "@core/records/lines";
import {
  contactRowOf,
  dealRowOf,
  mailRowOf,
  meetingRowOf,
} from "@core/records/normalize";
import type { MailRow, MeetingRow } from "@core/records/normalize";
import {
  readCalendarNewestFirst,
  readMailNewestFirst,
  wholeDayFrom,
} from "@core/records/reach";
import type { NewestFirstListing, Span } from "@core/records/reach";
import {
  handedBack,
  lastMailedTo,
  listedOf,
  owedFirstTime,
  rosterMost,
  rosterOf,
} from "@core/records/roster";
import type { Roster, RosterRow } from "@core/records/roster";
import {
  asNotices,
  firstTimeToAsk,
  senderKindVerdict,
} from "@core/records/sender-kind";
import type { SenderKindVerdict } from "@core/records/sender-kind";
import {
  senderKindCacheKey,
  senderKindIds,
  senderKindQuestions,
  senderState,
} from "@core/work/questions";
import { PortError } from "@core/ports/common";
import { firstHolderOf } from "@core/work/providers";
import type { Holder, Providers, WorkAbility } from "@core/work/providers";
import { languageKeyOf } from "@core/turn/language";
import { db } from "@db";
import {
  noteRecordsRelayed,
  readTask,
  reserveRecordsCall,
  settleRecordsCall,
} from "@db/services/tasks";
import { readConnectorAccount } from "@db/services/connectors";
import { longCallEndOf } from "@agent/lib/orchestration/room";
import type { TaskRow } from "@db/services/tasks";
import {
  answerTooLarge,
  connectionWordsOf,
  heldLimitOf,
  lapsedProviderOf,
  withConnectedAccount,
} from "@agent/lib/google-workspace/client";
import { noteConnectorRead, noteIfSmuggled } from "@agent/lib/messaging/taint";
import { screenReachChars, screenedRead } from "@agent/lib/messaging/screen";
import { logFailure, traceMetric } from "@agent/lib/messaging/trace";
import { turnAttributes } from "@agent/lib/messaging/attributes";
import { turnStack } from "@agent/lib/turn-stack";
import { taskWorkerIdentity } from "@agent/lib/orchestration/identity";
import { recordEvidence } from "@agent/lib/orchestration/worker";
import { pageZoneOf } from "@agent/lib/pages/zone";
import { toolWords } from "@agent/lib/registry/define";
import { turnPrompts } from "@agent/lib/registry/turn";
import { defineDynamic, registeredTool } from "@agent/lib/tools/define";
import { resolveConnectedTools } from "@agent/lib/tool-scope";
import { mailboxOffers } from "@agent/lib/work/mailbox";
import { providersOf } from "@agent/lib/work/providers";

const tallyWords = toolWords("tool/tally");

const day = /^\d{4}-\d{2}-\d{2}$/u;

const inputSchema = z.object({
  source: z
    .enum(["mail", "calendar", "contacts", "deals"])
    .describe(tallyWords.parameter("source")),
  account: z
    .enum(["google", "microsoft"])
    .optional()
    .describe(tallyWords.parameter("account")),
  from: z.string().regex(day).optional().describe(tallyWords.parameter("from")),
  until: z
    .string()
    .regex(day)
    .optional()
    .describe(tallyWords.parameter("until")),
  split: z
    .string()
    .regex(day)
    .optional()
    .describe(tallyWords.parameter("split")),
  windows: z
    .array(
      z.object({
        label: z.string().trim().min(1).max(40),
        from: z.string().regex(day),
        until: z.string().regex(day),
      })
    )
    .max(3)
    .optional()
    .describe(tallyWords.parameter("windows")),
  group: z
    .enum(["person", "domain"])
    .default("person")
    .describe(tallyWords.parameter("group")),
  join: z.enum(["last_mail"]).optional().describe(tallyWords.parameter("join")),
  // Their sent mail alone, for a question about what they sent (OWN60): a heavy inbox then cuts
  // nothing of how far back it reaches.
  sides: z
    .enum(["both", "sent"])
    .optional()
    .describe(tallyWords.parameter("sides")),
  // Their own colleagues counted too, for whom they stopped writing to or copying (OWN80).
  team: z.enum(["include"]).optional().describe(tallyWords.parameter("team")),
  match: z
    .object({
      domains: z.array(z.string().trim().min(3).max(253)).max(20).optional(),
      addresses: z.array(z.string().trim().min(3).max(320)).max(50).optional(),
    })
    .optional()
    .describe(tallyWords.parameter("match")),
});

type Input = z.infer<typeof inputSchema>;
type Mailbox = "google" | "microsoft";

const dayMs = 86_400_000;
/** The most events one calendar call lists. */
const calendarPage = 250;
/**
 * The time a count of mail by person keeps after its read of their mailbox (QCN36), from the
 * settings that bound what follows it: the screen's read of the rows said and its read of the
 * senders asked of, each at most `backgroundReadBudgetMs`, then the decision layer's second read,
 * `atOnce` calls at a time of `batch` senders, each at most `askMs`, of at most `most` senders. On
 * one live count the read took the whole 210 s and the second read never began.
 */
const secondReadMs =
  2 * contentScreenConfig.backgroundReadBudgetMs +
  recordsCaps.senderKinds.askMs *
    Math.ceil(
      Math.ceil(recordsCaps.senderKinds.most / recordsCaps.senderKinds.batch) /
        recordsCaps.senderKinds.atOnce
    );

/** A Gmail side's first listing: small enough that both sides are read before the time is up. */
const gmailFirst = 250;

/** Each window as code reads it: a part of the read, with its label where one was asked. */
interface Segment extends Span {
  readonly label?: string | undefined;
}

/**
 * Why a read could not be made, kept on its evidence for the one line the answer says: its sign-in
 * needs doing again, or it could not be read just now (OWN8).
 */
type Failed = "lapsed" | "unavailable";

/** What one read of theirs came back with, before any row exists. */
interface Read {
  readonly mail: readonly MailRow[];
  readonly meetings: readonly MeetingRow[];
  readonly contacts: readonly ContactListed[];
  readonly deals: readonly CrmDeal[];
  /** Each window as far as it was read whole: past its end, nothing of it was. */
  readonly covered: readonly Segment[];
  readonly complete: boolean;
  readonly folders: readonly string[];
  /** The parts of their account this needed and their connection does not reach. */
  readonly notRead: readonly string[];
  /** What it does not count, by its nature. */
  readonly skipped: readonly Skipped[];
  /** Their own addresses, as their sent mail and their own events show them. */
  readonly own: readonly string[];
  /**
   * How many messages a relayed read listed, where it was cut short (RLY21): the relay lists the
   * newest alone, so the line says that only they were read and that older ones are there.
   */
  readonly newest?: number | undefined;
}

const emptyRead: Read = {
  mail: [],
  meetings: [],
  contacts: [],
  deals: [],
  covered: [],
  complete: true,
  folders: [],
  notRead: [],
  skipped: [],
  own: [],
};

/** A message as a row, with its preview never read into it; its subject is screened later (QCN4). */
function rowsOf(
  messages: readonly MailMessageSummary[],
  folder: "sent" | "inbox"
) {
  return messages.flatMap((message) => {
    const row = mailRowOf({ ...message, snippet: "" }, folder);
    return row === undefined ? [] : [row];
  });
}

/** A moment as Gmail's search takes one: whole seconds. */
function seconds(at: number) {
  return Math.floor(at / 1000);
}

/** One Outlook listing as a read of it, or "stopped" where it was not made. */
function outlookListing(
  found: MailSearchResult | "stopped",
  asked: number
): NewestFirstListing<MailMessageSummary> | "stopped" {
  return found === "stopped" ? "stopped" : { found, asked, more: found.more };
}

/** The time a mailbox orders a message by: when it received it, or its own date. */
function orderAt(message: MailMessageSummary) {
  if (message.receivedAt !== undefined) return message.receivedAt;
  const at = Date.parse(message.date ?? "");
  return Number.isNaN(at) ? undefined : at;
}

/** Their own addresses, as the sent rows show them. */
function ownOfSent(mail: readonly MailRow[]) {
  return [
    ...new Set(
      mail.flatMap((row) =>
        row.direction === "sent" && row.from !== undefined ? [row.from] : []
      )
    ),
  ];
}

/**
 * One large relayed listing at a time in this process (RLY22): a listing through the relay of more
 * than `largeRows` rows waits its turn, inside its own call's time, and is never refused. The live
 * step of 2026-12-04 fired a count, two searches and a calendar read at once, and the count's
 * listing of a thousand ran beside them until the process was killed for memory.
 */
const largeReads = { taken: 0, waiting: new Array<() => void>() };

/** A turn for one large relayed listing, waited for until `signal` ends: false where it did. */
function largeReadTurn(signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false);
  if (largeReads.taken < recordsCaps.largeAtOnce) {
    largeReads.taken += 1;
    return Promise.resolve(true);
  }
  return new Promise((resolve) => {
    const take = () => {
      signal.removeEventListener("abort", stop);
      resolve(true);
    };
    const stop = () => {
      const at = largeReads.waiting.indexOf(take);
      if (at !== -1) largeReads.waiting.splice(at, 1);
      resolve(false);
    };
    largeReads.waiting.push(take);
    signal.addEventListener("abort", stop, { once: true });
  });
}

/** A large listing's turn, handed to the next waiting, or given back. */
function largeReadDone() {
  const next = largeReads.waiting.shift();
  if (next === undefined) largeReads.taken -= 1;
  else next();
}

/**
 * One call's door: the account's own gated door, under the call's own time and the relayed calls
 * its place on the job holds. A call past its time, or one more than the relay may carry, is not
 * made ("stopped"), and a read ends there with what it has; one that fails otherwise throws. A
 * relayed call is written on the call's place before it is made (RLY23), and a relayed listing of
 * more than `largeRows` (`rows`) waits its turn (RLY22).
 */
function doorOf(context: ToolContext, holder: Holder, budget: Budget) {
  const through = async <T>(
    provider: ConnectorProvider,
    port: "mail" | "calendar" | "contacts" | "crm",
    ability: ConnectorAbility,
    execute: Parameters<typeof withConnectedAccount<T>>[4],
    rows?: number
  ): Promise<T | "stopped"> => {
    const left = budget.readUntil - Date.now();
    if (left <= 0) {
      budget.outOfTime = true;
      return "stopped";
    }
    const relayed = holder.via === "held";
    if (relayed && budget.relayed >= budget.relayCalls) return "stopped";
    const timer = AbortSignal.timeout(left);
    const signal = AbortSignal.any([context.abortSignal, timer]);
    const large = relayed && (rows ?? 0) > recordsCaps.largeRows;
    if (large && !(await largeReadTurn(signal))) {
      if (timer.aborted) budget.outOfTime = true;
      return "stopped";
    }
    try {
      if (relayed) {
        if (budget.relayed >= budget.relayCalls) return "stopped";
        budget.relayed += 1;
        await budget.relayBegun(budget.relayed);
      }
      budget.calls += 1;
      return await withConnectedAccount(
        {
          session: context.session,
          abortSignal: signal,
          callId: context.callId,
        },
        provider,
        port,
        ability,
        execute
      );
    } catch (cause) {
      if (!timer.aborted) throw cause;
      budget.outOfTime = true;
      return "stopped";
    } finally {
      if (large) largeReadDone();
    }
  };
  return { through };
}

/** One call's time and relayed calls, shared by every door it opens, and what it spent. */
interface Budget {
  readonly deadline: number;
  /** When its reads of their account end: before `deadline` by what follows them (QCN36). */
  readonly readUntil: number;
  /** The relayed calls its place on the job holds. */
  readonly relayCalls: number;
  relayed: number;
  calls: number;
  /** Whether its own time stopped a read of their account (QCN42): no fault of the account. */
  outOfTime: boolean;
  /** Writes a relayed call on the call's place before it is made (RLY23). */
  readonly relayBegun: (begun: number) => Promise<void>;
}

type Door = ReturnType<typeof doorOf>;

/**
 * Whether a failed read may be asked once more, smaller: never one their connection refused. An
 * answer past the read cap is no refusal (RLY51): on the relay it comes wrapped in the held
 * account's line, which would otherwise read as their connection's words.
 */
function triesAgain(cause: unknown) {
  if (answerTooLarge(cause)) return true;
  return (
    lapsedProviderOf(cause) === undefined &&
    !heldLimitOf(cause) &&
    connectionWordsOf(cause) === undefined
  );
}

/** The stretch read whole, from the first whole day of it on their clock, or none at all. */
function fromWholeDay(
  read: { readonly from: number; readonly complete: boolean },
  window: Span,
  zone: string | undefined
) {
  if (read.complete) return window.from;
  if (read.from > window.until) return undefined;
  const from = wholeDayFrom(read.from, (at) => dayStartOn(at, zone));
  return from > window.until ? undefined : from;
}

/**
 * Their Gmail: each window newest first, both sides, one listing a side over the whole window and
 * then the side whose read stops latest read on below it, headers alone, within the call's
 * listings. Received mail leaves out chats and the four tabs Gmail files bulk mail under, which
 * the read's line names. A message it could not open ends what was read whole there.
 */
async function gmailMail(
  door: Door,
  segments: readonly Segment[],
  sides: readonly ("sent" | "inbox")[],
  zone: string | undefined
): Promise<Read> {
  // No day of the window has happened yet (RLY20): nothing to list.
  if (segments.length === 0) {
    return {
      ...emptyRead,
      complete: false,
      folders: sides.map((side) => (side === "sent" ? "sent" : "received")),
    };
  }
  const most = recordsCaps.mailPerFolder.gmail;
  const mail: MailRow[] = [];
  const covered: Segment[] = [];
  let complete = true;
  let listings: number = recordsCaps.callsPerJob;
  // What a thread read brought back past its listing (QCN30), for the next listing of either side:
  // a conversation that stands across two listings is read once.
  const held = new Map<string, MailMessageSummary>();
  // The newest window first: what the calls cannot reach is the oldest.
  for (const segment of segments.toSorted((a, b) => b.until - a.until)) {
    if (listings <= 0) {
      complete = false;
      continue;
    }
    // oxlint-disable-next-line eslint/no-await-in-loop -- One window at a time, through the door.
    const read = await readMailNewestFirst<MailMessageSummary>({
      window: segment,
      sides,
      most: listings,
      orderAt,
      idOf: ({ id }) => id,
      list: async (side, span, first) => {
        const dates = `after:${String(seconds(span.from) - 1)} before:${String(seconds(span.until) + 1)}`;
        const text =
          side === "sent"
            ? `in:sent ${dates}`
            : `-in:sent -in:chats -category:promotions -category:social -category:updates -category:forums ${dates}`;
        const asked = first ? Math.min(gmailFirst, most) : most;
        const found = await door.through(
          "google",
          "mail",
          "mail.read",
          (stack, access, ctl) =>
            stack.mail.search(
              {
                access,
                text,
                maxResults: asked,
                headersOnly: true,
                partial: true,
                held,
              },
              ctl
            )
        );
        if (found !== "stopped") {
          for (const message of found.alsoRead ?? []) {
            held.set(message.id, message);
          }
        }
        return found === "stopped"
          ? "stopped"
          : ({
              found,
              asked,
              more: found.more,
              wholeFirst: found.wholeFirst,
            } satisfies NewestFirstListing<MailMessageSummary>);
      },
    });
    listings -= read.calls;
    const from = fromWholeDay(read, segment, zone);
    if (from === undefined || !read.complete) complete = false;
    if (from === undefined) continue;
    covered.push({ ...segment, from });
    for (const side of sides) {
      mail.push(
        ...rowsOf(
          (read.sides.get(side) ?? []).filter(
            (message) => (orderAt(message) ?? -Infinity) >= from
          ),
          side
        )
      );
    }
  }
  return {
    ...emptyRead,
    mail,
    covered,
    complete,
    folders: sides.map((side) => (side === "sent" ? "sent" : "received")),
    skipped: sides.includes("inbox") ? ["categories"] : [],
    own: ownOfSent(mail),
  };
}

/**
 * Their Outlook. On our own grant it pages back as Gmail's read does (OWN79): a thousand a listing,
 * newest first, each next listing below where the side read stops latest (`before`, a date filter
 * Graph orders by), within the call's listings. One that fails, for anything but their connection,
 * is asked once more at 250. Held through the connection they made, on the relay's own rows, which
 * take no date window and no next page (RLY21): the newest 250 a side first, then, with the job's
 * one relayed call more, the newest thousand of the side whose read stops latest, which reaches
 * further back; or, where a first listing failed for anything but their connection, that side
 * again at 100. A thousand waits its turn in the process (RLY22), and one that fails ends the read
 * with what the first listings read. Asked again after the same count's process died once in this
 * job (`careful`, RLY58), a relayed read makes no read-on: each side at the newest 250, and a
 * failed one again at 100, said as cut where it is, so the thousand that may have taken the
 * process down is never asked again. What each listing reached is held in code, and only the
 * stretch both sides reached is counted.
 */
async function outlookMail(
  door: Door,
  segments: readonly Segment[],
  sides: readonly ("sent" | "inbox")[],
  zone: string | undefined,
  /** Read on our own grant, which takes a date filter: it pages back through the window. */
  paging: boolean,
  /** The same count's process died once in this job (RLY58): a relayed read makes no read-on. */
  careful = false
): Promise<Read> {
  const folders = sides.map((side) => (side === "sent" ? "sent" : "inbox"));
  if (segments.length === 0) return { ...emptyRead, complete: false, folders };
  const most = recordsCaps.mailPerFolder.outlook;
  const { first: relayFirst, smaller } = recordsCaps.relayMail;
  // Every message a listing handed back, once, for the line of a relayed read cut short.
  const listed = new Set<string>();
  // On the relay, the most rows a listing of each side handed back that said more were left.
  const cutAt = new Map<string, number>();
  const hull: Span = {
    from: Math.min(...segments.map((segment) => segment.from)),
    until: Math.max(...segments.map((segment) => segment.until)),
  };
  const read = await readMailNewestFirst<MailMessageSummary>({
    window: hull,
    sides,
    most: paging ? recordsCaps.callsPerJob : sides.length + (careful ? 0 : 1),
    orderAt,
    idOf: ({ id }) => id,
    list: async (side, span, first) => {
      const ask = async (maxResults: number) => {
        const found = await door.through(
          "microsoft",
          "mail",
          "mail.read",
          (stack, access, ctl) =>
            stack.mail.search(
              {
                access,
                text: "",
                maxResults,
                folder: side === "sent" ? "sent" : undefined,
                // Who and when alone, with whom they copied (OWN60).
                headersOnly: true,
                // The window's end, then below where this side's read stops, on our own grant
                // alone (OWN79).
                before: paging ? span.until + 1 : undefined,
              },
              ctl
            ),
          maxResults
        );
        if (found === "stopped") return "stopped";
        for (const message of found) listed.add(message.id);
        const listing = outlookListing(found, maxResults);
        if (paging || listing === "stopped") return listing;
        // On the relay every listing of a side is its newest: one asked for more that comes back
        // with no more than a listing of it already said were left is cut too, whatever its word
        // (the cold check's quietly capped answer), and never read as their whole mailbox.
        const before = cutAt.get(side);
        const cut =
          listing.more === true || listing.found.length >= listing.asked;
        if (cut) {
          cutAt.set(side, Math.max(before ?? 0, listing.found.length));
        }
        return before !== undefined && listing.found.length <= before
          ? { ...listing, more: true }
          : listing;
      };
      try {
        return await ask(paging || !first ? most : relayFirst);
      } catch (cause) {
        logFailure("records outlook", cause);
        // A relayed read on that failed: what the first listings read stands, said as cut short.
        if (!paging && !first) return "stopped";
        if (!triesAgain(cause)) throw cause;
        return await ask(paging ? 250 : smaller);
      }
    },
  });
  const covered: Segment[] = [];
  let complete = read.complete;
  const kept: MailRow[] = [];
  for (const segment of segments) {
    const reached = {
      from: Math.max(read.from, segment.from),
      complete: read.from <= segment.from,
    };
    const from = fromWholeDay(reached, segment, zone);
    if (from === undefined || !reached.complete) complete = false;
    if (from === undefined) continue;
    covered.push({ ...segment, from });
    for (const side of sides) {
      kept.push(
        ...rowsOf(
          (read.sides.get(side) ?? []).filter((message) => {
            const at = orderAt(message);
            return at !== undefined && at >= from && at <= segment.until;
          }),
          side
        )
      );
    }
  }
  return {
    ...emptyRead,
    mail: kept,
    covered,
    complete,
    folders,
    // Its listing is the inbox and Sent Items alone, with whom they copied (OWN60).
    skipped: sides.includes("inbox") ? ["outside_inbox"] : [],
    own: ownOfSent(kept),
    newest: !paging && !complete && listed.size > 0 ? listed.size : undefined,
  };
}

/** The start of an event, epoch ms: midnight UTC for one that lasts all day. */
function startOf(event: CalendarEvent) {
  const allDay = !event.start.includes("T");
  const at = Date.parse(allDay ? `${event.start}T00:00:00Z` : event.start);
  return Number.isNaN(at) ? undefined : at;
}

/**
 * Their calendar, each window newest first though it lists earliest first (`readCalendarNewest
 * First`): 250 events a call, at most the call's own calls and relayed calls and `eventsMost`
 * events. Only the stretch read whole is counted.
 */
async function calendarMeetings(
  door: Door,
  provider: Mailbox,
  segments: readonly Segment[],
  zone: string | undefined,
  relayCalls: number | undefined
): Promise<Read> {
  const events: CalendarEvent[] = [];
  const covered: Segment[] = [];
  let complete = true;
  let calls: number = Math.min(recordsCaps.callsPerJob, relayCalls ?? Infinity);
  for (const segment of segments.toSorted((a, b) => b.until - a.until)) {
    if (calls <= 0) {
      complete = false;
      continue;
    }
    // oxlint-disable-next-line eslint/no-await-in-loop -- One window at a time, through the door.
    const read = await readCalendarNewestFirst<CalendarEvent>({
      window: segment,
      page: calendarPage,
      most: calls,
      eventsMost: recordsCaps.eventsMost - events.length,
      startOf,
      idOf: ({ id }) => id,
      list: (span) =>
        door.through(
          provider,
          "calendar",
          "calendar.read",
          (stack, access, ctl) =>
            stack.calendar.listEvents(
              {
                access,
                calendarId: "primary",
                timeMin: new Date(span.from).toISOString(),
                timeMax: new Date(span.until + 1).toISOString(),
                maxResults: calendarPage,
              },
              ctl
            )
        ),
    });
    calls -= read.calls;
    const from = fromWholeDay(read, segment, zone);
    if (from === undefined || !read.complete) complete = false;
    if (from === undefined) continue;
    covered.push({ ...segment, from });
    events.push(
      ...read.events.filter((event) => (startOf(event) ?? -Infinity) >= from)
    );
  }
  return {
    ...emptyRead,
    meetings: events.flatMap((event) => meetingRowOf(event) ?? []),
    covered,
    complete,
    folders: ["calendar"],
    own: ownOnCalendar(events),
  };
}

/**
 * Their own addresses on their calendar: whoever organised what they made, and an address on
 * nearly every event with others on it, which is theirs.
 */
function ownOnCalendar(events: readonly CalendarEvent[]) {
  const own = new Set(
    events.flatMap((event) =>
      event.organizerIsSelf === true && event.organizer !== undefined
        ? [event.organizer.toLowerCase()]
        : []
    )
  );
  const shared = events.filter((event) => event.attendees.length >= 2);
  if (shared.length >= 5) {
    const counts = new Map<string, number>();
    for (const event of shared) {
      for (const attendee of new Set(
        event.attendees.map((one) => one.toLowerCase())
      )) {
        counts.set(attendee, (counts.get(attendee) ?? 0) + 1);
      }
    }
    for (const [address, count] of counts) {
      if (count / shared.length >= 0.9) own.add(address);
    }
  }
  return [...own];
}

/** Every contact they keep at Google, a page of a thousand at a time, up to `contactsMost`. */
async function contactsOf(door: Door, provider: Mailbox): Promise<Read> {
  const contacts: ContactListed[] = [];
  let next: string | undefined;
  let calls = 0;
  let stopped = false;
  /* oxlint-disable eslint/no-await-in-loop -- A page at a time, through the account's own door. */
  do {
    calls += 1;
    const pageToken = next;
    const page = await door.through(
      provider,
      "contacts",
      "contacts.read",
      (stack, access, ctl) => {
        if (stack.contacts.list === undefined) {
          throw new Error("These contacts cannot be listed.");
        }
        return stack.contacts.list({ access, pageSize: 1000, pageToken }, ctl);
      }
    );
    if (page === "stopped") {
      stopped = true;
      break;
    }
    contacts.push(...page.contacts);
    next = page.next;
  } while (
    next !== undefined &&
    contacts.length < recordsCaps.contactsMost &&
    calls < recordsCaps.callsPerJob
  );
  /* oxlint-enable eslint/no-await-in-loop */
  return {
    ...emptyRead,
    contacts: contacts.slice(0, recordsCaps.contactsMost),
    complete: next === undefined && !stopped,
    folders: ["contacts"],
  };
}

/** Their deals in the CRM they connected, any status, up to `dealsMost`. */
async function crmDeals(door: Door, provider: string): Promise<Read> {
  const crm = crmProviders.find((one) => one === provider);
  // A holder of their deals is one of the CRMs listed; any other reads nothing, as none connected.
  if (crm === undefined) {
    return { ...emptyRead, complete: false, notRead: ["crm"] };
  }
  const found = await door.through(
    crm,
    "crm",
    "crm.read",
    (stack, access, ctl) =>
      stack.crm.listDeals(
        {
          access,
          filter: { status: "any", mine: false, stages: [] },
          maxResults: recordsCaps.dealsMost,
        },
        ctl
      )
  );
  if (found === "stopped") return { ...emptyRead, complete: false };
  return {
    ...emptyRead,
    deals: found.deals,
    complete: found.total <= found.deals.length,
    folders: ["deals"],
  };
}

/**
 * Their organisation's domain as their account's own sign-in proved it, on a grant of ours (decision
 * OWN98): the work or school domain the provider named when they connected (Google's `hd`, a
 * Microsoft work tenant's), and none for a personal account, an Outlook the connection service
 * holds (which names none), or a row that could not be read. Never an address's domain.
 */
async function provedOwnDomains(
  userId: string,
  holder: Holder | undefined
): Promise<readonly string[]> {
  if (holder?.via !== "grant") return [];
  const account = await readConnectorAccount(userId, holder.provider).catch(
    () => undefined
  );
  const domain = account?.organizationDomain;
  return domain === undefined || domain === "" ? [] : [domain];
}

/** The holder a read goes to: the account asked for, where it holds this, else their first. */
function holderFor(
  providers: Providers,
  ability: WorkAbility,
  asked: Mailbox | undefined
) {
  const working = providers[ability].filter((holder) => holder.lapsed !== true);
  return (
    (asked === undefined
      ? undefined
      : working.find((holder) => holder.provider === asked)) ??
    firstHolderOf(providers, ability)
  );
}

/** A holder of it whose sign-in needs doing again, where no other holds it (OWN8). */
function lapsedFor(
  providers: Providers,
  ability: WorkAbility,
  asked: Mailbox | undefined
) {
  const lapsed = providers[ability].filter((holder) => holder.lapsed === true);
  return (
    (asked === undefined
      ? undefined
      : lapsed.find((holder) => holder.provider === asked)) ?? lapsed[0]
  );
}

/**
 * Names as the screen let them through, by key: each name a field of one text, read once, mapped
 * back by position (`fieldsAfterHold`). A held name, or one past what it read, is left out, so its
 * row is said by its domain. With no screen here, the names are as they came.
 */
async function screenedNames(
  context: ToolContext,
  names: ReadonlyMap<string, string>
): Promise<ReadonlyMap<string, string>> {
  if (names.size === 0) return names;
  const joined = joinFields(
    [...names].map(([name, text]) => ({ name, text })),
    screenReachChars
  );
  const read = await screenedRead(context, joined.text, "email");
  if (read.status === undefined) return names;
  if (read.status === "unscreened") return new Map();
  const fields =
    read.status === "clean" ? joined.fields : fieldsAfterHold(joined, read);
  return new Map(
    fields.flatMap(({ name, text }) =>
      joined.whole.has(name) && !text.includes(heldBackNotice)
        ? [[name, names.get(name) ?? ""] as const]
        : []
    )
  );
}

/** A row's name, address and subject as the screen let them through, each its own words. */
interface ScreenedRow {
  readonly name?: string | undefined;
  readonly address?: string | undefined;
  readonly subject?: string | undefined;
}

/**
 * Each row's name, address and subject, read by the screen as fields of one text (QCN5), by the
 * row's key: what is said of a row, and all the decision layer's second read is asked on (QCN14),
 * is only what it let through. A row twice in the list is read once.
 */
async function screenedRows(
  context: ToolContext,
  call: string,
  rows: readonly RosterRow[]
): Promise<ReadonlyMap<string, ScreenedRow>> {
  const once = [...new Map(rows.map((row) => [row.key, row])).values()];
  const fields = new Map<string, string>();
  for (const [at, row] of once.entries()) {
    const id = `${call}.${String(at + 1)}`;
    if (row.name !== undefined) fields.set(id, row.name);
    if (row.key.includes("@")) fields.set(`${id}.a`, row.key);
    if (row.subject !== undefined) fields.set(`${id}.s`, row.subject);
  }
  const screened = await screenedNames(context, fields);
  return new Map(
    once.map((row, at) => {
      const id = `${call}.${String(at + 1)}`;
      return [
        row.key,
        {
          name: screened.get(id),
          address: screened.get(`${id}.a`),
          subject: screened.get(`${id}.s`),
        },
      ] as const;
    })
  );
}

/**
 * The decision layer's second read of first-time senders (QCN14): the kind question, through the
 * turn's own stack as the inbox triage asks it, twice of each sender on what the screen let
 * through of them (with their subject, and their name and address alone; `senderKindVerdict`), `batch` to a call and `atOnce` at a time, inside the count's own time. A verdict for each
 * sender answered; one asked of nothing the screen let through, one past the time, a failure or a
 * spent ceiling has none and keeps the header rule's verdict, since a person left out of who they
 * owe a reply is worse than a receipt kept in it.
 */
async function sendersRead(
  context: ToolContext,
  asking: readonly RosterRow[],
  screened: ReadonlyMap<string, ScreenedRow>,
  deadline: number
): Promise<ReadonlyMap<string, SenderKindVerdict>> {
  const verdicts = new Map<string, SenderKindVerdict>();
  const senders = asking.flatMap((row) => {
    const one = screened.get(row.key);
    return one === undefined || senderState(one) === undefined
      ? []
      : [{ key: row.key, one }];
  });
  if (senders.length === 0) return verdicts;
  const { batch, atOnce, askMs } = recordsCaps.senderKinds;
  const batches: (typeof senders)[] = [];
  for (let start = 0; start < senders.length; start += batch) {
    batches.push(senders.slice(start, start + batch));
  }
  const turn = await turnStack(context).catch((cause: unknown) => {
    logFailure("records sender kinds", cause);
    return undefined;
  });
  if (turn === undefined) return verdicts;
  const { stack, ctl, routing } = turn;
  let stopped = false;
  const ask = async (group: typeof senders) => {
    const left = deadline - Date.now();
    if (stopped || left <= 0) return;
    try {
      // The words are the turn's view of the registry: one this process cannot read fails as the
      // call does, and the senders keep the header rule's verdict.
      const prompts = await turnPrompts({
        turnKey: routing.turnKey,
        market: routing.market,
      });
      const questions = group.flatMap(({ one }, at) =>
        senderKindQuestions(prompts, at, one)
      );
      const result = await stack.llm.decide(
        {
          route: "triage",
          family: "message",
          channel: turnAttributes(context.session.auth)?.channel,
          input: [],
          questions,
          oneJudgment: questions,
          promptCacheKey: senderKindCacheKey,
        },
        ctl(
          AbortSignal.any([
            context.abortSignal,
            AbortSignal.timeout(Math.min(askMs, left)),
          ])
        )
      );
      const byId = new Map(result.answers.map((answer) => [answer.id, answer]));
      for (const [at, { key }] of group.entries()) {
        const ids = senderKindIds(at);
        const verdict = senderKindVerdict(
          byId.get(ids.whole),
          byId.get(ids.identity)
        );
        if (verdict !== undefined) verdicts.set(key, verdict);
      }
    } catch (cause) {
      // A ceiling reached stops the rest, which keep the header rule's verdict and are said.
      if (cause instanceof PortError && cause.code === "spend.ceiling")
        stopped = true;
      logFailure("records sender kinds", cause);
    }
  };
  /* oxlint-disable eslint/no-await-in-loop -- A few calls at a time, so a burst stays inside limits. */
  for (let start = 0; start < batches.length; start += atOnce) {
    await Promise.all(batches.slice(start, start + atOnce).map(ask));
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return verdicts;
}

/** The fixed words in the language of their request, or English where the copy has none. */
async function wordsFor(task: TaskRow) {
  const { plane } = await productionComposition.source.effective();
  const copy = plane.copy.tasks;
  const key = languageKeyOf(task.request);
  return {
    row:
      (key === undefined ? undefined : copy.recordsRowIn[key]) ??
      copy.recordsRow,
    read:
      (key === undefined ? undefined : copy.recordsReadIn[key]) ??
      copy.recordsRead,
  };
}

/** The call's letter in its rows' ids: m1.7 is the seventh row of the job's first records call. */
const callLetter = {
  mail: "m",
  calendar: "c",
  contacts: "k",
  deals: "d",
} as const;

/**
 * The relayed calls a read through a held Outlook makes at most, and needs at the least: a listing
 * a side and one more to ask a failed one again smaller; a sent listing for a contacts join; the
 * calendar's calls. None through our own grants.
 */
function relayPlanOf(
  input: Input,
  holder: Holder | undefined,
  mail: Holder | undefined
) {
  if (input.source === "mail" && holder?.via === "held") {
    return input.sides === "sent"
      ? { wanted: 2, least: 1 }
      : { wanted: 3, least: 2 };
  }
  if (input.source === "calendar" && holder?.via === "held") {
    return { wanted: recordsCaps.callsPerJob, least: 1 };
  }
  if (
    input.source === "contacts" &&
    input.join === "last_mail" &&
    mail?.via === "held"
  ) {
    return { wanted: 2, least: 1 };
  }
  return { wanted: 0, least: 0 };
}

function refused(message: string) {
  return { read: false as const, message };
}

/**
 * A call's input as one text, every field of it in one order, so the same count asked again is the
 * same text (RLY24): what the job's record keeps of it is a digest alone.
 */
function inputText(input: Input) {
  const fields = {
    source: input.source,
    account: input.account ?? "",
    from: input.from ?? "",
    until: input.until ?? "",
    split: input.split ?? "",
    windows: (input.windows ?? [])
      .map((window) => `${window.label}|${window.from}|${window.until}`)
      .join(";"),
    group: input.group,
    join: input.join ?? "",
    sides: input.sides ?? "",
    team: input.team ?? "",
    match: `${(input.match?.domains ?? []).join(",")}|${(input.match?.addresses ?? []).join(",")}`,
  } satisfies { readonly [Field in keyof Input]-?: string };
  return JSON.stringify(fields);
}

export const tally = registeredTool("tool/tally", {
  inputSchema,
  label: { start: ({ source }) => `Count their ${source}` },
  async execute(input, context) {
    const worker = taskWorkerIdentity(context.session.auth);
    if (worker === undefined) {
      return refused("This only runs inside a job.");
    }
    const task = await readTask(db, worker.taskId).catch(() => undefined);
    if (task === undefined)
      return refused("This job's record could not be read.");
    const providers = await providersOf(task.userId, task.market);
    if (providers === undefined) {
      return refused(
        "Which accounts they connected could not be read just now. Say so; nothing was read."
      );
    }
    // The call ends at its own limit, and in time for the job to hand back what it read (LQC9).
    const callEnd = longCallEndOf(task, Date.now(), recordsCaps.callMs);
    if (callEnd <= Date.now()) {
      return refused(
        "This job is too near its end to read their records again. Answer from what you read."
      );
    }
    // A count of mail or meetings reads the window they asked about, which the call names (QCN37):
    // a year read where they asked for three months is a slower read, and a line of the wrong days.
    if (
      (input.source === "mail" || input.source === "calendar") &&
      input.from === undefined &&
      (input.windows ?? []).length === 0
    ) {
      traceMetric("records.read", 1, {
        market: worker.market,
        kind: input.source,
        outcome: "no_from",
        via: "none",
      });
      return refused(
        "Nothing was read: say the window. Call tally again with from, the first day of the time they asked about, as YYYY-MM-DD, counted back from today, or a year back from today where they named no time."
      );
    }
    const ability: WorkAbility =
      input.source === "deals" ? "crm" : input.source;
    const holder = holderFor(providers, ability, input.account);
    const mailHolder =
      input.source === "contacts" && input.join === "last_mail"
        ? holderFor(providers, "mail", input.account)
        : undefined;
    const zone = await pageZoneOf(task.conversationId).catch(() => undefined);
    // Their days, on their own clock (OWN2): "since September" is their 1 September.
    const now = Date.now();
    const until =
      input.until === undefined
        ? now
        : Math.min(now, dayEndIn(input.until, zone));
    // A year back where no day was named, from that day's start, so the read says whole days.
    const from =
      input.from === undefined
        ? dayStartOn(until - 365 * dayMs, zone)
        : dayStartIn(input.from, zone);
    const split =
      input.split === undefined ? undefined : dayStartIn(input.split, zone);
    const asked: readonly Segment[] =
      input.windows !== undefined && input.windows.length > 0
        ? input.windows.map((window) => ({
            label: window.label,
            from: dayStartIn(window.from, zone),
            until: Math.min(now, dayEndIn(window.until, zone)),
          }))
        : [{ from, until }];
    const segments = asked.filter((segment) => segment.from <= segment.until);
    const via = holder?.via ?? "none";
    // A count is of what already happened (RLY20): a window with no day up to today (one that
    // starts after today, or ends before it starts) has nothing to count, and is said so before
    // the job's place or a relayed call is taken. The live worker of 2026-12-04 asked a calendar
    // count of the week ahead twice, was told their account "could not be read just now" after no
    // read at all, and searched instead, which no count stands on.
    if (
      (input.source === "mail" || input.source === "calendar") &&
      segments.length === 0
    ) {
      traceMetric("records.read", 1, {
        market: worker.market,
        kind: input.source,
        outcome: "no_window",
        via,
      });
      const prompts = await turnPrompts({
        taskId: worker.taskId,
        market: worker.market,
      });
      return refused(prompts.text("note/records.no-window").text);
    }
    const deadline = Math.min(callEnd, now + recordsCaps.callMs);
    // The job's place for this call and its relayed calls, under its lock (OWN2), held until its
    // own deadline and a little past it (RLY23), and refused only where the same call died twice
    // in this job while it ran (RLY58): its first death, a deploy's restart as surely as its own
    // read, is forgiven, and it reads again, smaller where the source can.
    const plan = relayPlanOf(input, holder, mailHolder);
    const place = await reserveRecordsCall(db, task.id, {
      calls: recordsCaps.callsPerJob,
      relayMost: recordsCaps.relayCallsPerJob,
      relayWanted: plan.wanted,
      relayLeast: plan.least,
      until: deadline + recordsCaps.heldPastMs,
      input: inputText(input),
      callId: context.callId,
      now,
    }).catch(() => undefined);
    if (place === undefined) {
      return refused(
        "This job's record could not be read just now. Say so; nothing was read."
      );
    }
    if ("refused" in place) {
      // Which refusal, so a count turned down before any read is told apart (RLY25).
      traceMetric("records.read", 1, {
        market: worker.market,
        kind: input.source,
        outcome: `refused_${place.refused}`,
        via,
      });
      if (place.refused === "rerun") {
        const prompts = await turnPrompts({
          taskId: worker.taskId,
          market: worker.market,
        });
        return refused(prompts.text("note/records.rerun").text);
      }
      return refused(
        place.refused === "calls"
          ? "This job has read their records as many times as one job may. Answer from what you read."
          : "This job has used the reads its Outlook connection allows. Answer from what you read."
      );
    }
    // The second read's time is the count's to keep: its mail read ends early enough that the
    // screen and the asks fit, and never before half the count's own time (QCN36).
    const asksSenders =
      input.source === "mail" &&
      input.group === "person" &&
      input.sides !== "sent";
    const budget: Budget = {
      deadline,
      readUntil: asksSenders
        ? Math.max(deadline - secondReadMs, now + (deadline - now) / 2)
        : deadline,
      relayCalls: place.relayCalls,
      relayed: 0,
      calls: 0,
      outOfTime: false,
      relayBegun: (begun) =>
        noteRecordsRelayed(db, task.id, { place: place.place, begun }).catch(
          (cause: unknown) => {
            logFailure("records relayed calls", cause);
          }
        ),
    };
    const door =
      holder === undefined ? undefined : doorOf(context, holder, budget);
    let read: Read;
    let failed: Failed | undefined;
    const lapsed =
      holder === undefined
        ? lapsedFor(providers, ability, input.account)
        : undefined;
    try {
      if (holder === undefined || door === undefined) {
        read = { ...emptyRead, complete: false, notRead: [ability] };
      } else if (input.source === "mail") {
        const sides: readonly ("sent" | "inbox")[] =
          input.sides === "sent" ? ["sent"] : ["sent", "inbox"];
        read =
          holder.provider === "microsoft"
            ? await outlookMail(
                door,
                segments,
                sides,
                zone,
                holder.via === "grant",
                place.afterDeath
              )
            : await gmailMail(door, segments, sides, zone);
      } else if (input.source === "calendar") {
        read = await calendarMeetings(
          door,
          holder.provider === "microsoft" ? "microsoft" : "google",
          segments,
          zone,
          holder.via === "held" ? place.relayCalls : undefined
        );
      } else if (input.source === "contacts") {
        // Google's, or Outlook's on our own grant once it holds Contacts.Read (OWN68).
        read =
          holder.provider === "google" ||
          (holder.provider === "microsoft" && holder.via === "grant")
            ? await contactsOf(door, holder.provider)
            : { ...emptyRead, complete: false, notRead: ["contacts"] };
      } else {
        read = await crmDeals(door, holder.provider);
      }
      if (input.source === "contacts" && input.join === "last_mail") {
        if (mailHolder === undefined) {
          read = { ...read, notRead: [...read.notRead, "mail"] };
        } else {
          // Their sent mail alone, as far back as it was read whole (A04's shape), over the days
          // of the window that already happened (RLY20).
          const sentDoor = doorOf(context, mailHolder, budget);
          const sentWindow = from <= until ? [{ from, until }] : [];
          const sent =
            mailHolder.provider === "microsoft"
              ? await outlookMail(
                  sentDoor,
                  sentWindow,
                  ["sent"],
                  zone,
                  mailHolder.via === "grant",
                  place.afterDeath
                )
              : await gmailMail(sentDoor, sentWindow, ["sent"], zone);
          read = {
            ...read,
            mail: sent.mail,
            covered: sent.covered,
            complete: read.complete && sent.complete,
            skipped: sent.skipped,
          };
        }
      }
      // Nothing of what was asked was read whole: kept as a read that could not be made.
      if (
        (input.source === "mail" || input.source === "calendar") &&
        holder !== undefined &&
        read.covered.length === 0 &&
        !(budget.outOfTime && deadline < now + recordsCaps.callMs)
      ) {
        failed = "unavailable";
      }
    } catch (cause) {
      logFailure("records read", cause);
      read = { ...emptyRead, complete: false };
      failed = lapsedProviderOf(cause) === undefined ? "unavailable" : "lapsed";
    } finally {
      // Settled whatever the read did (RLY23): its place's hold ends with the read.
      await settleRecordsCall(db, task.id, {
        place: place.place,
        relayCalls: budget.relayed,
      }).catch((cause: unknown) => {
        logFailure("records relayed calls", cause);
      });
    }
    const relayed = budget.relayed;
    // The job's own end cut this call's time, and it ran out before a whole day was read (QCN42):
    // their account did not fail, so nothing is kept to say it could not be read, and the worker
    // answers from what it read. A call with its whole time that read nothing is said as before.
    // The lane's real worker counted three times on the live shape, and its third, stopped so,
    // ended the answer "I couldn't read your Gmail just now. Ask me again a little later".
    if (
      failed === undefined &&
      budget.outOfTime &&
      (input.source === "mail" || input.source === "calendar") &&
      holder !== undefined &&
      read.covered.length === 0
    ) {
      traceMetric("records.read", 1, {
        market: worker.market,
        kind: input.source,
        outcome: "cut",
        via: holder.via,
      });
      return refused(
        "Nothing more was read: this count's time ran out before their account answered. Answer from what you read."
      );
    }
    const words = await wordsFor(task);
    // Whom a count of who went quiet includes, from the job's own row as its start kept it (QCN52):
    // never an argument of this call, so the worker can neither widen nor narrow it.
    const scope = briefOf(task.derivedBrief)?.people;
    const dayOf = (at: number) => dayOnTheirClock(at, zone, task.market);
    const call = `${callLetter[input.source]}${String(place.place)}`;
    // What was read whole up to today: only there is a mail or a meeting said as the last, a thread
    // as waiting on them, or a day as one they went quiet since.
    const live = read.covered.find((segment) => segment.until >= now - 60_000);
    const liveFrom = live?.from;
    // A split on or before the read's own first day has nothing before it to compare (QCN49): a
    // worker reads "in the last three months" so, and it is no split.
    const splitSaid =
      split !== undefined && liveFrom !== undefined && liveFrom < split
        ? split
        : undefined;
    const windows = read.covered.flatMap((segment) =>
      segment.label === undefined
        ? []
        : [{ label: segment.label, from: segment.from, until: segment.until }]
    );
    let roster: Roster | undefined;
    // What the decision layer's second read did, for the evidence (QCN14): who it moved, by the
    // address the screen let through, and how many it kept, left unanswered or never asked.
    let secondRead:
      | {
          readonly asked: number;
          readonly answered: number;
          readonly moved: readonly string[];
          readonly moved_unsaid: number;
          readonly kept: number;
          readonly unchecked: number;
          readonly most: number;
        }
      | undefined;
    let rows: {
      readonly row: string;
      readonly line: string;
      /** The thread a listed row turns on (QCN35): the one a worker may read for its reason. */
      readonly thread?: string | undefined;
      readonly about: JsonObject;
    }[] = [];
    // The rows the answer lists, as this count chose them in its own order (QCN33): those gone
    // quiet, both kinds where both are (QCN21's share), at most a ranking's items. What a worker
    // ranks can reorder them and give each a reason, never choose them.
    let listed: readonly string[] = [];
    // Every row gone quiet, the list's and past it (QCN40): what tells an ask of who went quiet from
    // another ask of the same count.
    let quiet: readonly string[] = [];
    if (
      failed === undefined &&
      (input.source === "mail" || input.source === "calendar")
    ) {
      const quietBefore = now - recordsCaps.quietAfterDays * dayMs;
      const asRead = {
        mail: read.mail,
        meetings: read.meetings,
        own: read.own,
        ownDomains: await provedOwnDomains(task.userId, holder),
        split: splitSaid,
        windows,
        liveFrom,
        quietBefore,
        group: input.group,
        match: input.match,
        team: input.team,
        scope,
      };
      // Every row, for the first-time senders the decision layer's second read asks of (QCN14):
      // mail read person by person alone, newest first, at most its cap.
      const whole = rosterOf({ ...asRead, most: Number.MAX_SAFE_INTEGER });
      // A count of people they wrote to lists no first-time sender, so none is asked of (QCN52).
      const asking =
        input.source === "mail" &&
        input.group === "person" &&
        scope !== "in_touch"
          ? firstTimeToAsk(whole.rows, recordsCaps.senderKinds.most)
          : [];
      // Each row's name, address and subject, read by the screen as fields of one text (QCN5):
      // other people's words, said and asked of only as it let them through. The rows said are
      // read alone, as before the second read, so its senders can neither crowd them past the
      // screen's reach nor spend its time: a read of the others that is held, cut or unscreened
      // leaves the rows said as they would have been (kinds-check).
      const rowsSaid = await screenedRows(
        context,
        call,
        handedBack(
          whole.rows.filter((row) => row.internal !== true),
          { most: rosterMost, split: splitSaid, quietBefore }
        )
      );
      // Then, in a read of their own, those asked of and those a sender moved would bring into
      // the rows said; begun only where the screen's own time for a job's read and one call more
      // fit before the count's deadline, or they keep the header rule's verdict, said as not
      // checked (kinds-check). A sender moved can bring in the next rows in the order and the next
      // first-time senders gone quiet (QCN21), with a split too (QCN49).
      const unsaid = [
        ...asking,
        ...whole.rows.slice(0, rosterMost + asking.length),
        ...whole.rows
          .filter((row) => owedFirstTime(row, quietBefore))
          .slice(0, Math.floor(rosterMost / 2) + asking.length),
      ].filter((row) => !rowsSaid.has(row.key));
      const timeForMore =
        budget.deadline - Date.now() >=
        contentScreenConfig.backgroundReadBudgetMs +
          recordsCaps.senderKinds.askMs;
      const screenedOf = new Map([
        ...rowsSaid,
        ...(unsaid.length === 0 || !timeForMore
          ? []
          : await screenedRows(context, `${call}.k`, unsaid)),
      ]);
      const verdicts = await sendersRead(
        context,
        asking,
        screenedOf,
        budget.deadline
      );
      const moved = asking.filter((row) => verdicts.get(row.key) === "moved");
      roster = rosterOf({
        ...asRead,
        mail: asNotices(
          read.mail,
          new Set(moved.flatMap((row) => row.addresses))
        ),
      });
      if (input.source === "mail" && input.group === "person") {
        const unchecked = whole.rows.filter(
          (row) => owedFirstTime(row, quietBefore) && !verdicts.has(row.key)
        ).length;
        const said = moved.flatMap((row) => {
          const address = screenedOf.get(row.key)?.address;
          return address === undefined ? [] : [address];
        });
        secondRead = {
          asked: asking.length,
          answered: verdicts.size,
          moved: said,
          moved_unsaid: moved.length - said.length,
          kept: [...verdicts.values()].filter((one) => one === "kept").length,
          unchecked,
          most: recordsCaps.senderKinds.most,
        };
        for (const [outcome, count] of [
          ["moved", moved.length],
          ["kept", secondRead.kept],
          ["unanswered", asking.length - verdicts.size],
        ] as const) {
          traceMetric("records.sender_kinds", count, {
            market: worker.market,
            outcome,
          });
        }
      }
      const shownOf = (row: RosterRow) => {
        const one = screenedOf.get(row.key);
        // Only the words the screen read for this row: a row counted again holds the same.
        return {
          name: one?.name === row.name ? one?.name : undefined,
          address: one?.address,
          subject: one?.subject === row.subject ? one?.subject : undefined,
        };
      };
      const shownNames = roster.rows.map((row) => {
        const { name } = shownOf(row);
        return plainName(name) ? name.trim().toLowerCase() : undefined;
      });
      // A count of their mail lists who went quiet (QCN33); meetings alone list none.
      const listing =
        input.source === "mail"
          ? listedOf(roster.rows, {
              most: rankingMostItems,
              split: splitSaid,
              quietBefore,
            })
          : { quiet: [], listed: [] };
      const chosen = new Set(listing.listed);
      const gone = new Set(listing.quiet);
      listed = roster.rows.flatMap((row, at) =>
        chosen.has(row) ? [`${call}.${String(at + 1)}`] : []
      );
      quiet = roster.rows.flatMap((row, at) =>
        gone.has(row) ? [`${call}.${String(at + 1)}`] : []
      );
      rows = roster.rows.map((row, at) => {
        const id = `${call}.${String(at + 1)}`;
        const sharedName = shownNames[at];
        return {
          row: id,
          thread: chosen.has(row) ? row.thread : undefined,
          line: rosterLine({
            row,
            words: words.row,
            name: shownOf(row).name,
            address: shownOf(row).address,
            nameShared:
              sharedName !== undefined &&
              shownNames.filter((one) => one === sharedName).length > 1,
            subject: sayableSubject(shownOf(row).subject),
            day: dayOf,
            split: splitSaid,
            windows,
            liveFrom,
          }),
          about: {
            domain: row.domain,
            threads: row.threads,
            before: row.before?.threads ?? null,
            since: row.since?.threads ?? null,
            meetings: row.meetings,
            // How long they ran and their forms, and their own team's row (OWN59).
            meeting_minutes: row.minutes ?? null,
            video: row.video,
            place: row.place,
            own_team: row.internal === true,
            last_sent:
              row.lastSent === undefined
                ? null
                : new Date(row.lastSent).toISOString().slice(0, 10),
            last_received:
              row.lastReceived === undefined
                ? null
                : new Date(row.lastReceived).toISOString().slice(0, 10),
            awaiting: row.awaitingSince !== undefined,
            // Which way it went quiet, and whether they ever wrote to them (QCN1).
            no_answer_from_them: row.unansweredSince !== undefined,
            first_time: row.firstTime === true,
            // A list, a notice or a machine, a row only where the count includes everything (QCN52).
            sender: row.sender ?? null,
          },
        };
      });
    } else if (failed === undefined && input.source === "contacts") {
      const contacts = read.contacts.map((contact, at) =>
        contactRowOf(contact, at)
      );
      const matched =
        input.match === undefined
          ? contacts
          : contacts.filter((contact) =>
              contact.emails.some(
                (email) =>
                  (input.match?.addresses ?? []).some(
                    (one) => one.toLowerCase() === email
                  ) ||
                  (input.match?.domains ?? []).some((domain) =>
                    email.endsWith(`@${domain.toLowerCase()}`)
                  )
              )
            );
      const last = lastMailedTo(matched, read.mail);
      // How far back their sent mail was read whole up to today: only there is a mail said as the
      // last, or a contact as in none of it, back to that day.
      const sentBack = read.covered.find(
        (segment) => segment.until >= now - 60_000
      )?.from;
      const fields = new Map<string, string>();
      for (const [at, contact] of matched.entries()) {
        const id = `${call}.${String(at + 1)}`;
        if (contact.names[0] !== undefined)
          fields.set(`${id}.n`, contact.names[0]);
        if (contact.organization !== undefined)
          fields.set(`${id}.o`, contact.organization);
      }
      const names = await screenedNames(context, fields);
      rows = matched.slice(0, 200).map((contact, at) => {
        const id = `${call}.${String(at + 1)}`;
        const lastSent = last[at];
        const joined = input.join === "last_mail" && sentBack !== undefined;
        return {
          row: id,
          line: contactLine({
            contact,
            words: words.row,
            name: names.get(`${id}.n`),
            organization: names.get(`${id}.o`),
            lastSent:
              joined && lastSent !== undefined && lastSent >= sentBack
                ? lastSent
                : undefined,
            reachedBack: joined ? sentBack : undefined,
            day: dayOf,
          }),
          about: {
            domain: (contact.emails[0] ?? "").split("@")[1] ?? "",
            last_sent:
              lastSent === undefined
                ? null
                : new Date(lastSent).toISOString().slice(0, 10),
          },
        };
      });
    } else if (failed === undefined) {
      const deals = read.deals.map(dealRowOf);
      const names = await screenedNames(
        context,
        new Map(
          deals.map(
            (deal, at) => [`${call}.${String(at + 1)}`, deal.name] as const
          )
        )
      );
      rows = deals.slice(0, 200).map((deal, at) => {
        const id = `${call}.${String(at + 1)}`;
        return {
          row: id,
          line: dealLine({
            deal,
            words: words.row,
            name: names.get(id),
            day: dayOf,
          }),
          about: {
            open: deal.open,
            stage: deal.stage ?? null,
            last_activity:
              deal.lastActivityAt === undefined
                ? null
                : new Date(deal.lastActivityAt).toISOString().slice(0, 10),
            close_date: deal.closeDate ?? null,
          },
        };
      });
    }
    const counts: Record<string, number> =
      input.source === "mail"
        ? {
            wrote: roster?.totals.sent ?? 0,
            came: roster?.totals.received ?? 0,
          }
        : input.source === "calendar"
          ? { meetings: roster?.totals.meetings ?? 0 }
          : input.source === "contacts"
            ? { contacts: read.contacts.length }
            : { deals: read.deals.length };
    const windowed = asked.some((segment) => segment.label !== undefined);
    const first = read.covered.toSorted((a, b) => a.from - b.from)[0];
    const ofRecords: ReadOfRecords = {
      source: input.source,
      account: holder?.name ?? "",
      counts,
      reach: {
        from:
          input.source === "contacts" || input.source === "deals"
            ? undefined
            : first?.from,
        until,
      },
      spans: windowed
        ? read.covered
            .toSorted((a, b) => a.from - b.from)
            .map((segment) => ({ from: segment.from, until: segment.until }))
        : undefined,
      complete: read.complete,
      newest: read.newest,
      leftOut: roster?.leftOut,
      skipped: read.skipped,
      sentOnly: input.source === "mail" && input.sides === "sent",
      quiet:
        roster === undefined || input.source !== "mail"
          ? undefined
          : {
              ...roster.quiet,
              days: recordsCaps.quietAfterDays,
              unchecked: secondRead?.unchecked,
            },
      // Which was counted, said with the one way to change it (QCN53): a count of mail alone.
      scope: input.source === "mail" ? scope : undefined,
    };
    const line =
      holder === undefined || failed !== undefined
        ? ""
        : readLine({
            read: ofRecords,
            words: words.read,
            day: dayOf,
            today: dayOf(now),
            now,
          });
    // Whose mail their connection is, for the one line that says what it could not open (OWN8).
    const mailHeldBy = firstHolderOf(providers, "mail");
    const kept = {
      source: input.source,
      provider: holder?.provider ?? null,
      via: holder?.via ?? null,
      account: holder?.name ?? lapsed?.name ?? "",
      held_by:
        mailHeldBy === undefined
          ? null
          : {
              provider: mailHeldBy.provider,
              via: mailHeldBy.via,
              name: mailHeldBy.name,
            },
      folders: [...read.folders],
      counts,
      reach: { from: ofRecords.reach.from ?? null, until },
      spans: ofRecords.spans === undefined ? null : [...ofRecords.spans],
      complete: read.complete,
      // How many a relayed read listed, newest first, where older ones were not reached (RLY21).
      newest: read.newest ?? null,
      not_read: [...read.notRead],
      skipped: [...read.skipped],
      // Why it could not be read: its sign-in lapsed, or not just now (OWN8).
      lapsed: lapsed === undefined ? null : lapsed.name,
      failed: failed ?? null,
      left_out: roster === undefined ? null : { ...roster.leftOut },
      quiet:
        ofRecords.quiet === undefined
          ? null
          : {
              owed: ofRecords.quiet.owed,
              unanswered: ofRecords.quiet.unanswered,
              first_time: ofRecords.quiet.firstTime,
              days: ofRecords.quiet.days,
            },
      // Whom the count included, as the job's start kept it (QCN52).
      scope: scope ?? null,
      // Which first-time senders the decision layer's second read moved to notices (QCN14).
      second_read:
        secondRead === undefined
          ? null
          : { ...secondRead, moved: [...secondRead.moved] },
      people: roster?.people ?? rows.length,
      rows: rows.length,
      listed: [...listed],
      gone_quiet: [...quiet],
      relay_calls: relayed,
      split: splitSaid ?? null,
      windows: windows.length === 0 ? null : windows,
      line,
    };
    // The rows the answer lists go first, each keeping its id, so an item too long for every row
    // never leaves one of them out (QCN41): those gone quiet came last in the rows' order, and the
    // first-time senders listed were the first left off.
    const listedFirst = new Set(listed);
    rows = [
      ...rows.filter(({ row }) => listedFirst.has(row)),
      ...rows.filter(({ row }) => !listedFirst.has(row)),
    ];
    const { text, kept: keptRows } = recordsEvidenceText(
      kept,
      rows.map(({ row, line: rowLine, thread }) =>
        thread === undefined
          ? { row, line: rowLine }
          : { row, line: rowLine, thread }
      )
    );
    const shown = rows.slice(0, keptRows);
    noteIfSmuggled(context.session.auth, text, "connector");
    await noteConnectorRead(context.session.auth, text, { via: "connector" });
    const evidenceId = await recordEvidence(context, {
      kind: "connector",
      source: recordsSource,
      text,
    });
    // Codes and counts alone: which source, how it went, how it was reached (OWN11).
    traceMetric("records.read", 1, {
      market: worker.market,
      kind: input.source,
      outcome:
        failed !== undefined ? "failed" : read.complete ? "complete" : "cut",
      via: holder?.via ?? "none",
    });
    traceMetric("records.rows", shown.length, {
      market: worker.market,
      kind: input.source,
    });
    traceMetric("records.calls", budget.calls, {
      market: worker.market,
      kind: input.source,
      via: holder?.via ?? "none",
    });
    if (lapsed !== undefined) {
      return refused(
        `Their ${lapsed.name} connection needs signing in again, so nothing could be read. Say so in one line, with that one step; nothing was read.`
      );
    }
    if (failed !== undefined) {
      return refused(
        failed === "lapsed"
          ? "Their account's sign-in needs doing again, so nothing could be read. Say so in one line; nothing was read."
          : "Their account could not be read just now. Say so in one line; nothing was read."
      );
    }
    const prompts = await turnPrompts({
      taskId: worker.taskId,
      market: worker.market,
    });
    return {
      read: kept,
      rows: shown.map(({ row, line: rowLine, thread, about }) =>
        Object.assign(
          { row, line: rowLine },
          about,
          thread === undefined ? {} : { thread }
        )
      ),
      evidence_id: evidenceId,
      note: prompts.text(
        holder === undefined ? "note/records.unheld" : "note/records.read"
      ).text,
    };
  },
});

/**
 * Offered to a job's worker alone, where they connected mail, a calendar, contacts or a CRM: our
 * own Google and Microsoft grants and an Outlook held through the connection they made.
 */
export default defineDynamic((context) =>
  resolveConnectedTools(
    context,
    [...mailboxOffers, "hubspot", "attio", "affinity", "salesforce"],
    { "task-worker": { tally } }
  )
);
