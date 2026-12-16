/**
 * Which languages a voice note is likely to be in, from what is known before it is heard. A
 * transcriber takes this as a hint and not an order: on real generated clips a Hindi hint left
 * clean Tamil, Bengali and Spanish alone, and it changed little on clean Hindi either. It
 * earns its place on poor audio, where left alone the transcriber guesses English and makes
 * things up. So an English speaker keeps working under a Hindi hint, and a language nobody
 * has heard of here is never hinted at all.
 */
const scriptLanguages: readonly (readonly [RegExp, string])[] = [
  [/\p{Script=Devanagari}/u, "hi"],
  [/\p{Script=Tamil}/u, "ta"],
  [/\p{Script=Telugu}/u, "te"],
  [/\p{Script=Bengali}/u, "bn"],
  [/\p{Script=Gujarati}/u, "gu"],
  [/\p{Script=Kannada}/u, "kn"],
  [/\p{Script=Malayalam}/u, "ml"],
  [/\p{Script=Hangul}/u, "ko"],
  [/[\p{Script=Hiragana}\p{Script=Katakana}]/u, "ja"],
  [/\p{Script=Han}/u, "zh"],
  [/\p{Script=Thai}/u, "th"],
  [/\p{Script=Hebrew}/u, "he"],
  [/\p{Script=Greek}/u, "el"],
  [/\p{Script=Cyrillic}/u, "ru"],
];

/** Hindi written in Latin letters. Two of these together is not an accident of English. */
const hinglishWords = () =>
  /\b(?:hai|hain|hoon|kya|nahi|nahin|karo|karna|kuch|mujhe|tumhe|aap|bhai|yaar|achha|accha|thoda|bahut|batao|sakte|sakta|raha|rahi|lekin|kyun|kaise|mein|chalo|haan|arre)\b/giu;

const maxHints = 3;

/** Most likely first. Undefined when nothing is known, which is most of the world. */
export function voiceLanguageHints(input: {
  /** What this market's people mostly speak. Left out where there is no good guess. */
  readonly market?: readonly string[] | undefined;
  /** What they wrote lately, newest or oldest. */
  readonly recentWords: readonly string[];
}) {
  const words = input.recentWords.join("\n");
  const written = scriptLanguages.flatMap(([script, language]) =>
    script.test(words) ? [language] : []
  );
  const hinglish =
    (words.match(hinglishWords()) ?? []).length >= 2 ? ["hi"] : [];
  const hints = [
    ...new Set([...written, ...hinglish, ...(input.market ?? [])]),
  ].slice(0, maxHints);
  return hints.length > 0 ? hints : undefined;
}
