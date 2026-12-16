/**
 * The server's side of a live handoff (decisions BW11 and BW12), outside the phone's socket: the
 * link sent when the worker's `hand_to_person` question opens, every ending (from the phone, from
 * a chat word, or from a timer) settled once and answered back to the waiting worker, the fixed
 * chat lines, and the minute sweep of the timers. The token is minted and sent here and goes
 * nowhere else: not to the tool, not to the model, not to a log. Every line is config copy.
 */
import { promptsFor } from "@agent/lib/registry/call";
import { answerWords, leftoverAnswer } from "@agent/lib/registry/eve-words";
import { turnPrompts } from "@agent/lib/registry/turn";
import type { Interaction } from "eve/events";
import type { ScheduleToFn } from "eve/schedules";
import { z } from "zod";
import { productionComposition } from "@compose/production";
import { APPROVE_OPTION_ID, DENY_OPTION_ID } from "eve/events";
import { domainKeySchema, hostOfAddress, siteOf } from "@core/browser/domains";
import {
  chatEvent,
  chatWordOf,
  dueAt,
  extendedEnd,
  handoffSummary,
  handoffTimers,
  handoffWithdrawn,
  handoffWordInput,
  handoffWordCacheKey,
  handoffWordQuestions,
  readHandoffWord,
  settledStateOf,
  timersFor,
} from "@core/browser/handoff";
import type { HandoffEvent, HandoffOutcome } from "@core/browser/handoff";
import { framedFromRecord } from "@core/control-plane/registry/framed";
import { channelIdSchema } from "@core/control-plane/types";
import type { InboundMessage } from "@core/ports/channel";
import { handoffReasons } from "@core/ports/browser-live";
import type { HandoffReason } from "@core/ports/browser-live";
import {
  choiceId,
  choiceLabel,
  choiceNote,
  handoffChoiceWords,
  handoffChoicesFor,
  readChoiceId,
} from "@core/browser/handoff-choices";
import { answerKey } from "@core/living/keys";
import { db } from "@db";
import {
  adoptLiveWatch,
  browserOwnerOf,
  extendLiveHandoff,
  liveSaid,
  markLiveSaid,
  mintLiveHandoff,
  openLiveHandoffOfTask,
  openLiveHandoffOfUser,
  openLiveHandoffs,
  relinkLiveHandoff,
  returnLiveWatch,
  settleLiveHandoff,
  watchInteractionOf,
  watchTokenOf,
} from "@db/services/live-handoffs";
import type { LiveHandoffRow } from "@db/services/live-handoffs";
import {
  forgetTaskBrowserSession,
  setBrowserHolder,
} from "@db/services/browsers";
import { findChannelIdentity } from "@db/services/messaging";
import { readConversationForProactive } from "@db/services/proactive";
import { moveTask, readTask } from "@db/services/tasks";
import { publicOrigin } from "@shared/environment/origin";
import { accessScopeForUser } from "@shared/identity/access-scope";
import { sendOwed } from "../messaging/delivery";
import { subjectHash } from "../messaging/subject";
import {
  auditLater,
  currentTrace,
  logFailure,
  traceMetric,
  traceSpan,
} from "../messaging/trace";
import { answerWorker, sendHandoffToWorker } from "../orchestration/control";
import type { TaskWorkerIdentity } from "../orchestration/identity";
import { pageOfBrowser, watchSessionMs, watchWithdrawnCode } from "./watch";

/** What a worker has to finish in once a handoff ends, as for any other answer. */
const resumedForMs = 10 * 60 * 1000;

const askedSchema = z.object({
  session_id: z.string().min(1),
  site: z.string().max(300),
  reason: z.enum(handoffReasons),
});

/** Why a takeover question opened no link, as a code: never its input. */
function skipped(code: string) {
  console.warn(`[live] offer skipped: ${code}`);
  return true;
}

/** The tool whose question this is. Its question opens a link, never words with options. */
const handToPersonTool = "hand_to_person";

async function liveCopy() {
  const { plane } = await productionComposition.source.effective();
  return { plane, copy: plane.copy.liveView };
}

async function conversationOf(conversationId: string) {
  const row = await readConversationForProactive(db, conversationId);
  const channel = channelIdSchema.safeParse(row?.channel);
  if (!row || !channel.success) return undefined;
  return {
    row,
    ref: {
      channel: channel.data,
      conversationId: row.providerConversationId,
      deliveryHint: row.deliveryHint ?? undefined,
    },
  };
}

/** One fixed line to the person's chat, once per key. */
async function sayLine(
  handoff: Pick<LiveHandoffRow, "conversationId" | "market" | "taskId" | "id">,
  key: string,
  text: string
) {
  const found = await conversationOf(handoff.conversationId);
  const task = await readTask(db, handoff.taskId);
  if (!found || !task) return;
  await sendOwed({
    conversationId: handoff.conversationId,
    conversation: found.ref,
    market: handoff.market,
    subjectHash: task.subjectHash,
    key: `live:${handoff.id}:${key}`,
    body: text,
    bubbles: [text],
  });
}

/**
 * The link, in its button, to the person's chat. Only server code ever holds the token, and the
 * link goes only on an address a phone can open (`publicOrigin`, decisions LK1 and LK6): the
 * caller makes no token without one.
 */
async function sendLink(
  handoff: Pick<LiveHandoffRow, "conversationId" | "market" | "id">,
  input: {
    readonly origin: string;
    readonly token: string;
    readonly site: string;
    readonly subjectHash: string;
    readonly key: string;
  }
) {
  const found = await conversationOf(handoff.conversationId);
  if (!found) return false;
  const { copy } = await liveCopy();
  const text = copy.offer.replaceAll("{{site}}", input.site);
  const url = `${input.origin}/live/${input.token}`;
  const sent = await sendOwed({
    conversationId: handoff.conversationId,
    conversation: found.ref,
    market: handoff.market,
    subjectHash: input.subjectHash,
    key: `live:${handoff.id}:${input.key}`,
    body: text,
    bubbles: [],
    handoff: {
      purpose: "browser",
      url,
      words: { prompt: text, button: copy.button },
    },
  });
  return sent === "landed";
}

/**
 * The worker's hand-over, on the watch the task has open (decision SW3): the same row and the same
 * screen take it, so someone watching sees it start taking their input, and a take-over they began
 * becomes one the worker waits on. The task waits on a `takeover` as for any hand-over. Unless they
 * had already taken it over, the line goes too, with the watch's own link, since a screen left
 * open in the background is easy to miss.
 */
async function adoptWatch(
  row: LiveHandoffRow,
  worker: TaskWorkerIdentity,
  open: Interaction,
  input: {
    readonly task: NonNullable<Awaited<ReturnType<typeof readTask>>>;
    readonly reason: (typeof handoffReasons)[number];
    readonly site: string;
    readonly startedAt: number;
  }
) {
  const { task, startedAt } = input;
  const named = siteOf(input.site.toLowerCase());
  const site = domainKeySchema.safeParse(named).success ? named : "the site";
  const moved = await moveTask(db, {
    taskId: task.id,
    to: "waiting_approval",
    now: startedAt,
    question: {
      interactionId: open.interactionId,
      kind: "takeover",
      prompt: site,
      tool: handToPersonTool,
    },
  });
  if (!moved) return skipped("move");
  const { plane } = await liveCopy();
  const market = plane.markets[task.market];
  const timers = market ? timersFor(market) : handoffTimers;
  const adopted = await adoptLiveWatch(db, {
    id: row.id,
    interactionId: open.interactionId,
    reason: input.reason,
    now: startedAt,
    sessionMs: timers.sessionMs,
  });
  if (!adopted) return skipped("adopt");
  const origin = publicOrigin();
  if (row.takenAt === null && origin !== undefined) {
    await sendLink(
      { id: row.id, conversationId: task.conversationId, market: task.market },
      {
        origin,
        token: await watchTokenOf(row.id),
        site,
        subjectHash: task.subjectHash,
        key: `offer:${open.interactionId}`,
      }
    );
  }
  auditLater({
    type: "browser.human_handoff",
    actor: { kind: "agent" },
    subject: task.subjectHash,
    target: { kind: "browser_session", id: row.browserSessionId },
    market: task.market,
    channel: row.channel,
    reasonCode: input.reason,
    decision: "offered",
    traceId: worker.traceId,
  });
  traceSpan("live.offer", {
    startedAt,
    outcome: "ok",
    attributes: { market: task.market, channel: row.channel },
    trace: { traceId: worker.traceId },
  });
  return true;
}

/**
 * The worker's `hand_to_person` question opened: the task waits on a `takeover`, a link is minted
 * for the person whose browser it is, and it goes to their chat. Says whether this was one.
 */
export async function offerLiveHandoff(
  worker: TaskWorkerIdentity,
  open: Interaction
): Promise<boolean> {
  if (
    open.call?.name !== handToPersonTool ||
    open.request.kind !== "approval"
  ) {
    return false;
  }
  const startedAt = Date.now();
  // No address a phone can open: no link, and no token for one (LK6). `hand_to_person` refuses
  // before its question opens, so this is the second stop and nothing is held for them.
  const origin = publicOrigin();
  if (origin === undefined) return skipped("no_public_origin");
  const asked = askedSchema.safeParse(open.call.input);
  const task = await readTask(db, worker.taskId);
  if (!asked.success || task?.status !== "running") {
    return skipped(asked.success ? "task_not_running" : "input");
  }
  const already = await openLiveHandoffOfTask(db, task.id);
  if (already?.interactionId === open.interactionId) return true;
  // A watch the task has open takes the hand-over on the same screen (decision SW3).
  if (
    already?.kind === "watch" &&
    already.browserSessionId === asked.data.session_id
  ) {
    return adoptWatch(already, worker, open, {
      task,
      reason: asked.data.reason,
      site: asked.data.site,
      startedAt,
    });
  }
  const owner = await browserOwnerOf(db, asked.data.session_id);
  // The browser is the task's person's: its workspace is theirs, as the worker's scope makes it.
  if (
    owner?.workspaceId !==
    accessScopeForUser(`better-auth:${task.userId}`).workspaceId
  ) {
    return skipped("owner");
  }
  const named = siteOf(asked.data.site.toLowerCase());
  const site = domainKeySchema.safeParse(named).success ? named : "the site";
  // Before any link, they pick how the wall gets done (F34): nothing is minted until the live view.
  const choices = handoffChoicesFor(
    asked.data.reason,
    await hasSavedLogin(task.userId, site)
  );
  const words = handoffChoiceWords((await liveCopy()).copy);
  const moved = await moveTask(db, {
    taskId: task.id,
    to: "waiting_approval",
    now: startedAt,
    question: {
      interactionId: open.interactionId,
      kind: "takeover",
      prompt: site,
      tool: handToPersonTool,
      options:
        choices.length === 0
          ? undefined
          : choices.map((choice) => ({
              id: choiceId(choice, asked.data.reason, asked.data.session_id),
              label: choiceLabel(choice, asked.data.reason, words),
            })),
    },
  });
  if (!moved) return skipped("move");
  if (choices.length > 0) {
    await askHowToHandOver(moved, open.interactionId, site);
    return true;
  }
  return mintAndOffer(moved, {
    worker,
    interactionId: open.interactionId,
    sessionId: asked.data.session_id,
    reason: asked.data.reason,
    site,
    workspaceId: owner.workspaceId,
    startedAt,
  });
}

/** Whether their vault holds a login it names by this site, for "Use my saved login" (F34). */
async function hasSavedLogin(userId: string, site: string) {
  if (site === "the site") return false;
  try {
    // Loaded only when a login wall asks, so the vault's tables stay out of every other path here.
    const { listVaultItems } = await import("@db/services/vault");
    const items = await listVaultItems(
      accessScopeForUser(`better-auth:${userId}`)
    );
    return items.some(
      ({ kind, label, account }) =>
        kind === "login" &&
        `${label} ${account}`.toLowerCase().includes(site.toLowerCase())
    );
  } catch {
    return false;
  }
}

/** The question before the link, with a button for each choice, keyed to this job (F34, LM9). */
async function askHowToHandOver(
  task: NonNullable<Awaited<ReturnType<typeof readTask>>>,
  interactionId: string,
  site: string
) {
  const found = await conversationOf(task.conversationId);
  if (!found) return;
  const options = task.question?.options ?? [];
  const prompt = handoffChoiceWords((await liveCopy()).copy).ask.replaceAll(
    "{{site}}",
    site
  );
  await sendOwed({
    conversationId: task.conversationId,
    conversation: found.ref,
    market: task.market,
    subjectHash: task.subjectHash,
    key: `task:${task.id}:ask:${interactionId}`,
    body: [prompt, ...options.map(({ label }) => label)].join("\n"),
    bubbles: [prompt],
    options: options.map((option, index) => ({
      id: answerKey(task.id, interactionId, index),
      label: option.label,
    })),
  });
}

/**
 * Their pick before the link (F34): the live view mints and sends the link as before; anything
 * else gives the browser back to the agent, says its line, and refuses the hand-over with a fixed
 * note, so the worker goes on as they chose. Says whether this was the pick for an open question.
 */
export async function chooseLiveHandoff(
  to: ScheduleToFn,
  task: NonNullable<Awaited<ReturnType<typeof readTask>>>,
  optionId: string,
  idempotencyKey: string
): Promise<boolean> {
  const question = task.question;
  const picked = readChoiceId(optionId);
  if (
    task.status !== "waiting_approval" ||
    question?.kind !== "takeover" ||
    question.interactionId === undefined ||
    picked === undefined ||
    !(question.options ?? []).some(({ id }) => id === optionId)
  ) {
    return false;
  }
  const interactionId = question.interactionId;
  // Picked once: a link already out for it is the answer, and a second tap changes nothing.
  const already = await openLiveHandoffOfTask(db, task.id);
  if (already?.interactionId === interactionId) return false;
  const site = question.prompt;
  if (picked.choice === "live") {
    const owner = await browserOwnerOf(db, picked.sessionId);
    if (!owner) return false;
    return mintAndOffer(task, {
      worker: { traceId: task.traceId },
      interactionId,
      sessionId: picked.sessionId,
      reason: picked.reason,
      site,
      workspaceId: owner.workspaceId,
      startedAt: Date.now(),
    });
  }
  // Not the live view: the browser the gate gave them is the agent's again, at once.
  await productionComposition
    .stackFor(task.market)
    .browser.control(picked.sessionId, "agent", {
      market: task.market,
      signal: AbortSignal.timeout(5000),
      correlationHash: task.subjectHash,
    })
    .catch((cause: unknown) => {
      logFailure("live choice control", cause);
    });
  await setBrowserHolder(picked.sessionId, "agent");
  if (picked.choice === "site" && site !== "the site") {
    await sayLine(
      {
        id: `choice-${interactionId}`,
        conversationId: task.conversationId,
        market: task.market,
        taskId: task.id,
      },
      "site",
      handoffChoiceWords((await liveCopy()).copy)
        .siteLink.replaceAll("{{site}}", site)
        .replaceAll("{{url}}", `https://${site}/`)
    );
  }
  const now = Date.now();
  const moved = await moveTask(db, {
    taskId: task.id,
    to: "running",
    now,
    question: null,
    deadlineAt: new Date(now + resumedForMs),
  });
  if (!moved) return false;
  // The worker's own view, pinned by its task, or the deployed seeds where the registry cannot be
  // read (PRG47, PRG87): the note is a seed's (registry batch 7b, PRG235), its site our record's
  // words as the task's question kept them, read here (PRG251).
  const note = choiceNote(
    await promptsFor({ market: task.market, taskId: task.id }),
    picked.choice,
    framedFromRecord(site)
  );
  await answerWorker(
    to,
    moved,
    {
      interactionId,
      optionId: DENY_OPTION_ID,
      words: note === undefined ? undefined : answerWords(note),
    },
    idempotencyKey
  );
  auditLater({
    type: "browser.human_handoff",
    actor: { kind: "user" },
    subject: task.subjectHash,
    target: { kind: "browser_session", id: picked.sessionId },
    market: task.market,
    channel: task.channel,
    reasonCode: picked.reason,
    decision: `chose_${picked.choice}`,
    traceId: task.traceId,
  });
  return true;
}

/** The link minted for the person whose browser it is, and sent to their chat (BW11). */
async function mintAndOffer(
  task: NonNullable<Awaited<ReturnType<typeof readTask>>>,
  input: {
    readonly worker: Pick<TaskWorkerIdentity, "traceId">;
    readonly interactionId: string;
    readonly sessionId: string;
    readonly reason: HandoffReason;
    readonly site: string;
    readonly workspaceId: string;
    readonly startedAt: number;
  }
): Promise<boolean> {
  const { worker, startedAt, site } = input;
  const origin = publicOrigin();
  if (origin === undefined) return skipped("no_public_origin");
  const found = await conversationOf(task.conversationId);
  if (!found) return skipped("conversation");
  const { plane } = await liveCopy();
  const market = plane.markets[task.market];
  const timers = market ? timersFor(market) : handoffTimers;
  const { id, token } = await mintLiveHandoff(db, {
    userId: task.userId,
    workspaceId: input.workspaceId,
    browserSessionId: input.sessionId,
    taskId: task.id,
    interactionId: input.interactionId,
    conversationId: task.conversationId,
    channel: found.ref.channel,
    market: task.market,
    reason: input.reason,
    now: startedAt,
    linkMs: timers.linkMs,
    traceId: worker.traceId,
  });
  const landed = await sendLink(
    { id, conversationId: task.conversationId, market: task.market },
    { origin, token, site, subjectHash: task.subjectHash, key: "offer" }
  );
  auditLater({
    type: "browser.human_handoff",
    actor: { kind: "agent" },
    subject: task.subjectHash,
    target: { kind: "browser_session", id: input.sessionId },
    market: task.market,
    channel: found.ref.channel,
    reasonCode: input.reason,
    decision: "offered",
    traceId: worker.traceId,
  });
  traceSpan("live.offer", {
    startedAt,
    outcome: landed ? "ok" : "failed",
    attributes: { market: task.market, channel: found.ref.channel },
    trace: { traceId: worker.traceId },
  });
  traceMetric("live.open_ms", Date.now() - startedAt, {
    market: task.market,
    channel: found.ref.channel,
    stage: "link_sent",
  });
  return true;
}

/**
 * A new link for this handoff, to the owner's chat only, and the old one stops working. Where no
 * address of ours opens on a phone, the old link stands, no new one is made, and they are told in
 * fixed words that this step needs them on the site itself (LK6). Says whether a link went.
 */
export async function relinkLive(row: LiveHandoffRow) {
  // A watch's token is its row's own, and its buttons carry it: it is never swapped (SW3).
  if (row.kind === "watch") return false;
  const { plane, copy } = await liveCopy();
  const market = plane.markets[row.market];
  const timers = market ? timersFor(market) : handoffTimers;
  const task = await readTask(db, row.taskId);
  if (!task) return false;
  const origin = publicOrigin();
  if (origin === undefined) {
    const site = (await siteOfHandoff(row)) ?? "the site";
    await sayLine(
      row,
      `no-link:${String(Date.now())}`,
      copy.noLink.replaceAll("{{site}}", site)
    );
    return false;
  }
  const fresh = await relinkLiveHandoff(db, row.id, {
    now: Date.now(),
    linkMs: timers.linkMs,
  });
  if (!fresh) return false;
  return sendLink(row, {
    origin,
    token: fresh.token,
    site: "the site",
    subjectHash: task.subjectHash,
    key: `relink:${String(Date.now())}`,
  });
}

/** What the phone carried back with a hand-back. Counts and a label; never their typing. */
export interface LiveEnding {
  readonly filled?: number | undefined;
  readonly pressed?:
    | { readonly label: string; readonly origin: string }
    | null
    | undefined;
  readonly committed?: boolean | undefined;
  readonly keep?: boolean | undefined;
}

const lineFor: Readonly<
  Record<
    Exclude<HandoffOutcome, "handed_back">,
    "finishedByPerson" | "cancelled" | "expired" | "abandoned" | "gone"
  >
> = {
  finished_by_person: "finishedByPerson",
  cancelled: "cancelled",
  expired: "expired",
  abandoned: "abandoned",
  gone: "gone",
};

/**
 * They handed back a watch they took over (decision SW3): it is a watch again, on the same screen.
 * Where the worker asked about it, its hand-over is answered and its tool takes the browser back,
 * as for any hand-over (BWC4); where it never did, its next step takes it back (`takeOverWaited`).
 * Of two endings racing, one wins.
 */
async function returnWatch(input: Parameters<typeof endLiveHandoff>[0]) {
  const { row, to } = input;
  const startedAt = Date.now();
  const back = await returnLiveWatch(db, {
    row,
    now: startedAt,
    watchMs: watchSessionMs,
    filled: input.ending?.filled,
    keep: input.ending?.keep,
  });
  if (!back) return false;
  const task = await readTask(db, row.taskId);
  const askedAbout =
    task?.status === "waiting_approval" &&
    task.question?.interactionId === row.interactionId &&
    row.interactionId !== watchInteractionOf(row.taskId);
  if (askedAbout) {
    const now = Date.now();
    const moved = await moveTask(db, {
      taskId: task.id,
      to: "running",
      now,
      question: null,
      deadlineAt: new Date(now + resumedForMs),
    });
    if (moved) {
      await answerWorker(
        to,
        moved,
        { interactionId: row.interactionId, optionId: APPROVE_OPTION_ID },
        `live-end:${row.id}:${row.interactionId}`
      );
    }
  }
  // Where the worker never asked, its next step takes the browser back itself, and learns what
  // they pressed while it was theirs (`takeOverWaited`): until then it stays held for them.
  const label = input.ending?.pressed?.label;
  if (label) {
    const { copy } = await liveCopy();
    await sayLine(
      row,
      `pressed:${String(startedAt)}`,
      copy.personPressed.replaceAll(
        "{{label}}",
        label.replaceAll(/[<>]/gu, "").slice(0, 60)
      )
    );
  }
  auditLater({
    type: "browser.human_handback",
    actor: { kind: "user" },
    subject: task?.subjectHash,
    target: { kind: "browser_session", id: row.browserSessionId },
    market: row.market,
    channel: row.channel,
    reasonCode: row.reason,
    decision: "handed_back",
    traceId: row.traceId ?? undefined,
  });
  traceMetric("live.outcome", 1, {
    market: row.market,
    channel: row.channel,
    outcome: "handed_back",
  });
  return true;
}

/**
 * The one ending of a handoff. Of every way it can end at once, the settle decides one; that one
 * answers the worker (whose tool takes the browser back or leaves it theirs) and says its line.
 * Says whether this call was the one.
 */
export async function endLiveHandoff(input: {
  readonly row: Pick<
    LiveHandoffRow,
    | "id"
    | "taskId"
    | "interactionId"
    | "conversationId"
    | "market"
    | "channel"
    | "reason"
    | "browserSessionId"
    | "personCommitted"
    | "openedAt"
    | "traceId"
    | "kind"
    | "takenAt"
  >;
  readonly outcome: HandoffOutcome;
  readonly to: ScheduleToFn;
  readonly ending?: LiveEnding | undefined;
  readonly site?: string | undefined;
  /**
   * Close the browser now rather than keep it 10 minutes: the live view was switched off, or its
   * site stopped, while they had it, so nothing they half did stays open (decision CB1).
   */
  readonly close?: boolean | undefined;
}) {
  const { row, outcome, to } = input;
  // A watch they took over is watched again once they hand it back (decision SW3).
  if (row.kind === "watch" && outcome === "handed_back") {
    return returnWatch(input);
  }
  const startedAt = Date.now();
  const settled = await settleLiveHandoff(db, {
    id: row.id,
    to: settledStateOf[outcome],
    from:
      outcome === "handed_back" || outcome === "finished_by_person"
        ? "opened"
        : undefined,
    now: startedAt,
    filled: input.ending?.filled,
    keep: input.ending?.keep,
  });
  if (!settled) return false;
  const ending: LiveEnding = {
    ...input.ending,
    committed: input.ending?.committed === true || settled.personCommitted,
  };
  const task = await readTask(db, row.taskId);
  const asked = task?.question?.prompt ?? "";
  const site =
    input.site ??
    (domainKeySchema.safeParse(asked).success ? asked : "the site");
  if (input.close === true) {
    // Closing goes through the gate's release, which reaches the adapter whatever is allowed now.
    const closed = await productionComposition
      .stackFor(row.market)
      .browser.destroy(row.browserSessionId, {
        market: row.market,
        signal: AbortSignal.timeout(10_000),
        correlationHash: task?.subjectHash,
      })
      .then(
        () => true,
        (cause: unknown) => {
          logFailure("live withdrawn close", cause);
          return false;
        }
      );
    if (closed)
      await forgetTaskBrowserSession(row.taskId, row.browserSessionId);
  } else if (outcome !== "handed_back") {
    // Never resumed: what is left stays theirs, and the browser closes 10 minutes from now.
    await productionComposition
      .stackFor(row.market)
      .browser.hold(
        row.browserSessionId,
        startedAt + handoffTimers.keepBrowserMs,
        {
          market: row.market,
          signal: AbortSignal.timeout(5000),
          correlationHash: task?.subjectHash,
        }
      )
      .catch(() => undefined);
  }
  if (
    task?.status === "waiting_approval" &&
    task.question?.interactionId === row.interactionId
  ) {
    const now = Date.now();
    const moved = await moveTask(db, {
      taskId: task.id,
      to: "running",
      now,
      question: null,
      deadlineAt: new Date(now + resumedForMs),
    });
    if (moved) {
      await answerWorker(
        to,
        moved,
        // A hand-back approves the tool's call, which takes the browser back. Any other ending
        // denies it, and the fixed note is all the model reads (decision BWC4).
        outcome === "handed_back"
          ? { interactionId: row.interactionId, optionId: APPROVE_OPTION_ID }
          : {
              interactionId: row.interactionId,
              optionId: DENY_OPTION_ID,
              // The take-over tool's own result, a listed leftover's words (PRG196).
              words: leftoverAnswer(
                "PRG196",
                JSON.stringify(
                  handoffSummary({
                    outcome,
                    reason: row.reason,
                    pageUrl: site === "the site" ? "" : `https://${site}/`,
                    heldMs: row.openedAt
                      ? startedAt - row.openedAt.getTime()
                      : 0,
                  })
                ).slice(0, 400)
              ),
            },
        `live-end:${row.id}`
      );
    }
  }
  // A take-over from a watch the worker never asked about: it is told how it ended, in the fixed
  // note, so it does not ask to hand over again what they stopped (decision SW3).
  if (
    row.kind === "watch" &&
    row.interactionId === watchInteractionOf(row.taskId) &&
    task !== undefined &&
    (task.status === "running" || task.status === "waiting_approval")
  ) {
    await sendHandoffToWorker(
      to,
      task,
      handoffSummary({
        outcome,
        reason: row.reason,
        pageUrl: site === "the site" ? "" : `https://${site}/`,
        heldMs: row.takenAt ? startedAt - row.takenAt.getTime() : 0,
      }),
      `live-end:${row.id}:watch`
    ).catch((cause: unknown) => {
      logFailure("live watch ending", cause);
    });
  }
  const { copy } = await liveCopy();
  if (outcome !== "handed_back") {
    if (await markLiveSaid(db, row.id, liveSaid.ended)) {
      await sayLine(
        row,
        "end",
        copy[lineFor[outcome]].replaceAll("{{site}}", site)
      );
    }
  } else if (ending.pressed?.label) {
    await sayLine(
      row,
      "pressed",
      copy.personPressed.replaceAll(
        "{{label}}",
        ending.pressed.label.replaceAll(/[<>]/gu, "").slice(0, 60)
      )
    );
  }
  auditLater({
    type: "browser.human_handback",
    actor: { kind: outcome === "handed_back" ? "user" : "agent" },
    subject: task?.subjectHash,
    target: { kind: "browser_session", id: row.browserSessionId },
    market: row.market,
    channel: row.channel,
    reasonCode: row.reason,
    decision: outcome,
    traceId: row.traceId ?? undefined,
  });
  const trace = row.traceId ? { traceId: row.traceId } : currentTrace();
  traceSpan("live.handback", {
    startedAt,
    attributes: { market: row.market, channel: row.channel, outcome },
    trace,
  });
  if (row.openedAt) {
    traceSpan("live.session", {
      startedAt: row.openedAt.getTime(),
      attributes: { market: row.market, channel: row.channel, outcome },
      trace,
    });
  }
  traceMetric("live.outcome", 1, {
    market: row.market,
    channel: row.channel,
    outcome,
  });
  return true;
}

const endingOf: Readonly<Partial<Record<HandoffEvent, HandoffOutcome>>> = {
  link_ran_out: "expired",
  session_ran_out: "expired",
  idle_out: "abandoned",
};

const lineBits = {
  time_left: liveSaid.timeLeft,
  still_there: liveSaid.stillThere,
  pick_up: liveSaid.pickUp,
} as const;

/**
 * The site a handoff is on, as the worker's question named it, or else the site its browser is on
 * now, so a watch whose job named none still answers to a stop of the site it shows (A2B6).
 * Never a path.
 */
export async function siteOfHandoff(
  row: Pick<LiveHandoffRow, "taskId" | "browserSessionId" | "market">
) {
  const task = await readTask(db, row.taskId);
  const prompt = task?.question?.prompt ?? "";
  if (domainKeySchema.safeParse(prompt).success) return prompt;
  const page = await pageOfBrowser(row);
  const host = page === undefined ? undefined : hostOfAddress(page);
  return host === undefined ? undefined : siteOf(host);
}

/**
 * Why a handoff may not go on, read from the config alone (in memory), so a phone's socket can
 * ask it every second. Undefined while it may go on (decision CB1).
 */
export async function liveWithdrawnCode(
  row: Pick<
    LiveHandoffRow,
    "market" | "reason" | "taskId" | "kind" | "takenAt" | "browserSessionId"
  >,
  site?: string
) {
  // Someone only watching answers to the market's watch mode (decision SW3), and to a stop of the
  // site the browser is on (A2B6).
  if (row.kind === "watch" && row.takenAt === null) {
    return watchWithdrawnCode(row, site ?? (await siteOfHandoff(row)));
  }
  const { plane } = await liveCopy();
  return handoffWithdrawn(
    { plane, now: Date.now() },
    row.market,
    site ?? (await siteOfHandoff(row)),
    row.reason
  );
}

/**
 * An open handoff whose market switched the live view off, or whose site was stopped, since it
 * was offered: it ends as gone and its browser closes, from the phone's socket within seconds
 * and from the sweep for a link nobody opened (decision CB1). Says whether it ended this one.
 */
export async function withdrawLiveHandoff(
  row: LiveHandoffRow,
  to: ScheduleToFn,
  site?: string
) {
  const code = await liveWithdrawnCode(row, site);
  if (code === undefined) return false;
  console.warn(`[live] withdrawn: ${code}`);
  // Only the view ends for someone watching: the agent's work goes on, and nothing is said.
  if (row.kind === "watch" && row.takenAt === null) {
    return (
      (await settleLiveHandoff(db, {
        id: row.id,
        to: "gone",
        now: Date.now(),
      })) !== undefined
    );
  }
  return endLiveHandoff({ row, outcome: "gone", to, site, close: true });
}

/**
 * A watch nobody took over, at the minute's sweep: it ends with its job, or when its link or its
 * time runs out, with nothing said (decision SW3). Says whether it ended.
 */
async function sweptWatch(row: LiveHandoffRow, now: number) {
  const task = await readTask(db, row.taskId);
  const open =
    task?.status === "running" || task?.status === "waiting_approval";
  const over =
    !open ||
    (row.state === "offered"
      ? row.linkExpiresAt.getTime() <= now
      : (row.sessionEndsAt?.getTime() ?? Number.POSITIVE_INFINITY) <= now);
  if (!over) return false;
  const settled = await settleLiveHandoff(db, {
    id: row.id,
    to: row.state === "opened" ? "returned" : "expired",
    now,
  });
  return settled !== undefined;
}

/** The minute's timers, for every open link: ends what ran out and says each line once. */
export async function sweepLiveHandoffs(to: ScheduleToFn, now = Date.now()) {
  const rows = await openLiveHandoffs(db);
  const { copy } = await liveCopy();
  let ended = 0;
  for (const row of rows) {
    try {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Few open at once, and each ends alone.
      if (await withdrawLiveHandoff(row, to)) {
        ended += 1;
        continue;
      }
    } catch (cause) {
      logFailure("live sweep", cause);
      continue;
    }
    if (row.kind === "watch" && row.takenAt === null) {
      try {
        // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
        if (await sweptWatch(row, now)) ended += 1;
      } catch (cause) {
        logFailure("live sweep", cause);
      }
      continue;
    }
    const due = dueAt(
      {
        state: row.state,
        linkExpiresAt: row.linkExpiresAt.getTime(),
        sessionEndsAt: row.sessionEndsAt?.getTime(),
        lastInputAt: row.activeAt?.getTime() ?? row.openedAt?.getTime(),
        extended: row.extended,
        droppedAt: row.droppedAt?.getTime(),
      },
      now
    );
    if (!due) continue;
    try {
      if (due.kind === "end") {
        const outcome = endingOf[due.event];
        // oxlint-disable-next-line eslint/no-await-in-loop -- Few open at once, and each ends alone.
        if (outcome && (await endLiveHandoff({ row, outcome, to }))) ended += 1;
        continue;
      }
      // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
      if (await markLiveSaid(db, row.id, lineBits[due.line])) {
        const text = {
          time_left: copy.timeLeft,
          still_there: copy.stillThere,
          pick_up: copy.pickUp,
        }[due.line];
        // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
        await sayLine(row, due.line, text);
      }
    } catch (cause) {
      logFailure("live sweep", cause);
    }
  }
  return ended;
}

/** A sound-alike, decided by the market's quick decision model (Jev only where it may read words). */
async function decidedWord(
  text: string,
  market: string,
  channel: string,
  correlationHash: string
) {
  try {
    // A registry this process cannot read is a decision that failed: no word is read.
    const prompts = await turnPrompts({
      turnKey: currentTrace()?.turnKey,
      market,
    });
    const questions = handoffWordQuestions(prompts);
    const result = await productionComposition.stackFor(market).llm.decide(
      {
        route: "triage",
        family: "message",
        channel: channelIdSchema.parse(channel),
        input: handoffWordInput(text),
        questions,
        oneJudgment: questions,
        promptCacheKey: handoffWordCacheKey(prompts),
      },
      {
        market,
        signal: AbortSignal.timeout(900),
        correlationHash,
        trace: currentTrace(),
      }
    );
    return readHandoffWord(result.answers);
  } catch (cause) {
    logFailure("handoff word", cause);
    return undefined;
  }
}

/**
 * A chat message while the person holds a browser (plan 3.12): "stop" or "cancel" ends it, "done"
 * hands it back once opened, "more time" extends it once, and "you do it" gets the fixed line.
 * "ok" and "sure" are never a hand-back. Anything else is a normal turn. Says whether it was one.
 */
export async function answerTakeoverInWords(input: {
  readonly event: InboundMessage;
  readonly to: ScheduleToFn;
}) {
  const { event, to } = input;
  if (event.forwarded === true || event.attachments.length > 0) return false;
  const channel = event.conversation.channel;
  const identity = await findChannelIdentity(db, channel, event.senderId);
  if (!identity?.userId) return false;
  const row = await openLiveHandoffOfUser(db, identity.userId, channel);
  if (!row) return false;
  let word = chatWordOf(event.text);
  if (word === "ask") {
    word = await decidedWord(
      event.text,
      row.market,
      channel,
      subjectHash(channel, event.senderId)
    );
  }
  if (!word) return false;
  const action = chatEvent(word, row.state);
  if (!action) return false;
  const { copy } = await liveCopy();
  switch (action) {
    case "stop":
      await endLiveHandoff({ row, outcome: "cancelled", to });
      return true;
    case "hand_back":
      await endLiveHandoff({ row, outcome: "handed_back", to });
      return true;
    case "finish_myself":
      await endLiveHandoff({ row, outcome: "finished_by_person", to });
      return true;
    case "say_check_only_you":
      await sayLine(row, `only-you:${event.eventId}`, copy.checkOnlyYou);
      return true;
    case "say_open_first":
      await sayLine(row, `open-first:${event.eventId}`, copy.openFirst);
      return true;
    case "extend": {
      const end = extendedEnd(
        {
          state: row.state,
          linkExpiresAt: row.linkExpiresAt.getTime(),
          sessionEndsAt: row.sessionEndsAt?.getTime(),
          extended: row.extended,
        },
        row.createdAt.getTime() + 2 * 60 * 60_000
      );
      if (end !== undefined && (await extendLiveHandoff(db, row.id, end))) {
        await sayLine(row, "extended", copy.extended);
      }
      return true;
    }
    default:
      return false;
  }
}
