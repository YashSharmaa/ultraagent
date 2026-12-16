/**
 * What a person sees while work runs. On a channel that changes a message in place, each job has one
 * card that says where it is, kept up to date from the rows (decisions LM5 and LM6): the stage, the
 * time so far, what has been read and found, the next step, a question when there is one, and how
 * it ended, with [Stop] and [What's left?] under it. Elsewhere, after a silence, one line that says
 * which job, how long and how far along, as before. Either way it is off the critical path: a timer
 * on this process for most of it, and the sweep for whatever a dead process left, and it costs no
 * model.
 */
import { shortJob } from "@config/settings";
import { productionComposition } from "@compose/production";
import { channelIdSchema } from "@core/control-plane/types";
import { cadenceFor } from "@core/errands/cadence";
import {
  foundSoFarLine,
  jobCard,
  pricesSoFarLine,
  siteOfAddress,
} from "@core/living/job";
import type { JobCardCopy, JobView } from "@core/living/job";
import { leftKey, stopKey } from "@core/living/keys";
import { silenceLine } from "@core/orchestration/words";
import type { OpenTaskLine } from "@core/orchestration/words";
import { isOpenTask } from "@core/orchestration/task";
import { isSecondLookOrigin } from "@core/orchestration/second-look";
import type {
  ButtonRows,
  ConversationCapabilities,
  ConversationRef,
} from "@core/ports/channel";
import { fillName } from "@core/turn/entry";
import { db } from "@db";
import {
  jobProgress,
  noteLivingStage,
  outboundByKey,
  readLiving,
} from "@db/services/living";
import type { LivingRow } from "@db/services/living";
import { lastMoveInConversation } from "@db/services/board";
import { readConversationForProactive } from "@db/services/proactive";
import { errandOfSource } from "@db/services/errands";
import {
  claimStatusLine,
  lastStatusLineIn,
  readTask,
  workersOfTask,
} from "@db/services/tasks";
import type { TaskRow } from "@db/services/tasks";
import { sendOwed } from "../messaging/delivery";
import { oneReplyIn } from "../messaging/one-reply";
import { reachPerson } from "../messaging/proactive";
import { restartOfferOf } from "../errands/offers";
import { editsInPlace, showLiving } from "../messaging/living";
import type { LivingResult } from "../messaging/living";
import { logFailure, traceMetric, withTrace } from "../messaging/trace";
import { markTopicDone } from "../topics/route";
import { pressMade } from "./press-made";

export const silenceMs = 60_000;
/** A second line is worth less than the first, and a third is as far as this goes. */
const laterSilenceMs = 150_000;
export const mostStatusLines = 3;
/**
 * A job done sooner than this needs no card: its first line and its result say it all, and a card
 * that settles a few seconds after it went is only one more bubble. In the settings file, where the
 * browser's screen takes the same rule (FRS2).
 */
const cardAfterMs: number = shortJob.cardAfterMs;
/**
 * A browser job whose own screen will show in the chat (SW4) waits this long for it before a text
 * card starts: the screen is that job's card, and a text card sent a second before its first frame
 * was a second card (wave 6 integration, WZ13). Inside 90 s, so nothing is silent past rule 6.
 */
const cardBesideScreenMs = 40_000;
/** How often this process brings a running job's card up to date from its rows. */
const cardTickMs = 5000;

type Plane = Awaited<
  ReturnType<typeof productionComposition.source.effective>
>["plane"];

/**
 * What the work has found so far, as code kept it: its options as the card counts them, else the
 * price each store's own page showed (SXSY3-7). Nothing where there is none.
 */
function foundOf(
  progress: Awaited<ReturnType<typeof jobProgress>>,
  copy: JobCardCopy
) {
  return (
    foundSoFarLine(progress.optionsText, copy) ??
    pricesSoFarLine(progress.pricesSeen, copy)
  );
}

/** One open task as a line reads it, with what its parts have read and found between them. */
async function taskLine(task: TaskRow, plane: Plane): Promise<OpenTaskLine> {
  const [workers, progress] = await Promise.all([
    workersOfTask(db, task.id),
    jobProgress(db, task.rootId).catch(() => undefined),
  ]);
  return {
    id: task.id,
    label: task.label,
    status: task.status,
    createdAt: task.createdAt.getTime(),
    sourcesRead: workers.reduce(
      (total, worker) => total + worker.sourcesRead,
      0
    ),
    question: task.question?.prompt,
    found:
      progress === undefined ? undefined : foundOf(progress, cardCopy(plane)),
  };
}

interface JobWhere {
  readonly conversation: ConversationRef;
  readonly capabilities: ConversationCapabilities | undefined;
}

/** Where a job's conversation is, and what that channel can do there. */
async function whereOf(task: TaskRow): Promise<JobWhere | undefined> {
  const row = await readConversationForProactive(db, task.conversationId);
  const channel = channelIdSchema.safeParse(row?.channel);
  if (!row || !channel.success) return undefined;
  const conversation: ConversationRef = {
    channel: channel.data,
    conversationId: row.providerConversationId,
    deliveryHint: row.deliveryHint ?? undefined,
  };
  const capabilities = await productionComposition
    .stackFor(task.market)
    .channel.capabilities(conversation, {
      market: task.market,
      signal: AbortSignal.timeout(5000),
      correlationHash: task.subjectHash,
    })
    .catch(() => undefined);
  return { conversation, capabilities };
}

function cardsHere(where: JobWhere | undefined) {
  return where?.capabilities !== undefined && editsInPlace(where.capabilities);
}

function cardCopy(plane: Plane): JobCardCopy {
  return plane.copy.tasks;
}

/** What a job's card is drawn from: its rows, its living row's stage, and what code kept. */
export async function jobViewOf(
  root: TaskRow,
  plane: Plane,
  living?: LivingRow
): Promise<JobView> {
  const [workers, progress, errand] = await Promise.all([
    workersOfTask(db, root.id),
    jobProgress(db, root.id),
    errandOfSource(db, { kind: "job", sourceId: root.id }).catch(
      () => undefined
    ),
  ]);
  // A part that is asking, or the job itself: it waits on them either way.
  const asking = workers.find(
    (worker) => worker.status === "waiting_approval" && worker.question !== null
  );
  const parted = workers.some((worker) => worker.parentId !== null);
  const sourcesRead = workers.reduce(
    (total, worker) => total + worker.sourcesRead,
    0
  );
  const open = isOpenTask(root.status);
  return {
    label: root.label,
    kind: root.kind,
    status: open && asking !== undefined ? "waiting_approval" : root.status,
    stopReason: root.stopReason ?? undefined,
    createdAt: root.createdAt.getTime(),
    finishedAt: root.finishedAt?.getTime(),
    // A job they paused says so on its card, not that it waits its turn (decision ER5).
    stage:
      open && errand?.pausedAt
        ? plane.copy.errands.pausedStage
        : (living?.stage ?? undefined),
    on: siteOfAddress(progress.reachedUrl),
    pagesRead: Math.max(progress.pagesRead, sourcesRead),
    parts: parted
      ? {
          done: workers.filter((worker) => !isOpenTask(worker.status)).length,
          total: workers.length,
        }
      : undefined,
    found: foundOf(progress, cardCopy(plane)),
    question: asking?.question?.prompt,
  };
}

/** [Stop] and [What's left?], where a tap comes back to us. */
function jobControls(
  plane: Plane,
  rootId: string,
  capabilities: ConversationCapabilities
): ButtonRows | undefined {
  if (capabilities.buttons.callback === "none") return undefined;
  const copy = plane.copy.tasks;
  return [
    [
      { kind: "callback", label: copy.buttonStop, value: stopKey(rootId) },
      { kind: "callback", label: copy.buttonLeft, value: leftKey(rootId) },
    ],
  ];
}

/**
 * Brings a job's card up to date from its rows: sends it once the job has run long enough to need
 * one (or when `mayStart` says so), changes it in place after, and settles it when the job ends.
 */
export async function refreshJobCard(
  rootId: string,
  options: { readonly now?: number; readonly mayStart?: boolean } = {}
): Promise<LivingResult> {
  const root = await readTask(db, rootId);
  if (!root || root.id !== root.rootId) return "refused";
  // A second look is work they never saw, and has no card (SLK11).
  if (isSecondLookOrigin(root.originTurnKey)) return "refused";
  const where = await whereOf(root);
  const capabilities = where?.capabilities;
  if (!where || capabilities === undefined || !cardsHere(where)) {
    return "refused";
  }
  const { plane } = await productionComposition.source.effective();
  const now = options.now ?? Date.now();
  const callbacks = capabilities.buttons.callback !== "none";
  const screenComing =
    (root.kind === "browser" || root.kind === "flight") &&
    plane.markets[root.market]?.features.liveScreen === true &&
    capabilities.editMedia === "native";
  const startAfter = screenComing ? cardBesideScreenMs : cardAfterMs;
  const result = await showLiving({
    target: {
      conversationId: root.conversationId,
      conversation: where.conversation,
      market: root.market,
      subjectHash: root.subjectHash,
      kind: "job",
      subjectId: root.id,
    },
    capabilities,
    mayStart: options.mayStart ?? now - root.createdAt.getTime() >= startAfter,
    threadTo: root.originMessageId ?? undefined,
    now,
    async render(row) {
      const fresh = (await readTask(db, rootId)) ?? root;
      const view = await jobViewOf(fresh, plane, row);
      const card = jobCard(view, Date.now(), cardCopy(plane), {
        buttons: callbacks,
      });
      return {
        text: fillName(plane, card.text),
        content: fillName(plane, card.content),
        buttons: card.controls
          ? jobControls(plane, rootId, capabilities)
          : undefined,
        settled: card.settled,
        movedText: plane.copy.tasks.cardMoved.replaceAll(
          "{{label}}",
          fresh.label
        ),
      };
    },
  });
  if (result !== "busy") return result;
  // Settled, or quieted because the browser's own screen is this job's card (SW4): nothing more
  // shows here, and whoever follows it stops.
  const row = await jobCardOf(root);
  return row !== undefined && row.status !== "live" ? "refused" : result;
}

/**
 * A step the work named, in code's own words ("Looking on cradleworks.example."), shown on its card
 * where the card changes in place (LM5). "card" when it went there, and no line is owed. "repeat"
 * when the line would only say again what its first line said ("Opening cradleworks.example now." after
 * "On it: opening cradleworks.example to take..."). "say" when it goes as a line of its own, as before.
 */
export async function placeJobStep(
  taskId: string,
  line: string
): Promise<"card" | "repeat" | "held" | "say"> {
  const task = await readTask(db, taskId);
  if (task?.finishedAt !== null) return "say";
  const root = task.rootId === task.id ? task : await readTask(db, task.rootId);
  if (!root) return "say";
  const where = await whereOf(root);
  if (cardsHere(where)) {
    await noteLivingStage(db, {
      conversationId: root.conversationId,
      channel: root.channel,
      kind: "job",
      subjectId: root.id,
      stage: line,
      now: Date.now(),
    });
    await refreshJobCard(root.id).catch((cause: unknown) => {
      logFailure("job card", cause);
    });
    return "card";
  }
  // Where one reply holds, a step of the work is no message of its own (ONR6).
  if (oneReplyIn(root.market)) return "held";
  if (await repeatsFirstLine(root, line)) return "repeat";
  // A step line is progress, and one errand has one new message every 5 minutes at most (BD2): the
  // job's first line, or its last step line, went less than that ago, so this one goes nowhere. It
  // is how "Opening <site> now." stopped following "On it: opening <site>…" (wave 5's leftover 10).
  // A person has one every 2 minutes from all their errands together: another job's line, picture
  // or card that went less than that ago holds this one too (XB1).
  const now = Date.now();
  const [lastLine, lastMove] = await Promise.all([
    lastStatusLineIn(db, root.conversationId),
    lastMoveInConversation(db, root.conversationId),
  ]);
  const lastForPerson = Math.max(
    lastLine?.getTime() ?? 0,
    lastMove?.getTime() ?? 0
  );
  const cadence = cadenceFor({
    kind: "progress",
    now,
    errandStartedAt: root.createdAt.getTime(),
    lastForErrandAt: Math.max(
      root.createdAt.getTime(),
      root.lastStatusAt?.getTime() ?? 0
    ),
    lastForPersonAt: lastForPerson === 0 ? undefined : lastForPerson,
  });
  return cadence.go ? "say" : "held";
}

/** "Opening cradleworks.example now." when the job's own first line named that site already. */
async function repeatsFirstLine(root: TaskRow, line: string) {
  const opening = /^Opening (?<site>\S+) now\.$/u.exec(line.trim())?.groups
    ?.site;
  if (opening === undefined || root.originTurnKey === null) return false;
  const first = await outboundByKey(db, {
    conversationId: root.conversationId,
    key: `${root.originTurnKey}:reply:task-${root.id}`,
  });
  return first?.body.toLowerCase().includes(opening.toLowerCase()) === true;
}

/** One concrete line, once, on any replica. Nothing happens if there is nothing to say. */
export async function saySilence(task: TaskRow, now = Date.now()) {
  // A second look says no "still on it": nobody asked for it (SLK11).
  if (isSecondLookOrigin(task.originTurnKey)) return false;
  const where = await whereOf(task);
  // Where the card changes in place, it is the card that moves, and no line goes.
  if (cardsHere(where)) {
    await refreshJobCard(task.id, { now });
    return true;
  }
  const claimed = await claimStatusLine(db, {
    taskId: task.id,
    before: new Date(now - silenceMs + 1000),
    now,
  });
  if (!claimed || !where) return false;
  const { plane } = await productionComposition.source.effective();
  const text = fillName(
    plane,
    silenceLine(await taskLine(task, plane), now, plane.copy.tasks)
  );
  traceMetric(
    "job.silence_seconds",
    Math.round((now - task.createdAt.getTime()) / 1000),
    {
      market: task.market,
      kind: task.kind,
    }
  );
  await sendOwed({
    conversationId: task.conversationId,
    conversation: where.conversation,
    market: task.market,
    subjectHash: task.subjectHash,
    key: `task:${task.id}:status:${String(task.statusLines + 1)}`,
    body: text,
    bubbles: [text],
    threadTo: task.originMessageId ?? undefined,
  });
  return true;
}

/** The old way, where nothing changes in place: a line after a silence, three at most. */
async function silenceTick(rootId: string) {
  const task = await readTask(db, rootId);
  if (
    task?.finishedAt !== null ||
    task.status === "waiting_approval" ||
    task.statusLines >= mostStatusLines
  ) {
    return;
  }
  const waited = Date.now() - task.createdAt.getTime();
  if (waited < silenceMs) {
    // Never longer than the silence itself: a row stamped ahead of this clock would otherwise
    // ask for a wait past what a timer holds, which Node fires at once, again and again.
    silenceLaterFor(rootId, Math.min(silenceMs, silenceMs - waited));
    return;
  }
  await withTrace({ traceId: task.traceId }, () => saySilence(task));
  silenceLaterFor(rootId, laterSilenceMs);
}

/** A running job's card, on this process, until it has settled. */
async function cardTick(rootId: string, settling: boolean) {
  const task = await readTask(db, rootId);
  if (!task) return;
  const result = await withTrace({ traceId: task.traceId }, () =>
    refreshJobCard(rootId)
  );
  if (result === "refused") return;
  // Open, or ended and not yet settled on the screen: come back.
  if (task.finishedAt === null) {
    scheduleTick(rootId, cardTickMs, false);
  } else if (!settling || result === "busy" || result === "waiting") {
    scheduleTick(rootId, cardTickMs, true);
  }
}

function scheduleTick(rootId: string, afterMs: number, settling: boolean) {
  const timer = setTimeout(() => {
    void cardTick(rootId, settling).catch((cause: unknown) => {
      logFailure("job card", cause);
    });
  }, afterMs);
  timer.unref();
}

/**
 * A timer on this process, which the sweep stands behind. Nothing waits on it. Where the channel
 * changes a message in place, it keeps the job's card up to date; elsewhere it says a line after a
 * silence. A card that settled while nobody was looking is settled by whatever ends the job.
 */
export function silenceLaterFor(rootId: string, afterMs = cardAfterMs) {
  const timer = setTimeout(() => {
    void (async () => {
      const task = await readTask(db, rootId);
      if (!task) return;
      const where = await whereOf(task);
      if (cardsHere(where)) {
        await cardTick(rootId, false);
        return;
      }
      await silenceTick(rootId);
    })().catch((cause: unknown) => {
      logFailure("task status", cause);
    });
  }, afterMs);
  timer.unref();
}

/**
 * The job has ended, or one of its parts has: its card shows so, on any replica. A card is never
 * where an ending is said: the result, a failure or the one line about a question nobody answered
 * goes as a new message, which notifies (GAP-74).
 */
export function settleJobCardSoon(
  task: Pick<TaskRow, "rootId" | "traceId" | "stopReason">
) {
  // Its topic, where it has one, says it is done (BD5).
  void readTask(db, task.rootId)
    .then(async (root) => {
      if (root?.finishedAt === null || root === undefined) return false;
      await markTopicDone({
        conversationId: root.conversationId,
        rootId: root.id,
        label: root.label,
      });
      return true;
    })
    .catch((cause: unknown) => {
      logFailure("topic done", cause);
    });
  void (async () => {
    // A question nobody answered ends the job, and they hear that once, as a new message (V-12).
    if (task.stopReason === "no_answer") {
      await withTrace({ traceId: task.traceId }, () =>
        tellQuestionWentUnanswered(task.rootId)
      );
    }
    /* oxlint-disable eslint/no-await-in-loop -- Each try waits for whoever held the card. */
    for (const waitMs of [0, 1500, 4000]) {
      if (waitMs > 0) {
        await new Promise((resolve) => {
          setTimeout(resolve, waitMs).unref();
        });
      }
      const result = await withTrace({ traceId: task.traceId }, () =>
        refreshJobCard(task.rootId, { mayStart: false })
      );
      if (result !== "busy" && result !== "waiting") return;
    }
    /* oxlint-enable eslint/no-await-in-loop */
  })().catch((cause: unknown) => {
    logFailure("job card", cause);
  });
}

/**
 * One line, once, when a job ends because the question it asked had no answer for a day (GAP-11,
 * V-12): which job, why, and an offer to start it again, which a yes takes up. After a press that
 * commits them, no offer of any kind: one nothing confirmed may have gone through, one the site
 * confirmed did, and a redo could order twice (decisions TF2, TF13, TF17).
 */
async function tellQuestionWentUnanswered(rootId: string) {
  const root = await readTask(db, rootId);
  if (!root) return;
  const { plane } = await productionComposition.source.effective();
  // A record that cannot be read counts as such a press: nothing restarts on a guess.
  const pressed = await workersOfTask(db, root.id)
    .then(pressMade)
    .catch(() => true);
  const text = fillName(
    plane,
    (pressed
      ? plane.copy.tasks.questionExpiredAfterPress
      : plane.copy.tasks.questionExpired
    ).replaceAll("{{label}}", root.label)
  );
  // A day on, nobody is waiting on this, so it keeps to quiet hours like any report of a job. Its
  // offer to start again is a row, so a yes, its button or "keep going" does that (ER8).
  await reachPerson({
    kind: "report",
    conversationId: root.conversationId,
    key: `task:${root.id}:expired`,
    text,
    askedForThisTime: false,
    requestedAt: root.createdAt.getTime(),
    offerDraft: await restartOfferOf({
      rootId: root.id,
      line: text,
      afterPress: pressed ? true : undefined,
    }).catch(() => undefined),
  });
}

/** The card's own record, for whoever reads what it showed last. */
export async function jobCardOf(root: TaskRow) {
  return readLiving(db, {
    conversationId: root.conversationId,
    kind: "job",
    subjectId: root.id,
  });
}
