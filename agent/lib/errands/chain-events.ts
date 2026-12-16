/**
 * What happens to a chain from outside it (wave 8, 8A; decisions CH1 to CH16): a watch's hit, a
 * leg's end, their answer to one of its offers, their [No], and their pause, resume or cancel. Each
 * writes what happened on the chain's own rows and marks it due, and the conductor's next look,
 * three times a minute (`agent/schedules/chains.ts`), carries it on. Kept apart from the conductor,
 * which needs the task machinery, so the files these are called from (the monitor sweep,
 * `deliverIfFinished`, `runOffer`, the door, `controlErrand`) take nothing that imports them back.
 */
import { z } from "zod";
import { formats } from "@core/ports/formats";
import { productionComposition } from "@compose/production";
import { amountOf } from "@core/browser/read-options";
import { fillChain } from "@core/errands/chain-copy";
import { handleText } from "@core/errands/model";
import {
  chainHasEnded,
  findingsText,
  holdsWatch,
  itemKey,
  refundableIn,
  shownPrice,
} from "@core/errands/machine";
import type { ChainFindings, ChainItem } from "@core/errands/machine";
import { grantsForPlan } from "@core/errands/plan";
import type { ChainPlan } from "@core/errands/plan";
import { nextBriefAt } from "@core/monitors/cadence";
import type { MonitorHit } from "@core/monitors/check";
import { errandToAnswered } from "@core/monitors/errand";
import { monitorHost } from "@core/monitors/model";
import { foundInRecord } from "@core/orchestration/hand-back";
import type { ConversationRef } from "@core/ports/channel";
import { db } from "@db";
import {
  addChainSpend,
  chainOfErrand,
  findingsOf,
  noteChain,
  offerStateOf,
  planOf,
  raiseChainBudget,
  readChain,
  revokeGrants,
  setBudgetOffer,
  setChainStatusByThem,
  startChain,
  stepOfMonitor,
  stepOfTask,
  stepsOfChain,
  updateChainStep,
  wakeChainRow,
} from "@db/services/chains";
import type { ChainRow } from "@db/services/chains";
import { markErrandEnded, readErrand } from "@db/services/errands";
import { setMonitorStatus, watchStandingOf } from "@db/services/monitors";
import type { Monitor } from "@db/services/monitors";
import { closeOffer, openTwinsOf, takeOffer } from "@db/services/offers";
import type { OfferRow } from "@db/services/offers";
import { evidenceOfTask } from "@db/services/tasks";
import { checkedFindings } from "./findings";
import type { TaskRow } from "@db/services/tasks";
import { accessScopeForUser } from "@shared/identity/access-scope";
import { sendOwed } from "../messaging/delivery";
import { logFailure, traceMetric } from "../messaging/trace";

/** Their scope, as their own tools hold it: by their principal, as monitors and schedules are. */
export function scopeOfChain(chain: Pick<ChainRow, "userId">) {
  return accessScopeForUser(`better-auth:${chain.userId}`);
}

/** A found figure as a card shows it, kept with the item where it was found. */
function priceOf(minor: number | undefined, currency: string | undefined) {
  if (minor === undefined) return undefined;
  const shown = shownPrice(minor, currency);
  return shown === "" ? undefined : shown;
}

/**
 * Its watches stopped, and the legs still running named for the caller to cancel through the task
 * machinery: nothing of an ended chain goes on.
 */
export async function stopChainWatches(chain: ChainRow, now: number) {
  const steps = await stepsOfChain(db, chain.id);
  const scope = scopeOfChain(chain);
  await Promise.all(
    steps
      // A watch handed to a step not yet started (the chain's own mail's, AE84) goes with it, and
      // so does an errand watch that went on after its step was done (AE90): their word ends it.
      // A done step's watch that has ended is left as it is.
      .filter(
        (step) =>
          step.monitorId !== null &&
          (holdsWatch(step.status) || step.status === "done")
      )
      .map((step) =>
        setMonitorStatus(db, {
          scope,
          id: step.monitorId ?? "",
          status: "stopped",
          now,
        }).catch((cause: unknown) => {
          logFailure("chain watch stop", cause);
        })
      )
  );
  return steps
    .filter((step) => step.taskId !== null && step.status === "running")
    .flatMap((step) => step.taskId ?? []);
}

/** When the next round of a repeating chain goes, where they are. */
export function nextRoundAt(plan: ChainPlan, zone: string | null, now: number) {
  if (!plan.repeat) return undefined;
  const days =
    plan.repeat.every === "day"
      ? [0, 1, 2, 3, 4, 5, 6]
      : [new Date(now).getUTCDay()];
  return nextBriefAt({
    target: { kind: "brief", brief: "day", at: plan.repeat.at, days },
    zone: zone ?? "UTC",
    now,
  });
}

/** What the step it reads from found, as data for a worker (`findingsText`). */
export function findingsData(findings: ChainFindings | undefined) {
  return findingsText(findings);
}

/** Their yes to a planned chain: the grants their yes made, the envelope, and its first look. */
async function startPlanned(chain: ChainRow, offerId: string, now: number) {
  const plan = planOf(chain);
  if (!plan) return undefined;
  const repeatAt = nextRoundAt(plan, chain.zone, now);
  const started = await startChain(db, {
    chainId: chain.id,
    budgetMicros: chain.estimateMicros,
    grants: grantsForPlan(plan, { now, endsAt: chain.endsAt.getTime() }),
    offerId,
    // A chain that repeats starts at its first time; any other, now.
    wakeAt: repeatAt ?? now,
    status: repeatAt === undefined ? "running" : "sleeping",
    now,
  });
  return started;
}

/**
 * A yes to one of a chain's offers, from `runOffer` (the offer is taken already): its [Start], a
 * budget it asked to raise, or one of its questions. It says one line and wakes the chain, which
 * says the rest. "started" when something moved.
 */
/** What a chain's offer is bound to: the chain, and its step's place (0 its [Start], -1 money). */
const chainSlotsSchema = z.object({
  chain: formats.uuid(),
  place: z.number().int().min(-1).max(8),
  /** A question asked again in the chat the chain moved to: the first it is a twin of (PO4). */
  twin: formats.uuid().optional(),
});

/**
 * A chain's question asked in two chats is one question (decision PO4): a yes or a no to either is
 * the answer to the first, which the conductor reads, and every other copy is withdrawn, so its
 * buttons say it is closed. Never throws: an answer already taken stands.
 */
async function settleOfferTwins(
  offer: Pick<OfferRow, "id" | "slots">,
  how: "taken" | "declined"
) {
  try {
    const first = chainSlotsSchema.safeParse(offer.slots).data?.twin;
    const now = Date.now();
    if (first !== undefined) {
      if (how === "taken") await takeOffer(db, { offerId: first, now });
      else await closeOffer(db, { offerId: first, state: "declined", now });
    }
    const twins = await openTwinsOf(db, first ?? offer.id);
    await Promise.all(
      twins
        .filter(({ id }) => id !== offer.id)
        .map(({ id }) =>
          closeOffer(db, { offerId: id, state: "withdrawn", now })
        )
    );
  } catch (cause) {
    logFailure("chain offer twins", cause);
  }
}

export async function answerChainOffer(input: {
  readonly offer: OfferRow;
  readonly conversation: ConversationRef;
  /** The turn their yes came in, or, for a tap the door takes, its own key for the reply. */
  readonly turnKey?: string | undefined;
  readonly replyKey?: string | undefined;
  readonly inboundId?: bigint | undefined;
}): Promise<"started" | "not_started"> {
  const slots = chainSlotsSchema.safeParse(input.offer.slots);
  if (!slots.success) return "not_started";
  const { chain: chainId, place } = slots.data;
  // Asked in two chats, it is one question: the first is what the conductor reads (PO4).
  await settleOfferTwins(input.offer, "taken");
  const chain = await readChain(db, chainId);
  if (!chain || chainHasEnded(chain.status)) return "not_started";
  const now = Date.now();
  const { plane } = await productionComposition.source.effective();
  const copy = plane.copy.errands;
  const errand = await readErrand(db, chain.errandId);
  const handle = errand ? handleText(errand.handle) : "";
  const say = (text: string) =>
    sendOwed({
      conversationId: chain.conversationId,
      conversation: input.conversation,
      market: chain.market,
      subjectHash: chain.subjectHash,
      turnKey: input.turnKey,
      inboundId: input.inboundId,
      key: `${input.replyKey ?? input.turnKey ?? "chain"}:reply:chain-${chain.id}`,
      body: text,
      bubbles: [text],
    });
  if (place === 0) {
    if (chain.status !== "planned") return "not_started";
    const started = await startPlanned(
      chain,
      slots.data.twin ?? input.offer.id,
      now
    );
    if (!started) return "not_started";
    await say(
      fillChain(copy.chainStarted, { handle, label: errand?.label ?? "" })
    );
    traceMetric("chain.started", 1, { market: chain.market });
    await wakeChainRow(db, { chainId: chain.id, now: Date.now() });
    return "started";
  }
  if (place === -1) {
    await setBudgetOffer(db, { chainId: chain.id, offerId: null });
    await raiseChainBudget(db, {
      chainId: chain.id,
      micros: chain.estimateMicros,
    });
    await noteChain(db, {
      chainId: chain.id,
      conversationId: chain.conversationId,
      code: "budget_raised",
      minor: Math.ceil(chain.estimateMicros / 10_000),
      currency: "USD",
      now,
    });
    await setChainStatusByThem(db, {
      chainId: chain.id,
      from: ["waiting"],
      to: "running",
      wakeAt: now,
      now,
    });
    await say(
      fillChain(copy.chainPaidThanks, { handle, job: errand?.label ?? "it" })
    );
    await wakeChainRow(db, { chainId: chain.id, now: Date.now() });
    return "started";
  }
  // One of its questions: the look that follows reads the taken offer and carries on. A yes to an
  // act's question is answered by what the act says; any other gets one line now.
  await noteChain(db, {
    chainId: chain.id,
    conversationId: chain.conversationId,
    code: "answered",
    place,
    now,
  });
  const spec = specOfPlace(chain, place);
  if (spec?.kind !== "act")
    await say(
      fillChain(copy.chainPaidThanks, { handle, job: errand?.label ?? "it" })
    );
  await wakeChainRow(db, { chainId: chain.id, now: Date.now() });
  return "started";
}

/**
 * A [No] on one of a chain's offers, from the door, which has said its own line: the chain stops
 * there at once, quietly, rather than at its next look. A planned chain's [No] ends it.
 */
export async function chainOfferDeclined(
  offer: Pick<OfferRow, "id" | "slots">
) {
  const slots = chainSlotsSchema.safeParse(offer.slots);
  if (!slots.success) return;
  await settleOfferTwins(offer, "declined");
  const chain = await readChain(db, slots.data.chain);
  if (!chain) return;
  if (chain.status === "planned") {
    await lapsePlannedChain(chain);
    return;
  }
  await wakeChainRow(db, { chainId: chain.id, now: Date.now() });
}

function specOfPlace(chain: ChainRow, place: number) {
  return planOf(chain)?.steps[place - 1];
}

// Events from outside: a watch's hit, a leg's end ------------------------------------------------

/** What a hit found, as items with keys: a price, a fare, a reply, a time open. */
function findingsOfHit(
  monitor: Monitor,
  hit: MonitorHit,
  link: string | undefined,
  text: string
): ChainFindings {
  const target = monitor.target;
  const url = "url" in target ? target.url : undefined;
  const site = monitorHost(target);
  switch (hit.kind) {
    case "price":
      return {
        items: [
          {
            key: itemKey({ title: hit.name ?? monitor.label, link: url }),
            title: (hit.name ?? monitor.label).slice(0, 200),
            site,
            link: url,
            priceMinor: hit.nowMinor,
            currency: hit.currency,
            price: priceOf(hit.nowMinor, hit.currency),
          },
        ],
        value: {
          minor: hit.nowMinor,
          currency: hit.currency,
          was: hit.wasMinor,
        },
        summary: text.slice(0, 1500),
      };
    case "fare":
      return {
        items: [
          {
            key: `${hit.date}|${String(hit.nowMinor)}`,
            title: hit.route.slice(0, 200),
            site: "google.com",
            link,
            priceMinor: hit.nowMinor,
            currency: hit.currency,
            price: priceOf(hit.nowMinor, hit.currency),
            date: hit.date,
            note:
              [hit.airline, hit.stops]
                .filter(Boolean)
                .join(", ")
                .slice(0, 160) || undefined,
          },
        ],
        value: {
          minor: hit.nowMinor,
          currency: hit.currency,
          was: hit.wasMinor,
        },
        summary: text.slice(0, 1500),
      };
    case "reply":
      return {
        items: [
          {
            key: `${hit.from}|${hit.subject ?? ""}`.slice(0, 300),
            title: (hit.subject ?? hit.from).slice(0, 200),
            note: hit.from.slice(0, 160),
          },
        ],
        summary: text.slice(0, 1500),
      };
    case "slot":
      return {
        items: hit.times.map((time) => ({
          key: `${url ?? monitor.label}|${time}`.slice(0, 300),
          title: (hit.title ?? monitor.label).slice(0, 200),
          site,
          link: url,
          time,
          date: target.kind === "slot" ? target.date : undefined,
        })),
        summary: text.slice(0, 1500),
      };
    default:
      return { items: [], summary: text.slice(0, 1500) };
  }
}

/**
 * The sweep's `on_hit: fire` (CH3): a watch that is a step of a chain hands its hit to its chain,
 * which says what comes next, rather than alerting on its own. True when a chain took it, so the
 * sweep says nothing and stops the watch. An errand watch's reply is never taken (ae-decouple,
 * AE95): the watch tells it itself, and `chainSeesErrandWatch` lets the chain see it.
 */
export async function chainTakesHit(input: {
  readonly monitor: Monitor;
  readonly hit: MonitorHit;
  readonly link?: string | undefined;
  /** The alert as the watch would have said it, for the chain's own line. */
  readonly text: string;
  readonly now: number;
}) {
  if (input.hit.kind === "reply" && input.hit.errand !== undefined) {
    return false;
  }
  const step = await stepOfMonitor(db, input.monitor.id);
  if (!step) return false;
  // Its chain has moved on: the watch says nothing, and stops.
  if (step.status !== "running") return true;
  const chain = await readChain(db, step.chainId);
  if (!chain || chainHasEnded(chain.status)) return true;
  await finishWatchStep(chain, step, input);
  return true;
}

/** A running watch step done with its hit, its findings on it, and its chain woken. */
async function finishWatchStep(
  chain: ChainRow,
  step: { readonly chainId: string; readonly place: number },
  input: {
    readonly monitor: Monitor;
    readonly hit: MonitorHit;
    readonly link?: string | undefined;
    readonly text: string;
    readonly now: number;
  }
) {
  const findings = findingsOfHit(
    input.monitor,
    input.hit,
    input.link,
    input.text
  );
  await updateChainStep(db, {
    chainId: chain.id,
    place: step.place,
    set: {
      status: "done",
      outcome: "hit",
      findings,
      endedAt: new Date(input.now),
    },
    from: ["running"],
    now: input.now,
  });
  await noteChain(db, {
    chainId: chain.id,
    conversationId: chain.conversationId,
    code: "hit",
    place: step.place,
    minor: findings.value?.minor,
    currency: findings.value?.currency,
    now: input.now,
  });
  traceMetric("chain.hit", 1, { market: chain.market, kind: input.hit.kind });
  await wakeChainRow(db, { chainId: chain.id, now: input.now });
}

/**
 * A chain's watch step sees its errand watch as it stands after a look (ae-decouple, AE95; I6): it
 * only observes. Once every To party the mail asked has answered, refused or bounced, by lines the
 * watch already told them (`errandToAnswered`, core-build, AE139), a running step is done with what
 * was found and its chain moves on; a step not yet started keeps what was found, and finishes from
 * it once the chain reaches it (AE88). Anything else leaves the step waiting. Nothing here says a
 * word, takes a reply, or writes the watch, which goes on. It can run any number of times.
 */
export async function chainSeesErrandWatch(input: {
  readonly monitor: Monitor;
  /** The newest answer line the watch told, for the step's findings. */
  readonly hit: MonitorHit;
  readonly text: string;
  readonly now: number;
}) {
  const target = input.monitor.target;
  if (target.kind !== "reply" || target.errand === undefined) return;
  if (
    !errandToAnswered({ ...target, errand: target.errand }, input.monitor.state)
  ) {
    return;
  }
  const found = await stepOfMonitor(db, input.monitor.id);
  if (!found) return;
  // One errand watch can stand behind more than one of a chain's steps (the double opt-in's two
  // replies are one mail errand's): its answer finishes the step that holds it now, the running
  // one, and only then the one still to come. Picked by the row the store happened to read first,
  // an answer could land on the pending step and leave the running one to the backstop's look,
  // fifteen minutes on (the convergence cold check on batch 7b, found by the intro's own test).
  const holding = (await stepsOfChain(db, found.chainId)).filter(
    (each) => each.monitorId === input.monitor.id
  );
  const step =
    holding.find((each) => each.status === "running") ??
    holding.find((each) => each.status === "pending") ??
    found;
  if (step.status === "pending") {
    await updateChainStep(db, {
      chainId: step.chainId,
      place: step.place,
      set: {
        findings: findingsOfHit(
          input.monitor,
          input.hit,
          undefined,
          input.text
        ),
      },
      from: ["pending"],
      now: input.now,
    });
    return;
  }
  if (step.status !== "running") return;
  const chain = await readChain(db, step.chainId);
  if (!chain || chainHasEnded(chain.status)) return;
  await finishWatchStep(chain, step, input);
}

/** How a leg ended, by its tree. */
export function legOutcomeOf(root: TaskRow, workers: readonly TaskRow[]) {
  if (root.status === "done") {
    return workers.some((worker) => worker.judged?.incomplete === true)
      ? ("incomplete" as const)
      : ("done" as const);
  }
  if (
    root.stopReason === "deadline" ||
    root.stopReason === "steps" ||
    root.stopReason === "budget"
  ) {
    return "limit" as const;
  }
  return "failed" as const;
}

/** Items a leg handed back: its kept options, and what `report_findings` kept. */
async function legFindings(
  workers: readonly TaskRow[],
  before: ChainFindings | undefined
): Promise<{
  findings: ChainFindings;
  carry: string;
  checkout?: ChainFindings["checkout"];
}> {
  const items: ChainItem[] = [...(before?.items ?? [])];
  const seen = new Set(items.map(({ key }) => key));
  const summaries: string[] = [];
  // What nothing read could confirm and nothing found wrong goes too, said after its marker by the
  // tell (ANA1, LNM2): a leg whose every claim was hedged found something, and nothing broke.
  const doubts: string[] = [];
  const pages: string[] = [];
  let lastPage:
    | { readonly url?: string | null; readonly text: string }
    | undefined;
  /* oxlint-disable eslint/no-await-in-loop -- A leg has a few workers at most. */
  for (const worker of workers) {
    const evidence = await evidenceOfTask(db, worker.id);
    const record = foundInRecord(evidence);
    for (const offer of record.options?.offers ?? []) {
      const item: ChainItem = {
        // Options read off one listing page share its address, so each is told by its own name
        // and seller as well as the page it was read on.
        key: [
          itemKey({ title: offer.title, site: offer.supplier }),
          offer.link === undefined
            ? ""
            : itemKey({ title: "", link: offer.link }),
        ]
          .join("|")
          .slice(0, 300),
        title: offer.title.slice(0, 200),
        site: offer.supplier.slice(0, 120),
        link: offer.link,
        priceMinor: offer.price?.amountMinor,
        currency: offer.price?.currency,
        price: priceOf(offer.price?.amountMinor, offer.price?.currency),
        date: offer.startsAt?.slice(0, 10).match(/^\d{4}-\d{2}-\d{2}$/u)
          ? offer.startsAt.slice(0, 10)
          : undefined,
        note: offer.delivery?.slice(0, 160),
      };
      if (!seen.has(item.key)) {
        seen.add(item.key);
        items.push(item);
      }
    }
    // Each title and note through the exit check against the worker's own job (RSA85).
    for (const found of await checkedFindings(worker, evidence)) {
      if (!seen.has(found.key)) {
        seen.add(found.key);
        items.push(found);
      }
    }
    for (const page of record.pages)
      pages.push(page.title ? `${page.title} (${page.host})` : page.host);
    const snapshot = evidence.findLast(
      (item) => item.kind === "page" && item.source === "browser_snapshot"
    );
    if (snapshot) lastPage = snapshot;
    for (const claim of worker.judged?.kept ?? []) summaries.push(claim.text);
    for (const claim of worker.judged?.hedged ?? []) doubts.push(claim.text);
  }
  /* oxlint-enable eslint/no-await-in-loop */
  const summary = summaries.join(" ").slice(0, 1500) || before?.summary;
  const doubted = doubts.join(" ").slice(0, 1500) || before?.doubted;
  const gap =
    workers
      .flatMap((worker) => worker.judged?.couldNotCheck ?? [])
      .find((line) => line.trim() !== "")
      ?.slice(0, 300) ?? before?.gap;
  const stage = workers.find((worker) => worker.judged?.stage)?.judged?.stage;
  const currency = stage?.currency ?? undefined;
  const checkout =
    stage === undefined
      ? undefined
      : {
          stage: stage.stage,
          site: stage.merchant,
          totalMinor:
            stage.total === null || currency === undefined
              ? undefined
              : amountOf(stage.total, currency),
          currency,
          refundable:
            lastPage === undefined ? undefined : refundableIn(lastPage.text),
          link: lastPage?.url ?? undefined,
        };
  const findings: ChainFindings = {
    items: items.slice(-20),
    value: before?.value,
    summary,
    doubted,
    gap,
    checkout,
  };
  const carry = [
    summary,
    items.length === 0
      ? undefined
      : `Found so far:\n${findingsData({ items, summary: undefined }) ?? ""}`,
    pages.length === 0
      ? undefined
      : `Pages read: ${pages.slice(0, 12).join("; ")}`,
  ]
    .filter(Boolean)
    .join("\n")
    .slice(0, 4000);
  return { findings, carry, checkout };
}

/**
 * A finished task tree that is a leg of a chain, from `deliverIfFinished` before anything is said:
 * what it found goes on its step, read before its record goes, what it spent comes off the
 * errand's envelope, and its chain is woken. `taken` for a job's leg, which its chain tells (only
 * what is new, CH5); `deliver` for a make's or a checkout's, whose own result goes as any job's;
 * `not_chain` for any other job.
 */
export async function chainTakesLeg(
  root: TaskRow,
  workers: readonly TaskRow[]
): Promise<"taken" | "deliver" | "not_chain"> {
  const step = await stepOfTask(db, root.id);
  if (!step) return "not_chain";
  const chain = await readChain(db, step.chainId);
  const spec = chain ? planOf(chain)?.steps[step.place - 1] : undefined;
  if (!chain || !spec) return "not_chain";
  const now = Date.now();
  await addChainSpend(db, {
    chainId: chain.id,
    micros: workers.reduce((sum, worker) => sum + worker.spentMicros, 0),
  });
  const { findings, carry } = await legFindings(workers, findingsOf(step));
  const outcome = legOutcomeOf(root, workers);
  if (spec.kind === "act") {
    // The browser's checkout: its stage goes on the step, and the conductor holds it to the grant.
    await updateChainStep(db, {
      chainId: chain.id,
      place: step.place,
      set: { findings, outcome: "done" },
      from: ["running"],
      now,
    });
  } else {
    await updateChainStep(db, {
      chainId: chain.id,
      place: step.place,
      set: {
        status: "done",
        outcome,
        findings,
        carry,
        endedAt: new Date(now),
      },
      from: ["running"],
      now,
    });
  }
  await noteChain(db, {
    chainId: chain.id,
    conversationId: chain.conversationId,
    code: "leg_ended",
    place: step.place,
    count: findings.items.length,
    now,
  });
  await wakeChainRow(db, { chainId: chain.id, now });
  return spec.kind === "job" ? "taken" : "deliver";
}

// Their own control, by #n, by words or by a button -----------------------------------------------

/**
 * Pause, resume or cancel a chain, which wins over whatever it is doing: its watch paused, back on
 * or stopped with it, its grants taken back on a cancel, and the legs still running named for the
 * caller to cancel through the task machinery. An errand watch its mail made is never paused or
 * resumed with it (ae-last, AE103): it is decoupled from the chain (AE95) and goes on telling
 * their replies, so a plan made again while the chain is paused can never leave it paused with
 * nothing to resume it. Only their own stop, their forget or their cancel of the chain ends it.
 */
export async function controlChain(
  errandId: string,
  action: "pause" | "resume" | "cancel",
  now = Date.now()
): Promise<{
  readonly outcome: "done" | "not_now" | "ended";
  readonly legs: readonly string[];
}> {
  const chain = await chainOfErrand(db, errandId);
  if (!chain || chainHasEnded(chain.status)) {
    return { outcome: "ended", legs: [] };
  }
  if (action === "pause" || action === "resume") {
    const row = await setChainStatusByThem(db, {
      chainId: chain.id,
      from:
        action === "pause"
          ? ["planned", "running", "waiting", "sleeping"]
          : ["paused"],
      to: action === "pause" ? "paused" : "running",
      wakeAt: action === "resume" ? now : undefined,
      now,
    });
    if (!row) return { outcome: "not_now", legs: [] };
    const steps = await stepsOfChain(db, chain.id);
    const scope = scopeOfChain(chain);
    await Promise.all(
      steps
        .filter((step) => step.monitorId !== null && holdsWatch(step.status))
        .map(async (step) => {
          const id = step.monitorId ?? "";
          // Asked of the stored row itself, so an errand watch this code cannot read is left too.
          if ((await watchStandingOf(db, id))?.errand === true) return;
          await setMonitorStatus(db, {
            scope,
            id,
            status: action === "pause" ? "paused" : "active",
            now,
          });
        })
        .map((changing) =>
          changing.catch((cause: unknown) => {
            logFailure("chain watch", cause);
          })
        )
    );
    await noteChain(db, {
      chainId: chain.id,
      conversationId: chain.conversationId,
      code: action === "pause" ? "paused" : "resumed",
      now,
    });
    return { outcome: "done", legs: [] };
  }
  const row = await setChainStatusByThem(db, {
    chainId: chain.id,
    from: ["planned", "running", "waiting", "sleeping", "paused"],
    to: "cancelled",
    now,
  });
  if (!row) return { outcome: "not_now", legs: [] };
  await revokeGrants(db, { chainId: chain.id, now });
  const legs = await stopChainWatches(chain, now);
  await markErrandEnded(db, { errandId, outcome: "cancelled", now });
  await noteChain(db, {
    chainId: chain.id,
    conversationId: chain.conversationId,
    code: "cancelled",
    now,
  });
  return { outcome: "done", legs };
}

/** Their reading of a planned chain's [Start] that lapsed: it ends, quietly, with its errand. */
export async function lapsePlannedChain(chain: ChainRow, now = Date.now()) {
  if (chain.status !== "planned") return;
  const offer =
    chain.startOfferId === null
      ? undefined
      : await offerStateOf(db, chain.startOfferId);
  const open = offer?.state === "open" && offer.expiresAt.getTime() > now;
  if (open) return;
  const row = await setChainStatusByThem(db, {
    chainId: chain.id,
    from: ["planned"],
    to: "cancelled",
    now,
  });
  if (row) {
    await markErrandEnded(db, {
      errandId: chain.errandId,
      outcome: "cancelled",
      now,
    });
    await noteChain(db, {
      chainId: chain.id,
      conversationId: chain.conversationId,
      code: "declined",
      now,
    });
  }
}
