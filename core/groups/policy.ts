/**
 * Group chats. The agent in a group works for one person, the one who added it, and answers only
 * them, only when they mention it or reply to it. Everyone else in the room is a third party:
 * what they write is untrusted, kept only as long as the market allows so the person can ask
 * about it, never answered, and never remembered about them. Replies there are read by the whole
 * room, so a group turn holds no tool that reads the person's own accounts or memory, and nothing
 * that sends, pays, books or deletes (decisions GR1 to GR6). The room taps, the owner talks (GR7):
 * a tap on our own poll or button is a vote or a claim, never a request or a model call
 * (`core/groups/keys.ts`). Pure.
 */
import { asSenderLabel, stripSmuggled } from "../safety/untrusted";

/** How long a stranger's words in a group stay, unless the market says less. */
const defaultGroupContextHours = 24;

/** The most a market may keep them. Past this it is a log of other people, not context. */
export const maxGroupContextHours = 72;

/** How many of the room's last lines a turn hears, and how long each can be. */
export const groupContextLines = 20;
const groupContextChars = 300;

/** How many lines a group keeps at all. The oldest go first. */
export const groupContextKept = 50;

/**
 * The tools a group turn may hold. Each one reads the public web or makes something new, and
 * none reads the person's mail, calendar, contacts, memory or saved logins, or reaches anyone.
 * Anything else stays in their direct chat, where only they read the answer. Since N17 (GR7, GR9)
 * the owner's own errands there too: a poll put to the room, a bill split with a card everyone
 * taps, a reminder posted there, and stopping any of them. Each says only what the owner asked,
 * in the room the owner asked it in, and a split's total is theirs, never the room's.
 */
export const groupTools: readonly string[] = [
  "web_search",
  "web_fetch",
  "show_photo",
  "time_at",
  "what_i_can_do",
  "make_page",
  "make_document",
  // The design skills' loader: it returns skill text only, so a file made in a group follows
  // them too (DSK1, FDX1).
  "eve__skill",
  "find_places",
  "find_table",
  "search_flights",
  "search_stays",
  "find_events",
  "ride_link",
  "group_poll",
  "split_bill",
  "remind_group",
  "group_cancel",
];

export function groupContextHours(
  market:
    | { readonly groups?: { readonly contextHours: number } | undefined }
    | undefined
) {
  const hours = market?.groups?.contextHours ?? defaultGroupContextHours;
  return Math.min(Math.max(hours, 0), maxGroupContextHours);
}

/** When a line written now stops being kept. */
export function contextExpiresAt(now: number, hours: number) {
  return now + hours * 60 * 60 * 1000;
}

/** The note a room's words sit in, inside a stored body. One line each, and never the person's. */
const linePrefix = "[in the group, ";
const linePattern = /^\[in the group, (?<name>[^\]]{0,80}) said: .*\]$/u;

/**
 * One line of what someone in the room said, ready for a turn. The name and the words are both
 * theirs, so both are labels: on one line, with no brackets or tags, so neither can close the
 * note or start a new line that reads as the person's own.
 */
export function groupContextLine(name: string | undefined, text: string) {
  const who = asSenderLabel(name ?? "", 40) || "someone";
  return `${linePrefix}${who} said: ${asSenderLabel(text, groupContextChars)}]`;
}

export function isGroupContextLine(line: string) {
  return linePattern.test(line);
}

/** Whether a stored body holds the room's words, which makes its turn an untrusted one. */
export function carriesGroupWords(body: string) {
  return body.split("\n").some(isGroupContextLine);
}

/** The person's words with the agent's name taken out, wherever they put it. */
export function withoutMention(text: string, mentionText: string | undefined) {
  if (!mentionText) return text.trim();
  const escaped = mentionText.replaceAll(
    /[.*+?^${}()|[\]\\]/gu,
    String.raw`\$&`
  );
  return text
    .replaceAll(new RegExp(`${escaped}[,:]?`, "giu"), " ")
    .replaceAll(/[ \t]{2,}/gu, " ")
    .trim();
}

/** The person asked the agent to go. Read with no model: it only ever means holding less. */
export function isLeaveRequest(words: string) {
  const plain = words
    .toLowerCase()
    .replaceAll(/[^\p{L}\s/]/gu, " ")
    .replaceAll(/\s+/gu, " ")
    .trim();
  return /^(?:\/leave|(?:please )?leave(?: (?:the|this) (?:group|chat))?(?: please)?|(?:please )?(?:get out|go away)(?: please)?)$/u.test(
    plain
  );
}

export type GroupRead =
  /** The person, to the agent: a turn, with these words. */
  | { readonly action: "answer"; readonly words: string }
  /** The person asked it to leave. */
  | { readonly action: "leave" }
  /** Someone in the room, or the person not talking to it: kept as context, never answered. */
  | { readonly action: "keep" }
  /** Nothing to keep or answer. */
  | { readonly action: "ignore" };

/**
 * What one message in a group is to the agent. Only the person who added it gets an answer, and
 * only when they talk to it. A stranger mentioning it, or replying to it, is someone in the room
 * like any other: nothing they write is a request, so it is never answered.
 */
export function readGroupMessage(input: {
  readonly fromOwner: boolean;
  readonly addressed: "mention" | "reply" | undefined;
  readonly text: string | undefined;
  readonly mentionText: string | undefined;
}): GroupRead {
  const text = stripSmuggled(input.text ?? "");
  if (input.fromOwner && input.addressed !== undefined) {
    const words = withoutMention(text, input.mentionText);
    if (isLeaveRequest(words)) return { action: "leave" };
    return words === "" ? { action: "ignore" } : { action: "answer", words };
  }
  return text.trim() === "" ? { action: "ignore" } : { action: "keep" };
}

/**
 * What a group turn hears: the room's last lines, oldest first and each in its note, then the
 * person's own words. Lines past the limit are the oldest, and they go.
 */
export function groupTurnText(input: {
  readonly room: readonly {
    readonly name?: string | undefined;
    readonly text: string;
  }[];
  readonly words: string;
}) {
  const lines = input.room
    .slice(-groupContextLines)
    .map(({ name, text }) => groupContextLine(name, text));
  return [...lines, input.words].join("\n");
}
