/**
 * Every line a person reads about a travel booking through a partner: the rules before a yes, the
 * question itself, the receipt after, and the reminders. No model writes these; they are built
 * from the partner's own record. Sentence case, warm and short, in the bot's voice (decision TV2-6).
 * Kept here, not in `copy`, until the integrator moves them.
 */
const travelWords = {
  cancelFreeUntil: "Free to cancel until {{when}}",
  cancelFreeThen: ", then it costs {{fee}}",
  cancelForFee: "Cancelling costs {{fee}}",
  cancelAllowedFeeUnknown:
    "It can be cancelled, but {{supplier}} hasn't said for how much",
  cancelNever: "Non-refundable: cancelling gets nothing back",
  cancelUnknown:
    "{{supplier}} hasn't said whether it can be cancelled, so treat it as non-refundable",
  changeForFee: "Changes cost {{fee}}, plus any difference in price",
  changeAllowedFeeUnknown:
    "Changes are allowed, plus any difference in price ({{supplier}} hasn't said the fee)",
  changeNever: "No changes allowed",
  changeUnknown:
    "{{supplier}} hasn't said whether it can be changed, so treat it as unchangeable",
  changeUntil: " until {{when}}",
  payNow: "Paid now",
  payHold: "Held unpaid until {{when}}, and it lapses after that",
  payAtProperty: "You pay at the hotel, and nothing is charged here",
  partnerWords: 'Their fare rules say: "{{words}}"',
  testMode: "This is a test booking: nothing real is booked or paid.",

  askBook: "Book {{title}} with {{supplier}} for {{total}}{{fees}}?",
  askHold:
    "Hold {{title}} with {{supplier}} at {{total}}{{fees}}? Nothing is paid yet.",
  askFees: ", including {{fees}}",
  askPayHold: "Pay {{total}} now to keep {{title}} ({{reference}})?",
  askChange: "Move {{title}} ({{reference}}) to {{dates}}?",
  changePenalty: "The change fee is {{fee}}",
  changeMore: "you pay {{amount}} more",
  changeLess: "you get {{amount}} back",
  changeSame: "the price stays the same",
  changeNewTotal: "New total {{total}}",
  askCancel: "Cancel {{title}} ({{reference}})?",
  cancelRefund: "You get {{refund}} back{{to}}",
  cancelRefundTo: ", to {{to}}",
  cancelNothingBack: "You get nothing back",
  cancelRefundUnknown:
    "{{supplier}} hasn't said what comes back, so expect nothing",
  cancelNothingPaid: "Nothing has been paid yet",
  cancelFee: "Cancelling now costs {{fee}}",
  yesUntil: "This offer holds until {{when}}.",

  receiptHeld:
    "Held: {{title}}, {{when}}. Reference {{reference}}. {{total}}, unpaid until {{payBy}}.",
  receiptBooked:
    "Booked: {{title}}, {{when}}. Reference {{reference}}. {{total}}.",
  receiptPaid:
    "Paid and booked: {{title}}, {{when}}. Reference {{reference}}. {{total}}.",
  receiptChanged:
    "Changed: {{title}}, now {{when}}. Reference {{reference}}. New total {{total}}.",
  receiptCancelled: "Cancelled: {{title}} ({{reference}}). {{refund}}.",
  receiptUnclear:
    "I sent the booking for {{title}} but couldn't confirm it went through, so it may have. Check {{supplier}}'s own page or your email before booking it anywhere else.",
  receiptPayUnclear:
    "I sent the payment for {{title}} but couldn't confirm it went through, so it may have. Check {{supplier}}'s own page or your email before paying it anywhere else.",
  receiptChangeUnclear:
    "I sent the change to {{title}} but couldn't confirm it went through, so it may have. Check {{supplier}}'s own page or your email before changing it anywhere else.",
  receiptCancelUnclear:
    "I sent the cancellation of {{title}} but couldn't confirm it went through, so it may have. Check {{supplier}}'s own page or your email before booking anything in its place.",
  receiptCancelledRead:
    "Cancelled: {{title}} ({{reference}}), as {{supplier}}'s own record says.",
  receiptRules: "{{rules}}.",
  receiptSupplier: "With {{supplier}}.",

  remindHold:
    "Your hold on {{title}} ({{reference}}) lapses at {{when}}. Want me to pay for it now?",
  remindFreeCancel:
    "Free cancellation for {{title}} ({{reference}}) ends at {{when}}. Still going?",
  remindTrip: "{{title}} is tomorrow, {{when}}. Reference {{reference}}.",
} as const;

export type TravelWord = keyof typeof travelWords;

export function wordsFor(
  key: TravelWord,
  values: Readonly<Record<string, string>> = {}
) {
  return travelWords[key].replaceAll(/\{\{(\w+)\}\}/gu, (whole, name: string) =>
    Object.hasOwn(values, name) ? (values[name] ?? "") : whole
  );
}
