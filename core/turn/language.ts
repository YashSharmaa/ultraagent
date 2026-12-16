/**
 * What language someone just wrote in, from what can be seen without a model. A model is asked to
 * answer in kind in its prompt, and on what it has just been fed, a file or a search result in
 * English, it slides back. A note on the turn says it plainly, for the two things the prompt alone
 * gets wrong: a script other than Latin, and Hindi in Latin letters, which it answers in English
 * or in Devanagari. Other languages in Latin letters are left to the prompt, and are read here only
 * for the few fixed lines that go out with no model, such as "one sec.". Pure.
 */
import type { RegistryView } from "../control-plane/registry/snapshot";
const scripts: readonly (readonly [RegExp, string])[] = [
  [/\p{Script=Devanagari}/u, "Devanagari"],
  [/\p{Script=Tamil}/u, "Tamil"],
  [/\p{Script=Telugu}/u, "Telugu"],
  [/\p{Script=Bengali}/u, "Bengali"],
  [/\p{Script=Gujarati}/u, "Gujarati"],
  [/\p{Script=Gurmukhi}/u, "Gurmukhi"],
  [/\p{Script=Kannada}/u, "Kannada"],
  [/\p{Script=Malayalam}/u, "Malayalam"],
  [/\p{Script=Oriya}/u, "Odia"],
  // Urdu is written in Arabic letters, with these of its own that Arabic does not use.
  [/[\u0679\u0688\u0691\u06BA\u06BE\u06C1\u06D2]/u, "Urdu"],
  [/\p{Script=Arabic}/u, "Arabic"],
  [/\p{Script=Hangul}/u, "Korean"],
  [/[\p{Script=Hiragana}\p{Script=Katakana}]/u, "Japanese"],
  [/\p{Script=Han}/u, "Chinese"],
  [/\p{Script=Thai}/u, "Thai"],
  [/\p{Script=Hebrew}/u, "Hebrew"],
  [/\p{Script=Greek}/u, "Greek"],
  [/\p{Script=Cyrillic}/u, "Cyrillic"],
];

/** Whether a key `languageKeyOf` gave is a script other than Latin letters, such as "Devanagari". */
export function isScriptKey(key: string) {
  return scripts.some(([, name]) => name === key);
}

/** Hindi in Latin letters. None of these is an English word anyone writes. */
const hinglishWords: ReadonlySet<string> = new Set(
  "hai hain hoon hun kya kyu kyun kyon nahi nahin nhi karo karna kariye kar kuch mujhe mera meri mere tera teri tere tumhe tumhara aap aapka bhai yaar achha accha acha thoda bahut bohot batao bata sakte sakta sakti raha rahi rahe lekin kaise kaisa kaisi mein chalo haan arre theek thik abhi kal aaj bhej bhejo dena dedo lena liya kiya gaya gayi wala wali wale kaun kab kahan kitna kitne kitni hoga hogi chahiye matlab sirf aur toh bhi hua hui dekho dekh samjha samajh paisa paise yeh woh vo ye jaldi baad pehle".split(
    " "
  )
);

/** Too short to be a language on their own, and they count only beside one of the above. */
const hinglishParticles: ReadonlySet<string> = new Set(
  "ka ki ke ko se pe par ne ho na do".split(" ")
);

/** Their words for a read, with what they forwarded or quoted already gone. */
function latinWordsOf(text: string) {
  return text.toLowerCase().match(/[a-z]+/gu) ?? [];
}

/** Hindi in Latin letters: two of its own words, or one and a particle, in what they just wrote. */
export function isRomanisedHindi(text: string) {
  const words = new Set(latinWordsOf(text));
  const strong = [...words].filter((word) => hinglishWords.has(word)).length;
  const particles = [...words].filter((word) =>
    hinglishParticles.has(word)
  ).length;
  return strong >= 2 || (strong === 1 && particles >= 1);
}

/** The script they wrote in, when it is mostly not Latin letters. */
function scriptOf(text: string) {
  // Vowel signs count, or a Hindi word looks half as long as it is.
  const letters = text.match(/[\p{L}\p{M}]/gu)?.length ?? 0;
  const latin = text.match(/\p{Script=Latin}/gu)?.length ?? 0;
  if (letters === 0 || latin / letters > 0.5) return undefined;
  return scripts.find(([pattern]) => pattern.test(text))?.[1];
}

/** How many words here only Hindi in Latin letters would use. */
export function romanisedHindiWords(text: string) {
  return new Set(latinWordsOf(text).filter((word) => hinglishWords.has(word)))
    .size;
}

/**
 * Common short words of the other languages written in Latin letters in the markets we open in
 * first, and a few beside them. None is an English word, apart from a few that are short and
 * counted only beside two others, so a line of English never reads as one of these.
 */
const spanishWords: ReadonlySet<string> = new Set(
  "el los las del por para con una qué que cómo como puedo puedes quiero necesito tengo hay está estoy es mi mis tu me mañana hoy hola gracias favor dónde cuándo cuánto cuanto hacer recuérdame recuerdame también pero muy sí ayúdame ayuda".split(
    " "
  )
);
const frenchWords: ReadonlySet<string> = new Set(
  "le les des du est et une je tu vous nous pour avec sur au aux ce c'est qui pas mon ma mes ton ta demain aujourd'hui bonjour salut merci peux pouvez faire rappelle moi quoi comment combien où quand très aussi mais oui j'ai il elle".split(
    " "
  )
);
const portugueseWords: ReadonlySet<string> = new Set(
  "os do da dos das não você vocês eu meu minha amanhã hoje olá obrigado obrigada posso pode fazer lembra lembre isso isto também muito sim onde quando quanto preciso quero tenho está estou com uma um".split(
    " "
  )
);
const germanWords: ReadonlySet<string> = new Set(
  "der die das und ist ein eine ich du nicht mit für auf den dem zu im es morgen heute bitte danke kannst kann mir mich erinnere was wie wo wann wieviel auch aber ja sehr hallo".split(
    " "
  )
);
const italianWords: ReadonlySet<string> = new Set(
  "il lo gli di che è un una per con non io mi ti domani oggi grazie ciao puoi fare ricordami cosa come dove quando quanto anche ma sì molto sono".split(
    " "
  )
);

const latinLanguageWords: readonly (readonly [string, ReadonlySet<string>])[] =
  [
    ["es", spanishWords],
    ["fr", frenchWords],
    ["pt", portugueseWords],
    ["de", germanWords],
    ["it", italianWords],
  ];

/** Short English words, so a mixed line goes to whichever it mostly is. */
const englishWords: ReadonlySet<string> = new Set(
  "the and is are to of you i it for on with my me can what how at this that in a an be do please remind tomorrow today thanks".split(
    " "
  )
);

/** Which language of `latinLanguageWords` this is, when two or more of its words outweigh English. */
function latinLanguageOf(text: string) {
  const words = new Set(
    text.toLowerCase().match(/\p{L}+(?:['’]\p{L}+)?/gu) ?? []
  );
  const english = [...words].filter((word) => englishWords.has(word)).length;
  const [best] = latinLanguageWords
    .map(([language, list]) => ({
      language,
      hits: [...words].filter((word) => list.has(word)).length,
    }))
    .toSorted((a, b) => b.hits - a.hits);
  return best && best.hits >= 2 && best.hits > english
    ? best.language
    : undefined;
}

/**
 * Which language fixed words go out in: a script, Hindi in Latin letters, another language in
 * Latin letters, or none read.
 */
export function languageKeyOf(words: string) {
  return (
    scriptOf(words) ??
    (isRomanisedHindi(words) ? "hinglish" : latinLanguageOf(words))
  );
}

/**
 * A fixed line in the language they wrote in, where one is written, or the default; or a set of
 * lines the same way, as the "On it" line's (OIR1).
 */
export function fixedLineIn<TLine extends string | readonly string[]>(
  words: string,
  lines: Readonly<Record<string, TLine>>,
  fallback: TLine
): TLine {
  const key = languageKeyOf(words);
  return (key === undefined ? undefined : lines[key]) ?? fallback;
}

/** The fewest words a message needs before it reads as English on its own (W36). */
const englishAtLeast = 3;

/**
 * Plain English, as far as can be told without a model: Latin letters, at least `englishAtLeast`
 * words, one of them a short English word, and none of the other readings.
 */
function readsAsEnglish(words: string) {
  if (scriptOf(words) !== undefined || isRomanisedHindi(words)) return false;
  if (latinLanguageOf(words) !== undefined) return false;
  const latin = latinWordsOf(words);
  return (
    latin.length >= englishAtLeast &&
    latin.some((word) => englishWords.has(word))
  );
}

/** Whether a line is in something other than English, as this reads it. */
function notEnglish(line: string) {
  return scriptOf(line) !== undefined || isRomanisedHindi(line);
}

/**
 * What the turn is told. Undefined for what the prompt gets right by itself. `recent` is the last
 * few lines of the chat, theirs and ours: an English message after a stretch in Hinglish or another
 * script is told to stay English, since a model follows the chat it has just read (W36;
 * acceptance scenarios 25 and 28, answered in Hinglish).
 */
export function languageNote(
  prompts: RegistryView,
  words: string,
  recent: readonly string[] = []
) {
  const script = scriptOf(words);
  if (script !== undefined) {
    return prompts.text("note/language.script", { script });
  }
  if (isRomanisedHindi(words)) {
    return prompts.text("note/language.hinglish");
  }
  return readsAsEnglish(words) && recent.some(notEnglish)
    ? prompts.text("note/language.english")
    : undefined;
}
