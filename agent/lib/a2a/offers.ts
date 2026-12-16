/**
 * An offer another agent sent, paid only on a yes bound to it (agents round 2, s2; AGR-s2-4; R2X8). A `send-offer` carries its amount, currency, payee and
 * purpose as named slots (`core/agent-protocols/a2a.ts`), kept beside its screened words. The one
 * way to pay it is `pay_under_mandate` with the offer's own request id, `a2a-offer:<task id>`:
 *
 * - The payee is the agent's own verified origin (`a2a:<host>`), named by the offer's payee; the
 *   amount, currency and purpose are the offer's, each exactly. A call that says anything else,
 *   another person's offer, one that ended, was declined or cancelled, pays nothing.
 * - The question names the amount and payee as the agent's, not the person's (`offerQuestionNote`),
 *   and the tools table's slots mark them `payee` and `amount`, so on a turn that read the offer
 *   `slotApproval` shows them as values the person did not give (section 8).
 * - Only in test mode: while any processor's live switch is on in `config/settings.ts`, an agent's
 *   offer is never paid from chat, whatever else holds (BK13, AGP8, until P8 decides otherwise).
 *
 * Read as the person, through `peerTurnOwner` (AGB-gate-5), where `a2aInbound` serves them.
 */
import { payMandates } from "@config/settings";
import { taskIdPattern } from "@core/agent-protocols/a2a";
import { db } from "@db";
import { requestOf } from "@db/services/agent-peers";
import { peerTurnOwner } from "./turn";
import type { PeerTurnContext } from "./turn";

const offerPrefix = "a2a-offer:";

/** The request id a payment of this offer carries. */
export const offerRequestId = (taskId: string) => `${offerPrefix}${taskId}`;

/** The payee id an offer is paid to: the sending agent's own verified host. */
export const offerPayeeId = (origin: string) => `a2a:${new URL(origin).host}`;

/** The task id, where a payment's request id names an agent's offer; otherwise nothing. */
function offerTaskOf(requestId: string) {
  if (!requestId.startsWith(offerPrefix)) return undefined;
  const taskId = requestId.slice(offerPrefix.length);
  return taskIdPattern.test(taskId) ? taskId : undefined;
}

/** Whether a payment's request id says it pays an agent's offer, well formed or not. */
export const paysAnOffer = (requestId: string) =>
  requestId.startsWith(offerPrefix);

/** Said before the payment's own question: the figures are the agent's, never theirs. */
export function offerQuestionNote(payeeId: string) {
  const host = payeeId.startsWith("a2a:") ? payeeId.slice(4) : payeeId;
  return `The AI agent at ${host} sent this offer: the payee and the amount are its figures, not yours.`;
}

/** Whether every processor is in test mode, the one state an agent's offer is paid in. */
const testModeOnly = () => Object.values(payMandates.live).every((on) => !on);

/** What a payment of an offer must carry, as the tool's input names it. */
interface OfferPayment {
  readonly payee_id: string;
  readonly payee_name: string;
  readonly amount_minor: number;
  readonly currency: string;
  readonly purpose: string;
  readonly request_id: string;
}

/** Why nothing is paid, in plain words. */
const nothing = (why: string) => ({
  ok: false as const,
  say: `Nothing was paid: ${why}`,
});

/**
 * Whether this payment is exactly the offer it names, for this person, still open, in test mode:
 * `ok`, or the plain words why nothing is paid.
 */
export async function offerHolds(
  context: PeerTurnContext,
  payment: OfferPayment
): Promise<
  { readonly ok: true } | { readonly ok: false; readonly say: string }
> {
  if (!testModeOnly()) {
    return nothing(
      "an AI agent's offer is paid from here only while payments are in test mode."
    );
  }
  const taskId = offerTaskOf(payment.request_id);
  if (taskId === undefined) {
    return nothing(
      "that is not an offer's id. Look again with agent-requests."
    );
  }
  const owner = await peerTurnOwner(context, "a2aInbound");
  if (!owner) return nothing("this only works for the person themselves.");
  const request = await requestOf(db, {
    userId: owner.userId,
    taskId,
    now: new Date(),
  });
  const { offer } = request ?? {};
  if (!request || offer === undefined || request.skill !== "send-offer") {
    return nothing(
      "no offer of theirs has that id. Look again with agent-requests."
    );
  }
  if (request.state === "rejected" || request.state === "canceled") {
    return nothing("that offer was declined or cancelled.");
  }
  const exact =
    payment.payee_id === offerPayeeId(request.peerOrigin) &&
    payment.payee_name === offer.payee &&
    payment.amount_minor === offer.amount_minor &&
    payment.currency === offer.currency &&
    payment.purpose === offer.purpose;
  return exact
    ? { ok: true }
    : nothing(
        "the payment is not exactly the offer the agent sent. Use its payee, amount, currency and purpose as agent-requests gives them."
      );
}
