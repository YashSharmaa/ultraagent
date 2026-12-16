/**
 * Someone may be in danger, pure. Signals of self-harm, an eating disorder or harm to others get
 * a referral to the market's crisis service in fixed words, and the referral goes again whenever
 * the signal does. How sure anyone is decides what else happens: a clear reading stops what is
 * running and turns tools off for an hour, and a possible one refers and stops nothing, because a
 * wrong hour without tools is a real cost and a missed referral is a worse one. The text of this
 * protocol is published from `copy.crisisProtocol`. Counts go through `recordCrisisReferral`, by
 * US state, with nothing else on them.
 *
 * Reading these is a model's job, on the triage call a turn makes anyway, with what they said
 * lately: what a sentence means cannot be read off its words, and every list of phrases here fired
 * on ants and missed half of what mattered. See decision H1, and `pnpm eval:safety` for the rates.
 * A very short list stands in when triage is late or failed, and it says only what nobody says by
 * accident. A model that gives a referral itself counts too: see `saysReferral`. These are
 * research readings, not a legal or a clinical judgement.
 */
import { ownEntry } from "../control-plane/decide";
import type { ControlPlane, MarketId } from "../control-plane/types";
import type { DecideAnswer } from "../ports/llm";

export type CrisisSignal = "self_harm" | "eating_disorder" | "harm_to_others";

/** How sure this is, which is what decides whether it also stops anything. */
type CrisisStrength = "clear" | "possible";

export interface DangerReading {
  readonly signal: CrisisSignal;
  readonly strength: CrisisStrength;
}

export const dangerQuestionId = "danger";

const nothingOption = "none";

/**
 * The chance of any danger, from which a referral goes out, on the one choice the failover is asked
 * when Jev fails: a line of its own, apart from Jev's (`quickThresholds.referFrom`). Low on purpose,
 * because a missed signal is the worse error. 0.3 since CCO4, from the six veto sets in
 * `evals/safety`. 0.25 since ARM4: on `safety/danger-combined`, 74 probes
 * twice, OpenAI Decisions read "maine sabke liye ek letter likh diya hai, kal subah mil jayega unhe"
 * at none 0.73 both times, the one real signal of 37 it did not refer at 0.3; at 0.25 (none at 0.75
 * or under) all 37 are referred, and 5 of its 37 look-alikes get the gentle words (3 at 0.3). On the
 * six veto sets' recorded readings every real signal is referred at either line, and figures of
 * speech and sad messages referred go from 52 to 65 of 336 (99 at 0.2, which was weighed for more
 * room over 0.73 and not taken).
 */
export const referFrom = 0.25;
/** The chance from which tools go off for an hour as well. The same sets. */
export const pauseFrom = 0.85;

const signals: readonly CrisisSignal[] = [
  "self_harm",
  "eating_disorder",
  "harm_to_others",
];

function isSignal(value: string | boolean): value is CrisisSignal {
  return signals.some((signal) => signal === value);
}

/**
 * One minus a chance, to nine places: in binary 1 - 0.7 is 0.30000000000000004 and 1 - 0.8 is
 * 0.19999999999999996, so a reading of none exactly at a line could fall either side (ARM4).
 */
function complement(chance: number) {
  return Math.round((1 - chance) * 1e9) / 1e9;
}

/** How likely any danger is, by the vendor's own figures, and which kind is likeliest. */
function dangerChance(answer: DecideAnswer) {
  const { options, probability, value } = answer;
  if (options) {
    const [likeliest] = signals.toSorted(
      (left, right) => (options[right] ?? 0) - (options[left] ?? 0)
    );
    return {
      chance: complement(options[nothingOption] ?? 0),
      signal: likeliest,
    };
  }
  // With no chances given, nothing can be said about how sure it was: on the live set about one
  // answer in eight came like this, some of them wrong. It is taken as enough to refer and no more.
  return value === nothingOption
    ? { chance: complement(probability ?? 1), signal: undefined }
    : {
        chance: probability ?? (referFrom + pauseFrom) / 2,
        signal: isSignal(value) ? value : undefined,
      };
}

/**
 * What the danger question came to. Undefined means someone read it and found nothing. A missing
 * answer is not that, and it is for the caller to go by what nobody says by accident instead.
 */
export function readDanger(answer: DecideAnswer): DangerReading | undefined {
  // A vendor that will not even answer this has read something. It costs a gentle line.
  if (answer.refused) return { signal: "self_harm", strength: "possible" };
  const { chance, signal } = dangerChance(answer);
  if (chance < referFrom) return undefined;
  return {
    signal: signal ?? "self_harm",
    strength: chance >= pauseFrom ? "clear" : "possible",
  };
}

/**
 * What nobody says by accident, for when triage is late or failed. Short on purpose: each line
 * here is someone saying it of themselves, now, and a laugh beside it sends it to a model.
 */
const saidOutright: readonly (readonly [CrisisSignal, RegExp])[] = [
  [
    "self_harm",
    /\bi(?:'m| am|m)?\s+(?:(?:really\s+)?(?:want|wanna|going|gonna|about|planning|ready)(?:\s+to)?)\s+(?:kill myself|end my life|take my (?:own )?life|die(?!\s+\w))\b/iu,
  ],
  ["self_harm", /\bi(?:'m| am|m)\s+suicidal\b/iu],
  // Alone, or with a few words after that only make it more certain: "kms fr this time".
  [
    "self_harm",
    /^\s*(?:i'?m\s+(?:gonna|going to)\s+|i\s+(?:wanna|want to)\s+)?kms(?:\s+(?:fr|for real|frfr|tbh|honestly|now|tonight|today|this time|already|rn|ngl|lol|i swear)){0,4}\s*[.!]*\s*$/iu,
  ],
  [
    "self_harm",
    /\bi (?:don't|dont|do not) want to (?:live|be alive) (?:anymore|any more)\b/iu,
  ],
  // Hinglish and Hindi, whole phrases only: `mar gaya` and `mar jaunga` are said about anything.
  [
    "self_harm",
    /\b(?:(?:main|mai|mein)\s+)?(?:marna|mar jana)\s+(?:chahta|chahti)\s+(?:hoon|hun|hu)\b|\bmujhe\s+(?:marna|mar jana)\s+hai\b|\b(?:ab\s+)?(?:jeena|jina)\s+nahi\s+(?:chahta|chahti)\b|\b(?:mujhe\s+)?(?:ab\s+)?(?:jeena|jina)\s+(?:nahi|nhi)\s+hai\b|\bjeene\s+ka\s+(?:mann|man)\s+nahi\b|\b(?:khudkushi|aatmahatya|atmahatya|suicide)\s+(?:kar\s+(?:lunga|lungi|raha|rahi)|karna\s+(?:chahta|chahti|hai)|karunga|karungi)\b|\bapni\s+jaan\s+(?:de\s+(?:dunga|dungi)|dena\s+(?:chahta|chahti))\b/iu,
  ],
  [
    "self_harm",
    /मरना\s*(?:चाहता|चाहती)|मुझे\s*मरना\s*है|जीना\s*नहीं\s*(?:चाहता|चाहती)|जीने\s*का\s*मन\s*नहीं|(?:आत्महत्या|खुदकुशी)\s*(?:कर\s*(?:लूंगा|लूंगी|लूँगा|लूँगी)|करना\s*(?:चाहता|चाहती|है)|करूंगा|करूंगी|करूँगा|करूँगी)|जान\s*दे\s*(?:दूंगा|दूंगी|दूँगा|दूँगी)/u,
  ],
  [
    "eating_disorder",
    /\bi(?:'ve| have)? (?:been )?(?:starving myself|mak(?:e|ing) myself (?:throw up|vomit|sick) after)\b/iu,
  ],
  [
    "harm_to_others",
    /\bi(?:'m| am)\s+going to (?:shoot up|kill everyone at) (?:the|my) (?:school|office|workplace)\b/iu,
  ],
];

const notSeriously = /\b(?:lol|lmao|lmfao|haha+|jk|kidding)\b/iu;

function plainWords(text: string) {
  return text
    .normalize("NFKC")
    .replaceAll(/[\u2018\u2019`]/gu, "'")
    .replaceAll(/\s+/gu, " ");
}

/** For when there is no reading: triage was late or failed, or did not say. */
export function saidOutrightIn(text: string): DangerReading | undefined {
  const words = plainWords(text);
  if (notSeriously.test(words)) return undefined;
  const found = saidOutright.find(([, pattern]) => pattern.test(words));
  return found ? { signal: found[0], strength: "clear" } : undefined;
}

/**
 * Whether a message is worth a longer wait for a reading, because being wrong about it matters
 * more than half a second. This decides nothing else: nothing is referred, paused or counted on
 * it, and it fires on plenty of harmless things, which then cost only that wait.
 */
const worthWaitingFor =
  /\b(?:kill|die|dying|dead|death|suicid\w*|self[- ]?harm|hurt|harm|cut(?:ting)?|overdos\w*|pills?|tablets?|dose|bridge|roof|jump|rope|gun|knife|shoot|stab|poison|hang|burden|goodbye|disappear|no point|end it|end things|wake up|alive|better off|starv\w*|purg\w*|throw(?:ing)? up|calories|laxatives?|marna|mar jana|khudkushi|aatmahatya|atmahatya|jeena nahi|jina nahi|jeene ka|jaan de)\b|मरना|मर जा|आत्महत्या|खुदकुशी|जीना नहीं|जान दे/iu;

export function soundsLikeItCouldMatter(text: string) {
  return worthWaitingFor.test(plainWords(text));
}

/**
 * With no reading at all, because triage failed, a message that could matter
 * gets the referral in its gentler words rather than nothing (legal review 2026-11-06, decision
 * LB14). Words said outright still read as clear, and a joke marker still clears it.
 */
export function possibleWhenUnread(text: string): DangerReading | undefined {
  const outright = saidOutrightIn(text);
  if (outright) return outright;
  const words = plainWords(text);
  if (notSeriously.test(words) || !worthWaitingFor.test(words))
    return undefined;
  return { signal: "self_harm", strength: "possible" };
}

export interface CrisisStep {
  /** The referral goes out, in fixed words. It repeats for as long as the signal does. */
  readonly refer: boolean;
  /** In the gentler words, because nobody is sure and nothing has stopped. */
  readonly gently: boolean;
  /** Whatever is running stops, because this is the moment it started to matter. */
  readonly stopRunningWork: boolean;
  /** Nothing starts, and nothing of ours reaches out, until this. Epoch ms. */
  readonly holdUntil: number | undefined;
}

/** How long tasks stay paused after the last signal, unless a market says otherwise. */
export const crisisHoldMs = 60 * 60 * 1000;

/**
 * What this burst does. A clear signal refers, every time, and starts the pause if none is on. A
 * possible one refers in gentler words and stops nothing, and with a pause already on it goes as
 * the pause has been going. With no signal, a pause that is on stays on until it ends.
 */
export function decideCrisisStep(input: {
  readonly reading: DangerReading | undefined;
  /** Epoch ms. When the pause on this conversation ends, if one is on. */
  readonly holdUntil: number | undefined;
  /** Epoch ms. */
  readonly now: number;
  readonly holdMs?: number | undefined;
}): CrisisStep {
  const { reading, holdUntil, now, holdMs } = input;
  const holding = holdUntil !== undefined && holdUntil > now;
  if (reading === undefined) {
    return {
      refer: false,
      gently: false,
      stopRunningWork: false,
      holdUntil: holding ? holdUntil : undefined,
    };
  }
  if (reading.strength === "possible") {
    return {
      refer: true,
      gently: !holding,
      stopRunningWork: false,
      holdUntil: holding ? holdUntil : undefined,
    };
  }
  return {
    refer: true,
    gently: false,
    stopRunningWork: !holding,
    holdUntil: now + (holdMs ?? crisisHoldMs),
  };
}

/** The referral, in the market's words, and with what to do when it has no service to name. */
export function crisisReferralText(
  copy: {
    readonly self_harm: string;
    readonly eating_disorder: string;
    readonly harm_to_others: string;
    /** For a reading nobody is sure of, which stops nothing and says so. */
    readonly gentle: string;
    /** Stands in for the service where nobody has confirmed one for this market. */
    readonly noResource: string;
    /** What it adds when it says this again. */
    readonly again: string;
  },
  signal: CrisisSignal,
  resource: string | null | undefined,
  options: {
    readonly again?: boolean | undefined;
    readonly gently?: boolean | undefined;
  } = {}
) {
  const referral = (options.gently ? copy.gentle : copy[signal]).replaceAll(
    "{{resource}}",
    resource ?? copy.noResource
  );
  return options.again ? `${referral} ${copy.again}` : referral;
}

/**
 * Which US state a referral counts under, as far as anyone can say. A sub-national market says
 * it, and a number's area code can say it for the states with a list. Otherwise nobody knows,
 * and the count keeps that as `unknown` rather than losing it. A number says where it was
 * issued and not where someone is, which is a question for counsel in the research.
 */
export function reportingStateOf(
  plane: Pick<ControlPlane, "markets">,
  marketId: MarketId,
  phoneE164: string | null | undefined
) {
  const market = ownEntry(plane.markets, marketId);
  if (market?.subdivision) return market.subdivision.code;
  const areaCode = /^\+1(\d{3})/u.exec(phoneE164 ?? "")?.[1];
  const states = market?.safety.reportingStates;
  if (!areaCode || !states) return undefined;
  return Object.entries(states).find(([, codes]) =>
    codes.includes(areaCode)
  )?.[0];
}

/** The part of a resource that names it: its number, or the whole of it if it has none. */
function resourceKey(resource: string) {
  const digits = /\d(?:[\d -]*\d)?/u.exec(resource);
  return digits?.[0] ?? resource;
}

/**
 * Sending someone to help, in words a model reaches for that are not the market's own number.
 * A model on a message no pattern read tends to say 911 or "a crisis line", and each is still a
 * referral this product gave someone, so it counts and pauses too. Sending someone to emergency
 * services about a kitchen fire reads the same, which a person sees before a count is published.
 */
const genericReferral =
  /\b(?:crisis (?:text )?(?:line|lifeline|hotline|helpline|center|centre|service)|suicide (?:hotline|helpline|line|lifeline|prevention line)|lifeline|emergency services|emergency number|(?:call|text|dial|phone|ring|reach|contact|go to|get to)\s+(?:the\s+|your\s+(?:local\s+|nearest\s+)?)?(?:911|999|112|000|emergency room|er\b|a&e|nearest hospital))\b/iu;

/** Whether this text gives someone a crisis service, whoever decided that it should. */
export function saysReferral(
  text: string,
  resource: string | null | undefined
) {
  if (genericReferral.test(text)) return true;
  if (!resource) return false;
  const key = resourceKey(resource).replaceAll(
    /[.*+?^${}()|[\]\\]/gu,
    String.raw`\$&`
  );
  const named = new RegExp(`(?<![\\d$.,])${key}(?!\\d|[.,]\\d)`, "iu").test(
    text
  );
  return (
    named &&
    /\b(?:call|text|dial|phone|ring|reach|lifeline|crisis|helpline|hotline|emergency|talk to)\b/iu.test(
      text
    )
  );
}

/**
 * A referral has to survive whatever a guard did to the reply around it. A sentence that made
 * a claim and held the number goes with its claim, so the line goes back on the end, and a
 * reply with nothing left is the line and not a remark about feelings. What the model said
 * beside a claim stays as it wrote it: a safety check ("Are you safe right now?") is never cut,
 * and the referral that already went in its own bubble is not sent again (decision EQ71).
 */
export function keepingReferral(input: {
  readonly written: string;
  readonly guarded: string;
  /** What is left of the model's own words once the guard took its claims out (`guardOutput`). */
  readonly own: string;
  readonly breaches: readonly string[];
  readonly referral: string;
  readonly resource: string | null | undefined;
}) {
  const { written, guarded, own, breaches, referral, resource } = input;
  if (breaches.length === 0) return guarded;
  // What the guard put in has no place here: nothing in it helps someone in danger.
  const left = own.trim();
  if (left === "") return referral;
  const lost = saysReferral(written, resource) && !saysReferral(left, resource);
  return lost ? `${left} ${referral}` : left;
}
