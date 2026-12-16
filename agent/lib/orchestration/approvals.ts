/**
 * A worker never asks anyone anything and never approves anything. When something it is doing needs
 * a person's word, the question goes out from here, and the answer goes back to the worker from the
 * same door every other answer comes through. A job cancelled in the meantime asks nothing.
 *
 * Questions can be answered in any order (GAP-11, decision LM9). Each goes as one message with its
 * buttons, each button keyed to its job and its question (`t:<task>:<ask>:<option>`), so a tap on an
 * older job's question lands on that job. In words, a plain yes or no answers the question it was a
 * reply to, or else the last thing said when that was a question; and `answer_task` takes what they
 * said to the job they meant.
 */
import { APPROVE_OPTION_ID, DENY_OPTION_ID } from "eve/events";
import type { Interaction } from "eve/events";
import type { ScheduleToFn } from "eve/schedules";
import type { ChannelDoor } from "@compose/door";
import { productionComposition } from "@compose/production";
import { askTag, answerKey } from "@core/living/keys";
import type { AnswerOption, WorkKey } from "@core/living/keys";
import type {
  ChannelEvent,
  ChoiceOption,
  InboundMessage,
} from "@core/ports/channel";
import type { RegistryView } from "@core/control-plane/registry/snapshot";
import type { RegisteredText } from "@core/ports/registered-text";
import { senderIsProven } from "@core/turn/entry";
import { approvalAnswerIn, isPlainYes } from "@core/turn/reaction";
import { channelIdSchema } from "@core/control-plane/types";
import { composeBubbles } from "@core/turn/style-guard";
import { db } from "@db";
import { claimDoorEvent, releaseDoorEvent } from "@db/services/onboarding";
import {
  findChannelIdentity,
  findNewestOutbound,
  findOutboundByProviderId,
} from "@db/services/messaging";
import { readConversationForProactive } from "@db/services/proactive";
import {
  conversationIdFor,
  moveTask,
  evidenceOfTask,
  openTasksOfConversation,
  readTask,
  workersOfTask,
} from "@db/services/tasks";
import type { TaskRow } from "@db/services/tasks";
import { senderMayAnswer } from "../channel-signals";
import { writtenOnceAsked } from "../messaging/answer-words";
import { sendOwed } from "../messaging/delivery";
import { subjectHash } from "../messaging/subject";
import { logFailure } from "../messaging/trace";
import { chooseLiveHandoff, offerLiveHandoff } from "../live/offer";
import {
  typeThemselvesNote,
  typeThemselvesWords,
} from "@core/browser/handoff-choices";
import { promptsFor } from "../registry/call";
import { answerWords, leftoverAnswer } from "../registry/eve-words";
import type { AnswerWords } from "../registry/eve-words";
import { answerWorker } from "./control";
import { exitResultAskedAgain } from "./exit";
import type { TaskWorkerIdentity } from "./identity";
import { refreshJobCard } from "./status";

/** What a worker has to finish in, from when someone answers it. */
const resumedForMs = 10 * 60 * 1000;

/** What a key on such a question looks like, for the door that reads the answer. */
const taskAskKeyPattern = /^task:(?<task>[^:]+):ask:(?<interaction>.+)$/u;

function taskAskKey(taskId: string, interactionId: string) {
  return `task:${taskId}:ask:${interactionId}`;
}

type ChoiceEvent = Extract<ChannelEvent, { readonly type: "choice.in" }>;

/** The card says it waits on them, or that it is going again. A courtesy: nothing waits on it. */
function cardKnows(task: Pick<TaskRow, "rootId">) {
  void refreshJobCard(task.rootId).catch((cause: unknown) => {
    logFailure("job card", cause);
  });
}

/**
 * Passes their answer to the worker that asked, if it is still asking that very question, and puts
 * its clock back: time spent waiting on them is not time it used up.
 */
async function passAnswer(
  to: ScheduleToFn,
  task: TaskRow,
  answer: {
    readonly interactionId: string;
    readonly optionId: string;
    readonly words?: AnswerWords | undefined;
  },
  idempotencyKey: string
) {
  const now = Date.now();
  const moved = await moveTask(db, {
    taskId: task.id,
    to: "running",
    now,
    question: null,
    deadlineAt: new Date(now + resumedForMs),
  });
  if (!moved) return false;
  await answerWorker(to, moved, answer, idempotencyKey);
  cardKnows(moved);
  return true;
}

/**
 * The question a typed yes or no answers: the one they swiped to reply to, or else the last thing
 * said to them when that was a job's question. Nothing otherwise.
 */
async function askedOf(event: InboundMessage) {
  const channel = event.conversation.channel;
  const replied =
    event.repliesToMessageId === undefined
      ? undefined
      : await findOutboundByProviderId(db, {
          channel,
          providerConversationId: event.conversation.conversationId,
          providerMessageId: event.repliesToMessageId,
        });
  const repliedAsked = taskAskKeyPattern.exec(
    replied?.idempotencyKey ?? ""
  )?.groups;
  if (replied && repliedAsked?.task && repliedAsked.interaction) {
    return {
      target: replied,
      task: repliedAsked.task,
      interaction: repliedAsked.interaction,
    };
  }
  const newest = await findNewestOutbound(db, {
    channel,
    providerConversationId: event.conversation.conversationId,
  });
  const asked = taskAskKeyPattern.exec(newest?.idempotencyKey ?? "")?.groups;
  // The row says `sending` until the provider's answer is written down, which can be after the
  // person has read it and replied. The key names the very question, and the task has to be
  // waiting on it below, so a quick answer is not lost to that race.
  if (
    !newest ||
    !asked?.task ||
    !asked.interaction ||
    (newest.status !== "sent" && newest.status !== "sending")
  ) {
    return undefined;
  }
  return { target: newest, task: asked.task, interaction: asked.interaction };
}

/**
 * A person's word on what a worker asked. Plain no is always an answer, and a yes has to be the
 * plain one, since the question can be about anything. It goes back to the worker's own session,
 * and a job that has been cancelled since then has nothing open, so this reads as words.
 */
export async function answerWorkerInWords(input: {
  readonly door: ChannelDoor;
  readonly event: InboundMessage;
  readonly to: ScheduleToFn;
}) {
  const { door, event, to } = input;
  if (
    event.forwarded === true ||
    event.attachments.length > 0 ||
    event.shared
  ) {
    return false;
  }
  const said = approvalAnswerIn(event.text);
  // "I'll type them myself" answers a details question as its third answer (F34), and a takeover's
  // choice is taken in its own words or its number.
  const typing = typeThemselvesWords.test(event.text);
  const choosing = !said && !typing && event.text.trim().length <= 60;
  if (!said && !typing && !choosing) return false;
  const channel = event.conversation.channel;
  const asked = await askedOf(event);
  if (!asked) return false;
  const { target } = asked;
  const identity = await findChannelIdentity(db, channel, event.senderId);
  if (identity?.userId !== target.userId) return false;
  const { plane } = await productionComposition.source.effective();
  if (
    !senderIsProven(plane, {
      channel,
      transport: event.transport,
      verifiedPhone: event.verifiedPhone ?? identity.phoneE164 ?? undefined,
    })
  ) {
    return false;
  }
  const subject = subjectHash(channel, event.senderId);
  if (!(await senderMayAnswer(door, target.market, channel, subject))) {
    return false;
  }
  const task = await readTask(db, asked.task);
  if (
    task?.status !== "waiting_approval" ||
    task.question?.interactionId !== asked.interaction
  ) {
    return false;
  }
  // Before the live link, how they want the wall done, picked in words (F34). Once the link is
  // out, a takeover is answered by the phone, a timer or a chat word in `live/offer.ts`.
  if (task.question.kind === "takeover") {
    const picked = choiceInWords(event.text, task.question.options ?? []);
    return picked === undefined
      ? false
      : chooseLiveHandoff(to, task, picked.id, `task-choice:${event.eventId}`);
  }
  if (typing && task.question.tool === shareDetailsTool) {
    return passAnswer(
      to,
      task,
      {
        interactionId: asked.interaction,
        optionId: DENY_OPTION_ID,
        words: await typeThemselvesAnswer(task),
      },
      `task-answer:${event.eventId}`
    );
  }
  if (!said) return false;
  const optionId =
    said === "deny"
      ? DENY_OPTION_ID
      : isPlainYes(event.text)
        ? APPROVE_OPTION_ID
        : undefined;
  // A yes is theirs only when written once this question was put to them (LPX1): one typed to
  // something else as a job's question went out, delivered after it, approves nothing. A no is
  // always taken.
  if (
    !optionId ||
    (optionId === APPROVE_OPTION_ID &&
      !writtenOnceAsked(event.occurredAt, asked.target.createdAt))
  ) {
    return false;
  }
  return passAnswer(
    to,
    task,
    { interactionId: asked.interaction, optionId },
    `task-answer:${event.eventId}`
  );
}

/** The tool whose question takes "I'll type them myself" as its third answer (F34). */
const shareDetailsTool = "share_details";

/**
 * "I'll type them myself" as the worker reads it, from its own view, pinned by its task, or the
 * deployed seeds where the registry cannot be read (PRG47, PRG87): a seed's words (PRG235).
 */
async function typeThemselvesAnswer(task: TaskRow) {
  return answerWords(
    typeThemselvesNote(
      await promptsFor({ market: task.market, taskId: task.id })
    )
  );
}

/** Where the third answer's button sits under a details question: after Yes and No. */
const typeThemselvesPlace = 2;

/** A takeover's choice named in their own words: its label, or its number in the list. */
function choiceInWords(
  text: string,
  options: readonly { readonly id: string; readonly label: string }[]
) {
  const said = text
    .trim()
    .toLowerCase()
    .replaceAll(/[.!?'’]+/gu, "");
  if (/^\d$/u.test(said)) return options[Number(said) - 1];
  return options.find(
    ({ label }) => label.toLowerCase().replaceAll(/[.!?'’]+/gu, "") === said
  );
}

/** What a tapped option means for the question the job is asking now, if it is still that one. */
function optionFor(
  task: TaskRow,
  option: AnswerOption
):
  | {
      readonly id: string;
      readonly yes: boolean;
      /** A details question's third answer, which the worker reads as "type them myself". */
      readonly typeThemselves?: true;
    }
  | undefined {
  const question = task.question;
  if (!question?.interactionId || question.kind === "takeover") {
    return undefined;
  }
  if (question.kind === "approval") {
    if (option === "y") return { id: APPROVE_OPTION_ID, yes: true };
    if (option === "n") return { id: DENY_OPTION_ID, yes: false };
    // A details question's third answer: no to sharing, and the live view on the fields (F34).
    if (option === typeThemselvesPlace && question.tool === shareDetailsTool) {
      return { id: DENY_OPTION_ID, yes: false, typeThemselves: true };
    }
    return undefined;
  }
  if (option === "y" || option === "n") return undefined;
  const picked = question.options?.[option];
  return picked === undefined ? undefined : { id: picked.id, yes: false };
}

/** Every task of this conversation's open work, the jobs and their parts. */
async function openWorkOf(conversationId: string) {
  const roots = await openTasksOfConversation(db, conversationId);
  const trees = await Promise.all(
    roots.map((root) => workersOfTask(db, root.id))
  );
  return [...roots, ...trees.flat()];
}

/**
 * A tap on a button under a job's question (LM9): it answers that job's question, whichever was
 * asked last, if it is still the one the job is waiting on, from the person the job is for. A tap on
 * a question that has closed says so in one line. Anything that is not a tap of theirs is left.
 */
export async function answerWorkByKey(input: {
  readonly door: ChannelDoor;
  readonly event: ChoiceEvent;
  readonly key: Extract<WorkKey, { readonly kind: "answer" }>;
  readonly to: ScheduleToFn;
}): Promise<boolean> {
  const { door, event, key, to } = input;
  const channel = event.conversation.channel;
  const conversationId = await conversationIdFor(db, {
    channel,
    providerConversationId: event.conversation.conversationId,
  });
  if (!conversationId) return false;
  const identity = await findChannelIdentity(db, channel, event.senderId);
  if (!identity) return false;
  const work = await openWorkOf(conversationId);
  const task = work.find(
    (row) => row.id.startsWith(key.task) && row.userId === identity.userId
  );
  const { plane } = await productionComposition.source.effective();
  if (
    !senderIsProven(plane, {
      channel,
      transport: event.transport,
      verifiedPhone: identity.phoneE164 ?? undefined,
    })
  ) {
    return false;
  }
  const subject = subjectHash(channel, event.senderId);
  const market = task?.market ?? identity.market;
  if (!(await senderMayAnswer(door, market, channel, subject))) return false;
  // A provider's retry of the same tap is the same answer, and is not passed on twice.
  if (!(await claimDoorEvent(db, channel, event.eventId))) return true;
  try {
    const asking =
      task?.status === "waiting_approval" &&
      task.question?.interactionId !== undefined &&
      askTag(task.question.interactionId) === key.ask
        ? task
        : undefined;
    // Before the live link, a tap picks how the wall is done (F34).
    const choice =
      asking?.question?.kind === "takeover" &&
      key.option !== "y" &&
      key.option !== "n"
        ? asking.question.options?.[key.option]
        : undefined;
    if (asking && choice) {
      const chosen = await chooseLiveHandoff(
        to,
        asking,
        choice.id,
        `task-tap:${event.eventId}`
      );
      if (!chosen) await releaseDoorEvent(db, channel, event.eventId);
      return chosen;
    }
    const option = asking ? optionFor(asking, key.option) : undefined;
    if (!asking?.question?.interactionId || !option) {
      await sendOwed({
        conversationId,
        conversation: event.conversation,
        market,
        subjectHash: subject,
        key: `tap:${event.eventId}:closed`,
        body: plane.copy.tasks.questionClosed,
        bubbles: [plane.copy.tasks.questionClosed],
      });
      return true;
    }
    const passed = await passAnswer(
      to,
      asking,
      {
        interactionId: asking.question.interactionId,
        optionId: option.id,
        words:
          option.typeThemselves === true
            ? await typeThemselvesAnswer(asking)
            : undefined,
      },
      `task-tap:${event.eventId}`
    );
    if (!passed) await releaseDoorEvent(db, channel, event.eventId);
    return passed;
  } catch (cause) {
    await releaseDoorEvent(db, channel, event.eventId);
    throw cause;
  }
}

/**
 * What the coordinator hears when their words named a question that is no longer open (FCV3). A
 * typed message is a new message: it is answered as one, and never told that a question closed,
 * which is a stale button's line alone.
 */
const nothingWaitingNote =
  "Nothing is waiting on that now. Answer what they said as a new message, and don't mention a question or that one closed.";

/**
 * What the coordinator passes to a job's question from their words (`answer_task`): a choice of its
 * options, a no with their reason, or what they said to a question that takes words. A yes to an
 * approval is never a model's to give: that is their own tap or their own plain yes, read by code
 * at the door, so a press that commits stays bound to their word (decision LM9). A conditional yes
 * to one goes back as a no with the condition, so the job asks again on what it can do.
 */
export async function answerTaskFromWords(input: {
  readonly to: ScheduleToFn;
  readonly conversationId: string;
  readonly userId: string;
  readonly shortId: string;
  readonly answer: string;
  readonly note?: string | undefined;
  readonly turnKey: string;
}) {
  const work = await openWorkOf(input.conversationId);
  const named = work.filter(
    (row) => row.id.startsWith(input.shortId) && row.userId === input.userId
  );
  // The job they named, or the part of it that is asking.
  const asking = named
    .flatMap((row) =>
      row.status === "waiting_approval"
        ? [row]
        : work.filter(
            (part) =>
              part.rootId === row.id && part.status === "waiting_approval"
          )
    )
    .find((row) => row.question?.interactionId !== undefined);
  const question = asking?.question;
  // Before the live link, the choice they named (F34).
  if (
    asking &&
    question?.kind === "takeover" &&
    (question.options?.length ?? 0) > 0
  ) {
    const picked = choiceInWords(input.answer, question.options ?? []);
    if (!picked) {
      return {
        answered: false,
        note: `Say which they chose: ${(question.options ?? []).map(({ label }) => label).join(", ")}.`,
      };
    }
    const chosen = await chooseLiveHandoff(
      input.to,
      asking,
      picked.id,
      `task-words:${input.turnKey}:${asking.id}`
    );
    return chosen
      ? {
          answered: true,
          note: "The job has their choice and is going again. Say so in a few words.",
        }
      : {
          answered: false,
          note: nothingWaitingNote,
        };
  }
  if (!asking || !question?.interactionId || question.kind === "takeover") {
    return {
      answered: false,
      note: `${nothingWaitingNote} If they want the job changed, use adjust_task.`,
    };
  }
  const said = input.answer.trim();
  const note = input.note?.trim() === "" ? undefined : input.note?.trim();
  let optionId: string | undefined;
  let text = note;
  let typeThemselves = false;
  if (
    question.kind === "approval" &&
    question.tool === shareDetailsTool &&
    typeThemselvesWords.test(`${said} ${note ?? ""}`)
  ) {
    optionId = DENY_OPTION_ID;
    typeThemselves = true;
  } else if (question.kind === "approval") {
    if (approvalAnswerIn(said) === "deny" || note !== undefined) {
      optionId = DENY_OPTION_ID;
      text = note ?? text;
    } else {
      return {
        answered: false,
        note: "A yes to this has to be theirs: tell them to tap Yes under the job's question, or to reply yes to it.",
      };
    }
  } else {
    const options = question.options ?? [];
    const lower = said.toLowerCase();
    const byPlace = /^\d+$/u.test(lower)
      ? options[Number(lower) - 1]
      : undefined;
    const picked =
      byPlace ?? options.find((option) => option.label.toLowerCase() === lower);
    optionId = picked?.id ?? "";
    text = picked ? note : [said, note].filter(Boolean).join(" ");
    if (!picked && text === "") {
      return {
        answered: false,
        note: "Say which of its options they chose, or what they said to it.",
      };
    }
  }
  const passed = await passAnswer(
    input.to,
    asking,
    {
      interactionId: question.interactionId,
      optionId,
      // "Type them myself" in a seed's words; otherwise what the coordinator passed of their words,
      // a listed leftover's (registry batch 7b, PRG235).
      words: typeThemselves
        ? await typeThemselvesAnswer(asking)
        : text === undefined
          ? undefined
          : leftoverAnswer("PRG235", text.slice(0, 400)),
    },
    `task-words:${input.turnKey}:${asking.id}`
  );
  return passed
    ? {
        answered: true,
        note: "The job has their answer and is going again. Say so in a few words.",
      }
    : {
        answered: false,
        note: nothingWaitingNote,
      };
}

/** The buttons a question goes with, each keyed to this job and this question (LM9). */
function questionButtons(
  taskId: string,
  open: Interaction,
  words: {
    readonly yes: string;
    readonly no: string;
    readonly typeThemselves: string;
  }
): readonly ChoiceOption[] {
  if (open.request.kind === "approval") {
    return [
      { id: answerKey(taskId, open.interactionId, "y"), label: words.yes },
      { id: answerKey(taskId, open.interactionId, "n"), label: words.no },
      // A details question has a third answer: they type them in the live view (F34).
      ...(open.call?.name === shareDetailsTool
        ? [
            {
              id: answerKey(taskId, open.interactionId, typeThemselvesPlace),
              label: words.typeThemselves,
            },
          ]
        : []),
    ];
  }
  return (open.request.options ?? []).slice(0, 10).map((option, index) => ({
    id: answerKey(taskId, open.interactionId, index),
    label: option.label,
  }));
}

/**
 * What a worker or a scheduled run is told once the turn waiting on its held question was stopped
 * (TKA2, TKA3): no answer is coming, finish with what you have. A seed's words.
 */
export function questionHeldNoteOf(prompts: RegistryView): RegisteredText {
  return prompts.text("message/worker.question-held");
}

/**
 * A worker's question put to its person, or held (decision RSA81, TKA2): `held` only where the exit
 * check held it, so the worker's own hook stops the turn waiting on it and the worker goes on
 * without that answer (`agent/hooks/task-run.ts`), never left waiting on a question nobody was
 * sent. Anything else that asks nothing (a takeover, a job no longer running) is not held.
 */
export async function askAboutWorker(
  worker: TaskWorkerIdentity,
  open: Interaction
): Promise<{ readonly held: boolean }> {
  const notHeld = { held: false } as const;
  // A `hand_to_person` question is a takeover: a link opens, and no words with options go out.
  if (await offerLiveHandoff(worker, open)) return notHeld;
  const task = await readTask(db, worker.taskId);
  if (task?.status !== "running") return notHeld;
  const asked = open.request.options ?? [];
  // The exit check (RSA81): a question the worker words, and its options, in a job holding a read
  // whose own words steer, is put to the judge's own test before it is asked. One the steering
  // explains is never sent: the job goes on to its own end without that answer (the closed side).
  // A check that came to no verdict, its own time run out included, is asked once more before the
  // question is held (TKA1). An approval's words are ours, with the values the tool shows, and are
  // not asked here.
  if (open.request.kind !== "approval") {
    const pieces = [open.request.prompt, ...asked.map(({ label }) => label)];
    // A record that cannot be read is no check: read once more, then the question is held, as no
    // answer holds it.
    const readEvidence = () => evidenceOfTask(db, task.id);
    const evidence = await readEvidence()
      .catch(readEvidence)
      .catch((cause: unknown) => {
        logFailure("question evidence", cause);
        return undefined;
      });
    if (evidence === undefined) return { held: true };
    const explained = await exitResultAskedAgain({
      market: task.market,
      subject: task.subjectHash,
      traceId: task.traceId,
      request: task.request,
      evidence,
      taskId: task.id,
      pieces,
      where: "ask",
    });
    if (pieces.some((piece) => explained.has(piece))) return { held: true };
  }
  const moved = await moveTask(db, {
    taskId: task.id,
    to: "waiting_approval",
    now: Date.now(),
    question: {
      interactionId: open.interactionId,
      kind: open.request.kind === "approval" ? "approval" : "question",
      prompt: open.request.prompt,
      // What kind of answer it takes: a details question takes a third (F34).
      tool: open.call?.name,
      options:
        asked.length > 0
          ? asked.map(({ id, label }) => ({ id, label }))
          : undefined,
    },
  });
  if (!moved) return notHeld;
  const row = await readConversationForProactive(db, task.conversationId);
  const channel = channelIdSchema.safeParse(row?.channel);
  if (!row || !channel.success) return notHeld;
  const conversation = {
    channel: channel.data,
    conversationId: row.providerConversationId,
    deliveryHint: row.deliveryHint ?? undefined,
  };
  const { plane } = await productionComposition.source.effective();
  const capabilities = await productionComposition
    .stackFor(task.market)
    .channel.capabilities(conversation, {
      market: task.market,
      signal: AbortSignal.timeout(5000),
      correlationHash: task.subjectHash,
    })
    .catch(() => undefined);
  const buttons =
    capabilities?.choices.support === "native"
      ? questionButtons(task.id, open, {
          yes: plane.copy.tasks.buttonYes,
          no: plane.copy.tasks.buttonNo,
          typeThemselves: plane.copy.tasks.buttonTypeThemselves,
        })
      : [];
  const text = [
    open.request.prompt,
    buttons.length === 0 && asked.length > 0
      ? asked.map(({ label }) => label).join(" / ")
      : undefined,
  ]
    .filter(Boolean)
    .join("\n");
  // One message: a question has to be read whole, because what they answer is what it says.
  const { bubbles } =
    buttons.length > 0
      ? { bubbles: [open.request.prompt] }
      : composeBubbles(text, "whole");
  await sendOwed({
    conversationId: task.conversationId,
    conversation,
    market: task.market,
    subjectHash: task.subjectHash,
    key: taskAskKey(task.id, open.interactionId),
    body: [open.request.prompt, ...asked.map(({ label }) => label)]
      .filter(Boolean)
      .join("\n"),
    bubbles,
    options: buttons.length > 0 ? buttons : undefined,
    threadTo: task.originMessageId ?? undefined,
  });
  cardKnows(moved);
  return notHeld;
}
