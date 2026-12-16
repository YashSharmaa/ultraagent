/**
 * After a turn, off the path a reply takes: what it left unfinished goes on the list of what is
 * being carried, what it finished or called off comes off it, and a closed list of how they like
 * to work is noted as worked out. A model's words here go through what the memory gate holds any
 * save to, and with nobody to ask, what would have been asked about is simply not kept. See
 * `core/memory/open-loops.ts`.
 */
import { productionComposition } from "@compose/production";
import { promptsFor } from "@agent/lib/registry/call";
import type { MemoryOperationContext } from "eve/memory";
import {
  learnedFromTheirWords,
  learnedNote,
  toneFromTheirWords,
} from "@core/memory/learned";
import {
  dueDayOf,
  loopId,
  openLoopMessages,
  openWorkInput,
  readOpenLoops,
  readOpenWork,
} from "@core/memory/open-loops";
import type { CarriedItem } from "@core/memory/open-loops";
import {
  calledOffListing,
  calledOffQuestion,
  momentCalledOffKey,
  momentLookBackKey,
  momentQuestions,
  readCalledOff,
  readMomentAnswers,
} from "@core/memory/moments";
import {
  openWorkArtifacts,
  openWorkCacheKey,
  openWorkQuestions,
} from "@core/turn/questions";
import { transcriptLineOf } from "@core/turn/context";
import { readMessage } from "@core/turn/triage";
import type { CompleteRequest } from "@core/ports/llm";
import { scanForCards } from "@core/safety/card-guard";
import { readsAsHealthFact } from "@core/safety/health";
import {
  errandHasEnded,
  labelsMatch,
  sharedLabelWords,
} from "@core/errands/model";
import type { ErrandView } from "@core/errands/model";
import { readsDayFirst } from "@core/actions/values";
import { ownEntry } from "@core/control-plane/decide";
import { db } from "@db";
import { jobLabelsOfTurn } from "@db/services/tasks";
import { createErrand, markErrandEnded } from "@db/services/errands";
import { addMemoryNotes, zoneOfWorkspace } from "@db/services/memory-documents";
import {
  conversationEnd,
  conversationThroughTurn,
  providerIdOfInbound,
} from "@db/services/messaging";
import { proactiveKeyPrefix } from "@db/services/proactive";
import {
  readWorkstream,
  recallWorkstreams,
  saveWorkstream,
} from "@db/services/workstreams";
import type { AccessScope } from "@shared/identity/access-scope";
import { turnPrompts } from "@agent/lib/registry/turn";
import { turnAttributes } from "@agent/lib/messaging/attributes";
import type { TurnAttributes } from "@agent/lib/messaging/attributes";
import { mayBeKeptUnasked } from "@agent/lib/messaging/taint";
import { currentTrace, logFailure } from "@agent/lib/messaging/trace";
import { errandsOf } from "@agent/lib/errands/views";
import { sameAskAsJob } from "@agent/lib/errands/same-ask";
import type { ErrandOwner } from "@agent/lib/errands/views";
import {
  markMomentCalledOff,
  markMomentsEndedBy,
  momentsOnFor,
  momentsToCallOff,
} from "@agent/lib/memory/moments";
import type { KeptMoment } from "@db/services/moments";
import { keepSpottedMoment } from "@agent/lib/memory/occasions";

const lookBackLines = 12;
/**
 * How far past the lines it read the fence looks again, so a person who goes on talking while the
 * model reads does not move what it read out of sight. Past that, nothing is kept this time, and
 * the next turn's look back reads again.
 */
const fenceLines = 60;
const replyTokens = 300;
const lookTimeoutMs = 20_000;
/** Off the path a reply takes, so it can wait longer than triage, and a late one runs the model. */
const openWorkMs = 2_000;
/**
 * With moments asked as well. A late answer to the open-work questions only runs the model, but a
 * late one about a moment loses it, and nobody waits on this, so it waits longer.
 */
const withMomentsMs = 6_000;

async function askModel(
  turn: TurnAttributes,
  messages: CompleteRequest["messages"]
) {
  const { text } = await productionComposition
    .stackFor(turn.market)
    .llm.complete(
      {
        route: "memory",
        messages,
        maxOutputTokens: replyTokens,
        // A group's look back stays on OpenAI alone, as its turn does (BV1, MFA5).
        inGroup: turn.inGroup === true,
      },
      {
        market: turn.market,
        signal: AbortSignal.timeout(lookTimeoutMs),
        correlationHash: turn.subjectHash,
        trace: currentTrace(),
      }
    );
  return text;
}

/**
 * The decision model first: most exchanges leave nothing, and then no larger model runs. Where
 * moments are on, the same request asks whether something is coming up in their life (D).
 */
async function askOpenWork(
  turn: TurnAttributes,
  input: {
    readonly carried: readonly CarriedItem[];
    readonly lines: readonly string[];
  },
  withMoments: boolean,
  /** Their moments still to come, asked about in the same request: is one called off (F13)? */
  comingUp: readonly KeptMoment[] = []
) {
  try {
    const listing =
      comingUp.length > 0 ? calledOffListing(comingUp) : undefined;
    // A registry this process cannot read fails the look as a failed call does.
    const prompts = await turnPrompts(turn);
    const questions = [
      ...openWorkQuestions(prompts),
      ...(withMoments ? momentQuestions(prompts) : []),
      ...(withMoments && listing !== undefined
        ? [calledOffQuestion(prompts)]
        : []),
    ];
    const result = await productionComposition.stackFor(turn.market).llm.decide(
      {
        route: "triage",
        family: "message",
        channel: turn.channel,
        input: openWorkInput({
          ...input,
          comingUp: withMoments ? listing : undefined,
        }),
        questions,
        oneJudgment: questions,
        promptCacheKey: withMoments
          ? listing === undefined
            ? momentLookBackKey(prompts)
            : momentCalledOffKey(prompts)
          : prompts.cacheKeyOf(openWorkCacheKey, openWorkArtifacts),
      },
      {
        market: turn.market,
        signal: AbortSignal.timeout(withMoments ? withMomentsMs : openWorkMs),
        correlationHash: turn.subjectHash,
        trace: currentTrace(),
      }
    );
    return result.answers;
  } catch (cause) {
    logFailure("open work", cause);
    return undefined;
  }
}

async function closeLoop(input: {
  readonly scope: AccessScope;
  readonly key: string;
  readonly id: string;
  readonly status: "completed" | "cancelled";
  readonly operationId: string;
  readonly sessionId: string;
}) {
  const { scope, key, id, status } = input;
  const current = await readWorkstream(scope, key, id);
  if (!current?.content) return;
  await saveWorkstream(
    scope,
    key,
    {
      id,
      expectedRevision: current.revision,
      content: { ...current.content, status },
    },
    `${input.operationId}:${id}`,
    input.sessionId
  );
}

/** A loose end of its own, and not an errand the list showed beside them. */
function ownLoop(id: string) {
  return !id.startsWith("errand-");
}

/** A loose end's errand source: its workstream, in its workspace. */
function loopSource(scope: AccessScope, id: string) {
  return `${scope.workspaceId}:${id}`;
}

async function endLoopErrand(
  errand: ErrandView | undefined,
  outcome: "done" | "cancelled"
) {
  if (!errand || errandHasEnded(errand.state)) return;
  await markErrandEnded(db, {
    errandId: errand.id,
    outcome,
    now: Date.now(),
  }).catch((cause: unknown) => {
    logFailure("loop errand", cause);
  });
}

/** How long after a job ends a loose end with its name is still that job, not new work. */
const recentlyEndedMs = 30 * 60_000;

/**
 * Whether this loose end is an errand of theirs already, read again now, since the reading took
 * seconds and a job can start, end or be called off meanwhile: a job, a watch or a reminder by
 * that name, under way or just ended, or an open loose end by it. The live runs made a second
 * errand beside a job each time the reading worded it differently ("Delhi Sydney Friday flight"
 * beside "Delhi to Sydney Friday flight"), and one for a job cancelled while it read (XB5).
 */
async function alreadyAnErrand(
  owner: ErrandOwner,
  loop: { readonly title: string; readonly waiting: boolean },
  turnKey: string,
  rows: readonly {
    readonly direction: string;
    readonly idempotencyKey: string | null;
  }[]
) {
  const now = Date.now();
  const errands = await errandsOf(owner, { adopt: false }).catch(
    (): readonly ErrandView[] => []
  );
  if (
    errands.some(
      (errand) =>
        labelsMatch(errand.label, loop.title) &&
        (!errandHasEnded(errand.state) ||
          (errand.kind !== "loop" &&
            (errand.endedAt ?? 0) >= now - recentlyEndedMs))
    )
  ) {
    return true;
  }
  // What waits on them for a job's own hand-back, the last thing of ours they have not answered,
  // is that job's ("Savings interest rates" after "SBI, HDFC and ICICI savings rates" ended on
  // "Want the rest?", gt-chat's triage): the job's row holds the rest and its offer, so it is not
  // a loose end of its own, shown as waiting on them beside the finished job (OWN209).
  // Two shared words only pick which job is read (OWN234): it is that job's on the decision
  // layer's clear yes that it is the hand-back's own question or offer, so something else they owe
  // about the same matter ("Send Delhi flight booking reference" beside "Delhi flight options") is
  // kept.
  if (loop.waiting) {
    return isSameAskAsOneOf(
      owner,
      loop,
      turnKey,
      errands
        .filter(
          (errand) =>
            errand.kind === "job" &&
            sharedLabelWords(errand.label, loop.title) >= 2 &&
            handBackUnanswered(rows, errand.sourceId)
        )
        .map(({ label }) => label)
    );
  }
  // The assistant's own next step on the turn that started a job, sharing two of its words, may be
  // that job: "Savings rate comparison" read after "Compare SBI, HDFC and ICICI savings rates" was
  // started. Two words only pick the job read; it is that job's on the decision layer's clear yes
  // (OWN234), so "Send Delhi flight receipt to accountant" beside the job "Delhi Friday flight" is
  // kept as its own promise. Something they owe from the same turn stays theirs.
  const started = await jobLabelsOfTurn(db, {
    conversationId: owner.conversationId,
    turnKey,
  }).catch((): readonly string[] => []);
  return isSameAskAsOneOf(
    owner,
    loop,
    turnKey,
    started.filter((label) => sharedLabelWords(label, loop.title) >= 2)
  );
}

/** The jobs a loose end may be read beside, at most this many, so a reading stays one or two calls. */
const mostJobsRead = 3;

/** Whether the decision layer clearly says the loose end is one of these jobs' own ask (OWN234). */
async function isSameAskAsOneOf(
  owner: ErrandOwner,
  loop: { readonly title: string; readonly waiting: boolean },
  turnKey: string,
  jobs: readonly string[]
) {
  const answers = await Promise.all(
    [...new Set(jobs)].slice(0, mostJobsRead).map((job) =>
      sameAskAsJob({
        job,
        looseEnds: [
          { label: loop.title, waitingOn: loop.waiting ? "them" : "us" },
        ],
        market: owner.market,
        channel: owner.channel,
        subjectHash: owner.subjectHash,
        turnKey,
      })
    )
  );
  return answers.some(([same]) => same === true);
}

/**
 * Whether a job's hand-back, a line keyed by code to its root (`proactive:result:<root id>`, the
 * result's words and the pages and files that go with it), is among the lines read with no message
 * of theirs after it: what it ended on still waits for their answer, and it is the job's own.
 */
export function handBackUnanswered(
  rows: readonly {
    readonly direction: string;
    readonly idempotencyKey: string | null;
  }[],
  rootId: string
) {
  const key = `${proactiveKeyPrefix}result:${rootId}`;
  const handedBack = rows.findLastIndex(
    ({ direction, idempotencyKey }) =>
      direction !== "in" &&
      (idempotencyKey === key || idempotencyKey?.startsWith(`${key}:`) === true)
  );
  return (
    handedBack !== -1 &&
    !rows.slice(handedBack + 1).some(({ direction }) => direction === "in")
  );
}

/**
 * Every moment that had ended before this turn started is done now, raised or not, so it comes up
 * once at most and no follow-up goes after it. A crisis turn too, since that only ever means less
 * goes to them, and never a group's, which is not where their moments are read back. When it
 * started is its own message's time, never a newer message's that landed as it settled: one that
 * ended between the two is the next turn's to raise (`linesOfThisTurn`).
 */
async function momentsRaised(turn: TurnAttributes, userId: string) {
  if (turn.inGroup || userId === "") return;
  const newest = linesOfThisTurn(
    await linesThroughTurn(turn, 4),
    turn
  ).findLast(({ direction }) => direction === "in");
  if (!newest) return;
  await markMomentsEndedBy({
    userId,
    channel: turn.channel,
    at: newest.createdAt.getTime(),
  });
}

/**
 * When a loose end is due and who is owed it, kept on its errand where `features.loopDue` is on
 * (ON-DUE-OWED; deny by default, on for the founders at `internal` through FD1): the day read by
 * code from their words on their clock, and with no zone known, or words that name no one day, no
 * day at all, since a wrong day shown as fact is worse than none. Who is owed goes in their words.
 */
async function dueAndOwed(
  turn: TurnAttributes,
  workspaceId: string,
  loop: {
    readonly due?: string | undefined;
    readonly owedTo?: string | undefined;
  }
) {
  if (loop.due === undefined && loop.owedTo === undefined) return {};
  const { plane } = await productionComposition.source.effective();
  if (ownEntry(plane.markets, turn.market)?.features.loopDue !== true) {
    return {};
  }
  const now = Date.now();
  const zone =
    loop.due === undefined
      ? undefined
      : await zoneOfWorkspace(db, workspaceId, now).catch(() => undefined);
  const dueOn =
    loop.due === undefined || zone === undefined
      ? undefined
      : dueDayOf(loop.due, {
          now,
          zone,
          dayFirst: readsDayFirst(turn.market),
        });
  return {
    dueOn,
    dueSaid: dueOn === undefined ? undefined : loop.due,
    owedTo: loop.owedTo,
  };
}

/**
 * Whether the lines a reading came from still say what they said (MEM-FORGET-EDGES, memory I8): a
 * forget that lands while a model reads masks or deletes them, and then nothing it read may be kept,
 * because what it would keep could name what they asked to forget. Asked again right before each
 * write, so only the moment between the look and the write is left; lines said after are fine.
 * Read through the same window the look back read, ending at the turn's own message (CNX7): the
 * conversation's last lines lost the rows read once many lines landed after the turn (OWN237).
 */
async function stillAsRead(
  turn: Pick<TurnAttributes, "conversationId" | "turnKey" | "inboundId">,
  read: readonly { readonly id: unknown; readonly body: string }[]
) {
  const now = await linesThroughTurn(turn, fenceLines);
  const bodies = new Map(now.map((row) => [String(row.id), row.body]));
  return (
    read.length > 0 &&
    read.every((row) => bodies.get(String(row.id)) === row.body)
  );
}

/**
 * Whether the turn just answered was theirs only in a reaction: their newest messages, after
 * anything we said in answer, are all closers ("thanks", "👍", "Liked …"). Nothing in one opens,
 * closes or changes work, so the look-back's reading is not paid for (KC5, WANTED-095). A message
 * with no words, such as a photo, is not a closer, so it is still read.
 */
export function reactionOnlyTurn(
  rows: readonly { readonly direction: string; readonly body: string }[]
) {
  const lastIn = rows.findLastIndex(({ direction }) => direction === "in");
  if (lastIn === -1) return false;
  const firstOut = rows
    .slice(0, lastIn + 1)
    .findLastIndex(({ direction }) => direction !== "in");
  const theirs = rows.slice(firstOut + 1, lastIn + 1);
  return theirs.every(
    ({ body }) =>
      // A reaction can arrive as words on a channel without real ones, so it reads as one here.
      readMessage({ body, attachments: [], tapbacksAsText: true }).kind ===
      "closer"
  );
}

/**
 * The lines a turn's look back reads: the conversation up to this turn's own words, and what we said
 * after them. A message of theirs newer than the turn is the next turn's to read, once that turn has
 * started whatever work it asks for: read here, a request sent as this turn settled was kept as a
 * loose end on us seconds before the job it started existed, so no job could match it, and the board
 * said "1 waiting on you" beside the finished job (e2e-telegram 7B board, gate of 2026-12-01). The
 * same lines are this turn's newest words to the tone dial, the closer check and the moments, which
 * the newer message is not either.
 * What we said after their newer message is the next turn's too, except this turn's own reply.
 * A newer message is told by its id, after the turn's own, so a turn whose own message is no longer
 * among the lines read (more than the look back's lines came after it before it settled) is not
 * read uncut: it reads nothing, since what it could still see is ours alone, beside their newer
 * words, and every line before that newer message is the next turn's to read anyway (OWN207). Only
 * a turn that answers no message of theirs (`inboundId` 0, a restart's) has nothing to cut at, and
 * reads its lines whole, as before; so does a turn with nothing newer of theirs after it.
 */
export function linesOfThisTurn<
  TRow extends {
    readonly id: bigint;
    readonly direction: string;
    readonly idempotencyKey: string | null;
  },
>(
  rows: readonly TRow[],
  turn: { readonly turnKey: string; readonly inboundId: bigint }
): readonly TRow[] {
  if (turn.inboundId <= 0n) return rows;
  const next = rows.findIndex(
    ({ id, direction }) => direction === "in" && id > turn.inboundId
  );
  if (next === -1) return rows;
  if (
    !rows.some(
      ({ id, direction }) => direction === "in" && id === turn.inboundId
    )
  ) {
    return [];
  }
  return [
    ...rows.slice(0, next),
    ...rows
      .slice(next)
      .filter(
        ({ direction, idempotencyKey }) =>
          direction !== "in" &&
          idempotencyKey?.startsWith(`${turn.turnKey}:`) === true
      ),
  ];
}

/**
 * The lines a turn reads (OWN237): those ending at its own message, with its own replies after it,
 * so its message is among them however many lines landed after it before it settled. A turn that
 * answers no message (`inboundId` 0, a restart's) reads the conversation's end, as before.
 */
function linesThroughTurn(
  turn: Pick<TurnAttributes, "conversationId" | "turnKey" | "inboundId">,
  limit: number
) {
  return turn.inboundId > 0n
    ? conversationThroughTurn(db, {
        conversationId: turn.conversationId,
        limit,
        throughId: turn.inboundId,
        turnKey: turn.turnKey,
      })
    : conversationEnd(db, turn.conversationId, limit);
}

/** One look back. Whatever goes wrong here, the person already has their answer. */
async function lookBack(context: MemoryOperationContext, scope: AccessScope) {
  const { auth } = context.session;
  const turn = turnAttributes(auth);
  if (!turn) return;
  const userId = (auth.current?.principalId ?? "").replace(
    /^better-auth:/u,
    ""
  );
  await momentsRaised(turn, userId).catch((cause: unknown) => {
    logFailure("moments raised", cause);
  });
  if (turn.crisis || turn.personaOff) return;
  const key = context.memory.scope.key;
  const owner = {
    conversationId: turn.conversationId,
    userId,
    channel: turn.channel,
    market: turn.market,
    subjectHash: turn.subjectHash,
  };
  const [rows, carried, errands, withMoments] = await Promise.all([
    // Another person's line is never theirs or ours to keep a loose end or a moment from (A2).
    linesThroughTurn(turn, lookBackLines).then((all) =>
      linesOfThisTurn(
        all.filter(({ fromPerson }) => !fromPerson),
        turn
      )
    ),
    recallWorkstreams(scope, key),
    errandsOf(owner, { adopt: false }).catch((): readonly ErrandView[] => []),
    turn.inGroup === true
      ? false
      : momentsOnFor(turn.market).catch(() => false),
  ]);
  // Read after the moments that had ended were marked, so only ones still to come are listed.
  const comingUp = withMoments
    ? await momentsToCallOff(
        userId,
        Date.now(),
        rows.findLast(({ direction }) => direction === "in")?.body
      ).catch((): readonly KeptMoment[] => [])
    : [];
  if (rows.length === 0 || reactionOnlyTurn(rows)) return;
  // Every loose end is an errand (GAP-55): one they closed by its #n closes here too, and what is
  // carried as an errand already is on the list, so it never becomes a second loose end.
  const loopErrands = new Map(
    errands
      .filter(({ kind }) => kind === "loop")
      .map((errand) => [errand.sourceId, errand])
  );
  const closedByThem = carried.items.filter((item) => {
    const errand = loopErrands.get(loopSource(scope, item.id));
    return errand !== undefined && errandHasEnded(errand.state);
  });
  const list = [
    ...carried.items
      .filter((item) => !closedByThem.includes(item))
      .map(({ id, title, status }) => ({ id, title, status })),
    // Every errand that is not a loose end of its own, the ones that just ended too, so a job that
    // was called off while this read is not read back as a loose end (XB5).
    ...errands
      .filter(
        (errand) =>
          errand.kind !== "loop" &&
          (!errandHasEnded(errand.state) ||
            (errand.endedAt ?? 0) >= Date.now() - recentlyEndedMs)
      )
      .map((errand) => ({
        id: `errand-${String(errand.handle)}`,
        title: errand.label,
        status: errand.state,
      })),
  ];
  const lines = rows.map((row) => transcriptLineOf(row));
  const answers = await askOpenWork(
    turn,
    { carried: list, lines },
    withMoments,
    comingUp
  );
  const calledOff = readCalledOff(answers, comingUp);
  const quick = readOpenWork(answers);
  // Something coming up in their life, taken down only once code has checked it (section 4.2). It
  // goes on beside what is carried, so nothing that goes wrong there loses it.
  const moment = withMoments
    ? keepSpottedMoment({
        auth,
        reading: readMomentAnswers(answers),
        lines,
        stillAsRead: () => stillAsRead(turn, rows),
      }).catch((cause: unknown) => {
        logFailure("moment kept", cause);
      })
    : undefined;
  const reading = quick.askModel
    ? readOpenLoops(
        await askModel(
          turn,
          openLoopMessages(await promptsFor(turn), { carried: list, lines })
        ),
        list
      )
    : { open: [], done: [], cancelled: [], learned: quick.learned };
  // A deletion or a forget can land while the model reads, and nothing it read may be kept after
  // it: the lines it read are read again, and one deleted or changed keeps nothing (MEM-FORGET-
  // EDGES). Before, only a deletion of everything stopped it.
  const fence = () => stillAsRead(turn, rows);
  if (!(await fence())) {
    await moment;
    return;
  }
  // One they called off sends nothing more: no line before it, no recall, no follow-up (F13).
  if (calledOff) {
    await markMomentCalledOff({
      userId,
      moment: calledOff,
      market: turn.market,
    }).catch((cause: unknown) => {
      logFailure("moment called off", cause);
    });
  }
  const sessionId = context.session.id;
  const { operationId } = context;
  await Promise.all([
    ...closedByThem.map(({ id }) =>
      closeLoop({
        scope,
        key,
        id,
        status: "cancelled",
        operationId,
        sessionId,
      })
    ),
    ...reading.done.filter(ownLoop).map((id) =>
      closeLoop({
        scope,
        key,
        id,
        status: "completed",
        operationId,
        sessionId,
      }).then(() =>
        endLoopErrand(loopErrands.get(loopSource(scope, id)), "done")
      )
    ),
    ...reading.cancelled.filter(ownLoop).map((id) =>
      closeLoop({
        scope,
        key,
        id,
        status: "cancelled",
        operationId,
        sessionId,
      }).then(() =>
        endLoopErrand(loopErrands.get(loopSource(scope, id)), "cancelled")
      )
    ),
  ]);
  /* oxlint-disable eslint/no-await-in-loop -- Each has to read what the last one wrote. */
  for (const loop of reading.open) {
    // Everything kept is checked, who is owed and when included.
    const words = [loop.title, loop.next, loop.owedTo, loop.due]
      .filter((part) => part !== undefined && part !== "")
      .join(". ");
    // Nothing about someone's health is kept unasked: the list, or their message read as health
    // in triage, which asks before any save on the turn (MEM-HEALTH-TYPED, decision TQ3).
    if (
      !(await alreadyAnErrand(owner, loop, turn.turnKey, rows)) &&
      !readsAsHealthFact(words) &&
      turn.health !== "yes" &&
      scanForCards(words).scrubbed === words &&
      (await mayBeKeptUnasked(auth, words)) &&
      (await fence())
    ) {
      const id = loopId(loop.title, turn.turnKey);
      await saveWorkstream(
        scope,
        key,
        {
          id,
          expectedRevision: 0,
          content: {
            title: loop.title,
            objective: loop.title,
            status: loop.waiting ? "waiting" : "active",
            notes: "",
            nextStep: loop.next,
            sources: [],
          },
        },
        `${operationId}:${loop.title}`,
        sessionId
      );
      // Its errand, with its #n, so "status" and the board show it and "cancel #n" closes it.
      const due = await dueAndOwed(turn, scope.workspaceId, loop).catch(
        (cause: unknown) => {
          logFailure("loop due", cause);
          return {};
        }
      );
      await createErrand(db, {
        ...owner,
        kind: "loop",
        sourceId: loopSource(scope, id),
        label: loop.title,
        // The message of the turn that kept it: a job started from that message that ends ends it
        // too, where it is that job's (`settleErrandOfTask`, OWN208).
        originMessageId: await originOf(turn),
        waitingOn: loop.waiting ? "them" : "us",
        ...due,
        now: Date.now(),
      }).catch((cause: unknown) => {
        logFailure("loop errand", cause);
      });
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  const theirs = rows
    .filter(({ direction }) => direction === "in")
    .map(({ body }) => body);
  const learned =
    reading.learned ?? quick.learned ?? learnedFromTheirWords(theirs);
  // The tone dial is its own pair, set by their words once (R5, PSB5), beside any habit read. Only
  // this turn's words set it, so a line they have forgotten is not set again from older ones.
  const tone = toneFromTheirWords(newestWordsOf(rows));
  const notes = [learned, tone].flatMap((preference) =>
    preference === undefined ? [] : [learnedNote(preference)]
  );
  if (notes.length > 0 && (await fence())) {
    await addMemoryNotes(db, { workspaceId: scope.workspaceId, notes });
  }
  await moment;
}

/** The channel's id for the message this turn answers, where it answers one of theirs. */
async function originOf(turn: TurnAttributes) {
  if (turn.inboundId <= 0n) return undefined;
  return providerIdOfInbound(db, turn.inboundId).catch(() => undefined);
}

/** Their messages since we last spoke before this turn's reply: this turn's own words. */
function newestWordsOf(
  rows: readonly { readonly direction: string; readonly body: string }[]
) {
  const end = rows.findLastIndex(({ direction }) => direction === "in");
  if (end < 0) return [];
  const start = rows.findLastIndex(
    ({ direction }, index) => index < end && direction !== "in"
  );
  return rows.slice(start + 1, end + 1).map(({ body }) => body);
}

/** Not waited for, because the framework would hold a next message behind it. */
export function lookBackAfterTurn(
  context: MemoryOperationContext,
  scope: AccessScope
) {
  void lookBack(context, scope).catch((cause: unknown) => {
    logFailure("open loops", cause);
  });
}
