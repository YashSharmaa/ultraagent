/**
 * Live phone calls on someone's behalf: "call the restaurant and move my booking to 8". A port
 * shape only (decision VR8). No adapter, no tool and no row in the control plane, so nothing can
 * place a call, and `PortId` does not list it until a vendor is chosen. When one is, it goes
 * behind this port with a data-handling declaration and a contract test, gated per market like
 * any other, and every call needs the person's yes bound to exactly the number and the purpose.
 * The rules a call has to keep are in `core/calls/rules.ts`.
 */
import type { Ctl } from "./common";
import type { SpeechLanguage } from "./voice";

/** Where the number came from. Only these: a page, an email or a forward never supplies one. */
export type CallNumberSource =
  /** Typed by the person on this conversation. */
  | "their_words"
  /** One of their own contacts, which they confirmed by name. */
  | "their_contact"
  /** A business's own listed number, from a search they asked for, shown to them first. */
  | "business_listing";

export interface CallRequest {
  /** E.164. Checked against `CallNumberSource` before anything is dialled. */
  readonly to: string;
  readonly numberSource: CallNumberSource;
  /** Who it is for, as they want to be named on the call. */
  readonly onBehalfOf: string;
  /** What the call is for and what it may agree to, in the words the person said yes to. */
  readonly purpose: string;
  /** What it must never agree to on the call: a payment, a new booking, sharing a detail. */
  readonly limits: readonly string[];
  /** Said first, before anything else: an AI, and for whom (`callOpening`). */
  readonly opening: string;
  readonly language?: SpeechLanguage | undefined;
  /** Off unless the other side agreed at the start, where the law there asks for that. */
  readonly recording: "off" | "after_consent";
  /** The person's yes, bound to `to`, `purpose` and `limits`. A changed field needs a new one. */
  readonly approvalId: string;
  readonly maxMinutes: number;
  readonly idempotencyKey: string;
}

export interface CallHandle {
  readonly callId: string;
}

export type CallStatus =
  | "dialling"
  | "in_progress"
  | "completed"
  | "no_answer"
  | "busy"
  | "refused"
  | "ended_by_us"
  | "failed";

export interface CallReport {
  readonly status: CallStatus;
  readonly durationMs?: number | undefined;
  /** What was said, for the person, where recording was agreed. Untrusted: the other side spoke. */
  readonly transcript?: readonly {
    readonly speaker: "agent" | "other";
    readonly text: string;
  }[];
}

export interface CallsPort {
  place(request: CallRequest, ctl: Ctl): Promise<CallHandle>;
  report(callId: string, ctl: Ctl): Promise<CallReport>;
  /** Ends it now: the person said stop, or the call went past what they agreed to. */
  hangUp(callId: string, ctl: Ctl): Promise<void>;
}
