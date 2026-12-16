/**
 * What a tool does, for the provenance layer (decision PV6): whether it sends, books, pays or
 * shares, or only writes to their own things, or reads. A tool can be several (`book_travel`
 * books and pays). A tool not named here that is not a read is a `write`, which this layer only
 * observes, because K1 already judges those. Tools the round-two builders are adding are named
 * by prefix, so they are judged the day they land.
 */
import type { EffectClass } from "../control-plane/types";

export type Act = "send" | "book" | "pay" | "share" | "write" | "read";

/** The acts this layer holds back on. `write` and `read` are observed only. */
export const consequentialActs: ReadonlySet<Act> = new Set([
  "send",
  "book",
  "pay",
  "share",
]);

const named: ReadonlyMap<string, readonly Act[]> = new Map(
  Object.entries({
    // Sends: words that reach someone else.
    "gmail-send": ["send"],
    "outlook-send": ["send"],
    "agent-email-send": ["send"],
    "mail-send-drafts": ["send"],
    "slack-post": ["send"],
    // A Teams chat or channel post reaches its members as a Slack post does (BZ2).
    "teams-post": ["send"],
    // A change in one of their other apps through the catalogue (the apps round, CMCMPTOOLS3): what
    // an action does there cannot be told from its name, and any of its arguments may name who it
    // reaches, so it is held as a send and a share. Paying stays out: an app whose changes could
    // move money has them off (`appCatalogue.writesOff`).
    "app-do": ["send", "share"],
    "on-behalf-reply": ["send"],
    "linkedin-post": ["send"],
    "github-comment": ["send"],
    "linear-comment": ["send"],
    "linear-create": ["send"],
    // Whoever follows the issue is told, as a comment's readers are (F07, CWK4). A Notion row is
    // a write to their own workspace's database, left to K1 as `notion-append` is.
    "linear-update": ["send"],
    "github-create-issue": ["send"],
    "eta-send": ["send", "share"],
    ask_group: ["send"],
    remind_group: ["send"],
    "care-reminder-set": ["send"],
    // People messaging (PX3, PX4): a person's words, and a file on that same message or a thing
    // of theirs, to someone they're connected to.
    "people-say": ["send", "share"],
    "people-send": ["send", "share"],
    // Books: a time, a place or a seat, made, moved or cancelled.
    "calendar-create-event": ["book", "share"],
    "calendar-update-event": ["book", "share"],
    "calendar-delete-event": ["book"],
    "outlook-calendar-create-event": ["book", "share"],
    "outlook-calendar-update-event": ["book", "share"],
    "outlook-calendar-delete-event": ["book"],
    "circle-propose-time": ["book", "send"],
    book_travel: ["book", "pay"],
    group_cancel: ["book"],
    "subscription-cancel": ["book"],
    // The field round's desks (A2B9): a move or a cancel that can carry a fee or a deposit pays too.
    cancel_tickets: ["book"],
    change_appointment: ["book", "pay"],
    cancel_appointment: ["book", "pay"],
    manage_table: ["book", "pay"],
    manage_trip: ["book", "pay"],
    // Pays: money moves, or what money goes to is set.
    confirm_commitment: ["book", "pay"],
    buy: ["pay"],
    finish_purchase: ["pay"],
    pay_by_upi: ["pay"],
    bill_pay_buttons: ["pay"],
    fill_from_link: ["pay"],
    set_pay_details: ["pay"],
    "invoice-make": ["pay", "share"],
    split_bill: ["pay", "send"],
    buy_tickets: ["pay"],
    order_place: ["pay"],
    order_cancel: ["pay"],
    confirm_payment_mandate: ["pay"],
    refund_payment: ["pay"],
    // What a seller or a store is told on their behalf (A2B9).
    order_issue: ["send"],
    after_sale_cancel: ["send"],
    after_sale_return: ["send"],
    // Shares: something of theirs handed to someone else.
    share_page: ["share"],
    "trips-share": ["share"],
    share_details: ["share"],
    share_live_view: ["share"],
    upload_file: ["share"],
    fill_from_vault: ["share"],
    fill_code_from_vault: ["share"],
  } satisfies Record<string, readonly Act[]>)
);

/** Prefixes for whole families, including the ones being built this round. */
const prefixes: readonly (readonly [string, readonly Act[]])[] = [
  ["reservations-", ["book"]],
  ["reservation-", ["book"]],
  ["booking-", ["book"]],
  ["bookings-", ["book"]],
  ["book_", ["book"]],
  ["payments-", ["pay"]],
  ["payment-", ["pay"]],
  ["pay_", ["pay"]],
  ["checkout-", ["pay"]],
  ["refund-", ["pay"]],
  ["call-", ["send"]],
  ["calls-", ["send"]],
  ["phone-", ["send"]],
  ["sms-", ["send"]],
  ["whatsapp-send", ["send"]],
  ["voice-call", ["send"]],
  ["share-", ["share"]],
  ["share_", ["share"]],
];

/**
 * Fields a tool sends that its row in the tools table does not list as a slot, traced here as
 * free words for who may read them (PV7): a mail's subject and body, an event's description.
 */
const carriedFields: ReadonlyMap<string, readonly string[]> = new Map(
  Object.entries({
    "gmail-send": ["subject", "body", "html"],
    "outlook-send": ["subject", "body", "html"],
    "mail-draft-reply": ["body"],
    "calendar-create-event": ["title", "summary", "description", "location"],
    "calendar-update-event": ["title", "summary", "description", "location"],
    "outlook-calendar-create-event": [
      "title",
      "summary",
      "description",
      "location",
    ],
    "outlook-calendar-update-event": [
      "title",
      "summary",
      "description",
      "location",
    ],
    "eta-send": ["place"],
    "people-say": ["words"],
    "people-send": ["words"],
    "trips-share": ["note"],
  } satisfies Record<string, readonly string[]>)
);

export function carriedFieldsOf(tool: string) {
  return carriedFields.get(tool) ?? [];
}

export function actsOf(tool: string, effect: EffectClass | undefined) {
  const exact = named.get(tool);
  if (exact) return exact;
  const byPrefix = prefixes.find(([prefix]) => tool.startsWith(prefix));
  if (byPrefix) return byPrefix[1];
  return effect === "read" ? (["read"] as const) : (["write"] as const);
}

/**
 * Words that ask for each act, in English, romanised Hindi and Hindi. These only ever prove
 * intent (PV8): a match shows they asked for this kind of act in their own words this turn, and
 * no match asks them. They never clear a value, and nothing is let through for lacking one.
 *
 * A hold is a booking kept for them (a fare held till a date), so "hold" asks for one only in
 * front of what it holds: "hold the direct one", "hold it", "hold seats", "hold karo", "rakh lo".
 * "Hold on" and "hold off" ask them to wait, and "on hold" and "holdings" ask for nothing, so no
 * other form of the word counts (SXR3I-30).
 */
const askedFor: Readonly<Record<"send" | "book" | "pay" | "share", RegExp>> = {
  send: /\b(?:send|sent|mail|email|e-mail|reply|respond|answer|forward|message|text|tell|let\s+\w+\s+know|post|tweet|comment|invite|ping|call|ring|dm|write\s+(?:to|back)|bhej\w*|bata\w*|bol\s*do|likh\w*|jawab)\b|भेज|बता|जवाब|लिख/iu,
  book: /\b(?:set\s+(?:up|a|an)\b|(?:call|meeting|catch\s*up)\s+with|book\w*|reserve\w*|reservation|table\s+for|schedule|set\s+up|arrange|put\s+(?:it|that)?\s*(?:in|on)|add\s+(?:it|that|this|an?\s+event)|calendar|invite|move|reschedule|change|cancel\w*|push|shift|appointment|meeting|slot|seat|ticket|hold\s+(?:it|that|this|these|those|the|one|both|them|my|a|an|seats)|hold\s+karo|karwa\w*|kar\s*do|rakh\s*do|rakh\s*lo|radd|hata\w*)\b|बुक|रद्द|बदल/iu,
  pay: /\b(?:\d[\d,]*\s*(?:₹|rs\.?|rupees?|rupaye|k)?\s*(?:bhej\w*|de\s*do|transfer)|send\s+(?:\w+\s+)?(?:₹|rs\.?\s?|\$|inr\s?)?\d[\d,]*|pay|paid|buy|purchase|order|checkout|check\s+out|settle|transfer|send\s+(?:money|₹|\$|rs)|split|refund|invoice|bill|top\s*up|recharge|upi|de\s*do|bhar\s*do|chuka\w*|khareed\w*|le\s*lo)\b|भुगतान|पैसे|खरीद/iu,
  share:
    /\b(?:share|send|give|show|forward|upload|attach|fill|send\s+(?:them|him|her)|let\s+\w+\s+(?:see|know)|my\s+location|eta|dikha\w*|bhej\w*|de\s*do)\b|भेज|दिखा/iu,
};

export type Intent = "person" | "yes" | "standing" | "unproven";

/** Whether their own words this turn ask for every consequential act this tool does. */
export function intentFromWords(
  acts: readonly Act[],
  ownThisTurn: string
): Intent {
  const needed = acts.filter((act): act is "send" | "book" | "pay" | "share" =>
    consequentialActs.has(act)
  );
  if (needed.length === 0) return "person";
  // A tool that does two things (books and pays) needs their word for one of them: a booking
  // that costs money is what "book it" means.
  return needed.some((act) => askedFor[act].test(ownThisTurn))
    ? "person"
    : "unproven";
}
