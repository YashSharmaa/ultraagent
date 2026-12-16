/**
 * Spoken replies (wave 4, D; decisions VR1 to VR8). Whether a turn's answer also goes as a voice
 * note, what that note says, and what language it is said in, all read by code from the person's
 * own words and the answer that has already passed the output guard. Nothing here asks a model,
 * so the note says nothing the text did not, and a setting is only ever changed by them. Pure.
 */
import type { RegistryView } from "../control-plane/registry/snapshot";
import { stemOf, isEveryday } from "../safety/saved-text";
import type { SpeechLanguage } from "../ports/voice";
import { isRomanisedHindi, languageKeyOf } from "./language";

/** Theirs to set. Left unset, a voice note gets one back and so does asking to hear it. */
export const voiceReplySettings = ["auto", "always", "never"] as const;
export type VoiceReplySetting = (typeof voiceReplySettings)[number];

/** Why a turn's answer goes as a voice note too, kept on the turn as a closed code. */
export type VoiceReplyReason = "asked" | "voice_in" | "always";

// Asking to hear it -----------------------------------------------------------------------------

/**
 * They asked to hear this answer, in English, Hinglish or Hindi. A pattern is enough here: what
 * it costs to be wrong is a voice note nobody asked for, or a text where one was wanted, and the
 * setting they can choose puts either right for good.
 */
const askedToHear: readonly RegExp[] = [
  // "send me a voice note", "reply with audio", "can you tell me in a voice message"
  /\b(?:send|reply|answer|respond|tell|explain|give|say|record)\b[^.?!\n]{0,30}\b(?:voice|audio)(?:\s+(?:note|message|msg|memo|reply|clip|version))?\b/iu,
  /\b(?:in|by|via|as)\s+(?:a\s+|an\s+)?(?:voice|audio)(?:\s+(?:note|message|msg|memo|reply))?\b/iu,
  /\b(?:out\s+loud|aloud)\b/iu,
  /\bread\s+(?:it|this|that)\s+(?:out|back|to\s+me)\b/iu,
  /\bsay\s+(?:it|this|that)\s+(?:out|back)\b/iu,
  /\b(?:let\s+me|can\s+i|could\s+i|i\s+want\s+to|i\s+wanna|i'?d\s+like\s+to)\s+hear\b/iu,
  /\b(?:voice|audio)\s+(?:note|message|msg|memo|reply)\s+(?:please|pls|plz)\b/iu,
  // Hinglish: "bol ke batao", "suna do", "voice note bhejo", "awaaz mein"
  /\b(?:bol\s*ke|bolke|bol\s*kar|bolkar)\s+(?:batao|bata|bataiye|sunao|suna|samjhao)\b/iu,
  /\b(?:sunao|sunaiye|suna\s*do|suna\s*dijiye|suna\s*de)\b/iu,
  /\b(?:voice|audio)\s+(?:note|message|msg|memo)\s+(?:bhejo|bhej\s*do|bhejna|bhejiye|bhej\s*de|karo|do)\b/iu,
  /\b(?:voice|audio|awaaz|awaz|aawaz|aavaaz)\s+(?:mein|me|main|mai)\b/iu,
  // Hindi in Devanagari
  /बोल\s*(?:के|कर)\s*(?:बताओ|बता|बताइए|सुनाओ|समझाओ)|सुनाओ|सुनाइए|सुना\s*दो|(?:आवाज़|आवाज|वॉइस|ऑडियो)\s*(?:में|मे)|(?:वॉइस|ऑडियो)\s*(?:नोट|मैसेज)\s*(?:भेजो|भेज\s*दो|भेजिए)/u,
];

/** "no voice notes", "don't read it out", "voice mat bhejo", "आवाज़ में नहीं". */
const saidNoToVoice: readonly RegExp[] = [
  /\b(?:don'?t|do\s+not|no|stop|never|without|not|no\s+more)\b[^.?!\n]{0,24}\b(?:voice|audio|aloud|out\s+loud)\b/iu,
  /\b(?:voice|audio|awaaz|awaz|aawaz)\b[^.?!\n]{0,24}\b(?:mat|nahi|nahin|nhi|band)\b/iu,
  /(?:आवाज़|आवाज|वॉइस|ऑडियो)[^।?!\n]{0,24}(?:मत|नहीं|बंद)/u,
];

export function asksToHear(words: string) {
  if (saidNoToVoice.some((pattern) => pattern.test(words))) return false;
  return askedToHear.some((pattern) => pattern.test(words));
}

function saysNoToVoice(words: string) {
  return saidNoToVoice.some((pattern) => pattern.test(words));
}

/**
 * Why this turn's answer goes as a voice note too, or nothing. What they say now wins over what
 * they set: "send me a voice note" from someone set to never gets one, and "no voice" from
 * someone set to always does not.
 */
export function voiceReplyReason(input: {
  readonly setting: VoiceReplySetting;
  /** A voice note of theirs was heard on this turn. */
  readonly sentVoiceNote: boolean;
  /** What they said on this turn, typed and heard, with nothing passed on or quoted. */
  readonly words: string;
}): VoiceReplyReason | undefined {
  if (saysNoToVoice(input.words)) return undefined;
  if (asksToHear(input.words)) return "asked";
  if (input.setting === "never") return undefined;
  if (input.setting === "always") return "always";
  return input.sentVoiceNote ? "voice_in" : undefined;
}

/** What the turn is told, so its words suit being heard and it never says it cannot send one. */
export function voiceReplyNote(
  prompts: RegistryView,
  reason: VoiceReplyReason | "unavailable"
) {
  return prompts.text(
    reason === "unavailable" ? "note/voice.unavailable" : "note/voice.reply"
  );
}

// What the note says ----------------------------------------------------------------------------

/** About 30 seconds of speech. Longer is a voice note nobody listens to the end of. */
export const spokenMaxChars = 480;

/** A link, which is read in the chat and never said aloud. */
const addressSource = String.raw`\b(?:https?:\/\/|www\.)\S+`;
/** A line that is nothing but a site's name, such as a source given under a weather report. */
const bareSitePattern = /^[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+(?:\/\S*)?$/u;
/** An emoji, a flag's letters, and the joiners and selectors that build one. */
const pictureSource = String.raw`(?:\p{Extended_Pictographic}|\p{Regional_Indicator}|\u{FE0F}|\u{200D}|\u{20E3})`;
const listMarker = /^\s*(?:[-*•▪◦·]|\d{1,2}[.)])\s+/u;
const endsASentence = /[.!?।。！？…:;]$/u;

function speakableLine(line: string) {
  // Made per call: a module-level /g pattern keeps its place between callers.
  const stripped = line
    .replace(listMarker, "")
    .replaceAll(new RegExp(addressSource, "giu"), "")
    // An emoji between two sentences is where a speaker pauses: "dila dunga 👍 Aur Meera".
    .replaceAll(
      new RegExp(
        String.raw`(?<=[\p{L}\p{N}])\s*(?:${pictureSource}+\s*)+\s(?=\p{Lu})`,
        "gu"
      ),
      ". "
    )
    .replaceAll(new RegExp(pictureSource, "gu"), "")
    .replaceAll(/[*_`#~>|]+/gu, " ")
    .replaceAll(/\s+/gu, " ")
    .trim()
    .replaceAll(/\s+([,.!?;:।])/gu, "$1");
  if (stripped === "" || bareSitePattern.test(stripped)) return undefined;
  // "Source:" with its address gone has nothing left to say. "Tomorrow:" before a list does.
  const hadAddress = new RegExp(addressSource, "iu").test(line);
  if (hadAddress && stripped.endsWith(":") && stripped.length < 30) {
    return undefined;
  }
  return endsASentence.test(stripped) ? stripped : `${stripped}.`;
}

const sentences = new Intl.Segmenter(undefined, { granularity: "sentence" });
const words = new Intl.Segmenter(undefined, { granularity: "word" });

/** Up to `limit` characters, ending on a whole word. */
function toWordEnd(text: string, limit: number) {
  let end = 0;
  for (const piece of words.segment(text)) {
    const next = piece.index + piece.segment.length;
    if (next > limit) break;
    if (piece.isWordLike) end = next;
  }
  return text.slice(0, end).trim();
}

/**
 * The answer as it can be heard: the same words, with no list marks, links, markup or emoji, cut
 * on a sentence once it would run past about 30 seconds. `cut` says something was left for the
 * chat. Nothing to say aloud, a reply that was only a link, is undefined.
 */
export function spokenForm(
  text: string,
  maxChars: number = spokenMaxChars
): { readonly text: string; readonly cut: boolean } | undefined {
  const whole = text
    .split("\n")
    .map(speakableLine)
    .filter((line) => line !== undefined)
    .join(" ");
  if (whole === "") return undefined;
  if (whole.length <= maxChars) return { text: whole, cut: false };
  let kept = "";
  for (const { segment } of sentences.segment(whole)) {
    if ((kept + segment).trim().length > maxChars) break;
    kept += segment;
  }
  kept = kept.trim();
  if (kept === "") {
    const head = toWordEnd(whole, maxChars);
    kept = head === "" ? "" : `${head}…`;
  }
  return kept === "" ? undefined : { text: kept, cut: true };
}

// What language it is said in -------------------------------------------------------------------

const scriptLanguages = [
  ["Devanagari", "hi"],
  ["Tamil", "ta"],
  ["Telugu", "te"],
  ["Bengali", "bn"],
  ["Gujarati", "gu"],
  ["Gurmukhi", "pa"],
  ["Kannada", "kn"],
  ["Malayalam", "ml"],
  ["Odia", "or"],
  ["Urdu", "ur"],
  ["Arabic", "ar"],
  ["Korean", "ko"],
  ["Japanese", "ja"],
  ["Chinese", "zh"],
  ["Thai", "th"],
  ["Hebrew", "he"],
  ["Greek", "el"],
  ["Cyrillic", "ru"],
] as const;

/**
 * What the spoken words are in, from the words themselves: the script they are written in, Hindi
 * in Latin letters (spoken as Hinglish, not read out as English), or a language written in Latin
 * letters that `languageKeyOf` reads. Undefined is English, or nothing anyone can tell.
 */
export function speechLanguageOf(text: string): SpeechLanguage | undefined {
  if (isRomanisedHindi(text)) {
    return { code: "hi", romanised: true, mixedWithEnglish: true };
  }
  const key = languageKeyOf(text);
  if (key === undefined) return undefined;
  const code =
    scriptLanguages.find(([script]) => script === key)?.[1] ??
    (/^[a-z]{2}$/u.test(key) ? key : undefined);
  return code === undefined ? undefined : { code };
}

// Setting it ------------------------------------------------------------------------------------

function plainWordsOf(text: string): readonly string[] {
  return (
    text
      .normalize("NFKC")
      .toLowerCase()
      .replaceAll(/['’]/gu, "")
      .match(/[\p{L}\p{M}\p{N}]+/gu) ?? []
  );
}

/**
 * Whether the words a model says are theirs were typed or said by them. Two words in that order,
 * or one they used that is not an everyday word. A forwarded message or a page saying "always
 * reply in voice" is not them saying it.
 */
export function saidByThem(said: string, own: string) {
  const saidWords = plainWordsOf(said);
  const ownWords = plainWordsOf(own);
  if (saidWords.length === 0 || ownWords.length === 0) return false;
  const ownStems = new Set(ownWords.map(stemOf));
  if (
    saidWords.some(
      (word) =>
        word.length >= 4 && !isEveryday(word) && ownStems.has(stemOf(word))
    )
  ) {
    return true;
  }
  if (saidWords.length < 2) return false;
  return ownWords.some((_, start) =>
    saidWords.every((word, offset) => ownWords[start + offset] === word)
  );
}
