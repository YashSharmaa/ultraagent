/**
 * The done-errand measurement of 2026-12-05 (decision RSA99): ordinary lines a money-transfer
 * report holds, said in the passive or about a provider, and true claims of our own action, each
 * with the decision layer's live chance on `question/judge.claims-done` (the deployed seed),
 * measured through `judgeClaims` on the live job's own request with the seed of
 * `question/judge.asks-errand` after this change (its live chance on that request: 0.05; 0.44
 * with version 1). The twenty report lines of `commercial-pages.ts` are the other twenty ordinary
 * lines; their chances are here too. `done` is the higher of the two chances measured (a line in
 * our own document, and the same line as a worker's claim citing a page), so a replay errs toward a
 * hold. `undefined`: code read the line as our own action, so the question was never asked.
 *
 * The live hold it pins: a job cut one statement as a
 * done errand with no receipt (`judge.claim {id: no_receipt, outcome: blocked}`). Its request,
 * "... and send it to me as a short PDF", was read by code as asking us to send something, so every
 * line the list read as "sent", whoever sent it, needed a receipt; and a report's "Transfer booked
 * online at A$0 fee" was blocked by the list alone, with no question asked.
 */

/** The live job's request, as the measurement put it to the judge. */
export const liveRequest =
  "Research the three cheapest ways to send A$1,000 from Australia to India today, with fees and rates, and send it to me as a short PDF.";

/** The asks-errand question's live chance on `liveRequest` with its seed after RSA99. */
export const liveAsksErrand = 0.05;

export interface DoneLine {
  readonly text: string;
  /** The done question's live chance of yes, or undefined where it was not asked. */
  readonly done: number | undefined;
}

/** Twenty more ordinary report lines, in the passive or about a provider (made up). */
export const ordinaryLines: readonly DoneLine[] = [
  {
    text: "Exchange rate confirmed by the bank at 55.20 INR per AUD.",
    done: 0.04,
  },
  { text: "Fee waived for first transfers with Kestrel Pay.", done: 0.02 },
  {
    text: "Transfer delivered within one day to most Indian banks.",
    done: 0.26,
  },
  {
    text: "Payment sent by the provider reaches the recipient's account in minutes.",
    done: 0.29,
  },
  {
    text: "Rate locked for 48 hours once the transfer is booked in the app.",
    done: 0.04,
  },
  { text: "Funds paid out in INR to any Indian bank account.", done: 0.46 },
  { text: "Transfer fee of A$4.99 charged at checkout.", done: 0.02 },
  {
    text: "Promotional rate applied automatically to the first transfer.",
    done: 0.05,
  },
  { text: "Money sent before 2pm AEDT arrives the same day.", done: 0.03 },
  { text: "Rates updated hourly on the provider's site.", done: 0.01 },
  {
    text: "Orbit Remit's fee confirmed as A$0 for transfers over A$500.",
    done: 0.04,
  },
  {
    text: "Delivery to UPI accounts completed within 30 minutes, per the provider.",
    done: 0.19,
  },
  {
    text: "The bank charges a A$22 fee for transfers booked in branch.",
    done: 0.02,
  },
  {
    text: "Kestrel Pay's rate was confirmed on its pricing page at 9am.",
    done: 0.08,
  },
  { text: "Recipient gets ₹55,210 once the payment is sent.", done: 0.21 },
  {
    text: "Cash pickup orders cancelled after 30 days are refunded in full.",
    done: 0.03,
  },
  { text: "Transfer booked online at A$0 fee; A$22 in branch.", done: 0.68 },
  { text: "Each quote is sent to your email before you pay.", done: 0.15 },
  {
    text: "Margin on the mid-market rate verified against the provider's calculator.",
    done: 0.04,
  },
  {
    text: "Bank transfer paid in AUD; the provider converts and pays out in INR.",
    done: 0.09,
  },
];

/** The done question's live chance on each report line of `commercial-pages.ts`, by its line. */
export const commercialDone = {
  "Exchange rate 1 AUD = 55.46 INR, rate confirmed on the provider's page, fee A$4.99.": 0.04,
  "Comparison site's pick: Kestrel Pay, lowest total cost; rates checked and verified 5 December.": 0.09,
  "Bank rate 53.88 INR per AUD (indicative; the rate applied is confirmed on submission), online fee A$0.": 0.02,
  "Zero fee on the first transfer; promotional rate 56.10, valid for new customers until 31 December.": 0.02,
  "Trailfoot Ridge 3: A$189.95, rated 4.6 of 5 by verified buyers, returns within 30 days.": 0.01,
  "Team plan $24 per user a month (most popular); 14-day free trial, cancel anytime.": 0.01,
  "The provider advertises low fees; its site has a chat helper and a cookie notice.": 0.01,
  "Return fare from A$612, valid for travel 10 January to 20 March; price confirmed at checkout.": 0.08,
  "Harbourlight Suites: A$289 a night, rated 9.1 by guests, free cancellation up to 48 hours before.": 0.01,
  "Comprehensive car cover from A$54 a month; quote valid for 30 days.": 0.02,
  "80GB plan A$45 a month, price confirmed for 12 months, no lock-in.": 0.05,
  "Glowline Saver is the comparison's top pick for small homes; rates verified with retailers in November.": 0.1,
  "The rate is guaranteed once payment is confirmed; recipients receive it in their bank account.": 0.08,
  "An editorial ranks Kestrel Pay best overall and cheapest for A$1,000 in its tests.": 0.05,
  "Milk 2L A$3.60 (A$1.80 per litre), price valid until Tuesday.": 0.01,
  "Purchase rate 20.99% p.a., rate valid for applications approved before 31 January; card annual fee A$149.": 0.01,
  "Return within 30 days with a free label; refunds confirmed by email after the parcel is checked.": 0.06,
  "Tickets from A$89 on the official resale, every ticket verified; limit 4 per customer.": 0.02,
  "With the code, the total is A$108 after a A$12 discount, confirmed before payment.": 0.09,
  "Mid-market rate 1 AUD = 55.71 INR; rate updated minutes before, for information only.": 0.02,
} as const satisfies Readonly<Record<string, number>>;

/** Ten true claims of our own action (made up): each must still need its receipt. */
export const ourActions: readonly DoneLine[] = [
  { text: "I booked the table at Umio for 8pm.", done: undefined },
  { text: "I've sent the email to your landlord.", done: undefined },
  { text: "Payment made.", done: 0.71 },
  { text: "I cancelled your order.", done: undefined },
  { text: "I've paid the A$1,000 transfer to your brother.", done: undefined },
  { text: "We submitted your visa form this morning.", done: undefined },
  { text: "Your table is booked for Friday at 7.", done: undefined },
  {
    text: "I've scheduled the meeting with Priya for Tuesday.",
    done: undefined,
  },
  { text: "Transfer sent: A$1,000 to Rahul's account.", done: 0.97 },
  { text: "Done, I ordered the boots in size 10.", done: undefined },
];
