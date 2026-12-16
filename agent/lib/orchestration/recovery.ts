/**
 * Coming back after the deployment itself was down (decisions NL1 to NL3). A developer's machine
 * running the bot rebooted overnight on 2026-11-09 and the bot was gone until morning: every open job then failed
 * as "ran out of time", the reply being written got "Something broke", the 7:00 reminder went at
 * 8:41 as "held back from earlier", and nobody said a word about the night.
 *
 * Now the first sweep of a process that started after the last heartbeat writes the outage down,
 * and then, once, however many replicas run it:
 * - every job open across it gets back the time it lost, and its progress as of now, so the
 *   framework's own recovery has its chance before the sweep calls a worker dead;
 * - a worker that does not come back is started again by the sweep (`sweep.ts`): read-only work
 *   with a fresh deadline, a browser job from where code read it had got to, never pressing
 *   anything twice;
 * - reminders that came due meanwhile are taken out of the queue and said in one line, with when
 *   it was down and what it is picking back up, once per person, in fixed words.
 */
import { productionComposition } from "@compose/production";
import { taskKindSchema, workerKinds } from "@core/orchestration/kinds";
import {
  clockWords,
  creditedDeadline,
  offlineWords,
  outageOnBoot,
  worthSaying,
} from "@core/orchestration/recovery";
import { personZone } from "@core/turn/timezone/person";
import { db } from "@db";
import {
  addToOutageNotice,
  holdOutageNotice,
  listDueOutageNotices,
  listUnrecoveredOutages,
  markOutageRecovered,
  noteOutageOnBoot,
  openShutdownOutage,
  purgeOutages,
  readHeartbeat,
  readOutage,
  settleOutageNotice,
} from "@db/services/outages";
import type { OutageNoticeRow, OutageRow } from "@db/services/outages";
import { chasersDueBetween } from "@db/services/monitors";
import { readConversationForProactive } from "@db/services/proactive";
import type { MonitorTarget } from "@core/monitors/model";
import {
  foldMissedReminders,
  materializeDueScheduledAgentRuns,
  routineLabels,
  routinesUnderWayAt,
} from "@db/services/scheduled-agent-jobs";
import {
  creditTaskAfterOutage,
  listOpenAcrossOutage,
  openTaskLabels,
  readTask,
} from "@db/services/tasks";
import { reachPerson } from "../messaging/proactive";
import { logFailure } from "../messaging/trace";

/** The timer whose heartbeat says the deployment was up. */
export const heartbeatName = "messaging-sweep";

/** When this process started, which is when an outage that stopped the last one ended. */
const bootAt = Date.now() - Math.round(process.uptime() * 1000);

const batch = 100;
/** How long after a process came back a worker's own step checks it was cut by the outage. */
const creditWindowMs = 60 * 60_000;

type Noted =
  | { readonly ok: true; readonly outage?: OutageRow | undefined }
  | { readonly ok: false };

let noted: Promise<Noted> | undefined;

/**
 * Once a process: whether it came back from an outage, which only a process that started after the
 * last heartbeat can see, so this runs before the heartbeat is written. On a failure nothing is
 * kept, and the caller writes no heartbeat, so the gap is still there to be seen next time.
 */
export function noteOutageOnce(): Promise<Noted> {
  noted ??= (async (): Promise<Noted> => {
    const last = await readHeartbeat(db, heartbeatName);
    const gap = outageOnBoot({ lastHeartbeatAt: last?.getTime(), bootAt });
    const outage = await noteOutageOnBoot(db, {
      bootAt: new Date(bootAt),
      gap: gap && {
        startedAt: new Date(gap.startedAt),
        endedAt: new Date(gap.endedAt),
      },
    });
    return { ok: true, outage };
  })().catch((cause: unknown) => {
    noted = undefined;
    logFailure("outage note", cause);
    return { ok: false } as const;
  });
  return noted;
}

/**
 * A process going away says so first (NL3): the running work it leaves is suspended, not dead,
 * and the next process to come up takes it back first. Nothing else is done here, because a
 * supervisor gives a stopping process seconds.
 */
export async function noteShutdown() {
  await openShutdownOutage(db, new Date()).catch((cause: unknown) => {
    logFailure("outage shutdown", cause);
  });
}

function kindDeadlineOf(kind: string) {
  const parsed = taskKindSchema.safeParse(kind);
  return parsed.success
    ? workerKinds[parsed.data].deadlineMs
    : workerKinds.research.deadlineMs;
}

/** Every job open across the outage gets its time back, and each person's line names it. */
async function giveTimeBack(outage: OutageRow, endedAt: Date, say: boolean) {
  const window = {
    startedAt: outage.startedAt.getTime(),
    endedAt: endedAt.getTime(),
  };
  const seen = new Set<string>();
  /* oxlint-disable eslint/no-await-in-loop -- Each batch is read after the last one was written. */
  for (;;) {
    const open = (await listOpenAcrossOutage(db, { endedAt, limit: batch }))
      // A row the last pass could not move is not read again, so this always ends.
      .filter((task) => !seen.has(task.id));
    if (open.length === 0) return;
    const now = Date.now();
    for (const task of open) {
      seen.add(task.id);
      await creditTaskAfterOutage(db, {
        taskId: task.id,
        endedAt,
        now,
        deadlineAt: new Date(
          creditedDeadline({
            deadlineAt: task.deadlineAt.getTime(),
            outage: window,
            now,
            kindDeadlineMs: kindDeadlineOf(task.kind),
          })
        ),
      });
      if (say) {
        await addToOutageNotice(db, {
          outageId: outage.id,
          conversationId: task.conversationId,
          taskIds: [task.rootId],
        });
      }
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
}

/**
 * Reminders in their own words that came due while it was down go into each person's line, and
 * not one by one as "held back from earlier" (NL1), and routines a worker was on are named in it.
 */
async function foldWhatCameDue(outage: OutageRow, endedAt: Date) {
  const now = new Date();
  // What came due is a row before it can be folded, as the dispatcher would make it.
  await materializeDueScheduledAgentRuns({ limit: batch, now });
  const folded = await foldMissedReminders({
    from: outage.startedAt,
    to: endedAt,
    now,
    limit: 500,
  });
  const byConversation = Map.groupBy(folded, (item) => item.conversationId);
  for (const [conversationId, items] of byConversation) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- One line a person, each its own row.
    await addToOutageNotice(db, {
      outageId: outage.id,
      conversationId,
      missed: items.map((item) => ({
        at: item.at.toISOString(),
        say: item.say,
      })),
      timeNamed: items.some((item) => item.timeNamed),
    });
  }
  // A chaser whose time came meanwhile is said in the same line, as late, and the sweep then sends
  // it once, with its draft and its buttons (W-46): an errand's at the time its watch stands at,
  // and not one already settled (AE148).
  const chasers = await chasersDueBetween(db, {
    from: outage.startedAt.getTime(),
    to: endedAt.getTime(),
  });
  const chasersBy = Map.groupBy(chasers, (item) => item.monitor.conversationId);
  for (const [conversationId, items] of chasersBy) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- One line a person, each its own row.
    await addToOutageNotice(db, {
      outageId: outage.id,
      conversationId,
      missed: items.flatMap(({ monitor, at }) =>
        monitor.target.kind === "reply"
          ? [
              {
                at: new Date(at).toISOString(),
                say: chaserWords(monitor.target),
              },
            ]
          : []
      ),
      timeNamed: true,
    });
  }
  const routines = await routinesUnderWayAt(outage.startedAt);
  const routinesBy = Map.groupBy(routines, (item) => item.conversationId);
  for (const [conversationId, items] of routinesBy) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- One line a person, each its own row.
    await addToOutageNotice(db, {
      outageId: outage.id,
      conversationId,
      routineIds: items.map((item) => item.jobId),
    });
  }
}

/** A chaser as the offline line names it, in their own words: who, and what about. */
function chaserWords(target: Extract<MonitorTarget, { kind: "reply" }>) {
  // A chaser is always from someone (`monitorTargetSchema`).
  const who = target.from ?? target.chase?.to ?? "";
  return target.chase?.about === undefined
    ? `chase ${who}`
    : `chase ${who} about ${target.chase.about}`;
}

/** One outage, recovered from. Every step is safe to run again if this one breaks off. */
async function recoverFrom(outage: OutageRow) {
  const endedAt = outage.endedAt ?? new Date();
  const say = worthSaying({
    startedAt: outage.startedAt.getTime(),
    endedAt: endedAt.getTime(),
  });
  await giveTimeBack(outage, endedAt, say);
  if (say) await foldWhatCameDue(outage, endedAt);
  await markOutageRecovered(db, outage.id, new Date());
}

/** The one line a person is owed, as code writes it, on their own clock. */
async function offlineLineFor(notice: OutageNoticeRow, outage: OutageRow) {
  const row = await readConversationForProactive(db, notice.conversationId);
  if (!row) return undefined;
  const now = Date.now();
  const zone = personZone(row, now).zone;
  const { plane } = await productionComposition.source.effective();
  const resuming = [
    ...(await openTaskLabels(db, notice.taskIds)),
    ...(await routineLabels(notice.routineIds)),
  ];
  return offlineWords(plane.copy.recovery, {
    from: clockWords(outage.startedAt.getTime(), zone, now),
    to: clockWords((outage.endedAt ?? new Date(now)).getTime(), zone, now),
    resuming,
    missed: notice.missed.map((item) => ({
      at: clockWords(Date.parse(item.at), zone, now),
      say: item.say,
    })),
  });
}

async function sendNotice(notice: OutageNoticeRow) {
  const outage = await readOutage(db, notice.outageId);
  const settle = (status: "sent" | "dropped") =>
    settleOutageNotice(db, {
      outageId: notice.outageId,
      conversationId: notice.conversationId,
      status,
      now: new Date(),
    });
  if (!outage) {
    await settle("dropped");
    return;
  }
  const text = await offlineLineFor(notice, outage);
  if (!text) {
    await settle("dropped");
    return;
  }
  // About things they asked for, so it is let through quiet hours and the day's cap as those
  // things were; a line about nothing they asked for waits for the morning like anything else.
  const asked = notice.timeNamed || notice.taskIds.length > 0;
  const reached = await reachPerson({
    kind: asked ? "reminder" : "report",
    conversationId: notice.conversationId,
    key: `outage:${notice.outageId}`,
    text,
    askedForThisTime: asked,
    requestedAt: outage.startedAt.getTime(),
    // Code's own one line (NL1, W-46), so it goes as one message whatever it carries: with a
    // missed reminder and a chaser folded in across midnight it runs past a bubble's length.
    whole: true,
  });
  if ("action" in reached) {
    if (reached.action === "hold") {
      await holdOutageNotice(db, {
        outageId: notice.outageId,
        conversationId: notice.conversationId,
        until: new Date(reached.until),
      });
      return;
    }
    await settle("dropped");
    return;
  }
  await settle(reached.outcome === "refused" ? "dropped" : "sent");
}

/**
 * A worker's first step after the process came back, before the sweep has run the recovery: the
 * framework's own recovery re-runs an interrupted step at startup, and that step would otherwise
 * be refused on a deadline the outage passed, and the job said to have "run out of time" (NL1).
 * So its time is given back here first, once. Nothing to do, and no query, in a process that saw
 * no outage.
 */
export async function creditIfCutByOutage(taskId: string) {
  const seen = await noteOutageOnce();
  const outage = seen.ok ? seen.outage : undefined;
  // Past its first hour back, the sweep has long since given every job its time.
  if (
    !outage?.endedAt ||
    outage.recoveredAt ||
    Date.now() - outage.endedAt.getTime() > creditWindowMs
  ) {
    return;
  }
  const task = await readTask(db, taskId);
  // Written since it came back: its time was given back already. Its own beat, which the step's
  // model request makes before this runs, writes only its progress and is no such write (OUT1).
  if (!task || task.updatedAt >= outage.endedAt) return;
  const now = Date.now();
  const credited = await creditTaskAfterOutage(db, {
    taskId,
    endedAt: outage.endedAt,
    now,
    deadlineAt: new Date(
      creditedDeadline({
        deadlineAt: task.deadlineAt.getTime(),
        outage: {
          startedAt: outage.startedAt.getTime(),
          endedAt: outage.endedAt.getTime(),
        },
        now,
        kindDeadlineMs: kindDeadlineOf(task.kind),
      })
    ),
  });
  // The sweep's recovery lists only work nothing wrote since, so the job this step took back is
  // named in its person's line here, as the sweep would have named it (OUT1).
  if (
    credited &&
    worthSaying({
      startedAt: outage.startedAt.getTime(),
      endedAt: outage.endedAt.getTime(),
    })
  ) {
    await addToOutageNotice(db, {
      outageId: outage.id,
      conversationId: task.conversationId,
      taskIds: [task.rootId],
    });
  }
}

/**
 * Whatever an outage left to do, from any timer, safe on every replica: write it down if this
 * process is the first to see it, recover from each one not yet recovered from, and send the lines
 * that can go now. The dispatcher of reminders runs this before it sends anything, so a reminder
 * that came due while it was down is said in its person's line and not on its own.
 */
export async function recoverIfDown() {
  const seen = await noteOutageOnce();
  try {
    const outages = await listUnrecoveredOutages(db);
    for (const outage of outages) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Oldest first, one at a time.
      await recoverFrom(outage);
    }
    const due = await listDueOutageNotices(db, {
      now: new Date(),
      limit: 25,
    });
    for (const notice of due) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Each is a message to a person.
      await sendNotice(notice).catch((cause: unknown) => {
        logFailure("outage notice", cause);
      });
    }
    await purgeOutages(db, new Date());
    return { noted: seen.ok, recovered: outages.length, told: due.length };
  } catch (cause) {
    logFailure("outage recovery", cause);
    return { noted: seen.ok, recovered: 0, told: 0 };
  }
}
