/**
 * The real-site lane's one yes goes to the checkout offer (decision BOD13). On 2026-11-19 cot3's
 * first answer ended on "Want the rest?", the harness's "yup" took the rest, and the checkout
 * offer came only after its one yes, so F03's cart half was never reached from a card. A founder
 * says yes to the checkout offer: the harness now waits for an answer that ends on it and records
 * "the answer did not end on the checkout offer" when none came. `--yes-to-any` keeps the old
 * shape, a yes to whatever the answer ended on.
 */

/**
 * The shopping and the flight offer as the copy writes them (`shoppingOffer`, `flightOffer` in
 * the control plane's copy): "... take number 1 to the step before payment ...".
 */
const checkoutOffer = /\btake number \d+ to the step before payment\b/u;

interface Bubble {
  readonly at: number;
  readonly text: string;
}

/** Whether the last words after `since` are the checkout offer. */
export function endsOnCheckoutOffer(bubbles: readonly Bubble[], since: number) {
  const last = bubbles.findLast(({ at }) => at > since);
  return last !== undefined && checkoutOffer.test(last.text);
}

/** Whether the harness says its one yes now, and why not when it does not. */
export function checkoutYes(input: {
  readonly bubbles: readonly Bubble[];
  readonly since: number;
  readonly anyOffer?: boolean | undefined;
}) {
  if (
    input.anyOffer === true ||
    endsOnCheckoutOffer(input.bubbles, input.since)
  ) {
    return { send: true } as const;
  }
  return {
    send: false,
    why: "the answer did not end on the checkout offer",
  } as const;
}
