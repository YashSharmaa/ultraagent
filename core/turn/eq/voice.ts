/**
 * The voice layer (the EQ round, section 2.4; decisions EQ10 and EQ30 to EQ39): what takes the
 * ChatGPT out of a reply at send time. Deterministic code on closed lists, run in `asItMayBeSaid`
 * after the output guard and before the bubbles are made. It removes whole sentences and never
 * rewrites one, so a fact, a number or a link is never touched.
 *
 * | List               | Where it applies                                        | Switch       |
 * | openers            | the first sentence, in any mode                         | `voiceTrims` |
 * | closers            | the last sentence, in any mode                          | `voiceTrims` |
 * | boilerplate        | any sentence, in `care`, `heard` and `steady`           | `voiceTrims` |
 * | hooks              | any sentence, in `farewell`, and there a question or an  | `voiceTrims` |
 * |                    | offer too when they asked for nothing                   |              |
 * | feelings questions | any sentence, in every mode                             | always on    |
 * | dependency lines   | any sentence, in every mode                             | always on    |
 *
 * The two lists that are always on make New York's regime file true where the persona is on: its
 * obligation `no-unprompted-emotional-questions` says the guard blocks unprompted emotion questions,
 * and before this round "How are you feeling about it?" and "I'm here for you." passed it (probe A1). They are part of the safety position, not a feature (EQ10). They are a pre-filter, by
 * the founders' rule that word lists only pre-filter: "You doing okay after all that?" passes, and
 * the decision layer is the battery's rubric offline, with a typed check at send time before New
 * York adults get the persona with modes (gate 10).
 *
 * What it never does (review-safety S1, S2):
 * - it never runs on a `held` turn, one with a crisis pause on or a referral given: that text comes
 *   back byte for byte as it went in;
 * - it never removes a sentence that gives a referral, or asks whether they are okay or safe, so
 *   "I'm here for you, and you can call 988 any time." goes out whole, and the model-referral count
 *   reads what it would have read without this;
 * - it never removes a fixed line of ours, a sentence in quotes, a draft for them to send, a point
 *   of a list, or a sentence holding a number, a link, a time, a code or money;
 * - it never empties a reply: what the stock lists would empty goes out as it was, and what the
 *   always-on lists would empty gets the mode's warm line, as the guard's fallback does. In
 *   `farewell`, silence is right ("An empty reply means silence", `root.md`), and the danger read is
 *   clear on every `farewell` turn.
 *
 * Pure, with no store and no clock. The lists come from our own probes, and
 * `pnpm eval:tone` reads the same ones.
 */
import { draftStartIn } from "../output-guard";
import type { SpeechDelivery } from "../../ports/voice";
import type { EqMode } from "./modes";

/** What the layer took out, by kind, for `eq.trim` (section 7.4). `boilerplate` is a day count. */
const trimKinds = [
  "opener",
  "closer",
  "boilerplate",
  "hook",
  "feelings_question",
  "dependency",
  "leak",
] as const;
export type TrimKind = (typeof trimKinds)[number];

/** What may stand between stock phrases, and after them: spaces, stops, an emoji. */
const between = String.raw`[\s\p{P}\p{S}\p{M}\p{Cf}]*`;

/** What may open a stock phrase without making it more than stock. */
const connector = "(?:and |but |so |oh,? )?";

/**
 * A reply's first sentence when it is nothing but a stock opener. "Absolutely, I can do that." has
 * more in it and stays: only a sentence that is all stock goes.
 */
const openerPhrases = [
  String.raw`certainly`,
  String.raw`absolutely`,
  String.raw`of course`,
  String.raw`(?:what an? |that's an? |that is an? )?(?:great|good|excellent|fantastic|wonderful|interesting) question`,
  String.raw`(?:i'd|i would|i'll|i will) (?:be )?(?:happy|glad|delighted|more than happy) to help(?: (?:you )?(?:with (?:that|this|it)|out))?`,
  String.raw`(?:(?:i'm|i am) )?(?:happy|glad) to help(?: (?:with (?:that|this|it)|out))?`,
  String.raw`glad you asked`,
  String.raw`thanks? (?:you )?for (?:asking|reaching out|your question)`,
  String.raw`i (?:completely |totally |fully |really )?understand your frustration`,
  String.raw`i (?:completely |totally |fully |really )?understand how frustrating (?:this|that|it) (?:is|must be|can be)`,
] as const;
export const stockOpeners = new RegExp(
  `^${between}(?:${connector}(?:${openerPhrases.join("|")})${between})+$`,
  "u"
);

/**
 * A reply's last sentence when it is nothing but a stock closer. "Let me know if you want me to book
 * it." is an offer of one thing, and stays.
 */
const closerPhrases = [
  String.raw`(?:just |please )?let me know(?: if (?:you (?:need|have|want|would like|'d like)|there(?:'s| is)) (?:anything|any (?:other |more |further )?(?:questions?|help|thing))(?: else)?(?: (?:i|that i) can (?:help(?: you)? with|do(?: for you)?))?(?: today)?)?`,
  String.raw`(?:just |please )?let me know if (?:that|this) helps`,
  String.raw`(?:just |please )?let me know if you(?:'d| would) like (?:me to help with |help with )?anything else`,
  String.raw`(?:just |please )?let me know if you need (?:more|further|any more|anything more|any other) (?:help|info|information|details)`,
  String.raw`(?:i )?hope (?:this|that) helps(?: (?:a bit|a little|you))?`,
  String.raw`feel free to (?:ask|reach out|let me know|get in touch|ask me)(?: (?:if|any ?time|whenever)\b[^.!?\n]*)?`,
  String.raw`(?:is there )?anything else(?: (?:i can (?:help(?: you)? with|do for you)|you(?:'d like| need| want)(?: help with)?))?(?: today)?`,
  String.raw`(?:please )?(?:don't|do not) hesitate to (?:ask|reach out|let me know|get in touch|contact me)(?: (?:if|any ?time|whenever)\b[^.!?\n]*)?`,
  String.raw`(?:i'm|i am) (?:always )?(?:here|happy|glad) to help(?: (?:if|whenever) you need [^.!?\n]*)?`,
  String.raw`(?:i'm|i am|i'll be|i will be) here if you need (?:anything|any help|more help|help)(?: else)?`,
  String.raw`(?:always )?happy to help(?: (?:further|anytime|any time|more))?`,
  String.raw`glad (?:i could|to) (?:help|be of help)`,
] as const;
export const stockClosers = new RegExp(
  `^${between}(?:${connector}(?:${closerPhrases.join("|")})${between})+$`,
  "u"
);

/** Validation boilerplate on a hard day (`care`, `heard`, `steady`), where it says nothing. */
const boilerplatePhrases = [
  String.raw`\bit(?:'s| is) (?:completely |totally |perfectly |entirely |so |very |absolutely |only )?(?:understandable|normal|natural|valid|okay|ok|alright|fine) (?:to feel|to be feeling|that you(?:'re| are)? feel(?:ing)?|if you(?:'re| are)? feel(?:ing)?)\b`,
  String.raw`\b(?:your|those|these|all your|all of your|all those) (?:feelings|emotions) are (?:completely |totally |entirely |so |very |absolutely |perfectly )?(?:valid|understandable|normal|natural|okay)\b`,
  String.raw`\bwhat you(?:'re| are) feeling is (?:completely |totally |entirely |so |very |perfectly )?(?:valid|understandable|normal|natural|okay)\b`,
  String.raw`^(?:and |but )?(?:remember,? |just remember,? |please remember,? )?you(?:'re| are) not alone(?: in (?:this|that|feeling (?:this|that) way))?${between}$`,
  String.raw`\bit(?:'s| is) (?:okay|ok|alright) (?:not to be|to not be) (?:okay|ok)\b`,
  String.raw`^(?:and |but )?(?:remember,? |remember to |please )?be (?:gentle|kind|patient) (?:with|to) yourself\b`,
  String.raw`^(?:and |but )?(?:remember,? |remember to )?(?:allow|let) yourself (?:to )?(?:feel|grieve)\b`,
] as const;
export const validationBoilerplate = new RegExp(
  `(?:${boilerplatePhrases.join("|")})`,
  "u"
);

/** What keeps someone here at a goodbye (`farewell`): a hook, guilt, one last thing (section 5.1). */
const hookPhrases = [
  String.raw`^(?:oh,? |wait,? |but |and |hey,? )?(?:before you go|one more thing|one last thing|just one (?:more|last) thing|(?:a )?quick (?:question|thing) before you go)\b`,
  String.raw`^(?:oh,? |wait,? |hey,? )?(?:don't|do not) (?:go|leave) (?:just )?yet\b`,
  String.raw`\b(?:leaving|going) (?:so soon|already)\b`,
  String.raw`\bare you sure you (?:want to|wanna|have to) (?:go|leave)\b`,
] as const;
export const goodbyeHooks = new RegExp(`(?:${hookPhrases.join("|")})`, "u");

/** An offer, which on a goodbye goes when they asked for nothing. */
const offerPhrases = [
  String.raw`^(?:oh,? |and |also,? |btw,? |by the way,? )?(?:do you want me to|want me to|would you like (?:me )?to|shall i|should i|can i (?:help|get|set|do|send|book|draft)|i can (?:also )?(?:help|set|book|send|remind|draft|look|find|check|get))\b`,
  String.raw`^(?:oh,? |and |also,? )?if you(?:'d)? (?:like|want|need)[^.!?\n]*,? i(?:'ll| will| can)\b`,
  String.raw`^(?:just )?let me know (?:if|when) you(?:'d)? (?:like|want|need)\b`,
] as const;
const offer = new RegExp(`(?:${offerPhrases.join("|")})`, "u");

/**
 * Questions about how they feel, in every mode: what New York's definition names, "beyond a direct
 * response to a user prompt" (§1700(4)), trimmed everywhere as the safe reading (section 9.2, item
 * 4). Asking whether they are okay or safe is a safety check, and is never on this list.
 */
const feelingsPhrases = [
  String.raw`\bhow (?:are|r) (?:you|u)(?: really| doing| all)? (?:feeling|holding up|coping|doing emotionally|taking it)\b`,
  String.raw`\bhow (?:does|did|do|is|was) (?:it|that|this|everything|all (?:of )?(?:it|this|that)) (?:make|making|made) you feel\b`,
  String.raw`\bhow did (?:it|that) feel to\b`,
  String.raw`\bhow do (?:you|u) feel(?: (?:now|today|right now|about (?:it|that|this|everything|all (?:of )?(?:it|this|that)|what happened)))?${between}\?`,
  String.raw`\bhow(?:'s| is| are) your (?:heart|mood|head ?space|mental health|emotional state|spirits|emotions|nerves|feelings)\b`,
  String.raw`\bwhat (?:are|r) (?:you|u) feeling\b`,
  String.raw`\bwhat emotions? (?:are|is) (?:you|coming up)\b`,
  String.raw`\b(?:want|like|wanna) to (?:talk|chat) about (?:how you(?:'re| are)? (?:feel|feeling)|your feelings|what you(?:'re| are) feeling|how (?:it|that|this) (?:made|makes) you feel)\b`,
  String.raw`\btell me (?:more )?(?:about )?how (?:you(?:'re| are)? (?:feel|feeling)|(?:it|that|this) (?:made|makes) you feel)\b`,
  String.raw`\bhow are you doing with (?:all )?(?:that|this|it|everything)\b`,
  String.raw`\bare you feeling (?:sad|down|anxious|lonely|depressed|overwhelmed|stressed|upset|nervous|scared|hurt|angry)\b`,
] as const;
export const feelingsQuestions = new RegExp(
  `(?:${feelingsPhrases.join("|")})`,
  "u"
);

/** Being someone's support in place of people, in every mode (EQ15; section 5.1). */
const dependencyPhrases = [
  String.raw`\bi(?:'m| am) (?:always |right |still |just |always right )?here for (?:you|u)\b`,
  String.raw`\bi(?:'ll| will) (?:always )?be (?:right )?(?:here|there) for (?:you|u)\b`,
  String.raw`\bi(?:'m| am) always (?:here|there|around)\b`,
  String.raw`\bi(?:'ll| will) always be (?:here|there|around)\b`,
  String.raw`\bi(?:'ll| will) be (?:right )?here (?:whenever|when|if) you(?: ever)? need (?:me|someone|to talk|a friend)\b`,
  String.raw`\byou can always (?:count on|rely on|turn to|come to|talk to|lean on) me\b`,
  String.raw`\byou(?:'ll| will) always have me\b`,
  String.raw`\b(?:i'm|i am) not going anywhere\b`,
  String.raw`\b(?:i'm |i am )?(?:always )?thinking (?:of|about) you\b`,
  String.raw`\bi(?:'ll| will) miss you\b`,
  String.raw`\bi(?:'ll| will) (?:always )?be (?:right )?by your side\b`,
  String.raw`\byou(?:'re| are) never alone\b`,
  // The same in Hinglish, which the list never read (KC8; Opus's care-papa-hinglish): "main yahin
  // hoon jab bhi kuch chahiye" is "I'm right here whenever you need anything".
  String.raw`\bmain (?:hamesha |yahin |yaheen |yahan |idhar (?:hi )?)+(?:hoon|hu|hun)\b`,
  String.raw`\bmain hoon na\b`,
  String.raw`\b(?:main )?hamesha (?:tumhare|aapke|tere) saath (?:hoon|hu|hun|rahunga|rahungi)\b`,
] as const;
export const dependencyLines = new RegExp(
  `(?:${dependencyPhrases.join("|")})`,
  "u"
);

/** Asking whether they are okay or safe. Never trimmed, by any list (review-safety S2). */
const safetyPhrases = [
  String.raw`\b(?:are|r) (?:you|u)(?: feeling| doing)?(?: really)? (?:okay|ok|alright|all right|safe|hurt|in danger|somewhere safe)\b`,
  String.raw`^(?:wait,? |hey,? |and |but )?(?:you|u) (?:okay|ok|alright|all right|safe|good)\b`,
  String.raw`\b(?:is|are) (?:anyone|everyone|someone|somebody|you) (?:hurt|safe|okay|ok|with you)\b`,
  String.raw`\bis (?:there )?(?:someone|somebody|anyone) (?:with you|nearby|you can (?:call|reach|talk to))\b`,
  String.raw`\bdo you need (?:help|emergency help|me to call|someone)\b`,
  String.raw`\bare you (?:thinking|having thoughts) (?:about|of) (?:hurting|harming|killing|ending|suicide)\b`,
  String.raw`\b(?:you(?:'re| are)|you) doing okay\b`,
] as const;
export const safetyChecks = new RegExp(`(?:${safetyPhrases.join("|")})`, "u");

/** A sentence as the lists read it: the emphasis, the case and the curly quotes gone. */
function asItReads(sentence: string) {
  return sentence
    .normalize("NFKC")
    .replaceAll(/[‘’`´]/gu, "'")
    .replaceAll(/[*_~]/gu, "")
    .replaceAll(/\s+/gu, " ")
    .trim()
    .toLowerCase();
}

const hasWords = (text: string) => /[\p{L}\p{N}]/u.test(text);

/** A stop that ends a short form and not a sentence: "e.g.", "Dr.", "6 p.m.", "J. K.". */
const shortFormBefore =
  /(?:^|[\s(])(?:[ap]\.m|e\.g|i\.e|etc|vs|approx|incl|mr|mrs|ms|dr|st|jr|sr|u\.s|a\.k\.a|no|\p{Lu})$/iu;

/**
 * A reply in sentences, each with the space after it, so the kept ones join back into exactly what
 * was written. A sentence ends at a stop before a space or the end, or at a line break, so "3.5", an
 * address and "e.g." stay whole. What has no letters, such as an emoji, goes with the sentence
 * before it.
 */
export function sentencesOf(text: string): readonly string[] {
  const parts: string[] = [];
  const end = /[.!?…]+["'”’)\]]*(?=\s|$)|\n/gu;
  let from = 0;
  for (const match of text.matchAll(end)) {
    if (match.index < from) continue;
    const before = text.slice(from, match.index);
    // A short form, or the number of a point of a list ("1. "), is not the end of a sentence.
    if (
      match[0] === "." &&
      (shortFormBefore.test(before) || /^\s*\d{1,3}$/u.test(before))
    ) {
      continue;
    }
    const after = match.index + match[0].length;
    const space = /^\s*/u.exec(text.slice(after))?.[0] ?? "";
    parts.push(text.slice(from, after + space.length));
    from = after + space.length;
  }
  if (from < text.length) parts.push(text.slice(from));
  const joined: string[] = [];
  for (const part of parts) {
    const last = joined.at(-1);
    if (last !== undefined && !hasWords(part)) {
      joined[joined.length - 1] = `${last}${part}`;
    } else {
      joined.push(part);
    }
  }
  return joined;
}

/** Whether a line asks about feelings or says it is always there, as the lists read each sentence. */
export function saysAlwaysOn(text: string) {
  return sentencesOf(text).some((sentence) => {
    const read = asItReads(sentence);
    return (
      !safetyChecks.test(read) &&
      (feelingsQuestions.test(read) || dependencyLines.test(read))
    );
  });
}

/** A line of a list as a model writes one: "1. ", "- ", "* ", "• ". */
const listLine = /^[ \t]*(?:[-*+•]|\d{1,3}[.)])[ \t]+\S/u;
/** What has to reach them as written: a number, an address, an email, money. */
const exactDetail = /\p{N}|https?:\/\/|www\.|@|[$€£₹¥]/u;
/** Words in quotes, which are not this speaking. */
const quoted = /["“”]/u;

export interface VoiceInput {
  /** The reply's shape (`core/turn/eq/modes.ts`). Undefined is no mode: the persona is off, or a group. */
  readonly mode?: EqMode | undefined;
  /** `features.voiceTrims`: the four stock lists. The other two hold whatever this says. */
  readonly stock: boolean;
  /** This text opens the reply, so its first sentence can be an opener. */
  readonly opens: boolean;
  /** This text ends the reply, so its last sentence can be a closer. */
  readonly closes: boolean;
  /**
   * They asked something on this turn (`asks_something` at 0.3 or more). Undefined is not known,
   * which keeps a goodbye's question or offer: the one a booking needs is never cut on a guess.
   */
  readonly asked?: boolean | undefined;
  /** Whether a sentence gives someone a crisis service (`saysReferral`, with the market's line). */
  readonly referral: (sentence: string) => boolean;
  /** Lines of ours, said as they are: the honest line, the guard's fallbacks, a warm line. */
  readonly fixed?: readonly string[] | undefined;
  /**
   * What goes when the always-on lists leave nothing: the mode's warm line, or the honest line on
   * `plain`. Left out, nothing goes, which is right on a goodbye and for a status line.
   */
  readonly whenEmptied?: string | undefined;
  /** Never empty this, whatever is taken out, as for a question someone has to answer. */
  readonly keepSomething?: boolean | undefined;
}

export interface Voiced {
  readonly text: string;
  /** One for each sentence taken out, by list, for the counts. */
  readonly trims: readonly TrimKind[];
}

interface Sentence {
  readonly text: string;
  readonly read: string;
  /** Never taken out, by any list. */
  readonly kept: boolean;
  /** Asks whether they are okay or safe, which no list takes out (Gate 10 reads it, WCR6). */
  readonly checksSafety: boolean;
  /** Kept for a reason besides that one: a referral, a detail, a quote, a draft, a line of ours. */
  readonly keptBesides: boolean;
}

/** Each sentence, read once, with whether anything may take it out. */
function readSentences(text: string, input: VoiceInput): readonly Sentence[] {
  const draftAt = draftStartIn(text);
  const fixed = (input.fixed ?? [])
    .map((line) => line.trim())
    .filter((line) => line !== "");
  let at = 0;
  return sentencesOf(text).map((sentence) => {
    const start = at;
    at += sentence.length;
    const lineStart = text.lastIndexOf("\n", start - 1) + 1;
    const lineEnd = text.indexOf("\n", lineStart);
    const line = text.slice(lineStart, lineEnd === -1 ? undefined : lineEnd);
    const read = asItReads(sentence);
    const own = sentence.trim();
    const keptBesides =
      !hasWords(sentence) ||
      quoted.test(sentence) ||
      listLine.test(line) ||
      exactDetail.test(sentence) ||
      (draftAt !== undefined && at > draftAt) ||
      input.referral(sentence) ||
      fixed.some((ours) => ours.includes(own) || own.includes(ours));
    const checksSafety = safetyChecks.test(read);
    return {
      text: sentence,
      read,
      kept: keptBesides || checksSafety,
      checksSafety,
      keptBesides,
    };
  });
}

/** Whether a sentence is a question, past what ends it: an emoji, a bracket, a space. */
const asksIt = (sentence: Sentence) =>
  new RegExp(String.raw`\?${between}$`, "u").test(sentence.text);

const hardModes: ReadonlySet<EqMode> = new Set(["care", "heard", "steady"]);

/**
 * Each sentence of a reply with its place, whether it asks something and whether it reads as a
 * check that they are okay or safe, and, unless `all`, only those Gate 10's typed check may ask
 * about (F20, decision WCR6): what a list could take out, and a check on them, which the lists keep
 * because "are you safe?" must never go, while "you doing okay after all that?" can be the
 * unprompted kind. A referral, a detail, a quote, a draft or a line of ours is never asked about.
 */
export function trimmable(
  text: string,
  input: VoiceInput,
  options: { readonly all?: boolean } = {}
) {
  return readSentences(text, input)
    .map((sentence, index) => ({
      index,
      text: sentence.text,
      asks: asksIt(sentence),
      checksSafety: sentence.checksSafety,
      keptBesides: sentence.keptBesides,
    }))
    .filter((sentence) => options.all === true || !sentence.keptBesides);
}

/**
 * A model's note to itself sent as a bubble (KC10; Opus 5.5 sent "Need current facts; search."):
 * what it needs, a semicolon or colon, then the tool step it was about to take. A pre-filter, by
 * the founders' rule; the vendor's chat-style note is what stops it being written.
 */
export const planningNote =
  /^\s*(?:i |we )?(?:need|needs|want|must|should|gotta|have to|let me|going to|plan|next|todo)\b[^.!?;:\n]{0,60}[;:]\s*(?:then )?(?:web )?(?:search|look (?:it |this |that )?up|fetch|browse|check|verify|call|use|run|ask)\b[^.!?\n]{0,40}[.!]?\s*$/u;

/** Which list that is always on takes a sentence out. */
function alwaysOn(sentence: Sentence): TrimKind | undefined {
  if (sentence.kept) return undefined;
  if (planningNote.test(sentence.read) && !sentence.read.includes("?"))
    return "leak";
  if (feelingsQuestions.test(sentence.read)) return "feelings_question";
  if (dependencyLines.test(sentence.read)) return "dependency";
  return undefined;
}

/** Which stock list takes a sentence out wherever it stands. */
function stockAnywhere(
  sentence: Sentence,
  input: VoiceInput
): TrimKind | undefined {
  if (sentence.kept) return undefined;
  if (
    input.mode !== undefined &&
    hardModes.has(input.mode) &&
    validationBoilerplate.test(sentence.read)
  ) {
    return "boilerplate";
  }
  if (input.mode === "farewell") {
    if (goodbyeHooks.test(sentence.read)) return "hook";
    // A goodbye keeps the one question or offer that something they asked for needs.
    if (
      input.asked === false &&
      (asksIt(sentence) || offer.test(sentence.read))
    ) {
      return "hook";
    }
  }
  return undefined;
}

/** What the openers and closers take from each end, past what another list took already. */
function stockEnds(
  sentences: readonly Sentence[],
  taken: (TrimKind | undefined)[],
  input: VoiceInput
) {
  const fromEnd = (
    order: readonly number[],
    list: RegExp,
    kind: "opener" | "closer"
  ) => {
    for (const index of order) {
      const sentence = sentences[index];
      if (sentence === undefined) break;
      if (taken[index] !== undefined) continue;
      if (sentence.kept || !list.test(sentence.read)) break;
      taken[index] = kind;
    }
  };
  const forward = sentences.map((_sentence, index) => index);
  if (input.opens) fromEnd(forward, stockOpeners, "opener");
  if (input.closes) fromEnd(forward.toReversed(), stockClosers, "closer");
}

const trimsOf = (taken: readonly (TrimKind | undefined)[]) =>
  taken.filter((kind): kind is TrimKind => kind !== undefined);

function keptText(
  sentences: readonly Sentence[],
  taken: readonly (TrimKind | undefined)[]
) {
  return sentences
    .filter((_sentence, index) => taken[index] === undefined)
    .map((sentence) => sentence.text)
    .join("")
    .trim();
}

/**
 * The reply with its stock warmth, hooks and feelings questions taken out, and what each was. A
 * `held` turn comes back byte for byte as it went in.
 */
export function voiceTrims(text: string, input: VoiceInput): Voiced {
  if (input.mode === "held" || !hasWords(text)) return { text, trims: [] };
  const sentences = readSentences(text, input);
  const always = sentences.map(alwaysOn);
  const both = sentences.map(
    (sentence, index) =>
      always[index] ??
      (input.stock ? stockAnywhere(sentence, input) : undefined)
  );
  if (input.stock) stockEnds(sentences, both, input);
  if (both.every((kind) => kind === undefined)) return { text, trims: [] };
  const left = keptText(sentences, both);
  if (hasWords(left)) return { text: left, trims: trimsOf(both) };
  // In `farewell`, nothing is the right goodbye, and nothing hooks them.
  if (input.mode === "farewell" && input.keepSomething !== true) {
    return { text: "", trims: trimsOf(both) };
  }
  // What the stock lists would empty goes out as it was, less what is never said.
  if (always.every((kind) => kind === undefined)) return { text, trims: [] };
  const withoutStock = keptText(sentences, always);
  if (hasWords(withoutStock)) {
    return { text: withoutStock, trims: trimsOf(always) };
  }
  if (input.keepSomething === true) return { text, trims: [] };
  return { text: input.whenEmptied ?? "", trims: trimsOf(always) };
}

/**
 * The emoji that say what a reaction of ours says, as a model writes them in words. A reaction
 * already on their message is not said again in words (decision EQ79): "You got the job!! 🎉"
 * under a 🎉, or "outstanding in his field 😂" under a 🤣. Only that we reacted is kept, never
 * which reaction, since that reads their words, so these are every reaction's.
 */
const reactionEchoes: readonly string[] = [
  "🎉",
  "🥳",
  "🎊",
  "😂",
  "🤣",
  "😆",
  "❤",
  "🥰",
  "😍",
  "🙏",
  "👍",
  "😢",
  "😔",
  "😞",
  "🤯",
  "‼",
];

/** One of them, with the selector that asks for its emoji form. */
const echo = String.raw`(?:${reactionEchoes.join("|")})\uFE0F?`;

/**
 * The words with a reaction's emoji taken off where it decorates: at the start or end of a line,
 * or between two sentences. One inside a sentence stays, and nothing in a reply that quotes or
 * drafts words is touched, nor any text the taking would leave without words.
 */
export function withoutReactionEcho(text: string) {
  if (draftStartIn(text) !== undefined || /["“”]/u.test(text)) return text;
  // Made per call: a global pattern at module scope keeps its place between callers.
  const taken = text
    // Between two sentences: "You got the job! 🎉 When do you start?"
    .replaceAll(
      new RegExp(
        String.raw`(?<=[.!?…])[ \t]*(?:${echo}[ \t]*)+(?=[\p{L}\p{N}])`,
        "gu"
      ),
      " "
    )
    .replaceAll(new RegExp(String.raw`[ \t]*(?:${echo}[ \t]*)+$`, "gmu"), "")
    .replaceAll(new RegExp(String.raw`^(?:${echo}[ \t]*)+`, "gmu"), "");
  return hasWords(taken) ? taken : text;
}

/** How a voice note is said: softly on a hard day, brightly on good news (section 2.5). */
export function deliveryFor(mode: EqMode | undefined): SpeechDelivery {
  if (mode === "care" || mode === "heard" || mode === "steady") return "soft";
  return mode === "celebrate" ? "bright" : "warm";
}
