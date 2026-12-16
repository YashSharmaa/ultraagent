/**
 * The weekly "what I did for you" card (bet 20, decision AT12; A-15). On Sunday evening where they
 * are, to whoever has standing work with us (a watch, a routine, a reminder or an automation) and
 * has not said no to it: counts of what the ledger holds about them this week, what is still
 * running, and a button for each thing done this week that can still be undone (a page still
 * shared, a watch or an automation set this week). It goes as a report on what they set up, so their
 * stop, "don't message me first", quiet hours and the day's cap all hold it, once a week. Asked
 * for ("what did you do for me this week?"), the same card comes at once.
 */
import { productionComposition } from "@compose/production";
import { channelIdSchema } from "@core/control-plane/types";
import type { AutomationCopy } from "@core/automations/copy";
import { fill } from "@core/automations/words";
import { errandHasEnded } from "@core/errands/model";
import { recapCard } from "@core/living/recap";
import type { RecapUndo } from "@core/living/recap";
import { fillName } from "@core/turn/entry";
import { personZone } from "@core/turn/timezone/person";
import { db } from "@db";
import { listAuditEventsForSubject } from "@db/services/audit/ledger";
import {
  automationsOfConversation,
  recapChoiceOf,
  returnRecapWeek,
  setAutomationStatus,
  setRecapOff,
  standingConversations,
  takeRecapWeek,
} from "@db/services/automations";
import { listMonitors, setMonitorStatus } from "@db/services/monitors";
import { livePagesOf, unshareMadePageById } from "@db/services/pages";
import { readConversationForProactive } from "@db/services/proactive";
import { accessScopeForUser } from "@shared/identity/access-scope";
import { errandsOf } from "../errands/views";
import { auditLater, logFailure, traceMetric } from "../messaging/trace";
import { reachPerson } from "../messaging/proactive";
import { subjectHash } from "../messaging/subject";
import { refreshAutomationCardSoon } from "./card";
import { automationCopyOf, automationsOn } from "./switch";

const dayMs = 24 * 60 * 60_000;
const weekMs = 7 * dayMs;
/** Sunday from 6 pm to half past 9 where they are: the evening, before anyone's quiet hours. */
const recapFromMinutes = 18 * 60;
const recapUntilMinutes = 21 * 60 + 30;

function localParts(zone: string, at: number) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(at);
  const value = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((part) => part.type === type)?.value ?? 0);
  const day = `${String(value("year"))}-${String(value("month")).padStart(2, "0")}-${String(value("day")).padStart(2, "0")}`;
  return {
    day,
    weekday: new Date(`${day}T00:00:00Z`).getUTCDay(),
    minutes: value("hour") * 60 + value("minute"),
  };
}

/** The ISO week a day is in, "2026-W46", for the once-a-week check. */
function isoWeekOf(day: string) {
  const date = new Date(`${day}T00:00:00Z`);
  const weekday = (date.getUTCDay() + 6) % 7;
  date.setUTCDate(date.getUTCDate() - weekday + 3);
  const firstThursday = new Date(Date.UTC(date.getUTCFullYear(), 0, 4));
  const week =
    1 +
    Math.round(
      ((date.getTime() - firstThursday.getTime()) / dayMs -
        3 +
        ((firstThursday.getUTCDay() + 6) % 7)) /
        7
    );
  return `${String(date.getUTCFullYear())}-W${String(week).padStart(2, "0")}`;
}

/** Whether it is their Sunday evening now. */
function recapTimeFor(zone: string, now: number) {
  const local = localParts(zone, now);
  return (
    local.weekday === 0 &&
    local.minutes >= recapFromMinutes &&
    local.minutes <= recapUntilMinutes
  );
}

interface RecapOwner {
  readonly conversationId: string;
  readonly userId: string;
  readonly market: string;
  readonly channel: string;
  readonly subjectHash: string;
}

/** Everything a recap is drawn from, read now: the ledger's week, what can be undone, what runs. */
async function recapOf(owner: RecapOwner, copy: AutomationCopy, now: number) {
  const since = now - weekMs;
  const [rows, errands, pages, watches, automations] = await Promise.all([
    listAuditEventsForSubject(db, {
      subjectHash: owner.subjectHash,
      since: new Date(since),
      limit: 1000,
    }),
    errandsOf(owner, { now, adopt: false }).catch(() => []),
    livePagesOf(db, owner.conversationId, new Date(now)).catch(() => []),
    listMonitors(db, accessScopeForUser(`better-auth:${owner.userId}`)).catch(
      () => []
    ),
    automationsOfConversation(db, {
      conversationId: owner.conversationId,
      liveOnly: true,
    }).catch(() => []),
  ]);
  const undos: RecapUndo[] = [
    ...pages
      .filter((page) => page.shared && page.createdAt.getTime() >= since)
      .slice(0, 2)
      .map((page) => ({
        kind: "page" as const,
        id: page.id,
        label: page.title,
      })),
    ...watches
      .filter(
        (watch) =>
          watch.conversationId === owner.conversationId &&
          watch.status === "active" &&
          watch.kind !== "filed" &&
          watch.kind !== "brief" &&
          watch.createdAt.getTime() >= since
      )
      .slice(0, 2)
      .map((watch) => ({
        kind: "watch" as const,
        id: watch.id,
        label: watch.label,
      })),
    ...automations
      .filter(
        (automation) =>
          automation.status === "active" &&
          automation.createdAt.getTime() >= since
      )
      .slice(0, 2)
      .map((automation) => ({
        kind: "automation" as const,
        id: automation.id,
        label: automation.label,
      })),
  ];
  const open = errands.filter((errand) => !errandHasEnded(errand.state));
  const count = (kind: string) =>
    open.filter((errand) => errand.kind === kind).length;
  return recapCard({
    rows: rows.map((row) => ({
      type: row.type,
      reasonCode: row.reasonCode,
      decision: row.decision,
      traceId: row.traceId,
    })),
    undos,
    standing: {
      watches: count("watch"),
      automations: count("automation"),
      routines: count("routine"),
      reminders: count("reminder"),
    },
    copy,
  });
}

/** Their recap this Sunday, once, where it is their evening and they have not said no. */
async function recapFor(conversationId: string, now: number) {
  const row = await readConversationForProactive(db, conversationId);
  const channel = channelIdSchema.safeParse(row?.channel);
  if (!row || !channel.success) return "skipped";
  const { plane } = await productionComposition.source.effective();
  if (!automationsOn(plane, row.market)) return "skipped";
  const zone = personZone(row, now).zone ?? "UTC";
  if (!recapTimeFor(zone, now)) return "skipped";
  const choice = await recapChoiceOf(db, conversationId);
  if (choice?.off === true) return "skipped";
  const week = isoWeekOf(localParts(zone, now).day);
  if (choice?.lastWeek === week) return "skipped";
  const owner: RecapOwner = {
    conversationId,
    userId: row.userId,
    market: row.market,
    channel: row.channel,
    subjectHash: subjectHash(channel.data, row.externalId),
  };
  const copy = automationCopyOf(plane);
  const card = await recapOf(owner, copy, now);
  // A quiet week goes unsaid: the recap is for a week we did something.
  if (card.empty) return "quiet";
  if (!(await takeRecapWeek(db, { conversationId, week, now })))
    return "skipped";
  const reached = await reachPerson({
    kind: "report",
    conversationId,
    key: `recap:${week}`,
    text: fillName(plane, card.text),
    askedForThisTime: false,
    whole: true,
    buttons: card.buttons,
  });
  if ("action" in reached && reached.action === "hold") {
    // Held for now: the week is theirs again, and a later sweep this evening tries again.
    await returnRecapWeek(db, { conversationId, week });
    return "held";
  }
  return "outcome" in reached && reached.outcome === "sent"
    ? "sent"
    : "skipped";
}

/** Conversations read in one recap sweep. */
const recapsPerSweep = 500;
/**
 * The last conversation the previous sweep read, so the next reads on from it and, past one page,
 * everyone comes round in the evening's sweeps (cold audit 136). A restart begins at the start,
 * which only reads some again: `takeRecapWeek` sends each one once a week whatever reads it.
 */
let recapsAfter: string | undefined;

/** Everyone with standing work whose Sunday evening it is, each recapped once. Counted, no content. */
export async function sweepRecaps(now = Date.now()) {
  const tally = { sent: 0, quiet: 0, held: 0, skipped: 0 };
  const conversations = await standingConversations(db, {
    limit: recapsPerSweep,
    after: recapsAfter,
  });
  // A short page is the end of the list: the next sweep starts again at the beginning.
  recapsAfter =
    conversations.length < recapsPerSweep ? undefined : conversations.at(-1);
  for (const conversationId of conversations) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- One at a time keeps the ledger reads in a line.
    const outcome = await recapFor(conversationId, now).catch(
      (cause: unknown) => {
        logFailure("weekly recap", cause);
        return "skipped" as const;
      }
    );
    tally[outcome] += 1;
  }
  if (tally.sent > 0)
    traceMetric("automation.recap", tally.sent, { outcome: "sent" });
  return tally;
}

/** "What did you do for me this week?": the same card, now, where they asked. */
export async function recapNow(owner: RecapOwner, now = Date.now()) {
  const { plane } = await productionComposition.source.effective();
  const copy = automationCopyOf(plane);
  const card = await recapOf(owner, copy, now);
  return { ...card, text: fillName(plane, card.text) };
}

/** They said they do or don't want the Sunday card. */
export async function chooseRecap(input: {
  readonly conversationId: string;
  readonly off: boolean;
}) {
  await setRecapOff(db, { ...input, now: Date.now() });
}

/**
 * A recap button: stop sharing that page, stop that watch, or pause that automation, as its label
 * said, for the person whose it is. What to say back.
 */
export async function undoFromRecap(input: {
  readonly kind: RecapUndo["kind"];
  readonly short: string;
  readonly conversationId: string;
  readonly userId: string;
  readonly subject: string;
  readonly channel: string;
  readonly copy: AutomationCopy;
}) {
  const { copy } = input;
  const now = Date.now();
  const matches = (id: string) =>
    id.replaceAll("-", "").startsWith(input.short);
  try {
    if (input.kind === "page") {
      const pages = await livePagesOf(db, input.conversationId, new Date(now));
      const page = pages.find((each) => each.shared && matches(each.id));
      if (!page) return copy.recapCannotUndo;
      const stopped = await unshareMadePageById(db, {
        id: page.id,
        conversationId: input.conversationId,
      });
      if (!stopped) return copy.recapCannotUndo;
      auditLater({
        type: "page.unshared",
        actor: { kind: "user" },
        subject: input.subject,
        channel: input.channel,
        target: { kind: "page", id: page.id },
        reasonCode: "recap_undo",
      });
      return fill(copy.recapUndone, { what: `stopped sharing ${page.title}` });
    }
    if (input.kind === "watch") {
      const scope = accessScopeForUser(`better-auth:${input.userId}`);
      const watch = (await listMonitors(db, scope)).find((each) =>
        matches(each.id)
      );
      if (!watch) return copy.recapCannotUndo;
      const stopped = await setMonitorStatus(db, {
        scope,
        id: watch.id,
        status: "stopped",
        now,
      });
      return stopped
        ? fill(copy.recapUndone, { what: `stopped ${watch.label}` })
        : copy.recapCannotUndo;
    }
    const automation = (
      await automationsOfConversation(db, {
        conversationId: input.conversationId,
        liveOnly: true,
      })
    ).find((each) => matches(each.id));
    if (!automation) return copy.recapCannotUndo;
    const paused = await setAutomationStatus(db, {
      id: automation.id,
      conversationId: input.conversationId,
      status: "paused",
      from: ["active"],
      now,
    });
    if (paused) refreshAutomationCardSoon(automation.id);
    return paused
      ? fill(copy.recapUndone, { what: `paused ${automation.label}` })
      : copy.recapCannotUndo;
  } catch (cause) {
    logFailure("recap undo", cause);
    return copy.recapCannotUndo;
  }
}
