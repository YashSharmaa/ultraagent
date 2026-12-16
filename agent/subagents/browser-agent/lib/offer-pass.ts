/**
 * Their yes to our own offer, kept with the job it started, for the browser's press gate (decision
 * RR4). Written by code when a yes or a number takes up an offer (`runOffer`), read here by the
 * worker, and never by a model: a model can write an assignment, never this. See
 * `core/browser/offer-pass.ts` for what it covers.
 */
import type { SessionContext } from "eve/context";
import type { OpenOffer } from "@core/turn/offer";
import { hostOfAddress, ownSiteOf } from "@core/browser/domains";
import {
  asksPaymentStep,
  directAskPromptCache,
  directAskMs,
  directAskQuestion,
  directAskQuestionId,
  directAskThresholds,
  offerPassId,
  offerPassIn,
  offerPassSchema,
  offerPassSource,
  passVerdict,
  ownAskOf,
} from "@core/browser/offer-pass";
import type { OfferPass, PassPress } from "@core/browser/offer-pass";
import { spendCapIn } from "@core/browser/spend-cap";
import { fromListing, keptOptionsSchema } from "@core/orchestration/report";
import type { ElementTarget } from "@core/ports/browser";
import { chanceOfYes } from "@core/turn/chance";
import { priceText } from "@core/turn/disclosure";
import { db } from "@db";
import { evidenceOfTask, readTask, saveEvidence } from "@db/services/tasks";
import { recordEvidence } from "@agent/lib/orchestration/worker";
import { logFailure, traceMetric } from "@agent/lib/messaging/trace";
import { sessionScreenHolds } from "@agent/lib/messaging/screen";
import { taskWorkerIdentity } from "@agent/lib/orchestration/identity";
import { turnPrompts } from "@agent/lib/registry/turn";
import { runOf, updateRun } from "./session";
import type { RunState, workerBrowser } from "./session";

/** The pass for a pick of an offer they took up, or none when the pick has no page of its own. */
export function offerPassFor(
  offer: OpenOffer,
  number: number
): OfferPass | undefined {
  const pick =
    offer.picks.find((one) => one.number === number) ?? offer.picks[0];
  if (!pick) return undefined;
  const site = ownSiteOf(hostOfAddress(pick.link) ?? "");
  if (site === "") return undefined;
  return offerPassSchema.parse({
    kind: offer.kind,
    number: pick.number,
    title: pick.title,
    site,
    price: pick.price,
    cap: offer.cap,
  });
}

/** Keep their yes with the job it started. A failure keeps nothing, so each step asks as before. */
export async function keepOfferPass(
  taskId: string,
  offer: OpenOffer,
  number: number
) {
  try {
    const pass = offerPassFor(offer, number);
    if (!pass) return;
    await saveEvidence(db, {
      taskId,
      items: [
        {
          id: offerPassId,
          kind: "tool_result",
          source: offerPassSource,
          text: `Their yes to the offer, which covers adding it to the cart and checkout up to the step before payment on ${pass.site}, never paying: ${JSON.stringify(pass)}`,
        },
      ],
    });
  } catch (cause) {
    logFailure("offer pass", cause);
  }
}

type GateContext = Pick<SessionContext, "session">;

/** The pass this job holds, read once a run. */
async function passOf(
  context: GateContext,
  sessionId: string
): Promise<OfferPass | undefined> {
  const run: RunState = runOf(sessionId);
  if (run.offerPass !== undefined) return run.offerPass ?? undefined;
  const identity = taskWorkerIdentity(context.session.auth);
  let pass: OfferPass | null = null;
  if (identity) {
    try {
      pass = offerPassIn(await evidenceOfTask(db, identity.taskId)) ?? null;
    } catch (cause) {
      logFailure("offer pass read", cause);
      // Unread, so asked as before, and read again on the next press.
      return undefined;
    }
  }
  updateRun(sessionId, (current) => ({ ...current, offerPass: pass }));
  return pass ?? undefined;
}

/** Where a job keeps the pick its own direct ask took forward (W28, K9). */
const directPassId = "direct-pass";
const directPassSource = "direct_pass";

/** What the decision model is asked through: the worker's stack's `decide`, as the gate holds it. */
interface Decides {
  readonly llm: Pick<
    Awaited<ReturnType<typeof workerBrowser>>["stack"]["llm"],
    "decide"
  >;
}

/**
 * Whether this job's own request is a direct ask to go to the step before payment (W28, ruling
 * K9): their words hold a payment-step phrase (the code floor) and the decision model reads them as
 * that ask, clearly. Read once a run. No request, no phrase, a no, a refusal, a failed or a late
 * call all leave it no, so every step is asked as before.
 */
async function directAskOf(
  context: GateContext & { readonly abortSignal?: AbortSignal | undefined },
  sessionId: string,
  stack: Decides | undefined
) {
  const known = runOf(sessionId).directAsk;
  if (known !== undefined) return known;
  const identity = taskWorkerIdentity(context.session.auth);
  let asked: string | undefined;
  if (identity) {
    try {
      const request = (await readTask(db, identity.taskId))?.request;
      // This job's own words: a follow-up's earlier job is not this job's ask (K9, KX12).
      asked = request === undefined ? undefined : ownAskOf(request);
    } catch (cause) {
      logFailure("direct ask read", cause);
      // Unread, so asked as before, and read again on the next press.
      return false;
    }
  }
  let yes = false;
  if (
    identity &&
    stack &&
    asked !== undefined &&
    asked.trim() !== "" &&
    asksPaymentStep(asked)
  ) {
    try {
      // A registry this process cannot read fails as the call does: no pass (decision PRG80).
      const prompts = await turnPrompts({
        taskId: identity.taskId,
        market: identity.market,
      });
      const question = directAskQuestion(prompts, asked);
      const result = await stack.llm.decide(
        {
          route: "judge",
          family: "judge",
          input: [],
          questions: [question],
          oneJudgment: [question],
          promptCacheKey: directAskPromptCache,
          alreadyPaidFor: true,
        },
        {
          market: identity.market,
          signal: AbortSignal.any([
            context.abortSignal ?? new AbortController().signal,
            AbortSignal.timeout(directAskMs),
          ]),
          correlationHash: identity.subjectHash,
          trace: { traceId: identity.traceId, artifactSet: prompts.set },
        }
      );
      const chance = chanceOfYes(
        result.answers.find(({ id }) => id === directAskQuestionId)
      );
      yes = chance !== undefined && chance >= directAskThresholds.yesFrom;
    } catch (cause) {
      logFailure("direct ask question", cause);
      yes = false;
    }
  }
  updateRun(sessionId, (run) => ({ ...run, directAsk: yes }));
  return yes;
}

/**
 * The option a direct ask takes forward, picked by the press itself (W28, ruling K9): of the
 * options this job's own cards kept (a flight or a product, with its link), the one pass the press
 * is covered by, and where more than one is, the one the box round the press names. Kept on the
 * run and on the job, so every later press is held to that pick and no other. None, or more than
 * one, and nothing is picked: the press is asked.
 */
async function directPick(
  context: GateContext & { readonly callId?: string | undefined },
  sessionId: string,
  press: PassPress,
  asked: string | undefined
): Promise<OfferPass | undefined> {
  const identity = taskWorkerIdentity(context.session.auth);
  if (!identity) return undefined;
  let evidence: Awaited<ReturnType<typeof evidenceOfTask>>;
  try {
    evidence = await evidenceOfTask(db, identity.taskId);
  } catch (cause) {
    logFailure("direct pick read", cause);
    return undefined;
  }
  // A pick an earlier run of this job kept binds this run too: the job has one pick (K9).
  const keptPick = evidence.find(
    (item) => item.id === directPassId && item.source === directPassSource
  );
  if (keptPick !== undefined) {
    const kept = offerPassIn([
      { ...keptPick, id: offerPassId, source: offerPassSource },
    ]);
    if (kept?.direct !== true || passVerdict(kept, press) !== "covered") {
      return undefined;
    }
    updateRun(sessionId, (run) => ({ ...run, offerPass: kept }));
    return kept;
  }
  const cap = asked === undefined ? undefined : spendCapIn(asked)?.written;
  const candidates = evidence
    .filter(
      (item) => item.kind === "options" && item.source === "report_options"
    )
    .toReversed()
    .flatMap((item): OfferPass[] => {
      let kept;
      try {
        kept = keptOptionsSchema.safeParse(JSON.parse(item.text));
      } catch {
        return [];
      }
      if (!kept.success) return [];
      const kind =
        kept.data.vertical === "flight"
          ? "flight"
          : kept.data.vertical === "product"
            ? "checkout"
            : undefined;
      if (kind === undefined) return [];
      return kept.data.offers.flatMap((offer, index) => {
        // Only an option code read on a site's own page: a fare read only from a search listing was
        // never on a page a browser read, so its site is no pick of theirs (KX12).
        if (fromListing(offer.id)) return [];
        const site = ownSiteOf(hostOfAddress(offer.link ?? "") ?? "");
        const parsed = offerPassSchema.safeParse({
          kind,
          number: index + 1,
          title: offer.title.slice(0, 120),
          site,
          price: offer.price === undefined ? undefined : priceText(offer.price),
          cap,
          direct: true,
        });
        return site !== "" && parsed.success ? [parsed.data] : [];
      });
    });
  const covered = candidates.filter(
    (pass) => passVerdict(pass, press) === "covered"
  );
  const named =
    covered.length > 1
      ? covered.filter((pass) =>
          (press.nearText ?? "")
            .toLowerCase()
            .includes(pass.title.toLowerCase())
        )
      : covered;
  const [pick] = named;
  if (pick === undefined || named.length > 1) return undefined;
  updateRun(sessionId, (run) => ({ ...run, offerPass: pick }));
  // Recorded with the job: what their own ask was taken to cover (K9).
  await recordEvidence(context, {
    id: directPassId,
    kind: "tool_result",
    source: directPassSource,
    text: `Their own ask to take it to the step before payment, which covers adding this pick to the cart and its checkout up to the step before payment on ${pick.site} and one site it leads to, never paying: ${JSON.stringify(pick)}`,
  }).catch((cause: unknown) => {
    logFailure("direct pass keep", cause);
  });
  return pick;
}

/**
 * Whether their yes to our offer covers this press, so it is pressed with no question (RR4). Only
 * a press code reads as a step toward checkout or into the cart, on the pick's own site (or, for a
 * flight, the seller's site a covered "Book with" press led to), with the pick's price or name on
 * the page. Where they gave no such yes, their own direct ask in this job's request is the yes for
 * the same steps (W28, ruling K9), bound to the option the first covered press picks, one hop from
 * its site, and to their cap or the card's price.
 */
export async function passCoversPress(
  context: GateContext & {
    readonly abortSignal?: AbortSignal | undefined;
    readonly callId?: string | undefined;
  },
  sessionId: string,
  target: ElementTarget,
  name: string,
  stack?: Decides
) {
  const offered = await passOf(context, sessionId);
  let pass = offered;
  let picking = false;
  if (!pass) {
    if (!(await directAskOf(context, sessionId, stack))) return false;
    picking = true;
  }
  // In a session the content screen found an attack in, or could not read, no standing yes covers
  // a press: it is asked (GU2, WGD5).
  if ((await sessionScreenHolds(context.session.auth)).askBeforeCommit) {
    traceMetric("offer.pass", 1, {
      kind: pass?.kind ?? "checkout",
      outcome: "screen_hold",
    });
    return false;
  }
  const site = ownSiteOf(hostOfAddress(target.origin) ?? "");
  const topSite =
    target.topOrigin === undefined
      ? site
      : ownSiteOf(hostOfAddress(target.topOrigin) ?? "");
  const reached = runOf(sessionId).passSites ?? [];
  const press: PassPress = {
    name,
    goesTo: target.goesTo,
    site,
    topSite,
    pageText: target.pageText,
    around: [target.nearText, target.pageText, target.documentText]
      .filter((text) => text !== undefined && text !== "")
      .join("\n"),
    nearText: target.nearText,
    // A direct ask reaches one hop from the pick's site, the first a covered press led to (K9).
    sellerReached:
      pass?.direct === true || picking
        ? reached[0] === topSite
        : reached.includes(topSite),
  };
  if (picking) {
    const identity = taskWorkerIdentity(context.session.auth);
    const asked = identity
      ? await readTask(db, identity.taskId)
          .then((task) =>
            task?.request === undefined ? undefined : ownAskOf(task.request)
          )
          .catch(() => undefined)
      : undefined;
    pass = await directPick(context, sessionId, press, asked);
    if (!pass) return false;
  }
  if (!pass) return false;
  const verdict = passVerdict(pass, press);
  // Covered, or why not, by code alone and with no page words, so a miss can be read back.
  traceMetric("offer.pass", 1, { kind: pass.kind, outcome: verdict });
  return verdict === "covered";
}

/** A covered press that took the browser to another site: a seller the pass now reaches (RR4). */
export function notePassReached(sessionId: string, from: string, to: string) {
  const site = ownSiteOf(hostOfAddress(to) ?? "");
  if (site === "" || site === ownSiteOf(hostOfAddress(from) ?? "")) return;
  updateRun(sessionId, (current) => ({
    ...current,
    passSites: [...new Set([...(current.passSites ?? []), site])].slice(-4),
  }));
}
