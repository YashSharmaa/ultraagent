/**
 * One food order on the person's own account, through the browser port, by its site recipe (round
 * 2b, builder FD, decisions FDL3 to FDL6). It reads the checkout into the honest quote, places only
 * while the page's total is the total they said yes to, reads an order's state, cancels with the
 * fee shown first, and takes an issue to the site's help, each ending in the page's own proof.
 *
 * Every press the floor reads as a commit (going to checkout, placing, cancelling, sending an
 * issue) goes through `press`, which in production is the commit gate bound to this order
 * (integration request FD-3). The final place is pressed at most once per approval: `beforePress`
 * journals the key first and says no to a key already pressed, so a retry, a double tap or a lost
 * answer never orders twice; a lost press is read back from the orders page, never pressed again.
 * Nothing here signs in: a sign-in, a one-time code or a bot check is handed to the person. Pure
 * apart from the ports it is given.
 */
import type { FeeLine, Money } from "../../ports/booking/offers";
import type {
  IssueOutcome,
  OrderRefusal,
  ProviderOrder,
  ProviderOrderState,
  Quote,
  QuotedLine,
} from "../../ports/booking/on-demand";
import type {
  ActOutcome,
  ElementTarget,
  PageAction,
  PageSnapshot,
} from "../../ports/browser";
import type { Ctl } from "../../ports/common";
import { commits } from "../../browser/commit";
import { recipeSchema, recipeVersion } from "../../browser/recipes/recipe";
import { addressWithoutQuery } from "../../browser/recipes/record";
import { replayRecipe } from "../../browser/recipes/replay";
import type { ReplayPort } from "../../browser/recipes/replay";
import { handoverFor } from "../../browser/steps";
import type { PersonalKind } from "../../browser/steps";
import { cancelFlow, issueFlow, moneyIn, orderFlow } from "./profile";
import type { FoodSiteFlow, FoodSiteProfile, SiteIssueKind } from "./profile";

/** What a press is for. Only `place` charges them; the rest are bound to the same approval. */
type FoodSiteStage = "checkout" | "place" | "cancel_open" | "cancel" | "issue";

export interface FoodSitePress {
  readonly stage: FoodSiteStage;
  readonly action: PageAction;
  readonly target: ElementTarget;
  readonly page: PageSnapshot;
  /** The total they said yes to, for `place`; the fee they agreed to, for `cancel`. */
  readonly bound?: Money | undefined;
}

export interface FoodSiteRun {
  readonly port: ReplayPort;
  readonly sessionId: string;
  readonly ctl: Ctl;
  readonly profile: FoodSiteProfile;
  /**
   * The site's https origin, from the provider's adapter (only an adapter names a host): the
   * profile's paths are read against it.
   */
  readonly origin: string;
  /** Whether this detail of theirs may go into this site: `share_details` said yes. */
  readonly mayShare: (kind: PersonalKind) => boolean;
  /** The run's one site, allowed in the market, by the domain table and the real-site rule. */
  readonly mayGo: (address: string) => Promise<boolean>;
  /**
   * Journals a press that may commit, under the approval's key, before it is made. False when that
   * key was pressed already: the press is not made again.
   */
  readonly beforePress: (key: string) => Promise<boolean>;
  /** The press itself, through the commit gate. Throws if the gate says no or the press is lost. */
  readonly press: (press: FoodSitePress) => Promise<ActOutcome>;
}

/** Why a site run stopped short, as the lifecycle answers it. */
type FoodSiteStop =
  | {
      readonly kind: "refused";
      readonly refusal: OrderRefusal;
      readonly page?: PageSnapshot | undefined;
    }
  | { readonly kind: "handover"; readonly reason: string }
  | { readonly kind: "share_first"; readonly detail: PersonalKind | undefined }
  /** A step was not as recorded, before the final press: the run's model explores from here. */
  | { readonly kind: "stale"; readonly step: number; readonly cause: string }
  /** The final press was sent and its answer lost. It may have ordered: read it back. */
  | { readonly kind: "press_lost" }
  /** This approval's press was journalled already: never pressed twice. */
  | { readonly kind: "already_pressed" }
  | { readonly kind: "unread"; readonly why: string };

type Stage = "quote" | "place" | "cancel" | "issue";

interface Walked {
  readonly kind: "at_final";
  readonly page: PageSnapshot;
  readonly action: PageAction;
  readonly target: ElementTarget;
}

/** The page's own lines: its line breaks where the reader kept them, else its one line. */
const linesOf = (page: PageSnapshot) =>
  (page.lines ?? page.text)
    .split(/\n/u)
    .map((line) => line.trim())
    .filter((line) => line !== "");

/** A fault the page itself shows, as the refusal it is. */
function pageRefusal(
  profile: FoodSiteProfile,
  page: PageSnapshot
): OrderRefusal | undefined {
  if (profile.closed.test(page.text)) return "store_closed";
  if (profile.outOfRange.test(page.text)) return "out_of_range";
  if (profile.soldOut.test(page.text)) return "item_unavailable";
  if (profile.paymentFailed.test(page.text)) return "payment_declined";
  return undefined;
}

/**
 * Replays a flow to its final commit, pressing each earlier press the floor reads as a commit
 * through the gate (going to checkout, opening a cancel). Stops at the final press, unpressed.
 */
async function walk(
  run: FoodSiteRun,
  flow: FoodSiteFlow,
  start: string,
  values: Readonly<Record<string, string>>,
  stage: Stage
): Promise<Walked | FoodSiteStop> {
  const { profile } = run;
  let steps = flow.steps;
  let from = addressWithoutQuery(start);
  /* oxlint-disable eslint/no-await-in-loop -- Each part starts where the press before it left the page. */
  for (let part = 0; part < 6; part += 1) {
    const recipe = recipeSchema.parse({
      version: recipeVersion,
      site: profile.sites[0] ?? profile.id,
      flow: `${stage === "quote" ? "place" : stage}_food_order`,
      start: from,
      steps,
      slots: flow.slots,
    });
    const result = await replayRecipe({
      port: run.port,
      sessionId: run.sessionId,
      ctl: run.ctl,
      recipe,
      values,
      guard: {
        commits: (_action, target) =>
          commits({ role: target.role, name: target.name }),
        mayShare: (_target, kind) => run.mayShare(kind),
        mayGo: run.mayGo,
      },
    });
    const handover = handoverFor(result.page.signals);
    if (handover) return { kind: "handover", reason: handover.reason };
    if (result.page.signals.login) return { kind: "handover", reason: "login" };
    if (result.outcome === "refused") {
      if (result.why === "share_first")
        return { kind: "share_first", detail: result.kind };
      return { kind: "stale", step: result.step, cause: result.why };
    }
    const shown = pageRefusal(profile, result.page);
    if (result.outcome === "failed") {
      if (shown) return { kind: "refused", refusal: shown, page: result.page };
      if (stage === "cancel" && profile.cannotCancel.test(result.page.text)) {
        return { kind: "refused", refusal: "too_late", page: result.page };
      }
      return { kind: "stale", step: result.step, cause: result.cause };
    }
    if (result.outcome === "done")
      return { kind: "stale", step: steps.length, cause: "no_commit" };
    const step = steps[result.step];
    const final =
      step?.kind === "click" && step.commit && result.step === steps.length - 1;
    if (final) {
      const page = await run.port.observe(run.sessionId, run.ctl);
      if (shown && shown !== "payment_declined")
        return { kind: "refused", refusal: shown, page };
      return {
        kind: "at_final",
        page,
        action: result.action,
        target: result.target,
      };
    }
    // An earlier press the floor reads as a commit: going to checkout, opening a cancel. Through
    // the gate, bound to this order's approval, and never one that charges them.
    const page = await run.port.observe(run.sessionId, run.ctl);
    if (shown) return { kind: "refused", refusal: shown, page };
    const stageOf: FoodSiteStage =
      stage === "cancel"
        ? "cancel_open"
        : stage === "issue"
          ? "issue"
          : "checkout";
    let outcome: ActOutcome;
    try {
      outcome = await run.press({
        stage: stageOf,
        action: result.action,
        target: result.target,
        page,
      });
    } catch {
      return { kind: "unread", why: "gate_or_press" };
    }
    const after = await run.port.observe(run.sessionId, run.ctl);
    steps = steps.slice(result.step + 1);
    from = addressWithoutQuery(outcome.url || after.url);
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return { kind: "stale", step: 0, cause: "too_many_parts" };
}

export interface SiteCart {
  readonly storeId: string;
  readonly storeName: string;
  readonly lines: readonly {
    readonly itemId: string;
    readonly name: string;
    readonly quantity: number;
  }[];
  readonly address: string;
}

/** The checkout page as the quote: every line it charges, named. Undefined lines are not read. */
function quoteFromPage(
  profile: FoodSiteProfile,
  page: PageSnapshot,
  cart: SiteCart,
  quoteId: string
): Quote | { readonly unread: string } {
  const currency = profile.currency;
  const fees: FeeLine[] = [];
  const taxes: FeeLine[] = [];
  const promotions: FeeLine[] = [];
  let subtotal: Money | undefined;
  let total: Money | undefined;
  let tip: Money | undefined;
  let surge: Money | undefined;
  const lines: QuotedLine[] = [];
  for (const line of linesOf(page)) {
    const money = moneyIn(line, currency);
    if (!money) continue;
    const label = line
      .slice(0, line.search(/-?\s*(?:A\$|US\$|\$|₹|Rs\.?|INR|AUD|USD)/u))
      .trim();
    const dish = /^(\d{1,2})\s*[×x]\s+(.+?)\s*$/u.exec(label);
    if (dish?.[1] && dish[2]) {
      const quantity = Number(dish[1]);
      const name = dish[2];
      const wanted = cart.lines.find(
        (one) => one.name.toLowerCase() === name.toLowerCase()
      );
      lines.push({
        itemId: wanted?.itemId ?? name,
        name,
        quantity,
        unitPrice: {
          amountMinor: Math.round(money.amountMinor / quantity),
          currency,
        },
        lineTotal: money,
      });
      continue;
    }
    const { prices } = profile;
    if (prices.total.test(label)) total = money;
    else if (prices.subtotal.test(label)) subtotal = money;
    else if (prices.tip.test(label)) tip = money;
    else if (prices.promotion.test(label))
      promotions.push({ label, amount: money });
    else if (prices.taxes.test(label)) taxes.push({ label, amount: money });
    else if (prices.fees.test(label)) {
      fees.push({ label, amount: money });
      if (prices.surge.test(label)) surge = money;
    } else {
      // A charge this profile does not know is never left out of what they say yes to.
      return { unread: "unknown_charge" };
    }
  }
  if (!total) return { unread: "no_total" };
  if (!subtotal) return { unread: "no_subtotal" };
  if (lines.length === 0) return { unread: "no_lines" };
  // The page's cart must be exactly theirs: a dish left from another visit is not put to a yes.
  const wanted = cart.lines
    .map((line) => `${line.name.toLowerCase()}×${String(line.quantity)}`)
    .toSorted();
  const shown = lines
    .map((line) => `${line.name.toLowerCase()}×${String(line.quantity)}`)
    .toSorted();
  if (wanted.join("|") !== shown.join("|")) return { unread: "cart_differs" };
  return {
    quoteId,
    provider: `${profile.id}-site`,
    vertical: "food",
    storeId: cart.storeId,
    storeName: cart.storeName,
    lines,
    subtotal,
    fees,
    taxes,
    tip,
    promotions,
    // A site names the busy-time fee and not its multiplier: 1 says it is named and unknown.
    surge: surge ? { multiplier: 1, amount: surge } : undefined,
    total,
    etaMinutes: etaOf(profile, page.text),
    cancel: { possible: true, terms: "As the site says on the order's page" },
  };
}

function etaOf(profile: FoodSiteProfile, text: string) {
  const minutes = profile.eta.exec(text)?.[1];
  return minutes === undefined ? undefined : Number(minutes);
}

/** An address on the run's site: its origin, from the caller, and a path from the profile. */
function startOf(run: FoodSiteRun, path: string) {
  return new URL(path, run.origin).href;
}

/**
 * Builds the cart on the site and reads its checkout into the honest quote, stopping before the
 * press that orders. Its quote goes to the person for a yes like any provider's.
 */
export async function readCheckout(
  run: FoodSiteRun,
  cart: SiteCart,
  quoteId: string
): Promise<{ readonly kind: "quote"; readonly quote: Quote } | FoodSiteStop> {
  const start = startOf(run, run.profile.paths.store(cart.storeId));
  // A site keeps its cart between visits: one that already holds exactly this order is checked out
  // as it is, an empty one is built, and one holding anything else is not put to a yes.
  const held = orderFlow(run.profile, cart.lines, false);
  const built = orderFlow(run.profile, cart.lines);
  if (!held || !built) return { kind: "stale", step: 0, cause: "cart_too_big" };
  const first = await walk(
    run,
    held.flow,
    start,
    { address: cart.address },
    "quote"
  );
  if (first.kind !== "at_final") return first;
  const asHeld = quoteFromPage(run.profile, first.page, cart, quoteId);
  if (!("unread" in asHeld)) return { kind: "quote", quote: asHeld };
  if (asHeld.unread !== "no_lines")
    return { kind: "unread", why: asHeld.unread };
  const walked = await walk(
    run,
    built.flow,
    start,
    { ...built.values, address: cart.address },
    "quote"
  );
  if (walked.kind !== "at_final") return walked;
  const quote = quoteFromPage(run.profile, walked.page, cart, quoteId);
  if ("unread" in quote) return { kind: "unread", why: quote.unread };
  return { kind: "quote", quote };
}

/**
 * Places the order they said yes to: the cart is built again, and the final press is made only
 * when the page's total is still the approved total, once per approval key. The proof is the
 * order id on the page that follows; without it, the order is read back, never pressed again.
 */
export async function placeOnSite(
  run: FoodSiteRun,
  input: {
    readonly cart: SiteCart;
    readonly quote: Quote;
    readonly approved: Money;
    readonly key: string;
  }
): Promise<
  { readonly kind: "placed"; readonly order: ProviderOrder } | FoodSiteStop
> {
  const { profile } = run;
  // The quote's pass built the cart; this pass checks it out, and the page must still hold it.
  const built = orderFlow(profile, input.cart.lines, false);
  if (!built) return { kind: "stale", step: 0, cause: "cart_too_big" };
  const walked = await walk(
    run,
    built.flow,
    startOf(run, profile.paths.store(input.cart.storeId)),
    { ...built.values, address: input.cart.address },
    "place"
  );
  if (walked.kind !== "at_final") return walked;
  const now = quoteFromPage(
    profile,
    walked.page,
    input.cart,
    input.quote.quoteId
  );
  if ("unread" in now) return { kind: "unread", why: now.unread };
  if (
    now.total.currency !== input.approved.currency ||
    now.total.amountMinor !== input.approved.amountMinor
  ) {
    return { kind: "refused", refusal: "price_changed", page: walked.page };
  }
  if (!(await run.beforePress(`${input.key}:place`)))
    return { kind: "already_pressed" };
  try {
    await run.press({
      stage: "place",
      action: walked.action,
      target: walked.target,
      page: walked.page,
      bound: input.approved,
    });
  } catch {
    return { kind: "press_lost" };
  }
  const after = await run.port.observe(run.sessionId, run.ctl);
  if (profile.paymentFailed.test(after.text)) {
    return { kind: "refused", refusal: "payment_declined", page: after };
  }
  const orderId = profile.orderId.exec(after.text)?.[1];
  if (!orderId || !profile.placed.test(after.text))
    return { kind: "press_lost" };
  return {
    kind: "placed",
    order: {
      orderId,
      reference: orderId,
      state: stateOf(profile, after.text) ?? "placed",
      total: input.approved,
      etaMinutes: etaOf(profile, after.text),
      trackLink: startOf(run, profile.paths.order(orderId)),
      cancel: { possible: !profile.cannotCancel.test(after.text) },
    },
  };
}

function stateOf(
  profile: FoodSiteProfile,
  text: string
): ProviderOrderState | undefined {
  return profile.states.find(([words]) => words.test(text))?.[1];
}

/** Opens an address on the site and reads it, pressing nothing. */
async function open(
  run: FoodSiteRun,
  address: string
): Promise<PageSnapshot | FoodSiteStop> {
  if (!(await run.mayGo(address)))
    return { kind: "refused", refusal: "not_allowed" };
  await run.port.act(
    run.sessionId,
    { type: "navigate", url: address },
    run.ctl
  );
  const page = await run.port.observe(run.sessionId, run.ctl);
  const handover = handoverFor(page.signals);
  if (handover) return { kind: "handover", reason: handover.reason };
  if (page.signals.login) return { kind: "handover", reason: "login" };
  return page;
}

/** The order's page read into its state: tracking, and the read-back after a lost press. */
export async function readOrder(
  run: FoodSiteRun,
  orderId: string,
  total: Money
): Promise<ProviderOrder | null | FoodSiteStop> {
  const { profile } = run;
  const address = startOf(run, profile.paths.order(orderId));
  const page = await open(run, address);
  if ("kind" in page) return page;
  if (page.status === 404 || !page.text.includes(orderId)) return null;
  const state = stateOf(profile, page.text);
  if (!state) return { kind: "unread", why: "no_state" };
  return {
    orderId,
    reference: orderId,
    state,
    total:
      moneyIn(
        linesOf(page).find((line) => profile.prices.total.test(line)) ?? "",
        profile.currency
      ) ?? total,
    etaMinutes: etaOf(profile, page.text),
    trackLink: address,
    cancel: {
      possible:
        !profile.cannotCancel.test(page.text) &&
        state !== "delivered" &&
        state !== "cancelled",
    },
  };
}

/**
 * After a lost press: the orders page, for an order at this store for this total. Found, it is
 * the order; not found, nothing was ordered. Never a second press either way.
 */
export async function readBack(
  run: FoodSiteRun,
  input: { readonly storeName: string; readonly total: Money }
): Promise<ProviderOrder | null | FoodSiteStop> {
  const { profile } = run;
  const page = await open(run, startOf(run, profile.paths.orders));
  if ("kind" in page) return page;
  for (const line of linesOf(page)) {
    if (!line.toLowerCase().includes(input.storeName.toLowerCase())) continue;
    const money = moneyIn(line, profile.currency);
    const orderId = profile.orderId.exec(line)?.[1];
    if (orderId && money?.amountMinor === input.total.amountMinor) {
      return readOrder(run, orderId, input.total);
    }
  }
  return null;
}

/**
 * Cancels from the order's page. The fee the site asks on its confirm step is read first; a fee
 * above what they agreed to stops there, unpressed, and is put to them.
 */
export async function cancelOnSite(
  run: FoodSiteRun,
  input: {
    readonly orderId: string;
    readonly agreedFee?: Money | undefined;
    readonly key: string;
  }
): Promise<
  | {
      readonly kind: "cancelled";
      readonly fee?: Money | undefined;
      readonly order: ProviderOrder;
    }
  | { readonly kind: "fee_asked"; readonly fee: Money }
  | FoodSiteStop
> {
  const { profile } = run;
  const start = startOf(run, profile.paths.order(input.orderId));
  const opened = await open(run, start);
  if ("kind" in opened) return opened;
  if (profile.cannotCancel.test(opened.text))
    return { kind: "refused", refusal: "too_late", page: opened };
  const walked = await walk(run, cancelFlow(profile), start, {}, "cancel");
  if (walked.kind !== "at_final") return walked;
  const feeWords = profile.cancelFee.exec(walked.page.text)?.[1];
  const fee =
    feeWords === undefined ? undefined : moneyIn(feeWords, profile.currency);
  if (feeWords !== undefined && !fee) return { kind: "unread", why: "fee" };
  if (fee && fee.amountMinor > 0) {
    const agreed = input.agreedFee;
    if (
      !agreed ||
      agreed.currency !== fee.currency ||
      fee.amountMinor > agreed.amountMinor
    ) {
      return { kind: "fee_asked", fee };
    }
  }
  if (!(await run.beforePress(`${input.key}:cancel`)))
    return { kind: "already_pressed" };
  try {
    await run.press({
      stage: "cancel",
      action: walked.action,
      target: walked.target,
      page: walked.page,
      bound: fee,
    });
  } catch {
    return { kind: "press_lost" };
  }
  const after = await run.port.observe(run.sessionId, run.ctl);
  if (!profile.cancelled.test(after.text))
    return { kind: "unread", why: "no_cancel_proof" };
  return {
    kind: "cancelled",
    fee,
    order: {
      orderId: input.orderId,
      reference: input.orderId,
      state: "cancelled",
      total: fee ?? { amountMinor: 0, currency: profile.currency },
      cancel: { possible: false },
    },
  };
}

/** Takes a missing item, a wrong item or a late order to the site's help, and reads its answer. */
export async function issueOnSite(
  run: FoodSiteRun,
  input: {
    readonly orderId: string;
    readonly kind: SiteIssueKind;
    readonly itemName?: string | undefined;
    readonly key: string;
  }
): Promise<
  { readonly kind: "answered"; readonly outcome: IssueOutcome } | FoodSiteStop
> {
  const { profile } = run;
  const start = startOf(run, profile.paths.order(input.orderId));
  const opened = await open(run, start);
  if ("kind" in opened) return opened;
  const built = issueFlow(profile, input.kind, input.itemName);
  const walked = await walk(run, built.flow, start, built.values, "issue");
  if (walked.kind !== "at_final") return walked;
  if (!(await run.beforePress(`${input.key}:issue`)))
    return { kind: "already_pressed" };
  try {
    await run.press({
      stage: "issue",
      action: walked.action,
      target: walked.target,
      page: walked.page,
    });
  } catch {
    return { kind: "press_lost" };
  }
  const after = await run.port.observe(run.sessionId, run.ctl);
  const given = profile.refunded.exec(after.text);
  if (given?.[1] && given[2]) {
    const amount = moneyIn(given[1], profile.currency);
    if (amount) {
      return {
        kind: "answered",
        outcome: {
          status: given[2].toLowerCase() === "credit" ? "credited" : "refunded",
          amount,
          caseId: profile.caseOpen.exec(after.text)?.[1],
        },
      };
    }
  }
  const caseId = profile.caseOpen.exec(after.text)?.[1];
  if (caseId) return { kind: "answered", outcome: { status: "open", caseId } };
  return { kind: "answered", outcome: { status: "handed_back", link: start } };
}
