/**
 * The answer golden's chat turn replies (plan A, R2): each case one turn's reply, from the model's
 * words to what the channel adapters send, through outbound's real `deliverText` (the style guard
 * `asItMayBeSaid`, the chat check, `decideReplyDelivery` and one reply's cut, the offers, then
 * `sendOwed`), driven directly with the turn as the webhook would have opened it. Eve's runtime is
 * not in the path: it hands `deliverText` a turn's attributes and the model's words, and these are
 * those. Made-up people, places and words only.
 */
import type { Script } from "./cases";

export interface ChatCase {
  readonly name: string;
  readonly decisions: readonly string[];
  readonly channel: "telegram" | "imessage";
  /** Their message, which the turn answers. */
  readonly asked: string;
  /** What the model wrote, as eve hands it over. */
  readonly reply: string;
  /** The turn's route as triage read it: plain chat, or a turn that may run tools. */
  readonly route: "chat" | "tools";
  /** Tools the turn ran, by name, as eve lists them. */
  readonly actions?: readonly string[];
  /**
   * A document a tool made and sent as this turn's answer before the words (MG4), as make_document
   * sends one: kept, then sent with its caption, to their store first where one is connected.
   */
  readonly file?: {
    readonly title: string;
    readonly name: string;
    readonly mediaType: string;
    readonly caption: string;
    readonly text: string;
  };
  readonly script: Script;
}

/** A clear no, and a clear yes, as the decision layer answers a reading. */
const no = { value: false, probability: 0.04 } as const;
const yes = { value: true, probability: 0.95 } as const;

/** A long reply about trail conditions: more than one reply's shape holds. */
const trailReply = [
  "The coast track from Gull Point to Saltmarsh Bay is open again after the November washout, but the boardwalk over the reed beds is still closed, so the rangers send walkers up the inland detour past the old school.",
  "That adds about forty minutes and a steady climb of 120 metres, with no water between the car park and the lookout, so carry two litres each.",
  "The ferry back from Saltmarsh Bay runs every ninety minutes on weekends, the last one at 4:40pm, and it does not take bikes.",
  "If the wind is above 30 km/h the headland section gets closed at short notice; the ranger station posts it on the board by the toilets by 8am.",
].join(" ");

export const chatCases: readonly ChatCase[] = [
  {
    name: "chat-short-reply",
    decisions: ["FRS1", "ONR5"],
    channel: "telegram",
    asked: "what time does the pharmacy on Wren Street close on saturdays",
    reply: "It closes at 5pm on Saturdays, and opens again at 9am on Sunday.",
    route: "tools",
    actions: ["web_search"],
    script: {},
  },
  {
    name: "chat-short-reply-imessage",
    decisions: ["FRS1", "ONR5"],
    channel: "imessage",
    asked: "what time does the pharmacy on Wren Street close on saturdays",
    reply: "It closes at 5pm on Saturdays, and opens again at 9am on Sunday.",
    route: "tools",
    actions: ["web_search"],
    script: {},
  },
  {
    name: "chat-reply-cut",
    decisions: ["FRS1", "W11", "QA4", "ONR4"],
    channel: "telegram",
    asked: "is the gull point coast track open this weekend",
    reply: trailReply,
    route: "tools",
    actions: ["web_search"],
    script: { decide: { "question/asked-rest.cut-part": no } },
  },
  {
    name: "chat-style-guard",
    decisions: ["EQ10", "OS-3"],
    channel: "telegram",
    asked: "can you remind me what the parking code at the depot is",
    reply:
      "The depot's parking code is 4471 — it changes on the first of each month, so check the gate notice after Monday.",
    route: "tools",
    actions: ["memory_search"],
    script: {},
  },
  {
    name: "chat-file-carrier",
    decisions: ["MG4", "MW1", "ONR7"],
    channel: "telegram",
    asked: "make me a packing list for the gull island trip as a document",
    reply:
      "Here's your Gull Island packing list, sorted by day so you can tick things off as you pack.",
    route: "tools",
    actions: ["make_document"],
    file: {
      title: "Gull Island packing list",
      name: "gull-island-packing-list.csv",
      mediaType: "text/csv",
      caption: "Gull Island packing list: 18 things, sorted by day.",
      text: "day,item\nFriday,rain jacket\nFriday,two litres of water\nSaturday,ferry tickets\n",
    },
    // The file already says what the words say: the decision layer reads that they add nothing.
    script: { decide: { "question/own-message.adds": no } },
  },
  {
    name: "chat-held-reply",
    decisions: ["X6", "F66", "KA5"],
    channel: "telegram",
    asked: "can you book us a table at Harbour Loft for 7 tonight",
    reply: "Done, I've booked a table for two at Harbour Loft at 7pm tonight.",
    route: "chat",
    // Plain chat, no tool ran: the reply claims a booking nothing made (X6).
    script: { decide: { "question/chat-check.claims": yes } },
  },
];
