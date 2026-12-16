/**
 * What happens to text the model produced and to a turn that ended, pure. Silence
 * is a valid outcome. An unexplained silence is not.
 */
import type { ReactionTone } from "../ports/channel";
import { composeBubbles } from "./style-guard";
import type { ComposedBubbles, PageSpent, BubbleCap } from "./style-guard";

export type ReplyPhase = "reply" | "narration";

export interface ReplyDeliveryInput {
  readonly phase: ReplyPhase;
  readonly text: string;
  /** Newest inbound message stored for this conversation. */
  readonly newestInboundId: bigint;
  /** Newest inbound message this turn was told about. */
  readonly turnInboundId: bigint;
  /** A status line already went out on this turn. */
  readonly narrationSent: boolean;
  /** They plainly asked for more than a text. See `asksForDepth`. */
  readonly depth?: boolean | undefined;
  /** A first bubble of this reply went out early, and the rest has what is left of the page. */
  readonly spent?: PageSpent | undefined;
  /** The shape a reply that did not ask for depth is held to (FRS1, `bubbleCap`). */
  readonly cap?: BubbleCap | undefined;
}

export type ReplyDeliveryDecision =
  | ({ readonly action: "deliver" } & ComposedBubbles)
  | {
      readonly action: "drop";
      readonly reason: "stale" | "empty" | "narration_already_sent";
    };

export function decideReplyDelivery(
  input: ReplyDeliveryInput
): ReplyDeliveryDecision {
  // The person has already moved on. The next turn answers everything together.
  if (input.newestInboundId > input.turnInboundId) {
    return { action: "drop", reason: "stale" };
  }
  const packed = composeBubbles(
    input.text,
    input.depth ? "depth" : "text",
    input.spent,
    input.cap
  );
  // A bubble with nothing to read in it, a "…" on a line of its own, is never one (PW6, as BST3).
  const composed = {
    ...packed,
    bubbles: packed.bubbles.filter(hasSomethingToRead),
  };
  if (composed.bubbles.length === 0) return { action: "drop", reason: "empty" };
  if (input.phase === "reply") return { action: "deliver", ...composed };
  // On the way to more work a person gets one short line, never a running commentary.
  if (input.narrationSent) {
    return { action: "drop", reason: "narration_already_sent" };
  }
  return { action: "deliver", bubbles: composed.bubbles.slice(0, 1) };
}

/**
 * A letter, a digit or an emoji: punctuation and space alone say nothing (BST3). A check of form,
 * no meaning read.
 */
export function hasSomethingToRead(text: string) {
  return /[\p{L}\p{N}\p{Extended_Pictographic}]/u.test(text);
}

/**
 * The bubbles that go out, ending with how to ask for whatever did not fit. `apart` makes it the
 * one offer after a shaped reply's bubbles, a bubble of its own (FRS1).
 */
export function withOverflowHint(
  composed: ComposedBubbles,
  hint: string,
  apart = false
) {
  const { bubbles, overflow } = composed;
  if (!overflow) return bubbles;
  return apart
    ? [...bubbles, hint]
    : [...bubbles.slice(0, -1), `${bubbles.at(-1) ?? ""}\n${hint}`];
}

/**
 * The emoji each reaction says, as a reply would echo it. A channel places its own for a tone; these
 * are what a model writes for the same thing, so the reply does not say it a second time (K11). A
 * thank-you is placed as a heart (Telegram's choice, WV6), so its heart is what comes out, not a 🙏
 * the channel never placed (KX21).
 */
const reactedEmoji: Readonly<Record<ReactionTone, string>> = {
  like: "👍",
  love: "❤♥💕💖💗🥰😍🫶",
  laugh: "😂🤣😆",
  emphasize: "‼❗🔥🤯",
  thanks: "❤♥",
  celebrate: "🎉🥳🎊🍾",
  sad: "😢😭💔",
  grief: "💔",
};

/**
 * A reply with the placed reaction's own emoji taken out (ruling K11, S22): "Congrats 🎉" after a
 * 🎉 on their message says the party twice. Read from the turn's `reacted` tag at the send; with no
 * tag nothing changes. Only the reply's opening paragraph, where the echo is, and never an indented
 * or quoted line or a code block, so a draft written for someone else keeps its marks; only the
 * emoji and the spaces beside it go, so nothing else of a line moves. Between two sentences the
 * tone's own stop keeps them apart: a "!" for a party or a laugh, a full stop for the rest, so a
 * heart on grief never turns "about your dad ❤️ Take your time" into "dad! Take" (KG11); a
 * Devanagari sentence gets "।" for a full stop, and a comma goes where the next starts small. A
 * reply that would be left empty is sent as it was (decision KX21).
 */
export function withoutReactedEmoji(text: string, tone: ReactionTone) {
  const family = String.raw`[${reactedEmoji[tone]}](?:️|‍|[\u{1F3FB}-\u{1F3FF}])*`;
  const blank = /\n[ \t]*\n/u.exec(text);
  const head = blank === null ? text : text.slice(0, blank.index);
  const tail = blank === null ? "" : text.slice(blank.index);
  if (/```|^(?: {2,}|\t|>)/mu.test(head)) return text;
  // A word may end in a mark (a Devanagari vowel sign), and still ends a sentence (KG11).
  const between = new RegExp(
    String.raw`(?<=[\p{L}\p{M}\p{N}])[ \t]*(?:${family}[ \t]*)+[ \t]+(?=\p{L})`,
    "gu"
  );
  const lively = tone === "celebrate" || tone === "laugh";
  const anywhere = new RegExp(String.raw`[ \t]*(?:${family})+[ \t]*`, "gu");
  const shown = head
    .replace(between, (found: string, at: number, whole: string) => {
      const next = whole.charAt(at + found.length);
      if (/\p{Ll}/u.test(next)) return ", ";
      if (lively) return "! ";
      return /\p{Script=Devanagari}/u.test(next) ? "। " : ". ";
    })
    .replace(anywhere, (found: string, at: number, whole: string) => {
      const before = whole.charAt(at - 1);
      const after = whole.charAt(at + found.length);
      return before === "" || before === "\n" || after === "" || after === "\n"
        ? ""
        : " ";
    });
  return shown.trim() === "" ? text : `${shown}${tail}`;
}

export type FailureKind =
  | "turn_failed"
  | "route_unavailable"
  | "empty_after_work"
  | "spend_ceiling";

/** Why a turn stopped short, when the reason is a person's spend ceiling. */
export const spendCeilingCode = "spend.ceiling";

export type TurnSettlement =
  | { readonly action: "none" }
  | { readonly action: "acknowledge" }
  | { readonly action: "apologize"; readonly kind: FailureKind };

/** Tools that only write down what someone told us, and come back with nothing to report. */
const notingTools =
  /^(?:set_time_zone|voice_replies|\w+__save_memory|\w+__correct_memory|\w+__remove_memory|personal_info__update)$/u;

/** A tool that only writes down what someone told us: memory, a time zone, a voice setting. */
export function onlyNotes(name: string) {
  return notingTools.test(name);
}

/** Every tool on a turn only wrote something down. */
export function onlyNotedSomething(toolNames: readonly string[]) {
  return (
    toolNames.length > 0 && toolNames.every((name) => notingTools.test(name))
  );
}

/**
 * Tools that only steer work already under way, answer it, or keep an offer: changing, stopping or
 * pausing a job, answering its question, an errand's control and its kept picks (ER3, ER6, ER9).
 */
const steeringTools =
  /^(?:adjust_task|cancel_task|answer_task|errand_control|offer_next|kept_results|eve__task_cancel)$/u;

/**
 * Tools that start work for later, change a setting, send a link or ask something back, and finish
 * nothing of theirs on the turn: a background job's start (its result comes later), a spend limit,
 * a consent, a link to connect an account or open a page of ours, and a question (XB4).
 */
const unfinishingTools =
  /^(?:start_task|set_spend_limits|change_consent|google-connect|google-disconnect|connect-account|disconnect-account|request_vault_setup|request_vault_import|request_memory_page|ask_question|ask_location|what_i_can_do|agent-email-handle|agent-email-allow|agent-email-remove)$/u;

/**
 * Some tool on the turn finished a task of theirs: an answer looked up, a page made, a reminder set,
 * a draft written. A turn that only noted, steered work already under way (XA4), started a job or
 * changed a setting finished none, so the speak-up question, which waits for a finished task and
 * points at it, waits on (SU9, decisions FI7 and XB4). A job's own result asks it when it lands.
 */
export function finishedATask(toolNames: readonly string[]) {
  return toolNames.some(
    (name) =>
      !notingTools.test(name) &&
      !steeringTools.test(name) &&
      !unfinishingTools.test(name)
  );
}

export interface TurnSettlementInput {
  readonly outcome: string;
  /** Machine code for the failure. Never user content. */
  readonly errorCode?: string | undefined;
  /** An answer reached the person on this turn. A status line alone is not one. */
  readonly delivered: boolean;
  /** A reply was dropped on purpose because a newer message arrived. */
  readonly droppedAsStale: boolean;
  /** Tools ran on this turn. */
  readonly workRan: boolean;
  /** All they did was write down what the person said. */
  readonly onlyNoted?: boolean | undefined;
  /** What they sent wants an answer, as `readMessage` reads it, with no model's say. */
  readonly neededWords?: boolean | undefined;
  /**
   * A background job started on this turn and its start was the reaction on their message (ONR5):
   * the job's hand-back is this turn's one reply, so its quiet is not work that came to nothing.
   */
  readonly startMarked?: boolean | undefined;
}

/**
 * The turn is over. Exactly one short honest line when it failed or when work ran
 * and nothing came of it. A quiet chat turn stays quiet, and a cancelled turn was
 * replaced by something newer that will answer. Writing down what someone said, and having
 * nothing to add, is not work coming to nothing: telling them that came back with nothing
 * useful would be false, and they do want to know it was heard. A cheap route answered a real
 * question with nothing 22 times in 200 in `pnpm eval:guard`, one of them about mixing two
 * medicines, so a model does not get to meet a question with silence either.
 */
export function decideTurnSettlement(
  input: TurnSettlementInput
): TurnSettlement {
  if (input.outcome === "cancelled" || input.droppedAsStale) {
    return { action: "none" };
  }
  if (input.errorCode === spendCeilingCode) {
    return { action: "apologize", kind: "spend_ceiling" };
  }
  if (input.outcome === "failed") {
    return {
      action: "apologize",
      kind:
        input.errorCode === "chain.empty" ? "route_unavailable" : "turn_failed",
    };
  }
  if (input.outcome !== "completed") {
    return { action: "apologize", kind: "turn_failed" };
  }
  if (input.startMarked === true) return { action: "none" };
  if (input.workRan && !input.delivered) {
    return input.onlyNoted
      ? { action: "acknowledge" }
      : { action: "apologize", kind: "empty_after_work" };
  }
  if (input.neededWords === true && !input.delivered) {
    return { action: "apologize", kind: "empty_after_work" };
  }
  return { action: "none" };
}
