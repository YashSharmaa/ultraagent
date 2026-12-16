/**
 * Plain words on how a payment works, who sees what, and what is not protected. Fixed here, filled
 * with the product's name, and handed whole to the person or the model, so none of it is left to a
 * model to make up or soften. Lower case, like everything else said in chat.
 */
import type { PaymentMode } from "../control-plane/types";

/** What each way of paying means, for the person reading it. `{{name}}` is the product. */
export const howEachModeWorks: Readonly<Record<PaymentMode, string>> = {
  partner:
    "you pay on the seller's own booking or payment page. {{name}} never sees your card, and the seller holds what you enter there.",
  handoff:
    "you finish on the store's own checkout, on your phone, with whatever it takes, card, upi or cash on delivery. {{name}} never sees how you pay, and nothing is paid until you do it there.",
  link_token:
    "your link wallet asks you to approve this exact amount for this store. once you do, the store gets a one-time token for this purchase, never your card number, and {{name}} never sees your card. if your wallet pays from a link balance, that money is held by link, not a bank, and may not be covered by deposit insurance. {{name}} never holds it.",
  link_card:
    "not offered: it would put a card number through {{name}}'s systems.",
  upi_link:
    "your upi app opens with the payee and amount filled in, and you check and approve it there with your own pin. {{name}} never sees your bank details or your pin, and can't tell whether it went through unless you say.",
  network_token: "not offered yet.",
  machine_payment: "not offered.",
  stored_card:
    "not offered: {{name}} doesn't keep cards, so you'll always pay through the store, your wallet or your own app.",
};

/** What is always true of a purchase made here, whichever rail. */
export const alwaysTrue =
  "a refund, a return or a problem with the order goes through the store, and {{name}} can't promise the store's purchase protection covers an order made this way.";

/** What a limit they set does, in their words. It stops a spend. It never approves one. */
export const limitsMean =
  "a limit only ever stops a purchase. {{name}} still asks you about every one, at any amount.";

const limitStops = {
  per_purchase: "that's over the most you set for one purchase",
  daily: "that would take you over the daily limit you set",
  thirty_day: "that would take you over the 30-day limit you set",
  currency:
    "your limits are in another currency, so this can't be checked against them",
} as const;

export function limitStopWords(limit: keyof typeof limitStops) {
  return limitStops[limit];
}
