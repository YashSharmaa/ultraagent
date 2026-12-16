/**
 * The money desk's fixed words, which a founder can read and edit (decision MO1). Every figure,
 * name and day in them is filled by code from the rows; a model writes none of it.
 */
export const moneyCopy = {
  card: {
    weekTitle: "Your money, week of {{day}}",
    nowTitle: "Your money so far this week, since {{day}}",
    out: "Out: {{total}}",
    in: "In: {{total}}",
    due: "Due in the next 7 days: {{total}}",
    overdue: "Overdue: {{total}}",
    flagged: "Flagged",
    invoices: "Your invoices",
    subscriptions: "Subscriptions: {{total}} a month",
    // Each subscription under it, with where it was read (XJ3).
    subscriptionRow: "{{title}} {{amount}} a month{{from}}",
    nothing:
      "Nothing on your money card yet. Forward me a bank alert or a bill, or send a statement, and it goes here.",
    and: " and ",
    // A row: its number, then what it is.
    spentRow: "{{n}}. {{title}} {{amount}}, {{day}}{{from}}",
    receivedRow: "{{n}}. {{title}} {{amount}}, {{day}}{{from}}",
    billRow: "{{n}}. {{title}} {{amount}}, due {{day}}{{from}}",
    payeeRow: "{{n}}. {{title}} {{amount}}, on {{day}} (every month){{paid}}",
    renewRow: "{{n}}. {{title}} {{amount}} renews about {{day}}{{from}}",
    priceUp:
      "{{n}}. {{title}} goes up from {{was}} to {{to}} a month{{when}} (+{{diff}}){{from}}",
    priceDown:
      "{{n}}. {{title}} goes down from {{was}} to {{to}} a month{{when}}{{from}}",
    invoiceOverdue:
      "{{n}}. {{client}} {{amount}} ({{number}}) was due {{day}}, {{days}} overdue",
    invoiceDue: "{{n}}. {{client}} {{amount}} ({{number}}) due {{day}}",
    fromForward: " (from your forward)",
    fromPhoto: " (from your photo)",
    fromStatement: " ({{file}}, {{where}})",
    fromWords: "",
    paidTick: " ✓ paid",
    ticked: " ✓",
    hint: 'Tap a button, or tell me by number: "2 is paid", "1 isn\'t mine".',
  },
  buttons: {
    pay: "Pay {{n}}",
    paid: "Paid {{n}}",
    notMine: "Not mine {{n}}",
    cancel: "Cancel {{n}}",
    chase: "Chase {{n}}",
    send: "Send",
    later: "Later",
    stop: "Stop",
  },
  kept: {
    spent: "Kept for your money card: {{title}} {{amount}}, {{day}}.",
    received:
      "Kept for your money card: {{title}} paid you {{amount}}, {{day}}.",
    bill: "Kept for your money card: {{title}} {{amount}}, due {{day}}.",
    billNoDay:
      "Kept for your money card: {{title}} {{amount}}, no due day written on it.",
    priceChange:
      "Kept and flagged: {{title}} goes from {{from}} to {{to}}{{when}}.",
    already: "That one's on your money card already.",
    upi: "From the forward: UPI ID {{upi}}, check it against the bill before you pay.",
    undo: "Not this one",
    undone: "Taken off your money card.",
  },
  payee: {
    reminder: "It's the {{ordinal}}: {{title}} {{amount}} is due today.",
    noUpi:
      "I don't have {{title}}'s UPI ID, so pay them the usual way and tap Paid.",
    paidSaid: "Marked {{title}} {{amount}} paid for {{month}}.",
  },
  invoice: {
    made: "{{title}} {{number}} for {{client}}: {{total}}.",
    taxLine: "{{taxes}} on {{subtotal}}.",
    assumed: "I took {{assumption}}; tell me if not and I'll redo it.",
    missing: "It has no {{missing}}: send it and I'll add it.",
    qr: "It carries a UPI QR code for {{total}} to {{upi}}.",
    noQr: "Add your UPI ID and it will carry a QR code they can scan to pay.",
    readBack: "Every figure was read back from the PDF itself.",
    paid: "Marked {{number}} paid. That's {{total}} in.",
  },
  chaser: {
    head: "{{client}} hasn't paid {{number}} ({{total}}), due {{day}}.",
    ready: "Here's a reminder, ready to go to {{to}}:",
    // The invoice's own PDF goes with it, named here, so the yes is to the file too (F93, CWK8).
    readyAttached:
      "Here's a reminder, ready to go to {{to}} with {{file}} attached:",
    fileGone:
      "I couldn't attach {{file}} just now, so nothing went to {{to}}. Try [Send] again in a minute.",
    readyNoMail:
      "Here's a reminder you can send them yourself (I don't have their email):",
    words:
      "Hi {{client}},\n\nA quick reminder that invoice {{number}} for {{total}}, sent on {{issued}}, was due on {{due}}.{{upi}} If it's already on its way, please ignore this.\n\nThanks,\n{{seller}}",
    upiWords: " You can pay by UPI to {{upi}}.",
    sent: "Sent to {{to}}.",
    // A [Send] whose answer was lost (ONP10): it may have gone, and only their own tap sends again.
    sendUnknown:
      "I couldn't tell whether it went to {{to}}, so it may have. Check your sent mail first: I won't send it again unless you tap Send.",
    later: "I'll bring it back in a week.",
  },
  subscription: {
    cancelAsk:
      "Okay to cancel your {{title}} subscription ({{amount}} a month) on {{site}}? I'll do it in the browser and ask again before the last press.",
    cancelStarted:
      "On it: cancelling {{title}} on {{site}}. I'll ask before the press that cancels it.",
    cancelled: "{{title}} is cancelled, on {{site}}'s own page.",
    cancelNotOn:
      "I can't cancel subscriptions on sites here yet, so cancel {{title}} in its own app or site.",
    fromStatement: 'Found in {{file}}, {{where}}: "{{line}}".',
  },
  protect: {
    set: "I'll watch {{item}} until {{until}}, inside its return window, and tell you if it drops below {{paid}}.",
    dropped:
      "It dropped {{diff}} inside your return window: {{item}} is {{now}} on {{site}}, and you paid {{paid}}. You can return it until {{until}}.",
    claim:
      "To claim: ask {{site}} to refund the {{diff}} difference (many do inside the window), or return it and buy it again at {{now}}.",
  },
} as const;

export type MoneyCopy = typeof moneyCopy;

/** Fills `{{name}}` from the values; a name with no value stays as written. */
export function fill(text: string, values: Readonly<Record<string, string>>) {
  return text.replaceAll(
    /\{\{(\w+)\}\}/gu,
    (whole, name: string) => values[name] ?? whole
  );
}

/** "1st", "2nd", "23rd", "31st". */
export function ordinal(day: number) {
  const tens = day % 100;
  if (tens >= 11 && tens <= 13) return `${String(day)}th`;
  const suffix = ["th", "st", "nd", "rd"][day % 10] ?? "th";
  return `${String(day)}${day % 10 > 3 ? "th" : suffix}`;
}
