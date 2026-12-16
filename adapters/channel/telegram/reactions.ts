/**
 * Telegram takes a fixed set of emoji as reactions, and a bot gets one per message.
 * The set is ReactionTypeEmoji in the Bot API, read on 2026-11-04.
 */
const telegramReactions: ReadonlySet<string> = new Set([
  "❤",
  "👍",
  "👎",
  "🔥",
  "🥰",
  "👏",
  "😁",
  "🤔",
  "🤯",
  "😱",
  "🤬",
  "😢",
  "🎉",
  "🤩",
  "🤮",
  "💩",
  "🙏",
  "👌",
  "🕊",
  "🤡",
  "🥱",
  "🥴",
  "😍",
  "🐳",
  "❤‍🔥",
  "🌚",
  "🌭",
  "💯",
  "🤣",
  "⚡",
  "🍌",
  "🏆",
  "💔",
  "🤨",
  "😐",
  "🍓",
  "🍾",
  "💋",
  "🖕",
  "😈",
  "😴",
  "😭",
  "🤓",
  "👻",
  "👨‍💻",
  "👀",
  "🎃",
  "🙈",
  "😇",
  "😨",
  "🤝",
  "✍",
  "🤗",
  "🫡",
  "🎅",
  "🎄",
  "☃",
  "💅",
  "🤪",
  "🗿",
  "🆒",
  "💘",
  "🙉",
  "🦄",
  "😘",
  "💊",
  "🙊",
  "😎",
  "👾",
  "🤷‍♂",
  "🤷",
  "🤷‍♀",
  "😡",
]);

/** The nearest thing in the set. What has no close match is left out, and gets skipped. */
const nearestReaction: ReadonlyMap<string, string> = new Map([
  ["😂", "🤣"],
  ["😆", "😁"],
  ["😄", "😁"],
  ["😃", "😁"],
  ["😀", "😁"],
  ["😊", "🥰"],
  ["♥", "❤"],
  ["💕", "🥰"],
  ["💖", "❤"],
  ["💗", "❤"],
  ["‼", "🔥"],
  ["❗", "🔥"],
  ["❓", "🤔"],
  ["✅", "👌"],
  ["✔", "👌"],
  ["🥳", "🎉"],
  ["🎊", "🎉"],
  ["😔", "😢"],
  ["😞", "😢"],
  ["😥", "😢"],
  ["👋", "🫡"],
  ["🤞", "🙏"],
]);

/** The tones triage can ask for, each with what a person would really put there. */
const toneReactions: ReadonlyMap<string, string> = new Map([
  ["like", "👍"],
  ["love", "❤"],
  ["laugh", "🤣"],
  // A heart on a thank-you, as a person would put (decision WV6).
  ["thanks", "❤"],
  ["celebrate", "🎉"],
  ["sad", "😢"],
  // A broken heart on grave news (decision SXSF-6), from the fixed set.
  ["grief", "💔"],
  // Not eyes, which ended up on almost everything (founder, 2026-11-08), and not fire or a party,
  // which would land badly on big news that is bad: a mind blown says "wow" either way (WV6).
  ["emphasize", "🤯"],
]);

/**
 * What says a message landed, or what it is about. The set has eyes, and nothing for a plane, an
 * alarm, an ear, a magnifier or a tick. Something being read gets eyes; a reminder gets the
 * writing hand, "noted", where iMessage has the alarm clock; a job done gets the OK hand where
 * iMessage has the tick; their job, which is not a task, gets nothing (decision WV6).
 */
const eyes = "👀";
const nearestForWork: ReadonlyMap<string, string> = new Map([
  ["listening", eyes],
  ["flight", eyes],
  ["data", eyes],
  ["reminder", "✍"],
  ["done", "👌"],
]);

export function reactionForTone(tone: string) {
  return toneReactions.get(tone) ?? (tone === "looking" ? eyes : undefined);
}

/** A subject with no emoji in Telegram's set, which comes down to the nearest it has. */
export function nearestWorkReaction(tone: string) {
  return nearestForWork.get(tone);
}

/** A presentation selector or a skin tone changes how an emoji looks, not which it is. */
function baseEmoji(emoji: string) {
  return emoji.replaceAll(/\p{Variation_Selector}|\p{Emoji_Modifier}/gu, "");
}

export function reactionFor(emoji: string) {
  const base = baseEmoji(emoji);
  if (telegramReactions.has(base)) return { emoji: base, exact: true };
  const nearest = nearestReaction.get(base);
  return nearest ? { emoji: nearest, exact: false } : undefined;
}
