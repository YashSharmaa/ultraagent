/**
 * The monitor sweep (wave 4, E, decisions MN1 to MN9; wave 7, 7C, WT1 to WT14). Every five
 * minutes, from `agent/schedules/monitors.ts`, or from `/internal/proactive/monitors` on a host
 * with no schedule runner: due monitors are claimed under a lease, each is looked at through the
 * market's gated ports, judged in code with no model (`core/monitors/check.ts`, `fare.ts`,
 * `slot.ts`, `chase.ts`), and what it finds goes to the person through `reachPerson`, the one way
 * we start a conversation, as a report on something they set up: their stop, quiet hours, the
 * day's cap and a crisis pause all hold it, a meeting they are in holds what can wait (WT13), and
 * an alert held back waits on the row until it can go. Nothing here sends to anyone else, pays,
 * books or acts: a chaser's draft goes only when they tap [Send] on it (`taps.ts`), and a hit's
 * offer is a question whose yes starts a job that asks again at the exact amount.
 *
 * Before anything is read, `mayWorkFor` asks whether anything could go to them at all, so the
 * mail of someone who said stop is not read every hour. Reads of one site are held to an hourly
 * budget across everyone (`takeRequestSlot`), and monitors on the same address share one read.
 * A brief at a time of theirs is put together from fresh reads and goes at that time (WT9).
 */
import { productionComposition } from "@compose/production";
import { featureOnIn } from "@core/control-plane/decide";
import { channelIdSchema } from "@core/control-plane/types";
import type { ControlPlane } from "@core/control-plane/types";
import { BrowserBusyError } from "@core/ports/browser";
import { PortError } from "@core/ports/common";
import type { Ctl } from "@core/ports/common";
import type { ReadablePage } from "@core/ports/page-read";
import { offerKey } from "@core/living/keys";
import {
  daysRun,
  failedForGood,
  hasExpired,
  localDay,
  nextBriefAt,
  nextCheckAt,
  siteRetryAt,
} from "@core/monitors/cadence";
import { filedFactsSchema } from "@core/agent-mail/filing";
import { batchFor, laterCounter } from "@core/monitors/batch";
import type { MailBatch } from "@core/monitors/batch";
import { chaseDueNow, judgeChase } from "@core/monitors/chase";
import {
  judgeCalendar,
  judgePage,
  judgePrice,
  judgeReply,
} from "@core/monitors/check";
import type {
  MailSeen,
  MonitorHit,
  MonitorJudgement,
} from "@core/monitors/check";
import { fareDatesFrom, judgeFare } from "@core/monitors/fare";
import type { FareRead } from "@core/monitors/fare";
import { judgeFiled } from "@core/monitors/filed";
import type { FiledSeen } from "@core/monitors/filed";
import {
  alertButtons,
  chaseButtons,
  draftButtons,
  prepButtons,
} from "@core/monitors/keys";
import { monitorLimits } from "@core/monitors/model";
import type { MonitorCopy, MonitorState } from "@core/monitors/model";
import { offerOfHit } from "@core/monitors/offer";
import { judgeSlot } from "@core/monitors/slot";
import {
  alertText,
  cantReadText,
  chaseText,
  expiredText,
} from "@core/monitors/words";
import { briefText } from "@core/proactive/brief";
import { heldByMeeting } from "@core/proactive/decide";
import type { ButtonRows } from "@core/ports/channel";
import { openOfferSchema } from "@core/turn/offer";
import type { OpenOffer } from "@core/turn/offer";
import { personZone } from "@core/turn/timezone/person";
import { db } from "@db";
import { readConversationForProactive } from "@db/services/proactive";
import { takeRequestSlot } from "@db/services/request-windows";
import { filedItemOf, filedUnderReference } from "@db/services/agent-mail";
import {
  claimDueMonitors,
  claimMonitorNow,
  endParkedPastExpiry,
  finishMonitorCheck,
  monitorStatusOf,
  renewMonitorLeases,
  wakeParkedMonitors,
} from "@db/services/monitors";
import type { Monitor } from "@db/services/monitors";
import type { ConnectorProvider } from "@core/ports/connector";
import { heldLimitOf, lapsedProviderOf } from "../google-workspace/client";
import { mayWorkFor, reachPerson } from "../messaging/proactive";
import { subjectHash } from "../messaging/subject";
import { logFailure, traceMetric } from "../messaging/trace";
import { mayRunIn } from "../rights/may-run";
import { inMeetingNow } from "../proactive/busy";
import { gatherBrief } from "./brief";
import { draftChaser } from "./chase";
import { pullFromMail } from "./pull";
import {
  accountOwnerOf,
  priceSeenInBrowser,
  priceSeenOf,
  readFareDate,
  readSlotPage,
  readWatchedCalendar,
  readWatchedMail,
  readWatchedPage,
} from "./read";
import { monitorCopyOf, monitorsOn } from "./switch";
import { chainTakesHit } from "../errands/chain-events";
import {
  countConsumerRead,
  coveredBy,
  pushedMailboxOf,
} from "../mail-push/batch";
import { isErrandWatch } from "./errand";
import { lookAtErrandWatch } from "./errand-look";
import { lookAtPlace, placeLookAt } from "../automations/place";
import { standingNewsWaits } from "../automations/cadence";
import { lookUnconfirmed } from "../circles/care";
import { changeCardOf } from "@core/monitors/change-card";
import { sendChangeCard } from "./change-card";
import { currencyOfCountry } from "@core/browser/market-search";

/** Monitors looked at in one sweep. The rest are next, oldest due first. */
const perSweep = 50;
/** Long enough for one look and one send. A replica that dies frees its claims after this. */
const leaseMs = 4 * 60_000;
const readLimitMs = 15_000;
/** A browser's look, which opens, draws and reads a page. */
const browserLimitMs = 40_000;
const hourMs = 60 * 60_000;
/** Someone nothing may go to right now is looked at again this much later, and not read. */
const notNowMs = 6 * hourMs;
/** A channel that would not carry an alert is tried again after this. */
const refusedRetryMs = hourMs;
/** A held alert goes this long after the meeting that held it ends. */
const afterMeetingMs = 2 * 60_000;
/**
 * A read put off because every browser was busy comes back at the next sweep (RW9): the pool is
 * busy for minutes, not the hour a site's spent budget waits, and a busy pool is no sign of a page.
 */
const sweepMs = 5 * 60_000;

export type MonitorOutcome =
  | "quiet"
  | "alerted"
  /** A chain's watch hit, and its chain took it (`on_hit: fire`, 8A, CH3). */
  | "fired"
  | "held"
  | "ended"
  | "unreadable"
  | "deferred"
  | "stopped"
  | "skipped";

interface Claimed {
  readonly monitor: Monitor;
  readonly token: string;
}

interface SweepContext {
  readonly now: number;
  readonly plane: ControlPlane;
  readonly copy: MonitorCopy;
  /** One read per address per market in a sweep, shared by whoever watches it. */
  readonly pages: Map<string, Promise<ReadablePage>>;
  /**
   * One read of a fare's results page per market, route and date in a sweep, shared by whoever
   * watches it (RW9): a public page read with no login, as a price is, and one slot of the site's
   * hourly budget for all of them. Made where the sweep starts; a check on its own has none.
   */
  readonly fares?: Map<string, Promise<FareLooked>>;
  /** How this look came: a mailbox's push, or the sweep's poll (ae-r1, AE9's latency tag). */
  readonly via?: "push" | "poll" | undefined;
  /**
   * The push look's one read of their mailbox (round 7, R7-2): a reply watch, a chaser or an errand
   * watch takes from it what came after its own counter, with no read of its own.
   */
  readonly mail?: MailBatch | undefined;
}

/** What one date of a fare came to, and the page it was read on. */
type FareLooked = Awaited<ReturnType<typeof readFareDate>>;

/** Every browser this deployment may run is in use: nothing was read, and nothing is wrong. */
function isBrowserBusy(cause: unknown) {
  return (
    cause instanceof BrowserBusyError ||
    (cause instanceof PortError && cause.code === "browser.busy")
  );
}

interface Person {
  readonly subject: string;
  readonly zone: string;
}

/** Who they are and where, for the ledger's subject and the zone an alert's times are in. */
async function personOf(monitor: Monitor, now: number) {
  const row = await readConversationForProactive(db, monitor.conversationId);
  const channel = channelIdSchema.safeParse(row?.channel);
  if (!row || !channel.success) return undefined;
  return {
    subject: subjectHash(channel.data, row.externalId),
    zone: personZone(row, now).zone ?? "UTC",
  };
}

/**
 * Writes what a check came to under its lease. A write its row's token refuses is a reading thrown
 * away, because another sweep holds it now, and that is counted (`monitor.fenced`, RW8).
 */
async function fenced(
  monitor: { readonly market: string; readonly kind: string },
  written: Promise<boolean>
) {
  const landed = await written;
  if (!landed) {
    traceMetric("monitor.fenced", 1, {
      market: monitor.market,
      kind: monitor.kind,
    });
  }
  return landed;
}

function finish(
  claim: Claimed,
  now: number,
  change: Omit<Parameters<typeof finishMonitorCheck>[1], "id" | "token" | "now">
) {
  return fenced(
    claim.monitor,
    finishMonitorCheck(db, {
      id: claim.monitor.id,
      token: claim.token,
      // A next look set meanwhile, sooner than this one's, stands (AE104).
      read: claim.monitor,
      now,
      ...change,
    })
  );
}

function nextNormal(monitor: Monitor, now: number, failures = 0) {
  return nextCheckAt({
    id: monitor.id,
    now,
    everyMinutes: monitor.everyMinutes,
    failures,
    expiresAt: monitor.expiresAt.getTime(),
  });
}

function withoutPending(state: MonitorState): MonitorState {
  const { pending: _sent, ...rest } = state;
  return rest;
}

/** The buttons an alert of this monitor carries, from what is pending: rebuilt, never stored. */
function buttonsOf(
  monitor: Monitor,
  pending: NonNullable<MonitorState["pending"]>,
  copy: MonitorCopy
): ButtonRows | undefined {
  if (pending.taps === "chase") return chaseButtons(monitor.id, copy);
  return alertButtons({
    monitorId: monitor.id,
    offerKey: (() => {
      const offer = openOfferSchema.safeParse(pending.offer).data;
      return offer === undefined ? undefined : offerKey(offer.pick);
    })(),
    keeps: pending.taps === "stop",
    copy,
  });
}

interface Said {
  readonly key: string;
  readonly text: string;
  readonly state: MonitorState;
  readonly ends?: "done" | "expired" | "failed" | undefined;
  readonly hit?: boolean | undefined;
  readonly failures?: number | undefined;
  readonly offer?: OpenOffer | undefined;
  readonly taps?: "chase" | "stop" | undefined;
  /** A chaser: once said, it waits on them rather than ending (WT6). */
  readonly waits?: boolean | undefined;
  /** A time they named, such as a chaser's deadline, so the cap does not hold it (NL13). */
  readonly askedForThisTime?: boolean | undefined;
  /**
   * When it was meant to go: a chaser's time. Gone more than a quarter hour late (an outage, a
   * crisis pause), it says it was held back (W-46).
   */
  readonly dueAt?: number | undefined;
  /** A page change's before-and-after card, drawn as it goes, before its words (XH4). */
  readonly card?: NonNullable<MonitorState["pending"]>["card"];
}

/**
 * Say one thing to them about this monitor, or keep it on the row until it can be said. `ends`
 * is what the monitor becomes once it has been said. A stop that came in while it was being
 * checked wins over anything it found.
 */
async function deliver(
  claim: Claimed,
  context: SweepContext,
  said: Said
): Promise<MonitorOutcome> {
  const { monitor } = claim;
  const { now } = context;
  if ((await monitorStatusOf(db, monitor.id)) !== "active") {
    await finish(claim, now, { nextCheckAt: now + hourMs, deferred: true });
    return "stopped";
  }
  const entry: NonNullable<MonitorState["pending"]> = {
    key: said.key,
    text: said.text,
    at: said.state.pending?.at ?? now,
    ends: said.ends,
    hit: said.hit,
    offer: said.offer,
    taps: said.taps,
    waits: said.waits,
    card: said.card,
  };
  const pending: MonitorState = { ...said.state, pending: entry };
  const askedForThisTime = said.askedForThisTime === true;
  // A watch that goes on tells them again only as often as the cadence allows: one an errand every
  // 5 minutes, one a person every 2 (BD2; AT14). Its first alert, and any that ends it, always go.
  if (said.hit === true && monitor.afterHit === "keep" && monitor.hits > 0) {
    const waits = await standingNewsWaits({
      conversationId: monitor.conversationId,
      errandLastAt: monitor.lastHitAt?.getTime(),
      monitorId: monitor.id,
      now,
    });
    if (waits !== undefined && waits > now) {
      await finish(claim, now, {
        state: pending,
        nextCheckAt: waits,
        failures: said.failures,
      });
      return "held";
    }
  }
  // In a meeting with someone, what can wait waits for its end (WT13).
  if (
    heldByMeeting({
      kind: "report",
      askedForThisTime,
      urgent: monitor.atNight,
    })
  ) {
    const person = await personOf(monitor, now);
    const until = person
      ? await inMeetingNow({
          userId: accountOwnerOf(monitor.createdByUserId),
          market: monitor.market,
          subject: person.subject,
          now,
        })
      : undefined;
    if (until !== undefined && until > now) {
      await finish(claim, now, {
        state: pending,
        nextCheckAt: until + afterMeetingMs,
        failures: said.failures,
      });
      return "held";
    }
  }
  // A hit's offer goes with it, and `reachPerson` keeps it as a row of source `watch` beside the
  // alert (7A's ER6), so a yes, a number or the button runs it in code inside its time (WT4).
  const reached = await reachPerson({
    kind: "report",
    conversationId: monitor.conversationId,
    key: said.key,
    text: said.text,
    askedForThisTime,
    // Through their quiet hours only when they said to be told even at night (N12, NL14).
    urgent: monitor.atNight,
    requestedAt: monitor.createdAt.getTime(),
    dueAt: said.dueAt,
    offer: said.offer,
    buttons: buttonsOf(monitor, entry, context.copy),
    // One message whenever it carries buttons, so they sit under what they answer: a chaser
    // with its draft's lines as they will be sent (WT6), a hit with its offer (WT4).
    whole: said.taps !== undefined || said.offer !== undefined,
    // A page change's before-and-after card leads its words, once they may go (XH4).
    beforeText:
      said.card === undefined
        ? undefined
        : () =>
            sendChangeCard({
              conversationId: monitor.conversationId,
              market: monitor.market,
              key: said.key,
              card: said.card ?? { site: "" },
              copy: context.copy,
            }),
  });
  if ("outcome" in reached) {
    if (reached.outcome === "refused") {
      await finish(claim, now, {
        state: pending,
        nextCheckAt: now + refusedRetryMs,
        failures: said.failures,
      });
      return "held";
    }
    await finish(claim, now, {
      state: withoutPending(said.state),
      nextCheckAt: said.waits
        ? monitor.expiresAt.getTime()
        : nextNormal(monitor, now),
      failures: 0,
      hit: said.hit,
      status: said.waits ? "waiting" : said.ends,
    });
    return "alerted";
  }
  if (reached.action === "hold") {
    // Quiet hours or the day's cap: it goes when they lift, and is not looked for again till then.
    await finish(claim, now, {
      state: pending,
      nextCheckAt: reached.until,
      failures: said.failures,
    });
    return "held";
  }
  // Nothing may go to them: they stopped, or said not to be messaged first.
  const gone = reached.reason === "withdrawn" || reached.reason === "minor";
  await finish(claim, now, {
    state: withoutPending(said.state),
    nextCheckAt: now + notNowMs,
    status: gone ? "stopped" : said.ends,
  });
  return gone ? "stopped" : "deferred";
}

/** A filed row as a check reads it, or nothing when its facts are in a shape this does not know. */
function filedSeenOf(row: {
  readonly id: string;
  readonly kind: FiledSeen["kind"];
  readonly facts: unknown;
  readonly receivedAt: Date;
}): FiledSeen | undefined {
  const facts = filedFactsSchema.safeParse(row.facts);
  return facts.success
    ? {
        id: row.id,
        kind: row.kind,
        facts: facts.data,
        receivedAt: row.receivedAt.getTime(),
      }
    : undefined;
}

/** A filed trip or bill, and what was filed later under its reference (decision AM14). */
async function lookAtFiled(
  monitor: Monitor,
  target: Extract<Monitor["target"], { kind: "filed" }>,
  zone: string,
  now: number
) {
  const userId = accountOwnerOf(monitor.createdByUserId);
  const row = await filedItemOf(db, { userId, id: target.itemId });
  const item = row ? filedSeenOf(row) : undefined;
  const reference = item?.facts.reference;
  const related =
    item && reference
      ? (
          await filedUnderReference(db, {
            userId,
            kind: item.kind,
            reference,
            except: item.id,
          })
        ).flatMap((each) => filedSeenOf(each) ?? [])
      : [];
  return judgeFiled({
    target,
    state: monitor.state,
    item,
    related,
    zone,
    now,
  });
}

/** One read of a site's page, taken from its hourly budget, or nothing when it has none left. */
function siteTurn(monitor: Monitor, now: number) {
  return takeRequestSlot(db, {
    door: "monitor-site",
    source: monitor.host ?? "unknown",
    windowMs: hourMs,
    perSource: monitorLimits.perSitePerHour,
    perEveryone: monitorLimits.pageReadsPerHour,
    now,
  });
}

/** What a look found, and the page a fare's hit was read on, for its offer. */
interface Looked {
  readonly judged: MonitorJudgement;
  readonly link?: string | undefined;
}

/** What makes two fare reads one: the market, the route, the date and what the page is set to. */
function fareKey(
  market: string,
  target: Extract<Monitor["target"], { kind: "fare" }>,
  date: string
) {
  return JSON.stringify([
    market,
    target.from,
    target.to,
    date,
    target.returnOn ?? null,
    target.cabin,
    target.adults,
    target.maxStops ?? null,
    target.currency,
  ]);
}

/**
 * A fare watch: each date it watches now, read in our browser, and judged together (WT2). A date
 * another watch read in this sweep is shared, and takes no second slot (RW9). Every browser busy
 * stops the reads where they are: with none read it is put off, and never counted as unreadable.
 */
async function lookAtFare(input: {
  readonly monitor: Monitor;
  readonly target: Extract<Monitor["target"], { kind: "fare" }>;
  readonly stack: ReturnType<typeof productionComposition.stackFor>;
  readonly ctl: () => Ctl;
  readonly zone: string;
  readonly now: number;
  readonly shared?: Map<string, Promise<FareLooked>> | undefined;
}): Promise<Looked | "site_busy" | "browser_busy"> {
  const { monitor, target, now } = input;
  const watching = fareDatesFrom({
    target,
    today: localDay(input.zone, now).day,
    most: monitorLimits.fareDates,
  });
  // Every date it was for has gone by: it ends, with nothing more to say.
  if (watching.length === 0) return { judged: { outcome: "ended" } };
  const reads: { date: string; read: FareRead }[] = [];
  const links = new Map<string, string>();
  let busy = false;
  for (const date of watching) {
    const key = fareKey(monitor.market, target, date);
    let reading = input.shared?.get(key);
    if (!reading) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One page at a time, each on the site's budget.
      if (!(await siteTurn(monitor, now))) break;
      reading = readFareDate({
        stack: input.stack,
        target,
        date,
        workspaceId: monitor.workspaceId,
        ctl: input.ctl(),
      });
      input.shared?.set(key, reading);
    }
    // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
    const looked = await reading.catch((cause: unknown) => {
      if (isBrowserBusy(cause)) return "busy" as const;
      logFailure("fare read", cause);
      return {
        read: { outcome: "unreadable", reason: "not_results" } as const,
        link: undefined,
      };
    });
    if (looked === "busy") {
      busy = true;
      break;
    }
    reads.push({ date, read: looked.read });
    if (looked.link) links.set(date, looked.link);
  }
  if (reads.length === 0) return busy ? "browser_busy" : "site_busy";
  const judged = judgeFare({ target, state: monitor.state, watching, reads });
  return {
    judged,
    link:
      judged.outcome === "hit" && judged.hit.kind === "fare"
        ? links.get(judged.hit.date)
        : undefined,
  };
}

/**
 * A price: its page's own markup through the plain reader, and where that states no price, our
 * browser (GAP-20, WT1). Once the browser has found it, it is read there from then on.
 */
async function lookAtPrice(input: {
  readonly monitor: Monitor;
  readonly target: Extract<Monitor["target"], { kind: "price" }>;
  readonly context: SweepContext;
  readonly stack: ReturnType<typeof productionComposition.stackFor>;
  readonly ctl: () => Ctl;
}): Promise<MonitorJudgement | "site_busy" | "browser_busy"> {
  const { monitor, target, context, stack } = input;
  const { now } = context;
  const currency =
    target.currency ??
    monitor.state.price?.currency ??
    currencyOfCountry(monitor.market) ??
    "USD";
  const byBrowser = async () => {
    if (!(await siteTurn(monitor, now))) return "site_busy" as const;
    const seen = await priceSeenInBrowser({
      stack,
      url: target.url,
      workspaceId: monitor.workspaceId,
      currency,
      ctl: { ...input.ctl(), signal: AbortSignal.timeout(browserLimitMs) },
    });
    const judged = judgePrice({ target, state: monitor.state, seen });
    return judged.outcome === "quiet" || judged.outcome === "hit"
      ? { ...judged, state: { ...judged.state, via: "browser" as const } }
      : judged;
  };
  if (monitor.state.via === "browser") return byBrowser();
  const shared = `${monitor.market} ${target.url}`;
  let page = context.pages.get(shared);
  if (!page) {
    if (!(await siteTurn(monitor, now))) return "site_busy";
    page = readWatchedPage(stack, target.url, input.ctl());
    context.pages.set(shared, page);
  }
  const judged = judgePrice({
    target,
    state: monitor.state,
    seen: priceSeenOf(await page),
  });
  if (judged.outcome !== "unreadable") return judged;
  // The plain reader met a page drawn by scripts: our browser reads it as a person's would. Every
  // browser busy puts it off, since the plain reader's miss alone says nothing new (RW9).
  return byBrowser().catch((cause: unknown) => {
    if (isBrowserBusy(cause)) return "browser_busy" as const;
    logFailure("monitor browser price", cause);
    return judged;
  });
}

/** A judgement as a look comes to, or the site's budget or a busy browser pool saying not now. */
/** How a reply was placed and what it did, as codes (`monitor.reply_match`, B2X5). */
function countReplyMatch(judged: MonitorJudgement, market: string) {
  if (judged.outcome === "unreadable" || judged.replyMatch === undefined) {
    return;
  }
  traceMetric("monitor.reply_match", 1, {
    market,
    kind: judged.replyMatch.kind,
    outcome: judged.replyMatch.outcome,
  });
}

function judgedOnly(
  judged: MonitorJudgement | "site_busy" | "browser_busy"
): Looked | "site_busy" | "browser_busy" {
  return judged === "site_busy" || judged === "browser_busy"
    ? judged
    : { judged };
}

/** What a watch's own search would have seen of a batch: Gmail's search leaves out spam and trash. */
function searchable(mail: readonly MailSeen[]) {
  return mail.filter(
    ({ labels }) =>
      !(labels ?? []).some((label) => label === "SPAM" || label === "TRASH")
  );
}

/**
 * A reply watch's or a chaser's mail this look (round 7, R7-2 and R7-3): what the push look's batch
 * holds after its own counter; nothing at all where its pushed mailbox has handed it everything up
 * to the mailbox's counter already (unless its chase is due, which is read fresh); or its own read,
 * as before. With it, the counter it has had everything up to after this look.
 */
async function replyMailOf(input: {
  readonly monitor: Monitor;
  readonly target: Extract<Monitor["target"], { kind: "reply" }>;
  readonly since: number;
  readonly context: SweepContext;
  readonly stack: ReturnType<typeof productionComposition.stackFor>;
  readonly ctl: () => Ctl;
}) {
  const { monitor, target, context } = input;
  const { now } = context;
  const userId = accountOwnerOf(monitor.createdByUserId);
  const counter = monitor.state.reply?.historyId;
  const read = () =>
    readWatchedMail({
      stack: input.stack,
      userId,
      target,
      since: input.since,
      ctl: input.ctl,
    });
  // An Outlook watch is read in Outlook, as before: only a Gmail mailbox is pushed.
  if ((target.mailbox ?? "google") !== "google") {
    return { mail: await read(), historyId: counter };
  }
  const batch = context.mail;
  const fromBatch = batchFor(batch, counter);
  if (fromBatch !== undefined && batch !== undefined) {
    countConsumerRead("reply", "batch", monitor.market);
    return {
      mail: searchable(fromBatch),
      historyId: laterCounter(counter, batch.through),
    };
  }
  const pushed = await pushedMailboxOf(userId, context.plane);
  if (
    coveredBy(pushed, counter, now) &&
    !chaseDueNow(target, monitor.state, now)
  ) {
    countConsumerRead("reply", "covered", monitor.market);
    return { mail: [], historyId: counter };
  }
  countConsumerRead("reply", "own_read", monitor.market);
  const mail = await read();
  // A push look's history batch it could not take from (it missed a look, or has no counter yet)
  // still holds everything new up to its end: judged with its own read, the watch goes on from that
  // end at once, and the newest mail never waits on a search that may not hold it yet (R7-15).
  if (batch?.from !== undefined) {
    const own = new Set(mail.map(({ id }) => id));
    return {
      mail: [
        ...mail,
        ...searchable(batch.mail).filter(({ id }) => !own.has(id)),
      ],
      historyId: laterCounter(counter, batch.through),
    };
  }
  // Its own read has seen everything the mailbox's counter held before it: on from there (R7-3).
  return { mail, historyId: laterCounter(counter, pushed?.historyId) };
}

/** A judgement with the counter its look had everything up to (R7-3), which the judges never see. */
function withCounter(
  judged: MonitorJudgement,
  historyId: string | undefined
): MonitorJudgement {
  if (historyId === undefined || judged.outcome === "unreadable") return judged;
  const { state } = judged;
  if (state?.reply === undefined) return judged;
  return {
    ...judged,
    state: { ...state, reply: { ...state.reply, historyId } },
  };
}

/**
 * Look once, through the right port, and judge what was seen. A read that fails is unreadable, and
 * one refused because every browser was busy is put off (RW9): the slot, price and fare reads all
 * open a browser, and a busy pool counted toward the six that stop a watch. A read refused because
 * their sign-in lapsed parks the watch on that provider (ae-r2, AE60): nothing can be read until
 * they connect again, so it counts toward nothing. One an Outlook the connection service holds
 * refused for the relay's own limits this month (its pace for watches, its plan's calls, the spend
 * ceiling) is put off too (OLK29): their mailbox and their connection are fine, and connecting
 * again would change nothing.
 */
async function look(
  claim: Claimed,
  context: SweepContext,
  person: Person
): Promise<
  | Looked
  | "site_busy"
  | "browser_busy"
  | "relay_limit"
  | { readonly parked: ConnectorProvider }
> {
  const { monitor } = claim;
  const { now } = context;
  const stack = productionComposition.stackFor(monitor.market);
  const ctl = (): Ctl => ({
    market: monitor.market,
    signal: AbortSignal.timeout(readLimitMs),
    correlationHash: person.subject,
    // Only a reply watch and a brief read mail here; each counted as its own (R7-7).
    consumer: monitor.target.kind === "brief" ? "brief" : "reply",
  });
  const browserCtl = (): Ctl => ({
    ...ctl(),
    signal: AbortSignal.timeout(browserLimitMs),
  });
  const target = monitor.target;
  const state = monitor.state;
  try {
    switch (target.kind) {
      case "filed":
        return judgedOnly(await lookAtFiled(monitor, target, person.zone, now));
      case "reply": {
        const since = state.reply?.since ?? monitor.createdAt.getTime();
        const { mail, historyId } = await replyMailOf({
          monitor,
          target,
          since,
          context,
          stack,
          ctl,
        });
        const sinceState: MonitorState = {
          ...state,
          reply: {
            since,
            seen: state.reply?.seen ?? [],
            chase: state.reply?.chase,
          },
        };
        const chase = target.chase;
        const judged =
          chase === undefined
            ? judgeReply({ target, state: sinceState, mail, now })
            : judgeChase({
                target: { ...target, chase },
                state: sinceState,
                mail,
                now,
              });
        countReplyMatch(judged, monitor.market);
        return judgedOnly(withCounter(judged, historyId));
      }
      case "calendar": {
        const around = state.calendar ? Date.parse(state.calendar.start) : now;
        const events = await readWatchedCalendar({
          stack,
          userId: accountOwnerOf(monitor.createdByUserId),
          target,
          around: Number.isNaN(around) ? now : around,
          now,
          ctl,
        });
        return judgedOnly(judgeCalendar({ target, state, events, now }));
      }
      case "fare":
        return await lookAtFare({
          monitor,
          target,
          stack,
          ctl: browserCtl,
          zone: person.zone,
          now,
          shared: context.fares,
        });
      case "slot": {
        if (!(await siteTurn(monitor, now))) return "site_busy";
        const page = await readSlotPage({
          stack,
          url: target.url,
          workspaceId: monitor.workspaceId,
          ctl: browserCtl(),
        });
        return judgedOnly(judgeSlot({ target, state, page }));
      }
      case "price":
        return judgedOnly(
          await lookAtPrice({ monitor, target, context, stack, ctl })
        );
      case "page": {
        const shared = `${monitor.market} ${target.url}`;
        let page = context.pages.get(shared);
        if (!page) {
          if (!(await siteTurn(monitor, now))) return "site_busy";
          page = readWatchedPage(stack, target.url, ctl());
          context.pages.set(shared, page);
        }
        return judgedOnly(judgePage({ target, state, page: await page }));
      }
      case "place":
        // A place reminder reads the newest point of a live share, never a site (8B, AT9).
        return judgedOnly(
          await lookAtPlace({
            userId: accountOwnerOf(monitor.createdByUserId),
            target,
            state,
            zone: person.zone,
            now,
          })
        );
      default:
        // A brief is not looked at: it is put together when it is due (`runBrief`).
        return { judged: { outcome: "quiet", state } };
    }
  } catch (cause) {
    if (isBrowserBusy(cause)) return "browser_busy";
    if (heldLimitOf(cause)) return "relay_limit";
    const lapsed = lapsedProviderOf(cause);
    if (lapsed !== undefined) return { parked: lapsed };
    logFailure("monitor read", cause);
    return { judged: { outcome: "unreadable", reason: "read_failed" } };
  }
}

/**
 * A brief at its time (WT9): put together from fresh reads, said at the time they named, through
 * the day's cap and quiet hours as anything they named a time for is (NL13), once a day, and the
 * next one set for its next day where they are then.
 */
async function runBrief(
  claim: Claimed,
  context: SweepContext,
  person: Person,
  target: Extract<Monitor["target"], { kind: "brief" }>
): Promise<MonitorOutcome> {
  const { monitor } = claim;
  const { now, copy } = context;
  const today = localDay(person.zone, now).day;
  const next = nextBriefAt({ target, zone: person.zone, now: now + 60_000 });
  if (monitor.state.brief?.lastDay === today) {
    await finish(claim, now, { nextCheckAt: next, deferred: true });
    return "quiet";
  }
  // Since the last brief, or the last day for the first: what is new is what it says.
  const since = monitor.lastHitAt?.getTime() ?? now - 24 * hourMs;
  const parts = await gatherBrief({
    monitor,
    kind: target.brief,
    subject: person.subject,
    zone: person.zone,
    now,
    since,
  });
  const brief = briefText({
    kind: target.brief,
    parts,
    copy,
    zone: person.zone,
    now,
  });
  const meetings = brief.prepMeetings.map((meeting) => ({
    eventId: meeting.eventId,
    start: meeting.start,
  }));
  // The replies owed it shows, by thread and mailbox, for [Draft n] (F63, CWK9).
  const owed = brief.draftOwed.map(({ threadId, mailbox }) => ({
    threadId,
    mailbox,
  }));
  const state: MonitorState = {
    ...withoutPending(monitor.state),
    brief: { lastDay: today, meetings, owed },
  };
  const buttons = [
    ...(prepButtons({
      monitorId: monitor.id,
      meetings: meetings.length,
      copy,
    }) ?? []),
    ...(draftButtons({ monitorId: monitor.id, owed: owed.length, copy }) ?? []),
  ];
  const reached = await reachPerson({
    kind: "report",
    conversationId: monitor.conversationId,
    key: `monitor:${monitor.id}:brief:${today}`,
    text: brief.text,
    // They named this time (N12, NL13): it goes at it.
    askedForThisTime: true,
    requestedAt: monitor.createdAt.getTime(),
    // One screen, as one message (WT9).
    whole: true,
    buttons: buttons.length === 0 ? undefined : buttons,
  });
  if ("action" in reached && reached.action === "hold") {
    await finish(claim, now, { nextCheckAt: reached.until, deferred: true });
    return "held";
  }
  if ("action" in reached) {
    const gone = reached.reason === "withdrawn" || reached.reason === "minor";
    await finish(claim, now, {
      nextCheckAt: next,
      status: gone ? "stopped" : undefined,
    });
    return gone ? "stopped" : "deferred";
  }
  if (reached.outcome === "refused") {
    // The channel would not carry it: tried again within the hour, still today's.
    await finish(claim, now, {
      nextCheckAt: now + refusedRetryMs,
      deferred: true,
    });
    return "held";
  }
  await finish(claim, now, {
    state,
    nextCheckAt: next,
    hit: true,
    failures: 0,
  });
  return "alerted";
}

/**
 * A care reminder's missed-tap watch (wave 9, 9A; CR7): quiet until its time, ended by a tap or by
 * its person taking back that this watcher is told, and otherwise said once, at the time it was
 * agreed, which the day's cap never holds.
 */
async function runUnconfirmed(
  claim: Claimed,
  context: SweepContext,
  target: Extract<Monitor["target"], { kind: "unconfirmed" }>
): Promise<MonitorOutcome> {
  const { monitor } = claim;
  const { now } = context;
  const looked = await lookUnconfirmed({
    target,
    viewerUserId: accountOwnerOf(monitor.createdByUserId),
    now,
  }).catch((cause: unknown) => {
    logFailure("monitor unconfirmed", cause);
    return undefined;
  });
  if (looked === undefined) {
    await finish(claim, now, {
      nextCheckAt: now + 5 * 60_000,
      failures: monitor.failures + 1,
    });
    return "unreadable";
  }
  if (looked.outcome === "quiet") {
    await finish(claim, now, { nextCheckAt: looked.nextAt, failures: 0 });
    return "quiet";
  }
  if (looked.outcome === "ended") {
    await finish(claim, now, { nextCheckAt: now, status: "done", failures: 0 });
    return "ended";
  }
  return deliver(claim, context, {
    key: `monitor:${monitor.id}:unconfirmed`,
    text: looked.text,
    state: monitor.state,
    ends: "done",
    hit: true,
    askedForThisTime: true,
  });
}

/**
 * A reply watch's hit with what it read out of the mail that set it off (R7-13), a subject watch's
 * or one from the person they named (round 7's cold check): one read of that mail and one model
 * call, at the hit and never again, since a held alert keeps its words. Any other hit as it is.
 */
async function withPulled(
  monitor: Monitor,
  hit: MonitorHit,
  correlationHash: string
): Promise<MonitorHit> {
  if (hit.kind !== "reply" || hit.message === undefined) return hit;
  const { target } = monitor;
  if (target.kind !== "reply" || target.pull === undefined) return hit;
  const pulled = await pullFromMail({
    market: monitor.market,
    userId: accountOwnerOf(monitor.createdByUserId),
    mailbox: target.mailbox ?? "google",
    fields: target.pull,
    message: hit.message,
    correlationHash,
  });
  return { ...hit, pulled };
}

/** What a hit says and offers, and how its message is built: a chaser's draft, or an alert. */
async function sayHit(
  claim: Claimed,
  context: SweepContext,
  person: Person,
  judged: Extract<MonitorJudgement, { outcome: "hit" }>,
  link: string | undefined
): Promise<MonitorOutcome> {
  const { monitor } = claim;
  const { now, copy } = context;
  const hit = await withPulled(monitor, judged.hit, person.subject);
  if (hit.kind === "chase" && monitor.target.kind === "reply") {
    const draft = await draftChaser({
      monitor,
      target: monitor.target,
      hit,
      subject: person.subject,
      now,
    });
    const text = chaseText({
      hit,
      draft,
      copy,
      zone: person.zone,
      now,
    });
    const reply = judged.state.reply ?? { since: now, seen: [] };
    return deliver(claim, context, {
      key: `monitor:${monitor.id}:chase`,
      text,
      state: {
        ...judged.state,
        reply: {
          ...reply,
          chase: { ...reply.chase, firedAt: now, words: draft },
        },
      },
      hit: true,
      // A draft waits on their tap; with none it has said what it could, and ends.
      taps: draft !== undefined && hit.to !== undefined ? "chase" : undefined,
      waits: draft !== undefined && hit.to !== undefined,
      ends: draft !== undefined && hit.to !== undefined ? undefined : "done",
      // Its time is the one they gave, so the day's cap never holds it (NL13).
      askedForThisTime: true,
      dueAt: monitor.target.chase?.at,
    });
  }
  // `on_hit: fire`: a watch that is a step of a chain hands its hit to its chain, which says what
  // comes next, and stops; nothing is alerted on its own (8A, CH3).
  // A chain that cannot be read now leaves the hit to be said as any watch's: never lost.
  if (
    await chainTakesHit({
      monitor,
      hit,
      link,
      text: alertText({
        hit,
        target: monitor.target,
        copy,
        zone: person.zone,
        now,
        offer: "none",
        ends: false,
      }),
      now,
    }).catch((cause: unknown) => {
      logFailure("chain hit", cause);
      return false;
    })
  ) {
    await finish(claim, now, {
      state: judged.state,
      nextCheckAt: now,
      status: "done",
      failures: 0,
      hit: true,
    });
    return "fired";
  }
  const ends = monitor.afterHit === "stop";
  const offer = offerOfHit({
    hit,
    target: monitor.target,
    label: monitor.label,
    offer: monitor.offer,
    link,
  });
  return deliver(claim, context, {
    key: `monitor:${monitor.id}:hit:${String(monitor.hits + 1)}`,
    card: changeCardOf(hit, monitor.target),
    text: alertText({
      hit,
      target: monitor.target,
      copy,
      zone: person.zone,
      now,
      offer: offer === undefined ? "none" : monitor.offer,
      ends,
    }),
    state: judged.state,
    ends: ends ? "done" : undefined,
    hit: true,
    offer,
    taps: ends ? undefined : "stop",
    // A place reminder goes at the moment they named, leaving or arriving, or the time they gave
    // for when they aren't sharing, so nothing holds it but what holds every word (AT9, NL13).
    askedForThisTime: monitor.target.kind === "place",
  });
}

async function checkOne(
  claim: Claimed,
  context: SweepContext
): Promise<MonitorOutcome> {
  const { monitor } = claim;
  const { now, copy } = context;
  // A market that turned monitors off looks at nothing, and can turn them back on.
  if (!monitorsOn(context.plane, monitor.market)) {
    await finish(claim, now, { nextCheckAt: now + hourMs, deferred: true });
    return "skipped";
  }
  // Their account paused (F51), or a pause nobody could read: no look of any kind, an errand
  // watch's and a line it holds included, and it looks again a little later, so it goes on once
  // they resume. Never ended or stopped by it, as `mayWorkFor`'s stop would (SAF42).
  const pause = await mayRunIn(monitor.conversationId, now);
  if (!pause.runs) {
    await finish(claim, now, { nextCheckAt: pause.until, deferred: true });
    return "deferred";
  }
  // An errand watch has its own look (core-build, I1 to I6): its lines are owed by its log and
  // never held on the row, and nothing it reads ends it.
  if (isErrandWatch(monitor.target)) {
    return lookAtErrandWatch(
      { monitor, token: claim.token, target: monitor.target },
      {
        now,
        copy,
        via: context.via,
        plane: context.plane,
        mail: context.mail,
        // Deny by default; on for the founders at `internal` (FD1), elsewhere only by a reviewed
        // deploy (er-ship, EI1; esc, EX7).
        escalation: featureOnIn(
          context.plane,
          monitor.market,
          "errandEscalation"
        ),
      }
    );
  }
  const pending = monitor.state.pending;
  if (pending) {
    return deliver(claim, context, {
      key: pending.key,
      text: pending.text,
      state: monitor.state,
      ends: pending.ends,
      hit: pending.hit,
      offer: openOfferSchema.safeParse(pending.offer).data,
      taps: pending.taps,
      waits: pending.waits,
      card: pending.card,
      // A chaser's time is theirs, held or not (NL13), and late is said as late (W-46), and so is
      // a place reminder's moment (AT9).
      askedForThisTime:
        (monitor.target.kind === "reply" &&
          monitor.target.chase !== undefined) ||
        monitor.target.kind === "place" ||
        monitor.target.kind === "unconfirmed",
      dueAt:
        monitor.target.kind === "reply" ? monitor.target.chase?.at : undefined,
    });
  }
  const standing = await mayWorkFor({
    conversationId: monitor.conversationId,
    requestedAt: monitor.createdAt.getTime(),
  });
  if (standing.action !== "send") {
    const gone =
      standing.action === "drop" &&
      (standing.reason === "withdrawn" || standing.reason === "minor");
    await finish(claim, now, {
      nextCheckAt: standing.action === "hold" ? standing.until : now + notNowMs,
      deferred: true,
      status: gone ? "stopped" : undefined,
    });
    return gone ? "stopped" : "deferred";
  }
  if (hasExpired({ now, expiresAt: monitor.expiresAt.getTime() })) {
    // A filed trip or bill runs out a little after its date, and has nothing to say then; nor has
    // a care reminder's missed-tap watch, which said its piece or had none (CR7).
    if (monitor.kind === "filed" || monitor.kind === "unconfirmed") {
      await finish(claim, now, { nextCheckAt: now, status: "expired" });
      return "ended";
    }
    return deliver(claim, context, {
      key: `monitor:${monitor.id}:expired`,
      text: expiredText({
        label: monitor.label,
        days: daysRun({ createdAt: monitor.createdAt.getTime(), now }),
        copy,
      }),
      state: monitor.state,
      ends: "expired",
    });
  }
  const person = await personOf(monitor, now);
  if (!person) {
    await finish(claim, now, { nextCheckAt: now + notNowMs, deferred: true });
    return "deferred";
  }
  if (monitor.target.kind === "brief") {
    return runBrief(claim, context, person, monitor.target);
  }
  if (monitor.target.kind === "unconfirmed") {
    return runUnconfirmed(claim, context, monitor.target);
  }
  const looked = await look(claim, context, person);
  if (looked === "site_busy") {
    await finish(claim, now, { nextCheckAt: siteRetryAt(now), deferred: true });
    return "deferred";
  }
  if (looked === "browser_busy") {
    // The next sweep, with no failure counted: a busy pool says nothing about the page (RW9).
    await finish(claim, now, {
      nextCheckAt: Math.min(now + sweepMs, monitor.expiresAt.getTime()),
      deferred: true,
    });
    return "deferred";
  }
  if (looked === "relay_limit") {
    // Its next own time, with no failure counted and nothing said: the relay's limits say nothing
    // about their mailbox, and a look goes through again once the pace or the month allows it
    // (OLK29). The sweep's own count says it was put off.
    await finish(claim, now, {
      nextCheckAt: nextNormal(monitor, now),
      deferred: true,
    });
    return "deferred";
  }
  if ("parked" in looked) {
    // Paused until that provider is connected again, which wakes it (`wakeParkedWatches`): no
    // failure counted, `reply.since` kept, so an answer that lands meanwhile is read then (AE60).
    traceMetric("monitor.parked_connection", 1, {
      market: monitor.market,
      kind: monitor.kind,
      outcome: "parked",
    });
    await finish(claim, now, {
      state: {
        ...monitor.state,
        parked: { reason: "connection", provider: looked.parked, at: now },
      },
      nextCheckAt: monitor.expiresAt.getTime(),
      status: "paused",
      deferred: true,
    });
    return "deferred";
  }
  const { judged } = looked;
  if (judged.outcome === "quiet") {
    await finish(claim, now, {
      state: judged.state,
      // A place looks again at its fallback time, and every quarter hour while a share may run.
      nextCheckAt:
        monitor.target.kind === "place"
          ? Math.min(
              placeLookAt(monitor.target, judged.state, person.zone, now),
              monitor.expiresAt.getTime()
            )
          : nextNormal(monitor, now),
      failures: 0,
    });
    return "quiet";
  }
  if (judged.outcome === "ended") {
    await finish(claim, now, {
      state: judged.state,
      nextCheckAt: now,
      status: "done",
      failures: 0,
    });
    return "ended";
  }
  if (judged.outcome === "unreadable") {
    const failures = monitor.failures + 1;
    traceMetric("monitor.check", 1, {
      market: monitor.market,
      outcome: "unreadable",
      kind: monitor.kind,
      id: judged.reason,
    });
    if (failedForGood(failures)) {
      return deliver(claim, context, {
        key: `monitor:${monitor.id}:failed`,
        text: cantReadText({
          target: monitor.target,
          label: monitor.label,
          copy,
        }),
        state: monitor.state,
        ends: "failed",
        failures,
      });
    }
    await finish(claim, now, {
      nextCheckAt: nextNormal(monitor, now, failures),
      failures,
    });
    return "unreadable";
  }
  return sayHit(claim, context, person, judged, looked.link);
}

/**
 * One monitor, now, whenever it was due: a later mail filed under a trip's reference checks the
 * monitor following it at once, so the change is said as it is filed (decision AM14). Undefined
 * when it is not active or another check holds it.
 */
export async function checkMonitorNow(
  id: string,
  now = Date.now(),
  /** A mailbox's push woke it (GPU8), for the errand latency's tag (ae-r1). */
  via: "push" | "poll" = "poll",
  /** The push look's one read of their mailbox, which it takes its mail from (round 7, R7-2). */
  mail?: MailBatch
): Promise<MonitorOutcome | undefined> {
  const claim = await claimMonitorNow(db, { id, now, leaseMs });
  if (!claim) return undefined;
  const { monitor, token } = claim;
  if (!monitor) {
    await finishMonitorCheck(db, {
      id,
      token,
      now,
      nextCheckAt: now,
      status: "failed",
      deferred: true,
    });
    return "skipped";
  }
  const { plane } = await productionComposition.source.effective();
  return checkOne(
    { monitor, token },
    { now, plane, copy: monitorCopyOf(plane), pages: new Map(), via, mail }
  ).catch(async (cause: unknown) => {
    logFailure("monitor check", cause);
    await fenced(
      monitor,
      finishMonitorCheck(db, {
        id,
        token,
        read: monitor,
        now,
        nextCheckAt: now + hourMs,
        deferred: true,
      })
    ).catch(() => false);
    return "unreadable" as const;
  });
}

/**
 * Their watches parked on a lapsed sign-in at this provider, woken the moment it is connected
 * again (ae-r2, AE60) and each looked at at once from where it left off (`reply.since`), so an
 * answer that landed during the lapse is told seconds after the reconnect. It says nothing of its
 * own: a look that finds nothing new is quiet. Never throws; how many were looked at.
 */
export async function wakeParkedWatches(input: {
  readonly userId: string;
  /** The provider the grant that came in is for, as its row names it. */
  readonly provider: string;
  readonly now?: number | undefined;
}) {
  const now = input.now ?? Date.now();
  try {
    const ids = await wakeParkedMonitors(db, {
      userId: input.userId,
      provider: input.provider,
      now,
      limit: monitorLimits.perPerson,
    });
    let looked = 0;
    /* oxlint-disable eslint/no-await-in-loop -- Their handful, oldest first, each under its own lease. */
    for (const id of ids) {
      const outcome = await checkMonitorNow(id, now).catch((cause: unknown) => {
        logFailure("monitor wake", cause);
        return undefined;
      });
      // One the sweep claimed first is looked at there, just the same.
      if (outcome !== undefined) looked += 1;
    }
    /* oxlint-enable eslint/no-await-in-loop */
    if (ids.length > 0) {
      traceMetric("monitor.parked_connection", ids.length, {
        outcome: "woke",
      });
    }
    return looked;
  } catch (cause) {
    logFailure("monitor wake", cause);
    return 0;
  }
}

/**
 * Everything due now, one at a time. What each came to, counted, and no content. The sweep's claims
 * are held for another lease as each item starts (RW8), so a slow sweep's tail is never claimed
 * again by the next one, and a claim it lost is skipped rather than read twice.
 */
export async function checkMonitors(now = Date.now()) {
  // A parked watch is never claimed, so one whose time ran out unrenewed ends here (AE60), as does
  // an errand watch they paused themselves (I1); an active one says its own end at its limit.
  const lapsedOut = await endParkedPastExpiry(db, { now }).catch(
    (cause: unknown) => {
      logFailure("monitor sweep", cause);
      return 0;
    }
  );
  if (lapsedOut > 0) {
    traceMetric("monitor.parked_connection", lapsedOut, { outcome: "expired" });
  }
  const claims = await claimDueMonitors(db, { now, limit: perSweep, leaseMs });
  const tally: Record<MonitorOutcome, number> = {
    quiet: 0,
    alerted: 0,
    fired: 0,
    held: 0,
    ended: 0,
    unreadable: 0,
    deferred: 0,
    stopped: 0,
    skipped: 0,
  };
  if (claims.length === 0) return tally;
  const { plane } = await productionComposition.source.effective();
  const context: SweepContext = {
    now,
    plane,
    copy: monitorCopyOf(plane),
    pages: new Map(),
    fares: new Map(),
  };
  for (const { monitor, token, row } of claims) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- Each item's start holds what is left of the sweep.
    const held = await renewMonitorLeases(db, {
      token,
      now: Date.now(),
      leaseMs,
    });
    if (!held.has(row.id)) {
      // Its lease ran out before its turn, so another sweep has it: never read it twice.
      tally.skipped += 1;
      continue;
    }
    if (!monitor) {
      // A row this code cannot read is never acted on, and never looked at again.
      // oxlint-disable-next-line eslint/no-await-in-loop -- One at a time, as below.
      await finishMonitorCheck(db, {
        id: row.id,
        token,
        now,
        nextCheckAt: now,
        status: "failed",
        deferred: true,
      });
      tally.skipped += 1;
      continue;
    }
    // oxlint-disable-next-line eslint/no-await-in-loop -- One at a time keeps a sweep's reads of vendors in a line.
    const outcome = await checkOne({ monitor, token }, context).catch(
      async (cause: unknown) => {
        logFailure("monitor sweep", cause);
        await fenced(
          monitor,
          finishMonitorCheck(db, {
            id: monitor.id,
            token,
            read: monitor,
            now,
            nextCheckAt: now + hourMs,
            deferred: true,
          })
        ).catch(() => false);
        return "unreadable" as const;
      }
    );
    tally[outcome] += 1;
    traceMetric("monitor.check", 1, {
      market: monitor.market,
      outcome,
      kind: monitor.kind,
    });
  }
  return tally;
}
