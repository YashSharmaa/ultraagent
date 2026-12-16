/**
 * The automation sweep (decisions AT2, AT9 and AT12), every minute from `agent/schedules/
 * automations.ts`, or once from `/internal/proactive/automations` on a host with no schedule runner:
 * due automations are claimed under a lease and run once each (`runClaimed`); a live share that
 * moved since the last minute has its place reminders and place-triggered automations looked at at
 * once, so leaving work is noticed within the minute; and every quarter hour, whoever's Sunday
 * evening it is gets their weekly recap. The row is the truth: a run that died frees its claim when
 * its lease runs out, and the next sweep runs it, so a restart loses nothing.
 */
import { automationLimits } from "@core/automations/model";
import type { RunOutcome, RunTrigger } from "@core/automations/model";
import { db } from "@db";
import {
  claimAutomationNow,
  claimDueAutomations,
  finishAutomationRun,
  movedSince,
  placeAutomationsOf,
  placeMonitorsOf,
  renewAutomationLeases,
} from "@db/services/automations";
import type { Automation } from "@db/services/automations";
import { logFailure, traceMetric } from "../messaging/trace";
import { checkMonitorNow } from "../monitors/sweep";
import { sweepRecipes } from "../compute/recipe-sweep";
import { sweepRecaps } from "./recap";
import { runClaimed } from "./run";

/** Automations run in one sweep. The rest are next, oldest due first. */
const perSweep = 30;
/** How far back a sweep looks for a share that moved: its own minute, and a little over. */
const movedWithinMs = 75_000;
const minuteMs = 60_000;

function triggerOf(automation: Automation): RunTrigger {
  if (automation.spec.kind === "countdown") return "alarm";
  return automation.spec.trigger.kind === "place" ? "place" : "schedule";
}

type Tally = Record<RunOutcome | "waiting" | "failed", number>;

function emptyTally(): Tally {
  return {
    offered: 0,
    told: 0,
    quiet: 0,
    unreadable: 0,
    held: 0,
    skipped: 0,
    waiting: 0,
    failed: 0,
  };
}

/**
 * Everything due now, one at a time. What each came to, counted, and no content. The sweep's claims
 * are held for another lease as each run starts (OR-WATCH-LEASES, decision RW8): 30 runs of up to
 * four fare reads each outlast one five-minute lease, and the next minute's sweep took the tail.
 */
async function runDueAutomations(now = Date.now()) {
  const tally = emptyTally();
  const claims = await claimDueAutomations(db, {
    now,
    limit: perSweep,
    leaseMs: automationLimits.leaseMs,
    // A recipe's run takes minutes in a machine: the recipe sweep runs those (HX83).
    codeReads: false,
  });
  for (const { automation, token, row } of claims) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- Each run's start holds what is left of the sweep.
    const held = await renewAutomationLeases(db, {
      token,
      now: Date.now(),
      leaseMs: automationLimits.leaseMs,
    });
    if (!held.has(row.id)) {
      // Its lease ran out before its turn, so another sweep has it: never run it twice.
      tally.skipped += 1;
      continue;
    }
    if (!automation) {
      // A row this code cannot read is never run, and never looked at again.
      // oxlint-disable-next-line eslint/no-await-in-loop -- One at a time, as below.
      await finishAutomationRun(db, {
        id: row.id,
        token,
        now,
        nextRunAt: undefined,
        status: "failed",
        ran: false,
      });
      tally.failed += 1;
      continue;
    }
    // oxlint-disable-next-line eslint/no-await-in-loop -- One at a time keeps a sweep's reads of sites in a line.
    const outcome = await runClaimed({
      claim: { automation, token },
      trigger: triggerOf(automation),
      now,
    }).catch(async (cause: unknown) => {
      logFailure("automation run", cause);
      await finishAutomationRun(db, {
        id: automation.id,
        token,
        now,
        nextRunAt: now + 60 * minuteMs,
        ran: false,
      }).catch(() => false);
      return "failed" as const;
    });
    tally[outcome] += 1;
  }
  return tally;
}

/**
 * Shares that moved within the last minute: each conversation's place reminders are checked now
 * (`checkMonitorNow`), and its place-triggered automations run now, whenever they were due.
 */
async function lookAtMovedPlaces(now = Date.now()) {
  const moved = await movedSince(db, { since: now - movedWithinMs });
  if (moved.length === 0) return { reminders: 0, automations: 0 };
  const [reminders, automations] = await Promise.all([
    placeMonitorsOf(db, moved),
    placeAutomationsOf(db, moved),
  ]);
  for (const id of reminders) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- One at a time, each a row and a send at most.
    await checkMonitorNow(id, now).catch((cause: unknown) => {
      logFailure("place reminder", cause);
    });
  }
  for (const automation of automations) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
    const claim = await claimAutomationNow(db, {
      id: automation.id,
      now,
      leaseMs: automationLimits.leaseMs,
    });
    if (!claim?.automation) continue;
    // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
    await runClaimed({
      claim: { automation: claim.automation, token: claim.token },
      trigger: "place",
      now,
    }).catch(async (cause: unknown) => {
      logFailure("place automation", cause);
      await finishAutomationRun(db, {
        id: automation.id,
        token: claim.token,
        now,
        nextRunAt: now + 15 * minuteMs,
        ran: false,
      }).catch(() => false);
    });
  }
  return { reminders: reminders.length, automations: automations.length };
}

/** One sweep: what is due, what moved, and on the quarter hour, the week's recaps. */
export async function sweepAutomations(now = Date.now()) {
  // A recipe's runs take minutes in a machine, so they sweep beside these, never in their line.
  const recipes = sweepRecipes(now).catch((cause: unknown) => {
    logFailure("recipe sweep", cause);
    return undefined;
  });
  const due = await runDueAutomations(now).catch((cause: unknown) => {
    logFailure("automation sweep", cause);
    return emptyTally();
  });
  const places = await lookAtMovedPlaces(now).catch((cause: unknown) => {
    logFailure("place sweep", cause);
    return { reminders: 0, automations: 0 };
  });
  const quarter = Math.floor(now / minuteMs) % 15 === 0;
  const recaps = quarter
    ? await sweepRecaps(now).catch((cause: unknown) => {
        logFailure("recap sweep", cause);
        return undefined;
      })
    : undefined;
  for (const [outcome, count] of Object.entries(due)) {
    if (count > 0) traceMetric("automation.sweep", count, { outcome });
  }
  return { due, places, recaps, recipes: await recipes };
}
