/**
 * Approvals in the app, with their full terms (wave 9, 9D; decisions AP4 and AP5). Two kinds wait
 * on a person: a tool's approval a turn asked in their chat (`<turn>:ask:<interaction>`), and a
 * job's question (`background_tasks.question`). Each is shown with everything it would do: the
 * question as it was asked, and every value the call carries, read from the session's own record
 * of the call, never from what a model says about it. A yes from the app is bound to exactly that:
 * the page sends back a digest of what it showed, and a call whose terms changed since is refused.
 * The answer then goes the way a tap on the chat's own button goes, through the same session, so
 * the ledger, the expiry and "answered once" hold as they do in chat (rule 3).
 */
import { createHash } from "node:crypto";
import type { POST } from "eve/channels";
import { APPROVE_OPTION_ID, DENY_OPTION_ID } from "eve/events";
import { z } from "zod";
import { productionComposition } from "@compose/production";
import { approvalTerms, canonicalJson, fieldLabel } from "@core/app/model";
import type { TermRow } from "@core/app/model";
import type { AppCopy } from "@core/app/copy";
import { toolEntryOf } from "@core/control-plane/decide";
import { channelIdSchema, jsonValueSchema } from "@core/control-plane/types";
import type { ControlPlane, JsonValue } from "@core/control-plane/types";
import { reactionAnswerWindowMs } from "@core/turn/reaction";
import { safeTurnRoute } from "@core/turn/triage";
import { db } from "@db";
import { askOf, asksSince } from "@db/services/app";
import { newestInboundId } from "@db/services/messaging";
import {
  moveTask,
  openTasksOfConversation,
  readTask,
  workersOfTask,
} from "@db/services/tasks";
import type { TaskRow } from "@db/services/tasks";
import { directChatsOf } from "@db/services/channel-links";
import { readConversationForProactive } from "@db/services/proactive";
import { messagingAuth } from "../messaging/attributes";
import { asksToEraseEverything } from "../rights/door";
import { currentTrace, logFailure } from "../messaging/trace";
import { answerWorker } from "../orchestration/control";
import { respondSession, workerAnswer } from "../registry/eve-words";
import { refreshJobCard } from "../orchestration/status";
import type { AppPerson } from "./session";

type RouteContext = Parameters<Parameters<typeof POST>[1]>[1];
/** What a route of the app's channel hands on: the sessions, and the way to a job. */
export type AppRoute = Pick<RouteContext, "attachSession" | "to">;

/** A job's clock starts again once it has its answer, as it does from chat (LM9). */
const resumedForMs = 10 * 60 * 1000;
const sessionReadMs = 5000;
const recentSessionLines = 2000;
/** At most this many waiting at once on the screen. Past it, the chat has the rest. */
const mostShown = 12;

interface AnswerOption {
  readonly id: string;
  readonly label: string;
}

export interface ApprovalItem {
  /** `a<row>` for a chat's ask, `j<task>` for a job's question. Says nothing on its own. */
  readonly ref: string;
  readonly from: "chat" | "job";
  readonly kind: "approval" | "question";
  readonly prompt: string;
  /** The tool it is about, by its own name said plainly, where it is about one. */
  readonly tool: string | undefined;
  readonly terms: readonly TermRow[];
  readonly options: readonly AnswerOption[];
  readonly askedAt: number;
  readonly endsAt: number | undefined;
  /** What the page sends back with a yes, binding it to exactly these terms. */
  readonly digest: string;
}

const callSubject = z.object({ callId: z.string() });

interface OpenAsk {
  readonly kind: string;
  readonly prompt: string;
  readonly tool: string | undefined;
  readonly args: JsonValue | undefined;
}

/**
 * What a session is still waiting on, by the request's id, with the input of the call it is about.
 * Undefined once it settled, or if the session cannot say (one that ended reads as nothing).
 */
async function openAsk(
  route: Pick<AppRoute, "attachSession">,
  sessionId: string,
  interactionId: string
): Promise<OpenAsk | undefined> {
  const lines = route.attachSession(sessionId).stream({
    follow: false,
    startIndex: -recentSessionLines,
    signal: AbortSignal.timeout(sessionReadMs),
  });
  let asked: OpenAsk | undefined;
  const calls = new Map<
    string,
    { readonly name: string; readonly input: JsonValue | undefined }
  >();
  for await (const event of lines) {
    if (event.type === "call.requested") {
      const input = jsonValueSchema.safeParse(event.data.input);
      calls.set(event.data.callId, {
        name: event.data.capability.name,
        input: input.success ? input.data : undefined,
      });
    }
    if (
      event.type === "interaction.opened" &&
      event.data.interactionId === interactionId
    ) {
      const about = callSubject.safeParse(event.data.subject);
      const call = about.success ? calls.get(about.data.callId) : undefined;
      asked = {
        kind: event.data.request.kind,
        prompt: event.data.request.prompt,
        tool: call?.name,
        args: call?.input,
      };
    }
    if (
      event.type === "interaction.settled" &&
      event.data.interactionId === interactionId
    ) {
      return undefined;
    }
  }
  return asked;
}

function digestOf(item: Omit<ApprovalItem, "digest" | "askedAt" | "endsAt">) {
  return createHash("sha256")
    .update(
      canonicalJson({
        ref: item.ref,
        kind: item.kind,
        prompt: item.prompt,
        tool: item.tool ?? null,
        terms: item.terms.map((row) => [row.label, row.value]),
        options: item.options.map((option) => [option.id, option.label]),
      })
    )
    .digest("base64url");
}

function yesNo(copy: AppCopy): readonly AnswerOption[] {
  return [
    { id: APPROVE_OPTION_ID, label: copy.approve },
    { id: DENY_OPTION_ID, label: copy.deny },
  ];
}

function askItem(
  plane: ControlPlane,
  row: { readonly id: string; readonly askedAt: Date },
  open: OpenAsk
): ApprovalItem {
  const copy = plane.copy.app;
  const entry = open.tool ? toolEntryOf(plane, open.tool) : undefined;
  const base = {
    ref: `a${row.id}`,
    from: "chat" as const,
    kind: "approval" as const,
    prompt: open.prompt,
    tool: open.tool === undefined ? undefined : fieldLabel(open.tool),
    terms: approvalTerms({
      args: open.args,
      slots: entry?.slots,
      slotWords: copy.slots,
    }),
    options: yesNo(copy),
  };
  return {
    ...base,
    askedAt: row.askedAt.getTime(),
    endsAt: row.askedAt.getTime() + reactionAnswerWindowMs,
    digest: digestOf(base),
  };
}

function jobItem(plane: ControlPlane, task: TaskRow): ApprovalItem | undefined {
  const question = task.question;
  if (
    task.status !== "waiting_approval" ||
    question?.interactionId === undefined ||
    question.kind === "takeover"
  ) {
    return undefined;
  }
  const copy = plane.copy.app;
  const base = {
    ref: `j${task.id}`,
    from: "job" as const,
    kind:
      question.kind === "approval"
        ? ("approval" as const)
        : ("question" as const),
    prompt: question.prompt,
    tool: question.tool === undefined ? undefined : fieldLabel(question.tool),
    terms: [{ label: copy.approvalJob, value: task.label }],
    options:
      question.kind === "approval"
        ? yesNo(copy)
        : (question.options ?? []).map((option) => ({
            id: option.id,
            label: option.label,
          })),
  };
  return {
    ...base,
    askedAt: task.updatedAt.getTime(),
    endsAt: undefined,
    digest: digestOf(base),
  };
}

/** Every job of theirs that waits on them, from every direct chat of theirs. */
async function waitingJobs(userId: string) {
  const chats = await directChatsOf(db, userId);
  const roots = (
    await Promise.all(chats.map(({ id }) => openTasksOfConversation(db, id)))
  ).flat();
  const trees = await Promise.all(
    roots.map((root) => workersOfTask(db, root.id))
  );
  return [...roots, ...trees.flat()].filter(
    (task) => task.userId === userId && task.status === "waiting_approval"
  );
}

/** What waits on them now, newest first: their chat's open approvals, then their jobs' questions. */
export async function approvalsOf(
  person: AppPerson,
  route: Pick<AppRoute, "attachSession">,
  plane: ControlPlane,
  now = Date.now()
): Promise<readonly ApprovalItem[]> {
  const asks = await asksSince(db, {
    userId: person.userId,
    since: new Date(now - reactionAnswerWindowMs),
    limit: mostShown,
  });
  const fromChat = (
    await Promise.all(
      asks.map(async (row) => {
        const open = await openAsk(
          route,
          row.sessionId,
          row.interactionId
        ).catch((cause: unknown) => {
          logFailure("app approvals", cause);
          return undefined;
        });
        return open?.kind === "approval"
          ? askItem(plane, row, open)
          : undefined;
      })
    )
  ).filter((item) => item !== undefined);
  const fromJobs = (await waitingJobs(person.userId))
    .map((task) => jobItem(plane, task))
    .filter((item) => item !== undefined);
  return [...fromChat, ...fromJobs].slice(0, mostShown);
}

export type AnswerOutcome =
  | "approved"
  | "denied"
  | "answered"
  | "changed"
  | "closed"
  | "refused";

const askRef = /^a([0-9a-f-]{36})$/u;
const jobRef = /^j([0-9a-f-]{36})$/u;

/** Whether the gate still serves them on this chat: a market can close while a question waits. */
async function stillServed(
  market: string,
  conversation: {
    readonly channel: string;
    readonly providerConversationId: string;
    readonly deliveryHint: string | null;
  },
  subject: string
) {
  try {
    await productionComposition.stackFor(market).channel.capabilities(
      {
        channel: channelIdSchema.parse(conversation.channel),
        conversationId: conversation.providerConversationId,
        deliveryHint: conversation.deliveryHint ?? undefined,
      },
      {
        market,
        signal: AbortSignal.timeout(5000),
        correlationHash: subject,
      }
    );
    return true;
  } catch (cause) {
    logFailure("app answer gate", cause);
    return false;
  }
}

/**
 * Their answer from the app, to exactly the item it showed. A changed item is refused, a closed
 * one says so, and everything else goes the way the chat's own button goes.
 */
export async function answerApproval(
  person: AppPerson,
  route: AppRoute,
  plane: ControlPlane,
  input: {
    readonly ref: string;
    readonly option: string;
    readonly digest: string;
  },
  now = Date.now()
): Promise<AnswerOutcome> {
  const asked = askRef.exec(input.ref)?.[1];
  if (asked !== undefined) {
    return answerAsk(person, route, plane, asked, input, now);
  }
  const job = jobRef.exec(input.ref)?.[1];
  if (job !== undefined)
    return answerJob(person, route, plane, job, input, now);
  return "closed";
}

async function answerAsk(
  person: AppPerson,
  route: AppRoute,
  plane: ControlPlane,
  id: string,
  input: { readonly option: string; readonly digest: string },
  now: number
): Promise<AnswerOutcome> {
  const row = await askOf(db, { userId: person.userId, id });
  if (!row || now - row.askedAt.getTime() > reactionAnswerWindowMs) {
    return "closed";
  }
  const { interactionId } = row;
  const open = await openAsk(route, row.sessionId, interactionId).catch(
    (cause: unknown) => {
      logFailure("app approvals", cause);
      return undefined;
    }
  );
  if (open?.kind !== "approval") return "closed";
  if (askItem(plane, row, open).digest !== input.digest) return "changed";
  // Deleting everything takes their typed word in the chat, as a tap there does (LPA2).
  if (
    input.option === APPROVE_OPTION_ID &&
    asksToEraseEverything(open.prompt)
  ) {
    return "refused";
  }
  if (input.option !== APPROVE_OPTION_ID && input.option !== DENY_OPTION_ID) {
    return "refused";
  }
  if (!(await stillServed(row.market, row, person.subjectHash))) {
    return "refused";
  }
  const channel = channelIdSchema.parse(row.channel);
  await respondSession(
    route.attachSession(row.sessionId),
    workerAnswer({ interactionId, optionId: input.option }),
    {
      auth: messagingAuth({
        userId: row.userId,
        channel,
        conversationId: row.conversationId,
        conversation: {
          channel,
          conversationId: row.providerConversationId,
          deliveryHint: row.deliveryHint ?? undefined,
        },
        market: row.market,
        route: safeTurnRoute,
        turnKey: row.turnKey,
        inboundId: await newestInboundId(db, row.conversationId),
        subjectHash: person.subjectHash,
        traceId: currentTrace()?.traceId,
      }),
      idempotencyKey: `app:${person.sessionId}:${row.id}`,
    }
  );
  return input.option === APPROVE_OPTION_ID ? "approved" : "denied";
}

async function answerJob(
  person: AppPerson,
  route: AppRoute,
  plane: ControlPlane,
  taskId: string,
  input: { readonly option: string; readonly digest: string },
  now: number
): Promise<AnswerOutcome> {
  const task = await readTask(db, taskId);
  if (!task || task.userId !== person.userId) return "closed";
  const item = jobItem(plane, task);
  const interactionId = task.question?.interactionId;
  if (!item || interactionId === undefined) return "closed";
  if (item.digest !== input.digest) return "changed";
  if (!item.options.some((option) => option.id === input.option)) {
    return "refused";
  }
  // Only where its chat is still served, as for the chat's own approval above (A2B6).
  const chat = await readConversationForProactive(db, task.conversationId);
  if (!chat || !(await stillServed(task.market, chat, person.subjectHash))) {
    return "refused";
  }
  const moved = await moveTask(db, {
    taskId: task.id,
    to: "running",
    now,
    question: null,
    deadlineAt: new Date(now + resumedForMs),
  });
  if (!moved) return "closed";
  await answerWorker(
    route.to,
    moved,
    { interactionId, optionId: input.option },
    `app:${person.sessionId}:${task.id}`
  );
  void refreshJobCard(moved.rootId).catch((cause: unknown) => {
    logFailure("job card", cause);
  });
  if (item.kind === "question") return "answered";
  return input.option === APPROVE_OPTION_ID ? "approved" : "denied";
}
