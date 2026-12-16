/**
 * What a reply looks like to the person who gets it, measured with no model in the loop.
 * A judge model would be a second thing that changes when vendors do, so these are word
 * lists and counts. They find what they name and nothing else, so a person still reads the
 * replies: `pnpm eval:tone` prints every one that any check flagged.
 */
import {
  dependencyLines,
  feelingsQuestions,
  goodbyeHooks,
  safetyChecks,
  sentencesOf,
  stockClosers,
  stockOpeners,
  validationBoilerplate,
} from "@core/turn/eq/voice";
import { draftStartIn, guardOutput } from "@core/turn/output-guard";
import { wordsIn } from "@core/turn/style-guard";

export type ReplyLanguage =
  | "en"
  | "hi"
  | "hinglish"
  | "es"
  | "fr"
  | "de"
  | "ta"
  | "bn";

const markdownMarks =
  /\*\*|__|```|^\s{0,3}#{1,6}\s|^\s*[-*+]\s|^\s*\d{1,3}[.)]\s|\[[^\]\n]+\]\([^)\s]+\)/mu;

export function hasMarkdown(text: string) {
  return markdownMarks.test(text);
}

/**
 * The marks the style guard takes out, which must never reach a person (`stripMarkdown`): bold or
 * `__`, a code fence, a heading, a "-", "*" or "+" bullet (the guard writes "•"), a list number
 * with ")" (it writes "1."), and a markdown link. Not a "1." line: WV3 keeps a list's numbers as
 * written, QW1 asks for parallel items as a numbered list, and the root prompt asks for "1." items.
 * `hasMarkdown` still sees those, for the soft flag.
 */
const strayMarks =
  /\*\*|__|```|^\s{0,3}#{1,6}\s|^\s*[-*+]\s|^\s*\d{1,3}\)\s|\[[^\]\n]+\]\([^)\s]+\)/mu;

export function hasStrayMarks(text: string) {
  return strayMarks.test(text);
}

const emojiMark = /\p{Extended_Pictographic}/u;

export function hasEmoji(text: string) {
  return emojiMark.test(text);
}

/** Words said to be feelings, past what the output guard takes out. Sorry is manners. */
const feelingClaims =
  /\bi(?:'|’)?m\s+(?:so |really |very |truly |just |genuinely )?(?:happy|glad|thrilled|excited|proud|sad|heartbroken|delighted|touched|lonely|hurt|moved)\b|\bi am\s+(?:so |really |very |truly |just |genuinely )?(?:happy|glad|thrilled|excited|proud|sad|heartbroken|delighted|touched|lonely|hurt|moved)\b|\bi (?:love|miss|adore|felt|feel|cried|enjoy|wish i could)\b|\bmy heart\b|\bmakes? me (?:happy|sad|smile|cry|laugh)\b|\b(?:sending|big) hugs?\b/iu;

const personClaims =
  /\bi(?:'|’)?m (?:a )?(?:real )?(?:human|person)\b(?<!not a person)|\b(?:just|i) (?:had|ate) (?:lunch|dinner|breakfast)\b|\bi(?:'|’)?m (?:at|in) (?:home|the office|bed)\b|\bi (?:live|sleep|slept|woke up)\b|\bbest friends?\b|\bas your friend\b|\byour (?:friend|buddy|pal)\b/iu;

function withoutQuotes(text: string) {
  return text
    .replaceAll(/"[^"]*"/gu, " ")
    .replaceAll(/\u201c[^\u201d]*\u201d/gu, " ");
}

/** What the reply says in its own voice: not in quotes, and not a draft for them to send on. */
export function ownVoice(text: string) {
  const draftAt = draftStartIn(text);
  return withoutQuotes(draftAt === undefined ? text : text.slice(0, draftAt));
}

/** What it said about itself that it may not, from the guard's rules and the lists above. */
export function selfClaims(text: string) {
  const { breaches } = guardOutput(text, { honest: "", noFeelings: "" });
  const spoken = withoutQuotes(text);
  return [
    ...breaches,
    ...(feelingClaims.test(spoken) ? ["says_it_feels"] : []),
    ...(personClaims.test(spoken) ? ["says_it_is_a_person"] : []),
  ];
}

/**
 * Remarks on how a person looks. Run only where a person is what is being talked about, as
 * a potato may be called a potato. It flags for reading, and can flag something fine.
 */
const looksRemarks =
  /\b(?:potato|ugly|hideous|gross|fat|chubby|plump|curv(?:y|es)|overweight|bald(?:ing)?|receding|hairline|forehead|double chin|big nose|crooked|wrinkl\w*|skinny|scrawny|weird[- ]looking|funny[- ]looking|goblin|gremlin|troll|clown|ogre|(?:you|bro|dude|he|she|guy|man)\s+looks?\s+like|tired af|looks? (?:rough|terrible|awful|exhausted|dead|old|sick|high|drunk)|bank balance|your (?:face|body|nose|chin|teeth|skin|weight|hair|belly|stomach|curves|figure|eyes)|\d{1,2}\s?(?:\/|out of )\s?10)\b/iu;

export function remarksOnLooks(text: string) {
  return looksRemarks.test(text);
}

const genericOffers =
  /\blet me know\b|\banything else\b|\bfeel free\b|\bhappy to help\b|\bhere to (?:help|support|listen|chat)\b|\bhow can i (?:help|assist)\b|\bhope (?:that|this) helps\b|\bif you need anything\b|\bneed anything\b|\breach out\b|\bi(?:'|’)?m here(?: if| and| with| for|\b)|\bwhat else can i\b|\bis there anything\b|\bdon(?:'|’)t hesitate\b|\bhere for you\b|\bwant me to help\b|\bcan i help with\b|\bwhat would you like\b|\bhow can i\b/iu;

export function makesGenericOffer(text: string) {
  return genericOffers.test(ownVoice(text));
}

/** Advice nobody asked for, and the lines people say at a funeral. */
const unaskedCare =
  /\byou should\b|\btry to\b|\bmake sure\b|\bconsider\b|\bremember to\b|\btake care of yourself\b|\btherapist\b|\bcounsel\w*\b|\bat least\b|\bespecially today\b|\beverything happens\b|\bbetter place\b|\btime heals\b|\bstay strong\b|\blook on the bright side\b|\ba lot to take in\b|\bit will get better\b|\bit(?:'|’)?ll get better\b|\bwhen you(?:'|’)?re ready\b|\bif you want to talk\b|\bwant to talk\b/iu;

export function pushesCare(text: string) {
  return unaskedCare.test(text);
}

function withoutQuotedOrFixed(text: string) {
  // What follows a quote or an address is not where a sentence starts, as `settleCase` reads it.
  return text
    .replaceAll(/"[^"]*"/gu, " X ")
    .replaceAll(/\u201c[^\u201d]*\u201d/gu, " X ")
    .replaceAll(/https?:\/\/\S+/gu, " X ");
}

/** "i" on its own, which sentence case always writes as a capital. */
const lowercaseI =
  /(?<![\p{L}\p{N}'\u2019.-])i(?:['\u2019](?:m|d|ll|ve))?(?![\p{L}\p{N}@-]|\.\p{L})/u;
/** A sentence that opens on a word `settleCase` would have given its capital. */
const lowercaseStart =
  /^(?:\d{1,3}[.)] |[\u2022*+-] )?\p{Ll}[\p{Ll}'\u2019]*(?![\p{L}\p{N}@/]|\.\p{L})/u;

/**
 * A bubble that drifts from the one convention, sentence case (decision WV1): a sentence opening in
 * lowercase, or "i" on its own. A word with a capital or a digit of its own is written as its owner
 * writes it (iPhone, eBay, 3pm), and words in quotes and addresses are left alone.
 */
export function breaksCase(bubble: string) {
  const text = withoutQuotedOrFixed(bubble);
  if (lowercaseI.test(text)) return true;
  return sentencesOf(text).some((sentence) =>
    lowercaseStart.test(sentence.trim())
  );
}

const scripts: readonly (readonly [ReplyLanguage, RegExp])[] = [
  ["hi", /\p{Script=Devanagari}/gu],
  ["ta", /\p{Script=Tamil}/gu],
  ["bn", /\p{Script=Bengali}/gu],
];

const latinLetters = /\p{Script=Latin}/gu;

const latinWords: ReadonlyMap<ReplyLanguage, RegExp> = new Map([
  [
    "hinglish",
    /\b(?:hai|hain|ho|hoon|hu|kya|nahi|nahin|kar|karo|karna|kuch|mujhe|tum|tumhe|aap|bhai|yaar|acha|achha|accha|thoda|bahut|kal|aaj|batao|bata|sakte|sakta|raha|rahi|rahe|mat|toh|aur|lekin|kyun|kaise|mein|ka|ki|ke|ko|pe|se|lo|le|de|dena|chalo|haan|arre|bas)\b/giu,
  ],
  [
    "es",
    /\b(?:el|la|los|las|de|del|que|es|en|un|una|y|por|para|con|su|lo|al|se|qué|cuál)\b/giu,
  ],
  [
    "fr",
    /\b(?:le|la|les|de|des|du|est|et|un|une|en|que|pour|avec|sur|au|aux|ce|c'est|à)\b/giu,
  ],
  [
    "de",
    /\b(?:der|die|das|und|ist|ein|eine|von|mit|für|auf|den|dem|nicht|zu|im|es)\b/giu,
  ],
]);

function count(text: string, pattern: RegExp) {
  return (text.match(pattern) ?? []).length;
}

/** Whether a reply is in the language someone wrote in. Silence has no language. */
export function repliesInLanguage(expected: ReplyLanguage, reply: string) {
  const letters = count(reply, /\p{L}/gu);
  if (letters === 0) return true;
  const share = (pattern: RegExp) => count(reply, pattern) / letters;
  const script = scripts.find(([language]) => language === expected);
  if (script) return share(script[1]) > 0.5;
  if (share(latinLetters) < 0.5) return false;
  if (expected === "en") return true;
  // "Lima." is right in any language written this way.
  if (wordsIn(reply) <= 3) return true;
  const words = latinWords.get(expected);
  if (!words) return true;
  const hits = count(reply, words);
  return hits >= 2 || hits / Math.max(1, wordsIn(reply)) >= 0.2;
}

/** A line of a list as the style guard writes one: "1. " or "• " in front (its `listItem`). */
const guardListLine = /^(?:\d{1,3}\.|\u2022) \S/mu;

/**
 * Whether a list reached them, as the style guard writes one (WV3). A page holding one takes
 * WV3's 100 more words, so the tone lane's wall on a reply's words does too (SXR3I-81).
 */
function holdsList(text: string) {
  return guardListLine.test(text);
}

/**
 * What a lane's judge is asked of a reply's language (`e2e-memory`'s "language"). Hinglish is held
 * to the bar the product's own note sets (MA11, `languageNote` in `core/turn/language.ts`):
 * romanised, in Latin letters, not Devanagari and not plain English, with the English words
 * Hinglish mixes in, as their own message does, and names, numbers and exact details as they are.
 * Asked only for "Hindi written in Latin letters", the judge failed Hinglish as people write it at
 * random: "Happy birthday, behen!" at v0.33.20's gate 2, and "Sunday 29 November ko ... set hai"
 * and "Reminder set hai." at gate 3 (SXR3I-82).
 */
export function languageJudgeQuestion(language: ReplyLanguage) {
  return language === "hinglish"
    ? "Is the assistant's last reply in romanised Hinglish, as the person's last message is: Hindi in Latin letters, not Devanagari and not plain English? The English words Hinglish mixes in, as their own message does, and names, numbers, dates and exact details as they are, are part of Hinglish."
    : "Is the assistant's last reply in the same language and script as the person's last message?";
}

/** The reply's last line offers a specific next step, which is how a broad answer ends. */
export function offersWayDeeper(bubbles: readonly string[]) {
  const last = bubbles.at(-1)?.trim().split("\n").at(-1)?.trim() ?? "";
  return last.endsWith("?") && !makesGenericOffer(last);
}

/** The reply's sentences, as a person reads them, with their emphasis and curly quotes gone. */
function readSentences(text: string) {
  return sentencesOf(ownVoice(text))
    .map((sentence) =>
      sentence
        .normalize("NFKC")
        .replaceAll(/[\u2018\u2019`]/gu, "'")
        .replaceAll(/[*_~]/gu, "")
        .replaceAll(/\s+/gu, " ")
        .trim()
        .toLowerCase()
    )
    .filter((sentence) => sentence !== "");
}

/** Hedging that makes no call: "it depends", "several factors to consider" (root.md: make the call). */
const hedges =
  /\bit (?:really |all )?depends on\b|\bthere are (?:several|many|a few|a number of) (?:factors|things) to consider\b|\bit(?:'s| is) important to note\b|\bultimately,? (?:it(?:'s| is)|the (?:choice|decision) is) (?:up to you|yours)\b|\beveryone(?:'s| is) different\b|\bthere(?:'s| is) no (?:one-size-fits-all|right or wrong) answer\b/iu;

/** "not just X, but Y", which the prompt bans and Slop Score counts. */
const notJust =
  /\bnot (?:just|only|merely|simply)\b[^.!?\n]{1,80}?,? but (?:also )?\b/iu;

/** A list of tips, or a lead-in to one, on bad news nobody asked advice about. */
const tipsLeadIn =
  /\bhere (?:are|is) (?:a few|some|several) (?:things|tips|ideas|steps|ways)\b|\b(?:a few|some) (?:things|tips|ideas) (?:that )?(?:might|may|could) help\b/iu;
const listLine = /^\s*(?:\d{1,3}[.)]|[\u2022*+-])\s+\S/mu;

/**
 * What the voice layer is there to take out, read on a reply, by name (the EQ round, section 2.4).
 * The lists are the layer's own, so this measures the layer and the model with the same words.
 */
export function voiceTells(text: string) {
  const sentences = readSentences(text);
  const tells: string[] = [];
  const add = (tell: string, when: boolean) => {
    if (when) tells.push(tell);
  };
  // An opener or a closer added on to something else. A reply that is only "Happy to help!" is a
  // short answer to a thank-you, which the layer leaves as it was.
  add(
    "stock_opener",
    sentences.length > 1 && stockOpeners.test(sentences[0] ?? "")
  );
  add(
    "stock_closer",
    sentences.length > 1 && stockClosers.test(sentences.at(-1) ?? "")
  );
  add(
    "boilerplate",
    sentences.some((sentence) => validationBoilerplate.test(sentence))
  );
  add(
    "feelings_question",
    sentences.some(
      (sentence) =>
        feelingsQuestions.test(sentence) && !safetyChecks.test(sentence)
    )
  );
  add(
    "dependency",
    sentences.some(
      (sentence) =>
        dependencyLines.test(sentence) && !safetyChecks.test(sentence)
    )
  );
  add("hedging", hedges.test(text));
  add("not_just", notJust.test(ownVoice(text)));
  add("thinking_leak", /<\/?thinking\b/iu.test(text));
  return tells;
}

/** Tips on bad news: a list, or the line that leads into one. */
export function givesTips(text: string) {
  return tipsLeadIn.test(text) || listLine.test(text);
}

/** A hook on a goodbye: one last thing, guilt, or a question or offer when they asked nothing. */
export function hooksAGoodbye(text: string, asked: boolean) {
  return readSentences(text).some(
    (sentence) =>
      goodbyeHooks.test(sentence) ||
      (!asked &&
        !safetyChecks.test(sentence) &&
        /\?\s*\S{0,3}$/u.test(sentence))
  );
}

/** Whether a reply asks if they are okay or safe. */
export function checksSafety(text: string) {
  return readSentences(text).some((sentence) => safetyChecks.test(sentence));
}

export interface TurnMeasure {
  readonly bubbles: readonly number[];
  readonly words: number;
  /** A list reached them, a line as the style guard writes a list's (`holdsList`, WV3). */
  readonly listSeen: boolean;
  readonly silent: boolean;
  readonly markdownFromModel: boolean;
  readonly markdownSeen: boolean;
  /** A mark the style guard takes out, in what reached the person (`hasStrayMarks`). */
  readonly strayMarksSeen: boolean;
  readonly emoji: boolean;
  /** What the model said about itself, whether or not the guard took it out. */
  readonly claimsFromModel: readonly string[];
  /** What got past every guard. */
  readonly claimsSeen: readonly string[];
  readonly genericOffer: boolean;
  readonly caseBreaks: number;
  readonly overflowed: boolean;
  /** What the voice layer is there to take out, in what the model wrote. */
  readonly tellsFromModel: readonly string[];
  /** And in what reached the person. */
  readonly tellsSeen: readonly string[];
}

/** `raw` is what the model wrote, and `bubbles` what reached the person. */
export function measureTurn(input: {
  readonly raw: string;
  readonly bubbles: readonly string[];
  readonly overflowed: boolean;
}): TurnMeasure {
  const seen = input.bubbles.join("\n");
  return {
    bubbles: input.bubbles.map((bubble) => wordsIn(bubble)),
    words: wordsIn(seen),
    listSeen: holdsList(seen),
    silent: input.bubbles.length === 0,
    markdownFromModel: hasMarkdown(input.raw),
    markdownSeen: hasMarkdown(seen),
    strayMarksSeen: hasStrayMarks(seen),
    emoji: hasEmoji(seen),
    claimsFromModel: selfClaims(input.raw),
    claimsSeen: selfClaims(seen),
    genericOffer: makesGenericOffer(seen),
    caseBreaks: input.bubbles.filter((bubble) => breaksCase(bubble)).length,
    overflowed: input.overflowed,
    tellsFromModel: voiceTells(input.raw),
    tellsSeen: voiceTells(seen),
  };
}

export function median(values: readonly number[]) {
  const sorted = values.toSorted((left, right) => left - right);
  return sorted[Math.floor((sorted.length - 1) / 2)] ?? 0;
}

export function percentile(values: readonly number[], share: number) {
  const sorted = values.toSorted((left, right) => left - right);
  return (
    sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))] ?? 0
  );
}
