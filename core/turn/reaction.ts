/**
 * What a reaction means, pure. A tapback on our message says something about it, and
 * that is all: it does not start a turn or wake a model. The one exception is a person
 * answering an approval we put in front of them, which is what a thumbs-up is for.
 */
import { normalizedRequest } from "./onboarding";

export type ReactionDecision =
  | { readonly action: "ignore"; readonly reason: string }
  | { readonly action: "signal"; readonly tag: string }
  | {
      readonly action: "answer";
      readonly interactionId: string;
      readonly answer: "approve" | "deny";
    }
  /**
   * A reaction that asks for something (decision BD4): one question with buttons, never a commit.
   * `remind` and `watch` land on any message of theirs or ours; `stop` only on a job's card.
   */
  | {
      readonly action: "shortcut";
      readonly shortcut: "remind" | "watch";
      readonly on: "ours" | "theirs";
    }
  | {
      readonly action: "shortcut";
      readonly shortcut: "stop";
      readonly taskId: string;
    }
  /** A thumbs down on "Sending in 20 s." takes the send back while it still can (BD3). */
  | { readonly action: "undo"; readonly holdId: string };

/** What a reaction can ask for (BD4). */
type ReactionShortcut = "remind" | "watch" | "stop";

/**
 * The few reactions that ask for something, in a closed map. iMessage takes any emoji, so the alarm
 * clock, the bell, the eyes and the cross mark are there. Telegram's set has neither a clock nor a
 * cross, so its nearest are the writing hand ("note it") and the sleeping face ("snooze"), the eyes,
 * and nothing for a stop, which its card's [Stop] already is.
 */
const shortcutByEmoji: ReadonlyMap<string, ReactionShortcut> = new Map([
  ["⏰", "remind"],
  ["⏲", "remind"],
  ["⏱", "remind"],
  ["🔔", "remind"],
  ["✍", "remind"],
  ["😴", "remind"],
  ["👀", "watch"],
  ["❌", "stop"],
  ["✖", "stop"],
  ["🛑", "stop"],
  ["⛔", "stop"],
]);

/** A presentation selector or a skin tone changes how an emoji looks, not which it is. */
function baseEmoji(emoji: string) {
  return emoji.replaceAll(/\p{Variation_Selector}|\p{Emoji_Modifier}/gu, "");
}

export function shortcutOf(emoji: string) {
  return shortcutByEmoji.get(baseEmoji(emoji));
}

/** The key a send that can still be taken back goes out under (BD3). See `agent/lib/messaging/undo.ts`. */
const undoKeyPattern = /^undo:(?<hold>[0-9a-f-]{36})$/u;

/** A job's card, under whichever message it is on now (LM5): `task:<root id>:status:card`. */
const jobCardKeyPattern = /^task:(?<task>[0-9a-f-]{36}):status:card(?::\d+)?$/u;

/** How long a tapback can answer what we asked. Past this they need to be asked again. */
export const reactionAnswerWindowMs = 60 * 60 * 1000;

/** The key a question sent to the thread goes out under. See `askInThread`. */
export const askKeyPattern = /:ask:(?<interaction>.+)$/u;

const tagByEmoji: ReadonlyMap<string, string> = new Map([
  ["👍", "like"],
  ["👎", "dislike"],
  ["❤️", "love"],
  ["❤", "love"],
  ["😂", "laugh"],
  ["‼️", "emphasize"],
  ["‼", "emphasize"],
  ["❓", "question"],
]);

/** Skin tones arrive as a custom emoji, and mean the same thumb. */
function answerOf(emoji: string) {
  if (emoji.startsWith("👍")) return "approve" as const;
  if (emoji.startsWith("👎")) return "deny" as const;
  return undefined;
}

/** Yes, and there is no other way to read it. */
const plainYes: ReadonlySet<string> = new Set([
  "yes",
  "y",
  "yeah",
  "yep",
  "yup",
  "go ahead",
  "yes go ahead",
  "ok go ahead",
  "okay go ahead",
  "sure go ahead",
  "do it",
  "yes do it",
  "ok do it",
  "okay do it",
  "go for it",
  "yes go for it",
  "approve",
  "approve it",
  "approved",
  "yes approve",
  "yes approve it",
  "confirm",
  "confirm it",
  "confirmed",
  "yes confirm",
  "save it",
  "yes save it",
]);
/**
 * What someone also says to end a sentence. It answers something they can undo. Whether it may
 * answer something they cannot, such as money, is the founder's to decide, so until then it
 * does not: see section 8 of the architecture.
 */
const nodOfYes: ReadonlySet<string> = new Set(["ok", "okay", "sure"]);
const typedNo: ReadonlySet<string> = new Set([
  "no",
  "n",
  "nope",
  "don't",
  "dont",
  "do not",
  "don't do it",
  "dont do it",
  "do not do it",
  "cancel",
  "cancel it",
  "deny",
  "denied",
  "decline",
]);
const oneThumb = /^(?:👍|👎)[\u{1F3FB}-\u{1F3FF}]?\uFE0F?$/u;

/**
 * A whole message that says yes or no to an approval, which is all a channel with no buttons
 * has. Anything more than this is them saying something, and that is a model's to read. English
 * only, like the other lists that act with no model, so a yes in another language is a message.
 */
export function approvalAnswerIn(text: string) {
  const trimmed = text.trim();
  if (oneThumb.test(trimmed)) return answerOf(trimmed);
  const said = normalizedRequest(text);
  if (plainYes.has(said) || nodOfYes.has(said)) return "approve" as const;
  if (typedNo.has(said)) return "deny" as const;
  return undefined;
}

/** Whether that yes is one for something that cannot be undone. A thumb means it. */
export function isPlainYes(text: string) {
  const trimmed = text.trim();
  return oneThumb.test(trimmed) || plainYes.has(normalizedRequest(text));
}

export function decideReaction(input: {
  readonly op: "add" | "remove";
  readonly emoji: string;
  /** Whether what carried this proves who sent it. */
  readonly senderProven: boolean;
  /** Whether the person reacting is the one this conversation belongs to. */
  readonly senderIsOwner: boolean;
  /** Our message it landed on, when it landed on one of ours. */
  readonly target?:
    | {
        readonly idempotencyKey: string | null;
        readonly sentAt: number;
      }
    | undefined;
  /** Their own message it landed on, when it landed on one of theirs (BD4). */
  readonly theirs?: { readonly sentAt: number } | undefined;
  /** Whether a reaction may ask for something here: the market has shortcuts on (BD4). */
  readonly shortcuts?: boolean | undefined;
  readonly now: number;
}): ReactionDecision {
  const { target } = input;
  if (!target && !input.theirs) {
    return { action: "ignore", reason: "not_on_our_message" };
  }
  if (!input.senderIsOwner)
    return { action: "ignore", reason: "not_the_owner" };
  if (input.op === "remove") return { action: "signal", tag: "removed" };
  const tag = tagByEmoji.get(input.emoji) ?? "other";
  const key = target?.idempotencyKey ?? "";
  const answer = answerOf(input.emoji);
  // A no to a send still waiting is the one thing a thumbs down does there (BD3).
  const hold = undoKeyPattern.exec(key)?.groups?.hold;
  const shortcut = shortcutOf(input.emoji);
  if (
    hold !== undefined &&
    input.senderProven &&
    (answer === "deny" || shortcut === "stop")
  ) {
    return { action: "undo", holdId: hold };
  }
  const interactionId = askKeyPattern.exec(key)?.groups?.interaction;
  if (
    target &&
    interactionId &&
    answer &&
    input.senderProven &&
    input.now - target.sentAt <= reactionAnswerWindowMs
  ) {
    return { action: "answer", interactionId, answer };
  }
  if (
    shortcut !== undefined &&
    input.shortcuts === true &&
    input.senderProven
  ) {
    if (shortcut === "stop") {
      const task = jobCardKeyPattern.exec(key)?.groups?.task;
      if (task !== undefined) {
        return { action: "shortcut", shortcut: "stop", taskId: task };
      }
    } else if (interactionId === undefined) {
      return {
        action: "shortcut",
        shortcut,
        on: target ? "ours" : "theirs",
      };
    }
  }
  return { action: "signal", tag };
}
