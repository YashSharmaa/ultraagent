/**
 * The one offer, on Telegram, to have the agent on iMessage too (decisions IMO1 to IMO12). It is
 * said in our own words, once a person and never again, as the last line of a reply that asks
 * nothing else, to someone whose sign-up came from an iPhone or an iPad, where iMessage is on for
 * their market and nothing links it yet. Only where the EQ read's one answer is yes (`mayRide`: a
 * turn proved light, with no health matter, grave news or warmth hold, that is not a goodbye, a
 * repair or their own good news), which is all this is told of that read (EQ18, SXR19); never in a
 * crisis or a danger not read as none, never in a group, in incognito or before the persona is on,
 * and never where the answer is spoken too (IMO3). A yes sends the code of ID1, which they send
 * themselves from their own Messages, so nothing of ours reaches iMessage before they write there,
 * and their yes at home links the two (ID1 to ID3). Pure: the agent's step gathers the facts,
 * cheapest first.
 */
import { lastMessageAsked } from "../turn/triage";
import type { LinkOfferRefusal } from "./offer-codes";

export const linkOfferLimits = {
  /**
   * How long a yes can take it up. It rides an answer, so a yes comes at once or not at all, and an
   * offer that still stands holds every other question of ours back (`questionMayGo`).
   */
  standsMs: 60 * 60_000,
} as const;

/** What the turn itself says, before anything is read. */
export interface LinkOfferTurn {
  readonly channel: string;
  readonly inGroup?: boolean | undefined;
  readonly incognito?: boolean | undefined;
  readonly crisis?: boolean | undefined;
  /** A reading of this message found no danger (`TurnAttributes.dangerRead`). */
  readonly dangerRead?: boolean | undefined;
  readonly personaOff?: boolean | undefined;
  /**
   * The EQ read's one answer: an unasked offer of ours may ride this turn (`offerMayRide`, EQ18 and
   * SXR19). A yes or a no, and never the reply's shape, a hold or a moment behind it, so a goodbye,
   * a repair or their own good news holds the line back with no word of which it was.
   */
  readonly mayRide: boolean;
  /** The turn's answer goes as a voice note too (VR1): its dispatch kept a reason for it. */
  readonly spoken?: boolean | undefined;
}

/** The first refusal the turn's own facts give, or undefined where they allow it. */
export function turnRefusal(turn: LinkOfferTurn): LinkOfferRefusal | undefined {
  if (turn.channel !== "telegram") return "not_telegram";
  if (turn.inGroup === true) return "group";
  if (turn.incognito === true) return "incognito";
  if (turn.crisis === true) return "crisis";
  if (turn.dangerRead !== true) return "danger_unread";
  if (!turn.mayRide) return "not_light";
  if (turn.personaOff === true) return "persona_off";
  // A voice note says the reply again, the line in it, with no buttons under it: the one offer
  // said twice, and read out in English to someone who has every answer spoken (simple mode, CR6).
  if (turn.spoken === true) return "spoken";
  return undefined;
}

/** What is on record about them, from one read (`linkOfferFactsOf`). */
export interface LinkOfferPerson {
  readonly ageStatus: string;
  /** When their age was asked, and when a sign opened the one further question, if ever. */
  readonly ageAskedAt: Date | null;
  readonly ageAskedAgainAt: Date | null;
  readonly offeredAt: Date | null;
  /** The kind of device their sign-up came from, if they signed up on the page (IMO2). */
  readonly device: string | null;
}

/** The first refusal what is on record gives, or undefined where it allows it. */
export function personRefusal(
  person: LinkOfferPerson
): LinkOfferRefusal | undefined {
  if (person.ageStatus === "minor") return "minor";
  // Asking their age comes first (XJ8): while it is still to be asked, as `askAgeIfDue` reads it,
  // nothing else is offered. A market that never asks leaves their age unknown and unasked, so
  // nothing is offered there either: positive proof only.
  if (
    person.ageAskedAt === null &&
    (person.ageStatus !== "adult" || person.ageAskedAgainAt !== null)
  ) {
    return "age_first";
  }
  if (person.offeredAt !== null) return "told";
  // Positive proof only: an iPhone or an iPad, as the page read it. A guess offers nothing.
  if (person.device !== "ios") return "no_device";
  return undefined;
}

/** The reply as it is about to go, with the room one message has once a notice due is in it. */
export interface LinkOfferReply {
  readonly bubbles: readonly string[];
  readonly line: string;
  readonly room: number;
}

/** A send's bubbles read as one text, as one message joins them. */
function joined(bubbles: readonly string[]) {
  return bubbles.filter((bubble) => bubble.trim() !== "").join("\n\n");
}

/**
 * The first refusal the reply's shape gives: one that asks them anything already keeps that as
 * its one question (one question at a time, XJ8), and the line never makes a second message.
 */
export function replyRefusal(
  reply: LinkOfferReply
): LinkOfferRefusal | undefined {
  const words = joined(reply.bubbles);
  if (words === "" || lastMessageAsked({ body: words })) return "reply_asks";
  if (words.length + 2 + reply.line.length > reply.room) return "too_long";
  return undefined;
}

/**
 * The reply with the line as its last line, after a blank line, in the last bubble that says
 * anything: in the same message as the answer, and the line a notice due now goes before (keptLast,
 * JC9), so the question stays right above its buttons.
 */
export function withLineLast(bubbles: readonly string[], line: string) {
  const at = bubbles.findLastIndex((bubble) => bubble.trim() !== "");
  if (at === -1) return [line];
  return bubbles.map((bubble, index) =>
    index === at ? `${bubble.trimEnd()}\n\n${line}` : bubble
  );
}
