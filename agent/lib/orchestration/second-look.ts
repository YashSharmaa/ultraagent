/**
 * A second look (decisions SLK1 to SLK14): one more look at a job already answered, which code
 * started the way a chain's leg is, on the same research worker, content screen and judge. It is
 * queued as a state on the source job's row the moment that job's answer lands, starts only after
 * the person's real work, one at a time, and says one message only when what it found corrects what
 * we said or changes what they should do. Anything else parks silently, and is counted.
 */
import type { ScheduleToFn } from "eve/schedules";
import { productionComposition } from "@compose/production";
import { turnPrompts } from "@agent/lib/registry/turn";
import { secondLook } from "@config/settings";
import { featureOnIn, ownEntry } from "@core/control-plane/decide";
import { judgeClaims } from "@core/judge/run";
import {
  framedAsData,
  framedFromRecord,
} from "@core/control-plane/registry/framed";
import { workerKinds } from "@core/orchestration/kinds";
import { personFacingClaims } from "@core/orchestration/report";
import type { EvidenceItem, WorkerClaim } from "@core/orchestration/report";
import {
  bearingDataOf,
  bearingCacheKey,
  bearingQuestionFor,
  callMayGoOut,
  decideByCode,
  everyDayPast,
  isCallOnly,
  isClaimPoint,
  isSoon,
  mostFound,
  openPointsOf,
  readBearing,
  readWhich,
  secondLookEligible,
  secondLookOrigin,
  secondLookText,
  secondLookTold,
  sourceOfSecondLook,
  whichCacheKey,
  whichQuestionFor,
} from "@core/orchestration/second-look";
import type {
  HeardOfHandBack,
  SecondLookPark,
  SecondLookSkip,
  SecondLookState,
  SecondLookStop,
} from "@core/orchestration/second-look";
import type { Ctl } from "@core/ports/common";
import type { DecideQuestion } from "@core/ports/llm";
import { dayStartOf } from "@core/proactive/decide";
import type { InitiateDecision } from "@core/proactive/decide";
import { readsAsHealthFact } from "@core/safety/health";
import { asUntrustedData } from "@core/safety/untrusted";
import { zonesFor } from "@core/turn/disclosure";
import { personZone } from "@core/turn/timezone/person";
import { db } from "@db";
import { incognitoOpenFor } from "@db/services/incognito";
import {
  readConversationForProactive,
  readLastInbound,
} from "@db/services/proactive";
import {
  dueSecondLookMessages,
  hasRealWorkOpen,
  moveSecondLook,
  queueSecondLookOn,
  queuedSecondLooks,
  readSecondLook,
  runningSecondLooksStartedBefore,
  secondLooksRunning,
  secondLooksStartedSince,
  sendingSecondLooksClaimedBefore,
  sourceOfLook,
  stopSecondLooks,
  withoutWords,
} from "@db/services/second-looks";
import { createTask, evidenceOfTask, writtenAskedOf } from "@db/services/tasks";
import type { TaskRow } from "@db/services/tasks";
import { listedPageOf } from "../documents/results";
import { grantForKind } from "../errands/restart";
import { mayLookFor, reachFailed, reachPerson } from "../messaging/proactive";
import { logFailure, newTraceId, traceMetric } from "../messaging/trace";
import { promptsFor } from "../registry/call";
import { tickSoon } from "./control";
import { cancelTasks } from "./start";

/**
 * A second look's worker reads the web and hands back (SLK5, SLK25): it makes no file and no card,
 * since its one message is our code's words and one page, and nothing it shows reaches them.
 */
const notForALook: ReadonlySet<string> = new Set([
  "make_document",
  "show_photo",
  "report_options",
]);

/** Their zone as the chat knows it, else their country's first, else UTC (also ORL1's). */
export async function zoneOf(conversationId: string, now: number) {
  const row = await readConversationForProactive(db, conversationId).catch(
    () => undefined
  );
  // An unknown zone reads as their country's first, or UTC: a date is read on some clock.
  const zone =
    (row ? personZone(row, now).zone : undefined) ??
    zonesFor(undefined, row?.country ?? undefined)[0] ??
    "UTC";
  return { zone, country: row?.country ?? undefined };
}

async function lookIsOn(market: string) {
  const { plane } = await productionComposition.source.effective();
  return featureOnIn(plane, market, "jobSecondLook");
}

function skipped(market: string, reason: SecondLookSkip) {
  traceMetric("second_look.skipped", 1, { market, reason });
}

/**
 * Queues the one second look of a job whose answer has just landed (SLK1, SLK3), before its words
 * and evidence are wiped. Its points are typed fields our code fills from the judge's result and our
 * tools' evidence, each only as far as the words that landed told them (`heard`, SXR3I-95). Nothing
 * to look at queues nothing, and says so as a count.
 */
export async function queueSecondLook(
  root: TaskRow,
  workers: readonly TaskRow[],
  heard: HeardOfHandBack
): Promise<void> {
  const why = secondLookEligible(root);
  if (why !== undefined) {
    skipped(root.market, why);
    return;
  }
  if (!(await lookIsOn(root.market))) {
    skipped(root.market, "feature_off");
    return;
  }
  if (await incognitoOpenFor(db, root.userId)) {
    skipped(root.market, "incognito");
    return;
  }
  const now = Date.now();
  const evidence = (
    await Promise.all(workers.map((worker) => evidenceOfTask(db, worker.id)))
  ).flat();
  const { zone } = await zoneOf(root.conversationId, now);
  const points = openPointsOf({
    judged: workers.map((worker) => worker.judged),
    evidence,
    request: root.request,
    now,
    zone,
    mostPoints: secondLook.mostPoints,
    heard,
    // Our order or pick only of research that read the public web alone (SLK32).
    call: callMayGoOut({
      rootKind: root.kind,
      workerKinds: workers.map((worker) => worker.kind),
      evidence,
    }),
  });
  if (points.length === 0) {
    skipped(root.market, "no_points");
    return;
  }
  // Their ask by its pieces, as their job's row keeps them, which the look's worker is told it as
  // (registry batch 7b, PRG238): a job kept before the cutover holds a legacy row's words, which
  // no new job may carry, so it queues no look.
  if (writtenAskedOf(root) === undefined) {
    skipped(root.market, "kept_before");
    return;
  }
  const state: SecondLookState = {
    v: 1,
    state: "queued",
    points: [...points],
    request: root.request.slice(0, secondLook.mostRequestChars),
    // Their ask as their job's row keeps it, kept words as the row holds them (PRG255).
    asked: root.asked,
    label: root.label.slice(0, 60),
    sourceKind: sourceKindOf(root.kind),
    queuedAt: new Date(now).toISOString(),
    notBefore: new Date(now + secondLook.settleMinutes * 60_000).toISOString(),
    expiresAt: new Date(now + secondLook.expireHours * 3_600_000).toISOString(),
  };
  if (await queueSecondLookOn(db, { rootId: root.id, state })) {
    traceMetric("second_look.queued", 1, {
      market: root.market,
      kind: state.sourceKind,
      // A look whose only point is our call is counted apart (SLK35).
      class: isCallOnly(points) ? "call" : String(points.length),
      state: points.some((point) => point.actsBy !== undefined)
        ? "dated"
        : "undated",
    });
  }
}

function sourceKindOf(kind: string): SecondLookState["sourceKind"] {
  return kind === "shopping" || kind === "browser" || kind === "flight"
    ? kind
    : "research";
}

type SourceRow = NonNullable<Awaited<ReturnType<typeof sourceOfLook>>>;

/** Parks a look silently, its words cleared, and counts it (SLK7). */
async function park(
  row: Pick<SourceRow, "id" | "market">,
  state: SecondLookState,
  why: SecondLookPark,
  spentMicros?: number
) {
  const moved = await moveSecondLook(db, {
    rootId: row.id,
    from: [state.state],
    next: { ...withoutWords(state), state: "parked", outcome: why },
  });
  if (!moved) return;
  traceMetric("second_look.parked", 1, { market: row.market, reason: why });
  if (spentMicros !== undefined) {
    traceMetric("second_look.cost_micros", spentMicros, {
      market: row.market,
      outcome: why === "failed" ? "failed" : "parked",
    });
  }
}

/** Ends a look for the person, by their word or for them (SLK12), and counts it. */
async function stopOne(
  row: Pick<SourceRow, "id" | "market">,
  state: SecondLookState,
  by: SecondLookStop
) {
  const moved = await moveSecondLook(db, {
    rootId: row.id,
    from: [state.state],
    next: { ...withoutWords(state), state: "stopped", outcome: by },
  });
  if (moved) {
    traceMetric("second_look.stopped", 1, { market: row.market, reason: by });
  }
}

/** What a drop of a reach means for a look: who stopped it (SLK12). */
function stopOfDrop(
  decision: Extract<InitiateDecision, { readonly action: "drop" }>
): SecondLookStop {
  if (decision.reason === "minor") return "minor";
  if (decision.reason === "proactive_off") return "proactive_off";
  return "stop";
}

/**
 * Stops every live look these reach, a running one's task cancelled with it (SLK12): "stop", forget,
 * a disconnect, incognito, the source errand acted on after it ended. Never throws.
 */
export async function stopSecondLooksFor(
  input: Parameters<typeof stopSecondLooks>[1],
  to?: ScheduleToFn
) {
  try {
    const { stopped, running } = await stopSecondLooks(db, input);
    if (stopped.length > 0) {
      traceMetric("second_look.stopped", stopped.length, { reason: input.by });
    }
    if (running.length > 0) {
      await cancelTasks(
        to,
        running,
        input.by === "forget" ? "erased" : "asked"
      );
    }
    return stopped.length;
  } catch (cause) {
    logFailure("second look stop", cause);
    return 0;
  }
}

/**
 * Starts queued looks, oldest first per person, never ahead of real work (SLK4): only for a person
 * with no open work of theirs, none of theirs running, not mid-chat, inside their day's few, past
 * their quiet hours and the gate, with room in the market and the day's ceiling for its whole budget
 * and a real job after it. A look that cannot start now waits, and parks at expiry.
 */
export async function startSecondLooks(now = Date.now()) {
  let started = 0;
  try {
    // Each person's oldest, oldest first across people, as the query returns them (SLK22).
    const rows = await queuedSecondLooks(db, secondLook.sweepBatch);
    /* oxlint-disable eslint/no-await-in-loop -- One person after another, each its own checks. */
    for (const row of rows) {
      const went = await startOne(row, now).catch((cause: unknown) => {
        logFailure("second look start", cause);
        return false;
      });
      if (went) started += 1;
    }
    /* oxlint-enable eslint/no-await-in-loop */
  } catch (cause) {
    logFailure("second look start", cause);
  }
  if (started > 0) tickSoon();
  return started;
}

async function startOne(row: SourceRow, now: number) {
  const state = readSecondLook(row.secondLook);
  if (state?.state !== "queued") return false;
  const on = await lookIsOn(row.market);
  if (
    now >= Date.parse(state.expiresAt) ||
    everyDayPast(
      state.points,
      now,
      (await zoneOf(row.conversationId, now)).zone
    )
  ) {
    await park(
      row,
      state,
      !on
        ? "feature_off"
        : now >= Date.parse(state.expiresAt)
          ? state.outcome === "ceiling"
            ? "ceiling"
            : "expired"
          : "too_late"
    );
    return false;
  }
  if (!on || now < Date.parse(state.notBefore)) return false;
  // Their ask as their job's row kept it (PRG238): a look queued before the cutover kept none, and
  // a legacy row's words go into no new job, so it parks with nothing to start from.
  const asked =
    state.asked === undefined
      ? undefined
      : writtenAskedOf({ asked: state.asked });
  if (asked === undefined) {
    await park(row, state, "no_source");
    return false;
  }
  // An incognito window of theirs ends it, unsaid (SLK12).
  if (await incognitoOpenFor(db, row.userId)) {
    await stopOne(row, state, "incognito");
    return false;
  }
  // Never ahead of their real work, and one of theirs at a time (SLK4).
  if (await hasRealWorkOpen(db, row.subjectHash)) return false;
  if (
    (await secondLooksRunning(db, { subjectHash: row.subjectHash })) >=
    secondLook.runningPerPerson
  ) {
    return false;
  }
  if (
    (await secondLooksRunning(db, { market: row.market })) >=
    secondLook.runningPerMarket
  ) {
    return false;
  }
  const lastIn = await readLastInbound(db, row.conversationId);
  if (
    lastIn !== undefined &&
    now - lastIn.getTime() < secondLook.quietChatMinutes * 60_000
  ) {
    return false;
  }
  const zone = await zoneOf(row.conversationId, now);
  const since = new Date(
    dayStartOf({ timezone: zone.zone, country: zone.country, now })
  );
  // A look on our call alone never takes their last look of the day: that one stays for a look
  // that may correct something we said, which a call never can (SLK38).
  const dailyFor = isCallOnly(state.points)
    ? Math.max(1, secondLook.perPersonDaily - 1)
    : secondLook.perPersonDaily;
  if (
    (await secondLooksStartedSince(db, {
      subjectHash: row.subjectHash,
      since,
    })) >= dailyFor
  ) {
    return false;
  }
  // Quiet hours and a crisis hold it, so what it finds is fresh when it can be said; what stops a
  // message for good stops it (SLK4).
  const gate = await mayLookFor(row.conversationId);
  if (gate.action === "drop") {
    await stopOne(row, state, stopOfDrop(gate));
    return false;
  }
  if (gate.action === "hold") return false;
  const { plane } = await productionComposition.source.effective();
  const market = ownEntry(plane.markets, row.market);
  if (!market) return false;
  const stack = productionComposition.stackFor(row.market);
  const ctl: Ctl = {
    market: row.market,
    signal: AbortSignal.timeout(5000),
    correlationHash: row.subjectHash,
  };
  const grantedTools = (await grantForKind(stack, ctl, "research")).filter(
    (tool) => !notForALook.has(tool)
  );
  if (grantedTools.length <= 1) return false;
  const kind = workerKinds.research;
  // The task and the look's move are ONE transaction (SLK28): the task carries the look's id in its
  // origin, the look the task's id, and neither is written without the other. A stop, a forget or
  // an incognito window that moved the look on first fails the move, and the task is never written;
  // a process lost between the two writes neither. So a running look always names its task, which
  // a stop cancels.
  // The job's words as its row keeps them in plain text, from the market's view (PRG238).
  const prompts = await promptsFor({ market: row.market });
  const went = await db
    .transaction(async (transaction) => {
      const created = await createTask(transaction, {
        conversationId: row.conversationId,
        userId: row.userId,
        market: row.market,
        channel: row.channel,
        subjectHash: row.subjectHash,
        originTurnKey: secondLookOrigin(row.id),
        originMessageId: row.originMessageId ?? undefined,
        kind: "research",
        label: state.label,
        asked,
        vouchedHosts: [],
        // The points as the look's own record keeps them, only as data (SLK5): the record's words.
        told: secondLookTold(
          framedAsData(
            framedFromRecord(
              JSON.stringify(
                state.points.map(({ id, kind: pointKind, said, sources }) => ({
                  id,
                  kind: pointKind,
                  said,
                  sources,
                }))
              )
            )
          )
        ),
        prompts,
        grantedTools,
        readOnly: kind.readOnly,
        tainted: false,
        stepLimit: secondLook.stepLimit,
        deadlineAt: new Date(now + secondLook.deadlineMs),
        askedMicros: secondLook.budgetMicros,
        keepMicros: secondLook.keepForRealWorkMicros,
        retryUsed: true,
        // The person's own day, as the meter holds them to it (CBT4, PRG212).
        ceiling: productionComposition.spendFor(row.market, row.subjectHash),
        limits: market.tasks,
        traceIdFor: newTraceId,
        now,
      });
      if (created.outcome === "refused") return "refused" as const;
      const moved = await moveSecondLook(transaction, {
        rootId: row.id,
        from: ["queued"],
        next: {
          ...state,
          state: "running",
          outcome: undefined,
          // Its ask by its pieces went into its job, which keeps them: the look keeps them no more,
          // so its words stay in as few places as before (PRG238).
          asked: undefined,
          taskId: created.root.id,
          startedAt: new Date(now).toISOString(),
        },
      });
      // Moved on by someone else first: the task goes with this transaction, never written.
      if (!moved) throw new LookMovedOn();
      return "started" as const;
    })
    .catch((cause: unknown) => {
      if (cause instanceof LookMovedOn) return "moved_on" as const;
      throw cause;
    });
  if (went === "refused") {
    // It waits, and parks as `ceiling` at expiry where this is still what held it.
    if (state.outcome !== "ceiling") {
      await moveSecondLook(db, {
        rootId: row.id,
        from: ["queued"],
        next: { ...state, outcome: "ceiling" },
      });
    }
    return false;
  }
  if (went !== "started") return false;
  traceMetric("second_look.started", 1, { market: row.market });
  traceMetric("second_look.wait_ms", now - Date.parse(state.queuedAt), {
    market: row.market,
  });
  return true;
}

/** The look moved on before its start's own move (SLK28): rolls the start's transaction back. */
class LookMovedOn extends Error {
  constructor() {
    super("The second look moved on before it started.");
  }
}

/**
 * The judge's own states for what we said, against the look's pages (SLK7): no new question. Only
 * the points that carry a fact we told them are judged as claims (SLK15): a gap, the one thing that
 * would change it and their ask where nothing stood were never something we said, so the judge never
 * reads one as a claim and its "contradicted" never becomes a correction.
 */
async function saidStatesOf(input: {
  readonly row: SourceRow;
  readonly state: SecondLookState;
  readonly kept: readonly WorkerClaim[];
  readonly evidence: readonly EvidenceItem[];
  readonly traceId: string;
}) {
  const cited = [
    ...new Set(
      input.kept.flatMap((claim) =>
        claim.evidence.filter(
          (id) => input.evidence.find((item) => item.id === id)?.kind === "page"
        )
      )
    ),
  ].slice(0, 8);
  const said = input.state.points.filter(isClaimPoint);
  if (cited.length === 0 || said.length === 0) return [];
  const { plane } = await productionComposition.source.effective();
  const on = ownEntry(plane.markets, input.row.market)?.features.judge === true;
  const claims: WorkerClaim[] = said.map((point) => ({
    text: point.said,
    evidence: cited,
  }));
  // The judge's time starts here, before the registry is read, as it always did.
  const signal = AbortSignal.timeout(12_000);
  // The prompt registry as this job reads it now. One this process could not read leaves every
  // question unanswered, as a late call does.
  const prompts = await turnPrompts({ market: input.row.market }).catch(
    (cause: unknown) => {
      logFailure("prompt registry", cause);
      return undefined;
    }
  );
  // Its calls carry the version set their questions were worded from (design 7).
  const ctl: Ctl = {
    market: input.row.market,
    signal,
    correlationHash: input.row.subjectHash,
    trace: { traceId: input.traceId, artifactSet: prompts?.set },
  };
  const run = await judgeClaims(
    productionComposition.stackFor(input.row.market).llm,
    ctl,
    {
      prompts,
      request: input.state.request,
      claims,
      evidence: input.evidence,
      mayRetry: false,
      on,
      job: input.row.id,
      subject: input.row.subjectHash,
    },
    logFailure
  );
  return run.judgments
    .filter((judged) => claims.includes(judged.claim))
    .map((judged) => judged.state);
}

/**
 * One typed question on the judge's route over the look's data only (SLK8, SLK19): what they asked,
 * what we said, what is open and what stood, each claim by its id. Late or failed, it is asked once
 * more with `bearingTimeoutMs` of its own (C10), so a correction found is not parked for one slow
 * answer; late again, or refused, is no answer.
 */
async function askOver(input: {
  readonly row: SourceRow;
  readonly state: SecondLookState;
  readonly kept: readonly WorkerClaim[];
  readonly traceId: string;
  readonly question: DecideQuestion;
  readonly cacheKey: string;
  /** The registry's version set the question came from, for the call's cost row and spans. */
  readonly artifactSet: string;
  /** The question may answer `corrects`: our call is then never shown to it (SLK39). */
  readonly mayCorrect: boolean;
}) {
  const ask = () =>
    productionComposition.stackFor(input.row.market).llm.decide(
      {
        route: "judge",
        family: "judge",
        input: [
          {
            role: "user",
            content: [
              {
                type: "text",
                text: asUntrustedData(
                  JSON.stringify(
                    bearingDataOf({
                      asked: input.state.request,
                      points: input.state.points,
                      found: input.kept.map((claim) => claim.text),
                      mayCorrect: input.mayCorrect,
                    })
                  )
                ),
              },
            ],
          },
        ],
        questions: [input.question],
        oneJudgment: [input.question],
        alreadyPaidFor: true,
        promptCacheKey: input.cacheKey,
      },
      {
        market: input.row.market,
        signal: AbortSignal.timeout(secondLook.bearingTimeoutMs),
        correlationHash: input.row.subjectHash,
        trace: { traceId: input.traceId, artifactSet: input.artifactSet },
      }
    );
  return ask()
    .catch((cause: unknown) => {
      logFailure("second look", cause);
      return ask();
    })
    .then(
      (result) => result.answers,
      (cause: unknown) => {
        logFailure("second look", cause);
        return undefined;
      }
    );
}

/** The registry's current view for a look's market; one this process cannot read is undefined. */
function lookPrompts(market: string) {
  return turnPrompts({ market }).catch((cause: unknown) => {
    logFailure("second look", cause);
    return undefined;
  });
}

/**
 * The one typed question, where code could not decide (SLK8). Unsure, late or refused parks. Where
 * nothing we told them as a fact is left to correct, it is asked without "corrects" (SLK15).
 */
async function askBearing(input: {
  readonly row: SourceRow;
  readonly state: SecondLookState;
  readonly kept: readonly WorkerClaim[];
  readonly traceId: string;
  readonly mayCorrect: boolean;
}) {
  // A registry this process cannot read is no answer, and the look parks.
  const prompts = await lookPrompts(input.row.market);
  const answers =
    prompts === undefined
      ? undefined
      : await askOver({
          ...input,
          question: bearingQuestionFor(prompts, input.mayCorrect),
          mayCorrect: input.mayCorrect,
          cacheKey: bearingCacheKey(prompts, input.mayCorrect),
          artifactSet: prompts.set,
        });
  return readBearing(answers, secondLook.bearingFrom, input.mayCorrect);
}

/**
 * Which one claim of the look corrects or settles it (SLK19), once it is settled that the look
 * speaks: its place in `kept`, or undefined where no single claim does, or the answer is unsure,
 * late or refused, and the look parks `no_claim`. The message is that claim's words and its page's.
 */
async function pickClaim(input: {
  readonly row: SourceRow;
  readonly state: SecondLookState;
  readonly kept: readonly WorkerClaim[];
  readonly traceId: string;
  readonly bearing: "corrects" | "changes_plan";
}) {
  const count = Math.min(input.kept.length, mostFound);
  // A registry this process cannot read is no pick, and the look parks.
  const prompts = await lookPrompts(input.row.market);
  const answers =
    prompts === undefined
      ? undefined
      : await askOver({
          ...input,
          question: whichQuestionFor(prompts, input.bearing, count),
          mayCorrect: input.bearing === "corrects",
          cacheKey: whichCacheKey(prompts, input.bearing),
          artifactSet: prompts.set,
        });
  return readWhich(answers, count, secondLook.bearingFrom);
}

/**
 * A second look's own task tree has ended (SLK7 to SLK10), from `deliverIfFinished` while its
 * evidence is still here: decided once, by code first and one typed question only where code cannot,
 * its one message's words and source settled now from the one claim a second typed question picks
 * (SLK19) and stored, and then tried. Nothing else of it is
 * ever said, and nothing it does starts another look. Never throws: a failure anywhere ends a look
 * still running as `failed`, its words cleared and counted (SLK17).
 */
export async function concludeSecondLook(
  root: TaskRow,
  workers: readonly TaskRow[]
): Promise<void> {
  let held: { row: SourceRow; state: SecondLookState } | undefined;
  const spent = workers.reduce((sum, worker) => sum + worker.spentMicros, 0);
  try {
    const sourceId = sourceOfSecondLook(root.originTurnKey);
    if (sourceId === undefined) return;
    const row = await sourceOfLook(db, sourceId);
    const state = readSecondLook(row?.secondLook);
    if (!row || state?.state !== "running" || state.taskId !== root.id) return;
    held = { row, state };
    await decideSecondLook({ root, workers, row, state, spent });
  } catch (cause) {
    logFailure("second look", cause);
    if (held) await parkFailed(held.row, held.state, spent);
  }
}

/**
 * Only from `running`: a look that got as far as `decided` keeps its words for the sweep's next try
 * at sending them, and one already ended stays as it ended. Never throws; the sweep is the backstop.
 */
async function parkFailed(
  row: SourceRow,
  state: SecondLookState,
  spent: number
) {
  try {
    await park(row, state, "failed", spent);
  } catch (cause) {
    logFailure("second look", cause);
  }
}

async function decideSecondLook(input: {
  readonly root: TaskRow;
  readonly workers: readonly TaskRow[];
  readonly row: SourceRow;
  readonly state: SecondLookState;
  readonly spent: number;
}) {
  const { root, workers, row, state, spent } = input;
  if (await incognitoOpenFor(db, row.userId)) {
    await stopOne(row, state, "incognito");
    return;
  }
  if (!(await lookIsOn(row.market))) {
    await park(row, state, "feature_off", spent);
    return;
  }
  const now = Date.now();
  const { zone } = await zoneOf(row.conversationId, now);
  const kept = personFacingClaims(
    workers.flatMap((worker) => worker.judged?.kept ?? [])
  );
  // Nothing a look's judge could not check is ever said (SLK7).
  if (workers.some((worker) => worker.judged?.marked === true)) {
    await park(row, state, "unsure", spent);
    return;
  }
  const evidence = (
    await Promise.all(workers.map((worker) => evidenceOfTask(db, worker.id)))
  ).flat();
  const saidStates =
    root.status === "done" && kept.length > 0
      ? await saidStatesOf({
          row,
          state,
          kept,
          evidence,
          traceId: root.traceId,
        })
      : [];
  const code = decideByCode({
    done: root.status === "done",
    kept: kept.length,
    points: state.points,
    now,
    zone,
    saidStates,
  });
  const decided =
    code.verdict === "ask"
      ? await askBearing({
          row,
          state,
          kept,
          traceId: root.traceId,
          mayCorrect: code.mayCorrect,
        })
      : code;
  if (decided.verdict === "park") {
    traceMetric("second_look.decided", 1, {
      market: row.market,
      outcome: decided.why,
    });
    await park(row, state, decided.why, spent);
    return;
  }
  // The message is built from the one claim that corrects or settles it, and its own page our code
  // read in this look (SLK16, SLK19): no such claim, or no such page behind it, and it parks.
  const at = await pickClaim({
    row,
    state,
    kept,
    traceId: root.traceId,
    bearing: decided.bearing,
  });
  const claim = at === undefined ? undefined : kept[at];
  const source =
    claim === undefined ? undefined : listedPageOf(claim, evidence);
  const { plane } = await productionComposition.source.effective();
  const text =
    claim === undefined
      ? undefined
      : secondLookText({
          lead:
            decided.bearing === "corrects"
              ? plane.copy.secondLook.correction
              : plane.copy.secondLook.more,
          label: state.label,
          claim: claim.text,
          source,
          most: 1500,
        });
  // Nothing we send unasked says a fact about their health (SLK21): decided here, before anything is
  // stored or sent, so a look's one message is never swapped for the report's stand-in line.
  const unsaid =
    claim === undefined
      ? "no_claim"
      : text === undefined || source === undefined
        ? "no_source"
        : readsAsHealthFact(text)
          ? "health_word"
          : undefined;
  traceMetric("second_look.decided", 1, {
    market: row.market,
    outcome: unsaid ?? decided.bearing,
  });
  if (unsaid !== undefined || text === undefined || source === undefined) {
    await park(row, state, unsaid ?? "no_source", spent);
    return;
  }
  const soon = isSoon({
    bearing: decided.bearing,
    points: state.points,
    now,
    zone,
    soonHours: secondLook.soonHours,
  });
  const moved = await moveSecondLook(db, {
    rootId: row.id,
    from: ["running"],
    next: {
      // Their ask's words and its label stay until it ends (SLK29), only so that a forget of a term
      // that only their ask held still finds a look that has decided; sent, parked, stopped or
      // failed, they go with the rest (`withoutWords`).
      ...state,
      state: "decided",
      decidedAt: new Date(now).toISOString(),
      message: { text, soon, bearing: decided.bearing, preview: source },
    },
  });
  if (!moved) return;
  traceMetric("second_look.cost_micros", spent, {
    market: row.market,
    outcome: "changed",
  });
  await deliverSecondLook(row.id);
}

/**
 * The sweep's end of a look still `running` past its whole time (SLK17): its task's longest
 * deadline and the judge's are long behind it, so whatever stopped it reaching its ending (a throw,
 * a lost process) has. It ends as `failed`, words cleared and counted, and its task, if still open,
 * is cancelled. Nothing is said. A look still claimed for its send past `sendingMostMinutes` ends
 * the same way (SLK26): the process inside its send is gone, and its message is never tried again,
 * since it may have gone. Never throws.
 */
export async function endStuckSecondLooks(now = Date.now(), to?: ScheduleToFn) {
  let ended = 0;
  try {
    const rows = await runningSecondLooksStartedBefore(db, {
      before: new Date(now - secondLook.runningMostMinutes * 60_000),
      limit: secondLook.sweepBatch,
    });
    /* oxlint-disable eslint/no-await-in-loop -- Each its own conditional move, one at a time. */
    for (const row of rows) {
      const state = readSecondLook(row.secondLook);
      if (state?.state !== "running") continue;
      const moved = await moveSecondLook(db, {
        rootId: row.id,
        from: ["running"],
        next: { ...withoutWords(state), state: "parked", outcome: "failed" },
      });
      if (!moved) continue;
      ended += 1;
      traceMetric("second_look.parked", 1, {
        market: row.market,
        reason: "failed",
      });
      if (state.taskId !== undefined) {
        await cancelTasks(to, [state.taskId], "stopped").catch(
          (cause: unknown) => {
            logFailure("second look", cause);
          }
        );
      }
    }
    /* oxlint-enable eslint/no-await-in-loop */
    ended += await endLostSends(now);
  } catch (cause) {
    logFailure("second look", cause);
  }
  return ended;
}

/** Looks a lost process left claimed for their send, ended as failed, words cleared (SLK26). */
async function endLostSends(now: number) {
  let ended = 0;
  const rows = await sendingSecondLooksClaimedBefore(db, {
    before: new Date(now - secondLook.sendingMostMinutes * 60_000),
    limit: secondLook.sweepBatch,
  });
  /* oxlint-disable eslint/no-await-in-loop -- Each its own conditional move, one at a time. */
  for (const row of rows) {
    const state = readSecondLook(row.secondLook);
    if (state?.state !== "sending") continue;
    const moved = await moveSecondLook(db, {
      rootId: row.id,
      from: ["sending"],
      next: { ...withoutWords(state), state: "parked", outcome: "failed" },
    });
    if (!moved) continue;
    ended += 1;
    traceMetric("second_look.parked", 1, {
      market: row.market,
      reason: "failed",
    });
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return ended;
}

/**
 * Tries a decided look's one message (SLK10, SLK11, SLK26): the stored words under one key, so it
 * sends once whoever tries. A hold waits for its time, a drop is a stop, and past its longest hold or
 * every day they act on it parks. Sent or parked, its words go. Right before the send it claims the
 * look, `decided` to `sending` in one conditional move, and sends only if that claim held: a stop
 * that landed at any point since this read has moved it on, the claim fails, and nothing goes.
 * Nothing is re-read after the claim; every move after the send is from `sending`, so a stop during
 * the send itself (the one window a claim cannot close) still ends it stopped, its words gone. The
 * send goes now or not at all (SLK27): what cannot go now writes nothing to outbound, the look goes
 * back to `decided` with `deliverAt` moved on, and the sweep tries again, so until the channel has
 * taken it a stop or a forget always wins.
 */
async function deliverSecondLook(rootId: string) {
  const row = await sourceOfLook(db, rootId);
  const state = readSecondLook(row?.secondLook);
  if (!row || state?.state !== "decided" || !state.message) return;
  const now = Date.now();
  if (!(await lookIsOn(row.market))) {
    await park(row, state, "feature_off");
    return;
  }
  const { zone } = await zoneOf(row.conversationId, now);
  const decidedAt = Date.parse(state.decidedAt ?? state.queuedAt);
  if (now - decidedAt > secondLook.heldMostHours * 3_600_000) {
    await park(row, state, "held_too_long");
    return;
  }
  if (everyDayPast(state.points, now, zone)) {
    await park(row, state, "too_late");
    return;
  }
  // An incognito window opened since it decided ends it, unsaid (SLK12).
  if (await incognitoOpenFor(db, row.userId)) {
    await stopOne(row, state, "incognito");
    return;
  }
  const message = state.message;
  // Stored words that read as a health fact park, whenever they were decided (SLK21): the send
  // would never rewrite them, and nothing we send unasked says one.
  if (readsAsHealthFact(message.text)) {
    await park(row, state, "health_word");
    return;
  }
  const sending: SecondLookState = {
    ...state,
    state: "sending",
    sendingAt: new Date(now).toISOString(),
  };
  const claimed = await moveSecondLook(db, {
    rootId: row.id,
    from: ["decided"],
    next: sending,
  });
  if (!claimed) return;
  const key = secondLookOrigin(row.id);
  // Now or not at all (SLK27): it never rides with an open turn, never waits for a shut window and
  // is never kept for a provider's wait, so nothing of it sits in outbound to go after a stop.
  const reached = await reachPerson({
    kind: "second_look",
    conversationId: row.conversationId,
    key,
    text: message.text,
    askedForThisTime: false,
    soon: message.soon,
    whole: true,
    preview: { listed: [message.preview], main: message.preview },
    threadTo: row.originMessageId ?? undefined,
    nowOrNot: true,
  });
  const labels = {
    market: row.market,
    outcome: message.bearing,
    state: message.soon ? "soon" : "later",
  };
  if ("outcome" in reached && reached.outcome === "sent") {
    const moved = await moveSecondLook(db, {
      rootId: row.id,
      from: ["sending"],
      next: { ...withoutWords(sending), state: "sent", outcome: "sent" },
    });
    if (moved) {
      traceMetric("second_look.changed", 1, { ...labels, result: "sent" });
    }
    return;
  }
  if ("action" in reached && reached.action === "drop") {
    traceMetric("second_look.changed", 1, { ...labels, result: "dropped" });
    await stopOne(row, sending, stopOfDrop(reached));
    return;
  }
  // A try whose landing is unknown keeps its row as failed: it may have gone, so it is never tried
  // again (one message at most), and the look ends as failed, words cleared. A send that goes now or
  // not at all is never `deferred`; were one ever, it is out of our hands the same way.
  if (
    ("outcome" in reached && reached.outcome === "deferred") ||
    (await reachFailed({ conversationId: row.conversationId, key }))
  ) {
    await park(row, sending, "failed");
    return;
  }
  // Held or refused, nothing was written and nothing went: back to `decided`, tried again by the
  // sweep after `retryMinutes`, or once quiet hours or the day's cap end.
  if ("action" in reached && state.deliverAt === undefined) {
    traceMetric("second_look.changed", 1, { ...labels, result: "held" });
  }
  await moveSecondLook(db, {
    rootId: row.id,
    from: ["sending"],
    next: {
      ...state,
      deliverAt: new Date(
        Math.max(
          "action" in reached ? reached.until : now,
          now + secondLook.retryMinutes * 60_000
        )
      ).toISOString(),
    },
  });
}

/** The sweep's turn at held messages that are due (SLK11). */
export async function deliverSecondLooks(now = Date.now()) {
  const due = await dueSecondLookMessages(db, {
    now: new Date(now),
    limit: secondLook.sweepBatch,
  }).catch((cause: unknown) => {
    logFailure("second look send", cause);
    return [];
  });
  /* oxlint-disable eslint/no-await-in-loop -- Each is a message to a person, one at a time. */
  for (const row of due) {
    await deliverSecondLook(row.id).catch((cause: unknown) => {
      logFailure("second look send", cause);
    });
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return due.length;
}

/** The queue's own failure place, for the delivery that calls it (SLK1). */
export function queueSecondLookQuietly(
  root: TaskRow,
  workers: readonly TaskRow[],
  heard: HeardOfHandBack
) {
  return queueSecondLook(root, workers, heard).catch((cause: unknown) => {
    logFailure("second look queue", cause);
  });
}
