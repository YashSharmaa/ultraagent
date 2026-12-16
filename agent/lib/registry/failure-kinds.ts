/**
 * What a failure that escaped a tool means to the person, read from its type, its typed code, its
 * typed fields and its `retryable` field, never from its words (decisions ONP1 and ONP7). `define.ts`
 * hands the model the plain note of that meaning in place of the error's own text, so the model
 * never reads an adapter's, a port's, a vendor's or a variable's name, and what it is told is true:
 * a send that may have landed is never offered again as if it had not, a failure that will not pass
 * is never offered a retry, and an approval, a thing already done, a limit of their own account,
 * a lapsed sign-in, a thing not there and a value not taken each keep their meaning.
 *
 * Every port failure gets a note unless its class is one whose words were written for the model
 * that reads them (`ownWords`): a new failure class anywhere reads as a note until it is listed
 * there. `agent/lib/registry/tests/failure-kinds.test.ts` enumerates every error class the ports
 * export and holds each to its kind, so a new one cannot be missed.
 */
import {
  BrowserBusyError,
  BrowserFieldError,
  BrowserFocusMovedError,
  BrowserGoneError,
  BrowserHeldBackError,
  BrowserHeldError,
  BrowserOptionMissingError,
  BrowserPageTimeoutError,
  BrowserRefusedError,
  BrowserSiteRefusedError,
  BrowserStepFailedError,
  PageFileRefusedError,
  ProfileWriterConflictError,
} from "@core/ports/browser";
import { LiveInputRefusedError } from "@core/ports/browser-live";
import { ChannelSendError } from "@core/ports/channel";
import {
  AdapterNotBuiltError,
  ApprovalRequiredError,
  EmptyChainError,
  PortDeadlineError,
  PortDeniedError,
  PortError,
  PortUnsupportedError,
  RequiredParamMissingError,
  VendorStatusError,
} from "@core/ports/common";
import {
  BoundaryMissingError,
  ComputeUnreachableError,
  MachineFileTooLargeError,
  MachineGoneError,
  MachineQueuedError,
  MachineRefusedError,
  ProjectGenerationError,
  ProjectUnavailableError,
  TemplateMissingError,
} from "@core/ports/compute";
import { OrderRefusedError } from "@core/ports/booking/on-demand";
import type { OrderRefusal } from "@core/ports/booking/on-demand";
import { PartnerRefusedError } from "@core/ports/booking-partner";
import type { PartnerRefusal } from "@core/ports/booking-partner";
import {
  PageStatusError,
  RateLimitedError,
  TurnedAwayError,
} from "@core/ports/page-read";
import { NotStartedError } from "@core/ports/pacing";
import { QuotaStoreDownError } from "@core/ports/quota-shared";

/**
 * What a failure means to the person: each has its own plain note.
 * - `passing`: it may well work if tried again (a timeout, a vendor's own fault, a rate).
 * - `stopped`: it did not work and nothing says a try again would; no retry is offered.
 * - `lasting`: it cannot be done here, and trying again will not change that.
 * - `maybe_done`: it went out and may have landed: never sent again unasked.
 * - `needs_yes`: nothing was done; it needs the person's own yes.
 * - `already_done`: it was already done before.
 * - `not_connected`: their sign-in to the app has lapsed or was never made.
 * - `account_limit`: their own account at the app does not allow it now.
 * - `not_found`: what it was pointed at is not there.
 * - `not_accepted`: a value sent was not in a form it takes.
 */
const failureKinds = [
  "passing",
  "stopped",
  "lasting",
  "maybe_done",
  "needs_yes",
  "already_done",
  "not_connected",
  "account_limit",
  "not_found",
  "not_accepted",
] as const;
export type FailureKind = (typeof failureKinds)[number];

/**
 * The failure classes whose words were written for the model that reads them, the browser worker's
 * and the code machine's own steps and the page reader's turn-aways, which those workers act on
 * ("the person only gets the outcome"): the only port failures kept in their own words. A class not listed here reads as a note.
 */
const ownWords = [
  BrowserBusyError,
  BrowserFieldError,
  BrowserFocusMovedError,
  BrowserGoneError,
  BrowserHeldBackError,
  BrowserHeldError,
  BrowserOptionMissingError,
  BrowserPageTimeoutError,
  BrowserRefusedError,
  BrowserSiteRefusedError,
  BrowserStepFailedError,
  PageFileRefusedError,
  ProfileWriterConflictError,
  LiveInputRefusedError,
  BoundaryMissingError,
  ComputeUnreachableError,
  MachineFileTooLargeError,
  MachineGoneError,
  MachineQueuedError,
  MachineRefusedError,
  ProjectGenerationError,
  ProjectUnavailableError,
  TemplateMissingError,
  PageStatusError,
  RateLimitedError,
  TurnedAwayError,
] as const;

/**
 * Port codes whose meaning must survive (ONP7), each by its exact code as its adapter types it: a
 * send whose answer was lost, a thing already done, a lapsed sign-in, a limit or a setting of the
 * person's own account, a thing not there, a value not taken, and what is not supported or is off.
 */
const codeKinds: ReadonlyMap<string, FailureKind> = new Map<
  string,
  FailureKind
>([
  // A post, a page or an issue that may have landed (RLY62: Teams, Slack, Notion, Linear), and an
  // order placed in part or waiting on a payment.
  ["connector.outcome_unknown", "maybe_done"],
  ["on_demand.partial", "maybe_done"],
  ["on_demand.pending_payment", "maybe_done"],
  ["booking.already_cancelled", "already_done"],
  ["booking.already_paid", "already_done"],
  ["payments.duplicate", "already_done"],
  ["connector.unauthorized", "not_connected"],
  ["connector.revoked", "not_connected"],
  ["apps.reconnect", "not_connected"],
  ["payments.wallet_not_connected", "not_connected"],
  ["reservations.signed_out", "not_connected"],
  ["on_demand.signed_out", "not_connected"],
  ["store_orders.no_grant", "not_connected"],
  ["connector.quota", "account_limit"],
  ["connector.plan", "account_limit"],
  ["connector.admin_required", "account_limit"],
  ["connector.forbidden", "account_limit"],
  ["crm.limit", "account_limit"],
  ["crm.edition", "account_limit"],
  ["crm.no_access", "account_limit"],
  ["connector.not_found", "not_found"],
  ["crm.no_record", "not_found"],
  ["payments.not_found", "not_found"],
  ["store_orders.missing_item", "not_found"],
  ["connector.invalid", "not_accepted"],
  ["connector.bad_request", "not_accepted"],
  ["connector.period", "not_accepted"],
  ["connector.conflict", "not_accepted"],
  ["apps.bad_request", "not_accepted"],
  ["calendar.bad_time", "not_accepted"],
  ["crm.bad_date", "not_accepted"],
  ["crm.bad_amount", "not_accepted"],
  ["crm.too_many_filters", "not_accepted"],
  ["calls.bad_id", "not_accepted"],
  ["parcels.bad_number", "not_accepted"],
  ["telephony.bad_number", "not_accepted"],
  ["image.empty_prompt", "not_accepted"],
  ["payments.bad_reference", "not_accepted"],
  ["payments.currency", "not_accepted"],
  ["connector.unsupported", "lasting"],
  ["mail.unsupported", "lasting"],
  ["document.unsupported", "lasting"],
  ["page_read.unsupported", "lasting"],
  ["payments.partner_unsupported", "lasting"],
  ["apps.not_offered", "lasting"],
  ["apps.policy_refused", "lasting"],
  ["travel.live_off", "lasting"],
  ["payments.live_off", "lasting"],
  ["voice.not_allowed", "lasting"],
  ["ocr.no_market", "lasting"],
  // A key or a setting of ours that is not there (the cold check of ONP7): many are `retryable`,
  // so the chain tries its next adapter, but none passes by the person trying again.
  ["agent_mail.missing_key", "lasting"],
  ["anchor.not_configured", "lasting"],
  ["anthropic.missing_key", "lasting"],
  ["appointments.missing_key", "lasting"],
  ["azure.not_configured", "lasting"],
  ["bedrock.not_configured", "lasting"],
  ["calls.missing_key", "lasting"],
  ["image.missing_key", "lasting"],
  ["ocr.missing_key", "lasting"],
  ["openai.missing_key", "lasting"],
  ["openrouter.missing_key", "lasting"],
  ["parcels.missing_key", "lasting"],
  ["places.missing_key", "lasting"],
  ["reservations.missing_key", "lasting"],
  ["search.missing_key", "lasting"],
  ["telephony.missing_key", "lasting"],
  ["tickets.missing_key", "lasting"],
  ["typesafe.missing_key", "lasting"],
  ["voice.key_refused", "lasting"],
  ["voice.missing_key", "lasting"],
]);

/** A partner's typed refusal (`PartnerRefusedError.refusal`), as the person hears it. */
const partnerKinds: Readonly<Record<PartnerRefusal, FailureKind>> = {
  slot_gone: "stopped",
  deposit_changed: "stopped",
  double_booking: "already_done",
  already_cancelled: "already_done",
  not_found: "not_found",
  too_late: "lasting",
  not_allowed: "lasting",
};

/** A store's typed refusal of an order (`OrderRefusedError.refusal`), as the person hears it. */
const orderKinds: Readonly<Record<OrderRefusal, FailureKind>> = {
  item_unavailable: "stopped",
  price_changed: "stopped",
  store_closed: "stopped",
  out_of_range: "lasting",
  payment_declined: "stopped",
  duplicate: "already_done",
  quote_expired: "passing",
  too_late: "lasting",
  not_allowed: "lasting",
  not_found: "not_found",
  slot_gone: "stopped",
};

/**
 * The runtime's error classes, which a tool never writes for the model: what `fetch` rejects with
 * (`TypeError`, an abort's or a timeout's `DOMException`), what `JSON.parse` throws (`SyntaxError`),
 * and a value out of range (`RangeError`).
 */
const runtimeClasses = [TypeError, SyntaxError, RangeError, DOMException];

/** The vendor's reasons that pass with a wait: a rate, a quota by the minute, its own fault. */
const passingReasons: ReadonlySet<string> = new Set([
  "rate_user",
  "rate",
  "quota",
  "backend",
  "unreachable",
]);

/**
 * What a failure that escaped a tool means, or undefined for one whose own words stand: an error a
 * tool wrote for the model, or a port failure of a class written for its reader (`ownWords`).
 */
export function failureKindOf(cause: unknown): FailureKind | undefined {
  if (cause instanceof PartnerRefusedError) return partnerKinds[cause.refusal];
  if (cause instanceof OrderRefusedError) return orderKinds[cause.refusal];
  if (
    cause instanceof QuotaStoreDownError ||
    cause instanceof NotStartedError
  ) {
    return "passing";
  }
  // The runtime's own failure, raw from an adapter (a request rejected on the wire, a body that did
  // not parse): its words were never written for the model. A call that acts whose request went
  // reads as `connector.outcome_unknown` before it gets here (ONP9), so this one acted on nothing.
  if (runtimeClasses.some((kind) => cause instanceof kind)) return "passing";
  if (!(cause instanceof PortError)) return undefined;
  if (ownWords.some((kind) => cause instanceof kind)) return undefined;
  if (cause instanceof ApprovalRequiredError) return "needs_yes";
  const byCode = codeKinds.get(cause.code);
  if (byCode !== undefined) return byCode;
  if (cause instanceof ChannelSendError) {
    // A send that may have landed, or that landed in part, is never offered again as unsent.
    if (
      cause.landing === "unknown" ||
      cause.landed.some(({ mode }) => mode === "native" || mode === "degraded")
    ) {
      return "maybe_done";
    }
    return cause.transient ? "passing" : "stopped";
  }
  // Nothing serves it in their market, the action is denied, no adapter does it, or a wire value
  // our own declaration needs is missing: none passes by trying again, whatever `retryable` says
  // for the chain's next adapter.
  if (
    cause instanceof EmptyChainError ||
    cause instanceof PortDeniedError ||
    cause instanceof PortUnsupportedError ||
    cause instanceof AdapterNotBuiltError ||
    cause instanceof RequiredParamMissingError
  ) {
    return "lasting";
  }
  if (cause instanceof VendorStatusError) {
    return passingReasons.has(cause.reason) ? "passing" : "stopped";
  }
  if (cause instanceof PortDeadlineError) return "passing";
  return cause.retryable ? "passing" : "stopped";
}
