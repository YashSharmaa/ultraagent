/**
 * A six-digit code sent by text message to a number someone typed on the sign-up page, so the
 * number is proved before any chat link is shown (the founder, 2026-11-26; decisions SMS1 to SMS3).
 * A port of its own and not a capability of `telephony`: a call's carrier needs a number of ours and
 * a call desk, and a verification service needs neither, so one market can have a code sender with
 * no carrier and the other way round (SMS2).
 *
 * The code is ours: our server draws it, keeps only its keyed hash, counts the tries and spends it
 * (`db/services/sign-up-code.ts`). An adapter only delivers the six digits it is handed, in the
 * vendor's own one-time-code template, and says whether it took them. It never chooses, keeps or
 * checks a code, and it is told nothing about the person but the number.
 */
import type { Ctl } from "./common";

export interface SmsCodeRequest {
  /** E.164, already through the pumping guard (`core/portal/code.ts`). */
  readonly to: string;
  /** Exactly six digits. */
  readonly code: string;
  /**
   * The reference the vendor gave for the code this number was sent last, while it may still hold
   * that one pending (SMS11). A vendor that keeps one code per number lets it go before this one,
   * and refuses rather than text the old digits again.
   */
  readonly replaces?: string | undefined;
}

export type SmsCodeSent =
  /** The vendor took it for delivery. Not proof it arrived: only the right code typed back is. */
  | { readonly kind: "sent"; readonly reference?: string | undefined }
  /**
   * Not sent. `number`: the vendor will not text this number (a landline, a blocked range).
   * `setup`: our account is not set up to send our own code (Twilio Verify's custom code switch,
   * error 60204), which the founders fix once. `vendor`: anything else, for now.
   */
  | {
      readonly kind: "refused";
      readonly reason: "number" | "setup" | "vendor";
    };

export interface SmsCodePort {
  sendCode(request: SmsCodeRequest, ctl: Ctl): Promise<SmsCodeSent>;
  /**
   * The code it sent was typed back right, for a vendor that scores fraud on what is confirmed
   * (Twilio Verify asks for it with a custom code). Best effort: a failure here changes nothing.
   */
  codeConfirmed?(
    request: {
      readonly to: string;
      readonly reference?: string | undefined;
    },
    ctl: Ctl
  ): Promise<void>;
}

/** Six digits and nothing else, the only code this port carries. */
export function isSixDigitCode(code: string) {
  return /^\d{6}$/u.test(code);
}
