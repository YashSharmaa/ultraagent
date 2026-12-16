/**
 * One follow-up on a store's own site, in the person's own account, by its recipe (round 2b,
 * builder PU, decisions PUX12 and PUX13). The replay runs every step that commits nothing with no
 * model in the loop. Before the final press it reads the store's own page for this order: a window
 * that has closed stops it, and a window or a fee the person did not see in their yes stops it and
 * asks again with what the page shows, so the window and any fee are always shown before the yes.
 * The press itself goes through `press`, which in production is the commit gate bound to this
 * follow-up (integration request PU-4). A sign-in, a CAPTCHA, a code or a block hands the page to
 * the person and is never worked round. A press whose answer was lost is never made again: the
 * order is read back first. Done only on the store's own proof (`proof.ts`). Pure apart from the
 * ports it is given.
 */
import type { Money } from "../../ports/booking/offers";
import type {
  ActOutcome,
  ElementTarget,
  PageAction,
  PageSnapshot,
} from "../../ports/browser";
import type { Ctl } from "../../ports/common";
import { commits } from "../../browser/commit";
import { addressWithoutQuery } from "../../browser/recipes/record";
import type { Recipe } from "../../browser/recipes/recipe";
import { replayRecipe } from "../../browser/recipes/replay";
import type { ReplayPort, ReplayResult } from "../../browser/recipes/replay";
import { returnTerms } from "./follow-ups";
import type { OrderRecord, ReturnTerms } from "./follow-ups";
import { pageTermsIn } from "./order-mail";
import { proves } from "./proof";
import type { ProofVerdict } from "./proof";
import { afterSaleRecipe, recipeValues, restOf } from "./recipes";
import type { AfterSaleFlow } from "./recipes";
import { orderPageOf, storeById } from "./stores";

/** What the person's yes showed them, and so what a press is bound to. */
export interface FollowUpBinding {
  readonly flow: AfterSaleFlow;
  readonly orderId: string;
  /** The last day shown in the yes, YYYY-MM-DD, or none shown. */
  readonly returnBy?: string | undefined;
  /** The fee shown in the yes; a zero is free. None shown is undefined. */
  readonly fee?: Money | undefined;
  readonly approvalId: string;
}

export interface FollowUpPress {
  readonly action: PageAction;
  readonly target: ElementTarget;
  readonly page: PageSnapshot;
  readonly binding: FollowUpBinding;
}

export interface FollowUpRun {
  readonly port: ReplayPort;
  readonly sessionId: string;
  readonly ctl: Ctl;
  readonly order: OrderRecord;
  readonly flow: AfterSaleFlow;
  readonly reason?: string | undefined;
  /** A Shopify store's own origin, from its order status page. */
  readonly origin?: string | undefined;
  readonly binding: FollowUpBinding;
  readonly today: string;
  readonly mayGo: (address: string) => Promise<boolean>;
  /**
   * Journals each press that commits under the approval's key, before it is made. False when that
   * key was pressed already: the press is not made again, so the same yes run twice never cancels,
   * returns or asks for a refund twice (decision MKV1).
   */
  readonly beforePress: (key: string) => Promise<boolean>;
  /** The commit gate. "lost" when the press went out and no answer came back. */
  readonly press: (press: FollowUpPress) => Promise<ActOutcome | "lost">;
}

export type HandoverWhy = "sign_in" | "captcha" | "code" | "blocked";

export type FollowUpOutcome =
  /** The site needs the person: their page, to finish on their own device. Never worked round. */
  | {
      readonly outcome: "handover";
      readonly why: HandoverWhy;
      readonly link?: string | undefined;
    }
  /** The recipe did not hold. The run's model may explore, or the person gets the store's page. */
  | {
      readonly outcome: "drifted";
      readonly step: number;
      readonly cause: string;
      readonly link?: string | undefined;
    }
  /** Tracking reached the store's tracking page: its text, for the courier and number. */
  | { readonly outcome: "track_page"; readonly page: PageSnapshot }
  /** The page shows a window or a fee their yes did not: ask again with these, press nothing. */
  | {
      readonly outcome: "ask_again";
      readonly terms: ReturnTerms;
      readonly pageFee?: Money | undefined;
    }
  /** The page says the window has closed. Nothing pressed. */
  | { readonly outcome: "closed"; readonly terms: ReturnTerms }
  /** Pressed, and what the store's page then proved. */
  | {
      readonly outcome: "pressed";
      readonly verdict: ProofVerdict;
      readonly page: PageSnapshot;
    }
  /** This approval's press was journalled already: never pressed twice. Read the order back. */
  | { readonly outcome: "already_pressed" }
  /** Pressed, and the answer was lost. Never pressed again: read the order back first. */
  | { readonly outcome: "unclear" };

function handoverOf(page: PageSnapshot): HandoverWhy | undefined {
  if (page.signals.captcha) return "captcha";
  if (page.signals.twoFactor) return "code";
  if (page.signals.login) return "sign_in";
  if (page.signals.blocked) return "blocked";
  return undefined;
}

const sameMoney = (a: Money | undefined, b: Money | undefined) =>
  a?.amountMinor === b?.amountMinor && a?.currency === b?.currency;

/** Whether this press is one the floor reads as committing them. Clicks only. */
const floorCommits = (action: PageAction, target: ElementTarget) =>
  action.type === "click" && commits({ role: target.role, name: target.name });

/** Run one follow-up flow, from the orders list to the store's proof or the reason it stopped. */
export async function runFollowUp(run: FollowUpRun): Promise<FollowUpOutcome> {
  const store = storeById(run.order.store);
  const link = store
    ? orderPageOf(store, run.order.country, run.order.orderId, run.origin)
    : undefined;
  if (!store) return { outcome: "drifted", step: 0, cause: "unknown_store" };
  const firstRecipe = afterSaleRecipe(
    store,
    run.order.country,
    run.flow,
    run.origin
  );
  if (!firstRecipe)
    return { outcome: "drifted", step: 0, cause: "no_recipe", link };
  let recipe: Recipe = firstRecipe;
  const values = recipeValues(store, run.order.orderId, run.reason);
  let pressedOnce = false;

  // The orders list is opened and read before any step: a sign-in, a CAPTCHA or a block there is
  // the person's, and nothing is pressed on such a page.
  let first = await run.port.observe(run.sessionId, run.ctl);
  if (addressWithoutQuery(first.url) !== recipe.start) {
    if (!(await run.mayGo(recipe.start))) {
      return { outcome: "drifted", step: 0, cause: "off_site", link };
    }
    await run.port.act(
      run.sessionId,
      { type: "navigate", url: recipe.start },
      run.ctl
    );
    first = await run.port.observe(run.sessionId, run.ctl);
  }
  const atStart = handoverOf(first);
  if (atStart) return { outcome: "handover", why: atStart, link };

  /* oxlint-disable eslint/no-await-in-loop -- Each part of the flow runs on the page the last left. */
  for (let round = 0; round < 4; round += 1) {
    const result: ReplayResult = await replayRecipe({
      port: run.port,
      sessionId: run.sessionId,
      ctl: run.ctl,
      recipe,
      values,
      guard: {
        commits: floorCommits,
        // Nothing of theirs goes into a follow-up: the order and a reason are all it needs.
        mayShare: () => false,
        mayGo: run.mayGo,
      },
    });
    const why = handoverOf(result.page);
    if (why) return { outcome: "handover", why, link };
    if (result.outcome === "done") {
      if (run.flow === "track")
        return { outcome: "track_page", page: result.page };
      return pressedOnce
        ? {
            outcome: "pressed",
            verdict: verdictOf(run, result.page),
            page: result.page,
          }
        : { outcome: "drifted", step: result.ran, cause: "no_commit", link };
    }
    if (result.outcome === "failed" || result.outcome === "refused") {
      if (pressedOnce) {
        // The store may have finished on the press before: its page decides.
        const verdict = verdictOf(run, result.page);
        if (verdict.proven !== "no")
          return { outcome: "pressed", verdict, page: result.page };
      }
      return {
        outcome: "drifted",
        step: result.step,
        cause: result.outcome === "failed" ? result.cause : result.why,
        link,
      };
    }
    // At a press that commits: read the page against what their yes showed, then press or stop.
    const shown = pageTermsIn(result.page.text, run.order.country, run.today);
    if (run.flow === "return") {
      const terms = returnTerms(run.order, run.today, shown);
      if (terms.daysLeft !== undefined && terms.daysLeft < 0) {
        return { outcome: "closed", terms };
      }
      const pageFee =
        shown.fee ??
        (shown.free
          ? { amountMinor: 0, currency: run.binding.fee?.currency ?? "USD" }
          : undefined);
      const newWindow =
        shown.returnBy !== undefined && shown.returnBy !== run.binding.returnBy;
      const newFee =
        (pageFee !== undefined &&
          pageFee.amountMinor > 0 &&
          !sameMoney(pageFee, run.binding.fee)) ||
        (run.binding.fee === undefined &&
          pageFee !== undefined &&
          pageFee.amountMinor > 0);
      if (newWindow || newFee) return { outcome: "ask_again", terms, pageFee };
    } else if (
      run.flow === "cancel" &&
      shown.fee !== undefined &&
      shown.fee.amountMinor > 0
    ) {
      if (!sameMoney(shown.fee, run.binding.fee)) {
        return {
          outcome: "ask_again",
          terms: returnTerms(run.order, run.today),
          pageFee: shown.fee,
        };
      }
    }
    if (
      !(await run.beforePress(
        `${run.binding.approvalId}:${run.flow}:${String(round)}`
      ))
    )
      return { outcome: "already_pressed" };
    const answer = await run.press({
      action: result.action,
      target: result.target,
      page: result.page,
      binding: run.binding,
    });
    if (answer === "lost") return { outcome: "unclear" };
    pressedOnce = true;
    const after = await run.port.observe(run.sessionId, run.ctl);
    const afterWhy = handoverOf(after);
    if (afterWhy) return { outcome: "handover", why: afterWhy, link };
    const isFinal = result.step === recipe.steps.length - 1;
    if (isFinal) {
      return {
        outcome: "pressed",
        verdict: verdictOf(run, after),
        page: after,
      };
    }
    const here = addressWithoutQuery(after.url);
    const rest: Recipe | undefined =
      here === undefined ? undefined : restOf(recipe, result.step + 1, here);
    if (!rest)
      return {
        outcome: "pressed",
        verdict: verdictOf(run, after),
        page: after,
      };
    recipe = rest;
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return { outcome: "drifted", step: 0, cause: "too_many_presses", link };
}

function verdictOf(run: FollowUpRun, page: PageSnapshot): ProofVerdict {
  if (run.flow === "track") {
    return { proven: "no", why: "tracking is read from the courier" };
  }
  return proves(run.flow, run.order, {
    kind: "page",
    url: page.url,
    text: page.text,
  });
}
