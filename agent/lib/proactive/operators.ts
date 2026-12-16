/**
 * The founders, told as the deployment's operators (GAP-71, GAP-82, decisions WT14 and OV13). Every
 * minute, from the dispatcher's tick. Nothing an operator is told lands in the chat a founder talks
 * to the product in (W13, ruling R6 of 2026-11-20, decisions SA2 and SX15): a vendor that refused the
 * account (an open `vendor_account` incident, which `compose/production.ts` opens the moment it
 * happens) is AL6's page, and a page goes by mail from the alert job (`compose/alerts.ts`) and stays
 * on `/ops` and `pnpm ctl alerts`; from 08:00 in each founder's zone the day's digest of counts,
 * trace ids and the tickets firing goes by mail, where a mail door serves. The P0 rule is no longer
 * counted here: it is AL4's low-volume arm and AL18 (`config/settings.ts`), delivered as pages, so
 * nothing is said twice. Every line is our own plain words filled with codes and numbers only,
 * because chat and mail leave the cell (OV23): what the rule is, what it means and whether anything
 * was lost (AA4), and on Mondays each rule's precision from the founders' verdicts (AA2). The
 * operators are `INTERNAL_SUBJECTS`, the founders, only while that list counts. The digest's mail
 * goes under one key a day, which the mail door says once. Their chat carries only the answer to
 * their own tap on [Acknowledge 6h] under an older page's line.
 */
import type { ChannelDoor } from "@compose/door";
import {
  alertJobs,
  productionComposition,
  vendorItemJobs,
} from "@compose/production";
import { channelIdSchema } from "@core/control-plane/types";
import { localDay } from "@core/monitors/cadence";
import {
  digestSpendAboveMicros,
  operatorDigest,
  vendorItems,
} from "@config/settings";
import type { ChannelEvent } from "@core/ports/channel";
import {
  alertAckLine,
  chatAckHours,
  chatAckReason,
  digestText,
  readAlertAckKey,
} from "@core/proactive/operators";
import { alertPrecision } from "@core/telemetry/alerts";
import { keptAtVendorOf } from "@core/vendor-items/clearing";
import { personZone } from "@core/turn/timezone/person";
import { db } from "@db";
import { directChatOf } from "@db/services/agent-mail";
import {
  alertEvent,
  alertState,
  alertVerdictCounts,
  firingAlerts,
  giveAlertAck,
} from "@db/services/alerts";
import { openVendorAccountIncidents } from "@db/services/compliance";
import { foundersCounts } from "@db/services/founders";
import { findChannelIdentity, operatorKeyPart } from "@db/services/messaging";
import { claimDoorEvent } from "@db/services/onboarding";
import { readConversationForProactive } from "@db/services/proactive";
import {
  isProductionEnvironment,
  readEnvironmentVariable,
} from "@shared/environment/env/control-plane";
import { publicWebOrigin } from "@shared/environment/origin";
import { provenOwnerOf } from "../messaging/board";
import { reachPerson } from "../messaging/proactive";
import { logFailure } from "../messaging/trace";

const hourMs = 60 * 60_000;
/** The digest is mailed from this hour of each founder's morning, for `operatorDigest`'s window. */
const digestHour = 8;
/**
 * The mornings whose digest the mail door took in this process, by zone and day, so the window's
 * later checks send nothing more. A restart forgets it, and the mail door's key for the day still
 * says it once (decision SX25).
 */
const digestsTaken = new Set<string>();
/** Each rule's precision from the founders' verdicts rides on this morning's digest, weekly. */
const precisionWeekday = "Mon";

/**
 * Where `/ops` opens on a phone: the web app's public address on a deployment, which serves
 * `/ops` there. A development run's ingress passes no `/ops` route (`scripts/lib/ingress/routes.ts`)
 * and localhost opens on no phone, so there a line says `pnpm ctl` instead (the founders' ask of
 * 2026-11-12).
 */
function opsOrigin() {
  return isProductionEnvironment() ? publicWebOrigin() : undefined;
}

/**
 * A test lane's server lists every made-up person in `INTERNAL_SUBJECTS`, so features open for
 * them, and none of them is an operator: a fresh lane server sent each one an overdue digest about
 * 15 minutes in, 33 in one second, two of them into scenarios that counted lines (decision DLN3).
 * Every lane starts its server through `ownGuardEnv` (`scripts/lib/own-guard.ts`), which sets
 * `OPERATOR_LINES_OFF`, and with it set nobody is an operator: no incident, page, digest or tap.
 * Ignored in production, where the founders are told whatever an environment says.
 */
function operatorLinesOff() {
  return (
    !isProductionEnvironment() &&
    readEnvironmentVariable("OPERATOR_LINES_OFF") === "1"
  );
}

/** Each operator's own direct chat and zone, for those the list counts now. */
async function operatorChats(now: number) {
  if (operatorLinesOff()) return [];
  const state = productionComposition.internalSubjects();
  const chats = await Promise.all(
    state.subjects
      .filter((subject) => state.hashes.has(subject.hash))
      .map(async (subject) => {
        const channel = channelIdSchema.safeParse(subject.channel);
        if (!channel.success) return undefined;
        const identity = await findChannelIdentity(
          db,
          channel.data,
          subject.externalId
        );
        if (!identity) return undefined;
        const chat = await directChatOf(db, identity.userId);
        if (!chat) return undefined;
        const row = await readConversationForProactive(db, chat.conversationId);
        return {
          conversationId: chat.conversationId,
          hash: subject.hash,
          zone: (row && personZone(row, now).zone) ?? "UTC",
        };
      })
  );
  return chats.filter((chat) => chat !== undefined);
}

function clock(at: Date, zone: string) {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  }).format(at);
}

/** Their clock in a zone, as hour and minute. */
function hourAndMinute(zone: string, now: number) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: zone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const value = (type: "hour" | "minute") =>
    Number(parts.find((part) => part.type === type)?.value ?? 0);
  return { hour: value("hour"), minute: value("minute") };
}

/** Which morning's digest this is, for one zone. */
function digestOf(zone: string, now: number) {
  return `${zone}:${localDay(zone, now).day}`;
}

/** One tick: incidents, alert pages, and the digest where it is morning. What went, counted. */
export async function tellOperators(now = Date.now()) {
  const chats = await operatorChats(now);
  if (chats.length === 0) return { told: 0 };
  let told = 0;
  // Read for the digest's count only. An open vendor-account incident is not said in their chat
  // either (ruling R6, decision SX15, amending WT14): AL6 pages it on the alert job's next minute,
  // by mail where a mail door is set up and on `/ops`, as any other page.
  const incidents = await openVendorAccountIncidents(db).catch(() => []);
  // An alert page and the morning digest never land in the chat a founder talks to the product in
  // (W13, ruling R6 of 2026-11-20, which replaces FCV4's wait for a pause): three alert bubbles in
  // their own chat in an acceptance run read as the product failing. A page goes by mail from the
  // alert job and stays on `/ops` and `pnpm ctl alerts`; the digest goes by mail below. Its row is
  // never marked said in chat, so nothing is owed there when this changes back.
  const morning = chats.flatMap((chat) => {
    const clockNow = hourAndMinute(chat.zone, now);
    // From 08:00 on their clock for the window, at each check until the mail door takes it, so a
    // Mac asleep at 08:00 still sends it when it wakes (ruling R6, made exact; SX25).
    const inWindow =
      clockNow.hour >= digestHour &&
      clockNow.hour < digestHour + operatorDigest.windowHours;
    return inWindow && !digestsTaken.has(digestOf(chat.zone, now))
      ? [chat]
      : [];
  });
  if (morning.length > 0) {
    const day = await foundersCounts(db, {
      since: new Date(now - 24 * hourMs),
      spendAboveMicros: digestSpendAboveMicros,
    }).catch(() => undefined);
    const firing = await firingAlerts(db).catch(() => []);
    // Sound effects and songs kept at the audio vendor for clearing by hand: counts and days only,
    // and a line only past `vendorItems.byHand` (SNA5). A record that cannot be read says nothing,
    // even one that throws before it answers, so the digest itself always goes (SNX7).
    const keptAtVendor = await Promise.resolve()
      .then(() => vendorItemJobs.report())
      .then((report) => ({
        ...keptAtVendorOf(report, now),
        limits: vendorItems.byHand,
      }))
      .catch(() => undefined);
    const weekly = (zone: string) =>
      new Intl.DateTimeFormat("en-GB", {
        timeZone: zone,
        weekday: "short",
      }).format(now) === precisionWeekday;
    // The rules with enough verdicts to say anything (TP-VERDICT-COLUMN, decision AA2).
    const precision = morning.some((chat) => weekly(chat.zone))
      ? (await alertVerdictCounts(db).catch(() => [])).flatMap((counts) => {
          const read = alertPrecision(counts);
          return read ? [{ rule: counts.rule, ...read }] : [];
        })
      : [];
    if (day) {
      // One mail a morning for each zone the founders are in: the list is the same for both.
      const zones = [...new Set(morning.map((chat) => chat.zone))];
      for (const zone of zones) {
        const today = localDay(zone, now).day;
        // oxlint-disable-next-line eslint/no-await-in-loop -- One zone or two.
        const mailed = await alertJobs
          .mailOperators({
            subject: `Operator digest ${today}`,
            text: digestText({
              day: today,
              counts: day,
              openIncidents: incidents.length,
              alertsFiring: firing.flatMap((alert) =>
                alert.firing
                  ? [{ rule: alert.rule, severity: alert.firing }]
                  : []
              ),
              alertPrecision: weekly(zone) ? precision : undefined,
              opsOrigin: opsOrigin(),
              keptAtVendor,
            }),
            idempotencyKey: `ops-digest-${today}-${zone.replaceAll("/", "-")}`,
          })
          .catch((cause: unknown) => {
            logFailure("operator digest", cause);
            return false;
          });
        if (mailed) {
          told += 1;
          if (digestsTaken.size > 64) digestsTaken.clear();
          digestsTaken.add(digestOf(zone, now));
        }
      }
    }
  }
  return { told };
}

type ChoiceEvent = Extract<ChannelEvent, { readonly type: "choice.in" }>;

/**
 * A founder's tap on [Acknowledge 6h] under a page's line (decisions SQ7 and KI2): the same
 * acknowledgement `pnpm ctl alerts ack <rule> <scope> --reason chat_button --for 6h` gives, from
 * the phone. Read with no model, only from an operator's own proven chat, once however often the
 * provider retries it, and only while that rule still pages in that scope. The ledger row goes
 * first, under the founder's subject hash, and nothing is kept if it cannot be written. The rule
 * stays on: a new firing after it clears, another scope and an escalation are still said.
 */
export async function passOperatorTap(input: {
  readonly door: ChannelDoor;
  readonly event: ChoiceEvent;
}): Promise<"handled" | "not_ours"> {
  const { door, event } = input;
  const eventId = readAlertAckKey(event.optionId);
  if (eventId === undefined) return "not_ours";
  const proven = await provenOwnerOf(door, event);
  const now = Date.now();
  const chat = proven
    ? (await operatorChats(now)).find(
        (each) =>
          each.conversationId === proven.conversationId &&
          each.hash === proven.subjectHash
      )
    : undefined;
  // Not an operator's own chat: the tap names nothing of theirs, and is dropped unanswered.
  if (!proven || !chat) return "handled";
  if (!(await claimDoorEvent(db, event.conversation.channel, event.eventId))) {
    return "handled";
  }
  const page = await alertEvent(db, eventId);
  if (!page) return "handled";
  const answer = (text: string) =>
    reachPerson({
      kind: "report",
      conversationId: chat.conversationId,
      key: `${operatorKeyPart}alert-ack:${event.eventId}`,
      text,
      askedForThisTime: true,
      whole: true,
    }).catch((cause: unknown) => {
      logFailure("operator ack line", cause);
    });
  const state = await alertState(db, page.rule, page.scope);
  if (state?.firing !== "page" || !state.since) {
    await answer(
      alertAckLine({
        outcome: "not_paging",
        rule: page.rule,
        scope: page.scope,
      })
    );
    return "handled";
  }
  const until = now + chatAckHours * hourMs;
  try {
    await productionComposition.ledger.require({
      type: "operator.alert_ack",
      actor: { kind: "operator", id: proven.subjectHash },
      subject: proven.subjectHash,
      channel: event.conversation.channel,
      rule: page.rule,
      decision: "acknowledged",
      reasonCode: chatAckReason,
      target: { kind: "alert_state", id: `${page.rule}|${page.scope}` },
    });
  } catch (cause) {
    logFailure("operator ack", cause);
    await answer(
      alertAckLine({
        outcome: "unrecorded",
        rule: page.rule,
        scope: page.scope,
      })
    );
    return "handled";
  }
  await giveAlertAck(db, {
    rule: page.rule,
    scope: page.scope,
    firingSince: state.since,
    reason: chatAckReason,
    at: new Date(now),
    until: new Date(until),
  });
  await answer(
    alertAckLine({
      outcome: "acknowledged",
      rule: page.rule,
      scope: page.scope,
      until: clock(new Date(until), chat.zone),
    })
  );
  return "handled";
}
