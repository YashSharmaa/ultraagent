/**
 * Preferences that can be worked out from how someone acts. A closed list, because a model free
 * to write its own conclusions about a person is a model writing conclusions about a person.
 * Whoever reads one is told what it is for, which is choosing and never a yes to spend or send:
 * a model by `recallText`, a person by `knownList`, and the approval gate holds that either way.
 */
export const learnedPreferences = {
  decides: {
    text: "seems to like me picking one rather than listing options",
    opposite: "compares",
  },
  compares: {
    text: "seems to like seeing the options before choosing",
    opposite: "decides",
  },
  brief: {
    text: "seems to like short answers",
    opposite: "detailed",
  },
  detailed: {
    text: "seems to like the detail with an answer",
    opposite: "brief",
  },
  // The tone dial (the persona round, R5; decisions PSB5 and PSB6): their own words, once, set it,
  // and forgetting the line resets it. Playful is the default where `characterVoice` is on, and
  // plain gives the plain greeting and no character, while the plain persona stays as it is.
  playful: {
    text: "asked for more fun and jokes in replies",
    opposite: "plain",
  },
  plain: {
    text: "asked for plain replies, without jokes",
    opposite: "playful",
  },
} as const;

export type LearnedPreference = keyof typeof learnedPreferences;

export function isLearnedPreference(value: string): value is LearnedPreference {
  return Object.hasOwn(learnedPreferences, value);
}

/** The note for what was seen, which takes the place of the opposite if that was held. */
export function learnedNote(preference: LearnedPreference) {
  const { text, opposite } = learnedPreferences[preference];
  return {
    text,
    kind: "inferred" as const,
    replaces: [learnedPreferences[opposite].text],
  };
}

/** Asking us to choose for them, in so many words. */
const decidesWords =
  /\b(?:you (?:pick|choose|decide)|just (?:pick|choose|decide)|pick (?:one )?for me|decide for me|your call|dealer'?s choice)\b/iu;

/** Asking to see the choices, in so many words. */
const comparesWords =
  /\b(?:show me (?:the |my )?options|what are (?:the |my )?options|give me (?:the |some )?options|list (?:the )?options)\b/iu;

/**
 * The same reading as a model's, from their own messages and no model, for the plain English
 * ways of saying it: twice is a habit. Anything worded otherwise is left to the model.
 */
export function learnedFromTheirWords(
  theirs: readonly string[]
): LearnedPreference | undefined {
  const count = (pattern: RegExp) =>
    theirs.filter((words) => pattern.test(words)).length;
  const decides = count(decidesWords);
  const compares = count(comparesWords);
  if (decides >= 2 && decides > compares) return "decides";
  if (compares >= 2 && compares > decides) return "compares";
  return undefined;
}

/** The two positions of the tone dial (R5). */
export type ToneDial = Extract<LearnedPreference, "playful" | "plain">;

/** Asking for it plain, in so many words: fewer jokes, just the facts, be serious. */
const plainWords = [
  /\b(?:less|fewer|no|zero|stop(?: the| with the)?|cut(?: out)?(?: the)?|enough(?: with the)?|without(?: the)?|skip the|drop the|lose the|ditch the|quit the|hold the)\s+(?:more\s+)?(?:jokes?|joking|banter|puns?|humou?r|sass|swagger|wisecracks?|one-liners|jokey stuff|funny stuff|fun stuff|attitude|cheek)\b/iu,
  /\b(?:stop|quit|no more) (?:joking|being (?:funny|silly|cheeky|jokey|sassy|cute))\b/iu,
  /\b(?:just|only) (?:the )?facts\b|\bstraight answers? only\b/iu,
  /\b(?:be|keep it|stay) (?:more |a bit more )?(?:serious|plain)\b/iu,
  /\b(?:tone|dial) (?:it|the jokes|the humou?r) down\b|\bnot in the mood for (?:jokes|banter|humou?r)\b/iu,
  // Hinglish and Hindi.
  /\b(?:mazaa?k|mazak|jokes?)\s+(?:mat|na|nahi|band)\b|\b(?:serious|seedha|simple)\s+(?:raho|rakho|bolo|baat karo)\b/iu,
  /मज़ाक मत|मजाक मत|मज़ाक बंद|मजाक बंद|गंभीर रहो|सीधी बात करो/u,
] as const;

/** Asking for more fun, in so many words. */
const playfulWords = [
  /\b(?:be|get) (?:more |a bit more |a little more )?(?:fun|funny|playful|cheeky|silly|jokey|sassy)\b/iu,
  /(?<!\b(?:no|any|not) )\b(?:more|bring back the|bring the) (?:jokes|humou?r|banter|personality|sass|swagger)\b/iu,
  /\b(?:lighten up|crack a joke|make me laugh)\b/iu,
  /\b(?:you can|feel free to|go ahead and) (?:joke|be funny|have fun|be playful)\b|\bjokes are (?:fine|ok|okay|good|welcome)\b/iu,
  /\b(?:thoda|zyada) (?:fun|mazaa?k|mazak|masti)\b|\bmazaa?k karo\b|\bmazak karo\b/iu,
  /थोड़ा मज़ाक|थोड़ा मजाक|मज़ाक करो|मजाक करो/u,
] as const;

/** Words for something they want written or sent, whose tone is that thing's and not ours. */
const aboutSomethingWritten =
  /\b(?:draft|email|e-mail|mail|write|writing|message to|reply to|speech|caption|post|invite|invitation|card|toast|letter|bio|tweet|essay|script|slides?|deck)\b|ड्राफ्ट|ईमेल|लिखो|लिखिए/iu;

/**
 * Where they set the dial themselves, from their own messages oldest first: the newest that asks
 * for it plain or for more fun wins. Once is enough, since it is an ask and not a habit read. A
 * message that says both, or neither, sets nothing.
 */
export function toneFromTheirWords(
  theirs: readonly string[]
): ToneDial | undefined {
  for (const words of theirs.toReversed()) {
    // "Make the toast funnier" or "keep the email serious" is about what they want written.
    if (aboutSomethingWritten.test(words)) continue;
    const plain = plainWords.some((pattern) => pattern.test(words));
    const playful = playfulWords.some((pattern) => pattern.test(words));
    if (plain && !playful) return "plain";
    if (playful && !plain) return "playful";
  }
  return undefined;
}

/** Where the dial stands, from the lines remembered about them. Undefined is the default. */
export function dialOf(lines: readonly string[]): ToneDial | undefined {
  if (lines.includes(learnedPreferences.plain.text)) return "plain";
  if (lines.includes(learnedPreferences.playful.text)) return "playful";
  return undefined;
}
