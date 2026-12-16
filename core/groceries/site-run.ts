/**
 * A grocery order on the store's own site, in the person's own account, by its recipes (round 2b,
 * builder GR, decision GRQ12). Each list line is added by `add_item`, with no model in the loop;
 * a line the site does not have, or shows as out of stock, is named, never quietly dropped. Then
 * `checkout` sets substitutions as the person allows, takes the delivery slot they chose, and stops
 * before the final press.
 *
 * Before that press the checkout page is read: the press goes ahead only when the page's total is
 * the one they said yes to, every line they said yes to is in, and the slot they chose was taken;
 * anything else asks again with what the page shows. The press itself goes through `press`, which
 * in production is the commit gate bound to this order (request GR-3). A sign-in, a CAPTCHA, a
 * code or a block hands the page to the person and is never worked round. A press whose answer was
 * lost is never made again, and one approval places at most once: `beforePress` journals its key
 * before the press and says no to a key pressed already, so running the same yes again (a retry, a
 * double tap, a fresh session after a lost answer) never orders twice (decision MKV1). Done only
 * when the store's own page names an order number. Pure apart from the ports it is given.
 */
import type { Money } from "../ports/booking/offers";
import type {
  ActOutcome,
  ElementTarget,
  PageAction,
  PageSnapshot,
} from "../ports/browser";
import type { Ctl } from "../ports/common";
import { commits } from "../browser/commit";
import { replayRecipe } from "../browser/recipes/replay";
import type { ReplayPort, ReplayResult } from "../browser/recipes/replay";
import { groceryRecipe, originOf } from "./sites";
import type { GrocerySite } from "./sites";

export interface SiteLine {
  /** What to search for. */
  readonly query: string;
  /** The product's own name on the site, as the person said yes to it. */
  readonly product: string;
}

export interface SiteBinding {
  readonly total: Money;
  /** The slot's label as the site shows it, when the site has slots. */
  readonly slot?: string | undefined;
  readonly allowSubstitutions: boolean;
  readonly approvalId: string;
}

export interface SitePress {
  readonly action: PageAction;
  readonly target: ElementTarget;
  readonly page: PageSnapshot;
  readonly binding: SiteBinding;
}

export interface GroceryRun {
  readonly port: ReplayPort;
  readonly sessionId: string;
  readonly ctl: Ctl;
  readonly site: GrocerySite;
  readonly lines: readonly SiteLine[];
  readonly binding: SiteBinding;
  readonly mayGo: (address: string) => Promise<boolean>;
  /**
   * Journals the final press under the approval's key, before it is made. False when that key was
   * pressed already: the press is not made again (MKV1).
   */
  readonly beforePress: (key: string) => Promise<boolean>;
  /** The commit gate. "lost" when the press went out and no answer came back. */
  readonly press: (press: SitePress) => Promise<ActOutcome | "lost">;
}

export type HandoverWhy = "sign_in" | "captcha" | "code" | "blocked";

export type GroceryRunOutcome =
  | {
      readonly outcome: "handover";
      readonly why: HandoverWhy;
      readonly link: string;
    }
  | {
      readonly outcome: "drifted";
      readonly flow: string;
      readonly step: number;
      readonly cause: string;
      readonly link: string;
    }
  /** Lines the site lacks: asked about before anything else, with the rest still in the cart. */
  | { readonly outcome: "lines_missing"; readonly missing: readonly string[] }
  | { readonly outcome: "slot_gone"; readonly slot: string }
  /** The checkout page shows another total than the yes: ask again with it. Nothing pressed. */
  | { readonly outcome: "ask_again"; readonly pageTotal: Money | null }
  | {
      readonly outcome: "placed";
      readonly orderNumber: string;
      readonly page: PageSnapshot;
    }
  /** This approval's press was journalled already: never pressed twice. Read the orders back. */
  | { readonly outcome: "already_pressed" }
  /** Pressed, and the page names no order: read the account's orders before anything else. */
  | { readonly outcome: "unclear"; readonly page?: PageSnapshot | undefined };

function handoverOf(page: PageSnapshot): HandoverWhy | undefined {
  if (page.signals.captcha) return "captcha";
  if (page.signals.twoFactor) return "code";
  if (page.signals.login) return "sign_in";
  if (page.signals.blocked) return "blocked";
  return undefined;
}

const floorCommits = (action: PageAction, target: ElementTarget) =>
  action.type === "click" && commits({ role: target.role, name: target.name });

const symbols = {
  USD: "\\$|US\\$",
  AUD: "\\$|A\\$|AU\\$",
  INR: "₹|Rs\\.?|INR",
  CAD: "\\$|C\\$|CA\\$",
} as const;

/** The order total the page states, in minor units, from its last "Total" or "To pay" line. */
export function pageTotal(text: string, currency: string): Money | null {
  const symbol =
    Object.entries(symbols).find(([code]) => code === currency)?.[1] ?? "\\$";
  const pattern = new RegExp(
    `(?:order total|grand total|total to pay|to pay|estimated total|total)\\b[^\\n\\d]{0,20}?(?:${symbol})\\s?([\\d,]+(?:\\.\\d{1,2})?)`,
    "giu"
  );
  let last: string | undefined;
  for (const match of text.matchAll(pattern)) last = match[1];
  if (last === undefined) return null;
  return {
    amountMinor: Math.round(Number(last.replaceAll(",", "")) * 100),
    currency,
  };
}

/** The store's own order number on a page, or null. */
export function orderNumberOn(text: string) {
  return (
    /\border\s*(?:number|no\.?|#|id)\s*(?:is\s+)?[:#]?\s*([A-Z0-9][A-Z0-9-]{4,})/iu.exec(
      text
    )?.[1] ?? null
  );
}

const outOfStock =
  /\b(?:out of stock|sold out|currently unavailable|unavailable)\b/iu;

export async function runGroceryOrder(
  run: GroceryRun
): Promise<GroceryRunOutcome> {
  const link = `${originOf(run.site)}${run.site.cartPath}`;
  // The floor reads "Add", "Book a time" and "Checkout" as commits on many sites. On this site's
  // own origin, the labels its recipe recorded as adding to the cart, opening the delivery times
  // and moving to the review page are let through;
  // every other press the floor reads as a commit still stops the replay, and the final press is
  // a recorded commit whatever its label.
  const passes = new Set([
    run.site.labels.add,
    run.site.labels.checkout,
    run.site.labels.chooseSlot,
  ]);
  const guard = {
    commits: (action: PageAction, target: ElementTarget) =>
      !(target.origin === originOf(run.site) && passes.has(target.name)) &&
      floorCommits(action, target),
    mayShare: () => false,
    mayGo: run.mayGo,
  };
  const missing: string[] = [];
  /* oxlint-disable eslint/no-await-in-loop -- Each line is added on the page the last left. */
  for (const line of run.lines) {
    const result: ReplayResult = await replayRecipe({
      port: run.port,
      sessionId: run.sessionId,
      ctl: run.ctl,
      recipe: groceryRecipe(run.site, "add_item"),
      values: { query: line.query, product: line.product },
      guard,
    });
    const why = handoverOf(result.page);
    if (why) return { outcome: "handover", why, link };
    if (result.outcome === "done") continue;
    // The product is not there, or its page says it is out: that line is missing, the rest go on.
    if (
      result.outcome === "failed" &&
      result.cause === "missing" &&
      (result.step === 2 ||
        (result.step === 3 && outOfStock.test(result.page.text)))
    ) {
      missing.push(line.product);
      continue;
    }
    if (result.outcome === "at_commit") {
      return {
        outcome: "drifted",
        flow: "add_item",
        step: result.step,
        cause: "unexpected_commit",
        link,
      };
    }
    return {
      outcome: "drifted",
      flow: "add_item",
      step: result.step,
      cause: result.outcome === "failed" ? result.cause : result.why,
      link,
    };
  }
  /* oxlint-enable eslint/no-await-in-loop */
  if (missing.length > 0) return { outcome: "lines_missing", missing };

  const result = await replayRecipe({
    port: run.port,
    sessionId: run.sessionId,
    ctl: run.ctl,
    recipe: groceryRecipe(run.site, "checkout", run.binding.allowSubstitutions),
    values: run.binding.slot ? { slot: run.binding.slot } : {},
    guard,
  });
  const why = handoverOf(result.page);
  if (why) return { outcome: "handover", why, link };
  if (result.outcome !== "at_commit") {
    const slotStep = run.site.quick
      ? -1
      : run.site.labels.substitutions
        ? 2
        : 1;
    if (
      result.outcome === "failed" &&
      result.cause === "missing" &&
      result.step === slotStep &&
      run.binding.slot
    ) {
      return { outcome: "slot_gone", slot: run.binding.slot };
    }
    if (result.outcome === "done")
      return {
        outcome: "drifted",
        flow: "checkout",
        step: result.ran,
        cause: "no_commit",
        link,
      };
    return {
      outcome: "drifted",
      flow: "checkout",
      step: result.step,
      cause: result.outcome === "failed" ? result.cause : result.why,
      link,
    };
  }
  const shown = pageTotal(result.page.text, run.binding.total.currency);
  if (!shown || shown.amountMinor !== run.binding.total.amountMinor)
    return { outcome: "ask_again", pageTotal: shown };
  if (!(await run.beforePress(`${run.binding.approvalId}:place`)))
    return { outcome: "already_pressed" };
  const answer = await run.press({
    action: result.action,
    target: result.target,
    page: result.page,
    binding: run.binding,
  });
  if (answer === "lost") return { outcome: "unclear" };
  const after = await run.port.observe(run.sessionId, run.ctl);
  const afterWhy = handoverOf(after);
  if (afterWhy) return { outcome: "handover", why: afterWhy, link };
  const number = orderNumberOn(after.text);
  return number
    ? { outcome: "placed", orderNumber: number, page: after }
    : { outcome: "unclear", page: after };
}
