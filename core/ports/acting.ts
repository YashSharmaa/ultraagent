/**
 * The calls that act for a person (decision ONP9): a send, a post, a payment, a booking, an order,
 * a thing made, changed or deleted in their own accounts. Such a call whose answer we do not have,
 * for any reason but the vendor's own refusal, may have gone through, and is never offered again as
 * if it had not: what the person hears is that it may already have gone (`maybe_done`), and the
 * call is never moved on to another adapter. A read keeps its own meaning.
 *
 * The composition names the calls that act, port by port (`actingMarks` in
 * `compose/acting-calls.ts`), and decides it for every adapter at once from what the wire saw
 * during the call and the type of what it failed with, never from words: no adapter can forget to.
 */
import { OrderRefusedError } from "./booking/on-demand";
import { PartnerRefusedError } from "./booking-partner";
import { PortError, VendorStatusError } from "./common";
import { boundedAll } from "./pacing";
import { AnswerTooLargeError } from "./read-body";

/**
 * The closed codes adapters give an answer they had but could not take: none came after all, it
 * broke off, it was past what one read takes, or it did not parse. After the vendor answered a call
 * that acts, each says the call went and what it did is not known. A source test
 * (`tests/source/acting-calls.test.ts`) holds every such code an acting port's adapter throws to
 * this list.
 */
export const answerUnreadCodes: ReadonlySet<string> = new Set([
  "agent_mail.unreadable",
  "appointments.unreachable",
  "appointments.unreadable",
  "apps.file_refused",
  "apps.unavailable",
  "calls.unreadable",
  "connector.too_large",
  "connector.unreachable",
  "connector.unreadable",
  "flights.unreachable",
  "flights.unreadable",
  "on_demand.no_answer",
  "on_demand.unreachable",
  "payments.store_unreachable",
  "payments.store_unreadable",
  "payments.unreachable",
  "payments.unreadable",
  "payments.wallet_unreachable",
  "payments.wallet_unreadable",
  "places.unreachable",
  "places.unreadable",
  "reservations.bad_answer",
  "reservations.unreachable",
  "reservations.unreadable",
  "rides.no_answer",
  "stays.unreachable",
  "stays.unreadable",
  "store_orders.unreachable",
  "store_orders.unreadable",
  "telephony.unreadable",
  "tickets.unreachable",
  "tickets.unreadable",
]);

/** The code of a call that acts whose answer was lost: `maybe_done` to the person. */
export const outcomeUnknownCode = "connector.outcome_unknown";

/**
 * Whether a call that acts failed with its answer lost (ONP9): it may have gone through, so a
 * caller that catches it never says nothing happened, and acts on it again only on the person's
 * own ask (ONP10). By the typed code alone, never by words: every such caller reads it here.
 */
export function outcomeUnknown(cause: unknown): boolean {
  return cause instanceof PortError && cause.code === outcomeUnknownCode;
}

/**
 * How the last request of a call that acts, one that could change something (any method but GET,
 * HEAD and OPTIONS), ended on the wire: refused (a 4xx: the vendor said no before acting),
 * answered (anything below 400: it acted, or said what it did), or unanswered (no answer, or a 5xx:
 * nothing says it did not act).
 */
export type WriteEnding = "refused" | "answered" | "unanswered";

/** A status as a request that could change something ends with it. */
export function writeEndingOf(status: number): WriteEnding {
  if (status >= 500) return "unanswered";
  return status >= 400 ? "refused" : "answered";
}

/**
 * A refusal a vendor gave in an answer it sent (Slack's `ok: false` at 200, a typed refusal in a
 * booking's or an order's body, a 429): a typed port failure that is no answer we could not read.
 * A partner's and a store's typed refusals are their own classes (LAH3), read as refusals too.
 */
function refusedInAnswer(cause: unknown) {
  if (
    cause instanceof PartnerRefusedError ||
    cause instanceof OrderRefusedError
  ) {
    return true;
  }
  if (!(cause instanceof PortError) || cause instanceof AnswerTooLargeError) {
    return false;
  }
  if (cause instanceof VendorStatusError) {
    return cause.status >= 400 && cause.status < 500;
  }
  return !answerUnreadCodes.has(cause.code);
}

/**
 * What a call that acts fails with in its place, given how its last request that could change
 * something ended (undefined where none went), or undefined where the failure stands as it is:
 * nothing went, the vendor refused it, or the vendor answered with a refusal of its own. Otherwise
 * `connector.outcome_unknown`, its cause kept for our logs. It is `retryable`, as every desk reads a
 * call whose outcome is unclear (a booking, a charge), and the gate never moves it on to another
 * adapter.
 */
export function lostAnswerOf(
  cause: unknown,
  lastWrite: WriteEnding | undefined
): PortError | undefined {
  if (cause instanceof PortError && cause.code === outcomeUnknownCode) {
    return undefined;
  }
  if (lastWrite === undefined || lastWrite === "refused") return undefined;
  if (lastWrite === "answered" && refusedInAnswer(cause)) return undefined;
  return new PortError(
    outcomeUnknownCode,
    "The answer to a call that acts was lost: it may have gone through.",
    { cause, retryable: true }
  );
}

/**
 * `boundedAll` for a call that acts one item a request (LAH7: Gmail's trash, Outlook's organize):
 * where nothing went, the first failure stands as it is; where some went before one failed, it is
 * `connector.outcome_unknown` (done in part, `maybe_done`), never that later refusal alone, which
 * would say nothing was done.
 */
export async function boundedWrites<T, R>(
  items: readonly T[],
  limit: number,
  work: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  let went = 0;
  try {
    return await boundedAll(items, limit, async (item, index) => {
      const value = await work(item, index);
      went += 1;
      return value;
    });
  } catch (cause) {
    if (went === 0) throw cause;
    throw new PortError(
      outcomeUnknownCode,
      "Part of a call that acts went through, and the rest did not.",
      { cause, retryable: true }
    );
  }
}
