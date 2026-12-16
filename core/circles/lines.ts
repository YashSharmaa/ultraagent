/**
 * A scope in plain words, to whoever reads it (decisions CR2 and CR3): "Mum can set reminders that
 * come to you" to the one whose it is, "You can set reminders that go to Mum" to the one it serves.
 * A cap is said as money and a window as time, in the reader's language. Pure.
 */
import { priceText } from "../turn/disclosure";
import { windowSaid } from "./care";
import { fillCircle } from "./copy";
import type { CareLanguage, CircleCopy } from "./copy";
import type { CircleScope } from "./model";

export interface ScopeShown {
  readonly scope: CircleScope;
  readonly capMinor?: number | null | undefined;
  readonly currency?: string | null | undefined;
  readonly windowMinutes?: number | null | undefined;
}

/** The cap as money, for a spend approval: "₹20,000.00". */
export function capSaid(scope: ScopeShown) {
  return scope.capMinor === null ||
    scope.capMinor === undefined ||
    scope.currency === null ||
    scope.currency === undefined
    ? ""
    : priceText({ amountMinor: scope.capMinor, currency: scope.currency });
}

/** One scope's line, for a reader who is its subject or not, naming the other person. */
export function scopeLineText(input: {
  readonly copy: CircleCopy;
  readonly language: CareLanguage;
  readonly scope: ScopeShown;
  readonly readerIsSubject: boolean;
  readonly other: string;
}) {
  const { copy, language, scope } = input;
  const set =
    language === "hi"
      ? input.readerIsSubject
        ? copy.hiYours
        : copy.hiTheirs
      : input.readerIsSubject
        ? copy.yours
        : copy.theirs;
  return fillCircle(set[scope.scope], {
    other: input.other,
    cap: capSaid(scope),
    window: windowSaid(scope.windowMinutes ?? 60, language),
  });
}

/** A scope's name on a toggle button, in the reader's language. */
export function scopeShortText(
  copy: CircleCopy,
  language: CareLanguage,
  scope: CircleScope
) {
  return (language === "hi" ? copy.hiShort : copy.short)[scope];
}
