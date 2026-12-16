/**
 * Every errand of a conversation, read from the rows that hold its work (decision ER1): jobs from
 * their task trees, watches from their monitors, routines and reminders from their schedules, and
 * loose ends from their own rows. A watch or a schedule made anywhere is adopted the first time it
 * is read, so it gets its #n and keeps it; a job gets its own as it starts. One read for the door,
 * the note, the tools and 7B's board alike, so they never disagree.
 */
import type { TaskStopReason } from "@core/orchestration/task";
import { isOpenTask } from "@core/orchestration/task";
import { errandHasEnded } from "@core/errands/model";
import type { ErrandState, ErrandView } from "@core/errands/model";
import { finishedShownMs } from "@core/errands/note";
import { monitorStateSchema } from "@core/monitors/model";
import { priceText } from "@core/turn/disclosure";
import { db } from "@db";
import {
  createErrand,
  errandSourcesOf,
  errandsOfConversation,
  markErrandEnded,
  resultSetsOf,
  schedulesOfConversation,
  stepsOfErrands,
  watchesOfConversation,
} from "@db/services/errands";
import type { ErrandRow } from "@db/services/errands";
import { monitorsOfChains } from "@db/services/chains";
import { productionComposition } from "@compose/production";
import { directChatsOf, identitiesOfAccount } from "@db/services/channel-links";
import { subjectHash } from "../messaging/subject";
import type { monitors } from "@db/schema/monitors";
import { runningRoutinesOf } from "@db/services/scheduled-agent-jobs";
import { automationsOfConversation } from "@db/services/automations";
import { tripsOfUser } from "@db/services/trips";
import { automationErrandView } from "../automations/view";
import { tripErrandView } from "../trips/errand";
import { readTasks, workersOfRoots } from "@db/services/tasks";
import type { TaskRow } from "@db/services/tasks";
import { logFailure } from "../messaging/trace";
import { pressMade } from "../orchestration/press-made";
import { chainViewsOf } from "./chain-views";

type MonitorRow = typeof monitors.$inferSelect;

export interface ErrandOwner {
  readonly conversationId: string;
  readonly userId: string;
  readonly channel: string;
  readonly market: string;
  readonly subjectHash: string;
}

/** Ended on a limit or a fault, where its plan can start it again. */
const keepsGoingAfter: ReadonlySet<TaskStopReason> = new Set([
  "deadline",
  "steps",
  "budget",
  "worker_died",
  "worker_failed",
  "no_report",
  "no_answer",
]);

function shortLabel(text: string) {
  const line = text.replaceAll(/\s+/gu, " ").trim();
  if (line.length <= 60) return line;
  const cut = line.slice(0, 59);
  const space = cut.lastIndexOf(" ");
  return `${(space > 24 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/**
 * Watches and schedules made anywhere get their errand here, the first time they are read, each
 * with the next #n. Never throws: what could not be adopted now is adopted next time.
 */
async function adopt(owner: ErrandOwner, now: number) {
  const [watches, schedules] = await Promise.all([
    watchesOfConversation(db, {
      channel: owner.channel,
      conversationId: owner.conversationId,
    }),
    schedulesOfConversation(db, {
      channel: owner.channel,
      conversationId: owner.conversationId,
    }),
  ]);
  const [watched, scheduled, chained] = await Promise.all([
    errandSourcesOf(db, {
      kind: "watch",
      sourceIds: watches.map(({ id }) => id),
    }),
    errandSourcesOf(db, {
      kind: "routine",
      sourceIds: schedules
        .filter(({ say }) => say === null)
        .map(({ id }) => id),
    }),
    // A chain's watch is a step of that chain, not an errand of its own (8A, CH3).
    monitorsOfChains(
      db,
      watches.map(({ id }) => id)
    ),
  ]);
  const reminded = await errandSourcesOf(db, {
    kind: "reminder",
    sourceIds: schedules.filter(({ say }) => say !== null).map(({ id }) => id),
  });
  const fresh = [
    ...watches
      .filter(({ id }) => !watched.has(id) && !chained.has(id))
      .map((watch) => ({
        kind: "watch" as const,
        sourceId: watch.id,
        label: watch.label,
        createdAt: watch.createdAt.getTime(),
      })),
    ...schedules
      .filter(({ id, say }) =>
        say === null ? !scheduled.has(id) : !reminded.has(id)
      )
      .map((schedule) => ({
        kind:
          schedule.say === null ? ("routine" as const) : ("reminder" as const),
        sourceId: schedule.id,
        label: shortLabel(schedule.say ?? schedule.prompt),
        createdAt: schedule.createdAt.getTime(),
      })),
  ].toSorted((a, b) => a.createdAt - b.createdAt);
  /* oxlint-disable eslint/no-await-in-loop -- In the order they began, so their numbers are too. */
  for (const item of fresh) {
    await createErrand(db, {
      ...owner,
      kind: item.kind,
      sourceId: item.sourceId,
      label: item.label === "" ? "that" : item.label,
      now,
    }).catch((cause: unknown) => {
      logFailure("errand adopt", cause);
    });
  }
  /* oxlint-enable eslint/no-await-in-loop */
}

/** Where a job is, and whether "keep going" can pick it up. */
interface JobReading {
  readonly state: ErrandState;
  readonly mayKeepGoing: boolean;
}

/** A job's state from its task tree, as a person would put it. */
function jobState(errand: ErrandRow, root: TaskRow | undefined): JobReading {
  if (!root) {
    return {
      state: errand.outcome ?? (errand.endedAt ? "done" : "running"),
      mayKeepGoing: false,
    };
  }
  if (isOpenTask(root.status)) {
    if (errand.pausedAt !== null)
      return { state: "paused", mayKeepGoing: false };
    if (root.status === "waiting_approval") {
      return { state: "waiting", mayKeepGoing: false };
    }
    return { state: "running", mayKeepGoing: false };
  }
  const state: ErrandState =
    root.status === "done"
      ? "done"
      : root.status === "failed"
        ? "failed"
        : "cancelled";
  const stopped =
    root.stopReason !== null && keepsGoingAfter.has(root.stopReason);
  return {
    state,
    mayKeepGoing: errand.plan !== null && (state === "failed" || stopped),
  };
}

/** A reading as an alert shows a price: real cents kept, ".00" dropped. */
function shown(minor: number, currency: string | undefined) {
  return priceText({ amountMinor: minor, currency: currency ?? "USD" }).replace(
    /[.,]00(?=\D*$)/u,
    ""
  );
}

/** A watch's last reading, as its alert would say it: a price, or the cheapest fare seen. */
function lastValueOf(stored: MonitorRow["state"]) {
  const parsed = monitorStateSchema.safeParse(stored);
  if (!parsed.success) return undefined;
  const { price, fare } = parsed.data;
  if (price) return shown(price.lastMinor, price.currency);
  if (!fare) return undefined;
  const cheapest = fare.dates.toSorted((a, b) => a.lastMinor - b.lastMinor)[0];
  return cheapest ? shown(cheapest.lastMinor, fare.currency) : undefined;
}

function watchState(status: string, paused: boolean): ErrandState {
  if (status === "active") return paused ? "paused" : "watching";
  if (status === "paused") return "paused";
  // A chaser that fired holds its draft for their [Send] (WT6): it waits on them, and stays open.
  if (status === "waiting") return "waiting";
  if (status === "done") return "done";
  if (status === "failed") return "failed";
  return "cancelled";
}

function scheduleState(status: string): ErrandState {
  if (status === "active") return "scheduled";
  if (status === "paused") return "paused";
  if (status === "completed") return "done";
  return "cancelled";
}

/**
 * A person's errands, open and lately ended, from this chat and every other direct chat of theirs
 * they linked (8F, decision ID4): one memory, one board and one set of #n across channels. A group's
 * stay the group's own, since the room reads them.
 */
export async function errandsOf(
  owner: ErrandOwner,
  options: { readonly now?: number; readonly adopt?: boolean } = {}
): Promise<readonly ErrandView[]> {
  const linked = await linkedOwnersOf(owner).catch((cause: unknown) => {
    logFailure("linked chats", cause);
    return [];
  });
  if (linked.length === 0) return errandsOfChat(owner, options);
  const each = await Promise.all(
    [owner, ...linked].map((chat) => errandsOfChat(chat, options))
  );
  return each.flat().toSorted((a, b) => b.createdAt - a.createdAt);
}

/** Their other direct chats on other channels, as owners, when this one is a direct chat too. */
async function linkedOwnersOf(owner: ErrandOwner): Promise<ErrandOwner[]> {
  const chats = await directChatsOf(db, owner.userId);
  if (!chats.some(({ id }) => id === owner.conversationId)) return [];
  const others = chats.filter(({ id }) => id !== owner.conversationId);
  if (others.length === 0) return [];
  const identities = await identitiesOfAccount(db, owner.userId);
  return others.flatMap((chat) => {
    const identity = identities.find(({ channel }) => channel === chat.channel);
    return identity
      ? [
          {
            conversationId: chat.id,
            userId: owner.userId,
            channel: chat.channel,
            market: chat.market,
            subjectHash: subjectHash(chat.channel, identity.externalId),
          },
        ]
      : [];
  });
}

/**
 * One chat's errands, open and lately ended, with the picks finished jobs kept. `adopt` gives
 * watches and schedules made since the last read their #n first.
 */
async function errandsOfChat(
  owner: ErrandOwner,
  options: { readonly now?: number; readonly adopt?: boolean } = {}
): Promise<readonly ErrandView[]> {
  const now = options.now ?? Date.now();
  if (options.adopt !== false) {
    await adopt(owner, now).catch((cause: unknown) => {
      logFailure("errand adopt", cause);
    });
  }
  const rows = await errandsOfConversation(db, {
    conversationId: owner.conversationId,
    endedSince: new Date(now - finishedShownMs),
  });
  if (rows.length === 0) return [];
  const jobs = rows.filter(({ kind }) => kind === "job");
  const watchIds = rows
    .filter(({ kind }) => kind === "watch")
    .map(({ sourceId }) => sourceId);
  const scheduleIds = rows
    .filter(({ kind }) => kind === "routine" || kind === "reminder")
    .map(({ sourceId }) => sourceId);
  const [roots, workers, watches, schedules, running, steps, sets] =
    await Promise.all([
      readTasks(
        db,
        jobs.map(({ sourceId }) => sourceId)
      ),
      workersOfRoots(
        db,
        jobs.map(({ sourceId }) => sourceId)
      ),
      watchIds.length === 0
        ? Promise.resolve([])
        : watchesOfConversation(db, {
            channel: owner.channel,
            conversationId: owner.conversationId,
            ids: watchIds,
          }),
      scheduleIds.length === 0
        ? Promise.resolve([])
        : schedulesOfConversation(db, {
            channel: owner.channel,
            conversationId: owner.conversationId,
            ids: scheduleIds,
          }),
      scheduleIds.length === 0
        ? Promise.resolve([])
        : runningRoutinesOf(owner.channel, owner.conversationId).catch(
            (): readonly [] => []
          ),
      stepsOfErrands(
        db,
        jobs.map(({ id }) => id)
      ),
      resultSetsOf(db, { conversationId: owner.conversationId, now }),
    ]);
  const rootOf = new Map(roots.map((root) => [root.id, root]));
  // A job that could be picked up again, read for a press that commits them (TF25): after one, the
  // note invites no restart. `pressMade` fails closed, so an unread record counts as a press.
  const pressed = new Set(
    (
      await Promise.all(
        jobs.map(async (errand) =>
          jobState(errand, rootOf.get(errand.sourceId)).mayKeepGoing &&
          (await pressMade(workers.get(errand.sourceId) ?? []))
            ? errand.sourceId
            : undefined
        )
      )
    ).filter((id) => id !== undefined)
  );
  const watchOf = new Map(watches.map((watch) => [watch.id, watch]));
  // An automation's state is its own row's (8B, AT7).
  const automationIds = rows
    .filter(({ kind }) => kind === "automation")
    .map(({ sourceId }) => sourceId);
  const automationOf = new Map(
    (automationIds.length === 0
      ? []
      : await automationsOfConversation(db, {
          conversationId: owner.conversationId,
          ids: automationIds,
        }).catch(() => [])
    ).map((automation) => [automation.id, automation])
  );
  // A trip's state is its own row's too (9C, TR1).
  const tripIds = rows
    .filter(({ kind }) => kind === "trip")
    .map(({ sourceId }) => sourceId);
  const tripOf = new Map(
    (tripIds.length === 0
      ? []
      : await tripsOfUser(db, { userId: owner.userId, ids: tripIds }).catch(
          () => []
        )
    ).map((trip) => [trip.id, trip])
  );
  const scheduleOf = new Map(
    schedules.map((schedule) => [schedule.id, schedule])
  );
  // A chain holds its own state, on its own rows (8A, CH1).
  const chains = rows.some(({ kind }) => kind === "chain")
    ? await productionComposition.source
        .effective()
        .then(({ plane }) =>
          chainViewsOf(rows, { now, copy: plane.copy.errands })
        )
        .catch((cause: unknown) => {
          logFailure("chain views", cause);
          return new Map<string, Partial<ErrandView>>();
        })
    : new Map<string, Partial<ErrandView>>();
  const views = rows.map((errand): ErrandView => {
    const base = {
      id: errand.id,
      handle: errand.handle,
      kind: errand.kind,
      label: errand.label,
      createdAt: errand.createdAt.getTime(),
      sourceId: errand.sourceId,
    };
    if (errand.kind === "job") {
      const root = rootOf.get(errand.sourceId);
      const { state, mayKeepGoing } = jobState(errand, root);
      const parts = workers.get(errand.sourceId) ?? [];
      const ownSteps = steps.filter((step) => step.errandId === errand.id);
      const set = sets.find((candidate) => candidate.errandId === errand.id);
      const ended =
        errand.endedAt?.getTime() ??
        (errandHasEnded(state) ? root?.finishedAt?.getTime() : undefined);
      return {
        ...base,
        state,
        mayKeepGoing,
        afterPress:
          errand.plan?.afterPress === true ||
          pressed.has(errand.sourceId) ||
          undefined,
        endedAt: errandHasEnded(state) ? (ended ?? now) : undefined,
        question: root?.question?.prompt,
        progress:
          root && isOpenTask(root.status)
            ? {
                stage:
                  root.status === "judging"
                    ? "checking"
                    : parts.every(({ status }) => status === "queued")
                      ? "queued"
                      : "running",
                since: (root.startedAt ?? root.createdAt).getTime(),
                sourcesRead: parts.reduce(
                  (sum, part) => sum + part.sourcesRead,
                  0
                ),
                partsDone:
                  parts.length > 1
                    ? parts.filter(({ status }) => !isOpenTask(status)).length
                    : undefined,
                partsTotal: parts.length > 1 ? parts.length : undefined,
              }
            : undefined,
        steps:
          ownSteps.length > 1
            ? ownSteps.map((step) => {
                const part = parts.find(({ id }) => id === step.taskId);
                return {
                  place: step.place,
                  label: step.label,
                  state: part ? jobState(errand, part).state : "cancelled",
                };
              })
            : undefined,
        picks: set?.picks,
      };
    }
    if (errand.kind === "watch") {
      const watch = watchOf.get(errand.sourceId);
      const state = watch
        ? watchState(watch.status, errand.pausedAt !== null)
        : (errand.outcome ?? "cancelled");
      return {
        ...base,
        state,
        endedAt: errandHasEnded(state)
          ? (errand.endedAt?.getTime() ?? watch?.updatedAt.getTime() ?? now)
          : undefined,
        lastValue: watch ? lastValueOf(watch.state) : undefined,
      };
    }
    if (errand.kind === "routine" || errand.kind === "reminder") {
      const schedule = scheduleOf.get(errand.sourceId);
      const state = schedule
        ? scheduleState(schedule.status)
        : (errand.outcome ?? "cancelled");
      const run = running.find(({ jobId }) => jobId === errand.sourceId);
      return {
        ...base,
        state: run && state === "scheduled" ? "running" : state,
        runningRun: run?.runId,
        nextAt: schedule?.nextRunAt?.getTime(),
        endedAt: errandHasEnded(state)
          ? (errand.endedAt?.getTime() ?? schedule?.updatedAt.getTime() ?? now)
          : undefined,
      };
    }
    if (errand.kind === "chain") {
      const chain = chains.get(errand.id);
      const state: ErrandState =
        chain?.state ?? errand.outcome ?? (errand.endedAt ? "done" : "running");
      return {
        ...base,
        ...chain,
        state,
        endedAt: errandHasEnded(state)
          ? (chain?.endedAt ?? errand.endedAt?.getTime() ?? now)
          : undefined,
      };
    }
    if (errand.kind === "automation") {
      return automationErrandView({
        base,
        errand,
        automation: automationOf.get(errand.sourceId),
        now,
      });
    }
    if (errand.kind === "trip") {
      return tripErrandView({
        base,
        errand,
        trip: tripOf.get(errand.sourceId),
        now,
      });
    }
    // A loose end holds its own state.
    const state: ErrandState = errand.endedAt
      ? (errand.outcome ?? "done")
      : errand.pausedAt
        ? "paused"
        : errand.waitingOn === "them"
          ? "waiting"
          : "running";
    return {
      ...base,
      state,
      endedAt: errand.endedAt?.getTime(),
      dueOn: errand.dueOn ?? undefined,
      dueSaid: errand.dueSaid ?? undefined,
      owedTo: errand.owedTo ?? undefined,
    };
  });
  await settleEnded(rows, views, now);
  return views;
}

/**
 * What the rows say has ended is written on its errand once, so it keeps its place in the last 48
 * hours and its plan goes, their words, unless an offer to pick it up again stands.
 */
async function settleEnded(
  rows: readonly ErrandRow[],
  views: readonly ErrandView[],
  now: number
) {
  await Promise.all(
    views.map(async (view) => {
      const row = rows.find(({ id }) => id === view.id);
      if (row?.endedAt !== null || !errandHasEnded(view.state)) return;
      const outcome =
        view.state === "done"
          ? "done"
          : view.state === "failed"
            ? "failed"
            : "cancelled";
      await markErrandEnded(db, {
        errandId: row.id,
        outcome,
        keepPlan: view.mayKeepGoing === true,
        now: view.endedAt ?? now,
      }).catch((cause: unknown) => {
        logFailure("errand ended", cause);
      });
    })
  );
}
