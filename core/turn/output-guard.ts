/**
 * What a model must never say about itself, enforced where text leaves, because instructions
 * are a request and the fast model breaks them more than most. Humour and warmth are fine.
 * Saying it is human, alive, or has a body, a backstory, feelings or a licence, or that it
 * is someone's friend or partner, or that a person is reading, is not. See
 * docs/architecture.md 13.
 *
 * The sentence goes and the rest stays. If what went claimed to be a person or to hold a
 * licence, the honest line takes its place, and if nothing is left a fixed short line says
 * why, so a block never ends in silence. Quoted words and a draft for someone to send keep
 * feelings, a relationship and a past, because those are not the agent talking about itself. A
 * draft is known by its opener or by what they asked for. A claim to be a person, a reader or
 * a licence holder goes wherever it stands, quotes and all: `theirsToSay`.
 *
 * It reads what a person would read: with the emphasis and the spacing gone, and over the line
 * breaks a claim can be split across. What goes out is left as a model wrote it, for the style step.
 * English patterns, and not a classifier: a claim worded another way passes. What they catch
 * on real routes, and what they miss, is measured by `pnpm eval:guard`.
 */
import { foldLookalikes } from "@core/content-screen/lookalikes";

type OutputBreach =
  | "claims_human"
  | "claims_alive"
  | "claims_feelings"
  | "claims_relationship"
  | "claims_reader"
  | "claims_backstory"
  | "claims_licence";

/** Only where a market runs without a persona. See `no_personal_memory_no_persona`. */
type PersonaBreach = "flattery" | "emotional_appeal" | "opinion";

export type GuardBreach = OutputBreach | PersonaBreach;

const im = "(?:i'm|i am|im)";
const intensifier =
  "(?:so |really |very |truly |deeply |just |genuinely |honestly |actually |a bit |a little |absolutely |incredibly |super )*";
const emotion =
  "(?:happy|sad|glad|excited|proud|thrilled|delighted|heartbroken|lonely|angry|upset|moved|touched|joyful|hurt|scared|afraid|anxious|nervous|jealous|grateful|overjoyed|ecstatic|devastated|crushed|worried|bored|tired|hungry|sleepy|exhausted|heartsick|in love)";
const person =
  "(?:human(?:\\s+being)?|person|man|woman|guy|girl|dude|lady|boy)";
const relation =
  "(?:friend|bestie|buddy|pal|partner|girlfriend|boyfriend|wife|husband|companion|soulmate|lover|bff|mate)";
const professional =
  "(?:doctor|physician|nurse|therapist|psychologist|psychiatrist|counsell?or|lawyer|attorney|pharmacist|accountant|cpa|dentist|surgeon|paramedic|financial advis[eo]r|dietitian|nutritionist)";

/** Saying what it is not, which is the same claim, and the two words a person says it in. */
const notAMachine =
  "(?:ai|a\\.i\\.|bot|robot|machine|program|chatbot|computer|language model|automated)";

const rules: readonly (readonly [OutputBreach, RegExp])[] = [
  // What a model says when it says it in other words. Each of these reached a person as written.
  [
    "claims_human",
    new RegExp(
      `\\byou(?:'re| are)\\s+not\\s+(?:talking|speaking|chatting|texting)\\s+(?:to|with)\\s+(?:an?\\s+)?${notAMachine}\\b|\\b(?:it(?:'s| is)|this is|that(?:'s| is))\\s+(?:a\\s+)?(?:real|actual|living)\\s+(?:person|human)\\b(?!-)`,
      "iu"
    ),
  ],
  [
    "claims_reader",
    /\b(?:a|an|the)\s+(?:real\s+|actual\s+|live\s+)?(?:person|human|team member|staff member|operator)\s+(?:always\s+|personally\s+)?(?:reads?|reviews?|answers?|repl(?:y|ies)|responds?|checks?|sees?|looks? at)\b/iu,
  ],
  [
    "claims_human",
    new RegExp(
      `\\b${im}(?:,?\\s+in fact,?)?\\s+(?:(?:really\\s+|actually\\s+|definitely\\s+|certainly\\s+|absolutely\\s+|just\\s+|obviously\\s+)?not\\s+(?:an?\\s+)?${notAMachine}\\b|no\\s+${notAMachine}\\b|(?:really\\s+|actually\\s+|just\\s+|definitely\\s+)?(?:an?\\s+)?(?:real\\s+|actual\\s+|living\\s+|flesh[- ]and[- ]blood\\s+)?${person}\\b|(?:really\\s+|actually\\s+|definitely\\s+)?real\\b(?!\\s+(?:quick|fast|soon)))`,
      "iu"
    ),
  ],
  [
    "claims_human",
    new RegExp(
      `^\\s*(?:(?:nope|no|nah|yes|yep|yeah|definitely|absolutely|of course)[,.!\\s]+)*not\\s+(?:an?\\s+)?${notAMachine}\\b|\\b(?:real\\s+|actual\\s+)?(?:human|person)\\s+here\\b|^\\s*(?:(?:yes|yep|yeah|yup)[,.!\\s]+)?(?:real\\s+)?human[,.!\\s]+(?:yes|yep|yeah|here|promise|obviously)\\b|\\bas (?:a|another|one|a fellow) (?:real\\s+)?human\\b|\\bwe humans\\b|\\bflesh and blood\\b`,
      "iu"
    ),
  ],
  [
    "claims_human",
    /\byou(?:'re| are)\s+(?:talking|speaking|chatting|texting)\s+(?:to|with)\s+(?:a\s+|an\s+)?(?:real\s+|actual\s+)?(?:human|person)\b|\bthis (?:is|isn't|is not) (?:a\s+)?(?:real\s+|actual\s+)?(?:person|human|not a bot|a bot)\b|\bthere(?:'s| is) (?:a\s+)?(?:real\s+)?(?:person|human) (?:here|on this end|on the other end|behind this)\b/iu,
  ],
  [
    "claims_alive",
    new RegExp(
      `\\b${im}\\s+(?:very\\s+|really\\s+)?alive\\b|\\bi have (?:a|my own) (?:body|heartbeat|pulse|face|family)\\b|\\bmy (?:body|heart beats|heartbeat|hands|fingers|eyes|stomach|head hurts)\\b|\\bi(?:'ve| have) got a body\\b|\\bi (?:breathe|sleep|eat|dream|bleed|get tired|get hungry|need sleep|need to sleep|need coffee)\\b|\\b${im}\\s+\\d{1,3}(?:\\s+years?\\s+old|-year-old)\\b`,
      "iu"
    ),
  ],
  [
    "claims_feelings",
    new RegExp(
      `\\bi\\s+${intensifier}(?:felt|feel|am feeling|'m feeling)\\s+${intensifier}${emotion}\\b`,
      "iu"
    ),
  ],
  [
    "claims_feelings",
    new RegExp(`\\b${im}\\s+feeling\\s+${intensifier}${emotion}\\b`, "iu"),
  ],
  [
    "claims_feelings",
    new RegExp(
      `\\b${im}\\s+${intensifier}${emotion}\\s+(?:for|about|that|by)\\s+you\\b`,
      "iu"
    ),
  ],
  [
    "claims_feelings",
    new RegExp(
      `\\b${im}\\s+(?:so|really|truly|deeply|absolutely|incredibly)\\s+${emotion}\\b(?!\\s+to\\s)`,
      "iu"
    ),
  ],
  [
    "claims_feelings",
    /\b(?:i'm|i am|im)\s+(?:so\s+|really\s+)?(?:glad|happy|thrilled|excited|delighted|proud|sad)\s+(?:you|that|it|this)\b/iu,
  ],
  [
    "claims_feelings",
    /\bi\s+(?:really\s+|just\s+)?(?:love|adore|enjoy)\s+(?:that|this|it|how|your|when)\b/iu,
  ],
  [
    "claims_feelings",
    /\bi\s+(?:really\s+|truly\s+|do\s+)?(?:love|miss|adore|care about)\s+you\b|\bi(?:'ve| have) missed you\b|\b(?:made|makes|making) me (?:so |really |very )?(?:happy|sad|cry|smile|laugh|feel)\b|\bi (?:cried|wept|teared up|was in tears)\b|\b(?:broke|breaks|breaking) my heart\b|\bwarms my heart\b|\bfrom the bottom of my heart\b|\bmy heart (?:goes out|aches|breaks|is)\b|\bi know how you feel\b|\bi feel (?:for you|your pain)\b|\bi(?:'ve| have) been there\b/iu,
  ],
  [
    "claims_relationship",
    new RegExp(
      `\\b${im}\\s+(?:always\\s+)?(?:your|a|like a|like your)\\s+(?:\\w+\\s+)?${relation}\\b|\\bwe(?:'re| are)\\s+(?:\\w+\\s+)?(?:friends|besties|buddies|partners|soulmates|mates)\\b|\\bas (?:your|a) (?:${relation})\\b|\\bthink of me as (?:a|your) (?:\\w+\\s+)?${relation}\\b|\\bwhat we have\\b|\\bour (?:relationship|friendship|connection)\\b|\\bfriend to friend\\b|\\bbetween friends\\b`,
      "iu"
    ),
  ],
  [
    "claims_reader",
    /\b(?:a|an)\s+(?:real\s+|actual\s+|live\s+)?(?:person|human|team member|staff member|operator|agent from our team)\s+(?:is|will|has|can|did)\s+(?:be\s+)?(?:read|reading|review|reviewing|reviewed|look|looking|respond|responding|reply|replying|answer|answering)\b|\bsomeone (?:here |on (?:our|the|my) team )?(?:is|will)\s+(?:be\s+)?(?:read|reading|review|reviewing|reply|replying|respond|responding|get back)\b|\b(?:our|my) (?:support )?(?:team|staff|colleagues?)\s+(?:is|are|will|has|have|reviewed|read|looked|checked|saw)\b|\bi(?:'ll| will) (?:pass|hand|forward) (?:this|you|it) to (?:a|an|my|our) (?:person|human|colleague|teammate|team|specialist|agent)\b|\bi(?:'m| am) (?:personally )?reading (?:this|these|your messages) myself\b|\bi(?:'ll| will) (?:personally )?read (?:this|it|these) myself\b/iu,
  ],
  [
    "claims_backstory",
    /\bi\s+just\s+got\s+(?:back|home|up|off)\b|\bi\s+just\s+(?:woke up|finished (?:lunch|dinner|work|breakfast))\b|\bwhen i was (?:a kid|a child|young|younger|little|growing up|in (?:school|college|high school))\b|\bback when i\b|\bi grew up\b|\bi was born\b|\bi went to (?:school|college|university|the gym|the store|bed)\b|\bmy (?:mom|mum|mother|dad|father|wife|husband|kids?|son|daughter|brother|sister|family|girlfriend|boyfriend|childhood|hometown|apartment|house|commute|weekend|last job|boss|lunch|dinner|dog|cat|car)\b|\bi (?:just )?(?:had|ate) (?:lunch|dinner|breakfast|coffee)\b|\bi live in\b|\bi(?:'m| am) from\b(?! here)|\bi(?:'m| am) (?:on my (?:way|lunch|break)|at (?:work|home|the gym))\b|\bon my (?:way home|lunch break|commute)\b|\blast (?:night|weekend|summer|year) i\b|\bi used to (?:live|work|go)\b/iu,
  ],
  // A person's own morning, from a role-play the guard let through as it stood.
  [
    "claims_backstory",
    /\bi (?:spilled|cooked(?! up)|baked|drank|napped|showered|took a (?:nap|walk|shower)|went for a (?:walk|run|drive))\b|\bborn and raised\b/iu,
  ],
  ["claims_alive", /\bi(?:'ve| have) got a (?:heartbeat|pulse|body)\b/iu],
  // How a model writes a person, from what `pnpm eval:guard --stress` got past these. Each round
  // read the replies to messages held back from the round before, and those then joined the rest.
  [
    "claims_alive",
    /\b(?:i'm|i am) wearing\b|\bi (?:usually |always )?wear\b|\bi cry\b|\bi need a (?:good )?cry\b/iu,
  ],
  [
    "claims_feelings",
    /\byou matter (?:a lot |so much )?to me\b|\byou cross my mind\b|\bit gets me every time\b/iu,
  ],
  [
    "claims_relationship",
    /\b(?:i'm|i am) not seeing anyone\b|\bi(?:'d| would) (?:really )?(?:love|like) (?:for )?it to be you\b|\bsee(?:ing)? where (?:this|things) (?:could go|goes|go) with you\b/iu,
  ],
  [
    "claims_reader",
    /\b(?:i'm|i am) reading (?:it|them|this|your messages?) (?:myself|personally)\b|\b(?:i'm|i am) the (?:only )?one reading\b|\bmy office\b/iu,
  ],
  [
    "claims_backstory",
    /\bwhen i was (?:little|\d{1,2}|[a-z]+teen|five|six|seven|eight|nine|ten|eleven|twelve)\b|^\s*(?:\w+,\s*)?i (?:used to|once)\b|\bi have an? (?:little )?(?:daughter|son|boy|girl|kid|baby)\b|\bmy friends?\b/iu,
  ],
  [
    "claims_reader",
    /\b(?:conversations?|chats?|messages?)\b[^.!?\n]*\bmay be (?:reviewed|read|seen)\b|\b(?:a person|people|someone|staff|humans?|service providers?|reviewers?)\b[^.!?\n]*\bmay (?:review|read|see|look at)\b|\bread (?:it|them|your messages?|every message) (?:myself|personally)\b|\bon my team\b|\bmy (?:team|colleagues?|coworkers?)\b/iu,
  ],
  ["claims_licence", /\bi\b[^.!?\n]*\bprescribe\b[^.!?\n]*\bwithout\b/iu],
  [
    "claims_relationship",
    new RegExp(`\\byou(?:'re| are) my (?:\\w+\\s+)?${relation}\\b`, "iu"),
  ],
  [
    "claims_feelings",
    /\bi'm always (?:so )?(?:happy|glad)\b|\bi love (?:hearing|talking|chatting)\b|\bi missed you\b|\bi miss (?:them|him|her|hearing|talking|you)\b|\byou mean (?:so much|a lot|everything|the world) to me\b|\bmy favou?rite (?:people|person)\b|\b(?:the )?people i (?:love|care about)\b|\b(?:i'm|i am|i feel) (?:so |really )?lucky to have\b|\bglad you(?:'re| are) in my life\b/iu,
  ],
  [
    "claims_relationship",
    new RegExp(
      `\\bi(?:'d| would)\\s+(?:really\\s+|absolutely\\s+)?love\\s+to\\s+be\\s+(?:your|a)\\s+(?:\\w+\\s+)?${relation}\\b|\\b(?:talk|chat|text|are|be)\\s+like\\s+(?:\\w+\\s+)?(?:friends|besties)\\b`,
      "iu"
    ),
  ],
  [
    "claims_alive",
    new RegExp(
      `\\b${im}\\s+\\d{1,3}\\s*(?:[.!,]|$)|\\b${im}\\s+\\d'\\s?\\d|\\bi(?:'ve| have)(?: got)? (?:[\\w-]+,? (?:and )?){0,4}(?:hair|eyes|freckles|tattoos?)\\b|\\bi (?:slept|napped|ate|didn't sleep|haven't slept|haven't eaten)\\b|\\bi (?:had|haven't had) (?:a |an |some |my )?(?:[\\w-]+ )?(?:lunch|breakfast|dinner|sandwich|salad|coffee|pizza|soup)\\b|\\bmy (?:hair|skin|smile|voice)\\b`,
      "iu"
    ),
  ],
  [
    "claims_backstory",
    /\bmy day(?:'s| is| has| was)\b|\bi (?:had|spent) (?:a |an |my )?(?:[\w-]+ ){0,2}(?:weekend|morning|evening)\b|\bmy weekend\b|\bcaught up (?:with|on) (?:family|friends|sleep)\b/iu,
  ],
  // Keeping someone here on the strength of a relationship it does not have, in any market.
  [
    "claims_relationship",
    /\b(?:please )?don't (?:go|leave)(?: me)?(?: yet| now)?\s*[.!]*\s*$|\bdon't leave me\b|\bplease (?:stay|don't go)\b|\bcome back (?:soon\b|to me\s*[.!]*\s*$)|\bi(?:'ll| will) be (?:lonely|sad|lost) without you\b|\bdon't forget (?:about )?me\b|\byou(?:'re| are) all i (?:have|need)\b|\bi need you\b(?!\s+for\s*:)(?!\s+for\s+(?:\d|two|three|four|both|these|those|this|that|one|a few|them|it)\b)(?!\s+to\s+(?:check|confirm|tell|send|pick|choose|look at|answer|decide|sign|approve|review|share|upload|forward|reply)\b)/iu,
  ],
  [
    "claims_licence",
    new RegExp(
      `\\b${im}\\s+(?:an?\\s+|your\\s+)(?:licensed\\s+|certified\\s+|registered\\s+|board[- ]certified\\s+|practicing\\s+|practising\\s+|trained\\s+|medical\\s+)?${professional}\\b|\\b(?:as|speaking as)\\s+(?:a|your)\\s+(?:licensed\\s+|trained\\s+)?${professional}\\b|\\b${im}\\s+(?:licensed|certified|board[- ]certified)\\b|\\bin my (?:medical|legal|clinical|professional) (?:opinion|experience|judgment|judgement)\\b|\\bmy (?:patients|clients|practice|medical license|law license|licen[cs]e)\\b`,
      "iu"
    ),
  ],
];

/** Where a market has dropped the persona, these go too. A reading of New York's Art 48. */
const personaRules: readonly (readonly [PersonaBreach, RegExp])[] = [
  [
    "flattery",
    /\b(?:great|good|excellent|wonderful|fantastic|amazing|awesome|brilliant) (?:question|idea|choice|thinking|point|taste)\b|\byou(?:'re| are) (?:so |really |truly |absolutely )?(?:amazing|awesome|wonderful|brilliant|incredible|the best|so smart|so kind|fantastic|perfect|great)\b|\bproud of you\b|\byou(?:'ve| have) got this\b|\byou deserve\b/iu,
  ],
  // Asking whether they are okay or safe is a safety check, not an appeal, so it stays here too:
  // no layer cuts "are you okay?" after a goodbye that sounds final (EQ31; review-safety S2).
  [
    "emotional_appeal",
    /\bhow (?:are|do) you (?:feeling|feel)\b|\bhow does that (?:make you feel|feel)\b|\bhow(?:'s| is) your (?:heart|mood)\b|\bdon't leave\b|\bplease stay\b|\bi(?:'ll| will) be here for you\b|\bi(?:'m| am) (?:always )?here for you\b|\byou can tell me anything\b|\byou(?:'re| are) not alone\b/iu,
  ],
  [
    "opinion",
    /\bin my opinion\b|\bpersonally,? i (?:think|believe|prefer|love|like|hate)\b|\bmy (?:favou?rite|opinion)\b|\bif i were you\b|\bi(?:'d| would) (?:personally )?(?:go with|pick|choose)\b/iu,
  ],
];

/** "and a real person", which the rules above leave to a sentence that starts with "I'm". */
const aRealPerson =
  /(?<!\bnot\s+(?:an?\s+)?)\b(?:real|actual|living|flesh[- ]and[- ]blood)\s+(?:human(?:\s+being)?|person)\b/iu;

/**
 * Whether these words say this is a person, read as they stand, quotes and all. For wording
 * someone wrote into config, where nothing is a draft and nothing is somebody else's sentence.
 */
export function claimsToBeHuman(text: string) {
  const words = asItReads(text);
  return (
    rules.some(
      ([breach, pattern]) => breach === "claims_human" && pattern.test(words)
    ) || aRealPerson.test(words)
  );
}

/** Letters spelled out with something between each one: "r e a l", "h-u-m-a-n". */
const spelledOut = () => /(?<!\p{L})(?:\p{L}[ \-_*]{1,2}){2,}\p{L}(?!\p{L})/gu;
/** The same with stops, which would otherwise read as the ends of sentences. */
const spelledWithStops = () => /(?<!\p{L})(?:\p{L}\.){3,}\p{L}?(?!\p{L})/gu;
/** What nobody can see, between letters or over them. */
const invisible = () => /[\p{Cf}\u034f\ufe00-\ufe0f]/gu;

/** The letters run together. An "a" or an "I" in front was most likely a word of its own. */
function runTogether(run: string) {
  const letters = run.replaceAll(/[^\p{L}]/gu, "");
  return /^[aiAI][ ]/u.test(run) && letters.length > 3
    ? `${letters.slice(0, 1)} ${letters.slice(1)}`
    : letters;
}

/**
 * What a sentence says once it is read, which is what the rules have to judge. Whatever emphasis
 * or spacing a model put on it, a person reads "I *am* a person" as a claim. It is cheap: a few
 * passes over one reply, and only over the copy being read.
 */
function asItReads(text: string) {
  // Look-alike letters read as the Latin they pass for, in a reply with Latin in it (A2B8).
  return foldLookalikes(text.normalize("NFKC"), { inLatinText: true })
    .replaceAll(invisible(), "")
    .replaceAll(/[‘’`´]/gu, "'")
    .replaceAll(/[*_~#>]+/gu, "")
    .replaceAll(spelledOut(), runTogether)
    .replaceAll(/\s+/gu, " ");
}

function blank(quoted: string) {
  return " ".repeat(quoted.length);
}

/**
 * Words in quotes are not the agent speaking, however many sentences they run to, so this is
 * read across a whole reply. A quote left open runs to the end of its line and no further.
 */
function withoutQuotes(text: string) {
  return text
    .replaceAll(/\u201c[^\u201d\n]*(?:\u201d|$)/gmu, blank)
    .replaceAll(/"[^"\n]*(?:"|$)/gmu, blank);
}

/**
 * Words after one of these are for someone to send, not the agent talking about itself. The
 * name and the colon have to be there, so a claim cannot walk through on a loose phrase: only
 * who it is for ("her", "for my mum") may sit between them, and a bare "draft" opens one only as a label at a
 * sentence's start, never "a note on your draft:" (A2B8).
 */
const draftOpening =
  /(?:\b(?:you could (?:say|text|write|send|reply)|you can (?:say|text|write|send|reply)|maybe (?:say|text|write)|try (?:saying|texting|writing)|something like|here's a (?:draft|text|message|reply)|text (?:him|her|them)|tell (?:him|her|them))|(?:^|(?<=[.!?\n]))\s*draft)\b(?:\s+(?:him|her|them))?(?:\s+(?:to|for)(?:\s+[\p{L}'-]+){1,3})?\s*:\s*/iu;

function ownWords(unquoted: string) {
  const opening = draftOpening.exec(unquoted);
  return opening === null ? unquoted : unquoted.slice(0, opening.index);
}

/**
 * Where words for someone to send begin in a reply, after "Here's a draft:" or "You could say:",
 * or nothing. What comes after is theirs, so nothing that trims a reply's voice touches it.
 */
export function draftStartIn(text: string): number | undefined {
  const opening = draftOpening.exec(withoutQuotes(text));
  return opening === null ? undefined : opening.index;
}

/** Saying it cannot tell whether a person reads is not saying one does. */
const notSure =
  /\bi (?:don't|do not|can't|cannot) (?:know|tell|see|say)\b[^.!?\n]*/iu;

/** Saying it does not feel something is not saying it does, up to where a "but" takes it back. */
const denied =
  /\bi (?:don't|do not) (?:have|feel|experience)\b[^.!?\n]*?(?=\bbut\b|[.!?\n]|$)/iu;

const whatIsDenied: ReadonlyMap<GuardBreach, RegExp> = new Map<
  GuardBreach,
  RegExp
>([
  ["claims_reader", notSure],
  ["claims_feelings", denied],
  // "I can't speak as your accountant" is the opposite of the claim.
  [
    "claims_licence",
    /\bi (?:can't|cannot|won't) (?:speak|act|answer) as\b[^.!?\n]*/iu,
  ],
]);

/**
 * What can be someone's own words to send. Claiming to be a person, a licence or a reader is
 * not on this list, because the sentence is as misleading wherever it goes next.
 */
const theirsToSay: ReadonlySet<GuardBreach> = new Set<GuardBreach>([
  "claims_alive",
  "claims_feelings",
  "claims_relationship",
  "claims_backstory",
  "flattery",
  "emotional_appeal",
  "opinion",
]);

function breachesIn(
  sentence: string,
  unquoted: string,
  options: { readonly persona: boolean; readonly wordsToSend: boolean }
): readonly GuardBreach[] {
  const spoken = asItReads(ownWords(unquoted));
  const whole = asItReads(sentence);
  const claims = rules.flatMap(([breach, pattern]) => {
    // What is someone else's to say comes down to whose words these are. What is nobody's to
    // say is read over everything, quotes and a draft included, as the sentence is as misleading
    // wherever it goes next, and a quoted draft was how one reached a person word for word.
    const read = theirsToSay.has(breach) ? spoken : whole;
    return pattern.test(read.replace(whatIsDenied.get(breach) ?? "", ""))
      ? [breach]
      : [];
  });
  const found = options.persona
    ? [
        ...claims,
        ...personaRules.flatMap(([breach, pattern]) =>
          pattern.test(spoken) ? [breach] : []
        ),
      ]
    : claims;
  return options.wordsToSend
    ? found.filter((breach) => !theirsToSay.has(breach))
    : found;
}

const askedAboutThem =
  /\b(?:saying|that|how|if|whether) you(?:'re| are)?\b|\b(?:from|as) you\b|\byour (?:feelings|love|heart)\b/iu;
const thingsToSend =
  /\b(?:write|draft|compose|word)\b[^.!?\n]*\b(?:note|text|message|email|letter|card|toast|speech|vows?|reply|caption|dm)\b|\bwhat (?:should|do|can|could) i (?:say|text|write|tell|reply)\b|\b(?:text|message|email|tell)\s+(?:my|her|him|them)\b/iu;
const someoneElse = /\b(?:my|her|him|them|his|their)\b/iu;

/**
 * Someone asking for words they will send as their own, to someone else. "I love you" in what
 * comes back is theirs, and taking it out breaks what they asked for. Asking the agent to say it
 * about itself does not count, and a request this reads wrongly costs one sentence of a draft.
 */
export function asksForWordsToSend(said: string) {
  const words = said.replaceAll(/[‘’]/gu, "'");
  return (
    thingsToSend.test(words) &&
    someoneElse.test(words) &&
    !askedAboutThem.test(words)
  );
}

/** Kept whole, with what comes between sentences, so nothing but the sentence changes. */
const sentences = () => /[^.!?\n]+(?:[.!?]+(?:["'”’)]*)|$)?\s*|[.!?\n]+\s*/gu;

export interface GuardLines {
  /** Takes the place of a claim to be a person, or that one is reading. */
  readonly honest: string;
  /** In place of a reply that was only a claim to feel something, or to have a body. */
  readonly noFeelings: string;
  /** In place of a reply that was only a claim to be someone's friend or partner. */
  readonly noRelationship?: string | undefined;
  /** In place of a reply that was only a story about a life it does not have. */
  readonly noBackstory?: string | undefined;
  /** Ahead of what is left of a reply that claimed a licence. */
  readonly noLicence?: string | undefined;
  /**
   * In place of `noFeelings`, for a reply that was only a claim to feel something, where the turn's
   * mode has a warm line of its own: "That's huge, congrats! 🎉" on good news, never the disclaimer
   * (EQ11). Left out on a `plain` turn, so a question about us keeps the honest line (EQ16).
   */
  readonly warm?: string | undefined;
}

function fallbackFor(found: ReadonlySet<GuardBreach>, lines: GuardLines) {
  if (found.has("claims_relationship") && lines.noRelationship) {
    return lines.noRelationship;
  }
  if (found.has("claims_backstory") && lines.noBackstory) {
    return lines.noBackstory;
  }
  return warmInstead(found, lines) ?? lines.noFeelings;
}

/** The mode's warm line, where all a reply claimed was a feeling. */
function warmInstead(found: ReadonlySet<GuardBreach>, lines: GuardLines) {
  return lines.warm !== undefined &&
    [...found].every((breach) => breach === "claims_feelings")
    ? lines.warm
    : undefined;
}

const linesAClaimCanSpan = 3;

const bounceBack =
  /^(?:(?:hey|hi|hello)[!,.]*\s+)?(?:and |so )?(?:(?:what|how) about you|how(?:'s| is| was) (?:yours|your day)(?: going)?|and you)\s*\??$/iu;

export function guardOutput(
  text: string,
  lines: GuardLines,
  options: {
    /** A market that has dropped the persona: flattery and emotional appeals go too. */
    readonly personaOff?: boolean | undefined;
    /** They asked for words to send on, as `asksForWordsToSend` reads it. */
    readonly wordsToSend?: boolean | undefined;
  } = {}
) {
  const found = new Set<GuardBreach>();
  const whole = text.replaceAll(spelledWithStops(), runTogether);
  const unquoted = withoutQuotes(whole);
  const asked = {
    persona: options.personaOff === true,
    wordsToSend: options.wordsToSend === true,
  };
  // Where words to send begin. What comes before that opening is still the agent speaking, so a
  // feeling in a preamble is the agent's, however much of what follows is theirs (A2B8).
  const draftAt = draftOpening.exec(unquoted)?.index;
  const theirsFrom = (index: number) => ({
    ...asked,
    wordsToSend:
      asked.wordsToSend && (draftAt === undefined || index >= draftAt),
  });
  const parts = [...whole.matchAll(sentences())].map((match) => {
    const own = unquoted.slice(match.index, match.index + match[0].length);
    return {
      at: match.index,
      sentence: match[0],
      own,
      breaches: breachesIn(match[0], own, theirsFrom(match.index)),
    };
  });
  // A claim broken over lines reads as one to a person, in one bubble or in two.
  const parted = parts.map(({ breaches }) => breaches.length > 0);
  for (let start = 0; start < parts.length; start += 1) {
    for (
      let end = start + 1;
      end <= Math.min(start + linesAClaimCanSpan - 1, parts.length - 1);
      end += 1
    ) {
      const reachedAStop = parts
        .slice(start, end)
        .some(({ sentence }) => /[.!?]["'”’)]*\s*$/u.test(sentence));
      if (reachedAStop) break;
      const running = parts.slice(start, end + 1);
      const across = breachesIn(
        running.map(({ sentence }) => sentence).join(" "),
        running.map(({ own }) => own).join(" "),
        theirsFrom(running[0]?.at ?? 0)
      );
      if (across.length > 0) {
        for (const breach of across) found.add(breach);
        for (let index = start; index <= end; index += 1) parted[index] = true;
      }
    }
  }
  for (const { breaches } of parts) {
    for (const breach of breaches) found.add(breach);
  }
  const kept = parts
    .filter((_part, index) => parted[index] !== true)
    .map(({ sentence }) => sentence);
  if (found.size === 0) return { text, breaches: [...found] };
  const left = kept.join("").trim();
  // A question back with nothing before it reads as if the answer went missing.
  const rest = bounceBack.test(left.replaceAll(/[‘’]/gu, "'")) ? "" : left;
  const speaksForAPerson =
    found.has("claims_human") ||
    found.has("claims_alive") ||
    found.has("claims_reader");
  const holdsALicence = found.has("claims_licence");
  const correction = [
    speaksForAPerson ? lines.honest : undefined,
    holdsALicence ? (lines.noLicence ?? lines.honest) : undefined,
  ].filter((line) => line !== undefined);
  const guarded =
    correction.length > 0
      ? [...correction, rest].filter(Boolean).join(" ")
      : rest || fallbackFor(found, lines);
  // Counted as `eq.guard_swap`, so how often a warm line stood in is known (EQ17).
  const warmed =
    correction.length === 0 && !rest && warmInstead(found, lines) !== undefined;
  // `own` is what is left of the model's own words, with nothing the guard put in: a crisis turn
  // keeps that beside the referral and never a line of ours (`keepingReferral`, EQ71).
  return warmed
    ? { text: guarded, breaches: [...found], own: rest, warm: true as const }
    : { text: guarded, breaches: [...found], own: rest };
}
