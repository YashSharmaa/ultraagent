/**
 * A short way to get to know someone, once they are in (decision OB3, replacing MA12's three
 * questions): one question at a time, as a new assistant would ask it, where a single word is a
 * whole answer. What they spend most of their time on is kept, and says where to start. Where the
 * agent may speak up on its own, one plain yes or no follows, where no is the default. Then a first
 * real thing to do, with an offer to connect the account it would need where that helps, so real
 * work is the fourth thing they send at the latest: their year (where the market asks it), their
 * word, the yes or no, then whatever they came for. It is all fixed words and no model, so it costs
 * nothing and takes no time. It never stands in the way: anything that is not an answer goes on to
 * a turn like any other message, and that ends it. Where it has got to is the key of the last thing
 * we said, so there is nothing else to keep. Pure.
 */
import { z } from "zod";
import type { ChoiceOption, ReactionTone } from "../ports/channel";
import type { NewNote } from "../memory/edits";
import type { ConsentAction } from "../rights/consent";
import { normalizedRequest } from "./onboarding";

const copyText = z.string().min(1);

/** Wording, which can change here or in `copy.intro` in the config. `{{name}}` is the product's. */
export const introCopySchema = z.strictObject({
  /**
   * Asked straight after the welcome, where the welcome asked nothing else. It says why it asks,
   * and three taps answer it (ON-2, decision KB1), in about half the words
   * since the onboarding polish (OB-8).
   */
  opening: copyText.default(
    "So I know where to help first, what do you spend most of your time on: work, family, studies? A word is fine, or just send me what you need."
  ),
  /** The same once their year has been read, thanking them for it first. */
  openingAfterAge: copyText.default(
    "Thanks! So I know where to help first, what do you spend most of your time on: work, family, studies? A word is fine, or just send me what you need."
  ),
  /** Its three taps (ON-2). A tap is the word it says, read as that word typed. */
  labelTimeWork: copyText.default("Work"),
  labelTimeFamily: copyText.default("Family"),
  labelTimeStudies: copyText.default("Studies"),
  /**
   * An investor's first question, from their invite's cohort: where a
   * hand would help most, in an investor's own terms, with its reason and its taps (decision KB5).
   */
  openingInvestor: copyText.default(
    "Before we dive in, I'd love to get to know you a little, so I know where I can help first. Where could you use a hand most: deal flow and follow-ups, research and memos, your portfolio, or life admin? Tap one, or just send me what you need."
  ),
  openingInvestorAfterAge: copyText.default(
    "Thanks! I'd love to get to know you a little, so I know where I can help first. Where could you use a hand most: deal flow and follow-ups, research and memos, your portfolio, or life admin? Tap one, or just send me what you need."
  ),
  /** A business tester's: the same question, in the work they run (P5, KB5). */
  openingBusiness: copyText.default(
    "Before we dive in, I'd love to get to know you a little, so I know where I can help first. Where could you use a hand most at work: email and follow-ups, meetings, sales, or admin? Tap one, or just send me what you need."
  ),
  openingBusinessAfterAge: copyText.default(
    "Thanks! I'd love to get to know you a little, so I know where I can help first. Where could you use a hand most at work: email and follow-ups, meetings, sales, or admin? Tap one, or just send me what you need."
  ),
  /** The part of an investor's question that says it was asked. */
  openingInvestorAsks: copyText.default("deal flow and follow-ups"),
  /** The part of a business tester's question that says it was asked. */
  openingBusinessAsks: copyText.default(
    "where could you use a hand most at work"
  ),
  labelInvestorDeals: copyText.default("Deal flow"),
  labelInvestorResearch: copyText.default("Research"),
  labelInvestorPortfolio: copyText.default("Portfolio"),
  labelInvestorAdmin: copyText.default("Life admin"),
  labelBusinessEmail: copyText.default("Email"),
  labelBusinessMeetings: copyText.default("Meetings"),
  labelBusinessSales: copyText.default("Sales"),
  labelBusinessAdmin: copyText.default("Admin"),
  /** An investor's second question (P5): a few words, kept as they put it. */
  sectors: copyText.default(
    "Got it. Which sectors and stages? A few words is fine."
  ),
  keptSectors: copyText.default("invests in {{answer}}"),
  /** Where an investor's word says to start (5.2's first jobs, the ones that need nothing connected). */
  startDeals: copyText.default(
    "Send me a deck or a founder's email and I'll turn it into a one-pager with the questions worth asking."
  ),
  startResearch: copyText.default(
    "Name a company or a market and I'll put together a first-pass map with sources."
  ),
  startPortfolio: copyText.default(
    "Send me your cheques or a cap table and I'll keep the dates and follow-ons straight."
  ),
  /** The part of `opening` that says it was asked, however a model has worded the rest. */
  openingAsks: copyText.default("what do you spend most of your time on"),
  help: copyText.default(
    "Got it. One more, a yes or no: want me to speak up when I notice something, like a clash, a bill, or a quick \"hope it went well\" after something big? I'd only do it when it's worth it, twice a day at most and never at night. No is fine, and it's what I do unless you say yes."
  ),
  /**
   * The speak-up question, moved to after their first finished task so it can point at what just
   * happened (design SU9, decision FI7). Asked once, and no is the default. It names follow-ups
   * after something big, so a yes to it is a yes to those too (decision EQ7): one question at
   * `internal`, and three answers above it (gate 4). The founders review the words.
   */
  helpAfterTask: copyText.default(
    'Want me to speak up when I notice something like that: a clash, a bill, or a quick "hope it went well" after something big? Only when it\'s worth it, twice a day at most and never at night. No is fine.'
  ),
  /**
   * The part of the speak-up question that names follow-ups. A yes to words that held it is a yes
   * to check-ins as well; a yes to words without it, such as the question before the EQ round, is
   * a yes to speaking up and nothing more (EQ7).
   */
  helpAsksCheckins: copyText.default("hope it went well"),
  helpYes: copyText.default(
    "Okay, I'll speak up when it's worth it. Say stop speaking up any time."
  ),
  /** "Just clashes and bills", above `internal` (gate 4). */
  helpYesLogistics: copyText.default(
    "Okay, I'll speak up about things like clashes and bills, and skip the check-ins. Say stop speaking up any time."
  ),
  helpNo: copyText.default("Okay, I won't. Ask me any time."),
  skipped: copyText.default("No problem. What should I start on?"),
  thanks: copyText.default("Thanks, that's all I need."),
  /** Where their word said nothing more particular. */
  startAnywhere: copyText.default("What should I start on?"),
  startWork: copyText.default(
    "What's one thing on your plate I can take off it? Paste an email and I'll draft the reply, or send me a document."
  ),
  startHome: copyText.default(
    "What's coming up that I can sort out? A plan, a booking or a reminder, just say."
  ),
  startMoney: copyText.default(
    "Send me a bill or a statement and I'll check it, or tell me what to keep track of."
  ),
  startStudy: copyText.default(
    "What are you working on? Send me your notes or a question and I'll help."
  ),
  /**
   * The moment connecting an account helps, said with the first real thing to do and asking
   * nothing more, so it costs no message: they say it when they want it (decision OB4).
   */
  offerGmail: copyText.default(
    'If email is where it piles up, say "connect Gmail" and I\'ll keep an eye on it for you.'
  ),
  offerCalendar: copyText.default(
    "If your calendar runs the house, say \"connect my calendar\" and I'll keep track of what's coming up."
  ),
  labelHelpYes: copyText.default("Yes, speak up"),
  labelHelpNo: copyText.default("No thanks"),
  /** The three answers above `internal` (gate 4): both, speaking up only, or no. */
  labelHelpBoth: copyText.default("Yes to both"),
  labelHelpLogistics: copyText.default("Just clashes and bills"),
  keptTime: copyText.default("spends most of their time on {{answer}}"),
});

export type IntroCopy = z.infer<typeof introCopySchema>;

const introKey = "intro";

/** The one question, and the key the next message is read against. */
const timeKey = `${introKey}:time`;

type LabelKey = Extract<keyof IntroCopy, `label${string}`>;

export interface IntroQuestion {
  readonly key: string;
  readonly prompt: string;
  readonly options: readonly ChoiceOption[];
}

const helpAnswers = {
  yes: {
    label: "labelHelpYes",
    also: [
      "yes",
      "yes please",
      "yeah",
      "yep",
      "yup",
      "sure",
      "ok",
      "okay",
      "go ahead",
      "please do",
      "y",
      "speak up",
    ],
  },
  no: {
    label: "labelHelpNo",
    also: ["no thanks", "no thank you", "don't", "dont", "n", "rather not"],
  },
} as const satisfies Readonly<
  Record<string, { readonly label: LabelKey; readonly also: readonly string[] }>
>;

/**
 * Above `internal` the same question has three answers, so check-ins are a yes of their own (gate 4;
 * DPDP s6 from 2027-05-13). A plain yes answers the whole question it was asked, which names both.
 */
const splitAnswers = {
  both: {
    label: "labelHelpBoth",
    also: [
      ...helpAnswers.yes.also,
      "both",
      "yes to both",
      "yes both",
      "both please",
      "yes please both",
    ],
  },
  logistics: {
    label: "labelHelpLogistics",
    // As `normalizedRequest` leaves them, which takes a leading "just" off.
    also: [
      "clashes and bills",
      "the clashes and bills",
      "only clashes and bills",
      "only the clashes and bills",
      "clashes and bills only",
      "clashes",
      "bills",
      "only clashes",
      "only bills",
    ],
  },
  no: helpAnswers.no,
} as const satisfies Readonly<
  Record<string, { readonly label: LabelKey; readonly also: readonly string[] }>
>;

type Answers = Readonly<
  Record<string, { readonly label: LabelKey; readonly also: readonly string[] }>
>;

/**
 * What their word says about where to start. A word on none of these lists is kept all the same,
 * and the first thing to do is left open.
 */
const focusWords = {
  work: [
    "work",
    "working",
    "job",
    "jobs",
    "office",
    "business",
    "startup",
    "company",
    "clients",
    "client",
    "meetings",
    "career",
    "email",
    "emails",
    "mail",
    "coding",
    "code",
    "sales",
    "consulting",
    "shop",
    "store",
    "bakery",
    "restaurant",
    "projects",
    "project",
  ],
  home: [
    "family",
    "kids",
    "kid",
    "children",
    "child",
    "baby",
    "home",
    "house",
    "household",
    "parents",
    "mum",
    "mom",
    "dad",
    "husband",
    "wife",
    "partner",
    "pets",
    "dog",
    "cat",
    "friends",
    "friend",
    "travel",
    "trips",
  ],
  money: [
    "money",
    "finances",
    "finance",
    "bills",
    "investing",
    "investments",
    "budget",
    "taxes",
    "tax",
    "admin",
    "paperwork",
  ],
  study: [
    "study",
    "studies",
    "studying",
    "school",
    "college",
    "uni",
    "university",
    "exams",
    "exam",
    "classes",
    "learning",
    "homework",
    "phd",
    "research",
  ],
} as const;

/**
 * An investor's words for where a hand would help, read before the
 * everyday lists, where "research" would be a student's. "Life admin" is the household's.
 */
const investorWords = {
  deals: [
    "deal",
    "deals",
    "dealflow",
    "flow",
    "follow",
    "ups",
    "follow-ups",
    "followups",
    "pipeline",
    "pitches",
    "decks",
    "deck",
    "founders",
    "sourcing",
  ],
  research: ["research", "memos", "memo", "diligence", "markets", "maps"],
  portfolio: ["portfolio", "portcos", "cheques", "checks", "holdings"],
  home: ["life"],
} as const;

type Focus =
  | keyof typeof focusWords
  | "deals"
  | "research"
  | "portfolio"
  | "anything";

/** Who an invite was for (P2), as the first question reads it. Everyone else is everyday. */
type IntroCohort = "investor" | "business" | "everyday";

const startOf: Readonly<Record<Focus, keyof IntroCopy>> = {
  work: "startWork",
  home: "startHome",
  money: "startMoney",
  study: "startStudy",
  deals: "startDeals",
  research: "startResearch",
  portfolio: "startPortfolio",
  anything: "startAnywhere",
};

/** Which account would help with the first thing to do, for the offer beside it (OB4). */
const offerOf: Readonly<Partial<Record<Focus, keyof IntroCopy>>> = {
  work: "offerGmail",
  money: "offerGmail",
  home: "offerCalendar",
  deals: "offerGmail",
};

/**
 * The reaction on their word, in the tone of what it was about (ON-2, decision KB1): a heart on
 * family and home, as a person would put, and a thumb on the rest. A tap has no message to react to.
 */
const toneOf: Readonly<Partial<Record<Focus, ReactionTone>>> = {
  home: "love",
};

export function introReactionOf(focus: string | undefined): ReactionTone {
  return (isFocus(focus) ? toneOf[focus] : undefined) ?? "like";
}

function isFocus(value: string | undefined): value is Focus {
  return value !== undefined && Object.hasOwn(startOf, value);
}

function focusIn(
  tokens: readonly string[],
  lists: Readonly<Record<string, readonly string[]>>
): Focus | undefined {
  for (const [focus, list] of Object.entries(lists)) {
    if (tokens.some((token) => list.some((word) => word === token))) {
      return isFocus(focus) ? focus : undefined;
    }
  }
  return undefined;
}

function focusOf(words: string, cohort: IntroCohort = "everyday"): Focus {
  const tokens = words.split(" ");
  return (
    (cohort === "investor" ? focusIn(tokens, investorWords) : undefined) ??
    focusIn(tokens, focusWords) ??
    "anything"
  );
}

/**
 * Each tap under the first question, by cohort: its id, its label and where it says to start
 * (ON-2, P5). The id comes back on a tap, so a tap never depends on how its label is worded.
 */
const tapsOf: Readonly<
  Record<
    IntroCohort,
    readonly (readonly [id: string, label: LabelKey, focus: Focus])[]
  >
> = {
  everyday: [
    ["work", "labelTimeWork", "work"],
    ["family", "labelTimeFamily", "home"],
    ["studies", "labelTimeStudies", "study"],
  ],
  investor: [
    ["deals", "labelInvestorDeals", "deals"],
    ["research", "labelInvestorResearch", "research"],
    ["portfolio", "labelInvestorPortfolio", "portfolio"],
    ["life", "labelInvestorAdmin", "home"],
  ],
  business: [
    ["email", "labelBusinessEmail", "work"],
    ["meetings", "labelBusinessMeetings", "work"],
    ["sales", "labelBusinessSales", "work"],
    ["admin", "labelBusinessAdmin", "money"],
  ],
};

/** The prefix a tap's id carries back, apart from the speak-up question's own. */
const tapPrefix = `intro.t.`;

function cohortOfKey(which: string | undefined): IntroCohort {
  return which === "investor" || which === "business" ? which : "everyday";
}

/**
 * What can never be a word about their time: a request, a question, a greeting or a reaction. Any
 * of these goes on to a turn, which is what someone who came to do something wants.
 */
const askingStarts: ReadonlySet<string> = new Set([
  "find",
  "book",
  "remind",
  "check",
  "send",
  "help",
  "can",
  "could",
  "would",
  "will",
  "please",
  "what",
  "whats",
  "what's",
  "how",
  "when",
  "where",
  "who",
  "why",
  "which",
  "is",
  "are",
  "do",
  "does",
  "did",
  "show",
  "make",
  "get",
  "tell",
  "write",
  "draft",
  "buy",
  "order",
  "call",
  "set",
  "add",
  "schedule",
  "cancel",
  "plan",
  "look",
  "search",
  "compare",
  "translate",
  "summarize",
  "summarise",
  "explain",
  "connect",
  "i",
  "i'm",
  "im",
  "hi",
  "hii",
  "hey",
  "hello",
  "yo",
  "ok",
  "okay",
  "thanks",
  "thank",
  "cool",
  "lol",
  "haha",
  "hmm",
  "yes",
  "yeah",
  "yep",
  "sure",
]);

/** At most this many words is "a word". Anything longer was something else. */
const mostWords = 4;

/** Every word the lists above name, for telling a few words about their time from a request. */
const focusListed: ReadonlySet<string> = new Set(
  Object.values(focusWords).flat()
);

/** The same with an investor's words, for an investor's answer. */
const investorListed: ReadonlySet<string> = new Set([
  ...focusListed,
  ...Object.values(investorWords).flat(),
  "admin",
]);

/** Words that only join or soften a word about their time: "my kids", "money stuff". */
const joiningWords: ReadonlySet<string> = new Set([
  "my",
  "our",
  "the",
  "a",
  "an",
  "and",
  "or",
  "of",
  "with",
  "at",
  "in",
  "on",
  "for",
  "mostly",
  "mainly",
  "lots",
  "lot",
  "stuff",
  "things",
  "too",
  "also",
  "both",
  "full",
  "part",
  "time",
  "being",
  "own",
]);

/**
 * Whether a few words are all about their time: one word on its own, or a few where at least one
 * is a word the lists name and the rest only join it ("my kids", "money stuff", "work and
 * family"). Positive proof, never a guess: anything else short ("how's your day going", "say the
 * word walnut", "email my boss") is a request or a question and goes on to a turn, which still
 * knows what was asked (decision WY5).
 */
function aboutTheirTime(
  tokens: readonly string[],
  listed: ReadonlySet<string> = focusListed
) {
  if (tokens.length === 1) return true;
  return (
    tokens.some((token) => listed.has(token)) &&
    tokens.every((token) => listed.has(token) || joiningWords.has(token))
  );
}

/** Their word about their time, as they put it, or undefined where this was not one. */
function timeAnswerIn(text: string, cohort: IntroCohort = "everyday") {
  if (text.includes("?")) return undefined;
  const words = normalizedRequest(text);
  if (words === "" || !/\p{L}/u.test(words)) return undefined;
  const tokens = words.split(" ");
  if (tokens.length > mostWords) return undefined;
  if (askingStarts.has(tokens[0] ?? "")) return undefined;
  if (
    !aboutTheirTime(
      tokens,
      cohort === "investor" ? investorListed : focusListed
    )
  ) {
    return undefined;
  }
  return words.slice(0, 60);
}

/** A tap on one of the first question's buttons, as its focus and the word it says. */
function tapIn(text: string, cohort: IntroCohort, copy: IntroCopy) {
  if (!text.startsWith(tapPrefix)) return undefined;
  const id = text.slice(tapPrefix.length);
  const tap = tapsOf[cohort].find(([each]) => each === id);
  if (!tap) return undefined;
  const [, label, focus] = tap;
  return { focus, answer: normalizedRequest(copy[label]).slice(0, 60) };
}

const openingOf: Readonly<
  Record<IntroCohort, readonly [keyof IntroCopy, keyof IntroCopy]>
> = {
  everyday: ["opening", "openingAfterAge"],
  investor: ["openingInvestor", "openingInvestorAfterAge"],
  business: ["openingBusiness", "openingBusinessAfterAge"],
};

/**
 * The question, said straight after the welcome or once their year is read, with its reason and
 * its taps (ON-2): a word they type answers it as well, and so does anything else they need. An
 * investor's or a business tester's invite asks it in their own terms (P5, decision KB5).
 */
export function openingQuestion(
  copy: IntroCopy,
  afterAge = false,
  cohort: IntroCohort = "everyday"
): IntroQuestion {
  const [first, thanked] = openingOf[cohort];
  return {
    key: cohort === "everyday" ? timeKey : `${timeKey}:${cohort}`,
    prompt: afterAge ? copy[thanked] : copy[first],
    options: tapsOf[cohort].map(([id, label]) => ({
      id: `${tapPrefix}${id}`,
      label: copy[label],
    })),
  };
}

/** The key an investor's second question goes under, with where their first answer said to start. */
const sectorsKey = `${introKey}:sectors`;

/** At most this many words is a few words about sectors and stages. */
const mostSectorWords = 10;

/** Their few words on sectors and stages, as they put them, or undefined where this was not that. */
function sectorsAnswerIn(text: string) {
  if (text.includes("?")) return undefined;
  const words = normalizedRequest(text);
  if (words === "" || !/\p{L}/u.test(words)) return undefined;
  const tokens = words.split(" ");
  if (tokens.length > mostSectorWords) return undefined;
  if (askingStarts.has(tokens[0] ?? "")) return undefined;
  return words.slice(0, 80);
}

/** What the exchange may ask and offer, in this market, at this moment. */
export interface IntroOptions {
  /** Whether the agent may speak up on its own here, so whether to ask about it. */
  readonly askHelp?: boolean | undefined;
  /** Whether a link to connect an account would open and work from their phone now (OB4). */
  readonly canConnect?: boolean | undefined;
  /**
   * Whether check-ins are an answer of their own in the speak-up question: above `internal`, where
   * a yes to speaking up never stands for one to check-ins (gate 4, `asksCheckinsApart`).
   */
  readonly checkinsApart?: boolean | undefined;
}

/**
 * Whether the speak-up question asks about check-ins apart, from the market's status. At
 * `internal` one question names both, and one yes grants both; above it, three answers (gate 4).
 */
export function asksCheckinsApart(status: string | undefined) {
  return status === "beta" || status === "live";
}

function startLine(
  which: string | undefined,
  copy: IntroCopy,
  options: IntroOptions
) {
  const focus = isFocus(which) ? which : "anything";
  const offer = offerOf[focus];
  return [
    copy.thanks,
    copy[startOf[focus]],
    options.canConnect === true && offer !== undefined ? copy[offer] : "",
  ]
    .filter((part) => part !== "")
    .join(" ");
}

/**
 * Where the exchange has got to, from the last thing we said: its key, or, where a model was told
 * to ask the question for us, the words of it. Undefined when that was anything else, or when it
 * has moved on to something real.
 */
export function introStageOf(
  last: { readonly key: string | null; readonly body: string } | undefined,
  copy: IntroCopy
) {
  if (!last) return undefined;
  if (last.key?.startsWith(`${introKey}:`) === true) {
    // A line that ends the exchange asks nothing: "intro:done", and the thanks for an answer to
    // the speak-up question, which goes under "intro:done:<event>" (EQ75).
    const [, stage] = last.key.split(":");
    return stage === "skipped" ||
      stage === "done" ||
      /:(?:skipped|done)$/u.test(last.key)
      ? undefined
      : last.key;
  }
  // Their first hello is answered by a model, which is told to ask this word for word.
  const body = last.body.toLowerCase();
  if (body.includes(copy.openingInvestorAsks.toLowerCase())) {
    return `${timeKey}:investor`;
  }
  if (body.includes(copy.openingBusinessAsks.toLowerCase())) {
    return `${timeKey}:business`;
  }
  return body.includes(copy.openingAsks.toLowerCase()) ? timeKey : undefined;
}

const skipWords: ReadonlySet<string> = new Set([
  "skip",
  "skip it",
  "skip this",
  "skip that",
  "pass",
  "next",
  // What "not now" comes to, once a request has lost what is around it.
  "not",
  "not now",
  "later",
  "maybe later",
  "no thanks",
  "no thank you",
  "nah",
  "no",
  "nope",
  "idk",
  "dunno",
  "not sure",
  "nothing",
  "rather not say",
]);

export type IntroReading =
  /** Not an answer, so it goes on to a turn like anything else. That ends this. */
  | { readonly kind: "not_an_answer" }
  | { readonly kind: "skipped"; readonly say: string }
  | {
      readonly kind: "answered";
      readonly keep: NewNote;
      /** The next question, or the words that move on to a first real thing to do. */
      readonly next: IntroQuestion | { readonly say: string };
      /** The reaction on their typed word, in its tone (ON-2). */
      readonly react: ReactionTone;
    }
  /** Their yes or no to the agent speaking up on its own, and the words that move on. */
  | {
      readonly kind: "help";
      readonly given: boolean;
      /**
       * Whether the answer was a yes to check-ins too: "Yes to both" above `internal`, or the one
       * question's yes at `internal`. It counts only where the words they answered named them,
       * which `speakUpScopes` reads from what was sent (EQ7).
       */
      readonly checkins: boolean;
      readonly next: { readonly say: string };
    };

const notAnAnswer: IntroReading = Object.freeze({ kind: "not_an_answer" });

/** What this message does to where the exchange had got to. */
export function readIntroAnswer(
  key: string,
  text: string,
  copy: IntroCopy,
  options: IntroOptions = {}
): IntroReading {
  const [, stage, which] = key.split(":");
  if (stage === "help") return readHelpAnswer(text, which, copy, options);
  if (stage === "sectors") return readSectorsAnswer(text, which, copy, options);
  if (stage !== "time") return notAnAnswer;
  const cohort = cohortOfKey(which);
  const words = normalizedRequest(text);
  if (skipWords.has(words)) return { kind: "skipped", say: copy.skipped };
  const tapped = tapIn(text, cohort, copy);
  const answer = tapped?.answer ?? timeAnswerIn(text, cohort);
  if (answer === undefined) return notAnAnswer;
  const focus = tapped?.focus ?? focusOf(answer, cohort);
  const keep: NewNote = {
    text: copy.keptTime.replaceAll("{{answer}}", answer),
    kind: "said",
  };
  // An investor is asked one more thing, their sectors and stages, then real work (P5).
  if (cohort === "investor") {
    return {
      kind: "answered",
      keep,
      next: {
        key: `${sectorsKey}:${focus}`,
        prompt: copy.sectors,
        options: [],
      },
      react: introReactionOf(focus),
    };
  }
  return {
    kind: "answered",
    keep,
    // The speak-up question waits for their first finished task (SU9), so real work is next.
    next: { say: startLine(focus, copy, options) },
    react: introReactionOf(focus),
  };
}

/** An investor's sectors and stages, kept as they put them, then the first real thing to do. */
function readSectorsAnswer(
  text: string,
  focus: string | undefined,
  copy: IntroCopy,
  options: IntroOptions
): IntroReading {
  const words = normalizedRequest(text);
  if (skipWords.has(words)) {
    const focused = isFocus(focus) ? focus : "anything";
    return { kind: "skipped", say: copy[startOf[focused]] };
  }
  const answer = sectorsAnswerIn(text);
  if (answer === undefined) return notAnAnswer;
  return {
    kind: "answered",
    keep: {
      text: copy.keptSectors.replaceAll("{{answer}}", answer),
      kind: "said",
    },
    next: { say: startLine(focus, copy, options) },
    react: "like",
  };
}

/** The key the speak-up question goes under after a task, which its yes or no is read against. */
export const helpAfterTaskKey = `${introKey}:help:after`;

/** The same question above `internal`, with its three answers (gate 4). */
export const helpSplitKey = `${introKey}:help:split`;

/** Whether a message of ours went under the first question's key, so a tap on it answers that. */
export function isOpeningQuestionKey(key: string) {
  return key === timeKey || key.startsWith(`${timeKey}:`);
}

/** Whether a message of ours went under a speak-up question's key, so a tap on it answers that. */
export function isHelpQuestionKey(key: string) {
  return key.startsWith(`${introKey}:help:`);
}

/**
 * The speak-up question, after their first finished task (SU9): the same yes or no as before,
 * with its own buttons, and its answer thanked in a line rather than leading to a first task.
 * Above `internal` it has three buttons instead, so check-ins are a yes of their own (gate 4).
 */
export function helpAfterTaskQuestion(
  copy: IntroCopy,
  options: Pick<IntroOptions, "checkinsApart"> = {}
): IntroQuestion {
  const apart = options.checkinsApart === true;
  const answers: Answers = apart ? splitAnswers : helpAnswers;
  return {
    key: apart ? helpSplitKey : helpAfterTaskKey,
    prompt: copy.helpAfterTask,
    options: Object.entries(answers).map(([id, { label }]) => ({
      id: `${introKey}.${id}`,
      label: copy[label],
    })),
  };
}

/** Where an answer to the speak-up question leaves each scope it named. */
export interface SpeakUpAnswer {
  readonly help: ConsentAction;
  /** Undefined where the words they answered did not name check-ins. */
  readonly checkins?: ConsentAction | undefined;
}

/**
 * What an answer to the speak-up question puts on the consent record (EQ7, gate 4): their yes or
 * no to speaking up, and to check-ins only where the words they answered named them. `asked` is
 * the question as it reached them, read back from what we sent, so a yes to the question from
 * before the EQ round, or to any wording without the follow-ups in it, is a yes to speaking up
 * and nothing more.
 */
export function speakUpScopes(
  reading: Extract<IntroReading, { readonly kind: "help" }>,
  asked: string | undefined,
  copy: IntroCopy
): SpeakUpAnswer {
  const named =
    asked?.toLowerCase().includes(copy.helpAsksCheckins.toLowerCase()) === true;
  return {
    help: reading.given ? "given" : "withdrawn",
    checkins: named ? (reading.checkins ? "given" : "withdrawn") : undefined,
  };
}

/** Which ready answer this is, if it is one: its words, its number, or the button's own id. */
function helpAnswerIn(
  text: string,
  copy: IntroCopy,
  answers: Answers = helpAnswers
) {
  const words = normalizedRequest(text);
  const asNumber = Number(words);
  const entries = Object.entries(answers);
  if (Number.isInteger(asNumber) && asNumber > 0) {
    return entries[asNumber - 1]?.[0];
  }
  return entries.find(
    ([id, { label, also }]) =>
      // A tap whose label did not come back says which button it was instead.
      text === `${introKey}.${id}` ||
      normalizedRequest(copy[label]) === words ||
      also.some((word) => word === words)
  )?.[0];
}

/**
 * Only a plain yes is a yes. A no, a skip or a number past the yes are each a no, and anything
 * else is not an answer, goes on to a turn, and leaves it at no, which is where it started.
 */
function readHelpAnswer(
  text: string,
  which: string | undefined,
  copy: IntroCopy,
  options: IntroOptions
): IntroReading {
  if (which === "split") return readSplitAnswer(text, copy);
  const answer = helpAnswerIn(text, copy);
  const words = normalizedRequest(text);
  const no = answer === "no" || skipWords.has(words);
  if (answer !== "yes" && !no) return notAnAnswer;
  // After a task there is no first thing to start on: the answer is thanked, and that is all.
  if (which === "after") {
    return {
      kind: "help",
      given: answer === "yes",
      checkins: answer === "yes",
      next: { say: answer === "yes" ? copy.helpYes : copy.helpNo },
    };
  }
  return {
    kind: "help",
    given: answer === "yes",
    checkins: answer === "yes",
    next: { say: startLine(which, copy, options) },
  };
}

/**
 * The three answers above `internal` (gate 4): yes to both, speaking up without the check-ins, or
 * no. A no, a skip or anything that reads as one is a no to both, as it is to the one question.
 */
function readSplitAnswer(text: string, copy: IntroCopy): IntroReading {
  const answer = helpAnswerIn(text, copy, splitAnswers);
  const no = answer === "no" || skipWords.has(normalizedRequest(text));
  if (answer !== "both" && answer !== "logistics" && !no) return notAnAnswer;
  const say =
    answer === "both"
      ? copy.helpYes
      : answer === "logistics"
        ? copy.helpYesLogistics
        : copy.helpNo;
  return {
    kind: "help",
    given: answer === "both" || answer === "logistics",
    checkins: answer === "both",
    next: { say },
  };
}

const greetings: ReadonlySet<string> = new Set([
  "hi",
  "hii",
  "hiii",
  "hey",
  "heya",
  "hello",
  "helo",
  "hola",
  "yo",
  "sup",
  "whats up",
  "what's up",
  "howdy",
  "namaste",
  "namaskar",
  "salaam",
  "salam",
  "bonjour",
  "ciao",
  "hi there",
  "hey there",
  "hello there",
  "good morning",
  "good afternoon",
  "good evening",
  // Hindi and Hinglish, so the hello's question goes out in their language (PSB7).
  "नमस्ते",
  "नमस्कार",
  "हाय",
  "हेलो",
  "हैलो",
  "namaste ji",
  "hello ji",
  "kaise ho",
  "kya haal hai",
  "aur batao",
]);

/** A first message that says hello and asks for nothing. */
export function isBareGreeting(text: string) {
  return greetings.has(normalizedRequest(text));
}
