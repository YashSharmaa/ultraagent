/**
 * One of code's own lines in the language they wrote in (OH4, OH9). A reminder's "⏰ Done, set for
 * Sun 22 Nov, 9:00 am IST: ..." is built by code from the stored job, so the time they read is the
 * time it goes (W7); to a Hindi speaker it went in English. A model writes only the line's frame,
 * from the English frame alone and the language to write it in, with each of code's values left as
 * a slot. This checks the frame's shape before anything else may read it: every slot once; no digit,
 * brace, address, link or bare domain of its own; no weekday, month or time word that code can tell
 * in that language; and their script where they wrote in one. What the frame means is a typed
 * question beside this (`frameQuestion`), and only a frame that passes both is filled. Which
 * language they wrote in is `languageKeyOf`, as every other fixed line reads it. Pure.
 */
import { isScriptKey, languageKeyOf } from "./language";

/** A frame may be longer than the English, as Hindi is, but never a paragraph. */
const longestFrame = 240;

/** A slot, as `{{when}}`: made per call, since a /g pattern keeps its place between callers. */
const slots = () => /\{\{(\w+)\}\}/gu;

/** A frame's slots, in order: what code fills. */
export function slotsOf(frame: string) {
  return [...frame.matchAll(slots())].map((match) => match[1] ?? "");
}

/** The frame with its slots taken out, which is all the model wrote. */
function frameWords(frame: string) {
  return frame.replaceAll(slots(), " ").replaceAll(/\s+/gu, " ").trim();
}

/**
 * What each key `languageKeyOf` gives is written in, for the frame's request and for the day and
 * month names code can tell. A script is named with the language most written in it here: the key
 * holds nothing of what they wrote, so a Marathi line in Devanagari is framed in Hindi.
 */
const languages = {
  Devanagari: { name: "Hindi, in Devanagari script", locale: "hi" },
  Tamil: { name: "Tamil, in Tamil script", locale: "ta" },
  Telugu: { name: "Telugu, in Telugu script", locale: "te" },
  Bengali: { name: "Bengali, in Bengali script", locale: "bn" },
  Gujarati: { name: "Gujarati, in Gujarati script", locale: "gu" },
  Gurmukhi: { name: "Punjabi, in Gurmukhi script", locale: "pa" },
  Kannada: { name: "Kannada, in Kannada script", locale: "kn" },
  Malayalam: { name: "Malayalam, in Malayalam script", locale: "ml" },
  Odia: { name: "Odia, in Odia script", locale: "or" },
  Urdu: { name: "Urdu, in Urdu script", locale: "ur" },
  Arabic: { name: "Arabic, in Arabic script", locale: "ar" },
  Korean: { name: "Korean, in Hangul", locale: "ko" },
  Japanese: { name: "Japanese", locale: "ja" },
  Chinese: { name: "Chinese, in simplified characters", locale: "zh" },
  Thai: { name: "Thai, in Thai script", locale: "th" },
  Hebrew: { name: "Hebrew, in Hebrew script", locale: "he" },
  Greek: { name: "Greek, in Greek script", locale: "el" },
  Cyrillic: { name: "Russian, in Cyrillic script", locale: "ru" },
  hinglish: {
    name: "Hindi in Latin letters (Hinglish), not Devanagari and not English",
    locale: "en",
  },
  es: { name: "Spanish", locale: "es" },
  fr: { name: "French", locale: "fr" },
  pt: { name: "Portuguese", locale: "pt" },
  de: { name: "German", locale: "de" },
  it: { name: "Italian", locale: "it" },
} as const satisfies Readonly<
  Record<string, { readonly name: string; readonly locale: string }>
>;

/** What a key is written in, or undefined for one this does not know. */
function languageOf(key: string) {
  return Object.entries(languages).find(([name]) => name === key)?.[1];
}

/** What the frame's request names as the language to write in, or undefined for a key it lacks. */
export function frameLanguage(key: string) {
  return languageOf(key)?.name;
}

/** Every weekday's and month's name, long and short, in a locale, as `Intl` writes them. */
function calendarNames(locale: string) {
  const names = (options: Intl.DateTimeFormatOptions, count: number) => {
    try {
      const format = new Intl.DateTimeFormat(locale, {
        ...options,
        timeZone: "UTC",
      });
      // 2024-01-01 was a Monday: seven days from it, and the first of each month.
      return Array.from({ length: count }, (_, at) =>
        format.format(
          count === 7 ? Date.UTC(2024, 0, 1 + at) : Date.UTC(2024, at, 1)
        )
      );
    } catch {
      return [];
    }
  };
  return [
    ...names({ weekday: "long" }, 7),
    ...names({ weekday: "short" }, 7),
    ...names({ month: "long" }, 12),
    ...names({ month: "short" }, 12),
  ].map((name) => name.replaceAll(/[.]/gu, "").toLowerCase());
}

/** A word of a day, a date or a time that code can tell in this frame, or undefined. */
function timeWordIn(
  words: string,
  locale: string,
  timeWords: readonly string[]
) {
  const known = [
    ...calendarNames("en"),
    ...calendarNames(locale),
    ...timeWords.map((word) => word.toLowerCase()),
  ].filter((word) => word.length > 1);
  const lower = words.toLowerCase();
  const latinWords = new Set(lower.match(/\p{L}+/gu) ?? []);
  // In Latin letters a word stands on its own; in other scripts it may carry a case ending.
  return known.find((word) =>
    /^\p{Script=Latin}+$/u.test(word)
      ? latinWords.has(word)
      : lower.includes(word)
  );
}

/** Why a frame cannot be filled, as telemetry counts it, or undefined where it can. */
export type FrameRefusal =
  | "empty_or_long"
  | "slots"
  | "own_value"
  | "time_word"
  | "same_as_english"
  | "script";

/**
 * The model's frame where its shape is fit to fill, or why not. `english` is the frame it was given;
 * `language` is `languageKeyOf` of their words; `timeWords` are the words code itself writes times
 * with in that language (its status lines' today, tomorrow and parts of the day), which only code
 * may put in a line.
 */
export function frameChecked(input: {
  readonly frame: string;
  readonly english: string;
  readonly language: string;
  readonly timeWords?: readonly string[];
}): { readonly frame: string } | { readonly refused: FrameRefusal } {
  const frame = input.frame.trim().replaceAll(/^["“]|["”]$/gu, "");
  if (frame === "" || frame.length > longestFrame || frame.includes("\n")) {
    return { refused: "empty_or_long" };
  }
  const wanted = slotsOf(input.english);
  const given = slotsOf(frame);
  // Each of code's slots once, and none it did not ask for.
  if (
    given.length !== wanted.length ||
    wanted.some((slot) => given.filter((one) => one === slot).length !== 1)
  ) {
    return { refused: "slots" };
  }
  const words = frameWords(frame);
  // No number in any digits, brace, address, link or bare domain of its own: those are code's.
  if (
    /[\p{Nd}{}<>@]|https?:|www\.|\p{L}\.\p{L}/u.test(words) ||
    /[\p{L}\p{Nd}]\.(?:com|in|org|net|io|co|ai|app|me|uk|au|us)\b/iu.test(words)
  ) {
    return { refused: "own_value" };
  }
  const locale = languageOf(input.language)?.locale ?? "en";
  if (timeWordIn(words, locale, input.timeWords ?? []) !== undefined) {
    return { refused: "time_word" };
  }
  if (words.toLowerCase() === frameWords(input.english).toLowerCase()) {
    return { refused: "same_as_english" };
  }
  const read = languageKeyOf(words);
  // Their script, where they wrote in one; their Hindi in Latin letters, where they did. Another
  // language in Latin letters may not be another script.
  if (isScriptKey(input.language) || input.language === "hinglish") {
    return read === input.language ? { frame } : { refused: "script" };
  }
  return read !== undefined && isScriptKey(read)
    ? { refused: "script" }
    : { frame };
}

/** The frame with code's values in its slots, and undefined if one of them is not in the line. */
export function frameFilled(
  frame: string,
  values: Readonly<Record<string, string>>
) {
  const line = frame.replaceAll(
    slots(),
    (whole, slot: string) => values[slot] ?? whole
  );
  const kept = Object.values(values).every(
    (value) => value === "" || line.includes(value)
  );
  return kept && slotsOf(line).length === 0 ? line : undefined;
}
