/**
 * The conductor (wave 8, 8A; decisions CH1 onwards). A chain is an errand whose plan is typed
 * steps (job, watch, wait, ask, act, make, tell), and this is what moves it: every minute from
 * `agent/schedules/chains.ts`, and at once after an event (a leg ended, a watch hit, their answer).
 * Each chain is claimed under a lease, as monitors are, and each look reads its rows, asks the pure
 * machine (`chainMoves`) what comes next, applies that through what is built (a task for a leg, a
 * monitor for a watch, an offer row for a question, `reachPerson` for a line), writes the result
 * on the step, and asks again. Nothing a look holds in memory matters to the next one, so a process
 * killed in the middle of a chain loses nothing: every side effect carries its own key, and a look
 * that finds one already made takes it up rather than making a second.
 *
 * What a chain may do without asking is what their yes to its plan named, bounded in code (N10,
 * `core/errands/grants.ts`); what it may spend is the envelope they agreed (N11). A leg's findings
 * reach them through its chain, which says only what is new, or only what moved (CH5).
 */
import { randomUUID } from "node:crypto";
import { productionComposition } from "@compose/production";
import { ownEntry } from "@core/control-plane/decide";
import {
  framedAsData,
  framedFromRecord,
} from "@core/control-plane/registry/framed";
import type { FramedWords } from "@core/control-plane/registry/framed";
import { isSeedPiece, seedPiece } from "@core/control-plane/registry/pieces";
import type {
  JobWords,
  SeedPiece,
  WrittenPiece,
  WrittenWords,
} from "@core/control-plane/registry/pieces";
import { fillChain } from "@core/errands/chain-copy";
import type { ErrandCopy } from "@core/errands/copy";
import { handleText, offerAnswerKey } from "@core/errands/model";
import {
  chainHasEnded,
  chainMoves,
  holdsWatch,
  movedEnough,
  newFindings,
  owedOf,
  owing,
} from "@core/errands/machine";
import type {
  ChainFacts,
  ChainItem,
  ChainMove,
  ChainOwedLine,
  ChainStatus,
} from "@core/errands/machine";
import {
  chainReadBack,
  microsShown,
  validateChainPlan,
} from "@core/errands/plan";
import type {
  ChainPlan,
  ChainPlanInput,
  ChainPlanWords,
  ChainStep,
} from "@core/errands/plan";
import {
  defaultEveryMinutes,
  monitorEveryMinutes,
  monitorHost,
} from "@core/monitors/model";
import { workerKinds } from "@core/orchestration/kinds";
import { envelopeReservation, legDeadlineMs } from "@core/orchestration/limits";
import { isOpenTask } from "@core/orchestration/task";
import type { ButtonRows, ConversationRef } from "@core/ports/channel";
import type { Ctl } from "@core/ports/common";
import { priceText } from "@core/turn/disclosure";
import { db } from "@db";
import {
  chainOfErrand,
  chainStepAt,
  claimDueChains,
  createChain,
  findingsOf,
  foundDataAt,
  noteChain,
  offerStateOf,
  planOf,
  plannedBefore,
  readChain,
  releaseChain,
  replaceChainPlan,
  resetChainRound,
  revokeGrants,
  setBudgetOffer,
  stepWordsOf,
  stepsOfChain,
  taskOfOrigin,
  updateChainStep,
} from "@db/services/chains";
import type { ChainRow, ChainStepRow } from "@db/services/chains";
import { markErrandEnded, readErrand } from "@db/services/errands";
import type { ErrandRow } from "@db/services/errands";
import {
  createMonitor,
  setMonitorStatus,
  watchStandingOf,
} from "@db/services/monitors";
import { keepOffer } from "@db/services/offers";
import { proactiveKeyPrefix } from "@db/services/proactive";
import { ensureScope } from "@db/services/scope";
import { createTask, readTask } from "@db/services/tasks";
import { sendResultFiles } from "../documents/results";
import { sendOwed } from "../messaging/delivery";
import { reachPerson } from "../messaging/proactive";
import { logFailure, newTraceId, traceMetric } from "../messaging/trace";
import { tickSoon } from "../orchestration/control";
import { promptsFor } from "../registry/call";
import { mayRunFor } from "../rights/may-run";
import { cancelTasks } from "../orchestration/start";
import {
  lapsePlannedChain,
  legOutcomeOf,
  nextRoundAt,
  scopeOfChain,
} from "./chain-events";
import { finishCheckout, runAct, unwordedWhy } from "./act";
import type { ActContext, ActResult } from "./act";
import { grantForKind } from "./restart";

/** Long enough for one look and what it sends. A replica that dies frees its chains after this. */
const leaseMs = 2 * 60_000;
/** Chains looked at in one sweep. The rest are next, oldest due first. */
const perSweep = 25;
/** Moves one look makes before it lets go, so a chain that would loop cannot hold a lease. */
const movesPerLook = 12;
/** How long a plan said back stands for its [Start]. */
const planStandsMs = 12 * 60 * 60_000;
/** How long one of its questions stands, before the chain stops there and says so. */
const askStandsMs = 24 * 60 * 60_000;
/** How long it waits for the payment it handed back. */
const paidStandsMs = 48 * 60 * 60_000;
/** A chain waiting on something outside it is looked at again this often, as a backstop. */
const backstopMs = 15 * 60_000;
const dayMs = 24 * 60 * 60_000;
/** Their answer this recent makes what a look says next a reply to it, not a line we start (CH16). */
const answerFreshMs = 5 * 60_000;
/** A line that lost a race for the day's last place is tried again this soon. */
const refusedRetryMs = 60_000;
/** The statuses its own clock wakes; an ended or paused chain is looked at only for what it owes. */
const lookedByClock: ReadonlySet<ChainStatus> = new Set([
  "running",
  "waiting",
  "sleeping",
]);

type Plane = Awaited<
  ReturnType<typeof productionComposition.source.effective>
>["plane"];

/** One chain under its lease, with what a look reads. */
interface Look {
  chain: ChainRow;
  readonly token: string;
  readonly plan: ChainPlan;
  steps: readonly ChainStepRow[];
  readonly errand: ErrandRow;
  readonly handle: string;
  readonly copy: ErrandCopy;
  readonly plane: Plane;
  readonly now: number;
  /** What a step that failed in this look said why, for the line that ends the chain. */
  why?: string;
  /** What it owes them, as this look leaves it (CH16). */
  owed: readonly ChainOwedLine[];
  /** This look took up their answer of a moment ago, so what it says answers them. */
  answered?: boolean;
}

function ctlOf(chain: ChainRow, ms: number): Ctl {
  return {
    market: chain.market,
    signal: AbortSignal.timeout(ms),
    correlationHash: chain.subjectHash,
  };
}

function minorShown(minor: number | undefined, currency: string | undefined) {
  if (minor === undefined || currency === undefined) return "";
  return priceText({ amountMinor: minor, currency }).replace(
    /[.,]00(?=\D*$)/u,
    ""
  );
}

function specAt(look: Pick<Look, "plan">, place: number) {
  return look.plan.steps[place - 1];
}

function rowAt(look: Pick<Look, "steps">, place: number) {
  return look.steps.find((step) => step.place === place);
}

/** What a leg of this step could need at the least: a market's floor for any worker. */
function legCostFor(plane: Plane, chain: ChainRow) {
  const floor =
    ownEntry(plane.markets, chain.market)?.tasks.minBudgetMicros ?? 0;
  return (step: ChainStep) =>
    step.kind === "job" || step.kind === "make" ? Math.max(1, floor) : 0;
}

function factsOf(look: Look): ChainFacts {
  const { chain, plan, now } = look;
  return {
    status: chain.status,
    cursor: chain.cursor,
    round: chain.round,
    plan,
    steps: look.steps.map((step) => ({
      place: step.place,
      status: step.status,
      legs: step.legs,
      outcome: step.outcome ?? undefined,
      wakeAt: step.wakeAt?.getTime(),
      found: (findingsOf(step)?.items.length ?? 0) > 0,
    })),
    now,
    endsAt: chain.endsAt.getTime(),
    budgetLeftMicros: chain.budgetMicros - chain.spentMicros,
    nextRoundAt: nextRoundAt(plan, chain.zone, now),
  };
}

// Speaking to them ----------------------------------------------------------------------------------

/**
 * One line about a chain, once, by its key, through the one way we start a conversation. Only a
 * round at the time they named, or what answers their yes of a moment ago, goes through quiet
 * hours, a meeting, the day's cap and their talking; anything else waits as a watch's alert does.
 * A line something holds back is owed on the chain's row and goes at its time (CH16).
 */
async function say(
  look: Look,
  text: string,
  key: string,
  options: {
    readonly buttons?: ButtonRows | undefined;
    readonly named?: boolean | undefined;
    readonly offerId?: string | undefined;
    readonly whileRunning?: number | undefined;
    /** The leg whose made files go with this line (F83). */
    readonly filesOf?: string | null | undefined;
  } = {}
) {
  const line: ChainOwedLine = {
    key,
    text,
    at: look.now,
    since: look.now,
    named: options.named === true || look.answered === true,
  };
  if (options.offerId !== undefined) line.offerId = options.offerId;
  if (options.whileRunning !== undefined)
    line.whileRunning = options.whileRunning;
  if (options.filesOf !== undefined && options.filesOf !== null)
    line.filesOf = options.filesOf;
  if (options.buttons !== undefined) {
    line.buttons = options.buttons.map((row) => [...row]);
  }
  // A send that broke is owed as a held one is, and its key keeps it to once.
  const still = await sayLine(look.chain, line, look.now).catch(
    (cause: unknown) => {
      logFailure("chain line", cause);
      return { ...line, at: look.now + refusedRetryMs };
    }
  );
  look.owed =
    still === undefined
      ? look.owed.filter((each) => each.key !== key)
      : owing(look.owed, still);
}

/** One line said, or what is still owed of it: held to a time, or refused by a race to retry. */
async function sayLine(
  chain: ChainRow,
  line: ChainOwedLine,
  now: number
): Promise<ChainOwedLine | undefined> {
  const reached = await reachPerson({
    kind: "report",
    conversationId: chain.conversationId,
    key: line.key,
    text: line.text,
    askedForThisTime: line.named,
    requestedAt: chain.createdAt.getTime(),
    dueAt: line.since,
    buttons: line.buttons,
    whole: true,
  });
  if ("outcome" in reached) {
    if (reached.outcome === "refused") {
      return { ...line, at: now + refusedRetryMs };
    }
    await sendLegFiles(line.filesOf);
    return undefined;
  }
  if (reached.action === "hold") return { ...line, at: reached.until };
  // Nothing may go to them (they stopped, or said not to be messaged first), so nothing is owed.
  return undefined;
}

/**
 * What a leg made, after the line that tells what it found (F83): a code leg's by-month.csv goes
 * as its own file, as a job's would outside a chain. Only what has not gone yet, so a look that
 * says the line again sends nothing twice; a file that fails is logged and the line still stands.
 */
async function sendLegFiles(taskId: string | undefined) {
  if (taskId === undefined) return;
  try {
    const root = await readTask(db, taskId);
    if (root) await sendResultFiles(root);
  } catch (cause) {
    logFailure("chain leg files", cause);
  }
}

/**
 * What it owes them, said where it may go now (CH16). A question whose offer no longer stands,
 * and a line about a leg that is no longer under way, are not said late: what came after says it.
 */
async function payOwed(
  chain: ChainRow,
  owed: readonly ChainOwedLine[],
  steps: readonly ChainStepRow[],
  now: number
): Promise<readonly ChainOwedLine[]> {
  if (!owed.some(({ at }) => at <= now)) return owed;
  const left: ChainOwedLine[] = [];
  /* oxlint-disable eslint/no-await-in-loop -- A few lines at most, each once by its key. */
  for (const line of owed) {
    if (line.at > now) {
      left.push(line);
      continue;
    }
    if (line.offerId !== undefined) {
      const offer = await offerStateOf(db, line.offerId);
      if (offer?.state !== "open" || offer.expiresAt.getTime() <= now) continue;
    }
    if (line.whileRunning !== undefined) {
      const step = steps.find(({ place }) => place === line.whileRunning);
      if (step?.status !== "running" || chainHasEnded(chain.status)) continue;
    }
    const still = await sayLine(chain, line, now).catch((cause: unknown) => {
      logFailure("chain owed line", cause);
      return { ...line, at: now + refusedRetryMs };
    });
    if (still !== undefined) left.push(still);
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return left;
}

/**
 * One question of a chain's: an offer row of action `chain` bound to this step, kept before the
 * message goes, so a look that dies after it finds the same offer and the send goes once by its key.
 */
async function askThem(
  look: Look,
  place: number,
  text: string,
  options: {
    readonly yesLabel?: string | undefined;
    readonly standsMs?: number | undefined;
    readonly what?: string | undefined;
  } = {}
) {
  const { chain, copy } = look;
  const what = options.what ?? "ask";
  const key = `chain:${chain.id}:${String(place)}:${String(chain.round)}:${what}`;
  const held = rowAt(look, place)?.offerId;
  const offer =
    held === null || held === undefined
      ? await keepOffer(db, {
          conversationId: chain.conversationId,
          userId: chain.userId,
          market: chain.market,
          channel: chain.channel,
          errandId: chain.errandId,
          source: "help",
          action: "chain",
          label: look.plan.label,
          line: text,
          slots: { chain: chain.id, place },
          messageKey: `${proactiveKeyPrefix}${key}`,
          standsMs: options.standsMs ?? askStandsMs,
          now: look.now,
        })
      : { id: held };
  if (held === null || held === undefined) {
    await updateChainStep(db, {
      chainId: chain.id,
      place,
      set: { offerId: offer.id },
      now: look.now,
    });
  }
  const buttons: ButtonRows = [
    [
      {
        kind: "callback",
        label: options.yesLabel ?? copy.buttonYes,
        value: offerAnswerKey(offer.id, "y"),
      },
      {
        kind: "callback",
        label: copy.buttonNo,
        value: offerAnswerKey(offer.id, "n"),
      },
    ],
  ];
  await say(look, text, key, { buttons, offerId: offer.id });
  await noteChain(db, {
    chainId: chain.id,
    conversationId: chain.conversationId,
    code: "asked",
    place,
    said: true,
    now: look.now,
  });
  return offer.id;
}

// Planning and starting -----------------------------------------------------------------------------

export interface ChainOwner {
  readonly conversationId: string;
  readonly userId: string;
  readonly channel: string;
  readonly market: string;
  readonly subjectHash: string;
}

export type PlanOutcome =
  | {
      readonly planned: true;
      readonly handle: number;
      readonly errandId: string;
      readonly chainId: string;
      readonly readBack: string;
    }
  | {
      readonly planned: false;
      readonly problems: readonly {
        readonly code: string;
        readonly line: string;
      }[];
    };

/**
 * A plan a model proposed, decided on in code, written as a planned chain with its own #n, and
 * said back in fixed words with [Start] (or [Start, up to $x] when it names its money) and [No].
 * Nothing runs before their yes.
 */
export async function planChain(input: {
  readonly owner: ChainOwner;
  readonly conversation: ConversationRef;
  readonly plan: ChainPlanInput;
  /**
   * The plan's words as the model sent them, framed where `plan_errand` read its call (the cold
   * check on batch 7b's fixes, R2), which its legs are worded from alone; none for a plan built in
   * code, whose job and page steps then start no leg.
   */
  readonly words: ChainPlanWords | undefined;
  /**
   * What they asked in their own words, framed where their turn's record is read, and the sites
   * they named, as `start_task` reads them.
   */
  readonly asked?:
    | {
        readonly words: FramedWords<"person">;
        readonly vouchedHosts: readonly string[];
      }
    | undefined;
  readonly zone: string | undefined;
  readonly turnKey: string;
  readonly originMessageId?: string | undefined;
  readonly now?: number | undefined;
}): Promise<PlanOutcome> {
  const now = input.now ?? Date.now();
  const { plane } = await productionComposition.source.effective();
  const market = ownEntry(plane.markets, input.owner.market);
  const decision = validateChainPlan(input.plan, {
    now,
    status: market?.status ?? "live",
    sites: plane.browser,
  });
  if (!decision.ok) return { planned: false, problems: decision.problems };
  const copy = plane.copy.errands;
  const steps = chainReadBack({
    plan: decision.plan,
    handle: "",
    estimateMicros: decision.estimateMicros,
    needsBudgetYes: decision.needsBudgetYes,
    now,
    zone: input.zone,
    copy,
  })
    .split("\n")
    .slice(1)
    .join("\n");
  const { chain, errand, offer } = await createChain(db, {
    ...input.owner,
    plan: decision.plan,
    words: input.words,
    asked: input.asked?.words,
    vouchedHosts: input.asked?.vouchedHosts,
    estimateMicros: decision.estimateMicros,
    endsAt: decision.endsAt,
    zone: input.zone,
    originMessageId: input.originMessageId,
    line: steps,
    turnKey: input.turnKey,
    now,
  });
  const handle = handleText(errand.handle);
  const readBack = [
    fillChain(copy.chainPlanHead, { handle, job: errand.label }),
    steps,
  ].join("\n");
  const start = decision.needsBudgetYes
    ? fillChain(copy.chainStartBudget, {
        amount: microsShown(decision.estimateMicros),
      })
    : copy.chainStart;
  await sendOwed({
    conversationId: input.owner.conversationId,
    conversation: input.conversation,
    market: input.owner.market,
    subjectHash: input.owner.subjectHash,
    turnKey: input.turnKey,
    key: `${input.turnKey}:reply:chain-${chain.id}`,
    body: readBack,
    bubbles: [readBack],
    buttons: [
      [
        {
          kind: "callback",
          label: start,
          value: offerAnswerKey(offer.id, "y"),
        },
        {
          kind: "callback",
          label: copy.buttonNo,
          value: offerAnswerKey(offer.id, "n"),
        },
      ],
    ],
  });
  traceMetric("chain.planned", 1, {
    market: input.owner.market,
    kind: decision.needsBudgetYes ? "budget" : "plain",
    id: String(decision.plan.steps.length),
  });
  return {
    planned: true,
    handle: errand.handle,
    errandId: errand.id,
    chainId: chain.id,
    readBack,
  };
}

/**
 * A change to a chain they have, by its #n (`errand_update`): decided on in code like a new plan,
 * the old one's work stopped and its grants taken back, said back with a new [Start] in the same
 * #n. Nothing of the change runs before that yes.
 */
export async function replanChain(input: {
  readonly errandId: string;
  readonly conversation: ConversationRef;
  readonly plan: ChainPlanInput;
  /** The new plan's words as the model sent them, framed where `errand_update` read its call. */
  readonly words: ChainPlanWords | undefined;
  readonly zone: string | undefined;
  readonly turnKey: string;
  readonly now?: number | undefined;
}): Promise<PlanOutcome> {
  const now = input.now ?? Date.now();
  const chain = await chainOfErrand(db, input.errandId);
  if (!chain || chainHasEnded(chain.status)) {
    return {
      planned: false,
      problems: [
        {
          code: "ended",
          line: "That chain has ended. Plan a new one with plan_errand.",
        },
      ],
    };
  }
  const { plane } = await productionComposition.source.effective();
  const market = ownEntry(plane.markets, chain.market);
  const decision = validateChainPlan(input.plan, {
    now,
    status: market?.status ?? "live",
    sites: plane.browser,
  });
  if (!decision.ok) return { planned: false, problems: decision.problems };
  const copy = plane.copy.errands;
  const steps = chainReadBack({
    plan: decision.plan,
    handle: "",
    estimateMicros: decision.estimateMicros,
    needsBudgetYes: decision.needsBudgetYes,
    now,
    zone: input.zone,
    copy,
  })
    .split("\n")
    .slice(1)
    .join("\n");
  await stopChainWork(chain, await stepsOfChain(db, chain.id), now);
  const replaced = await replaceChainPlan(db, {
    chainId: chain.id,
    plan: decision.plan,
    words: input.words,
    estimateMicros: decision.estimateMicros,
    endsAt: decision.endsAt,
    zone: input.zone ?? chain.zone ?? undefined,
    line: steps,
    turnKey: input.turnKey,
    now,
  });
  const errand = await readErrand(db, chain.errandId);
  if (!replaced || !errand) {
    return {
      planned: false,
      problems: [
        {
          code: "ended",
          line: "That chain has ended. Plan a new one with plan_errand.",
        },
      ],
    };
  }
  const handle = handleText(errand.handle);
  const readBack = [
    fillChain(copy.chainPlanHead, { handle, job: errand.label }),
    steps,
  ].join("\n");
  const start = decision.needsBudgetYes
    ? fillChain(copy.chainStartBudget, {
        amount: microsShown(decision.estimateMicros),
      })
    : copy.chainStart;
  await sendOwed({
    conversationId: chain.conversationId,
    conversation: input.conversation,
    market: chain.market,
    subjectHash: chain.subjectHash,
    turnKey: input.turnKey,
    key: `${input.turnKey}:reply:chain-${chain.id}`,
    body: readBack,
    bubbles: [readBack],
    buttons: [
      [
        {
          kind: "callback",
          label: start,
          value: offerAnswerKey(replaced.offer.id, "y"),
        },
        {
          kind: "callback",
          label: copy.buttonNo,
          value: offerAnswerKey(replaced.offer.id, "n"),
        },
      ],
    ],
  });
  return {
    planned: true,
    handle: errand.handle,
    errandId: errand.id,
    chainId: chain.id,
    readBack,
  };
}

// The sweep and a look ----------------------------------------------------------------------------

/** Every chain that is due, one at a time, and planned ones whose [Start] lapsed. */
export async function conductChains(now = Date.now()) {
  // A plan said back and never started ends with its [Start], quietly, with its errand.
  const stale = await plannedBefore(db, {
    before: new Date(now - planStandsMs),
    limit: perSweep,
  }).catch((): readonly ChainRow[] => []);
  /* oxlint-disable eslint/no-await-in-loop -- A few at most, each in its own short steps. */
  for (const chain of stale) {
    await lapsePlannedChain(chain, now).catch((cause: unknown) => {
      logFailure("chain lapse", cause);
    });
  }
  /* oxlint-enable eslint/no-await-in-loop */
  const claims = await claimDueChains(db, {
    now,
    limit: perSweep,
    leaseMs,
  });
  let moved = 0;
  /* oxlint-disable eslint/no-await-in-loop -- One chain at a time; each look is short. */
  for (const claim of claims) {
    try {
      if (await lookAt(claim.chain, claim.token, now)) moved += 1;
    } catch (cause) {
      logFailure("chain look", cause);
      await releaseChain(db, {
        chainId: claim.chain.id,
        token: claim.token,
        now,
        wakeAt: now + 5 * 60_000,
      }).catch(() => false);
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return { claimed: claims.length, moved };
}

async function lookAt(chain: ChainRow, token: string, now: number) {
  // Claimed for a line it owes, or asleep until a time that has not come: what it owes goes, and
  // nothing else moves; its clock stands.
  const due =
    lookedByClock.has(chain.status) &&
    chain.wakeAt !== null &&
    chain.wakeAt.getTime() <= now;
  // Their account paused (F51), or a pause nobody could read: nothing moves, no leg starts, no
  // step acts (a calendar write, a reminder, a checkout's walk), and no line it owes is said,
  // since the reach would drop a paused person's line for good as a stop does and a question
  // never asked would leave its step waiting on no answer. Each waits, the chain's clock and
  // every line due, and it looks again a little later, so all of it goes on once they resume
  // (SAF42). Nothing is ended or dropped by it.
  const standing = await mayRunFor([chain.userId], now);
  if (!standing.runs) {
    const waiting: ChainOwedLine[] = [];
    for (const line of owedOf(chain.owed)) {
      waiting.push(line.at <= now ? { ...line, at: standing.until } : line);
    }
    await releaseChain(db, {
      chainId: chain.id,
      token,
      now,
      owed: waiting,
      wakeAt: due ? standing.until : undefined,
    });
    return false;
  }
  if (!due) {
    const owed = owedOf(chain.owed);
    const steps = owed.some(({ whileRunning }) => whileRunning !== undefined)
      ? await stepsOfChain(db, chain.id)
      : [];
    await releaseChain(db, {
      chainId: chain.id,
      token,
      now,
      owed: await payOwed(chain, owed, steps, now),
    });
    return false;
  }
  const plan = planOf(chain);
  const errand = await readErrand(db, chain.errandId);
  if (!plan || !errand) {
    await releaseChain(db, {
      chainId: chain.id,
      token,
      now,
      status: "failed",
      wakeAt: null,
    });
    return false;
  }
  const { plane } = await productionComposition.source.effective();
  const look: Look = {
    chain,
    token,
    plan,
    steps: await stepsOfChain(db, chain.id),
    errand,
    handle: handleText(errand.handle),
    copy: plane.copy.errands,
    plane,
    now,
    owed: owedOf(chain.owed),
  };
  // Their [Start] of a moment ago: what this look says answers it.
  if (chain.startOfferId !== null) {
    look.answered = freshAnswer(
      await offerStateOf(db, chain.startOfferId),
      now
    );
  }
  await reconcile(look);
  // What it owes goes before anything new, once what holds its steps has been read.
  look.steps = await stepsOfChain(db, chain.id);
  look.owed = await payOwed(look.chain, look.owed, look.steps, now);
  // A question to spend more that was turned down or ran out ends the chain where it is.
  if (chain.budgetOfferId !== null && chain.status === "waiting") {
    const offer = await offerStateOf(db, chain.budgetOfferId);
    const open = offer?.state === "open" && offer.expiresAt.getTime() > now;
    if (!open && offer?.state !== "taken") {
      await finishChain(look, {
        do: "finish",
        outcome: "cancelled",
        why: offer?.state === "declined" ? "declined" : "lapsed",
      });
      await releaseChain(db, {
        chainId: chain.id,
        token,
        now,
        status: look.chain.status,
        wakeAt: null,
        owed: look.owed,
      });
      return true;
    }
    if (open) {
      await releaseChain(db, {
        chainId: chain.id,
        token,
        now,
        wakeAt: wakeOf(look),
        owed: look.owed,
      });
      return false;
    }
    if (freshAnswer(offer, now)) look.answered = true;
  }
  const legCost = legCostFor(plane, chain);
  /* oxlint-disable eslint/no-await-in-loop -- Each move reads what the last one wrote. */
  for (let made = 0; made < movesPerLook; made += 1) {
    const move = chainMoves(factsOf(look), legCost);
    const next = await apply(look, move);
    if (next === "stop") break;
    look.steps = await stepsOfChain(db, chain.id);
  }
  /* oxlint-enable eslint/no-await-in-loop */
  await releaseChain(db, {
    chainId: chain.id,
    token,
    now,
    status: look.chain.status,
    cursor: look.chain.cursor,
    round: look.chain.round,
    wakeAt: chainHasEnded(look.chain.status) ? null : wakeOf(look),
    owed: look.owed,
  });
  return true;
}

/** Whether their answer to this offer came a moment ago, so what follows it answers them. */
function freshAnswer(
  offer: Awaited<ReturnType<typeof offerStateOf>>,
  now: number
) {
  return (
    offer?.state === "taken" &&
    offer.answeredAt !== null &&
    now - offer.answeredAt.getTime() < answerFreshMs
  );
}

/** When to look again: a wait's own clock or the next round, else a backstop. */
function wakeOf(look: Look) {
  const { chain, now } = look;
  const ends = chain.endsAt.getTime();
  if (chain.status === "sleeping") {
    const waits = look.steps.flatMap((step) =>
      step.status === "waiting" && step.wakeAt !== null
        ? [step.wakeAt.getTime()]
        : []
    );
    const at = waits.length > 0 ? Math.min(...waits) : chain.wakeAt?.getTime();
    return Math.min(ends, at ?? now + backstopMs);
  }
  return Math.min(ends, now + backstopMs);
}

function setChain(
  look: Look,
  change: Partial<Pick<ChainRow, "status" | "cursor" | "round" | "wakeAt">>
) {
  look.chain = { ...look.chain, ...change };
}

/** One move, applied. "stop" when the look should let go. */
async function apply(look: Look, move: ChainMove): Promise<"go" | "stop"> {
  const { chain, now } = look;
  switch (move.do) {
    case "wait":
      return "stop";
    case "advance":
      setChain(look, { cursor: move.to, status: "running" });
      return "go";
    case "complete":
      await updateChainStep(db, {
        chainId: chain.id,
        place: move.place,
        set: { status: "done", outcome: "done", endedAt: new Date(now) },
        now,
      });
      await noteChain(db, {
        chainId: chain.id,
        conversationId: chain.conversationId,
        code: "woke",
        place: move.place,
        now,
      });
      return "go";
    case "finish":
      await finishChain(look, move);
      return "stop";
    case "next_round":
      await resetChainRound(db, { chainId: chain.id, now });
      setChain(look, {
        status: "sleeping",
        cursor: 1,
        round: chain.round + 1,
        wakeAt: new Date(move.at),
      });
      await noteChain(db, {
        chainId: chain.id,
        conversationId: chain.conversationId,
        code: "round",
        count: chain.round + 1,
        now,
      });
      return "stop";
    case "sleep":
      await updateChainStep(db, {
        chainId: chain.id,
        place: move.place,
        set: {
          status: "waiting",
          wakeAt: new Date(move.until),
          startedAt: new Date(now),
        },
        now,
      });
      setChain(look, { status: "sleeping" });
      await noteChain(db, {
        chainId: chain.id,
        conversationId: chain.conversationId,
        code: "slept",
        place: move.place,
        now,
      });
      return "go";
    case "start_leg":
      return startLeg(look, move.place, move.leg);
    case "arm_watch":
      return armWatch(look, move.place);
    case "ask":
      return askStep(look, move.place);
    case "act":
      return actStep(look, move.place, false);
    case "make":
      return makeStep(look, move.place);
    case "tell":
      return tellStep(look, move.place);
    case "wait_paid":
      return waitPaid(look, move.place);
    case "ask_budget":
      return askBudget(look, move.place);
  }
  return "stop";
}

// Reconciling with what holds each step's work -----------------------------------------------------

/**
 * What the rows holding a step's work say happened since the last look, written on the step: an
 * answer to its question, a watch that ended without a hit, a leg whose end nobody wrote. This is
 * also what makes a restart in the middle of a chain safe: everything is read again from there.
 */
async function reconcile(look: Look) {
  const { chain, now } = look;
  /* oxlint-disable eslint/no-await-in-loop -- A chain has at most eight steps. */
  for (const step of look.steps) {
    if (step.status !== "running" && step.status !== "waiting") continue;
    const spec = specAt(look, step.place);
    if (!spec) continue;
    if (step.offerId !== null && step.status === "waiting") {
      const offer = await offerStateOf(db, step.offerId);
      const lapsed =
        !offer ||
        offer.state === "expired" ||
        offer.state === "withdrawn" ||
        (offer.state === "open" && offer.expiresAt.getTime() <= now);
      if (offer?.state === "taken") {
        if (freshAnswer(offer, now)) look.answered = true;
        await answered(look, step, spec);
      } else if (offer?.state === "declined") {
        await updateChainStep(db, {
          chainId: chain.id,
          place: step.place,
          set: { status: "done", outcome: "no", endedAt: new Date(now) },
          now,
        });
      } else if (lapsed) {
        await updateChainStep(db, {
          chainId: chain.id,
          place: step.place,
          set: { status: "done", outcome: "lapsed", endedAt: new Date(now) },
          now,
        });
      }
      continue;
    }
    if (spec.kind === "watch" && step.monitorId !== null) {
      const standing = await watchStandingOf(db, step.monitorId);
      const status = standing?.status;
      if (status === undefined) {
        // Made on the step and never written: made now, with the same id.
        await createWatch(look, step.place, spec, step.monitorId);
      } else if (
        step.status === "running" &&
        standing?.answered === true &&
        (status === "active" || status === "paused")
      ) {
        // An errand watch whose every To party has answered, by its own record (ae-decouple,
        // AE95): the step moves on, the watch having told it, and the watch goes on.
        await updateChainStep(db, {
          chainId: chain.id,
          place: step.place,
          set: { status: "done", outcome: "hit", endedAt: new Date(now) },
          from: ["running"],
          now,
        });
        await noteChain(db, {
          chainId: chain.id,
          conversationId: chain.conversationId,
          code: "hit",
          place: step.place,
          now,
        });
        traceMetric("chain.hit", 1, { market: chain.market, kind: "reply" });
      } else if (
        status === "expired" ||
        status === "failed" ||
        status === "stopped" ||
        status === "done"
      ) {
        await updateChainStep(db, {
          chainId: chain.id,
          place: step.place,
          set: {
            status: "done",
            outcome: status === "failed" ? "failed" : "lapsed",
            endedAt: new Date(now),
          },
          from: ["running"],
          now,
        });
      }
      continue;
    }
    if (step.taskId !== null && step.status === "running") {
      if (spec.kind === "act" && step.outcome === "done") {
        // The browser got as far as it could, and its findings are on the step.
        await settleAct(
          look,
          step,
          spec,
          await finishCheckout(actContextOf(look, step, spec, false))
        );
        continue;
      }
      const root = await readTask(db, step.taskId);
      // A leg whose end nobody wrote, half an hour after it ended: ended as it stands.
      if (
        root &&
        !isOpenTask(root.status) &&
        (root.finishedAt?.getTime() ?? now) < now - 30 * 60_000
      ) {
        await updateChainStep(db, {
          chainId: chain.id,
          place: step.place,
          set: {
            status: "done",
            outcome: legOutcomeOf(root, []),
            endedAt: new Date(now),
          },
          from: ["running"],
          now,
        });
      }
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  look.steps = await stepsOfChain(db, chain.id);
}

/** Their yes to a step's question, read off its taken offer. */
async function answered(look: Look, step: ChainStepRow, spec: ChainStep) {
  const { chain, now } = look;
  if (spec.kind === "act") {
    // After the browser's total went past a bound, their yes takes it as it stands: nothing runs
    // again. Before the act ran, their yes runs it now.
    if (findingsOf(step)?.checkout !== undefined) {
      await settleAct(look, step, spec, { status: "done" });
      return;
    }
    const result = await runAct(
      actContextOf(look, { ...step, offerId: null }, spec, true)
    );
    await settleAct(look, { ...step, offerId: null }, spec, result);
    return;
  }
  await updateChainStep(db, {
    chainId: chain.id,
    place: step.place,
    set: {
      status: "done",
      outcome: spec.kind === "ask" ? "yes" : "done",
      endedAt: new Date(now),
    },
    now,
  });
}

// Steps ---------------------------------------------------------------------------------------------

/**
 * A step's words as the chain's rows keep them by their pieces (`stepWordsOf`), read off the rows
 * as a leg or a reminder starts, never off a row a look holds and changes: `no_words` where the
 * chain or the step is gone.
 */
async function keptStepWords(
  chainId: string,
  place: number
): Promise<ReturnType<typeof stepWordsOf>> {
  const row = await readChain(db, chainId);
  const step = await chainStepAt(db, { chainId, place });
  if (row === undefined || step === undefined) {
    return { outcome: "unread", reason: "no_words" };
  }
  return stepWordsOf(row, step);
}

/**
 * What a step found, laid out as data, as its row keeps it (`foundDataAt`): the step a leg reads
 * from, or, where that one is gone, the leg's own.
 */
async function foundDataOf(chainId: string, from: number, place: number) {
  const source = await chainStepAt(db, { chainId, place: from });
  return foundDataAt(db, {
    chainId,
    place: source === undefined ? place : from,
  });
}

/** A job's or a make's leg: an ordinary worker of up to 15 minutes, carrying what came before. */
async function startLeg(
  look: Look,
  place: number,
  leg: number
): Promise<"go" | "stop"> {
  const { chain, now, plane } = look;
  const spec = specAt(look, place);
  const step = rowAt(look, place);
  if (!spec || !step || (spec.kind !== "job" && spec.kind !== "make")) {
    return "stop";
  }
  const worker = spec.kind === "job" ? spec.worker : "research";
  const kind = workerKinds[worker];
  const origin = `chain:${chain.id}:${String(place)}:${String(chain.round)}:${String(leg)}`;
  const existing = await taskOfOrigin(db, origin);
  if (existing) {
    await updateChainStep(db, {
      chainId: chain.id,
      place,
      set: { status: "running", legs: leg, taskId: existing.id, outcome: null },
      now,
    });
    setChain(look, { status: "running" });
    return "stop";
  }
  // The leg's words as the chain's row keeps them, each of the kind it came in as: their own words
  // from the turn that planned it, and the plan's and the step's as the model wrote them (the cold
  // check on batch 7b's fixes, R2), never the plan's text framed here. A chain kept before its
  // words were kept so, or a plan built in code, words no leg: the step is refused, no other leg is
  // tried, and the chain stops there and says why. Read off the chain's rows as it starts.
  const read = await keptStepWords(chain.id, place);
  // A leg is worded by the model's own words: our seeds word the sends, watches, reminders and
  // drafts of a plan built in code (the convergence cold check on batch 7b), and no plan built in
  // code has a leg, so a seed where a leg's words stand starts none, as a plan with no words.
  const legWords =
    read.outcome === "read" &&
    !isSeedPiece(read.planLabel) &&
    !isSeedPiece(read.stepLabel) &&
    !isSeedPiece(read.told)
      ? {
          request: read.request,
          planLabel: read.planLabel,
          stepLabel: read.stepLabel,
          told: read.told,
        }
      : undefined;
  if (
    legWords === undefined ||
    (spec.kind === "job" && legWords.told === undefined)
  ) {
    look.why =
      unwordedWhy[read.outcome === "unread" ? read.reason : "no_words"];
    await updateChainStep(db, {
      chainId: chain.id,
      place,
      set: { status: "failed", outcome: "refused", endedAt: new Date(now) },
      now,
    });
    return "go";
  }
  const market = ownEntry(plane.markets, chain.market);
  if (!market) {
    look.why = "it isn't open here.";
    await failStep(look, place);
    return "go";
  }
  const reserved = envelopeReservation({
    envelopeMicros: chain.budgetMicros,
    spentMicros: chain.spentMicros,
    askedMicros: kind.budgetMicros,
    minBudgetMicros: market.tasks.minBudgetMicros,
  });
  if (reserved.outcome === "refused") return askBudget(look, place);
  const stack = productionComposition.stackFor(chain.market);
  const grantedTools = await grantForKind(stack, ctlOf(chain, 5000), worker);
  if (grantedTools.length <= 1) {
    look.why = "the tools it needs aren't open to me here right now.";
    await failStep(look, place);
    return "go";
  }
  // What the stretches before and the earlier steps found, our record of it, read off the chain's
  // rows as the leg starts (the cold check on batch 7b's fixes), never off a row the look holds.
  const kept = await chainStepAt(db, { chainId: chain.id, place });
  const carried = kept?.carry ?? null;
  const sources = await Promise.all(
    (spec.kind === "make"
      ? spec.from
      : spec.from === undefined
        ? []
        : [spec.from]
    ).map((from) => foundDataOf(chain.id, from, place))
  );
  // The chain's words as its row keeps them, read above, and what was found (PRG239).
  const words = chainLegWords({
    spec,
    stepLabel: legWords.stepLabel,
    worker,
    leg,
    carry: carried === null ? null : framedFromRecord(carried),
    found: sources.map((data) =>
      data === undefined ? undefined : framedFromRecord(data)
    ),
    request: legWords.request,
    planLabel: legWords.planLabel,
    assignment: legWords.told,
  });
  const created = await createTask(db, {
    conversationId: chain.conversationId,
    userId: chain.userId,
    market: chain.market,
    channel: chain.channel,
    subjectHash: chain.subjectHash,
    originTurnKey: origin,
    kind: worker,
    label: spec.label.slice(0, 60),
    // What the gates and the judge read as what they asked: their own words from the turn that
    // planned it, and the step they said yes to.
    asked: words.asked,
    vouchedHosts: chain.vouchedHosts,
    told: words.told,
    prompts: await promptsFor({ market: chain.market }),
    grantedTools,
    readOnly: kind.readOnly,
    tainted: false,
    stepLimit: kind.stepLimit,
    deadlineAt: new Date(now + legDeadlineMs(kind.deadlineMs)),
    askedMicros: reserved.budgetMicros,
    // The person's own day, as the meter holds them to it (a tester's at `internal`, CBT4), so a
    // job is never granted money the meter would then cut it off from (PRG212, PRG214).
    ceiling: productionComposition.spendFor(chain.market, chain.subjectHash),
    limits: market.tasks,
    traceIdFor: newTraceId,
    now,
  });
  if (created.outcome === "refused") {
    look.why = "today's budget for work is used up, so I'll stop here.";
    await failStep(look, place);
    return "go";
  }
  if (created.existing === true) {
    // A look that overlapped this one started this leg a moment ago (RW10): it is that one, as if
    // it had been found above, and nothing is started or said again.
    await updateChainStep(db, {
      chainId: chain.id,
      place,
      set: {
        status: "running",
        legs: leg,
        taskId: created.root.id,
        outcome: null,
      },
      now,
    });
    setChain(look, { status: "running" });
    return "stop";
  }
  await updateChainStep(db, {
    chainId: chain.id,
    place,
    set: {
      status: "running",
      legs: leg,
      taskId: created.root.id,
      outcome: null,
      startedAt: new Date(now),
    },
    now,
  });
  setChain(look, { status: "running" });
  await noteChain(db, {
    chainId: chain.id,
    conversationId: chain.conversationId,
    code: "leg_started",
    place,
    count: leg,
    now,
  });
  tickSoon();
  return "stop";
}

async function failStep(look: Look, place: number) {
  await updateChainStep(db, {
    chainId: look.chain.id,
    place,
    set: { status: "failed", outcome: "failed", endedAt: new Date(look.now) },
    now: look.now,
  });
}

/** The monitor a watch step runs on, made with the id already written on the step. */
async function createWatch(
  look: Look,
  place: number,
  spec: Extract<ChainStep, { kind: "watch" }>,
  id: string
) {
  const { chain, now } = look;
  const scope = scopeOfChain(chain);
  await ensureScope(scope);
  const fasterAgreed =
    spec.everyMinutes !== undefined && spec.everyMinutes < 60;
  const everyMinutes = monitorEveryMinutes({
    asked: spec.everyMinutes ?? defaultEveryMinutes(spec.target.kind),
    fasterAgreed,
  });
  const made = await createMonitor(db, {
    id,
    scope,
    market: chain.market,
    conversationChannel: chain.channel,
    conversationId: chain.conversationId,
    label: spec.label,
    target: spec.target,
    state: {},
    host: monitorHost(spec.target),
    everyMinutes,
    fasterAgreed,
    afterHit: "stop",
    offer: "none",
    // Its first look reads where it stands, so a later one can tell a change (MN1).
    nextCheckAt: now,
    expiresAt: Math.min(now + spec.days * dayMs, chain.endsAt.getTime()),
    now,
  }).catch((cause: unknown) => {
    // Made already by a look that died after it: the same id, so it stands.
    logFailure("chain watch", cause);
    return { outcome: "created" as const };
  });
  return made.outcome;
}

/**
 * A watch step finished from its handed errand watch, never armed (ae-fix, AE88): the watch
 * ended before the step started, or every party had answered while it waited (ae-simplify, AE90),
 * which the findings on the step say. A watch that goes on is left looking; the step is a hit
 * where an answer reached it, else lapsed or failed as the watch ended.
 */
async function finishFromHandedWatch(
  look: Look,
  place: number,
  step: ChainStepRow,
  standing: NonNullable<Awaited<ReturnType<typeof watchStandingOf>>>
): Promise<"go"> {
  const { chain, now } = look;
  const found = findingsOf(step);
  const { status } = standing;
  const hit =
    (found !== undefined || standing.answered) &&
    (status === "done" || status === "active" || status === "paused");
  await updateChainStep(db, {
    chainId: chain.id,
    place,
    set: {
      status: "done",
      outcome: hit ? "hit" : status === "failed" ? "failed" : "lapsed",
      startedAt: new Date(now),
      endedAt: new Date(now),
    },
    from: ["pending"],
    now,
  });
  if (hit) {
    await noteChain(db, {
      chainId: chain.id,
      conversationId: chain.conversationId,
      code: "hit",
      place,
      now,
    });
    traceMetric("chain.hit", 1, { market: chain.market, kind: "reply" });
  }
  setChain(look, { status: "running" });
  return "go";
}

async function armWatch(look: Look, place: number): Promise<"go" | "stop"> {
  const spec = specAt(look, place);
  const step = rowAt(look, place);
  if (spec?.kind !== "watch" || !step) return "stop";
  const id = step.monitorId ?? randomUUID();
  // The errand watch the chain's own mail made (ae-fix, AE84) is this step's watch: taken as it
  // stands, never made again.
  const standing =
    step.status === "pending" && step.monitorId !== null
      ? await watchStandingOf(db, step.monitorId)
      : undefined;
  const adopted =
    standing?.status === "active" || standing?.status === "paused";
  // The handed watch ended before this step started (ae-fix, AE88), or every party answered while
  // the step waited and the watch went on (ae-simplify, AE90), by what it found or by the watch's
  // own record (ae-decouple, AE95): the watch said it, and the step finishes now, never made again
  // on an id that is done.
  if (
    standing !== undefined &&
    (!adopted || findingsOf(step) !== undefined || standing.answered)
  ) {
    return finishFromHandedWatch(look, place, step, standing);
  }
  await updateChainStep(db, {
    chainId: look.chain.id,
    place,
    set: { status: "running", monitorId: id, startedAt: new Date(look.now) },
    now: look.now,
  });
  const made = adopted
    ? ("created" as const)
    : await createWatch(look, place, spec, id);
  if (made === "full") {
    look.why = "you're already watching as many things as I can.";
    await failStep(look, place);
    return "go";
  }
  setChain(look, { status: "running" });
  await noteChain(db, {
    chainId: look.chain.id,
    conversationId: look.chain.conversationId,
    code: "armed",
    place,
    now: look.now,
  });
  return "stop";
}

async function askStep(look: Look, place: number): Promise<"go" | "stop"> {
  const spec = specAt(look, place);
  if (spec?.kind !== "ask") return "stop";
  const from =
    spec.from === undefined
      ? undefined
      : findingsOf(
          rowAt(look, spec.from) ?? {
            findings: null,
          }
        );
  const text = [
    from?.summary === undefined
      ? undefined
      : fillChain(look.copy.chainHitTold, {
          handle: look.handle,
          job: look.errand.label,
          what: from.summary,
        }),
    `${look.errand.label}: ${spec.question}`,
  ]
    .filter(Boolean)
    .join("\n");
  const offerId = await askThem(look, place, text);
  await updateChainStep(db, {
    chainId: look.chain.id,
    place,
    set: { status: "waiting", offerId, startedAt: new Date(look.now) },
    now: look.now,
  });
  setChain(look, { status: "waiting" });
  return "stop";
}

function actContextOf(
  look: Look,
  step: ChainStepRow,
  spec: Extract<ChainStep, { kind: "act" }>,
  answeredYes: boolean
): ActContext {
  return {
    chain: look.chain,
    plan: look.plan,
    step,
    spec,
    // What its reminder says, as the chain's rows keep the model's words for it (R2), read off
    // them when a reminder is set: none where the chain keeps none, a plan built in code or one
    // kept before.
    said: async () => {
      const read = await keptStepWords(look.chain.id, step.place);
      return read.outcome === "read"
        ? { outcome: "read", words: read.told ?? read.stepLabel }
        : read;
    },
    // The page its checkout opens where what it reads found none, as the chain's rows keep the
    // model's words for it, read off them as it starts: the step's name, the plan's page and site.
    planned: async () => {
      const read = await keptStepWords(look.chain.id, step.place);
      if (read.outcome === "unread") return read;
      // A page is the model's to name: a plan built in code names none (its steps are our seeds).
      return isSeedPiece(read.stepLabel)
        ? { outcome: "unread", reason: "no_words" }
        : {
            outcome: "read",
            title: read.stepLabel,
            address: read.address,
            site: read.site,
          };
    },
    steps: look.steps,
    handle: look.handle,
    copy: look.copy,
    zone: look.chain.zone ?? undefined,
    now: look.now,
    answeredYes,
    ask: (text, yesLabel) =>
      askThem(look, step.place, text, { yesLabel, what: "act" }),
    tell: async (text, key, options) => {
      await say(look, text, key, {
        named: answeredYes,
        whileRunning: options?.whileItRuns === true ? step.place : undefined,
      });
    },
    findingsOf: (place) =>
      place === undefined
        ? undefined
        : findingsOf(rowAt(look, place) ?? { findings: null }),
  };
}

/** What an act came to, written on its step. */
async function settleAct(
  look: Look,
  step: ChainStepRow,
  spec: Extract<ChainStep, { kind: "act" }>,
  result: ActResult
) {
  const { chain, now } = look;
  switch (result.status) {
    case "done":
      await updateChainStep(db, {
        chainId: chain.id,
        place: step.place,
        set: { status: "done", outcome: "done", endedAt: new Date(now) },
        now,
      });
      await noteChain(db, {
        chainId: chain.id,
        conversationId: chain.conversationId,
        code: "acted",
        place: step.place,
        now,
      });
      return;
    case "running":
      await updateChainStep(db, {
        chainId: chain.id,
        place: step.place,
        set: {
          status: "running",
          taskId: result.taskId,
          outcome: null,
          offerId: null,
          startedAt: new Date(now),
        },
        now,
      });
      setChain(look, { status: "running" });
      await noteChain(db, {
        chainId: chain.id,
        conversationId: chain.conversationId,
        code: "covered",
        place: step.place,
        now,
      });
      return;
    case "waiting":
      await updateChainStep(db, {
        chainId: chain.id,
        place: step.place,
        set: { status: "waiting", outcome: "asked", offerId: result.offerId },
        now,
      });
      setChain(look, { status: "waiting" });
      await noteChain(db, {
        chainId: chain.id,
        conversationId: chain.conversationId,
        code:
          spec.action === "mail_send" || spec.action === "crm_write"
            ? "asked"
            : "not_covered",
        place: step.place,
        now,
      });
      return;
    case "failed":
      look.why = result.why;
      await updateChainStep(db, {
        chainId: chain.id,
        place: step.place,
        set: {
          status: "failed",
          outcome: result.outcome,
          endedAt: new Date(now),
        },
        now,
      });
  }
}

async function actStep(
  look: Look,
  place: number,
  answeredYes: boolean
): Promise<"go" | "stop"> {
  const spec = specAt(look, place);
  const step = rowAt(look, place);
  if (spec?.kind !== "act" || !step) return "stop";
  const result = await runAct(actContextOf(look, step, spec, answeredYes));
  await settleAct(look, step, spec, result);
  return result.status === "done" || result.status === "failed" ? "go" : "stop";
}

/** A page or a document, made by a research leg; a draft, handed to a turn with its brief. */
async function makeStep(look: Look, place: number): Promise<"go" | "stop"> {
  const spec = specAt(look, place);
  const step = rowAt(look, place);
  if (spec?.kind !== "make" || !step) return "stop";
  if (spec.what !== "draft") return startLeg(look, place, 1);
  const { chain, now, copy } = look;
  // What the draft is called and says, as the chain's rows keep them (the convergence cold check on
  // batch 7b): the model's own words, or our seeds' for a plan built in code, placed through the
  // registry now, never the plan's text. A chain that keeps neither drafts nothing, and says why.
  const read = await keptStepWords(chain.id, place);
  if (read.outcome === "unread") {
    look.why = unwordedWhy[read.reason];
    await updateChainStep(db, {
      chainId: chain.id,
      place,
      set: { status: "failed", outcome: "refused", endedAt: new Date(now) },
      now,
    });
    return "go";
  }
  const prompts = await promptsFor({ market: chain.market });
  const placed = (word: FramedWords<"model"> | SeedPiece) =>
    isSeedPiece(word) ? prompts.piece(word).text : word.words;
  const label = placed(read.stepLabel);
  const key = `chain:${chain.id}:${String(place)}:${String(chain.round)}:draft`;
  const text = fillChain(copy.chainDraftOffer, {
    handle: look.handle,
    job: look.errand.label,
    label,
  });
  const offer = await keepOffer(db, {
    conversationId: chain.conversationId,
    userId: chain.userId,
    market: chain.market,
    channel: chain.channel,
    errandId: chain.errandId,
    source: "help",
    action: "tool",
    tool: "mail-draft-reply",
    label,
    line: text,
    slots: {
      to: (spec.to ?? []).join(", "),
      says: placed(read.told ?? read.stepLabel),
    },
    messageKey: `${proactiveKeyPrefix}${key}`,
    standsMs: askStandsMs,
    now,
  });
  await updateChainStep(db, {
    chainId: chain.id,
    place,
    set: { status: "waiting", offerId: offer.id, startedAt: new Date(now) },
    now,
  });
  await say(look, text, key, {
    offerId: offer.id,
    buttons: [
      [
        {
          kind: "callback",
          label: copy.buttonYes,
          value: offerAnswerKey(offer.id, "y"),
        },
        {
          kind: "callback",
          label: copy.buttonNo,
          value: offerAnswerKey(offer.id, "n"),
        },
      ],
    ],
  });
  setChain(look, { status: "waiting" });
  return "stop";
}

/** One line per item, as code writes them: its name, price, site and page. */
function itemLines(items: readonly ChainItem[]) {
  return items
    .slice(0, 8)
    .map((item, index) =>
      [
        `${String(index + 1)}. ${item.title}`,
        item.priceMinor === undefined
          ? ""
          : `, ${minorShown(item.priceMinor, item.currency)}`,
        item.site === undefined ? "" : ` (${item.site})`,
        item.date === undefined ? "" : `, ${item.date}`,
        item.link === undefined ? "" : `\n${item.link}`,
      ].join("")
    )
    .join("\n");
}

/** What a tell says: only what is new, only what moved, or what its step found. Silence for none. */
async function tellStep(look: Look, place: number): Promise<"go" | "stop"> {
  const { chain, now, copy, plan } = look;
  const spec = specAt(look, place);
  const step = rowAt(look, place);
  if (spec?.kind !== "tell" || !step) return "stop";
  const fromPlace = spec.from ?? place - 1;
  const source = rowAt(look, fromPlace);
  const sourceSpec = specAt(look, fromPlace);
  const findings = source ? findingsOf(source) : undefined;
  const only =
    spec.only ?? (sourceSpec?.kind === "job" ? sourceSpec.only : undefined);
  const percent =
    spec.movedPercent ??
    (sourceSpec?.kind === "job" ? sourceSpec.movedPercent : undefined);
  const key = `chain:${chain.id}:${String(place)}:${String(chain.round)}:tell`;
  const askedForThisTime = plan.repeat !== undefined;
  // A job's made files go with the tell of what it found (F83).
  const filesOf = sourceSpec?.kind === "job" ? source?.taskId : undefined;
  const quiet = async () => {
    await updateChainStep(db, {
      chainId: chain.id,
      place,
      set: { status: "done", outcome: "nothing_new", endedAt: new Date(now) },
      now,
    });
    await noteChain(db, {
      chainId: chain.id,
      conversationId: chain.conversationId,
      code: "nothing_new",
      place,
      count: findings?.items.length ?? 0,
      now,
    });
    return "go" as const;
  };
  if (only === "new") {
    const fresh = newFindings(findings?.items ?? [], new Set(step.told));
    if (fresh.length === 0) return quiet();
    await say(
      look,
      [
        fillChain(copy.chainNew, {
          handle: look.handle,
          label: look.errand.label,
        }),
        itemLines(fresh),
      ].join("\n"),
      key,
      { named: askedForThisTime, filesOf }
    );
    await updateChainStep(db, {
      chainId: chain.id,
      place,
      set: {
        status: "done",
        outcome: "told",
        told: [...step.told, ...fresh.map((item) => item.key)].slice(-500),
        endedAt: new Date(now),
      },
      now,
    });
    await noteChain(db, {
      chainId: chain.id,
      conversationId: chain.conversationId,
      code: "told",
      place,
      count: fresh.length,
      said: true,
      now,
    });
    return "go";
  }
  if (only === "moved") {
    const value =
      findings?.value ??
      (findings?.items[0]?.priceMinor === undefined
        ? undefined
        : {
            minor: findings.items[0].priceMinor,
            currency: findings.items[0].currency,
          });
    if (
      value === undefined ||
      !movedEnough({
        toldMinor: step.toldMinor ?? undefined,
        nowMinor: value.minor,
        percent,
      })
    ) {
      return quiet();
    }
    await say(
      look,
      fillChain(copy.chainMoved, {
        handle: look.handle,
        label: look.errand.label,
        value: minorShown(value.minor, value.currency),
        was:
          step.toldMinor === null
            ? "not told before"
            : minorShown(step.toldMinor, value.currency),
      }),
      key,
      { named: askedForThisTime, filesOf }
    );
    await updateChainStep(db, {
      chainId: chain.id,
      place,
      set: {
        status: "done",
        outcome: "told",
        toldMinor: value.minor,
        endedAt: new Date(now),
      },
      now,
    });
    await noteChain(db, {
      chainId: chain.id,
      conversationId: chain.conversationId,
      code: "told",
      place,
      minor: value.minor,
      currency: value.currency,
      said: true,
      now,
    });
    return "go";
  }
  const words = [
    fillChain(copy.chainFound, { handle: look.handle, label: spec.label }),
    findings?.summary,
    findings === undefined ? undefined : itemLines(findings.items),
    findings?.doubted === undefined
      ? undefined
      : fillChain(copy.chainFoundDoubt, { doubt: findings.doubted }),
  ]
    .filter((part) => part !== undefined && part !== "")
    .join("\n");
  if (findings === undefined || words.split("\n").length <= 1) {
    // A chain that runs once and has nothing to tell from a job would hide that the job found
    // nothing it could stand behind, or never ran: it stops instead, and says so, with the job's
    // own gap as the reason where it gave one (HX86). A repeating one says nothing new as before.
    if (!askedForThisTime && sourceSpec?.kind === "job") {
      look.why = findings?.gap ?? look.why;
      await failStep(look, place);
      return "go";
    }
    return quiet();
  }
  await say(look, words, key, { named: askedForThisTime, filesOf });
  await updateChainStep(db, {
    chainId: chain.id,
    place,
    set: { status: "done", outcome: "told", endedAt: new Date(now) },
    now,
  });
  await noteChain(db, {
    chainId: chain.id,
    conversationId: chain.conversationId,
    code: "told",
    place,
    count: findings.items.length,
    said: true,
    now,
  });
  return "go";
}

/** The payment handed back, and a wait for their [I've paid] or "paid". */
async function waitPaid(look: Look, place: number): Promise<"go" | "stop"> {
  const { copy } = look;
  const checkout = [...look.steps]
    .filter((step) => step.place < place)
    .map((step) => findingsOf(step)?.checkout)
    .findLast((found) => found !== undefined);
  // The site confirmed the purchase: it is paid, so nothing is handed back to pay again (cold
  // audit 212), and the chain goes on.
  if (checkout?.stage === "confirmed") {
    await updateChainStep(db, {
      chainId: look.chain.id,
      place,
      set: {
        status: "done",
        outcome: "done",
        startedAt: new Date(look.now),
        endedAt: new Date(look.now),
      },
      now: look.now,
    });
    return "go";
  }
  const total =
    checkout?.totalMinor === undefined
      ? ""
      : `, ${minorShown(checkout.totalMinor, checkout.currency)} with fees`;
  const offerId = await askThem(
    look,
    place,
    fillChain(copy.chainPayHandBack, {
      handle: look.handle,
      job: look.errand.label,
      site: checkout?.site ?? "the site",
      total,
    }),
    { yesLabel: copy.chainPaid, standsMs: paidStandsMs, what: "paid" }
  );
  await updateChainStep(db, {
    chainId: look.chain.id,
    place,
    set: { status: "waiting", offerId, startedAt: new Date(look.now) },
    now: look.now,
  });
  setChain(look, { status: "waiting" });
  return "stop";
}

/** The envelope is spent: one question before it spends more (N11). */
async function askBudget(look: Look, place: number): Promise<"go" | "stop"> {
  const { chain, copy, now } = look;
  // Asked already: it waits on that answer, and is never asked twice.
  if (chain.budgetOfferId !== null) {
    setChain(look, { status: "waiting" });
    return "stop";
  }
  const key = `chain:${chain.id}:budget:${String(chain.round)}:${String(place)}`;
  const offer = await keepOffer(db, {
    conversationId: chain.conversationId,
    userId: chain.userId,
    market: chain.market,
    channel: chain.channel,
    errandId: chain.errandId,
    source: "help",
    action: "chain",
    label: look.plan.label,
    line: "budget",
    slots: { chain: chain.id, place: -1 },
    messageKey: `${proactiveKeyPrefix}${key}`,
    standsMs: askStandsMs,
    now,
  });
  await setBudgetOffer(db, { chainId: chain.id, offerId: offer.id });
  look.chain = { ...look.chain, budgetOfferId: offer.id };
  await say(
    look,
    fillChain(copy.chainBudgetAsk, {
      handle: look.handle,
      label: look.errand.label,
      amount: microsShown(chain.budgetMicros),
      more: microsShown(chain.estimateMicros),
    }),
    key,
    {
      offerId: offer.id,
      buttons: [
        [
          {
            kind: "callback",
            label: copy.buttonYes,
            value: offerAnswerKey(offer.id, "y"),
          },
          {
            kind: "callback",
            label: copy.buttonNo,
            value: offerAnswerKey(offer.id, "n"),
          },
        ],
      ],
    }
  );
  await noteChain(db, {
    chainId: chain.id,
    conversationId: chain.conversationId,
    code: "budget_asked",
    place,
    minor: Math.ceil(chain.budgetMicros / 10_000),
    currency: "USD",
    said: true,
    now,
  });
  setChain(look, { status: "waiting" });
  return "stop";
}

/** The end: what it came to, one line where one is owed, its grants back and its watches stopped. */
async function finishChain(
  look: Look,
  move: Extract<ChainMove, { do: "finish" }>
) {
  const { chain, now, copy } = look;
  const status: ChainStatus = move.outcome;
  setChain(look, { status });
  await revokeGrants(db, { chainId: chain.id, now });
  await stopChainWork(chain, look.steps, now);
  const last = specAt(look, look.plan.steps.length);
  const spoke = last?.kind === "tell" || last?.kind === "act";
  const values = { handle: look.handle, label: look.errand.label };
  const line =
    move.why === "expired"
      ? fillChain(copy.chainEnded, values)
      : move.why === "declined"
        ? undefined
        : move.why === "lapsed"
          ? fillChain(copy.chainAskLapsed, values)
          : move.why === "failed" || move.why === "refused"
            ? fillChain(copy.chainFailed, {
                ...values,
                why: look.why ?? "something broke on my side.",
              })
            : spoke || look.plan.repeat !== undefined
              ? undefined
              : fillChain(copy.chainDone, values);
  if (line !== undefined) {
    await say(look, line, `chain:${chain.id}:end`).catch((cause: unknown) => {
      logFailure("chain end line", cause);
    });
  }
  await markErrandEnded(db, {
    errandId: chain.errandId,
    outcome:
      status === "done" ? "done" : status === "failed" ? "failed" : "cancelled",
    now,
  });
  await noteChain(db, {
    chainId: chain.id,
    conversationId: chain.conversationId,
    code:
      status === "done" ? "done" : status === "failed" ? "failed" : "cancelled",
    said: line !== undefined,
    now,
  });
  traceMetric("chain.ended", 1, {
    market: chain.market,
    outcome: status,
    id: move.why,
  });
}

/**
 * Its own watches stopped and its legs cancelled: nothing of an ended chain goes on but an errand
 * watch its mail made, which tells their replies until they stop it or its time runs out (AE95).
 */
async function stopChainWork(
  chain: ChainRow,
  steps: readonly ChainStepRow[],
  now: number
) {
  const scope = scopeOfChain(chain);
  const legs = steps
    .filter((step) => step.taskId !== null && step.status === "running")
    .flatMap((step) => step.taskId ?? []);
  if (legs.length > 0) {
    await cancelTasks(undefined, legs, "stopped").catch((cause: unknown) => {
      logFailure("chain legs", cause);
    });
  }
  await Promise.all(
    steps
      .filter((step) => step.monitorId !== null && holdsWatch(step.status))
      .map(async (step) => {
        const id = step.monitorId ?? "";
        // An errand watch a mail send made is never the chain's to stop (ae-decouple, AE95): the
        // chain ending, lapsing, failing or being refused leaves it telling their replies, and
        // only their cancel or their stop ends it. A watch the chain made itself goes with it.
        if ((await watchStandingOf(db, id))?.errand === true) return;
        await setMonitorStatus(db, { scope, id, status: "stopped", now });
      })
      .map((stopping) =>
        stopping.catch((cause: unknown) => {
          logFailure("chain watch stop", cause);
        })
      )
  );
}

/**
 * What a chain's leg is asked and told, by its pieces (registry batch 7b, decision PRG239): what
 * they asked, their own words from the turn that planned it, then the plan's and the step's names
 * in a seed's line; what it is told, the model's assignment for the step or a make's seed, then a
 * blank line apart each a seed's: the stretch it carries on from, each earlier step's findings as
 * data, and how to hand back what it finds.
 */
export function chainLegWords(input: {
  readonly spec: Extract<ChainStep, { readonly kind: "job" | "make" }>;
  readonly stepLabel: FramedWords<"model">;
  readonly worker: string;
  readonly leg: number;
  readonly carry: FramedWords<"record"> | null;
  readonly found: readonly (FramedWords<"record"> | undefined)[];
  readonly request: FramedWords<"person"> | undefined;
  readonly planLabel: FramedWords<"model">;
  /** A job step's assignment as the chain's row keeps it (`stepWordsOf`), the model's own words. */
  readonly assignment: FramedWords<"model"> | undefined;
}): JobWords {
  const { spec } = input;
  const step = seedPiece("message/chain-leg.step", {
    plan: input.planLabel,
    step: input.stepLabel,
  });
  const asked: WrittenWords =
    input.request === undefined
      ? [{ seed: step }]
      : [
          { framed: input.request, read: "chain" },
          { seed: step, joined: "\n" },
        ];
  const handBack =
    input.worker === "connector"
      ? seedPiece("message/chain-leg.hand-back-findings")
      : spec.kind === "job" && spec.only !== undefined
        ? seedPiece("message/chain-leg.hand-back-options")
        : undefined;
  const own: WrittenPiece | undefined =
    spec.kind === "job"
      ? input.assignment === undefined || input.assignment.words === ""
        ? undefined
        : { framed: input.assignment, read: "plan" }
      : {
          seed: seedPiece("message/chain-leg.make", {
            what: spec.what === "page" ? "page" : "document",
            label: input.stepLabel,
          }),
        };
  const rest = [
    ...(input.leg > 1 && input.carry !== null
      ? [
          seedPiece("message/chain-leg.stretch", {
            leg: input.leg,
            legs: spec.kind === "job" ? spec.legs : 1,
            carry: framedAsData(input.carry),
          }),
        ]
      : []),
    ...input.found.flatMap((data) =>
      data === undefined
        ? []
        : [seedPiece("message/chain-leg.found", { found: framedAsData(data) })]
    ),
    ...(handBack === undefined ? [] : [handBack]),
  ];
  const [first, ...after] = rest;
  const told: WrittenWords | undefined =
    own === undefined
      ? first === undefined
        ? undefined
        : [
            { seed: first },
            ...after.map((seed) => ({ seed, joined: "\n\n" as const })),
          ]
      : [own, ...rest.map((seed) => ({ seed, joined: "\n\n" as const }))];
  if (told === undefined) throw new Error("A chain's leg is told something.");
  return { asked, told };
}
