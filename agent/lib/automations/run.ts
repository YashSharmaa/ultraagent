/**
 * One run of an automation (decisions AT2 to AT8): its trigger checked (a place's edge in code, or
 * the time standing in), its read step through the market's gated ports, its condition judged in
 * code (`judgeRun`), and what holds said once, through `reachPerson` as a report on something they
 * set up, at the time they named (NL13), with its offer kept as a row (ER6) whose tap takes the
 * first commit step, which asks as it always does. A [Run now] is answered as an answer, where they
 * tapped. Each run is a row with its line in code's words, and the card is drawn again after it.
 * Nothing here pays, books, sends to anyone else or writes anywhere of theirs.
 */
import { productionComposition } from "@compose/production";
import { judgeRun, offersAStep } from "@core/automations/condition";
import type { Found, Verdict } from "@core/automations/condition";
import type { AutomationCopy } from "@core/automations/copy";
import type {
  AutomationState,
  RunOutcome,
  RunTrigger,
  StandingSpec,
} from "@core/automations/model";
import { automationLimits } from "@core/automations/model";
import {
  leadText,
  nextCountdownAt,
  nextRunOf,
  timeLeftText,
} from "@core/automations/timing";
import {
  dateShown,
  fill,
  foundShort,
  foundText,
  moneyShown,
  placeText,
  quietShort,
  readSite,
} from "@core/automations/words";
import { siteOf } from "@core/browser/domains";
import { shownLink } from "@core/cards/caption";
import { cardText } from "@core/cards/text";
import { siteRetryAt } from "@core/monitors/cadence";
import type { ButtonRows } from "@core/ports/channel";
import { judgePlace } from "@core/presence/geofence";
import type { OpenOffer } from "@core/turn/offer";
import { personZone } from "@core/turn/timezone/person";
import { fillName } from "@core/turn/entry";
import { db } from "@db";
import {
  finishAutomationRun,
  recordRun,
  setRunOffer,
} from "@db/services/automations";
import type { Automation, RunStep } from "@db/services/automations";
import { errandOfSource } from "@db/services/errands";
import { offerOnMessage } from "@db/services/offers";
import {
  proactiveKeyPrefix,
  readConversationForProactive,
} from "@db/services/proactive";
import { runCodeAutomation } from "../compute/automation-code";
import { recipeMachine } from "../compute/recipe-runs";
import { draftOfCard } from "../errands/offers";
import { mayWorkFor, reachPerson } from "../messaging/proactive";
import { latestPointOf } from "../presence/live";
import { logFailure, traceMetric } from "../messaging/trace";
import { mayRunFor } from "../rights/may-run";
import { refreshAutomationCardSoon } from "./card";
import { keepRunChoices } from "./commit";
import { readStep } from "./read";
import { automationCopyOf, automationsOn } from "./switch";

const minuteMs = 60_000;
const hourMs = 60 * minuteMs;
const dayMs = 24 * hourMs;
/** Someone nothing may go to right now is looked at again this much later. */
const notNowMs = 6 * hourMs;

export interface Claimed {
  readonly automation: Automation;
  readonly token: string;
}

/** How a [Run now]'s answer goes: to them, where they tapped, as an answer and not a message of ours. */
export type Answer = (input: {
  readonly key: string;
  readonly text: string;
  readonly buttons?: ButtonRows | undefined;
  readonly offer?: OpenOffer | undefined;
  readonly errandId?: string | undefined;
}) => Promise<boolean>;

function finish(
  claim: Claimed,
  now: number,
  change: Omit<
    Parameters<typeof finishAutomationRun>[1],
    "id" | "token" | "now"
  >
) {
  return finishAutomationRun(db, {
    id: claim.automation.id,
    token: claim.token,
    now,
    ...change,
  });
}

/** The offer a run's message carries: its picks, bound to what it read, for the first commit step. */
function offerOfFound(input: {
  readonly found: Found;
  readonly spec: StandingSpec;
  readonly label: string;
}): OpenOffer | undefined {
  const { found, spec } = input;
  if (!offersAStep(spec)) return undefined;
  const label = cardText(input.label, 60) ?? "that";
  if (found.kind === "fare" && spec.read.kind === "fare") {
    const route = found.route ?? `${spec.read.from} to ${spec.read.to}`;
    const picks = found.options.flatMap((option, index) => {
      const link =
        option.link === undefined ? undefined : shownLink(option.link);
      if (!link) return [];
      const who = [option.airline, option.stops].filter(Boolean).join(", ");
      return [
        {
          number: index + 1,
          title: cardText(who || route, 120) ?? route,
          site: "Google Flights",
          link,
          price: moneyShown(option.priceMinor, found.currency),
          facts: cardText(`${route}, ${dateShown(option.date)}`, 120),
        },
      ];
    });
    const [first] = picks;
    return first === undefined
      ? undefined
      : { kind: "flight", label, pick: first.number, picks };
  }
  if (found.kind === "price" && spec.read.kind === "price") {
    const link = shownLink(spec.read.url);
    const site = siteOfUrl(spec.read.url);
    if (!link || !site) return undefined;
    return {
      kind: "checkout",
      label,
      pick: 1,
      picks: [
        {
          number: 1,
          title: cardText(found.name, 120) ?? site,
          site,
          link,
          price: moneyShown(found.nowMinor, found.currency),
        },
      ],
    };
  }
  if (found.kind === "slot" && spec.read.kind === "slot") {
    const link = shownLink(spec.read.url);
    const site = siteOfUrl(spec.read.url);
    const [first] = found.times;
    if (!link || !site || first === undefined) return undefined;
    const when = [
      first,
      spec.read.date === undefined ? undefined : dateShown(spec.read.date),
      spec.read.party === undefined
        ? undefined
        : `for ${String(spec.read.party)}`,
    ]
      .filter(Boolean)
      .join(", ");
    return {
      kind: "checkout",
      label,
      pick: 1,
      picks: [
        {
          number: 1,
          title: cardText(`${found.title ?? site}: ${when}`, 120) ?? when,
          site,
          link,
          facts: cardText(when, 120),
        },
      ],
    };
  }
  return undefined;
}

function siteOfUrl(url: string) {
  try {
    return siteOf(new URL(url).hostname);
  } catch {
    return undefined;
  }
}

/**
 * What a calendar step will add for each pick, kept on the run until a tap takes one: the trip's
 * day, and the fare's departure where the page said it, or the booking page's day and time.
 */
function calendarStepsOf(input: {
  readonly found: Found;
  readonly spec: StandingSpec;
  readonly label: string;
  readonly zone: string;
}): readonly (RunStep & { readonly pick: number })[] {
  const step = input.spec.commit.find((each) => each.kind === "calendar");
  if (step === undefined) return [];
  const { found, spec } = input;
  if (found.kind === "fare" && spec.read.kind === "fare") {
    const route = found.route ?? `${spec.read.from} to ${spec.read.to}`;
    return found.options.map((option, index) => ({
      kind: "calendar",
      pick: index + 1,
      title:
        step.title ??
        cardText(
          `Flight ${route}${option.airline === undefined ? "" : `, ${option.airline}`}`,
          80
        ) ??
        "Flight",
      day: option.date,
      departs: clockOf(option.departs),
      zone: input.zone,
    }));
  }
  if (
    found.kind === "slot" &&
    spec.read.kind === "slot" &&
    spec.read.date !== undefined
  ) {
    const site = siteOfUrl(spec.read.url) ?? "the booking";
    return [
      {
        kind: "calendar",
        pick: 1,
        title: step.title ?? cardText(`${input.label} at ${site}`, 80) ?? site,
        day: spec.read.date,
        departs: found.times[0],
        zone: input.zone,
      },
    ];
  }
  return [];
}

/** "6:05 AM" as "06:05", or nothing where it is not a time. */
function clockOf(shown: string | undefined) {
  if (shown === undefined) return undefined;
  const match = /^(\d{1,2}):(\d{2})\s*([AaPp][Mm])?/u.exec(shown.trim());
  if (!match) return undefined;
  let hour = Number(match[1]);
  const half = match[3]?.toLowerCase();
  if (half === "pm" && hour < 12) hour += 12;
  if (half === "am" && hour === 12) hour = 0;
  if (hour > 23) return undefined;
  return `${String(hour).padStart(2, "0")}:${match[2] ?? "00"}`;
}

/** A run's line in its history, in code's words. */
function runLine(input: {
  readonly outcome: RunOutcome;
  readonly verdict?: Verdict | undefined;
  readonly spec: StandingSpec;
  readonly copy: AutomationCopy;
}) {
  const { outcome, verdict, copy, spec } = input;
  if (verdict?.outcome === "holds") {
    const what = foundShort(verdict.found, copy);
    if (outcome === "held") return copy.runHeld;
    if (outcome === "skipped") return copy.runSkipped;
    return fill(outcome === "offered" ? copy.runOffered : copy.runTold, {
      what,
    });
  }
  if (verdict?.outcome === "quiet") {
    return quietShort(verdict.quiet, copy, spec.read.kind === "fare");
  }
  if (outcome === "skipped") return copy.runSkipped;
  return fill(copy.runUnreadable, { site: readSite(spec.read) });
}

/**
 * Runs one claimed automation, once, as its trigger says. What it came to, as its run row says it,
 * or `waiting` where a place has not been arrived at or left and nothing ran.
 */
export async function runClaimed(input: {
  readonly claim: Claimed;
  readonly trigger: RunTrigger;
  readonly now: number;
  /** For a [Run now]: its answer, where they tapped. */
  readonly answer?: Answer | undefined;
}): Promise<RunOutcome | "waiting"> {
  const { claim, now } = input;
  const { automation } = claim;
  const manual = input.trigger === "manual";
  const { plane } = await productionComposition.source.effective();
  const copy = automationCopyOf(plane);
  if (!automationsOn(plane, automation.market)) {
    await finish(claim, now, { nextRunAt: now + hourMs, ran: false });
    return "skipped";
  }
  const row = await readConversationForProactive(db, automation.conversationId);
  if (!row) {
    await finish(claim, now, { nextRunAt: now + notNowMs, ran: false });
    return "skipped";
  }
  // Their account paused (F51), or a pause nobody could read: nothing runs, not a read, a ring or
  // its end, and it is claimed again a little later, so it runs once they resume and is never
  // ended or set to paused by it (SAF42). A tap of theirs is read at the door's own pause read.
  if (!manual) {
    const standing = await mayRunFor([automation.userId], now);
    if (!standing.runs) {
      await finish(claim, now, { nextRunAt: standing.until, ran: false });
      return "held";
    }
  }
  const zone = personZone(row, now).zone ?? "UTC";
  if (!manual && now >= automation.expiresAt.getTime()) {
    await reachPerson({
      kind: "report",
      conversationId: automation.conversationId,
      key: `automation:${automation.id}:expired`,
      text: fillName(
        plane,
        fill(copy.expired, {
          label: automation.label,
          days: String(
            Math.max(
              1,
              Math.round((now - automation.createdAt.getTime()) / dayMs)
            )
          ),
        })
      ),
      askedForThisTime: false,
      requestedAt: automation.createdAt.getTime(),
    }).catch((cause: unknown) => {
      logFailure("automation expired", cause);
    });
    await finish(claim, now, {
      nextRunAt: undefined,
      status: "expired",
      ran: false,
    });
    refreshAutomationCardSoon(automation.id);
    return "skipped";
  }
  if (automation.spec.kind === "countdown") {
    return ringCountdown({ claim, now, copy, zone });
  }
  const spec = automation.spec;
  if (!manual) {
    const standing = await mayWorkFor({
      conversationId: automation.conversationId,
      requestedAt: automation.createdAt.getTime(),
    });
    if (standing.action !== "send") {
      const gone =
        standing.action === "drop" &&
        (standing.reason === "withdrawn" || standing.reason === "minor");
      await finish(claim, now, {
        nextRunAt: standing.action === "hold" ? standing.until : now + notNowMs,
        status: gone ? "paused" : undefined,
        ran: false,
      });
      return "skipped";
    }
  }
  // A recipe of theirs is read in a window before their time, and what it found waits for it
  // (the workspace round, HX83).
  if (spec.read.kind === "code") {
    return runCodeAutomation({
      automation,
      token: claim.token,
      spec,
      trigger: input.trigger,
      now,
      zone,
      plane,
      copy,
      machineOf: recipeMachine,
      answer: input.answer,
    });
  }
  let state: AutomationState = automation.state;
  let placeHow: "arrive" | "leave" | "fallback" | undefined;
  if (spec.trigger.kind === "place" && !manual) {
    const point = await latestPointOf(automation.userId, now);
    const judged = judgePlace({
      place: spec.trigger.place,
      on: spec.trigger.on,
      state: state.place ?? {},
      point,
      fallbackAt: spec.trigger.fallbackAt,
      days: spec.trigger.days,
      zone,
      now,
    });
    state = { ...state, place: judged.state };
    if (judged.outcome === "wait") {
      await finish(claim, now, {
        state,
        nextRunAt: nextRunOf({
          spec,
          state,
          zone,
          now,
          expiresAt: automation.expiresAt.getTime(),
        }),
        ran: false,
      });
      return "waiting";
    }
    placeHow = judged.how;
  }
  const trigger: RunTrigger =
    placeHow === "fallback"
      ? "fallback"
      : placeHow !== undefined
        ? "place"
        : input.trigger;
  const stack = productionComposition.stackFor(automation.market);
  const read = await readStep({
    read: spec.read,
    stack,
    userId: automation.userId,
    market: automation.market,
    subject: automation.subjectHash,
    zone,
    now,
  });
  const next = () =>
    nextRunOf({
      spec,
      state,
      zone,
      now,
      expiresAt: automation.expiresAt.getTime(),
    });
  if (read.outcome === "site_busy") {
    // The site's hour is spent: it runs again when the next opens, and has said nothing.
    await finish(claim, now, {
      state,
      nextRunAt: siteRetryAt(now),
      ran: false,
    });
    if (manual) {
      await input.answer?.({
        key: `automation:${automation.id}:busy:${String(now)}`,
        text: fill(copy.runUnreadable, { site: readSite(spec.read) }),
      });
    }
    return "held";
  }
  const verdict: Verdict =
    read.outcome === "failed"
      ? { outcome: "unreadable", reason: "read_failed" }
      : judgeRun({ spec, reading: read.reading, state });
  if (verdict.outcome === "unreadable") {
    const failures = automation.failures + 1;
    const pausing = !manual && failures >= automationLimits.failuresBeforePause;
    const line = runLine({ outcome: "unreadable", verdict, spec, copy });
    await recordRun(db, {
      automationId: automation.id,
      conversationId: automation.conversationId,
      trigger,
      outcome: "unreadable",
      line,
      now,
    });
    await finish(claim, now, {
      nextRunAt: pausing ? undefined : next(),
      failures,
      status: pausing ? "paused" : undefined,
      ran: true,
    });
    traceMetric("automation.run", 1, {
      market: automation.market,
      outcome: "unreadable",
      kind: spec.read.kind,
      id: verdict.reason,
    });
    const said = pausing
      ? fill(copy.failedPause, {
          site: readSite(spec.read),
          count: String(failures),
          label: automation.label,
        })
      : manual
        ? line
        : undefined;
    if (said !== undefined) {
      if (manual) {
        await input.answer?.({
          key: `automation:${automation.id}:run:${String(now)}`,
          text: fillName(plane, said),
        });
      } else {
        await reachPerson({
          kind: "report",
          conversationId: automation.conversationId,
          key: `automation:${automation.id}:paused:${String(now)}`,
          text: fillName(plane, said),
          askedForThisTime: false,
          requestedAt: automation.createdAt.getTime(),
        }).catch((cause: unknown) => {
          logFailure("automation paused", cause);
        });
      }
    }
    refreshAutomationCardSoon(automation.id);
    return "unreadable";
  }
  state = verdict.state;
  if (verdict.outcome === "quiet") {
    const line = runLine({ outcome: "quiet", verdict, spec, copy });
    await recordRun(db, {
      automationId: automation.id,
      conversationId: automation.conversationId,
      trigger,
      outcome: "quiet",
      line,
      now,
    });
    await finish(claim, now, {
      state,
      nextRunAt: next(),
      failures: 0,
      ran: true,
    });
    traceMetric("automation.run", 1, {
      market: automation.market,
      outcome: "quiet",
      kind: spec.read.kind,
    });
    // Asked for now, it says what it found even when that is nothing to act on.
    if (manual) {
      await input.answer?.({
        key: `automation:${automation.id}:run:${String(now)}`,
        text: fillName(plane, `${automation.label}: ${line}.`),
      });
    }
    refreshAutomationCardSoon(automation.id);
    return "quiet";
  }
  const found = verdict.found;
  const offer = offerOfFound({ found, spec, label: automation.label });
  const placeLine =
    placeHow === undefined || spec.trigger.kind !== "place"
      ? undefined
      : placeText({
          how: placeHow,
          place: spec.trigger.place.name,
          say: spec.offer.say ?? automation.label,
          fallbackAt: spec.trigger.fallbackAt,
          copy,
        });
  const body =
    found.kind === "none"
      ? (placeLine ?? spec.offer.say ?? automation.label)
      : [
          placeLine,
          foundText({
            label: automation.label,
            spec: placeLine === undefined ? spec : { ...spec, offer: {} },
            found,
            copy,
            offers: offer !== undefined,
          }),
        ]
          .filter((part): part is string => part !== undefined)
          .join("\n");
  const text = fillName(plane, body);
  const key = `automation:${automation.id}:run:${String(now)}`;
  const errand = await errandOfSource(db, {
    kind: "automation",
    sourceId: automation.id,
  }).catch(() => undefined);
  let outcome: RunOutcome;
  if (manual) {
    const landed =
      (await input.answer?.({ key, text, offer, errandId: errand?.id })) ??
      false;
    outcome = landed ? (offer ? "offered" : "told") : "skipped";
  } else {
    const reached = await reachPerson({
      kind: "report",
      conversationId: automation.conversationId,
      key,
      text,
      // The time they named, or the moment they asked for, so the day's cap never holds it (NL13).
      askedForThisTime: true,
      requestedAt: automation.createdAt.getTime(),
      dueAt:
        spec.trigger.kind === "schedule"
          ? automation.nextRunAt?.getTime()
          : undefined,
      offerDraft:
        offer === undefined
          ? undefined
          : {
              ...draftOfCard(offer, {
                source: "automation",
                line: text,
                errandId: errand?.id,
              }),
            },
      whole: true,
    });
    if ("outcome" in reached) {
      outcome =
        reached.outcome === "sent" ? (offer ? "offered" : "told") : "held";
    } else {
      outcome = reached.action === "hold" ? "held" : "skipped";
    }
    if (
      outcome === "held" &&
      "action" in reached &&
      reached.action === "hold"
    ) {
      // Held for a crisis pause or the channel's budget: the whole run goes again then.
      await recordRun(db, {
        automationId: automation.id,
        conversationId: automation.conversationId,
        trigger,
        outcome: "held",
        line: runLine({ outcome: "held", verdict, spec, copy }),
        now,
      });
      await finish(claim, now, { nextRunAt: reached.until, ran: true });
      refreshAutomationCardSoon(automation.id);
      return "held";
    }
  }
  const run = await recordRun(db, {
    automationId: automation.id,
    conversationId: automation.conversationId,
    trigger,
    outcome,
    line: runLine({ outcome, verdict, spec, copy }),
    messageKey: manual ? key : `${proactiveKeyPrefix}${key}`,
    now,
  });
  if (
    run &&
    offer !== undefined &&
    (outcome === "offered" || outcome === "told")
  ) {
    await linkRunOffer({
      runId: run.id,
      conversationId: automation.conversationId,
      messageKey: manual ? key : `${proactiveKeyPrefix}${key}`,
      steps: calendarStepsOf({ found, spec, label: automation.label, zone }),
      now,
    });
  }
  const once = spec.once && (outcome === "told" || outcome === "offered");
  await finish(claim, now, {
    state,
    nextRunAt: once ? undefined : next(),
    failures: 0,
    status: once ? "done" : undefined,
    ran: true,
  });
  traceMetric("automation.run", 1, {
    market: automation.market,
    outcome,
    kind: spec.read.kind,
  });
  refreshAutomationCardSoon(automation.id);
  return outcome;
}

/**
 * The offer a run's message carries is a row by now (ER6): it is linked to the run, with the
 * calendar each pick would add, so the tap that takes it can ask the next step (`commit.ts`).
 */
async function linkRunOffer(input: {
  readonly runId: string;
  readonly conversationId: string;
  readonly messageKey: string;
  readonly steps: readonly (RunStep & { readonly pick: number })[];
  readonly now: number;
}) {
  try {
    const kept = await offerOnMessage(db, {
      conversationId: input.conversationId,
      messageKey: input.messageKey,
      now: input.now,
    });
    if (!kept) return;
    await setRunOffer(db, { runId: input.runId, offerId: kept.id });
    if (input.steps.length > 0) {
      await keepRunChoices({ runId: input.runId, steps: input.steps });
    }
  } catch (cause) {
    logFailure("automation offer", cause);
  }
}

/**
 * A countdown's moment (G4): an alarm ahead of the opening with the official page on its button,
 * then the opening itself, and then it is done. An alarm an outage made late rings once, as late,
 * and one whose opening has gone by more than an hour does not ring at all. It never books.
 */
async function ringCountdown(input: {
  readonly claim: Claimed;
  readonly now: number;
  readonly copy: AutomationCopy;
  readonly zone: string;
}): Promise<RunOutcome> {
  const { claim, now, copy } = input;
  const { automation } = claim;
  const spec = automation.spec;
  if (spec.kind !== "countdown") return "skipped";
  const rung = automation.state.rung ?? [];
  const due = nextCountdownAt({ spec, rung, now });
  const { plane } = await productionComposition.source.effective();
  if (due === undefined || now > spec.opensAt + hourMs) {
    await recordRun(db, {
      automationId: automation.id,
      conversationId: automation.conversationId,
      trigger: "alarm",
      outcome: "skipped",
      line: copy.countdownOpen,
      now,
    });
    await finish(claim, now, {
      nextRunAt: undefined,
      status: "done",
      ran: true,
    });
    refreshAutomationCardSoon(automation.id);
    return "skipped";
  }
  if (due.at > now) {
    await finish(claim, now, { nextRunAt: due.at, ran: false });
    return "quiet";
  }
  // Alarms an outage passed by fold into the one that rings now.
  const passed = spec.alarms.filter(
    (minutes) =>
      !rung.includes(minutes) && spec.opensAt - minutes * minuteMs <= now
  );
  const opening = due.alarm === undefined || spec.opensAt <= now;
  // The last few minutes before it opens go even through quiet hours: they set that moment.
  const lastMinutes = due.alarm !== undefined && due.alarm <= 5;
  const text = fillName(
    plane,
    opening
      ? fill(copy.countdownAlarmNow, { what: spec.what })
      : fill(copy.countdownAlarm, {
          what: spec.what,
          left: timeLeftText(spec.opensAt - now),
        })
  );
  const link = spec.link === undefined ? undefined : shownLink(spec.link);
  const site = spec.link === undefined ? undefined : siteOfUrl(spec.link);
  const reached = await reachPerson({
    kind: "reminder",
    conversationId: automation.conversationId,
    key: `automation:${automation.id}:alarm:${opening ? "open" : String(due.alarm)}`,
    text,
    // They set these moments themselves; the last minutes go even through quiet hours.
    askedForThisTime: true,
    urgent: opening || lastMinutes,
    requestedAt: automation.createdAt.getTime(),
    dueAt: due.at,
    buttons:
      link === undefined || site === undefined || !link.startsWith("https://")
        ? undefined
        : [
            [
              {
                kind: "url",
                label: fill(copy.buttonOpen, { site }),
                value: link,
              },
            ],
          ],
  });
  const went = "outcome" in reached && reached.outcome === "sent";
  if ("action" in reached && reached.action === "hold") {
    await finish(claim, now, { nextRunAt: reached.until, ran: false });
    return "held";
  }
  const nowRung = [...new Set([...rung, ...passed])];
  const after = opening
    ? undefined
    : nextCountdownAt({ spec, rung: nowRung, now: now + 1 });
  await recordRun(db, {
    automationId: automation.id,
    conversationId: automation.conversationId,
    trigger: "alarm",
    outcome: went ? "told" : "skipped",
    line: opening
      ? copy.countdownOpen
      : `${leadText(due.alarm)} before: ${went ? "pinged you" : "skipped"}`,
    now,
  });
  await finish(claim, now, {
    state: { ...automation.state, rung: nowRung },
    nextRunAt: opening ? undefined : after?.at,
    status: opening ? "done" : undefined,
    ran: true,
  });
  refreshAutomationCardSoon(automation.id);
  return went ? "told" : "skipped";
}
