/**
 * The sign-up page's code by text message, as pure readings (the founder, 2026-11-26; decisions SMS1
 * to SMS6): which numbers may be sent one at all, so a script cannot make us text premium or odd
 * ranges at our cost (SMS pumping, SMS5), and what a check of a typed code comes to. The code itself
 * is drawn, hashed and counted in `db/services/sign-up-code.ts`; the limits are `signUpCode` in
 * `config/settings.ts`. Pure.
 */
import { parsePhoneNumberFromString } from "libphonenumber-js/max";

/**
 * Whether a number may be sent a code: a valid number whose type its country's numbering plan
 * gives as one of `allowed` (a mobile number, or one the plan cannot tell from one, as in the US and
 * Canada). Premium, shared-cost, toll-free, personal, pager, internet and fixed-line numbers, and a
 * number the plan does not know the type of, never are. A reading of the number alone, the same for
 * every number of that kind, so it says nothing about whether anyone holds it.
 */
export function codeMayGoTo(e164: string, allowed: readonly string[]) {
  const parsed = parsePhoneNumberFromString(e164);
  if (!parsed?.isValid()) return false;
  const type = parsed.getType();
  return type !== undefined && allowed.includes(type);
}

/** What a typed code came to, as `checkSignUpCode` reads it. */
export type CodeCheck =
  /** No code is waiting for this page and number: never asked, run out, used, or stopped. */
  | { readonly outcome: "gone" }
  | { readonly outcome: "wrong"; readonly left: number }
  /** That was the last try: the code is gone, and a new one has to be asked for. */
  | { readonly outcome: "locked" }
  /** The right code, now spent. */
  | {
      readonly outcome: "right";
      readonly market: string;
      readonly country: string;
      /** The vendor's reference for the send, where it gave one, for its feedback. */
      readonly reference?: string | undefined;
    };

/** Six digits typed, read leniently: spaces and dashes a phone's keyboard puts in go. */
export function typedCodeOf(raw: string | undefined) {
  const digits = (raw ?? "").replaceAll(/[\s-]/gu, "");
  return /^\d{6}$/u.test(digits) ? digits : undefined;
}

/**
 * What one wrong try leaves: the tries still left, or none, when this was the last of `tries`. A
 * code with tries left keeps working; one with none is gone at once.
 */
export function afterWrongTry(misses: number, tries: number) {
  const now = misses + 1;
  return now >= tries
    ? ({ outcome: "locked" } as const)
    : ({ outcome: "wrong", left: tries - now } as const);
}
