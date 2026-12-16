/**
 * The rules every purchase and booking answers to, whichever rail carries it. Pure, so a test
 * can hold each one and no rail can route round it.
 *
 * - A yes is bound to one exact thing: whose yes it is, which yes, merchant, items, amount, currency,
 *   rail, every mandatory fee, the refund terms, the cancel-by date and when the yes lapses. What a hash is taken over is built here, and anything that differs is a different one.
 * - The limits a person sets stop a spend before any rail is asked. Nothing is approved for them
 *   on our side, limit or no limit: every purchase is asked about, and a limit only ever stops one.
 * - A receipt counts only when it is the store's or the rail's own, and only for what was approved.
 */
import type { FeeLine, Money } from "../ports/booking/offers";
import type { PurchaseItem } from "../ports/payments";

// The yes ---------------------------------------------------------------------------------------

/** A store's origin, so a path or a trailing slash does not change what was approved. */
function originOf(text: string) {
  try {
    return new URL(text).origin;
  } catch {
    return text.trim();
  }
}

interface ApprovalSubject {
  readonly merchantOrigin: string;
  readonly items: readonly PurchaseItem[];
  readonly total: Money;
  readonly rail: string;
  /** Whose yes it is. Two people buying the same thing are two approvals. */
  readonly userId: string;
  /**
   * Which yes: the approved call's own id. The same cart bought again is a new approval, and a
   * retry of the same call is the same one, so a rail's idempotency holds to the yes.
   */
  readonly approvalId: string;
  /** The mandatory fees inside the total, each named, as they were shown. */
  readonly fees?: readonly FeeLine[] | undefined;
  /** The refund and cancellation terms as they were shown, word for word. */
  readonly refundTerms?: string | undefined;
  /** The last moment it can be cancelled for a refund, as shown. */
  readonly cancelBy?: string | undefined;
  /** When this yes stops counting, as shown. Past it nothing is bought on it. */
  readonly expiresAt?: string | undefined;
}

/**
 * Whether a yes has lapsed: past the moment it was given until. One with no moment holds only
 * for the one call it was given to, which the framework already binds it to.
 */
export function approvalLapsed(expiresAt: string | undefined, now: number) {
  if (expiresAt === undefined) return false;
  const at = Date.parse(expiresAt);
  return Number.isNaN(at) || now > at;
}

/** The fees as a number, for a total that has to hold them. */
export function feesTotalMinor(fees: readonly FeeLine[] | undefined) {
  return (fees ?? []).reduce((sum, fee) => sum + fee.amount.amountMinor, 0);
}

/**
 * The text an approval hash is taken over. Every field is in a fixed place and order, so the
 * same thing always gives the same text and a changed amount, item, store or rail never does.
 */
export function approvalSubjectText(subject: ApprovalSubject): string {
  // v3 of the text, which the legal review calls approval v2: fee lines, refund terms, the
  // cancel-by date and the yes's own expiry are bound too, as well as what v2 bound.
  return JSON.stringify([
    "approval.v3",
    subject.userId,
    subject.approvalId,
    originOf(subject.merchantOrigin),
    subject.items.map((item) => [
      item.name.trim(),
      item.quantity,
      item.unitMinor,
      item.sku ?? null,
    ]),
    subject.total.amountMinor,
    subject.total.currency.toUpperCase(),
    subject.rail,
    (subject.fees ?? []).map((fee) => [
      fee.label.trim(),
      fee.amount.amountMinor,
      fee.amount.currency.toUpperCase(),
    ]),
    subject.refundTerms?.trim() ?? null,
    subject.cancelBy ?? null,
    subject.expiresAt ?? null,
  ]);
}

/** What the items add up to, so a total that is not theirs is caught before it is shown. */
export function itemsTotalMinor(items: readonly PurchaseItem[]) {
  return items.reduce((sum, item) => sum + item.quantity * item.unitMinor, 0);
}

// Limits ----------------------------------------------------------------------------------------

/** What a person set. A limit not set is no limit, and none of them approves anything. */
export interface SpendLimits {
  readonly currency: string;
  readonly perPurchaseMinor?: number | undefined;
  readonly dailyMinor?: number | undefined;
  readonly thirtyDayMinor?: number | undefined;
}

interface SpentSoFar {
  /** Approved or paid in the last 24 hours, in the limits' currency. */
  readonly dayMinor: number;
  readonly thirtyDayMinor: number;
}

type LimitCheck =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly limit: "per_purchase" | "daily" | "thirty_day" | "currency";
      readonly limitMinor?: number | undefined;
    };

/**
 * Whether a spend fits what they set, before any rail is asked. A spend in another currency than
 * the limits cannot be measured against them, so it is stopped rather than waved through.
 */
export function checkLimits(
  limits: SpendLimits | undefined,
  spent: SpentSoFar,
  amount: Money
): LimitCheck {
  if (!limits) return { ok: true };
  const anySet =
    limits.perPurchaseMinor !== undefined ||
    limits.dailyMinor !== undefined ||
    limits.thirtyDayMinor !== undefined;
  if (!anySet) return { ok: true };
  if (limits.currency !== amount.currency) {
    return { ok: false, limit: "currency" };
  }
  if (
    limits.perPurchaseMinor !== undefined &&
    amount.amountMinor > limits.perPurchaseMinor
  ) {
    return {
      ok: false,
      limit: "per_purchase",
      limitMinor: limits.perPurchaseMinor,
    };
  }
  if (
    limits.dailyMinor !== undefined &&
    spent.dayMinor + amount.amountMinor > limits.dailyMinor
  ) {
    return { ok: false, limit: "daily", limitMinor: limits.dailyMinor };
  }
  if (
    limits.thirtyDayMinor !== undefined &&
    spent.thirtyDayMinor + amount.amountMinor > limits.thirtyDayMinor
  ) {
    return {
      ok: false,
      limit: "thirty_day",
      limitMinor: limits.thirtyDayMinor,
    };
  }
  return { ok: true };
}

// Receipts --------------------------------------------------------------------------------------

/** A receipt says what was paid and to whom. It has to say what was approved, to the cent. */
export function receiptMismatches(
  approved: { readonly total: Money; readonly merchantOrigin: string },
  receipt: { readonly total: Money; readonly merchantOrigin: string }
): readonly ("amount" | "currency" | "merchant")[] {
  const found: ("amount" | "currency" | "merchant")[] = [];
  if (receipt.total.amountMinor !== approved.total.amountMinor) {
    found.push("amount");
  }
  if (receipt.total.currency !== approved.total.currency) {
    found.push("currency");
  }
  if (originOf(receipt.merchantOrigin) !== originOf(approved.merchantOrigin)) {
    found.push("merchant");
  }
  return found;
}

// Routing ---------------------------------------------------------------------------------------

/**
 * Section 9 of the web report, as code. A direct interface or a partner first, then a link that
 * opens the seller's own page, then a browser where the site and market allow it, then a hand
 * back to the person. A step that spends or promises anything is confirmed first, whatever route.
 */
type BookingRoute =
  | "direct_api"
  | "partner"
  | "deep_link"
  | "browser"
  | "handoff";

type SitePolicy =
  | "api"
  | "partner"
  | "deeplink_only"
  | "browser_declared"
  | "blocked";

interface RouteFacts {
  readonly apiAvailable: boolean;
  readonly partnerAvailable: boolean;
  readonly deepLinkAvailable: boolean;
  /** What is known of the seller's own site. Unknown transactional sites are `browser_declared`. */
  readonly sitePolicy: SitePolicy;
  /** The market lets a browser act for someone at all. */
  readonly browserAllowed: boolean;
  /** It spends money, books, or promises something for them. */
  readonly consequential: boolean;
  /** Scarce stock, such as event tickets, which no automation is to queue for. */
  readonly scarce?: boolean | undefined;
}

interface RoutePlan {
  readonly routes: readonly BookingRoute[];
  readonly confirmFirst: boolean;
  /** Said plainly when a route is closed, so they hear why it is a link. */
  readonly why: readonly (
    | "site_blocks_agents"
    | "deep_link_only"
    | "browser_off"
    | "scarce_stock"
  )[];
}

export function planBookingRoute(facts: RouteFacts): RoutePlan {
  const why: RoutePlan["why"][number][] = [];
  const routes: BookingRoute[] = [];
  if (facts.sitePolicy !== "blocked") {
    if (facts.apiAvailable) routes.push("direct_api");
    if (facts.partnerAvailable) routes.push("partner");
  }
  if (facts.deepLinkAvailable) routes.push("deep_link");
  if (facts.sitePolicy === "blocked") why.push("site_blocks_agents");
  else if (facts.sitePolicy === "deeplink_only") why.push("deep_link_only");
  else if (facts.scarce) why.push("scarce_stock");
  else if (!facts.browserAllowed) why.push("browser_off");
  else routes.push("browser");
  routes.push("handoff");
  return { routes, confirmFirst: facts.consequential, why };
}

// Travel ----------------------------------------------------------------------------------------

interface TravelRules {
  readonly oneServicePerTrip: boolean;
  readonly flightsBy: "any" | "deep_link";
}

interface TravelService {
  readonly kind: "flight" | "stay";
  /** YYYY-MM-DD, first and last day of the service. */
  readonly from: string;
  readonly to: string;
}

type TravelVerdict =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly reason: "flights_by_link" | "second_service_same_trip";
    };

/** Two services overlap, or sit within a day of each other, which reads as one trip. */
const dayMs = 86_400_000;

function startOfDay(value: string) {
  return Date.parse(`${value}T00:00:00Z`);
}

function sameTrip(a: TravelService, b: TravelService) {
  const start = startOfDay;
  const day = dayMs;
  return (
    start(a.from) <= start(b.to) + day && start(b.from) <= start(a.to) + day
  );
}

/**
 * The EU and UK guard. Selling a flight and a hotel for one trip can make us the organiser of a
 * package, so where one service per trip is the rule, a second one for the same trip goes to its
 * own seller by link. Where flights go by link, as for UK flights under ATOL, none is booked here.
 */
export function travelVerdict(
  rules: TravelRules,
  booked: readonly TravelService[],
  next: TravelService
): TravelVerdict {
  if (next.kind === "flight" && rules.flightsBy === "deep_link") {
    return { ok: false, reason: "flights_by_link" };
  }
  if (
    rules.oneServicePerTrip &&
    booked.some(
      (service) => service.kind !== next.kind && sameTrip(service, next)
    )
  ) {
    return { ok: false, reason: "second_service_same_trip" };
  }
  return { ok: true };
}

// What a vendor is sent before checkout ---------------------------------------------------------

const emailPattern = /[^\s@]+@[^\s@]+\.[^\s@]+/u;
/** A run of ten digits or more, as a phone number has with its area code, and a date never does. */
function holdsPhone(text: string) {
  return [...text.matchAll(/\+?\d[\d\s().-]{7,}\d/gu)].some(
    ([run]) => run.replaceAll(/\D/gu, "").length >= 10
  );
}

/**
 * Whether a search's words carry who someone is: an email address or a phone number. A place,
 * booking or ticket vendor is a chosen seller only at checkout (decision BK3), so a search sent
 * to one goes with nothing of the person in it, and one that would is not sent.
 */
export function carriesIdentity(texts: readonly (string | undefined)[]) {
  return texts.some(
    (text) =>
      text !== undefined && (emailPattern.test(text) || holdsPhone(text))
  );
}
