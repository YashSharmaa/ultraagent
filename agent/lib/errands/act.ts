/**
 * A chain's `act` steps, run in code (wave 8, 8A; decisions CH6 and CH7). What a grant covers goes
 * without a question, held to its bounds by `grantCovers`: a checkout or a fare taken to the step
 * before payment under a pass bound to the site and the price (RR4's gate, unchanged), an entry on
 * their own calendar with nobody invited, a reminder to them alone. What it does not cover asks
 * with one tap. A send and a CRM write never go on a grant: each asks at the moment it acts,
 * showing the recipients and the exact words, or the record and each change in the words 7G's
 * tool asks with, and runs here only on that yes, with its row on the ledger first. Nothing here
 * pays: paying is always handed back.
 */
import { createHash } from "node:crypto";
import { productionComposition } from "@compose/production";
import { ownEntry } from "@core/control-plane/decide";
import { fillChain } from "@core/errands/chain-copy";
import type { ErrandCopy } from "@core/errands/copy";
import { grantCovers } from "@core/errands/grants";
import type { GrantVerdict } from "@core/errands/grants";
import type { ChainFindings, ChainItem } from "@core/errands/machine";
import { actBounds } from "@core/errands/plan";
import type { ActStep, ChainPlan } from "@core/errands/plan";
import { hostOfAddress } from "@core/browser/domains";
import { addressIn, localInstant } from "@core/monitors/chase";
import { outcomeUnknown } from "@core/ports/acting";
import { asksSomething } from "@core/monitors/errand";
import { workerKinds } from "@core/orchestration/kinds";
import { legDeadlineMs } from "@core/orchestration/limits";
import type { Ctl } from "@core/ports/common";
import { keptOutWhy } from "@core/safety/keep-out";
import { priceText } from "@core/turn/disclosure";
import { offerJob, plannedJob } from "@core/turn/offer";
import type { OpenOffer } from "@core/turn/offer";
import { crmProviders } from "@core/ports/connector";
import type { CrmProvider } from "@core/ports/connector";
import { crmWriteQuestion } from "@core/work/crm";
import { db } from "@db";
import {
  findingsAt,
  grantHeldOf,
  grantsOfChain,
  taskOfOrigin,
  takeGrantUse,
  updateChainStep,
} from "@db/services/chains";
import type { ChainRow, ChainStepRow } from "@db/services/chains";
import { createScheduledAgentJob } from "@db/services/scheduled-agent-jobs";
import { createTask } from "@db/services/tasks";
import { scheduleConversationChannels } from "@db/schema/schedules";
import { ensureScope } from "@db/services/scope";
import { readConnectorAccount } from "@db/services/connectors";
import { readUserProfile } from "@db/services/user-profile";
import { keepOfferPass } from "@agent/subagents/browser-agent/lib/offer-pass";
import { sendOnRecord } from "../audit/sends";
import { onConnectedAccount } from "../google-workspace/client";
import { asThirdPartyMessage } from "../messaging/third-party";
import { aboutYouFor } from "../messaging/keep-out";
import { logFailure, newTraceId } from "../messaging/trace";
import { tickSoon } from "../orchestration/control";
import { silenceLaterFor } from "../orchestration/status";
import { watchSentMail } from "../monitors/errand";
import { monitorCopyOf } from "../monitors/switch";
import { armReminder } from "../schedules/exact";
import { scopeOfChain } from "./chain-events";
import { grantForKind } from "./restart";
import {
  framedCut,
  framedFromRecord,
} from "@core/control-plane/registry/framed";
import type { FramedWords } from "@core/control-plane/registry/framed";
import { isSeedPiece } from "@core/control-plane/registry/pieces";
import type { SeedPiece } from "@core/control-plane/registry/pieces";
import { dueTask } from "@core/orchestration/routine-words";
import { promptsFor } from "../registry/call";

/**
 * Why a step stops whose words the chain's row does not keep as the model's, said to them (the
 * cold check on batch 7b's fixes, R2): a chain kept before its words were kept by their pieces, or
 * a plan built in code, which words no leg and sets no reminder of its own words.
 */
export const unwordedWhy = {
  kept_before: "it was set up before an update, so ask me to plan it again.",
  no_words: "it wasn't set up from a plan of yours, so I won't run it.",
} as const;

/** What the conductor hands an act: the chain, the step, and how to speak to them. */
export interface ActContext {
  readonly chain: ChainRow;
  readonly plan: ChainPlan;
  readonly step: ChainStepRow;
  readonly spec: ActStep;
  /**
   * What the step's reminder says, its words or its name, as the chain's row keeps the model's
   * words for it, or our seed's for a plan built in code (`stepWordsOf`; the cold check on batch
   * 7b's fixes, R2, and the convergence cold check), or why it keeps none: a chain kept before, or
   * one written with plain strings, whose reminder of its own words is set for no one.
   */
  readonly said: () => Promise<
    | {
        readonly outcome: "read";
        readonly words: FramedWords<"model"> | SeedPiece;
      }
    | {
        readonly outcome: "unread";
        readonly reason: keyof typeof unwordedWhy;
      }
  >;
  /**
   * The page its checkout or fare opens where what it reads found none of its own, as the chain's
   * row keeps the model's words for it (`stepWordsOf`; the cold check on batch 7b's fixes): the
   * step's own name for the thing, and the address and site the plan names, none where it names no
   * page; or why it keeps none, as `said` says.
   */
  readonly planned: () => Promise<
    | {
        readonly outcome: "read";
        readonly title: FramedWords<"model">;
        readonly address: FramedWords<"model"> | undefined;
        readonly site: FramedWords<"model"> | undefined;
      }
    | {
        readonly outcome: "unread";
        readonly reason: keyof typeof unwordedWhy;
      }
  >;
  readonly steps: readonly ChainStepRow[];
  readonly handle: string;
  readonly copy: ErrandCopy;
  readonly zone: string | undefined;
  readonly now: number;
  /** Their yes to this very step's question came in: run it now, whatever a grant says. */
  readonly answeredYes: boolean;
  /** One question with [Yes] (or its own label) and [No], kept as this step's offer. */
  readonly ask: (
    text: string,
    yesLabel?: string
  ) => Promise<string | undefined>;
  /**
   * One line to them about this step. One held back is owed and goes later (CH16); one about the
   * leg it starts (`whileItRuns`) goes only while that leg is still under way.
   */
  readonly tell: (
    text: string,
    key: string,
    options?: { readonly whileItRuns?: boolean }
  ) => Promise<void>;
  /** What the step it reads from found, for its values. */
  readonly findingsOf: (place: number | undefined) => ChainFindings | undefined;
}

export type ActResult =
  | { readonly status: "done" }
  | { readonly status: "running"; readonly taskId: string }
  | { readonly status: "waiting"; readonly offerId: string }
  | {
      readonly status: "failed";
      readonly outcome: "failed" | "refused";
      readonly why: string;
    };

type Stack = ReturnType<typeof productionComposition.stackFor>;

function ctlOf(chain: ChainRow, ms: number): Ctl {
  return {
    market: chain.market,
    signal: AbortSignal.timeout(ms),
    correlationHash: chain.subjectHash,
  };
}

function shownMinor(minor: number | undefined, currency: string | undefined) {
  if (minor === undefined || currency === undefined) return "";
  return priceText({ amountMinor: minor, currency }).replace(
    /[.,]00(?=\D*$)/u,
    ""
  );
}

/** The first thing the step it reads from found: a watch's hit, a job's best pick. */
function firstItem(context: ActContext): ChainItem | undefined {
  return context.findingsOf(context.spec.from)?.items[0];
}

/** Its grant for this step, as `grantCovers` reads it, with the row's id to spend a use. */
async function grantOfStep(context: ActContext) {
  const rows = await grantsOfChain(db, context.chain.id);
  const row = rows.find(({ place }) => place === context.step.place);
  const held = row === undefined ? undefined : grantHeldOf(row);
  return row && held ? { id: row.id, held } : undefined;
}

/** Why a grant does not cover it, in a person's words, for the one-tap question. */
function whyNot(
  verdict: GrantVerdict,
  context: ActContext,
  facts: { readonly site?: string | undefined; readonly total?: string }
) {
  const { copy } = context;
  const bounds = actBounds(context.plan, context.spec);
  switch (verdict) {
    case "total":
    case "unknown_total":
      return fillChain(copy.chainOverTotal, {
        total: facts.total ?? "a total I couldn't read",
        max: shownMinor(bounds.maxTotalMinor, bounds.currency),
      });
    case "refundable":
      return copy.chainNotRefundable;
    case "site":
      return fillChain(copy.chainOtherSite, {
        site: facts.site ?? "another site",
        wanted: bounds.site ?? "the site you named",
      });
    default:
      return copy.chainGrantGone;
  }
}

// Checkout and fares, to the step before payment ---------------------------------------------------

/**
 * The card a checkout or a fare starts from where what it reads found a page: the item its watch or
 * its job found, as the chain's rows keep it (`findingsAt`; the cold check on batch 7b's fixes), its
 * site the item's own or its page's host, its price as the record shows it, all our record's words.
 * Nothing of the plan's goes on it as our record's: where nothing found has a page, `plannedCardOf`
 * makes the card of the plan's own words, as the model's.
 */
async function pickOf(context: ActContext): Promise<OpenOffer | undefined> {
  const { spec } = context;
  const found =
    spec.from === undefined
      ? undefined
      : await findingsAt(db, { chainId: context.chain.id, place: spec.from });
  const item = found?.items[0];
  const link = item?.link;
  if (item === undefined || link === undefined) return undefined;
  const site = item.site ?? hostOfAddress(link);
  if (site === undefined) return undefined;
  return {
    kind: spec.action === "flight" ? "flight" : "checkout",
    label: spec.label,
    pick: 1,
    picks: [
      {
        number: 1,
        title: item.title.slice(0, 120),
        site: site.slice(0, 80),
        link,
        price: item.price,
        facts: item.note?.slice(0, 120),
      },
    ],
  };
}

/** The words a checkout's job is asked and told in, from a found item's card or the plan's page. */
type CheckoutJob =
  | NonNullable<ReturnType<typeof offerJob>>
  | ReturnType<typeof plannedJob>;

/**
 * The card a checkout or a fare starts from where what it reads found no page of its own (the cold
 * check on batch 7b's fixes): the page the plan names for it, by its address and site, and the
 * step's own name for the thing, as the chain's row keeps the model's words for each, made into the
 * job's words as the model's (`plannedJob`), never as our record's. A plan built in code, or a chain
 * kept before, keeps none of these, so its checkout is refused, saying why; a plan that names no
 * page makes no card.
 */
async function plannedCardOf(context: ActContext): Promise<
  | {
      readonly outcome: "card";
      readonly card: OpenOffer;
      readonly job: CheckoutJob;
    }
  | {
      readonly outcome: "failed" | "refused";
      readonly why: string;
    }
> {
  const { spec } = context;
  const planned = await context.planned();
  if (planned.outcome === "unread") {
    return { outcome: "refused", why: unwordedWhy[planned.reason] };
  }
  const { address, site } = planned;
  if (address === undefined || site === undefined) {
    return { outcome: "failed", why: "I had no page to take to checkout." };
  }
  const kind = spec.action === "flight" ? "flight" : "checkout";
  const title = framedCut(planned.title, 120);
  const shownSite = framedCut(site, 80);
  return {
    outcome: "card",
    // Its pass is bound to the page's site, as a found card's is (RR4).
    card: {
      kind,
      label: spec.label,
      pick: 1,
      picks: [
        {
          number: 1,
          title: title.words,
          site: shownSite.words,
          link: address.words,
        },
      ],
    },
    job: plannedJob({ kind, title, link: address, site: shownSite }),
  };
}

/** The card a checkout or a fare starts from, and the job a yes to it starts, or why there is none. */
async function cardOf(context: ActContext) {
  const found = await pickOf(context);
  if (found === undefined) return plannedCardOf(context);
  const job = offerJob(found, 1);
  return job === undefined
    ? ({
        outcome: "failed",
        why: "there was no page to start from.",
      } as const)
    : ({ outcome: "card", card: found, job } as const);
}

/** The browser on the pick's page, to the step before payment, with their yes as its pass. */
async function startCheckout(
  context: ActContext,
  card: OpenOffer,
  job: CheckoutJob,
  stack: Stack
): Promise<ActResult> {
  const { chain } = context;
  const { plane } = await productionComposition.source.effective();
  const market = ownEntry(plane.markets, chain.market);
  if (!market) {
    return { status: "failed", outcome: "failed", why: "it isn't open here." };
  }
  const kindName = context.spec.action === "flight" ? "flight" : "browser";
  const kind = workerKinds[kindName];
  const grantedTools = await grantForKind(stack, ctlOf(chain, 5000), kindName);
  if (grantedTools.length <= 1) {
    return {
      status: "failed",
      outcome: "failed",
      why: "the browser isn't open to me here right now.",
    };
  }
  const origin = `chain:${chain.id}:${String(context.step.place)}:${String(chain.round)}:act`;
  // A look that died after making it finds it here, and never starts a second.
  const existing = await taskOfOrigin(db, origin);
  if (existing) return { status: "running", taskId: existing.id };
  const created = await createTask(db, {
    conversationId: chain.conversationId,
    userId: chain.userId,
    market: chain.market,
    channel: chain.channel,
    subjectHash: chain.subjectHash,
    originTurnKey: origin,
    kind: kindName,
    label: job.label,
    asked: job.asked,
    vouchedHosts: job.vouchedHosts,
    told: job.told,
    // The job's words, as the row keeps them in plain text, from the chain's market's view.
    prompts: await promptsFor({ market: chain.market }),
    grantedTools,
    readOnly: kind.readOnly,
    tainted: false,
    stepLimit: kind.stepLimit,
    deadlineAt: new Date(context.now + legDeadlineMs(kind.deadlineMs)),
    askedMicros: kind.budgetMicros,
    // The person's own day, as the meter holds them to it (a tester's at `internal`, CBT4), so a
    // job is never granted money the meter would then cut it off from (PRG212, PRG214).
    ceiling: productionComposition.spendFor(chain.market, chain.subjectHash),
    limits: market.tasks,
    traceIdFor: newTraceId,
    now: context.now,
  });
  if (created.outcome === "refused") {
    return {
      status: "failed",
      outcome: "failed",
      why: "today's budget for work is used up.",
    };
  }
  // Their yes covers adding this pick to the cart and checkout up to the step before payment on its
  // own site, bound to its price, never paying (RR4): the grant made it, and code keeps it.
  await keepOfferPass(created.root.id, card, 1);
  silenceLaterFor(created.root.id);
  tickSoon();
  return { status: "running", taskId: created.root.id };
}

async function checkout(context: ActContext, stack: Stack): Promise<ActResult> {
  const made = await cardOf(context);
  if (made.outcome !== "card") {
    return { status: "failed", outcome: made.outcome, why: made.why };
  }
  const { card, job } = made;
  const pick = card.picks[0];
  const site =
    context.spec.action === "flight"
      ? "google.com"
      : pick?.site.toLowerCase().replace(/^www\./u, "");
  if (!context.answeredYes) {
    const grant = await grantOfStep(context);
    const verdict = grantCovers(grant?.held, {
      action: context.spec.action,
      site,
      stage: "start",
      now: context.now,
    });
    if (verdict !== "covered" || !grant) {
      const offerId = await context.ask(
        fillChain(context.copy.chainNotCovered, {
          handle: context.handle,
          job: context.plan.label,
          why: whyNot(verdict, context, { site }),
        })
      );
      return offerId === undefined
        ? { status: "failed", outcome: "refused", why: "it wasn't covered." }
        : { status: "waiting", offerId };
    }
    // One use, whoever reads it first: a second look finds none left and asks.
    if (!(await takeGrantUse(db, { grantId: grant.id, now: context.now }))) {
      const offerId = await context.ask(
        fillChain(context.copy.chainNotCovered, {
          handle: context.handle,
          job: context.plan.label,
          why: context.copy.chainGrantGone,
        })
      );
      return offerId === undefined
        ? { status: "failed", outcome: "refused", why: "it wasn't covered." }
        : { status: "waiting", offerId };
    }
  }
  const hit = context.findingsOf(context.spec.from)?.summary;
  await context.tell(
    [
      hit === undefined
        ? undefined
        : fillChain(context.copy.chainHitTold, {
            handle: context.handle,
            job: context.plan.label,
            what: hit,
          }),
      context.copy.chainTakingIt,
    ]
      .filter(Boolean)
      .join("\n"),
    `chain:${context.chain.id}:${String(context.step.place)}:${String(context.chain.round)}:taking`,
    { whileItRuns: true }
  );
  return startCheckout(context, card, job, stack);
}

/**
 * After the browser got as far as it could: the total with fees and the refund terms, read by
 * code off its pages, held to the grant (N10). Covered, the step is done and payment is theirs;
 * not, one tap asks whether to go on. A stage short of payment ends the step as failed.
 */
export async function finishCheckout(context: ActContext): Promise<ActResult> {
  const checkoutFound = context.findingsOf(context.step.place)?.checkout;
  if (!checkoutFound) {
    return {
      status: "failed",
      outcome: "failed",
      why: "I couldn't get it to the step before payment.",
    };
  }
  // A press that may have bought it is said as that, never as a checkout short of payment, and
  // one the page confirmed is done: nothing is handed back to pay again (finding 212).
  if (checkoutFound.stage === "unconfirmed") {
    return {
      status: "failed",
      outcome: "failed",
      why: "I pressed the last button and couldn't confirm it went through: check before paying again.",
    };
  }
  if (checkoutFound.stage === "confirmed") return { status: "done" };
  if (checkoutFound.stage !== "review" && checkoutFound.stage !== "details") {
    return {
      status: "failed",
      outcome: "failed",
      why: "I couldn't get it to the step before payment.",
    };
  }
  if (context.answeredYes) return { status: "done" };
  const grant = await grantOfStep(context);
  // Its use was spent when the leg started: this holds that same yes to the page's total.
  const verdict = grantCovers(grant?.held, {
    action: context.spec.action,
    site:
      context.spec.action === "flight"
        ? "google.com"
        : checkoutFound.site?.toLowerCase(),
    viaSeller: context.spec.action === "flight",
    totalMinor: checkoutFound.totalMinor,
    currency: checkoutFound.currency,
    refundable: checkoutFound.refundable,
    stage: "final",
    now: context.now,
  });
  if (verdict === "covered") return { status: "done" };
  const offerId = await context.ask(
    fillChain(context.copy.chainNotCovered, {
      handle: context.handle,
      job: context.plan.label,
      why: whyNot(verdict, context, {
        site: checkoutFound.site,
        total: shownMinor(checkoutFound.totalMinor, checkoutFound.currency),
      }),
    })
  );
  return offerId === undefined
    ? {
        status: "failed",
        outcome: "refused",
        why: "it went past what you said.",
      }
    : { status: "waiting", offerId };
}

// Their own calendar and their own reminders ------------------------------------------------------

/** An entry's start and end: its own, or a found item's date (and time), in their zone. */
function eventTimes(context: ActContext) {
  const zone = context.zone ?? "UTC";
  if (context.spec.start !== undefined) {
    const start = Date.parse(context.spec.start);
    const end =
      context.spec.end === undefined
        ? start + 60 * 60_000
        : Date.parse(context.spec.end);
    return { start, end, zone };
  }
  const item = firstItem(context);
  const day = context.spec.day ?? item?.date;
  if (day === undefined) return undefined;
  const at = item?.time ?? "09:00";
  const start = localInstant(`${day}T${at}`, zone);
  if (start === undefined) return undefined;
  return { start, end: start + 60 * 60_000, zone };
}

async function calendarAdd(
  context: ActContext,
  stack: Stack
): Promise<ActResult> {
  const { chain, spec } = context;
  if (!context.answeredYes) {
    const grant = await grantOfStep(context);
    const verdict = grantCovers(grant?.held, {
      action: "calendar_add",
      stage: "start",
      now: context.now,
    });
    if (
      verdict !== "covered" ||
      !grant ||
      !(await takeGrantUse(db, { grantId: grant.id, now: context.now }))
    ) {
      const offerId = await context.ask(
        `${context.plan.label}: ${fillChain(context.copy.chainCalendar, { n: "", title: spec.title ?? spec.label }).replace(/^\.\s*/u, "")}?`
      );
      return offerId === undefined
        ? { status: "failed", outcome: "refused", why: "it wasn't covered." }
        : { status: "waiting", offerId };
    }
  }
  const times = eventTimes(context);
  if (!times) {
    return {
      status: "failed",
      outcome: "failed",
      why: "I didn't have a day for it.",
    };
  }
  const item = firstItem(context);
  const title = (spec.title ?? item?.title ?? spec.label).slice(0, 200);
  const idempotencyId = createHash("sha256")
    .update(
      `chain:${chain.id}:${String(context.step.place)}:${String(chain.round)}`
    )
    .digest("hex")
    .slice(0, 32);
  try {
    await productionComposition.ledger.require({
      type: "connector.write",
      actor: { kind: "user" },
      subject: chain.subjectHash,
      market: chain.market,
      channel: chain.channel,
      effectClass: "reversible",
      target: { kind: "chain", id: chain.id },
      reasonCode: "chain_calendar",
      dedupeKey: `chain.calendar:${chain.id}:${String(context.step.place)}:${String(chain.round)}`,
    });
    await onConnectedAccount({
      userId: chain.userId,
      provider: "google",
      stack,
      ability: "calendar.write",
      ctl: () => ctlOf(chain, 20_000),
      execute: (gated, access, ctl) =>
        gated.calendar.createEvent(
          {
            access,
            calendarId: "primary",
            idempotencyId,
            event: {
              summary: title,
              start: new Date(times.start).toISOString(),
              end: new Date(times.end).toISOString(),
              timeZone: times.zone,
              description: `Added for ${context.plan.label}.`,
              attendees: [],
            },
          },
          ctl
        ),
    });
  } catch (cause) {
    logFailure("chain calendar", cause);
    // A failed step ends the chain, so nothing of ours adds it again: only their own ask does. A
    // lost answer (ONP10) may have added it, and is said so.
    return {
      status: "failed",
      outcome: "failed",
      why: outcomeUnknown(cause)
        ? "I couldn't tell whether it reached your calendar, so it may be there already. Check your calendar first: I won't add it again unless you ask."
        : "I couldn't add it to your calendar. Say connect my calendar and I'll try again.",
    };
  }
  await context.tell(
    fillChain(context.copy.chainCalendarAdded, {
      handle: context.handle,
      job: context.plan.label,
      title,
      when: new Date(times.start).toLocaleString("en-GB", {
        timeZone: times.zone,
        weekday: "short",
        day: "numeric",
        month: "short",
        hour: "numeric",
        minute: "2-digit",
      }),
    }),
    `chain:${chain.id}:${String(context.step.place)}:${String(chain.round)}:calendar`
  );
  return { status: "done" };
}

/** A reminder to them alone: at its time, or 9:00 the day before each date its step found. */
async function reminder(context: ActContext): Promise<ActResult> {
  const { chain, spec } = context;
  // A reminder of the plan's own words says only what the chain's row keeps as the model's (R2).
  const said = spec.dayBefore === true ? undefined : await context.said();
  if (said?.outcome === "unread") {
    return {
      status: "failed",
      outcome: "refused",
      why: unwordedWhy[said.reason],
    };
  }
  const zone = context.zone ?? "UTC";
  // What its step found, as the chain's rows keep it: our record's words for each date's task.
  const items =
    spec.from === undefined
      ? []
      : ((await findingsAt(db, { chainId: chain.id, place: spec.from }))
          ?.items ?? []);
  const wanted =
    spec.dayBefore === true
      ? items.flatMap((item) => {
          if (item.date === undefined) return [];
          const day = new Date(
            Date.parse(`${item.date}T00:00:00Z`) - 86_400_000
          )
            .toISOString()
            .slice(0, 10);
          const at = localInstant(`${day}T09:00`, zone);
          return at === undefined || at <= context.now
            ? []
            : [
                {
                  at,
                  text: `${item.title}: due ${item.date}.`,
                  // Its task by its seed, with the item an earlier step found as the record's
                  // words (registry batch 7b, PRG239).
                  task: dueTask(framedFromRecord(item.title), item.date),
                },
              ];
        })
      : spec.at === undefined || said?.outcome !== "read"
        ? []
        : [
            {
              at: Date.parse(spec.at),
              text: spec.text ?? spec.label,
              // The plan's own words for it, as the chain's row keeps the coordinator's (R2), or our
              // seed's for a plan built in code, placed through the registry as the routine runs.
              task: isSeedPiece(said.words)
                ? { seed: said.words }
                : { framed: said.words, read: "plan" as const },
            },
          ];
  if (wanted.length === 0) {
    return {
      status: "failed",
      outcome: "failed",
      why: "there was nothing ahead to remind you of.",
    };
  }
  if (!context.answeredYes) {
    const grant = await grantOfStep(context);
    const verdict = grantCovers(grant?.held, {
      action: "reminder",
      stage: "start",
      now: context.now,
    });
    if (
      verdict !== "covered" ||
      !grant ||
      !(await takeGrantUse(db, { grantId: grant.id, now: context.now }))
    ) {
      const offerId = await context.ask(
        `${context.plan.label}: set ${String(wanted.length)} reminder${wanted.length === 1 ? "" : "s"}?`
      );
      return offerId === undefined
        ? { status: "failed", outcome: "refused", why: "it wasn't covered." }
        : { status: "waiting", offerId };
    }
  }
  const channel = scheduleConversationChannels.find(
    (one) => one === chain.channel
  );
  if (channel === undefined) {
    return {
      status: "failed",
      outcome: "failed",
      why: "reminders don't work in this chat.",
    };
  }
  const set: string[] = [];
  await ensureScope(scopeOfChain(chain));
  // The routines' words, as their rows keep them in plain text, from the chain's market's view.
  const prompts = await promptsFor({ market: chain.market });
  /* oxlint-disable eslint/no-await-in-loop -- Each reminder once, in order. */
  for (const one of wanted.slice(0, 10)) {
    try {
      const job = await createScheduledAgentJob(scopeOfChain(chain), {
        conversationChannel: channel,
        market: chain.market,
        conversationId: chain.conversationId,
        missedRunPolicy: "run_latest",
        prompt: one.task,
        prompts,
        say: one.text,
        timeNamed: true,
        timing: { kind: "once", at: new Date(one.at).toISOString() },
      });
      armReminder(job);
      set.push(
        new Date(one.at).toLocaleString("en-GB", {
          timeZone: zone,
          weekday: "short",
          day: "numeric",
          month: "short",
          hour: "numeric",
          minute: "2-digit",
        })
      );
    } catch (cause) {
      logFailure("chain reminder", cause);
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  if (set.length === 0) {
    return {
      status: "failed",
      outcome: "failed",
      why: "I couldn't set the reminders.",
    };
  }
  await context.tell(
    fillChain(context.copy.chainReminderSet, {
      handle: context.handle,
      job: context.plan.label,
      when: set.join(", "),
    }),
    `chain:${chain.id}:${String(context.step.place)}:${String(chain.round)}:reminder`
  );
  return { status: "done" };
}

// A send and a CRM write: each only on its own yes --------------------------------------------------

/**
 * The place of the chain's later watch step that waits on a reply from someone this mail goes to,
 * which takes the mail's errand watch as its own (ae-fix, AE84); undefined where none does.
 */
function awaitingStepOf(context: ActContext, addresses: readonly string[]) {
  const asked = new Set(
    addresses.flatMap((each) => {
      const address = addressIn(each);
      return address === undefined ? [] : [address];
    })
  );
  const index = context.plan.steps.findIndex(
    (step, at) =>
      at + 1 > context.step.place &&
      step.kind === "watch" &&
      step.target.kind === "reply" &&
      asked.has(addressIn(step.target.from) ?? "")
  );
  return index < 0 ? undefined : index + 1;
}

/**
 * A chain's mail that asks nothing, in a thread a watch of theirs is live in (core-fix, AE146): its
 * Message-ID and parties join that watch, asking nobody again, so a reply to it is placed. With no
 * live watch nothing is made. A join that fails never fails the send.
 */
async function joinLiveWatch(
  context: ActContext,
  stack: Stack,
  sent: { readonly id: string; readonly threadId: string | undefined },
  mail: {
    readonly to: readonly string[];
    readonly cc: readonly string[];
    readonly subject: string;
  }
) {
  const { chain } = context;
  await watchSentMail({
    stack,
    scope: scopeOfChain(chain),
    owner: {
      userId: chain.userId,
      conversationId: chain.conversationId,
      conversationChannel: chain.channel,
      channel: chain.channel,
      market: chain.market,
      subjectHash: chain.subjectHash,
    },
    sent,
    mail,
    now: context.now,
    asks: false,
  }).catch((cause: unknown) => {
    logFailure("chain mail watch", cause);
  });
}

/**
 * The errand watch a chain's mail that asks something carries, as a send's own does (ae-fix,
 * AE84): made from what the send returned, and handed to the chain's watch step that waits on
 * them, so that step ends only on an answer, a refusal or a bounce. A watch that could not be
 * made never fails the send: the watch step then makes its own, as before.
 */
async function watchChainMail(
  context: ActContext,
  stack: Stack,
  sent: { readonly id: string; readonly threadId: string | undefined },
  historyFrom: string | undefined,
  mail: {
    readonly to: readonly string[];
    readonly cc: readonly string[];
    readonly subject: string;
  }
) {
  const { chain } = context;
  const awaits = awaitingStepOf(context, [...mail.to, ...mail.cc]);
  try {
    const watched = await watchSentMail({
      stack,
      scope: scopeOfChain(chain),
      owner: {
        userId: chain.userId,
        conversationId: chain.conversationId,
        conversationChannel: chain.channel,
        channel: chain.channel,
        market: chain.market,
        subjectHash: chain.subjectHash,
      },
      sent,
      mail,
      now: context.now,
      errandRow: awaits === undefined,
      historyFrom,
    });
    if (watched.outcome !== "watching" || awaits === undefined) return;
    await updateChainStep(db, {
      chainId: chain.id,
      place: awaits,
      set: { monitorId: watched.id },
      from: ["pending"],
      now: context.now,
    });
  } catch (cause) {
    logFailure("chain mail watch", cause);
  }
}

async function mailSend(context: ActContext, stack: Stack): Promise<ActResult> {
  const { chain, spec } = context;
  const to = spec.to ?? [];
  const provider = spec.provider ?? "google";
  // As a send's own: one that asks something, from the account reply watches read (WA3).
  const watches = provider === "google" && asksSomething(spec.body ?? "");
  if (!context.answeredYes) {
    // Their terms first (AE48): a mail holding a detail they ruled out is never put to them as
    // ready; it is said plainly, and they say what changes. Every card says what of theirs it holds.
    const terms = await aboutYouFor({
      userId: chain.userId,
      market: chain.market,
      send: {
        subject: spec.subject,
        body: spec.body ?? "",
        fromTheirAddress: true,
        namesThem: true,
      },
    });
    if (terms !== undefined && terms.found.length > 0) {
      return {
        status: "failed",
        outcome: "refused",
        why: keptOutWhy(terms.found),
      };
    }
    const offerId = await context.ask(
      [
        fillChain(context.copy.chainMailAsk, {
          handle: context.handle,
          job: context.plan.label,
          to: [...to, ...(spec.cc ?? [])].join(", "),
          subject: spec.subject ?? "",
          body: spec.body ?? "",
        }),
        ...(terms === undefined ? [] : [terms.line]),
        // The card names the watch its yes agrees to (critic medium 9).
        ...(watches
          ? [
              monitorCopyOf(
                (await productionComposition.source.effective()).plane
              ).errandWatchLine,
            ]
          : []),
      ].join("\n\n"),
      "Send"
    );
    return offerId === undefined
      ? { status: "failed", outcome: "refused", why: "I couldn't ask you." }
      : { status: "waiting", offerId };
  }
  let sent: { readonly id: string; readonly threadId: string | undefined };
  // The counter its watch reads from, just before it goes (ae-fix, AE87).
  let historyFrom: string | undefined;
  try {
    const profile = await readUserProfile(scopeOfChain(chain));
    const labelled = await asThirdPartyMessage({
      market: chain.market,
      userId: chain.userId,
      recipients: [...to, ...(spec.cc ?? [])],
      body: spec.body ?? "",
      userName: profile.firstName,
      subject: spec.subject,
    });
    // Its intent first, and "sent" only once it went (wave 7 leftover 24).
    sent = await sendOnRecord({
      where: {
        subject: chain.subjectHash,
        market: chain.market,
        channel: chain.channel,
        target: { kind: "chain", id: chain.id },
        reasonCode: "chain_mail",
      },
      key: `chain:${chain.id}:${String(context.step.place)}:${String(chain.round)}`,
      send: () =>
        onConnectedAccount({
          userId: chain.userId,
          provider,
          stack,
          ability: "mail.send",
          ctl: () => ctlOf(chain, 30_000),
          execute: async (gated, access, ctl) => {
            if (watches && gated.mail.mailboxCounter) {
              historyFrom = await gated.mail
                .mailboxCounter({ access }, ctl)
                .catch(() => undefined);
            }
            return gated.mail.send(
              {
                access,
                mail: {
                  to: [...to],
                  cc: [...(spec.cc ?? [])],
                  bcc: [],
                  subject: spec.subject ?? "",
                  body: labelled.body,
                  threadId: spec.threadId,
                  inReplyTo: spec.inReplyTo,
                  idempotencyId: `chain-${chain.id}-${String(context.step.place)}-${String(chain.round)}`,
                },
              },
              ctl
            );
          },
        }),
    });
    await labelled.delivered();
  } catch (cause) {
    logFailure("chain mail", cause);
    // A failed step ends the chain, so nothing of ours sends it again: only their own ask does. A
    // lost answer (ONP10) may have sent it, and is said so.
    return {
      status: "failed",
      outcome: "failed",
      why: outcomeUnknown(cause)
        ? "I couldn't tell whether the email went, so it may have. Check your sent mail first: I won't send it again unless you ask."
        : "the email didn't go, so nothing was sent.",
    };
  }
  if (watches) {
    await watchChainMail(context, stack, sent, historyFrom, {
      to,
      cc: spec.cc ?? [],
      subject: spec.subject ?? "",
    });
  } else if (provider === "google" && sent.threadId !== undefined) {
    // One that asks nothing still joins the live watch of its thread, if any (AE146).
    await joinLiveWatch(context, stack, sent, {
      to,
      cc: spec.cc ?? [],
      subject: spec.subject ?? "",
    });
  }
  await context.tell(
    fillChain(context.copy.chainMailSent, {
      handle: context.handle,
      job: context.plan.label,
      to: to.join(", "),
    }),
    `chain:${chain.id}:${String(context.step.place)}:${String(chain.round)}:sent`
  );
  return { status: "done" };
}

const crmNames: Readonly<Record<CrmProvider, string>> = {
  hubspot: "HubSpot",
  attio: "Attio",
  affinity: "Affinity",
  salesforce: "Salesforce",
};

/**
 * The CRM a chain's write goes to: the one its plan named, else the one they connected (8G's
 * IV1), and nothing when that is not one, so it asks rather than guess.
 */
async function chainCrmOf(
  chain: ChainRow,
  named: CrmProvider | undefined
): Promise<CrmProvider | "none" | "several"> {
  if (named) return named;
  const held = (
    await Promise.all(
      crmProviders.map(async (provider) =>
        (await readConnectorAccount(chain.userId, provider).catch(
          () => undefined
        ))
          ? [provider]
          : []
      )
    )
  ).flat();
  const [only] = held;
  if (held.length === 1 && only !== undefined) return only;
  return held.length === 0 ? "none" : "several";
}

async function crmWrite(context: ActContext, stack: Stack): Promise<ActResult> {
  const { chain, spec } = context;
  const record = spec.record;
  if (!record) {
    return {
      status: "failed",
      outcome: "failed",
      why: "I had no record to write to.",
    };
  }
  const provider = await chainCrmOf(chain, spec.crm);
  if (provider === "none" || provider === "several") {
    return {
      status: "failed",
      outcome: "failed",
      why:
        provider === "none"
          ? "you haven't connected a CRM, so nothing was written."
          : "you have more than one CRM connected, so tell me which one this is for and nothing was written.",
    };
  }
  // Affinity's key writes a note and nothing else (IV3): never a change or a task said as done.
  if (
    provider === "affinity" &&
    ((spec.changes?.length ?? 0) > 0 || (spec.tasks?.length ?? 0) > 0)
  ) {
    return {
      status: "failed",
      outcome: "failed",
      why: "Affinity takes a note from me and nothing else, so nothing was written. Put the changes in the note's words instead.",
    };
  }
  const ref = { kind: record.kind, id: record.id };
  const run = <T>(
    ability: "crm.read" | "crm.update" | "crm.log",
    execute: Parameters<typeof onConnectedAccount<T>>[0]["execute"]
  ) =>
    onConnectedAccount({
      userId: chain.userId,
      provider,
      stack,
      ability,
      ctl: () => ctlOf(chain, 20_000),
      execute,
    });
  if (!context.answeredYes) {
    // The record as the CRM names it, read now, never a name the plan carried (as crm-update).
    const named = await run("crm.read", (gated, access, ctl) =>
      gated.crm.read({ access, record: ref, maxNotes: 0 }, ctl)
    ).catch((cause: unknown) => {
      logFailure("chain crm read", cause);
      return undefined;
    });
    if (!named) {
      return {
        status: "failed",
        outcome: "failed",
        why: `I couldn't read that record in ${crmNames[provider]}, so nothing was written.`,
      };
    }
    const offerId = await context.ask(
      `${context.plan.label}: ${crmWriteQuestion({
        crm: crmNames[provider],
        kind: record.kind,
        name: named.record.name,
        changes: spec.changes ?? [],
        note: spec.note,
        tasks: (spec.tasks ?? []).map((task) => ({
          subject: task.subject,
          due: new Date(task.due).toLocaleString("en-GB", {
            timeZone: context.zone ?? "UTC",
            weekday: "short",
            day: "numeric",
            month: "short",
          }),
        })),
      })}`
    );
    return offerId === undefined
      ? { status: "failed", outcome: "refused", why: "I couldn't ask you." }
      : { status: "waiting", offerId };
  }
  try {
    await productionComposition.ledger.require({
      type: "connector.write",
      actor: { kind: "user" },
      subject: chain.subjectHash,
      market: chain.market,
      channel: chain.channel,
      effectClass: "irreversible",
      target: { kind: "chain", id: chain.id },
      reasonCode: "chain_crm",
      dedupeKey: `chain.crm:${chain.id}:${String(context.step.place)}:${String(chain.round)}`,
    });
    if ((spec.changes?.length ?? 0) > 0) {
      await run("crm.update", (gated, access, ctl) =>
        gated.crm.update(
          { access, record: ref, changes: spec.changes ?? [] },
          ctl
        )
      );
    }
    if (spec.note !== undefined) {
      await run("crm.log", (gated, access, ctl) =>
        gated.crm.logNote(
          {
            access,
            on: [ref],
            body: spec.note ?? "",
            at: new Date(context.now).toISOString(),
          },
          ctl
        )
      );
    }
    /* oxlint-disable eslint/no-await-in-loop -- Each task once, in order, never retried. */
    for (const task of spec.tasks ?? []) {
      await run("crm.log", (gated, access, ctl) =>
        gated.crm.addTask(
          {
            access,
            on: [ref],
            subject: task.subject,
            dueAt: new Date(task.due).toISOString(),
          },
          ctl
        )
      );
    }
    /* oxlint-enable eslint/no-await-in-loop */
  } catch (cause) {
    logFailure("chain crm", cause);
    // A failed step ends the chain, so nothing of ours writes it again: only their own ask does. A
    // lost answer (ONP10) may have written it, and is said so.
    return {
      status: "failed",
      outcome: "failed",
      why: outcomeUnknown(cause)
        ? "I couldn't tell whether the CRM took it, so it may have. Check the record first: I won't write it again unless you ask."
        : "the CRM didn't take it, so check the record before I try again.",
    };
  }
  await context.tell(
    fillChain(context.copy.chainCrmDone, {
      handle: context.handle,
      job: context.plan.label,
      record: record.name ?? "the record",
    }),
    `chain:${chain.id}:${String(context.step.place)}:${String(chain.round)}:crm`
  );
  return { status: "done" };
}

/** One act step, now: under its grant, after its yes, or asking first. */
export async function runAct(context: ActContext): Promise<ActResult> {
  const stack = productionComposition.stackFor(context.chain.market);
  try {
    switch (context.spec.action) {
      case "checkout":
      case "flight":
        return await checkout(context, stack);
      case "calendar_add":
        return await calendarAdd(context, stack);
      case "reminder":
        return await reminder(context);
      case "mail_send":
        return await mailSend(context, stack);
      case "crm_write":
        return await crmWrite(context, stack);
    }
  } catch (cause) {
    logFailure("chain act", cause);
  }
  return {
    status: "failed",
    outcome: "failed",
    why: "something broke on my side.",
  };
}
