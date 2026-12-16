/**
 * A person's own words and things, carried to someone who accepted them (people messaging, PX3 to
 * PX7, PX10, PX12; review A1, A5, A11, A13, A17, A20). Pure: the key a relayed line goes under, the
 * words as they may go (what nobody types taken out, nothing of ours added), the line a receiver
 * reads and the line a model reads, the guards a relay is refused by, the hard caps, the kinds of
 * thing, and the one question a reply is read by. Nothing here reads a person's market, channel or
 * hours: what the sender hears is decided in code from an outcome code alone (plan 3.4).
 */
import { asDecideQuestion } from "../control-plane/registry/snapshot";
import type { RegistryView } from "../control-plane/registry/snapshot";
import type { DecideAnswer, DecideQuestion } from "../ports/llm";
import { scanForCards } from "../safety/card-guard";
import { holdsKey } from "../safety/key-guard";
import { holdsCode } from "../safety/otp-guard";
import {
  asSenderLabel,
  asUntrustedData,
  stripSmuggled,
} from "../safety/untrusted";
import { chanceOfYes } from "../turn/chance";
import { fillCircle } from "./copy";
import type { PeopleCopy } from "./people-copy";

/** Every relayed line's key starts so (`circle_pending.key`, `circle_messages.message_key`). */
export const relayKeyPrefix = "px:";
/** The same key as the transcript keeps it, on the receiver's outbound row. */
export const relayRowPrefix = `proactive:${relayKeyPrefix}`;

/** Whether a held line or a transcript row is a person's relayed line. */
export function isRelayKey(key: string) {
  return key.startsWith(relayKeyPrefix) || key.startsWith(relayRowPrefix);
}

/**
 * The key the sender's "didn't go through after all" goes under (PX22): its relay's own hash under
 * `pk:`, one of people messaging's notices, so it is never read as anyone's words (`px:`, PXV2) and
 * a retried sweep says it once.
 */
export function lostKeyOf(messageKey: string) {
  const own = messageKey.startsWith(relayKeyPrefix)
    ? messageKey.slice(relayKeyPrefix.length)
    : messageKey;
  return `pk:${own}`;
}

/** A relay's key as the transcript row has it. */
export function relayRowKey(key: string) {
  return key.startsWith(relayRowPrefix) ? key : `proactive:${key}`;
}

// The words, as they may go -----------------------------------------------------------------

/**
 * Joiners kept only inside a word or an emoji, where a script or a sequence needs them. Made per
 * call, so no `lastIndex` is shared between callers.
 */
function strayJoiners() {
  const near = String.raw`[\p{L}\p{M}\p{Extended_Pictographic}\p{Emoji_Modifier}\uFE0F]`;
  const joiner = String.raw`[\u200C\u200D]`;
  return new RegExp(`(?<!${near})${joiner}|${joiner}(?!${near})`, "gu");
}

/** The relayed line's hook and the arrows that pass for it. Made per call, as `strayJoiners`. */
function headerHooks() {
  return /[↩↪↰↱↲↳↴↵⤴⤵⤶⤷⤹⤺⤻⤼⤽➥➦⮐⮑⮒⮓⮠⮡⮢⮣⮤⮥⮦⮧]/gu;
}

/**
 * A person's words as they reach the other person (A13): bidirectional controls, zero-width
 * characters, tag characters and control characters out (a joiner stays only inside a word or an
 * emoji that needs it); runs of more than two blank lines closed up; trimmed. Nothing else changes:
 * no casing, no dashes, no health rewrite (D7). Cut at `maxChars` with an ellipsis.
 */
export function relayWords(words: string, maxChars: number) {
  const cleaned = stripSmuggled(words.normalize("NFC"))
    .replaceAll(strayJoiners(), "")
    // The hook that opens a relayed line is ours alone (D16, PXY2): inside someone's words it
    // would start a second header ("↪ Asha:") in the same bubble, so it and its look-alikes read
    // as a plain arrow.
    .replaceAll(headerHooks(), "→")
    .replaceAll("\r\n", "\n")
    .replaceAll(/\n[ \t]*\n(?:[ \t]*\n)+/gu, "\n\n\n")
    .trim();
  return cleaned.length > maxChars
    ? `${cleaned.slice(0, maxChars - 1).trimEnd()}…`
    : cleaned;
}

/** The fixed parts of a relayed line, with the label and the words put in as they are. */
interface FrameCopy {
  readonly frame: string;
  readonly frameList: string;
  readonly frameListReply: string;
}

/**
 * The one bubble a receiver reads (A13, D16): "↪ Yash:" on its own line, then the words. A list
 * line names the list; a reply in a list says which list it answers. The label is the receiver's
 * own name for the sender, with no line breaks or brackets of its own.
 */
export function relayLine(
  copy: FrameCopy,
  input: {
    readonly from: string;
    readonly words: string;
    readonly list?: string | undefined;
    readonly reply?: boolean | undefined;
  }
) {
  const template =
    input.list === undefined
      ? copy.frame
      : input.reply === true
        ? copy.frameListReply
        : copy.frameList;
  return fillCircle(template, {
    from: asSenderLabel(input.from, 40),
    list: asSenderLabel(input.list ?? "", 40),
    words: input.words,
  });
}

/**
 * A relayed line as a model reads it, in the receiver's turn or anywhere the transcript is read
 * (A2, G1): the sender's name as a label, the words as data in brackets they cannot close.
 */
export function personLineOf(label: string, words: string) {
  const safe = asUntrustedData(words)
    .replaceAll("[", "［")
    .replaceAll("]", "］");
  return `[${asSenderLabel(label)} said: ${safe}]`;
}

// Guards ------------------------------------------------------------------------------------

/** What a relay is refused for: a card, a one-time code (every market, A5), or a key. */
export type RelayGuard = "card" | "code" | "key";

/**
 * The first guard these words trip, or none. A card goes first (its words are `cardRefusal`), then a
 * code in every market whatever its `loginCodes` (A5), then a password or key. Never the value.
 */
export function relayGuardOf(text: string): RelayGuard | undefined {
  if (text.trim() === "") return undefined;
  if (scanForCards(text).verdict === "card") return "card";
  if (holdsCode(text) || holdsRelayCode(text)) return "code";
  if (holdsKey(text) || holdsSignInLink(text)) return "key";
  return undefined;
}

/**
 * Codes the shared reading lets by, read for a relay alone (PXY3): "the code 4821", "code: 482913",
 * "482913 is your code", "use 482-913 to log in". A run of 4 to 8 digits (or 3 and 3, or 2, 2 and
 * 2) standing alone, within 40 characters of a word for a code or a sign-in. Not a postal PIN code,
 * a door, gate, locker or Wi-Fi code, an area, promo or booking code, or a money amount, time or
 * longer number. Between people this refuses more than it lets by: a relayed code is how accounts
 * are taken over (A5), and the sender can still say it to them on a call.
 */
function holdsRelayCode(text: string) {
  const flat = text.normalize("NFKC");
  const digits =
    /(?<![\p{N}.,:/₹$€£+-])(?:\p{N}{4,8}|\p{N}{3}[ -]\p{N}{3}|\p{N}{2}[ -]\p{N}{2}[ -]\p{N}{2})(?![\p{N}.,:/%]|\s?(?:am|pm|rs|inr|aud|usd|kg|km|mins?|hrs?)\b)/giu;
  const codeWord =
    /\b(?:codes?|otp|pin|passcode|verification|verify|one[- ]?time|log ?in|login|sign[- ]?in|signin|2fa|mfa)\b|कोड|ओटीपी/iu;
  const otherCode =
    /\b(?:pin ?codes?|pincode|postal|post ?code|zip|door|gate|locker|lock|wi-?fi|area|promo|coupon|discount|referral|booking|confirmation|reference|order|pnr|tracking|dress|qr|bar ?code|source|country|std|isd)\b(?:\s*code)?/iu;
  for (const match of flat.matchAll(digits)) {
    // A year is a year ("log in before 2026").
    if (/^(?:19|20)\p{N}{2}$/u.test(match[0])) continue;
    const near = flat.slice(
      Math.max(0, match.index - 40),
      match.index + match[0].length + 40
    );
    if (codeWord.test(near) && !otherCode.test(near)) return true;
  }
  return false;
}

/**
 * A link that signs someone in, resets a password or confirms an account (PXY4): its path names a
 * sign-in step and it carries a long token, or it is an authenticator's secret (`otpauth://`).
 * Passing one on hands over the account, as a code does, so it is refused as a key is. A meeting
 * link with its passcode ("zoom.us/j/...?pwd=") names no sign-in step and goes.
 */
function holdsSignInLink(text: string) {
  if (/\botpauth:\/\//iu.test(text)) return true;
  for (const [link] of text.matchAll(/\bhttps?:\/\/[^\s<>"'`]+/giu)) {
    const rest = link.replace(/^https?:\/\/[^/?#]+/iu, "");
    const signs =
      /(?:log[-_]?in|sign[-_]?(?:in|on)|sso|oauth|auth|magic|verify|verification|confirm|reset|password|passwordless|session|token|one[-_]?time)/iu.test(
        rest
      );
    const token = (rest.match(/[A-Za-z0-9_\-.~%]{16,}/gu) ?? []).some(
      (part) => /[A-Za-z]/u.test(part) && /\d/u.test(part)
    );
    if (signs && token) return true;
  }
  return false;
}

// Things ------------------------------------------------------------------------------------

const relayThingKinds = ["gif", "picture", "audio", "video", "file"] as const;
export type RelayThingKind = (typeof relayThingKinds)[number];

/** What a relay carries, for the metric: words alone, a GIF, a kind of file, or something made. */
export type RelayKind = "text" | RelayThingKind | "made";

/**
 * One thing a relay carries, by id and never by bytes (`circle_pending.things`): a made file of
 * the sender's own conversation (a document, a picture, a made GIF), or a file they sent us
 * themselves, kept as they sent it (`kept`, decision PXS1): its id is the name we kept it under
 * (`originalName`, never theirs), in `conversationId`, the sender's own chat. Its name is shown in
 * the sender's question and on the receiver's copy.
 */
export interface RelayThing {
  readonly source: "made" | "kept";
  readonly id: string;
  readonly kind: RelayThingKind;
  readonly name: string;
  /** Made by the AI, so its caption carries the market's label (`thingsFromMade`). */
  readonly made: boolean;
  /** A kept file only: the sender's conversation it was kept under. */
  readonly conversationId?: string | undefined;
}

/** A thing's kind from what it is. */
export function thingKindOf(mediaType: string, name: string): RelayThingKind {
  const type = mediaType.toLowerCase();
  if (type === "image/gif") return "gif";
  if (type.startsWith("image/")) return "picture";
  if (type.startsWith("audio/")) return "audio";
  if (type.startsWith("video/")) return "video";
  return /\.gif$/iu.test(name) ? "gif" : "file";
}

/** The relay's kind, for the closed metric label. */
export function relayKindOf(things: readonly RelayThing[]): RelayKind {
  const [first] = things;
  if (!first) return "text";
  if (things.some((thing) => thing.made && thing.kind !== "gif")) return "made";
  return first.kind;
}

/**
 * The key a thing is found by later (`circle_messages.thing_keys`): never a name of theirs. A kept
 * file's is the hash part of the name we kept it under.
 */
export function thingKeyOf(thing: RelayThing) {
  if (thing.source === "kept") {
    return `o:${/-([0-9a-f]{10})\./u.exec(thing.id)?.[1] ?? "kept"}`;
  }
  return `m:${thing.id}`;
}

/** "Goa budget.xlsx, Trip summary.pdf and a GIF": how a question names each thing. */
export function thingsNamed(
  things: readonly RelayThing[],
  words: { readonly and: string; readonly aGif: string },
  /** A file they sent us is named by what it is ("a picture you sent me (1.2 MB)"), never ours. */
  keptName?: (thing: RelayThing) => string | undefined
) {
  const names = things.map((thing) =>
    thing.kind === "gif" && thing.made && thing.name === "reaction.gif"
      ? words.aGif
      : ((thing.source === "kept" ? keptName?.(thing) : undefined) ??
        `"${asSenderLabel(thing.name, 60)}"`)
  );
  if (names.length <= 1) return names.join("");
  return `${names.slice(0, -1).join(", ")} ${words.and} ${names.at(-1) ?? ""}`;
}

/** Whether a file is over the smallest limit of any channel we send on (A12), in bytes. */
export function overFileLimit(bytes: number, maxMb: number) {
  return bytes > maxMb * 1024 * 1024;
}

// Caps --------------------------------------------------------------------------------------

/** The hard caps a relay counts against, which hold at every status (D9, PX12). */
export interface RelayCaps {
  readonly perPairHour: number;
  readonly perSenderDay: number;
  /** For a list line only: sends to one list in an hour. */
  readonly listSendsPerHour?: number | undefined;
}

export interface RelayCounts {
  readonly pairHour: number;
  readonly senderDay: number;
  readonly listHour?: number | undefined;
}

/** Whether one more relay would go past a cap. */
export function overRelayCaps(counts: RelayCounts, caps: RelayCaps) {
  if (counts.pairHour >= caps.perPairHour) return true;
  if (counts.senderDay >= caps.perSenderDay) return true;
  return (
    caps.listSendsPerHour !== undefined &&
    (counts.listHour ?? 0) >= caps.listSendsPerHour
  );
}

// Replies -----------------------------------------------------------------------------------

export const replyQuestionId = "reply_to_sender";
/** Its seed (decision PRG82). */
const replyArtifact = "question/circles.reply-to-sender";

/**
 * The one question a reply is read by (PX7, R3): whether what the receiver wrote is written to the
 * sender, to be passed back, and not a question or request for their own assistant. Both people's
 * words are data inside it.
 */
export function replyQuestion(
  prompts: RegistryView,
  input: {
    readonly senderLabel: string;
    readonly theirLine: string;
    readonly reply: string;
  }
): DecideQuestion {
  // Both people's words, cleaned here, are framed by the seed as data (PRG82).
  return asDecideQuestion(
    prompts.question(replyArtifact, {
      sender: asSenderLabel(input.senderLabel, 40),
      their_line: asUntrustedData(input.theirLine),
      reply: asUntrustedData(input.reply),
    })
  );
}

/** What a reading of a reply comes to: only a positive reading at `readAt` or above relays it. */
export function readReply(
  answer: DecideAnswer | undefined,
  readAt: number
): "relayed" | "to_agent" | "read_failed" {
  if (answer === undefined || answer.refused === true) return "read_failed";
  const chance = chanceOfYes(answer);
  if (chance === undefined) return "read_failed";
  return chance >= readAt ? "relayed" : "to_agent";
}

// What the sender hears ---------------------------------------------------------------------

/**
 * Every outcome a relay can come to, as the sender hears it, and nothing of the receiver's in it
 * (plan 3.4): a drop of any kind and a failure are all `couldNotReach`, and every hold is `heldLater`.
 * A send that left and may have reached them, or of which a part did, is `mayHaveReached` (LAH1).
 */
export type RelayOutcome =
  | "sent"
  | "held"
  | "may_have_reached"
  | "could_not_reach"
  | "not_connected"
  | "not_connected_anymore"
  | "not_accepted_yet"
  | "too_many"
  | RelayGuard;

/**
 * Every way a relay can end, as each side lives it (PX21, PX22): what the send itself came to
 * (`RelayOutcome`), a line that went while the screen read it as instructions to an assistant
 * (`sent_unread`), and what became of a held line: it went at the sweep; it could not go there
 * (its gate dropped it, the send failed, or the yes it stood on was gone); the receiver blocked or
 * removed the sender while it waited; or the sender took it back with a forget.
 */
export type RelayEnd =
  | RelayOutcome
  | "sent_unread"
  | "held_then_sent"
  | "held_then_lost"
  | "held_then_unclear"
  | "held_then_blocked"
  | "held_then_forgotten";

/** What one side reads: a line of `copy.people`, the card refusal, or why it is told nothing. */
export type RelayTold =
  | { readonly says: keyof PeopleCopy }
  | { readonly says: "cardRefusal" }
  | { readonly notTold: string };

const nothingReachedThem =
  "Nothing of it reached them, so there is nothing for them to be told: a line saying a message was stopped would itself be a message they never agreed to (A9, PX13).";

/**
 * The census of who is told what (PX21): for every end, the sender and the receiver each read a
 * line, or the reason they are deliberately told nothing is written here. `tests/agent/circles/
 * relay-census.test.ts` reads every end against the copy, so no end is ever silent on both sides.
 */
export const relayTold: Readonly<
  Record<RelayEnd, { readonly sender: RelayTold; readonly receiver: RelayTold }>
> = {
  sent: { sender: { says: "sent" }, receiver: { says: "frame" } },
  sent_unread: {
    sender: { says: "sent" },
    // A file carries `thingsUnread` under its caption; words alone are shown to them as written,
    // and only their assistant is kept from them (PXV4: "They can still see it").
    receiver: { says: "thingsUnread" },
  },
  held: {
    sender: { says: "heldLater" },
    receiver: {
      notTold:
        "Nothing has reached them yet: they read it when it goes (held_then_sent). Their gate holding it (quiet hours, a crisis pause, a turn in progress) is theirs, never the sender's to learn (plan 3.4).",
    },
  },
  held_then_sent: {
    sender: {
      notTold:
        "They were told it would reach them later, and it did: a second line would be a second message for one of theirs, and its time would say when the receiver's gate opened (plan 3.4).",
    },
    receiver: { says: "frame" },
  },
  held_then_lost: {
    // The same words for a gate's drop, a failed send and a yes gone at the recheck: never why.
    sender: { says: "heldLost" },
    receiver: { notTold: nothingReachedThem },
  },
  held_then_unclear: {
    // Its send left and nothing says whether it arrived (LAH1): never told as lost.
    sender: { says: "heldUnclear" },
    receiver: {
      notTold:
        "It may have reached them, and then they read it as any line (held_then_sent); a second line about it would be a message they never agreed to (A9).",
    },
  },
  held_then_blocked: {
    sender: {
      notTold:
        "A block or a removal is silent to the one it is about (plan 3.6, A11): the held line goes with it, and their next send says what any send to someone they are not connected to says (PX13).",
    },
    receiver: {
      notTold:
        "They blocked or removed the sender themselves, and that answer is theirs (plan 3.6); nothing of the line reaches them.",
    },
  },
  held_then_forgotten: {
    sender: { says: "forgotSent" },
    receiver: { notTold: nothingReachedThem },
  },
  may_have_reached: {
    sender: { says: "mayHaveReached" },
    receiver: {
      notTold:
        "It may have reached them, and then they read it as any line (sent); a second line about it would be a message they never agreed to (A9).",
    },
  },
  could_not_reach: {
    sender: { says: "couldNotReach" },
    receiver: { notTold: nothingReachedThem },
  },
  not_connected: {
    sender: { says: "notConnected" },
    receiver: { notTold: nothingReachedThem },
  },
  not_connected_anymore: {
    sender: { says: "notConnectedAnymore" },
    receiver: { notTold: nothingReachedThem },
  },
  not_accepted_yet: {
    sender: { says: "notAcceptedYet" },
    receiver: { notTold: nothingReachedThem },
  },
  too_many: {
    sender: { says: "tooMany" },
    receiver: { notTold: nothingReachedThem },
  },
  card: {
    sender: { says: "cardRefusal" },
    receiver: {
      notTold:
        "Refused before any gate and nothing of it kept (A5): there is no message to tell them of.",
    },
  },
  code: {
    sender: { says: "refusedCode" },
    receiver: {
      notTold:
        "Refused before any gate and nothing of it kept (A5): there is no message to tell them of.",
    },
  },
  key: {
    sender: { says: "refusedKey" },
    receiver: {
      notTold:
        "Refused before any gate and nothing of it kept (A5): there is no message to tell them of.",
    },
  },
};

/** How an app that can't take a message back is named in the forget answer. */
export function appNameOf(channel: string) {
  switch (channel) {
    case "imessage":
      return "iMessage";
    case "whatsapp":
      return "WhatsApp";
    case "telegram":
      return "Telegram";
    default:
      return "their app";
  }
}
