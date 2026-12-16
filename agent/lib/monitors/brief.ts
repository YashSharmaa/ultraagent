/**
 * What a brief is gathered from (decisions WT9 and WT10), each read through the market's gated
 * ports with their own grant, and each one that fails left out rather than guessed at: today's
 * meetings from their calendar; replies they owe from their inbox (a person wrote, more than a day
 * ago, wanting an answer, and they have not answered; each with its thread for [Draft n], F63); their chasers due today, those that closed because the other
 * side replied, and for the week those that slipped; bills and trips due from what was filed; a
 * morning's watches with their last reading; and for the week, what got done, counted from the
 * ledger. Deals that moved are the CRM's, 7G's read, wired at integration.
 */
import { productionComposition } from "@compose/production";
import type { CalendarEvent } from "@core/ports/calendar";
import type { Ctl } from "@core/ports/common";
import { filedFactsSchema } from "@core/agent-mail/filing";
import {
  addressIn,
  fromAPerson,
  localInstant,
  nameIn,
  wantsAnAnswer,
} from "@core/monitors/chase";
import { localDay } from "@core/monitors/cadence";
import { filedName } from "@core/monitors/filed";
import type { Monitor } from "@db/services/monitors";
import { listMonitors, replyWatchesSince } from "@db/services/monitors";
import type {
  BriefChaser,
  BriefDue,
  BriefKind,
  BriefMeeting,
  BriefOwed,
  BriefParts,
  BriefWatch,
  BriefWeekCounts,
} from "@core/proactive/brief";
import { attendeesOf } from "@core/proactive/prep";
import { priceText } from "@core/turn/disclosure";
import { db } from "@db";
import { listFiled } from "@db/services/agent-mail";
import { listAuditEventsForSubject } from "@db/services/audit/ledger";
import { onConnectedAccount } from "../google-workspace/client";
import { within, workMailboxOf } from "../work/mailbox";
import type { Mailbox } from "../work/mailbox";
import type { FailurePlace } from "@core/telemetry/failure-places";
import { logFailure } from "../messaging/trace";
import { ownAddressOf } from "../proactive/busy";
import { dealsMovedSince } from "../work/briefs";
import { accountOwnerOf } from "./read";
import { readWeather, weatherLine } from "@core/automations/weather";
import { personZone } from "@core/turn/timezone/person";
import { readConversationForProactive } from "@db/services/proactive";
import { profileCityOf } from "@db/services/automations";
import { accessScopeForUser } from "@shared/identity/access-scope";
import { weatherTextOf } from "../automations/read";

const readLimitMs = 10_000;
const dayMs = 24 * 60 * 60_000;
/** Threads looked at for replies owed, the newest first. */
const owedLooked = 12;
/** Replies owed that are older than this are not today's. */
const owedWithinDays = 7;

type GatedStack = ReturnType<(typeof productionComposition)["stackFor"]>;

/** `what` is one of the closed list's places, so `ops.failure` can count it by name (F9). */
function settled<T>(promise: Promise<T>, fallback: T, what: FailurePlace) {
  return promise.catch((cause: unknown) => {
    logFailure(what, cause);
    return fallback;
  });
}

/** Where today starts and ends for them, as instants. */
function todayBounds(zone: string, now: number) {
  const today = localDay(zone, now).day;
  const tomorrow = localDay(zone, now + dayMs).day;
  const from = localInstant(`${today}T00:00`, zone) ?? now - dayMs / 2;
  const until = localInstant(`${tomorrow}T00:00`, zone) ?? from + dayMs;
  return { from, until };
}

async function meetingsToday(input: {
  readonly stack: GatedStack;
  readonly userId: string;
  readonly mailbox: Mailbox;
  readonly mine: string | undefined;
  readonly zone: string;
  readonly now: number;
  readonly ctl: () => Ctl;
}): Promise<BriefMeeting[]> {
  const { from, until } = todayBounds(input.zone, input.now);
  const events: readonly CalendarEvent[] = await onConnectedAccount({
    userId: input.userId,
    provider: input.mailbox,
    stack: input.stack,
    ability: "calendar.read",
    ctl: input.ctl,
    execute: (gated, access, callCtl) =>
      gated.calendar.listEvents(
        {
          access,
          calendarId: "primary",
          timeMin: new Date(
            Math.max(from, input.now - 60 * 60_000)
          ).toISOString(),
          timeMax: new Date(until).toISOString(),
          maxResults: 30,
        },
        callCtl
      ),
  });
  const mine = new Set(input.mine === undefined ? [] : [input.mine]);
  return events
    .filter(
      (event) =>
        event.status !== "cancelled" &&
        event.start.includes("T") &&
        Date.parse(event.end) > input.now
    )
    .toSorted((one, other) => Date.parse(one.start) - Date.parse(other.start))
    .map((event) => {
      const { people, outside } = attendeesOf(event, mine);
      return {
        eventId: event.id,
        title: event.summary,
        start: event.start,
        end: event.end,
        people: people.map(({ name }) => name),
        outside: outside && people.length > 0,
      };
    });
}

/**
 * Threads a person wrote to them in the last week, more than a day ago, that they have not
 * answered: the newest dozen of their inbox's, each thread read to see whose word was last.
 */
async function repliesOwed(input: {
  readonly stack: GatedStack;
  readonly userId: string;
  readonly mailbox: Mailbox;
  readonly mine: string | undefined;
  readonly now: number;
  readonly ctl: () => Ctl;
}): Promise<BriefOwed[]> {
  const found = await onConnectedAccount({
    userId: input.userId,
    provider: input.mailbox,
    stack: input.stack,
    ability: "mail.read",
    ctl: input.ctl,
    execute: async (gated, access, callCtl) =>
      input.mailbox === "google"
        ? gated.mail.search(
            {
              access,
              text: `in:inbox newer_than:${String(owedWithinDays)}d older_than:1d -category:promotions -category:social -category:updates -category:forums`,
              maxResults: owedLooked,
            },
            callCtl
          )
        : // Outlook's inbox newest first, the week's window held here (WA13).
          within(
            await gated.mail.search(
              { access, text: "", maxResults: owedLooked * 3 },
              callCtl
            ),
            {
              from: input.now - owedWithinDays * dayMs,
              until: input.now - dayMs,
            }
          ).slice(0, owedLooked),
  });
  const people = found.filter((message) => fromAPerson(message.from));
  const owed: BriefOwed[] = [];
  const seenThreads = new Set<string>();
  for (const message of people) {
    if (seenThreads.has(message.threadId)) continue;
    seenThreads.add(message.threadId);
    // oxlint-disable-next-line eslint/no-await-in-loop -- A dozen at most, one at a time.
    const thread = await onConnectedAccount({
      userId: input.userId,
      provider: input.mailbox,
      stack: input.stack,
      ability: "mail.read",
      ctl: input.ctl,
      execute: (gated, access, callCtl) =>
        gated.mail.readThread({ access, threadId: message.threadId }, callCtl),
    }).catch(() => undefined);
    const last = thread?.messages.at(-1);
    if (!last) continue;
    const lastFrom = addressIn(last.from);
    // Their word was last: nothing owed.
    if (lastFrom !== undefined && lastFrom === input.mine) continue;
    if (!fromAPerson(last.from)) continue;
    // A word check, as a chaser's: "FYI, no need to reply" is owed nothing (F63, KT9 b).
    if (
      !wantsAnAnswer({
        from: last.from,
        to: undefined,
        date: last.date,
        subject: last.subject,
        snippet: `${last.snippet}\n${last.body.slice(0, 600)}`,
      }).wants
    ) {
      continue;
    }
    const at = Date.parse(last.date ?? "");
    if (Number.isNaN(at) || input.now - at < dayMs) continue;
    owed.push({
      from: nameIn(last.from),
      subject: last.subject,
      receivedAt: at,
      threadId: thread?.id ?? message.threadId,
      mailbox: input.mailbox,
    });
  }
  return owed.toSorted((one, other) => one.receivedAt - other.receivedAt);
}

function scopeOf(monitor: Monitor) {
  return { workspaceId: monitor.workspaceId, userId: monitor.createdByUserId };
}

/** Who a chaser is about, and what, as a brief's line names them. */
function chaserNamed(monitor: Monitor) {
  return monitor.target.kind === "reply"
    ? {
        who: nameIn(monitor.target.chase?.to ?? monitor.target.from),
        about: monitor.target.chase?.about,
      }
    : undefined;
}

/** Their chasers: due today, closed by a reply since `since`, and for the week those that slipped. */
async function chasersOf(input: {
  readonly monitor: Monitor;
  readonly zone: string;
  readonly now: number;
  readonly since: number;
}) {
  const scope = scopeOf(input.monitor);
  const { from, until } = todayBounds(input.zone, input.now);
  const [live, touched] = await Promise.all([
    listMonitors(db, scope),
    replyWatchesSince(db, { scope, since: input.since }),
  ]);
  const due: BriefChaser[] = live.flatMap((monitor) => {
    if (monitor.target.kind !== "reply" || !monitor.target.chase) return [];
    const at = monitor.target.chase.at;
    if (monitor.status !== "active" || at < from || at >= until) return [];
    const who = chaserNamed(monitor);
    return who ? [{ ...who, at }] : [];
  });
  const replied: BriefChaser[] = touched.flatMap((monitor) => {
    const chase = monitor.state.reply?.chase;
    if (chase?.closedBy !== "replied" || (chase.closedAt ?? 0) < input.since) {
      return [];
    }
    const who = chaserNamed(monitor);
    return who ? [{ ...who, at: chase.closedAt ?? input.now }] : [];
  });
  const slipped: BriefChaser[] = touched.flatMap((monitor) => {
    const chase = monitor.state.reply?.chase;
    if (chase?.firedAt === undefined || chase.closedBy === "replied") return [];
    const who = chaserNamed(monitor);
    return who ? [{ ...who, at: chase.firedAt }] : [];
  });
  return { due, replied, slipped, live };
}

/** Bills due and trips coming up in the next two days, from what was filed for them. */
async function dueSoon(userId: string, zone: string, now: number) {
  const today = localDay(zone, now).day;
  const until = localDay(zone, now + 2 * dayMs).day;
  const rows = await listFiled(db, { userId, limit: 50 });
  return rows.flatMap((row): BriefDue[] => {
    if (row.kind !== "bill" && row.kind !== "trip") return [];
    const facts = filedFactsSchema.safeParse(row.facts);
    const on = facts.success ? facts.data.date : undefined;
    if (!facts.success || on === undefined || on < today || on > until)
      return [];
    return [{ what: filedName(facts.data), on, amount: facts.data.amount }];
  });
}

/** A watch's last reading, as the morning's line says it. */
function readingOf(monitor: Monitor): BriefWatch | undefined {
  const { state } = monitor;
  if (monitor.kind === "price" && state.price) {
    return {
      label: monitor.label,
      now: priceText({
        amountMinor: state.price.lastMinor,
        currency: state.price.currency ?? "USD",
      }),
    };
  }
  if (monitor.kind === "fare" && state.fare) {
    const cheapest = state.fare.dates.reduce<number | undefined>(
      (low, each) =>
        low === undefined || each.lastMinor < low ? each.lastMinor : low,
      undefined
    );
    return cheapest === undefined
      ? undefined
      : {
          label: monitor.label,
          now: `from ${priceText({ amountMinor: cheapest, currency: state.fare.currency ?? "USD" })}`,
        };
  }
  return undefined;
}

/**
 * The sends that are emails of theirs, by the name on their row: a tool's own name, or a chain's
 * email (`chain_mail`). A message to someone through us, a post, a Telegram reply as them or a
 * file handed over is a send but no email (AFV, after AF14). A chaser is counted apart.
 */
const mailSends: ReadonlySet<string> = new Set([
  "gmail-send",
  "outlook-send",
  "mail-send-drafts",
  "agent-email-send",
  "chain_mail",
]);

/**
 * The week's done, from the ledger: mail sent, chasers sent and CRM writes, by their rows. Only
 * those two types are read: the newest 500 of every row undercounted a busy week, whose reads
 * pushed its sends out (W-30 in `e2e-work`'s whole run: "1 email sent" against 2 rows; KT9).
 */
async function weekCounts(input: {
  readonly subject: string;
  readonly since: number;
  readonly meetingsHeld: number;
}): Promise<BriefWeekCounts> {
  const rows = await listAuditEventsForSubject(db, {
    subjectHash: input.subject,
    since: new Date(input.since),
    types: ["send.third_party", "connector.write"],
    limit: 5000,
  });
  const sends = rows.filter((row) => row.type === "send.third_party");
  return {
    // Emails, not sends: a batch of drafts sent on one yes is one row that says how many (CWK9).
    mailSent: sends
      .filter((row) => mailSends.has(row.reasonCode ?? ""))
      .reduce((sum, row) => sum + Math.max(1, row.itemCount ?? 1), 0),
    chasersSent: sends.filter((row) => row.reasonCode === "chaser").length,
    // A CRM write's row names its tool (`crm-update`, `crm-create-contact`) and its target as the
    // tool call, so the target never said "crm" and no CRM change was ever counted (KT9).
    crmChanges: rows.filter(
      (row) =>
        row.type === "connector.write" &&
        (row.reasonCode?.startsWith("crm-") ?? false)
    ).length,
    meetingsHeld: input.meetingsHeld,
  };
}

/** Meetings with someone else that ended this week, before now. */
async function meetingsHeld(input: {
  readonly stack: GatedStack;
  readonly userId: string;
  readonly mailbox: Mailbox;
  readonly since: number;
  readonly now: number;
  readonly ctl: () => Ctl;
}) {
  const events = await onConnectedAccount({
    userId: input.userId,
    provider: input.mailbox,
    stack: input.stack,
    ability: "calendar.read",
    ctl: input.ctl,
    execute: (gated, access, callCtl) =>
      gated.calendar.listEvents(
        {
          access,
          calendarId: "primary",
          timeMin: new Date(input.since).toISOString(),
          timeMax: new Date(input.now).toISOString(),
          maxResults: 100,
        },
        callCtl
      ),
  });
  return events.filter(
    (event) =>
      event.status !== "cancelled" &&
      event.start.includes("T") &&
      Date.parse(event.end) <= input.now &&
      event.attendees.some((who) => who !== event.organizer)
  ).length;
}

/** Everything one brief is made of, read now. */
export async function gatherBrief(input: {
  readonly monitor: Monitor;
  readonly kind: BriefKind;
  readonly subject: string;
  readonly zone: string;
  readonly now: number;
  /** When the last brief went, so "they replied" says only what is new. */
  readonly since: number;
}): Promise<BriefParts> {
  const { monitor, zone, now } = input;
  const stack = productionComposition.stackFor(monitor.market);
  const userId = accountOwnerOf(monitor.createdByUserId);
  const ctl = (): Ctl => ({
    market: monitor.market,
    signal: AbortSignal.timeout(readLimitMs),
    correlationHash: input.subject,
    consumer: "brief",
  });
  const [calendarOn, mailOn] = await Promise.all([
    stack.available("calendar", ctl()).catch(() => false),
    stack.available("mail", ctl()).catch(() => false),
  ]);
  // Their Gmail and Google Calendar, or their Outlook where that is what they have (WA13).
  const mailbox = await workMailboxOf(userId);
  const mine = mailOn
    ? await ownAddressOf({ stack, userId, ctl, mailbox })
    : undefined;
  const weekFrom = now - 5 * dayMs;
  const [meetings, owed, chasers, due, deals, held] = await Promise.all([
    calendarOn && input.kind !== "week"
      ? settled(
          meetingsToday({ stack, userId, mailbox, mine, zone, now, ctl }),
          [],
          "brief meetings"
        )
      : Promise.resolve([]),
    mailOn && input.kind !== "morning"
      ? settled(
          repliesOwed({ stack, userId, mailbox, mine, now, ctl }),
          [],
          "brief owed"
        )
      : Promise.resolve([]),
    settled(
      chasersOf({
        monitor,
        zone,
        now,
        since: input.kind === "week" ? weekFrom : input.since,
      }),
      { due: [], replied: [], slipped: [], live: [] },
      "brief chasers"
    ),
    settled(dueSoon(userId, zone, now), [], "brief due"),
    input.kind === "morning"
      ? Promise.resolve([])
      : settled(
          // The CRM's open deals that moved since the last brief, on their own CRM grant (7G's
          // read, wired at integration, decision XA3). No CRM that may be read, no part.
          dealsMovedSince({
            userId,
            market: monitor.market,
            since: input.since,
          }),
          [],
          "brief deals"
        ),
    calendarOn && input.kind === "week"
      ? settled(
          meetingsHeld({ stack, userId, mailbox, since: weekFrom, now, ctl }),
          0,
          "brief held"
        )
      : Promise.resolve(0),
  ]);
  const weather =
    input.kind === "morning"
      ? await settled(
          morningWeather({ monitor, ctl }),
          undefined,
          "brief weather"
        )
      : undefined;
  const week =
    input.kind === "week"
      ? await settled(
          weekCounts({
            subject: input.subject,
            since: weekFrom,
            meetingsHeld: held,
          }),
          undefined,
          "brief week"
        )
      : undefined;
  return {
    meetings,
    owed,
    chasersDue: chasers.due,
    replied: chasers.replied,
    due,
    watching: chasers.live.flatMap((each) => readingOf(each) ?? []),
    deals,
    week,
    slipped: input.kind === "week" ? chasers.slipped : undefined,
    weather,
  };
}

/** Zones that cover a whole country, whose city names says nothing of where someone is. */
const countryZones: ReadonlySet<string> = new Set([
  "Asia/Kolkata",
  "Asia/Calcutta",
]);

/**
 * Today's weather where they are, for the morning brief (wave 7's leftover 8, AT8), through the
 * search we already have and read in code: the city on their own profile, else the city their zone
 * is named for where they or their phone said it and it names one place. Nothing where neither says
 * a city, or the text gave no figure.
 */
async function morningWeather(input: {
  readonly monitor: Monitor;
  readonly ctl: () => Ctl;
}) {
  const { monitor } = input;
  const profileCity = await profileCityOf(
    db,
    accessScopeForUser(monitor.createdByUserId).workspaceId
  ).catch(() => undefined);
  const row = await readConversationForProactive(db, monitor.conversationId);
  const zone = row ? personZone(row, Date.now()) : undefined;
  const zoneCity =
    zone?.basis === "stated" && !countryZones.has(zone.zone)
      ? zone.zone.split("/").at(-1)?.replaceAll("_", " ")
      : undefined;
  const city = profileCity ?? zoneCity;
  if (city === undefined || city === "") return undefined;
  const stack = productionComposition.stackFor(monitor.market);
  const text = await weatherTextOf({ stack, city, ctl: input.ctl() });
  const reading = text === undefined ? undefined : readWeather(text);
  if (reading === undefined) return undefined;
  const line = weatherLine(reading);
  return line === "" ? undefined : { city, line };
}
