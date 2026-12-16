/**
 * One person across channels (wave 8, 8F; decisions ID1 to ID6). A second channel joins the account
 * that already knows them only after two things: a code made in their own chat there (the home),
 * sent from the new one (the joiner), and a yes in the home chat that names the joiner. Neither is
 * enough alone: a code can be passed on, and a yes needs something to say yes to. Linking never
 * lets anyone in, since each channel's own door still decides who it serves, and it never mixes two
 * markets, since each keeps its data where its market says. Pure: nothing here reads a clock, a
 * database or a random source.
 */
import { z } from "zod";
import type { ChannelId } from "../control-plane/types";

/** The word a pairing code is sent with, so six digits alone are never read as one. */
const pairWord = "PAIR";

export const pairingLimits = {
  /** Long enough to open the other app and send it, and no longer. */
  waitingMs: 15 * 60 * 1000,
  /** Once the code has come in, how long the yes at home can take. */
  presentedMs: 10 * 60 * 1000,
  /** Wrong codes from one sender in an hour, before codes from it are not read for the hour. */
  missesPerHour: 5,
  missWindowMs: 60 * 60 * 1000,
  /** A pairing question at home is answered in words only while it is still the newest thing said. */
  answerInWordsMs: 10 * 60 * 1000,
} as const;

/** The channels one person can have linked, each at most once. */
const linkableChannels = [
  "imessage",
  "telegram",
  "whatsapp",
] as const satisfies readonly ChannelId[];
export type LinkableChannel = (typeof linkableChannels)[number];

/** A channel that can be linked, as an offer's `channel` slot keeps it (IMO5). */
export const linkableChannelSchema = z.enum(linkableChannels);

/**
 * What a code looks like when it is all a message says: the word, then six digits, maybe split. Or a
 * Telegram start link's payload, `/start PAIR-123456`, which its link sends with one tap.
 */
const codeAlone = new RegExp(
  String.raw`^\s*(?:\/start(?:@\w+)?\s+)?${pairWord}\s*[:#_-]?\s*(\d{3})[\s_-]?(\d{3})\s*[.!]?\s*$`,
  "iu"
);

export function pairCodeIn(text: string | undefined) {
  if (text === undefined) return undefined;
  const found = codeAlone.exec(text);
  return found ? `${found[1] ?? ""}${found[2] ?? ""}` : undefined;
}

/** As it is shown and sent: the word, then two groups of three. */
export function shownPairCode(code: string) {
  return `${pairWord} ${code.slice(0, 3)} ${code.slice(3)}`;
}

/** A Telegram start link's payload: letters, digits, `_` and `-` only. */
export function pairStartPayload(code: string) {
  return `${pairWord}-${code}`;
}

// Their words, read at the door with no model --------------------------------------------------

/** How a person names each channel. */
const channelWords: readonly (readonly [RegExp, LinkableChannel])[] = [
  [/^(?:i ?message|imsg|messages|my iphone|iphone)$/iu, "imessage"],
  [/^(?:telegram|tg)$/iu, "telegram"],
  [/^(?:whats ?app|wa)$/iu, "whatsapp"],
];

export function channelNamed(words: string): LinkableChannel | undefined {
  const cleaned = words.trim().replace(/\s+/gu, " ");
  return channelWords.find(([pattern]) => pattern.test(cleaned))?.[1];
}

const channelAlternatives =
  "i ?message|imsg|messages|my iphone|iphone|telegram|tg|whats ?app|wa";

/** "link my iMessage", "connect telegram too", "/link imessage", "add whatsapp". Whole messages. */
const linkAsk = new RegExp(
  String.raw`^(?:please\s+|pls\s+|can you\s+|could you\s+)?(?:\/link\s+|(?:link|connect|pair|add)\s+(?:(?:this|me|this chat)\s+(?:to|with)\s+)?(?:my\s+)?)(${channelAlternatives})(?:\s+(?:too|as well|also|chat|account|to this|with this))*\s*(?:please|pls)?\s*[.!?]*$`,
  "iu"
);

/** A channel named plainly, for a question about reaching us there: never "messages" or "iPhone". */
const namedPlainly = "i ?message|imsg|telegram|whats ?app";

/**
 * The chats a link can join that their words name plainly, in the order named, each once: "no,
 * WhatsApp instead" names WhatsApp. "messages" and "iPhone" name nothing, since they say as often
 * which device as which chat (IMO5, IMO8).
 */
export function chatsNamedIn(words: string): readonly LinkableChannel[] {
  // Made per call: a global pattern keeps where it stopped between callers.
  const plainNames = new RegExp(String.raw`\b(${namedPlainly})\b`, "giu");
  return [
    ...new Set(
      [...words.matchAll(plainNames)].flatMap((match) => {
        const channel = channelNamed(match[1] ?? "");
        return channel ? [channel] : [];
      })
    ),
  ];
}

/**
 * "can I use you on iMessage?", "are you on iMessage too?", "do you work with WhatsApp?", "can you
 * text me on iMessage?": asking whether we are there is asking for the way there, and the answer is
 * the same code a "link my iMessage" gets, which they send from there themselves (IMO8). Whole
 * messages, with the channel named plainly, so "can you read my messages?", "do you work on an
 * iPhone?" or "can you message Priya on iMessage?" is never read as one.
 */
const reachAsk = new RegExp(
  String.raw`^(?:(?:hey|hi|so|and|also|oh|ok|okay)[\s,]+)?(?:(?:can|could|may|how\s+(?:do|can|could))\s+(?:i|we)(?:\s+also)?\s+(?:use|text|message|reach|contact|talk(?:\s+to)?|chat(?:\s+(?:to|with))?|have|get)(?:\s+(?:you|u))?|(?:are|r)\s+(?:you|u)(?:\s+also)?(?:\s+available)?|do\s+(?:you|u)(?:\s+also)?\s+(?:work|run)|(?:can|could)\s+(?:you|u)(?:\s+also)?\s+(?:work|be)|(?:can|could|will)\s+(?:you|u)(?:\s+also)?\s+(?:text|message|reach|contact)\s+me)(?:\s+(?:on|over|via|through|in|with|from))?\s+(?:my\s+)?(${namedPlainly})(?:\s+(?:too|as well|also|instead))*\s*[.!?]*$`,
  "iu"
);

/** "move my telegram", "I'm moving to a new telegram account", "move my iMessage to a new number". */
const moveAsk = new RegExp(
  String.raw`^(?:i(?:'m| am)\s+)?(?:move|moving|switch|switching)\s+(?:my\s+)?(${channelAlternatives})(?:\s+(?:account|number))?(?:\s+(?:to|onto)\s+a\s+new\s+(?:account|number|phone))?\s*[.!]?$|^(?:i(?:'m| am)\s+)?(?:moving|switching)\s+to\s+a\s+new\s+(${channelAlternatives})\s+(?:account|number)\s*[.!]?$`,
  "iu"
);

export type LinkAsk =
  | { readonly kind: "link"; readonly channel: LinkableChannel }
  | { readonly kind: "move"; readonly channel: LinkableChannel };

export function linkAskIn(text: string): LinkAsk | undefined {
  const words = text.trim();
  if (words.length > 80) return undefined;
  const moved = moveAsk.exec(words);
  const movedChannel = moved
    ? channelNamed(moved[1] ?? moved[2] ?? "")
    : undefined;
  if (movedChannel) return { kind: "move", channel: movedChannel };
  const linked = linkAsk.exec(words);
  const channel = linked ? channelNamed(linked[1] ?? "") : undefined;
  if (channel) return { kind: "link", channel };
  const reached = reachAsk.exec(words);
  const there = reached ? channelNamed(reached[1] ?? "") : undefined;
  return there ? { kind: "link", channel: there } : undefined;
}

const yesWords =
  /^(?:yes|y|yep|yeah|yup|ok|okay|sure|1|link|link (?:it|them|me|us)|yes,? (?:link|move)(?: (?:it|them))?|move it|confirm|confirmed)\s*[.!]*$/iu;
const noWords =
  /^(?:no|n|nope|nah|2|don'?t|do not(?: link(?: (?:it|them))?)?|don'?t link(?: (?:it|them))?|cancel|not me|that wasn'?t me)\s*[.!]*$/iu;

/** A yes or a no to the pairing question, typed. Anything else is not an answer to it. */
export function pairingAnswerIn(text: string): "yes" | "no" | undefined {
  const words = text.trim();
  if (yesWords.test(words)) return "yes";
  if (noWords.test(words)) return "no";
  return undefined;
}

/**
 * "move #2 to iMessage", "carry on #2 in telegram", "#2 to iMessage", "send #3 over to telegram".
 * Whole messages, so a sentence about moving something somewhere is never read as this.
 */
const handOverAsk = new RegExp(
  String.raw`^(?:(?:move|send|switch|carry(?: on)?|continue|take|hand(?: over)?)\s+)?#(\d{1,4})\s+(?:(?:over\s+)?(?:to|in|into|on|onto)\s+)(?:my\s+)?(${channelAlternatives})\s*(?:please|pls)?\s*[.!]?$`,
  "iu"
);

export function handOverIn(
  text: string
): { readonly handle: number; readonly channel: LinkableChannel } | undefined {
  const words = text.trim();
  if (words.length > 60) return undefined;
  const found = handOverAsk.exec(words);
  if (!found) return undefined;
  const channel = channelNamed(found[2] ?? "");
  const handle = Number(found[1]);
  return channel && Number.isSafeInteger(handle) && handle >= 1
    ? { handle, channel }
    : undefined;
}

// What may be linked ------------------------------------------------------------------------------

/** Who is asking, or who sent the code, as the decision reads them. */
export interface PairingSide {
  readonly channel: string;
  readonly externalId: string;
  readonly userId: string;
  readonly market: string;
}

export type LinkRefusal =
  /** The code came back from the chat that made it. */
  | "same_identity"
  /** Already one account: nothing to do. */
  | "already_one"
  /** Two markets keep their data in different places, so their data never meets. */
  | "other_market"
  /** The code was made for a different channel than the one it came from. */
  | "wrong_channel"
  /** The joining chat holds memory, errands or accounts of its own, and nothing merges them. */
  | "holds_own";

export type LinkDecision =
  | { readonly outcome: "refuse"; readonly reason: LinkRefusal }
  /** A new channel for them. */
  | { readonly outcome: "link" }
  /** A new account on a channel they already have: the old one is closed once this joins. */
  | {
      readonly outcome: "move";
      readonly replaces: { readonly externalId: string };
    };

/**
 * Whether this joiner may join this home, read in code before anything is asked and again inside
 * the transaction that does it. `homeChannels` is every identity the home account has now.
 */
export function decideLink(input: {
  readonly home: PairingSide;
  readonly joiner: PairingSide;
  /** The channel the code was made for. */
  readonly forChannel: string;
  readonly homeIdentities: readonly {
    readonly channel: string;
    readonly externalId: string;
  }[];
  /** The joiner's own account holds memory, errands, watches, routines or connected accounts. */
  readonly joinerHoldsOwn: boolean;
}): LinkDecision {
  const { home, joiner } = input;
  if (
    home.channel === joiner.channel &&
    home.externalId === joiner.externalId
  ) {
    return { outcome: "refuse", reason: "same_identity" };
  }
  if (home.userId === joiner.userId) {
    return { outcome: "refuse", reason: "already_one" };
  }
  if (joiner.channel !== input.forChannel) {
    return { outcome: "refuse", reason: "wrong_channel" };
  }
  if (home.market !== joiner.market) {
    return { outcome: "refuse", reason: "other_market" };
  }
  if (input.joinerHoldsOwn) return { outcome: "refuse", reason: "holds_own" };
  const sameChannel = input.homeIdentities.find(
    (identity) =>
      identity.channel === joiner.channel &&
      identity.externalId !== joiner.externalId
  );
  return sameChannel
    ? { outcome: "move", replaces: { externalId: sameChannel.externalId } }
    : { outcome: "link" };
}

/**
 * How the home chat names the joiner in its question: a number with its middle hidden, an
 * Apple ID's first letters, or a Telegram id's last digits. Enough to tell it is theirs.
 */
export function joinerShown(channel: string, externalId: string) {
  if (/^\+\d{8,15}$/u.test(externalId)) {
    const digits = externalId.slice(1);
    const country =
      digits.length > 10 ? digits.slice(0, digits.length - 10) : "";
    const last = digits.slice(-4);
    return `${country === "" ? "" : `+${country} `}•••• ${last}`;
  }
  if (externalId.includes("@")) {
    const [local = "", domain = ""] = externalId.split("@");
    return `${local.slice(0, 2)}•••@${domain}`;
  }
  return channel === "telegram"
    ? `account ending ${externalId.slice(-4)}`
    : `•••${externalId.slice(-4)}`;
}

// The question's buttons ------------------------------------------------------------------------

const keyPattern =
  /^p:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}):([yn])$/u;

/** What a [Link them] or [No] under the home chat's question says when it comes back. */
export function pairingKey(pairingId: string, answer: "y" | "n") {
  return `p:${pairingId}:${answer}`;
}

export function readPairingKey(
  value: string
): { readonly id: string; readonly answer: "yes" | "no" } | undefined {
  const found = keyPattern.exec(value);
  if (!found?.[1]) return undefined;
  return { id: found[1], answer: found[2] === "y" ? "yes" : "no" };
}

/** The key the home chat's question goes out with, so a reaction or a typed yes finds it. */
export function pairingQuestionKey(pairingId: string) {
  return `pairing:${pairingId}:ask`;
}

export function pairingOfQuestionKey(key: string | null | undefined) {
  const found = /^pairing:([0-9a-f-]{36}):ask$/u.exec(key ?? "");
  return found?.[1];
}
