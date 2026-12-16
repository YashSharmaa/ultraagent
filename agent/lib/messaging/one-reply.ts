/**
 * One reply for each message a person sends (decisions ONR1 to ONR12; `oneReply` in
 * `config/settings.ts`). Where it holds, every channel is held to one send a turn, as WhatsApp
 * states for itself (RBC1), and the bubbles of one send are one message. What a person can do
 * without (a status line, a line before a tool, an early first bubble, a card or a board they did
 * not ask for) is never sent, and what has to be said (an approval ask, a disclosure, a safety
 * line, a failure) still is, in that one message where it can be.
 */
import { productionComposition } from "@compose/production";
import { oneReply } from "@config/settings";
import { withNoticeFolded } from "@core/turn/disclosure";
import { carriesOnSentence } from "@core/turn/style-guard";
import { ownWordsOfBody } from "@core/turn/inbound-body";
import { fittingWorkReaction } from "@core/turn/triage";
import { db } from "@db";
import {
  bodiesOfTurn,
  providerIdOfInbound,
  readConversationTurn,
  recordTurnProgress,
} from "@db/services/messaging";
import { z } from "zod";
import type { TurnAttributes } from "./attributes";
import { logFailure } from "./trace";

/** Whether a turn in this market sends one message for each message a person sends. */
export function oneReplyIn(market: string) {
  return oneReply.on && !oneReply.offIn.includes(market);
}

/**
 * The most separate messages one turn sends here: one where the rule holds, whatever the channel
 * states, and otherwise what it states (undefined is no budget, as Telegram and iMessage state).
 */
export function sendsHeldTo(market: string, stated: number | undefined) {
  if (!oneReplyIn(market)) return stated;
  return stated === undefined ? 1 : Math.min(stated, 1);
}

/**
 * A send's bubbles as one message, read top to bottom, a blank line between what were bubbles. Past
 * `chars` it is cut only between them, so no sentence is split and nothing is lost: a bubble ends
 * at a sentence, and an answer that long is a depth answer whose fuller form goes as a file. A
 * bubble that carries on a sentence the shape cut at its words (F3Y5) goes on after a space, never
 * after a blank line (`carriesOnSentence`, decision JDG16). A bubble left empty is kept in its
 * place, because a retake's empty bubble is one that landed.
 */
export function asOneMessage(
  bubbles: readonly string[],
  chars: number = oneReply.messageChars
): readonly string[] {
  if (bubbles.length < 2 || bubbles.includes("")) return bubbles;
  const messages: string[] = [];
  let current = "";
  for (const bubble of bubbles) {
    if (current === "") {
      current = bubble;
    } else if (current.length + 2 + bubble.length <= chars) {
      current = `${current}${carriesOnSentence(current, bubble) ? " " : "\n\n"}${bubble}`;
    } else {
      messages.push(current);
      current = bubble;
    }
  }
  messages.push(current);
  return messages;
}

/**
 * Two parts of one step on the way in as the one message it sends (decisions OBM1, OBM2): the first
 * word for word, a blank line, then the second, as `asOneMessage` joins bubbles. Only where one reply
 * holds (in `market` once it is known, by the switch itself before then) and the joined words fit a
 * message and `chars`, what the channel can carry under a question's button. Undefined otherwise,
 * and the step goes as two messages, as it did before.
 */
export function asOneStep(
  first: string,
  then: string,
  fits: {
    readonly market?: string | undefined;
    readonly chars?: number | undefined;
  }
): string | undefined {
  const holds =
    fits.market === undefined ? oneReply.on : oneReplyIn(fits.market);
  const joined = `${first}\n\n${then}`;
  const most = Math.min(oneReply.messageChars, fits.chars ?? Infinity);
  return holds && joined.length <= most ? joined : undefined;
}

/**
 * Words that can ride on the file they go with, as its caption (ONR7): one message, where a channel
 * takes a caption that long. A file with links or buttons of its own, a sound, or words with buttons
 * of their own keep their two messages, words first.
 */
export function captionCarries(input: {
  readonly market: string;
  readonly words: readonly string[];
  readonly wordButtons: boolean;
  readonly file: {
    readonly mediaType: string;
    readonly caption?: string | undefined;
    readonly links?: readonly unknown[] | undefined;
    readonly buttons?: readonly unknown[] | undefined;
  };
}) {
  if (!oneReplyIn(input.market) || input.wordButtons) return undefined;
  const { file } = input;
  if (
    (file.caption ?? "") !== "" ||
    (file.links?.length ?? 0) > 0 ||
    (file.buttons?.length ?? 0) > 0 ||
    file.mediaType.startsWith("audio/")
  ) {
    return undefined;
  }
  const words = input.words.filter((bubble) => bubble !== "").join("\n\n");
  if (words === "" || words.length > oneReply.captionChars) return undefined;
  return words;
}

/** What ends a caption cut to fit, in order, and is never cut itself (CBK8, CBK16). */
interface CaptionEnds {
  /** Our line saying there is more on the page, only where the page is a button under it. */
  readonly rest?: string | undefined;
  /** The AI notice folded onto the words (DN1, DN2): always sent, always after the words. */
  readonly notice?: string | undefined;
  /** A line of ours that stays the last line, after the notice: a page's link (MW3, JC9). */
  readonly keptLast?: string | undefined;
  /**
   * What the message's buttons answer, where an offer's keyboard rides on it (LQC11, JN3): the last
   * line of the words, or its last sentence where that asks. It ends the caption after everything
   * else and is never cut, so [Yes] [No] never sit under a caption that no longer asks.
   */
  readonly asks?: string | undefined;
}

/** `text` without `end` at its very end, or undefined where it does not end so. */
function withoutEnd(text: string, end: string) {
  const trimmed = text.trimEnd();
  const wanted = end.trim();
  if (wanted === "" || !trimmed.endsWith(wanted)) return undefined;
  return trimmed.slice(0, trimmed.length - wanted.length);
}

/**
 * Words as one caption of at most `chars` (CBK8), in two parts: `lead`, the words, whole where they
 * fit and else cut, with the `rest` line after a cut; and `closing`, the notice and our kept last
 * line, each with what it joins by, which is never cut (CBK16). Whatever a carrier puts under the
 * words (a card's own list) goes between the two, so the notice stays the end of what is said and
 * only a page's link comes after it. The room of the rest line, the notice and the kept line is
 * kept before the words are cut: a long card answer's notice was cut away while the send recorded
 * it as given (the cold check of 2026-11-24). Where the words do not end with the notice they owe,
 * it is added. The cut keeps whole paragraphs, else whole sentences of the first, else words with
 * an ellipsis, and drops a last paragraph that opens a list (a colon) whose points were cut, so it
 * never promises what is not there. Code cuts, never a model.
 */
export function leadWithin(
  bubbles: readonly string[],
  chars: number,
  ends: CaptionEnds = {}
) {
  const joined = joinedBubbles(bubbles);
  const asks = ends.asks?.trim() ?? "";
  // The question the buttons answer comes off the end first, to end the caption again (JN3).
  const beforeAsks = asks === "" ? undefined : withoutEnd(joined, asks);
  const whole = beforeAsks ?? joined;
  const keptLast = ends.keptLast?.trim() ?? "";
  const notice = ends.notice?.trim() ?? "";
  const rest = ends.rest?.trim() ?? "";
  // The words alone, without the lines of ours that end them.
  const beforeLast =
    keptLast === "" ? undefined : withoutEnd(whole, `\n${keptLast}`);
  const lastKept = beforeLast !== undefined;
  let body = beforeLast ?? whole;
  const beforeNotice = notice === "" ? undefined : withoutEnd(body, notice);
  // A notice that went as a bubble of its own on a sad turn stays a paragraph of its own.
  const apart = beforeNotice?.endsWith("\n\n") === true;
  if (beforeNotice !== undefined) body = beforeNotice;
  body = body.trim();
  const closingRoom =
    (notice === "" ? 0 : notice.length + 2) +
    (lastKept ? keptLast.length + 1 : 0) +
    (beforeAsks === undefined ? 0 : asks.length + 1);
  const cut = body.length > chars - closingRoom;
  const lead = cut
    ? leadOf(
        body
          .split(/\n{2,}/u)
          .map((part) => part.trim())
          .filter((part) => part !== ""),
        Math.max(1, chars - closingRoom - (rest === "" ? 0 : rest.length + 2))
      )
    : body;
  const said = cut && rest !== "" ? `${lead}\n\n${rest}` : lead;
  const noticeOn =
    notice === ""
      ? ""
      : said === ""
        ? notice
        : apart
          ? `\n\n${notice}`
          : (withNoticeFolded([said], notice)[0] ?? `${said} ${notice}`).slice(
              said.length
            );
  const kept = `${noticeOn}${lastKept ? `\n${keptLast}` : ""}`;
  // On its own line after a cut or after our lines; else joined as the words had it.
  const asksOn =
    beforeAsks === undefined
      ? ""
      : `${cut || kept !== "" || /\n\s*$/u.test(beforeAsks) ? "\n" : " "}${asks}`;
  return { lead: said, closing: `${kept}${asksOn}` };
}

/**
 * What an offer's buttons answer in the words they ride under (JN3): the last line of the last
 * bubble, or that line's last sentence where it asks, as `keyboardOn` put it there. Undefined with
 * no tap to answer (no buttons, or a link's alone) or no words.
 */
export function askedByButtons(
  bubbles: readonly string[],
  buttons: readonly (readonly { readonly kind: string }[])[] | undefined
) {
  if (
    !(buttons ?? []).some((row) => row.some(({ kind }) => kind === "callback"))
  ) {
    return undefined;
  }
  const last =
    bubbles
      .findLast((bubble) => bubble.trim() !== "")
      ?.trimEnd()
      .split("\n")
      .at(-1)
      ?.trim() ?? "";
  if (last === "") return undefined;
  if (!/[?\u061f\uff1f]$/u.test(last)) return last;
  return (
    last
      .split(/(?<=[.!?\u061f\uff1f\u3002\uff01])\s+/u)
      .at(-1)
      ?.trim() ?? last
  );
}

/**
 * A send's bubbles as one text (CBK22): a blank line between two, except where a bubble broke off
 * mid-sentence (it ends on a letter, a digit or a comma, and the next goes on in lower case), which
 * joins it to the next with a space, so the cut that follows never takes a break inside a sentence
 * for a paragraph's end.
 */
function joinedBubbles(bubbles: readonly string[]) {
  let joined = "";
  for (const bubble of bubbles.map((text) => text.trim())) {
    if (bubble === "") continue;
    if (joined === "") {
      joined = bubble;
      continue;
    }
    const midSentence =
      /[\p{L}\p{N},;]$/u.test(joined) && /^\p{Ll}/u.test(bubble);
    joined = `${joined}${midSentence ? " " : "\n\n"}${bubble}`;
  }
  return joined;
}

/**
 * A caption of words, what a carrier puts under them (a card's list, a photo's lines) and the
 * closing that ends it (the notice, then a kept link; CBK16, CBK22), within `chars`: all three
 * where they fit, else the words and the closing. The closing rides whatever the words are, even
 * none, since the notice it holds is recorded as given once this lands. Without words or a
 * closing, what goes under alone, or undefined where there is none.
 */
export function captionClosedBy(
  words: string,
  under: string | undefined,
  closing: string,
  chars: number
) {
  const said = words.trim();
  const own = under?.trim() ?? "";
  const ends = said === "" ? closing.trimStart() : closing;
  const alone = `${said}${ends}`;
  if (own === "") return alone === "" ? undefined : alone;
  if (alone === "") return own;
  const joined = [said, own, ends.trimStart()]
    .filter((part) => part !== "")
    .join("\n\n");
  return joined.length <= chars ? joined : alone;
}

/** The whole paragraphs, else whole sentences, else words of `parts` that fit in `room`. */
function leadOf(parts: readonly string[], room: number) {
  const kept: string[] = [];
  for (const part of parts) {
    if ([...kept, part].join("\n\n").length > room) break;
    kept.push(part);
  }
  // A paragraph that opens a list whose points were cut says nothing true on its own.
  while (kept.length > 1 && /:\s*$/u.test(kept.at(-1) ?? "")) kept.pop();
  if (kept.length > 0) return kept.join("\n\n");
  const [first = ""] = parts;
  let lead = "";
  for (const sentence of first.split(/(?<=[.!?।。！？])\s+/u)) {
    const next = lead === "" ? sentence : `${lead} ${sentence}`;
    if (next.length > room) break;
    lead = next;
  }
  if (lead !== "") return lead;
  const cut = first.slice(0, Math.max(0, room - 1));
  const atWord = cut.lastIndexOf(" ");
  return `${(atWord > 0 ? cut.slice(0, atWord) : cut).trimEnd()}…`;
}

/**
 * A background job has started on this turn, where one reply holds (ONR5): it is marked by a
 * reaction on what they sent, never by a line, and its hand-back is the one message it gets. The
 * eyes, or nothing on grave words (WV6); the tick replaces them when it is done. Waits on nothing
 * the job needs, and a reaction that cannot go loses only itself. Returns false where the rule does
 * not hold, so the caller says its first line as before.
 */
export async function startMarkedByReaction(
  turn: Pick<
    TurnAttributes,
    "market" | "conversation" | "inboundId" | "turnKey" | "subjectHash"
  >
) {
  if (!oneReplyIn(turn.market)) return false;
  const [messageId, bodies] = await Promise.all([
    providerIdOfInbound(db, turn.inboundId).catch(() => undefined),
    bodiesOfTurn(db, turn.turnKey).catch(() => []),
  ]);
  const words = bodies.map(ownWordsOfBody).join("\n");
  const reaction = fittingWorkReaction("looking", words);
  if (messageId !== undefined && reaction !== undefined) {
    // Whatever stops the reaction, the job has started all the same.
    try {
      await productionComposition
        .stackFor(turn.market)
        .channel.acknowledge(
          turn.conversation,
          { conversation: turn.conversation, messageId },
          reaction,
          {
            market: turn.market,
            signal: AbortSignal.timeout(5000),
            correlationHash: turn.subjectHash,
          }
        );
    } catch (cause: unknown) {
      logFailure("start reaction", cause);
    }
  }
  // Written before the turn settles, which reads it: the hand-back is this turn's reply (DZ1).
  await recordTurnProgress(db, turn.turnKey, {
    tags: { first_line: "reaction" },
  }).catch((cause: unknown) => {
    logFailure("trace", cause);
  });
  return true;
}

/** What the coordinator is told a job's start showed them, as `startMarkedByReaction` decides it. */
export function jobStartedNote(market: string) {
  return oneReplyIn(market)
    ? "A reaction on their message says it started."
    : "They have your first line.";
}

/** The turn's tag for a message a tool sent the person itself (MG4). */
export const ownMessageTag = "own_message";

/** How the turn's closing words can go with that message (MW1), as JSON. */
const ownMessageHowTag = "own_message_how";

/** A card held for the turn's words has gone, alone or with them (MW1). */
const ownCardShownTag = "own_message_shown";

/**
 * What a tool's own message is, for the closing words that come after it (MW1): a work card held
 * back so they lead it as one message (`card`, sent once the words come, or alone as the turn
 * settles), or a message already sent (`sent`), with the words it showed.
 */
const ownMessageHowSchema = z.discriminatedUnion("as", [
  z.object({
    as: z.literal("card"),
    cardId: z.string(),
    conversationId: z.string(),
    tag: z.string(),
    threadTo: z.string().optional(),
  }),
  z.object({ as: z.literal("sent"), text: z.string() }),
]);

export type OwnMessageHow = z.infer<typeof ownMessageHowSchema>;

/**
 * A tool sent the person this turn's answer itself, as a card, a file or a page (MG4), or holds a
 * card back for the turn's words to lead (MW1). Noted once it landed, or as it is held; a note
 * that cannot be written costs only that, and the words go as before.
 */
export async function noteOwnMessage(
  turnKey: string,
  tool: string,
  how?: OwnMessageHow
) {
  await recordTurnProgress(db, turnKey, {
    tags:
      how === undefined
        ? { [ownMessageTag]: tool }
        : { [ownMessageTag]: tool, [ownMessageHowTag]: JSON.stringify(how) },
  }).catch((cause: unknown) => {
    logFailure("trace", cause);
  });
}

/**
 * A tool's own fixed words have landed as this turn's answer (MG4, PX15): noted as a message it
 * sent, with every line it sent this turn so far, so the turn's closing words are read against all
 * of it and a model's "Sent." or "Tried again." beside "Sent to dhruv." is not a second message
 * where one reply holds. A card already noted for the turn is left as it is: it leads the words.
 */
export async function noteOwnWords(
  turnKey: string,
  tool: string,
  text: string
) {
  const before = await readConversationTurn(db, turnKey).catch(() => undefined);
  const noted = ownMessageOf(before?.tags);
  if (noted?.as === "card") return;
  const said =
    noted?.as === "sent" && noted.text !== "" ? `${noted.text}\n${text}` : text;
  await noteOwnMessage(turnKey, tool, { as: "sent", text: said });
}

/** What a turn's tags say its tool's own message is, or undefined where none was noted. */
export function ownMessageOf(
  tags: Readonly<Record<string, string>> | undefined
): OwnMessageHow | undefined {
  if (tags?.[ownMessageTag] === undefined) return undefined;
  const how = tags[ownMessageHowTag];
  if (how === undefined) return { as: "sent", text: "" };
  try {
    return ownMessageHowSchema.safeParse(JSON.parse(how)).data;
  } catch {
    return undefined;
  }
}

/** A held card has gone, so a later word or the settle does not send it again. */
export async function noteOwnCardShown(turnKey: string, cardId: string) {
  await recordTurnProgress(db, turnKey, {
    tags: { [ownCardShownTag]: cardId },
  }).catch((cause: unknown) => {
    logFailure("trace", cause);
  });
}

/** Whether a card held for the turn's words is still to go. */
export function ownCardWaiting(
  tags: Readonly<Record<string, string>> | undefined
) {
  const how = ownMessageOf(tags);
  return how?.as === "card" && tags?.[ownCardShownTag] !== how.cardId;
}

/**
 * Whether a tool's own message reached the person this turn, where one reply holds (MG4, MW1): a
 * message it sent, or a held card once it has gone. Then that message is the turn's answer.
 */
export function ownMessageLanded(input: {
  readonly market: string;
  readonly tags: Readonly<Record<string, string>> | undefined;
}) {
  const how = ownMessageOf(input.tags);
  return (
    oneReplyIn(input.market) &&
    how !== undefined &&
    (how.as !== "card" || input.tags?.[ownCardShownTag] === how.cardId)
  );
}

/** Letters and digits alone, in any script, for finding one text inside another. */
function plainWords(text: string) {
  return text.toLowerCase().replaceAll(/[^\p{L}\p{N}]+/gu, "");
}

/**
 * Whether the message a tool sent already holds these closing words, shown by code (MW1): every
 * sentence of them is in it, letter for letter. Anything else it may or may not hold, so a reading
 * decides, or the words go.
 */
export function wordsHeldBy(sent: string, words: string) {
  const inSent = plainWords(sent);
  const pieces = words
    .split(/(?<=[.!?।。！？])\s+|\n+/u)
    .map(plainWords)
    .filter((piece) => piece !== "");
  return (
    inSent !== "" &&
    pieces.length > 0 &&
    pieces.every((piece) => inSent.includes(piece))
  );
}
