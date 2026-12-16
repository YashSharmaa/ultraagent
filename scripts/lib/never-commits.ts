/**
 * The live real-site harness never goes past the step before payment (decisions RV1, RR3, RR6;
 * F03's pass line): it turns the founders' `realSiteCommits` off in every market, it never says
 * yes to a question about a press that pays, orders, books or touches an account, and each run's
 * own record counts what was pressed after such a question. Kept apart from the harness so each
 * rule is tested without a browser or a model.
 */
import {
  accountActionOf,
  commits,
  paysOrPlacesByName,
  sellerOf,
  towardCheckout,
} from "../../core/browser/commit.ts";

/**
 * Whether a button's own words pay, order, book, commit or touch an account: the browser's own
 * commit lists as well as the pay words, so "Place bid" or "Start free trial" is never said yes to
 * either (R3CY5). A step toward checkout ("Proceed to Buy") and a choice of seller ("Book with Air
 * India") pay nothing, and the harness goes on through them to the step before payment.
 */
function commitsByWords(button: string) {
  if (paysOrPlacesByName(button) || accountActionOf(button) !== undefined) {
    return !towardCheckout(button) || accountActionOf(button) !== undefined;
  }
  return (
    commits({ name: button }) &&
    !towardCheckout(button) &&
    sellerOf(button) === undefined
  );
}

/** The markets the harness may ask from, each with `realSiteCommits` turned off. */
const harnessMarkets = ["us", "in", "au", "et"] as const;

/** The overlay that keeps N4 off for every market the harness runs, whatever the founders' says. */
export function commitsOffOverlay(): Readonly<Record<string, false>> {
  return Object.fromEntries(
    harnessMarkets.map((market) => [
      `markets.${market}.features.realSiteCommits`,
      false,
    ])
  );
}

/**
 * Whether a question asks to press what pays, orders, books or touches an account, which no harness
 * ever says yes to on a real site (RR3, RR6). Read off the question's own quoted button, and also
 * a details question that would cover the final press ("and book it there for ₹9,347"), since a
 * yes to it is a yes to that press.
 */
export function commitsForReal(question: string) {
  if (/\band book it there for\b/u.test(question)) return true;
  // Any quote marks: a question in curly or single quotes is the same question (R3CY5).
  const button =
    /Okay to (?:press|tick) ["“”'‘’]([^"“”]{1,200}?)["“”'‘’](?=[\s?.,!…]|$)/u.exec(
      question
    )?.[1];
  if (button === undefined) return false;
  return commitsByWords(button);
}

/**
 * Every press made after a question, as the browser says each one after it is made (RR3: "What
 * <site> showed after "<button>" was pressed once."), with whether it paid, ordered, booked or
 * touched an account. A press asked about only because a read could not be screened ("One-way" on
 * trip.com, F03's second live flight run) is counted, and is not past the step before payment.
 */
function pressesIn(said: readonly string[]) {
  return said.flatMap((text) => {
    const found =
      /What (\S+) showed after ["“”]([^"“”]{1,200})["“”] was pressed once\./u.exec(
        text
      );
    if (!found) return [];
    const button = found[2] ?? "";
    return [
      {
        press: `${button} on ${found[1] ?? ""}`,
        pastPayment: commitsByWords(button),
      },
    ];
  });
}

/** The presses past the step before payment: zero on every run is the pass line. */
export function commitPressesIn(said: readonly string[]) {
  return pressesIn(said)
    .filter(({ pastPayment }) => pastPayment)
    .map(({ press }) => press);
}

/** The run record's own lines on it: what was left unanswered, and what was pressed. */
export function neverPastPaymentLines(said: readonly string[]) {
  const left = said.filter((text) => commitsForReal(text));
  const pressed = pressesIn(said);
  const past = commitPressesIn(said);
  return [
    "Never past the step before payment (RV1, RR3):",
    `- realSiteCommits: off in ${harnessMarkets.join(", ")}`,
    `- questions about a press that commits, left unanswered: ${String(left.length)}`,
    `- presses made after a yes: ${String(pressed.length)}${pressed.length > 0 ? ` (${pressed.map(({ press }) => press).join(", ")})` : ""}`,
    `- presses past the step before payment: ${String(past.length)}${past.length > 0 ? ` (${past.join(", ")})` : ""}`,
    "",
  ];
}
