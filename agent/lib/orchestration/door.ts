/**
 * Words and taps about their errands, read with no model and answered at once, and nothing about
 * them is kept (decisions ER2 to ER5): "status" and "what are you working on?" list every errand by
 * its #n; "cancel #2", "pause #3", "resume #3", "cancel the Tokyo one" and "keep going" act on one;
 * "cancel that" stops the job under way, or a routine's run when that is all there is; and a tap on
 * an errand's or an offer's button does what it shows. It only takes this much when something of
 * theirs is carried: with nothing, these are just words, and a model reads them as anything else. A
 * whole message from the person who owns the work, on a way of reaching them that proves it was
 * them. A status asked a moment before another message is answered in that message's one reply
 * (GAP-57), and a swipe-reply to an errand's or an offer's message is linked to it for the turn.
 */
import { languageKeyOf } from "@core/turn/language";
import type { ScheduleToFn } from "eve/schedules";
import type { ChannelDoor } from "@compose/door";
import { productionComposition } from "@compose/production";
import { progressOfJobs } from "@agent/lib/compute/workspace/records";
import {
  errandByHandle,
  errandHasEnded,
  inboundRef,
  readErrandKey,
  readOfferAnswerKey,
} from "@core/errands/model";
import type { ErrandView } from "@core/errands/model";
import {
  errandLine,
  errandList,
  errandNamed,
  errandStatusLines,
  readErrandWords,
} from "@core/errands/words";
import type { ErrandVerb } from "@core/errands/words";
import { jobLeftLine } from "@core/living/job";
import { readOfferKey, readWorkKey } from "@core/living/keys";
import type { ChannelEvent, InboundMessage } from "@core/ports/channel";
import {
  lastSaidWasAboutWork,
  readTaskCommand,
} from "@core/orchestration/words";
import { fillName, senderIsProven } from "@core/turn/entry";
import { personZone } from "@core/turn/timezone/person";
import { db } from "@db";
import { errandOfThread, hasErrandThreads } from "@db/services/board";
import {
  askedForStatus,
  claimStatusAsk,
  linkMessage,
  outboundKeyOf,
  statusAskTaken,
} from "@db/services/errands";
import {
  findChannelIdentity,
  lastOutboundKey,
  newestInboundId,
} from "@db/services/messaging";
import {
  closeOffer,
  isPlanOffer,
  offerByShortId,
  offerOnMessage,
  takeOffer,
} from "@db/services/offers";
import { claimDoorEvent } from "@db/services/onboarding";
import {
  runningRoutinesOf,
  stopScheduledRun,
} from "@db/services/scheduled-agent-jobs";
import {
  conversationIdFor,
  openTasksOfConversation,
  readTask,
} from "@db/services/tasks";
import type { TaskRow } from "@db/services/tasks";
import { senderMayAnswer } from "../channel-signals";
import { answerChainOffer, chainOfferDeclined } from "../errands/chain-events";
import { controlErrand, stopRoutineRun } from "../errands/control";
import { errandsOf } from "../errands/views";
import type { ErrandOwner } from "../errands/views";
import { sendOwed } from "../messaging/delivery";
import { subjectHash } from "../messaging/subject";
import { logFailure, traceMetric } from "../messaging/trace";
import { answerWorkByKey } from "./approvals";
import { cancelTasks } from "./start";
import { stopSecondLooksFor } from "./second-look";
import { jobCardOf, jobViewOf } from "./status";

type ChoiceEvent = Extract<ChannelEvent, { readonly type: "choice.in" }>;

/** How long a status waits for a message sent with it, whose one reply then says it (GAP-57). */
const statusTogetherMs = 600;
/** How long a turn has to take a status that a message right behind it brought. */
const statusTakenWithinMs = 6000;

function fill(template: string, values: Readonly<Record<string, string>>) {
  return template.replaceAll(
    /\{\{(\w+)\}\}/gu,
    (whole, name: string) => values[name] ?? whole
  );
}

function sleep(ms: number) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms).unref();
  });
}

/** A task id an outbound key of ours names: a job's first line, its result, its own messages. */
function taskOfKey(key: string | null | undefined) {
  if (!key) return undefined;
  return (
    /:reply:task-([0-9a-f-]{36})$/u.exec(key)?.[1] ??
    /(?:^|:)result:([0-9a-f-]{36})$/u.exec(key)?.[1] ??
    /^task:([0-9a-f-]{36}):/u.exec(key)?.[1] ??
    /:reply:errand-([0-9a-f-]{36})$/u.exec(key)?.[1]
  );
}

/**
 * They swiped to reply to a message of an errand's, or of an offer's: the turn hears which, and the
 * offer reader takes that offer, whichever was said last. Never throws.
 */
async function linkReply(
  conversationId: string,
  event: InboundMessage,
  errands: readonly ErrandView[]
) {
  const replied = event.repliesToMessageId;
  if (replied === undefined) return undefined;
  try {
    const target = await outboundKeyOf(db, {
      conversationId,
      providerMessageId: replied,
    });
    if (!target) return undefined;
    const offer = await offerOnMessage(db, {
      conversationId,
      messageKey: target.key,
      turnKey: target.turnKey,
      now: Date.now(),
    });
    const taskId = taskOfKey(target.key);
    const task = taskId ? await readTask(db, taskId) : undefined;
    const errand =
      errands.find(
        (one) => one.kind === "job" && one.sourceId === (task?.rootId ?? taskId)
      ) ?? errands.find((one) => one.id === taskId);
    await linkMessage(db, {
      conversationId,
      ref: inboundRef(event.conversation.channel, event.eventId),
      errandId: errand?.id,
      offerId: offer?.id,
      role: "reply",
      now: Date.now(),
    });
    return errand;
  } catch (cause) {
    logFailure("errand reply link", cause);
    return undefined;
  }
}

/**
 * A message inside an errand's own topic (BD5) is about that errand: linked for the turn, so the
 * note names it and "cancel that" there means it (decision XA7). Never throws.
 */
async function linkTopic(
  conversationId: string,
  event: InboundMessage,
  errands: readonly ErrandView[]
) {
  const threadId = event.conversation.threadId;
  if (threadId === undefined) return undefined;
  try {
    // A topic is linked to its errand a moment after it opens: a message sent into it in that
    // moment looks once more before it goes on unlinked (wave 7 leftover 6, CH13).
    const found = await errandOfThread(db, { conversationId, threadId });
    const errandId =
      found ??
      ((await hasErrandThreads(db, conversationId))
        ? await new Promise<void>((resolve) => {
            setTimeout(resolve, topicLinkWaitMs).unref();
          }).then(() => errandOfThread(db, { conversationId, threadId }))
        : undefined);
    const errand = errands.find(({ id }) => id === errandId);
    if (!errand) return undefined;
    await linkMessage(db, {
      conversationId,
      ref: inboundRef(event.conversation.channel, event.eventId),
      errandId: errand.id,
      role: "topic",
      now: Date.now(),
    });
    return errand;
  } catch (cause) {
    logFailure("errand topic link", cause);
    return undefined;
  }
}

/** How long a message in a topic waits for the topic's link to its errand, once. */
const topicLinkWaitMs = 1500;

/** A message in a topic that is no words for the door: linked to its errand for its turn. */
async function linkTopicOf(door: ChannelDoor, event: InboundMessage) {
  const person = await doorPerson(door, event).catch(() => undefined);
  if (!person) return;
  const errands = await errandsOf(person.owner, { adopt: false }).catch(
    (): readonly ErrandView[] => []
  );
  await linkTopic(person.owner.conversationId, event, errands);
}

interface DoorPerson {
  readonly owner: ErrandOwner;
  readonly zone: string | undefined;
  readonly plane: Awaited<
    ReturnType<typeof productionComposition.source.effective>
  >["plane"];
}

/** Who this is, proven, and served here; nothing when any of that is not so. */
async function doorPerson(
  door: ChannelDoor,
  event: Pick<
    InboundMessage,
    "conversation" | "senderId" | "transport" | "verifiedPhone"
  >
): Promise<DoorPerson | undefined> {
  const channel = event.conversation.channel;
  const conversationId = await conversationIdFor(db, {
    channel,
    providerConversationId: event.conversation.conversationId,
  });
  if (!conversationId) return undefined;
  const identity = await findChannelIdentity(db, channel, event.senderId);
  if (!identity) return undefined;
  const { plane } = await productionComposition.source.effective();
  if (
    !senderIsProven(plane, {
      channel,
      transport: event.transport,
      verifiedPhone: event.verifiedPhone ?? identity.phoneE164 ?? undefined,
    })
  ) {
    return undefined;
  }
  const subject = subjectHash(channel, event.senderId);
  if (!(await senderMayAnswer(door, identity.market, channel, subject))) {
    return undefined;
  }
  return {
    owner: {
      conversationId,
      userId: identity.userId,
      channel,
      market: identity.market,
      subjectHash: subject,
    },
    zone: personZone(identity, Date.now()).zone,
    plane,
  };
}

/** They replied to something about one job, so that is the one they mean, else the newest. */
function whichToStop(
  open: readonly TaskRow[],
  repliedTo: string | undefined,
  all: boolean,
  replyErrand: ErrandView | undefined
) {
  if (all) return open;
  if (replyErrand?.kind === "job") {
    const named = open.filter(({ id }) => id === replyErrand.sourceId);
    if (named.length > 0) return named;
  }
  const quoted = repliedTo?.toLowerCase();
  const named = quoted
    ? open.filter(({ label }) => quoted.includes(label.toLowerCase()))
    : [];
  return named.length > 0 ? named : open.slice(0, 1);
}

const verbToAction: Readonly<
  Record<ErrandVerb, "pause" | "resume" | "cancel" | "keep_going">
> = {
  cancel: "cancel",
  pause: "pause",
  resume: "resume",
  keep_going: "keep_going",
};

/** Handled here, or left for everything else to read as words. */
export async function passTaskWords(input: {
  readonly door: ChannelDoor;
  readonly event: InboundMessage;
  readonly to: ScheduleToFn;
}): Promise<(() => Promise<void>) | undefined> {
  const { door, event, to } = input;
  if (
    event.forwarded === true ||
    event.attachments.length > 0 ||
    event.shared
  ) {
    // A photo or a voice note sent inside an errand's topic is about that errand too: linked for
    // its turn, whatever the turn makes of it (wave 7 leftover 6, CH13).
    if (event.conversation.threadId !== undefined) {
      await linkTopicOf(door, event);
    }
    return undefined;
  }
  const command = readTaskCommand(event.text);
  const words = command ? undefined : readErrandWords(event.text);
  // A swipe-reply, or a message inside an errand's topic, is linked for the turn whatever it says,
  // so it needs the errands too.
  if (
    !command &&
    !words &&
    event.repliesToMessageId === undefined &&
    event.conversation.threadId === undefined
  ) {
    return undefined;
  }
  const person = await doorPerson(door, event);
  if (!person) return undefined;
  const { owner, plane, zone } = person;
  const errands = await errandsOf(owner).catch((cause: unknown) => {
    logFailure("errands", cause);
    return [];
  });
  const replyErrand =
    (await linkReply(owner.conversationId, event, errands)) ??
    (await linkTopic(owner.conversationId, event, errands));
  if (!command && !words) return undefined;
  // "Stop" ends a second look of ours, queued or running, and nothing says its label: it is work
  // they never saw (SLK12). A look queues only once its job is done, so this comes before anything
  // that needs open work, and with nothing else open the turn goes on as it would have (SLK20).
  if (command?.kind === "cancel" && !command.vague) {
    await stopSecondLooksFor(
      { conversationIds: [owner.conversationId], by: "stop" },
      to
    );
  }
  const open = errands.filter(
    ({ state }) => !["done", "failed", "cancelled"].includes(state)
  );
  if (
    open.length === 0 &&
    !(words?.kind === "keep_going" || words?.kind === "by_handle")
  ) {
    return undefined;
  }
  const copy = plane.copy.errands;
  const say = async (text: string) => {
    await sendOwed({
      conversationId: owner.conversationId,
      conversation: event.conversation,
      market: owner.market,
      subjectHash: owner.subjectHash,
      key: `task-words:${event.eventId}`,
      body: text,
      bubbles: [text],
    });
  };
  if (command?.kind === "status") {
    // In the language they asked in, times said its way (CV-7, decision KB9).
    const language = languageKeyOf(event.text);
    return answerStatus({ owner, plane, zone, errands, say, language });
  }
  if (words) {
    return actOnWords({
      owner,
      plane,
      event,
      errands,
      open,
      words,
      replyErrand,
      to,
      say,
    });
  }
  if (!command) return undefined;
  // "cancel that": the job under way, or with none, a routine's run under way (leftover 4).
  const tasks = await openTasksOfConversation(db, owner.conversationId, {
    shown: true,
  });
  const mine = tasks.filter(({ userId }) => userId === owner.userId);
  const routines = await runningRoutinesOf(
    owner.channel,
    owner.conversationId
  ).catch((): readonly [] => []);
  if (mine.length === 0) {
    const running = open.filter(
      (errand) => errand.kind === "routine" && errand.runningRun !== undefined
    );
    if (
      running.length === 0 ||
      (command.vague && !(await aboutWork(owner, event, [])))
    ) {
      return undefined;
    }
    return async () => {
      const lines = await Promise.all(
        (command.all ? running : running.slice(0, 1)).map((errand) =>
          stopRoutineRun({ errand, copy })
        )
      );
      traceMetric("errand.control", 1, {
        market: owner.market,
        kind: "routine",
        outcome: "cancel",
      });
      await say(fillName(plane, lines.filter(Boolean).join("\n")));
    };
  }
  // "nvm" with work running could be about anything else they said. It stops work when they
  // replied to that work, or when the work was the last thing said; otherwise a model reads it.
  if (command.vague && !(await aboutWork(owner, event, mine, replyErrand))) {
    return undefined;
  }
  const stopping = whichToStop(mine, event.repliesTo, command.all, replyErrand);
  // How far a long job inside each had got, from its own record, read before it stops (XH9).
  const got = await progressOfJobs(
    productionComposition.stackFor(owner.market).blob,
    owner.conversationId,
    stopping.map(({ id }) => id),
    {
      market: owner.market,
      signal: AbortSignal.timeout(5000),
      correlationHash: owner.subjectHash,
    }
  ).catch(() => new Map<string, string>());
  await cancelTasks(
    to,
    stopping.map(({ id }) => id),
    "asked"
  );
  if (command.all) {
    for (const routine of routines) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- A chat's few runs, each guarded.
      await stopScheduledRun(routine.runId).catch((cause: unknown) => {
        logFailure("routine stop", cause);
      });
    }
  }
  return async () => {
    const stoppedErrands = stopping.map((task) => ({
      ...(errands.find(
        (one) => one.kind === "job" && one.sourceId === task.id
      ) ?? { handle: 0, label: task.label }),
      progress: got.get(task.id),
    }));
    const left = open.filter(
      (errand) =>
        errand.kind === "job" &&
        !stopping.some(({ id }) => id === errand.sourceId) &&
        (errand.state === "running" || errand.state === "waiting")
    );
    const stopped =
      command.all && mine.length > 1
        ? plane.copy.tasks.cancelledAll
        : stoppedErrands
            .map((errand) =>
              errand.handle > 0
                ? errand.progress === undefined
                  ? errandLine(copy.cancelled, errand)
                  : errandLine(copy.cancelledAt, errand, {
                      progress: errand.progress,
                    })
                : fill(plane.copy.tasks.cancelled, { label: errand.label })
            )
            .join(" ");
    const goingOn =
      left.length > 0 && !command.all
        ? fill(copy.stillGoing, { list: errandList(left) })
        : undefined;
    traceMetric("errand.control", 1, {
      market: owner.market,
      kind: "job",
      outcome: "cancel",
    });
    await say(fillName(plane, [stopped, goingOn].filter(Boolean).join("\n")));
  };
}

/** Whether "nvm" is about their work: a reply to it, or work the last thing we said. */
async function aboutWork(
  owner: ErrandOwner,
  event: InboundMessage,
  open: readonly TaskRow[],
  replyErrand?: ErrandView
) {
  if (replyErrand) return true;
  const quoted = event.repliesTo?.toLowerCase();
  return (
    (quoted !== undefined &&
      open.some(({ label }) => quoted.includes(label.toLowerCase()))) ||
    lastSaidWasAboutWork(
      await lastOutboundKey(db, owner.conversationId).catch(() => undefined)
    )
  );
}

/**
 * "status": one message listing every open errand by its #n (I-07, I-08). It waits a moment for a
 * message sent with it, and if one comes, that message's one reply says where things stand as well
 * (GAP-57, acceptance test 4); if nothing takes it within a few seconds, it goes from here after all.
 */
function answerStatus(input: {
  readonly owner: ErrandOwner;
  readonly plane: DoorPerson["plane"];
  readonly zone: string | undefined;
  readonly errands: readonly ErrandView[];
  readonly say: (text: string) => Promise<void>;
  readonly language?: string | undefined;
}) {
  const { owner, plane, zone } = input;
  return async () => {
    const asked = await askedForStatus(db, {
      conversationId: owner.conversationId,
      now: Date.now(),
    }).catch(() => undefined);
    const before = await newestInboundId(db, owner.conversationId).catch(
      () => 0n
    );
    if (asked !== undefined) {
      await sleep(statusTogetherMs);
      const newer =
        (await newestInboundId(db, owner.conversationId).catch(() => before)) >
        before;
      if (newer) {
        const until = Date.now() + statusTakenWithinMs;
        /* oxlint-disable eslint/no-await-in-loop -- Watching for the turn that takes it. */
        while (Date.now() < until) {
          if (await statusAskTaken(db, asked).catch(() => false)) return;
          await sleep(250);
        }
        /* oxlint-enable eslint/no-await-in-loop */
      }
      const mine = await claimStatusAsk(db, {
        conversationId: owner.conversationId,
        by: "door",
        id: asked,
        now: Date.now(),
      }).catch(() => true);
      if (!mine) return;
    }
    // Read again now: what a moment ago said may have moved.
    const errands = await errandsOf(owner, { adopt: false }).catch(
      () => input.errands
    );
    const lines = jobsFirst(
      errands,
      Date.now(),
      zone,
      plane.copy.errands,
      input.language
    );
    if (lines.length === 0) return;
    traceMetric("errand.control", 1, {
      market: owner.market,
      kind: "status",
      outcome: "status",
    });
    await input.say(fillName(plane, lines.join("\n")));
  };
}

/** The most lines a status answer holds, a fold of watches included. */
const mostStatusAnswerLines = 8;

/**
 * "status?" with a job under way: the jobs first, what else is carried after, and the watches
 * folded into one count at the end (S05, where two watches came before the job asked about). With
 * one job and only watches beside it, that is one sentence. With no job going, or in a language
 * whose status lines are its own, the lines are as `errandStatusLines` gives them.
 */
function jobsFirst(
  errands: readonly ErrandView[],
  now: number,
  zone: string | undefined,
  copy: DoorPerson["plane"]["copy"]["errands"],
  language: string | undefined
): readonly string[] {
  const open = errands
    .filter(({ state }) => !errandHasEnded(state))
    .toSorted((a, b) => a.handle - b.handle);
  const jobs = open.filter(({ kind }) => kind === "job");
  const inEnglish =
    language === undefined || !Object.hasOwn(copy.statusIn, language);
  if (jobs.length === 0 || !inEnglish) {
    return errandStatusLines(errands, now, zone, copy, language);
  }
  const watches = open.filter(
    ({ kind, state }) => kind === "watch" && state === "watching"
  );
  const rest = open.filter(
    (errand) => errand.kind !== "job" && !watches.includes(errand)
  );
  const lineOf = (errand: ErrandView) =>
    errandStatusLines([errand], now, zone, copy, language)[0] ?? "";
  const lines = [...jobs, ...rest].map(lineOf).filter((line) => line !== "");
  const count = String(watches.length);
  if (watches.length > 0 && lines.length === 1) {
    const beside =
      watches.length === 1
        ? copy.statusWatchBeside
        : copy.statusWatchesBeside.replaceAll("{{count}}", count);
    return [`${lines[0] ?? ""}, ${beside}.`];
  }
  const room = mostStatusAnswerLines - (watches.length > 0 ? 1 : 0);
  const shown =
    lines.length <= room
      ? lines
      : [
          ...lines.slice(0, room - 1),
          copy.statusMore.replaceAll(
            "{{count}}",
            String(lines.length - (room - 1))
          ),
        ];
  if (watches.length === 0) return shown;
  return [
    ...shown,
    watches.length === 1
      ? copy.statusWatchLast1
      : copy.statusWatchesLast.replaceAll("{{count}}", count),
  ];
}

/**
 * The one open part of a job of several whose own label holds every word of the name, with no
 * whole errand answering to it as well; nothing otherwise.
 */
function partNamed(open: readonly ErrandView[], name: string) {
  const parts = open.flatMap((errand) =>
    errand.kind === "job" && errand.steps && errand.steps.length > 1
      ? errand.steps
          .filter(({ state }) => state === "running" || state === "waiting")
          .map((step) => ({ errand, place: step.place, label: step.label }))
      : []
  );
  const part = errandNamed(parts, name);
  if (!part) return undefined;
  const whole = errandNamed(open, name);
  // "the LLC one" with an errand of its own that says LLC is that errand, not a part of another.
  return whole && whole.id !== part.errand.id ? undefined : part;
}

/** "cancel #2", "pause the fare watch", "keep going": the one errand they named, or the model's. */
async function actOnWords(input: {
  readonly owner: ErrandOwner;
  readonly plane: DoorPerson["plane"];
  readonly event: InboundMessage;
  readonly errands: readonly ErrandView[];
  readonly open: readonly ErrandView[];
  readonly words: NonNullable<ReturnType<typeof readErrandWords>>;
  readonly replyErrand: ErrandView | undefined;
  readonly to: ScheduleToFn;
  readonly say: (text: string) => Promise<void>;
}): Promise<(() => Promise<void>) | undefined> {
  const { owner, plane, words, errands, open, event } = input;
  const copy = plane.copy.errands;
  let errand: ErrandView | undefined;
  let action: "pause" | "resume" | "cancel" | "keep_going";
  let partPlace: number | undefined;
  if (words.kind === "keep_going") {
    action = "keep_going";
    errand =
      (input.replyErrand?.mayKeepGoing === true
        ? input.replyErrand
        : undefined) ??
      errands
        .filter((one) => one.mayKeepGoing === true)
        .toSorted((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0))[0];
    if (!errand) return undefined;
  } else if (words.kind === "by_handle") {
    action = verbToAction[words.verb];
    errand = errandByHandle(errands, words.handle);
    if (!errand) {
      // Older than what is shown, or never theirs: say so in fixed words, and nothing changes.
      return async () => {
        await input.say(
          fillName(
            plane,
            fill(copy.noSuchHandle, { handle: `#${String(words.handle)}` })
          )
        );
      };
    }
    // "resume #2" on a job that stopped short picks it up where it got to.
    if (action === "resume" && errand.mayKeepGoing === true)
      action = "keep_going";
  } else {
    action = verbToAction[words.verb];
    // One part of a job of several, named by its own words ("cancel the Tokyo one" when one job
    // holds a Tokyo part and an LLC part), stops only that part.
    const part = action === "cancel" ? partNamed(open, words.name) : undefined;
    if (part) {
      errand = part.errand;
      partPlace = part.place;
    } else {
      errand = errandNamed(
        action === "keep_going" ? errands : open,
        words.name
      );
    }
    if (!errand) return undefined;
  }
  const chosen = errand;
  const chosenAction = action;
  const chosenPart = partPlace;
  return async () => {
    const done = await controlErrand({
      owner,
      conversation: event.conversation,
      errand: chosen,
      action: chosenAction,
      part: chosenPart,
      to: input.to,
      copy,
      key: `task-words:${event.eventId}`,
    });
    traceMetric("errand.control", 1, {
      market: owner.market,
      kind: chosen.kind,
      outcome: done.done ? chosenAction : `${chosenAction}_not`,
    });
    // A restart said its own line under this key already.
    if (done.done && chosenAction === "keep_going") return;
    const left =
      chosenAction === "cancel" && done.done
        ? open.filter(
            (one) =>
              one.id !== chosen.id &&
              one.kind === "job" &&
              (one.state === "running" || one.state === "waiting")
          )
        : [];
    // A part stopped on its own leaves the job's other parts running, named by their own words.
    const otherParts =
      chosenPart === undefined || !done.done
        ? []
        : (chosen.steps ?? []).filter(
            (step) =>
              step.place !== chosenPart &&
              (step.state === "running" || step.state === "waiting")
          );
    const goingOn =
      otherParts.length > 0
        ? fill(copy.stillGoing, {
            list: otherParts.map(({ label }) => label).join(", "),
          })
        : left.length > 0
          ? fill(copy.stillGoing, { list: errandList(left) })
          : undefined;
    await input.say(
      fillName(plane, [done.line, goingOn].filter(Boolean).join("\n"))
    );
  };
}

/**
 * A tap on a button under a job's card or question (decision LM9), an errand's (ER3) or an offer's
 * (ER6): [Stop] stops that job, [What's left?] says where it is, a question's button answers it, an
 * errand's [Pause] [Resume] [Cancel] [Keep going] do what they say, and an offer's [No] closes it.
 * An offer's [Yes] and a pick are linked to that very offer and then read as the words they show.
 * Read with no model, from the person the work is for, and nothing about the tap is kept.
 */
export async function passWorkTap(input: {
  readonly door: ChannelDoor;
  readonly event: ChoiceEvent;
  readonly to: ScheduleToFn;
}): Promise<"handled" | "not_ours"> {
  const { door, event, to } = input;
  const errandKey = readErrandKey(event.optionId);
  const offerAnswer = readOfferAnswerKey(event.optionId);
  const pick = readOfferKey(event.optionId);
  if (errandKey || offerAnswer || pick !== undefined) {
    return passErrandOrOfferTap({
      door,
      event,
      to,
      errandKey,
      offerAnswer,
      pick,
    });
  }
  const key = readWorkKey(event.optionId);
  if (!key) return "not_ours";
  if (key.kind === "answer") {
    return (await answerWorkByKey({ door, event, key, to }))
      ? "handled"
      : "not_ours";
  }
  const channel = event.conversation.channel;
  const conversationId = await conversationIdFor(db, {
    channel,
    providerConversationId: event.conversation.conversationId,
  });
  if (!conversationId) return "not_ours";
  const identity = await findChannelIdentity(db, channel, event.senderId);
  if (!identity) return "not_ours";
  const { plane } = await productionComposition.source.effective();
  if (
    !senderIsProven(plane, {
      channel,
      transport: event.transport,
      verifiedPhone: identity.phoneE164 ?? undefined,
    })
  ) {
    return "not_ours";
  }
  const open = await openTasksOfConversation(db, conversationId);
  const task = open.find(
    (row) => row.id.startsWith(key.task) && row.userId === identity.userId
  );
  const subject = subjectHash(channel, event.senderId);
  const market = task?.market ?? identity.market;
  if (!(await senderMayAnswer(door, market, channel, subject))) {
    return "not_ours";
  }
  // A provider's retry of the same tap does the same once.
  if (!(await claimDoorEvent(db, channel, event.eventId))) return "handled";
  const copy = plane.copy.tasks;
  const say = (text: string) =>
    sendOwed({
      conversationId,
      conversation: event.conversation,
      market,
      subjectHash: subject,
      key: `task-tap:${event.eventId}`,
      body: text,
      bubbles: [text],
    });
  if (!task) {
    // It has ended since: its card says how, and a stop or a look has nothing left to act on. The
    // button was no question, so it hears that the job ended (FCV3).
    await say(copy.jobAlreadyEnded);
    return "handled";
  }
  if (key.kind === "stop") {
    await cancelTasks(to, [task.id], "asked");
    const left = open.filter((row) => row.id !== task.id);
    const stopped = fill(copy.cancelled, { label: task.label });
    const goingOn =
      left.length > 0
        ? fill(copy.stillGoing, {
            labels: left.map(({ label }) => label).join(", "),
          })
        : undefined;
    await say(fillName(plane, [stopped, goingOn].filter(Boolean).join("\n")));
    return "handled";
  }
  const living = await jobCardOf(task);
  const view = await jobViewOf(task, plane, living);
  await say(fillName(plane, jobLeftLine(view, Date.now(), copy)));
  return "handled";
}

async function passErrandOrOfferTap(input: {
  readonly door: ChannelDoor;
  readonly event: ChoiceEvent;
  readonly to: ScheduleToFn;
  readonly errandKey: ReturnType<typeof readErrandKey>;
  readonly offerAnswer: ReturnType<typeof readOfferAnswerKey>;
  readonly pick: number | undefined;
}): Promise<"handled" | "not_ours"> {
  const { door, event } = input;
  const person = await doorPerson(door, event);
  if (!person) return "not_ours";
  const { owner, plane, zone } = person;
  const copy = plane.copy.errands;
  // A chain's own [Start] or [Yes] is taken here in code, so a question of another kind waiting in
  // the chat cannot read its words as an answer to itself (8A, CH2).
  if (input.offerAnswer?.answer === "y") {
    const chained = await offerByShortId(db, {
      conversationId: owner.conversationId,
      shortId: input.offerAnswer.offer,
    });
    if (chained?.action === "chain") {
      if (!(await claimDoorEvent(db, owner.channel, event.eventId))) {
        return "handled";
      }
      const taken = await takeOffer(db, {
        offerId: chained.id,
        now: Date.now(),
      });
      const answered = taken
        ? await answerChainOffer({
            offer: chained,
            conversation: event.conversation,
            replyKey: `chain-tap:${event.eventId}`,
          }).catch((cause: unknown) => {
            logFailure("chain tap", cause);
            return "not_started" as const;
          })
        : "not_started";
      if (answered !== "started") {
        await sendOwed({
          conversationId: owner.conversationId,
          conversation: event.conversation,
          market: owner.market,
          subjectHash: owner.subjectHash,
          key: `errand-tap:${event.eventId}`,
          body: fillName(plane, copy.offerClosed),
          bubbles: [fillName(plane, copy.offerClosed)],
        });
      }
      return "handled";
    }
  }
  // A pick or a [Yes] is the words it shows, said to that very offer: the link is all this adds.
  if (input.pick !== undefined || input.offerAnswer?.answer === "y") {
    const offer =
      input.offerAnswer === undefined
        ? await offerOnTapped(owner.conversationId, event.message.messageId)
        : await offerByShortId(db, {
            conversationId: owner.conversationId,
            shortId: input.offerAnswer.offer,
          });
    if (offer) {
      await linkMessage(db, {
        conversationId: owner.conversationId,
        ref: inboundRef(event.conversation.channel, event.eventId),
        offerId: offer.id,
        errandId: offer.errandId ?? undefined,
        role: "tap",
        now: Date.now(),
      }).catch((cause: unknown) => {
        logFailure("offer tap link", cause);
      });
    }
    return "not_ours";
  }
  // A provider's retry of the same tap does the same once.
  if (!(await claimDoorEvent(db, owner.channel, event.eventId)))
    return "handled";
  const say = (text: string) =>
    sendOwed({
      conversationId: owner.conversationId,
      conversation: event.conversation,
      market: owner.market,
      subjectHash: owner.subjectHash,
      key: `errand-tap:${event.eventId}`,
      body: text,
      bubbles: [text],
    });
  if (input.offerAnswer?.answer === "n") {
    const offer = await offerByShortId(db, {
      conversationId: owner.conversationId,
      shortId: input.offerAnswer.offer,
    });
    const closed = offer
      ? await closeOffer(db, {
          offerId: offer.id,
          state: "declined",
          now: Date.now(),
        })
      : undefined;
    // Change under a comparison's plan asks what to change (SXSY2-10): their answer starts the job.
    const planPut = offer !== undefined && isPlanOffer(offer);
    await say(
      fillName(
        plane,
        closed
          ? planPut
            ? plane.copy.tasks.scopeChangeAsk
            : copy.offerDeclined
          : copy.offerClosed
      )
    );
    // A chain's [No] stops it there now, quietly: the line above is the one they get (8A, CH2).
    if (closed && offer?.action === "chain") {
      await chainOfferDeclined(offer).catch((cause: unknown) => {
        logFailure("chain declined", cause);
      });
    }
    return "handled";
  }
  const wanted = input.errandKey;
  if (!wanted) return "not_ours";
  const errands = await errandsOf(owner, { adopt: false });
  const errand = errandByHandle(errands, wanted.handle);
  if (!errand) {
    await say(
      fillName(
        plane,
        fill(copy.noSuchHandle, { handle: `#${String(wanted.handle)}` })
      )
    );
    return "handled";
  }
  if (wanted.action === "show") {
    const [line] = errandStatusLines([errand], Date.now(), zone, copy);
    await say(fillName(plane, line ?? errandLine(copy.ended, errand)));
    return "handled";
  }
  const done = await controlErrand({
    owner,
    conversation: event.conversation,
    errand,
    action: wanted.action,
    to: input.to,
    copy,
    key: `errand-tap:${event.eventId}`,
  });
  traceMetric("errand.control", 1, {
    market: owner.market,
    kind: errand.kind,
    outcome: done.done ? wanted.action : `${wanted.action}_not`,
  });
  if (!(done.done && wanted.action === "keep_going")) {
    await say(fillName(plane, done.line));
  }
  return "handled";
}

/** The offer on the message a button was under. */
async function offerOnTapped(
  conversationId: string,
  providerMessageId: string
) {
  const target = await outboundKeyOf(db, { conversationId, providerMessageId });
  if (!target) return undefined;
  return offerOnMessage(db, {
    conversationId,
    messageKey: target.key,
    turnKey: target.turnKey,
    now: Date.now(),
  });
}
