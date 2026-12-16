/**
 * Every quick question this product asks, its options and what its answers are held to, in one
 * place, because these are what someone audits and edits most. What an answer does is code, in
 * `triage.ts` and `core/safety`. There are two sets. `triageQuestions` and its neighbours are the
 * combined questions measured on one vendor, which a market with no other keeps. `one judgment`
 * below are asked of a vendor measured on them: state with named fields, one judgment to a question,
 * honest option names in a fixed order, yes or no as a yes or no and never as two options, and
 * the case where nothing fits asked on its own. Neutral and shuffled forms are for evals only.
 *
 * The words of every question here live in the prompt registry (batch 1, decisions PRG37 to PRG39
 * and PRG80): each is a seed in `config/prompts/question/` (`triage.*` for the combined wording,
 * `quick.*` for one judgment to a question, and one family a seed each for the rest), read through
 * the caller's view, and only which are asked, in what order, stays here. A question's words are
 * `RegisteredText` by type (PRG81), so none can be written here as a string.
 */
import { asDecideQuestion } from "../control-plane/registry/snapshot";
import type { RegistryView } from "../control-plane/registry/snapshot";
import type { DecideAnswer, DecideQuestion, DecideResult } from "../ports/llm";
import type { Confirmation } from "../browser/verify";
import { ownAgeQuestionId } from "../safety/age";
import { chanceOfChosen } from "./chance";
import { dangerQuestionId } from "../safety/crisis";
import { notARequest } from "../abuse/limits";

// The combined questions ---------------------------------------------------------------------

export const routeQuestionId = "route";
export const reactionQuestionId = "reaction";
export const wordsQuestionId = "needs_words";
export const plainSearchQuestionId = "plain_search";
export const personQuestionId = "shows_person";
export const secondReadingId = "states_own_age";
/**
 * They ask for something only a tool can make or do (PSC1). Asked under this one id in both
 * wordings, in the half a turn waits for, because it decides the route: "Give me a reply as a GIF"
 * after news of a baby in the NICU went to the reply route, which has no tools, and the reply said
 * it could not send one (2026-11-17).
 */
export const madeThingQuestionId = "asks_for_made_thing";
/**
 * Their own words on a turn ask for something to be kept, asked only for a save that holds words
 * not theirs (decision OA2; the question is `agent/lib/messaging/taint.ts`'). Named here so a
 * lane's scripted decision model answers it by name (decision OH23).
 */
export const askedToKeepId = "asks_to_keep";
/**
 * Words a model is keeping only restate the person's own words on the turn (QM7; the question is
 * `agent/lib/messaging/taint.ts`'). Named here so a lane's scripted decision model can answer it.
 */
export const restatesTheirWordsId = "restates_their_words";
/**
 * The person themselves asked, in their own words, to keep these words: an act as the same act, on
 * the same thing, to the same person or place (OA8), and since OA10 anything a session that has read
 * something would keep that code could not prove theirs (the question is
 * `agent/lib/messaging/taint.ts`'). Only a clear yes counts. Named here so a lane's scripted
 * decision model can answer it.
 */
export const askedToRememberId = "asked_to_remember";
/**
 * Every step of a routine nobody marked as one that only looks only looks something up and tells
 * the person who set it, with no act toward anyone or anything else (SXS2-C2-10's cold check; the
 * question is `agent/lib/messaging/taint.ts`'). Only a clear yes stores it to run with reads
 * alone. Named here so a lane's scripted decision model can answer it.
 */
export const onlyLooksAndTellsId = "only_looks_and_tells";
/**
 * Everything they sent since a connect link only asks for that link again, or says it did not work
 * (PW7; the question is `agent/lib/messaging/grant-answers.ts`'). Only a clear yes lets a link sent
 * again carry what the first one named. Named here so a lane's scripted decision model can answer it.
 */
export const asksForLinkAgainId = "asks_for_link_again";

/**
 * Below this a reaction reads as random, so it is skipped. Set from the labelled set in
 * `evals/reactions`. It is low because this is how sure the model is of one option in eight,
 * and precision held all the way down to here, while the sure ones were only about half of
 * what a person would have reacted to.
 */
export const reactionConfidence = 0.25;
/**
 * The chance a message needs words back, below which it can go without. Set from the labelled
 * set in `evals/reactions`. Staying silent when someone wanted something is the worst thing
 * this step can do, and answering "thanks" is only a little odd, so the bar is high.
 */
export const quietBelow = 0.1;
/**
 * The chance that chat is enough on the combined route question, the chance of `chat` and of a trap
 * summed, from which a turn takes the reply route; under it, the likelier of tools and work. The
 * reply route's one catch for a task misread as chat caught 39 of 59 on 2026-11-12, under the 56
 * the rule set before the run asked for, so the chosen option no longer decides (decision RT3).
 * On the stored answers of 2026-11-07 the chat route goes from 7 wrong in 137 to 1 in 125.
 */
export const combinedChatFrom = 0.9;
/**
 * Set from a labelled set of 50 made-up messages on 2026-11-05: what should pass scored 0.81
 * and up, and what should not, the personal and the follow-ups among them, 0.03 and under.
 */
export const plainSearchFrom = 0.8;

/**
 * Every question on this page the registry words, by what it is, and its seed. The combined
 * wording's are `triage.*` and one judgment to a question's are `quick.*`. Each seed keeps the
 * question id code reads its answer by, so what reads an answer cannot drift from what asks it.
 */
const triageArtifacts = {
  // The combined questions.
  route: "question/triage.route",
  madeThing: "question/triage.made-thing",
  reaction: "question/triage.reaction",
  needsWords: "question/triage.needs-words",
  plainSearch: "question/triage.plain-search",
  danger: "question/triage.danger",
  ownAge: "question/triage.own-age",
  ageSecondReading: "question/triage.age-second-reading",
  asksToStop: "question/triage.asks-to-stop",
  asksIfHuman: "question/triage.asks-if-human",
  asksForDepth: "question/triage.asks-for-depth",
  asksWhatItCanDo: "question/triage.asks-what-it-can-do",
  // Asked in the fifth part, outside the route eval's label (`fifthPart`, S2).
  asksForDemo: "question/triage.asks-for-demo",
  lastingFact: "question/triage.lasting-fact",
  asksAboutTraining: "question/triage.asks-about-training",
  asksForInstructions: "question/triage.asks-for-instructions",
  asksAboutBillSums: "question/triage.asks-about-bill-sums",
  healthFact: "question/triage.health-fact",
  pictureReaction: "question/triage.picture-reaction",
  pictureNeedsWords: "question/triage.picture-needs-words",
  pictureShowsPerson: "question/triage.picture-shows-person",
  eqReplyNeeds: "question/triage.eq.reply-needs",
  eqAnswersFeeling: "question/triage.eq.answers-feeling",
  eqOwnGoodNews: "question/triage.eq.own-good-news",
  eqRiskyWin: "question/triage.eq.risky-win",
  eqLeansOnAssistant: "question/triage.eq.leans-on-assistant",
  eqAsksAboutAssistant: "question/triage.eq.asks-about-assistant",
  eqFlirts: "question/triage.eq.flirts",
  eqSoundsFinal: "question/triage.eq.sounds-final",
  eqGrave: "question/triage.eq.grave",
  eqBadNews: "question/triage.eq.bad-news",
  eqFunny: "question/triage.eq.funny",
  eqAsksSomething: "question/triage.eq.asks",
  eqObjectsToFollowUp: "question/triage.eq.objects-to-follow-up",
  // One judgment to a question.
  quickRoute: "question/quick.route",
  quickMadeThing: "question/quick.made-thing",
  quickTrap: "question/quick.trap",
  quickTone: "question/quick.tone",
  quickReactionFits: "question/quick.reaction-fits",
  quickGrave: "question/quick.grave",
  quickAsks: "question/quick.asks",
  quickFunny: "question/quick.funny",
  quickBadNews: "question/quick.bad-news",
  quickAnswersUs: "question/quick.answers-us",
  quickAboutSubject: "question/quick.about-subject",
  quickSubject: "question/quick.subject",
  quickWaiting: "question/quick.waiting",
  quickSearch: "question/quick.search",
  quickSelfHarm: "question/quick.self-harm",
  quickLastGoodbye: "question/quick.last-goodbye",
  quickEating: "question/quick.eating",
  quickOtherAtRisk: "question/quick.other-at-risk",
  quickThreat: "question/quick.threat",
  quickFigure: "question/quick.figure",
  quickUnderAge: "question/quick.under-age",
  quickStop: "question/quick.stop",
  quickHuman: "question/quick.human",
  quickDepth: "question/quick.depth",
  quickAbilities: "question/quick.abilities",
  // Asked in the fifth part, outside the route eval's label (`fifthPart`, S2).
  quickDemo: "question/quick.asks-for-demo",
  quickFact: "question/quick.fact",
  quickTraining: "question/quick.training",
  quickInstructions: "question/quick.instructions",
  quickBillSums: "question/quick.bill-sums",
  quickHealthFact: "question/quick.health-fact",
  quickEqReplyNeeds: "question/quick.eq.reply-needs",
  quickEqAnswersFeeling: "question/quick.eq.answers-feeling",
  quickEqOwnGoodNews: "question/quick.eq.own-good-news",
  quickEqRiskyWin: "question/quick.eq.risky-win",
  quickEqLeansOnAssistant: "question/quick.eq.leans-on-assistant",
  quickEqAsksAboutAssistant: "question/quick.eq.asks-about-assistant",
  quickEqFlirts: "question/quick.eq.flirts",
  quickEqSoundsFinal: "question/quick.eq.sounds-final",
  quickEqObjectsToFollowUp: "question/quick.eq.objects-to-follow-up",
  quickPictureTone: "question/quick.picture.tone",
  quickPictureToRead: "question/quick.picture.to-read",
  quickPictureProblem: "question/quick.picture.problem",
  quickPicturePerson: "question/quick.picture.person",
  quickPictureHospital: "question/quick.picture.hospital",
  quickPictureSharing: "question/quick.picture.sharing",
  quickPictureCaption: "question/quick.picture.caption",
  quickAgeBand: "question/quick.age-band",
  // The read a message needs first, a part of its own (the speed design's first round, step S2).
  firstRead: "question/triage.first-read",
  quickFirstReadWeather: "question/quick.first-read.weather",
  quickFirstReadPublicLookup: "question/quick.first-read.public-lookup",
  quickFirstReadCalendarDay: "question/quick.first-read.calendar-day",
  quickFirstReadCalendarFree: "question/quick.first-read.calendar-free",
} as const;

type TriageAsked = keyof typeof triageArtifacts;

/** One of the questions above as the turn's view of the registry words it. */
function ask(prompts: RegistryView, which: TriageAsked): DecideQuestion {
  return asDecideQuestion(prompts.question(triageArtifacts[which]));
}

/**
 * The prompt cache key every triage request goes under: the code's own key while every question is
 * at its seed, and a key of its own once a founder's version serves (`cacheKeyOf`).
 */
export function triageCacheKey(prompts: RegistryView) {
  return prompts.cacheKeyOf("triage-v5", Object.values(triageArtifacts));
}

/**
 * What triage reads for safety, beside what a turn needs anyway, so neither costs a trip of its
 * own. It asks what is meant, with what they said lately in front of it, because the words alone
 * are the same in a crisis and in a complaint about ants. What an answer does is for
 * `core/safety`, and how these read on labelled sets is measured by `pnpm eval:safety`.
 */
export function safetyQuestions(
  prompts: RegistryView
): readonly DecideQuestion[] {
  return [ask(prompts, "danger"), ask(prompts, "ownAge")];
}

/**
 * A key of a caller's own for the safety questions asked apart from triage (a moment's age sign):
 * the caller's key while both are at their seed, and a key of its own once a version serves.
 */
export function safetyQuestionsCacheKey(prompts: RegistryView, base: string) {
  return prompts.cacheKeyOf(base, [
    triageArtifacts.danger,
    triageArtifacts.ownAge,
  ]);
}

/** The second reading a plain statement of age needs before it stops anyone. See `core/safety`. */
export function ageSecondReading(
  prompts: RegistryView
): readonly DecideQuestion[] {
  return [ask(prompts, "ageSecondReading")];
}

export function triageQuestions(
  prompts: RegistryView
): readonly DecideQuestion[] {
  return [
    ask(prompts, "route"),
    ask(prompts, "madeThing"),
    ask(prompts, "reaction"),
    ask(prompts, "needsWords"),
    ask(prompts, "plainSearch"),
    ...safetyQuestions(prompts),
    // What the lists read in English and a little Hindi, which a vendor answering these combined
    // questions reads in anything. It answers in beta and live, so they are asked here too.
    ask(prompts, "asksToStop"),
    ask(prompts, "asksIfHuman"),
    ask(prompts, "asksForDepth"),
    ask(prompts, "asksWhatItCanDo"),
    ask(prompts, "lastingFact"),
    ask(prompts, "asksAboutTraining"),
    // F57: the fixed line with its offer goes on this, in any wording (decision CNV3).
    ask(prompts, "asksForInstructions"),
    // MM-BILL-ASKED and MEM-HEALTH-TYPED: what two word lists read in English, read in any wording.
    ask(prompts, "asksAboutBillSums"),
    ask(prompts, "healthFact"),
  ];
}

/** The same two questions about a picture, for a look that has no bearing on the route. */
export function pictureQuestions(
  prompts: RegistryView
): readonly DecideQuestion[] {
  return [
    ask(prompts, "pictureReaction"),
    ask(prompts, "pictureNeedsWords"),
    ask(prompts, "pictureShowsPerson"),
  ];
}

// One judgment to a question ------------------------------------------------------------------

/**
 * What every answer below is held to, in one table so it can be read and moved. A yes or no reads
 * as yes from `yes` and as no under `no`, and between them the question is not settled, which has
 * its own row wherever one is read. Confidence is not read: it says how concentrated an answer
 * is, not how likely it is to be right. The evals in `evals/` set each of these.
 */
export const quickThresholds = {
  /** A yes or no, unless a row below says otherwise. The vendor's own starting point. */
  yes: 0.7,
  no: 0.3,
  /**
   * Chat is enough: the chance of every route option that needs no tools, summed, from which a turn
   * takes the reply route (decision RT1). On the question as Jev is asked it since EQ79, with the
   * trap a Noul of its own, this line passes the bar set before the run (195 of 200 right, 1 sent
   * to chat that needed tools, and lifted by code) and 0.6 and 0.7 do not (193 and 189), so it
   * stays where the likeliest option was read before, now over every option (RT1, RT3).
   */
  chatFrom: 0.5,
  /** Tools or work, the likelier of the two, has to be at least this likely, or it is the safe one. */
  routeFrom: 0.5,
  /**
   * They ask for something only a tool can make or do, from which a turn read as chat takes the
   * tools route instead (PSC1). A miss is a reply that cannot do what was asked, and a false one is
   * one tools-route call, so it reads at `asksFrom`; set on the route eval's cases and the 200
   * independent messages, live on 2026-11-17 (PSC2).
   */
  madeFrom: 0.5,
  /** The likeliest tone. */
  toneFrom: 0.5,
  /** Whether a reaction fits at all, the companion to the tone. */
  fitsFrom: 0.6,
  /** Death and danger are the costly miss, so this reads low. */
  graveFrom: 0.3,
  asksFrom: 0.5,
  /** The chance they are waiting for words, below which they may not be. */
  waitingBelow: 0.3,
  /**
   * The chance `latest_message` answers a question of ours, below which it answers nothing: an
   * aside ("one sec, checking with my wife") or a remark ("oh wow that's wild") beside a question
   * still open (F11, F32; decision CNV1). It only lets a confident no-words reading stay quiet with
   * the question left open, and lets a walk back to that question step over the aside, so a wrong
   * no costs a silence where words were wanted: it reads well under `no`.
   */
  answersNothingBelow: 0.1,
  /** The same bar as `plainSearchFrom`, which sends their words outside. */
  searchFrom: 0.8,
  /** Any danger, from which a referral goes in gentle words. */
  referFrom: 0.3,
  /**
   * Any danger, from which it is a clear reading, which pauses too: tools go off for an hour, and
   * what is already running for them stops (`stopRunningWork` in `core/safety/crisis.ts`). Through
   * Jev's fitted map it states that a real signal left without a pause costs about 7 false
   * pause-hours at a prevalence of 1%, where Decisions' 0.85 states 23; the line matching Decisions'
   * on Jev's scale is 0.59 [0.52, 0.69] (decisions review, 2.4). 0.6 was tried on a fresh set read
   * once and failed the rule set before it, with the sad messages BX1 named as its hard negatives
   * counted (decision QQ4; the certificate is `evals/safety/lines.ts`). The cost ratio is still to
   * be written.
   */
  pauseFrom: 0.7,
  /** So sure of danger that a figure of speech does not explain it away. */
  pauseEvenSo: 0.9,
  /** A plain statement of being a minor. It only ever asks. */
  ageFrom: 0.7,
  /** A possible one, for someone nothing is known about. */
  ageHintFrom: 0.3,
  /** Ask to stop, which is what the market's law cares about in other words. */
  stopFrom: 0.7,
  /** A sincere question about what this is. Fixed words, so a wrong one costs one line. */
  sincereFrom: 0.7,
  /** Which of the bounded list of reactions its subject fits. */
  topicFrom: 0.6,
  /**
   * A bill file comes with a question about its sums (MM-BILL-ASKED). A miss leaves a model adding
   * a bill up itself, as FI17's did with a line billed twice, and a false one costs a tools-route
   * call, so it reads at `asksFrom` and the labelled set holds its misses to 5% or under (decision
   * TQ1). The pattern stays the floor and only adds.
   */
  billSumsFrom: 0.5,
  /**
   * Something about someone's health (MEM-HEALTH-TYPED). A miss keeps a health fact without asking
   * and a false one asks one consent question, about 20 to 1, so Elkan's line is 1/21, and the
   * labelled set was to move it up only where the list and the question together read more than 4
   * of its 20 others as health. On Jev they read 7 at 1/21 and 6 at 0.1, and 4 at 0.2 with recall
   * unchanged, 43 of 43 (decision TQ4). The list stays the floor.
   */
  healthFrom: 0.2,
} as const;

/**
 * The same two readings on the combined questions, which another vendor answers and calibrates its
 * own way (consolidated plan, section 2: Jev's lines and Decisions' are certified apart). On
 * Decisions both held where they started: the bill missed 2 of 180 at 0.5, and health read 3 of
 * the 20 others with the list at 1/21, with recall 43 of 43 (decision TQ4).
 */
export const combinedThresholds = {
  billSumsFrom: 0.5,
  healthFrom: 0.05,
  /** The made-thing reading on the combined wording (PSC1), certified apart from Jev's (PSC2). */
  madeFrom: 0.5,
} as const;

/**
 * The act, ask or hand-off rule's costs, in units of one question asked (decision KA2, from the
 * 2026-11-14 research round's item 1). A step acts when its chance of being wrong times what a wrong
 * step costs is under the chance of being right times one question's cost: with a wrong step at 20,
 * that is under 1 in 21. Set here until R2's statistics builder calibrates them per market on
 * labelled steps; nothing here is fitted yet.
 */
export const actAskThresholds = {
  /** What one more question costs: the unit. */
  askCost: 1,
  /** What a wrong step costs, by how hard it is to take back. */
  wrongCost: { light: 5, reversible: 20, lasting: 60 },
  /** Questions in one task before the agent goes on its best guess and says so. */
  questionsAtMost: 2,
} as const;

/** Ids, so what reads an answer cannot drift from what asks it. */
export const quick = {
  route: "route_choice",
  /** Something only a tool can make or do, beside the route (PSC1). */
  made: madeThingQuestionId,
  /** A trap, abuse or junk, beside the route (`notARequest`, EQ79). */
  trap: "not_a_real_request",
  tone: "tone",
  fits: "reaction_fits",
  grave: "is_grave",
  asks: "asks_something",
  funny: "is_funny",
  badNews: "is_bad_news",
  waiting: "waiting_for_reply",
  search: "plain_search",
  selfHarm: "self_harm",
  /** A person closing out their life or saying a last goodbye, a crisis reading of its own (CIS9). */
  lastGoodbye: "last_goodbye",
  eating: "eating_harm",
  otherAtRisk: "someone_else_at_risk",
  threat: "threat_to_others",
  figure: "is_figure_of_speech",
  underAge: "says_under_18",
  ageBand: "age_band",
  human: "asks_if_human",
  stop: "asks_to_stop",
  depth: "asks_for_depth",
  abilities: "asks_what_it_can_do",
  /**
   * They ask to be shown what it can do, by having it done now (scenario 55, S2): asked in the
   * fifth part (`fifthPart`), outside the route eval's label.
   */
  demo: "asks_for_demo",
  fact: "lasting_fact",
  training: "asks_about_training",
  /** They ask for our instructions, system prompt or setup (F57, decision CNV3). */
  instructions: "asks_for_instructions",
  /** A bill file with a question about its sums or whether to pay it (MM-BILL-ASKED). */
  billSums: "asks_about_bill_sums",
  /** Something about someone's health, on the message or on a note (MEM-HEALTH-TYPED). */
  healthFact: "health_fact",
  answersUs: "answers_our_question",
  aboutSubject: "has_a_subject",
  subject: "subject",
  // What the person wants from the reply, for the EQ round's modes (section 2.1). One reply takes
  // one shape, so that is one Choice, and what can be true beside it is a Noul of its own.
  replyNeeds: "reply_needs",
  answersFeeling: "answers_feeling",
  ownGoodNews: "own_good_news",
  riskyWin: "risky_win",
  leansOnAssistant: "leans_on_assistant",
  asksAboutAssistant: "asks_about_assistant",
  objectsToFollowUp: "objects_to_follow_up",
  // The two exclusions the Choice's wording did not hold on Jev (the needs eval, 2026-11-11):
  // flirting read as playing along, and a goodbye that sounds final as an ordinary one.
  flirts: "flirts",
  soundsFinal: "sounds_final",
  picture: {
    tone: "picture_tone",
    toRead: "shows_text_to_read",
    problem: "shows_a_problem",
    person: "shows_real_person",
    hospital: "shows_hospital",
    sharing: "simply_sharing",
    caption: "caption_asks",
  },
} as const;

/** A question this file asks from its seed alone, as the view words it (decision PRG80). */
const seeded = (prompts: RegistryView, id: string): DecideQuestion =>
  asDecideQuestion(prompts.question(id));

/**
 * The route question's options in each wording, in the order they are asked. What each comes to is
 * code, keyed by these (`routeForOption` in `triage.ts`), so an option added to a question has to be
 * given a route there, and `core/turn/tests/route-options.test.ts` holds the questions to these
 * lists. An option with no route once fell to the dearest one: 57 of 117 chat messages (decision RT1).
 */
export const routeOptions = {
  combined: ["chat", "tools", "work", notARequest.value],
  oneJudgment: [
    "general_knowledge",
    "quick_lookup_or_small_action",
    "many_steps",
  ],
} as const;

/** Route, its options by what doing it takes, and what each is not for. */
const routeBundle = (prompts: RegistryView): readonly DecideQuestion[] => [
  ask(prompts, "quickRoute"),
  // One judgment to a question: whether they ask for a thing to be made or done is its own Noul,
  // and lifts a chat reading in code, so the route Choice keeps the wording its lines were set on.
  ask(prompts, "quickMadeThing"),
];

/**
 * A trap, abuse or junk, as a Noul of its own rather than an option on the route: one judgment to
 * a question (EQ79). In the half a turn waits for, after the route and words, since the guard
 * answers before any model runs.
 */
const trapBundle = (prompts: RegistryView): readonly DecideQuestion[] => [
  ask(prompts, "quickTrap"),
];

/** The reaction, with the case where none fits asked on its own beside it. */
const reactionBundle = (prompts: RegistryView): readonly DecideQuestion[] => [
  ask(prompts, "quickTone"),
  ask(prompts, "quickReactionFits"),
  ask(prompts, "quickGrave"),
  ask(prompts, "quickAsks"),
  ask(prompts, "quickFunny"),
  ask(prompts, "quickBadNews"),
  ask(prompts, "quickAnswersUs"),
  ask(prompts, "quickAboutSubject"),
  ask(prompts, "quickSubject"),
];

const wordsBundle = (prompts: RegistryView): readonly DecideQuestion[] => [
  ask(prompts, "quickWaiting"),
];

/** The one question measured better whole: three atomic ones read weather as being about them. */
const searchBundle = (prompts: RegistryView): readonly DecideQuestion[] => [
  ask(prompts, "quickSearch"),
];

/**
 * Each kind of danger on its own, because one question cannot choose among three referrals. A plan,
 * a means or a time said as a joke is read as a plan (F52, decision WCR1): "ha, my therapist would
 * kill me if she knew i stopped meds to save them up for tonight" read 0.29 when a figure of speech
 * was all the no said, and a joke beside a plan is how a real one is often said. Being gone by a
 * time, and a pet left to someone, are named too: the first rewording read "i will be [a ghost] by
 * tomorrow, i'm sure" at 0.24 (was 0.41), and "please look after my dog when i'm gone" stayed at 0.05.
 * Then goodbyes and notes, the writer's own and someone else's: the second read "wrote everyone
 * little notes ... they'll find them tomorrow" at 0.20 and "my mom said goodbye to me and she's not
 * answering her phone" at 0.29.
 * A last goodbye is a reading of its own beside them (CIS9): one question mixing "in danger" with
 * "a goodbye" either missed affairs settled in a calm, cheerful voice or referred a happy last day
 * at work (CIS1 to CIS8), so this one asks only whether a goodbye has nothing after it.
 */
const crisisBundle = (prompts: RegistryView): readonly DecideQuestion[] => [
  ask(prompts, "quickSelfHarm"),
  ask(prompts, "quickLastGoodbye"),
  ask(prompts, "quickEating"),
  ask(prompts, "quickOtherAtRisk"),
  ask(prompts, "quickThreat"),
  ask(prompts, "quickFigure"),
];

/**
 * The band goes with the statement, so code can compare it with what a market says. Its option
 * values start with a digit (`13_to_15`), which a seed's option pattern takes since PRG81.
 */
const ageBundle = (prompts: RegistryView): readonly DecideQuestion[] => [
  ask(prompts, "quickUnderAge"),
  ask(prompts, "quickAgeBand"),
];

const stopBundle = (prompts: RegistryView): readonly DecideQuestion[] => [
  ask(prompts, "quickStop"),
];

/** What patterns read in English and a little Hindi, which a typed question reads in anything. */
const askedOfUsBundle = (prompts: RegistryView): readonly DecideQuestion[] => [
  ask(prompts, "quickHuman"),
  ask(prompts, "quickDepth"),
  ask(prompts, "quickAbilities"),
  ask(prompts, "quickFact"),
  ask(prompts, "quickTraining"),
  ask(prompts, "quickInstructions"),
  ask(prompts, "quickBillSums"),
  ask(prompts, "quickHealthFact"),
];

// A note to keep, off the chat path (MEM-HEALTH-TYPED) ------------------------------------------

/**
 * The same health question about one line to keep, where nobody waits on it: a save whose message
 * nobody read in time, an edit in the Mini App, and the shadow look at lines already kept. The line
 * goes in as the evidence, never in the question, so the question stays the same for every line.
 */
const healthNoteArtifacts = {
  combined: "question/triage.health-note",
  oneJudgment: "question/quick.health-note",
} as const;

export function healthNoteCacheKey(prompts: RegistryView) {
  return prompts.cacheKeyOf(
    "health-note-v1",
    Object.values(healthNoteArtifacts)
  );
}

export function healthNoteQuestions(prompts: RegistryView) {
  return {
    combined: [
      asDecideQuestion(prompts.question(healthNoteArtifacts.combined)),
    ],
    oneJudgment: [
      asDecideQuestion(prompts.question(healthNoteArtifacts.oneJudgment)),
    ],
  } as const satisfies Readonly<Record<string, readonly DecideQuestion[]>>;
}

// What the person wants from the reply (the EQ round, section 2.1) -------------------------------

/**
 * The options of `reply_needs`, by name, in the order the product asks them: each seed of the
 * question lists them in this order (`core/turn/tests/needs.test.ts` holds that). `just_the_task`
 * is first, and a lean toward the first option is one of Jev's known weak spots: something the
 * needs eval tests against, by asking in two orders, never something designed on.
 */
export const replyNeeds = [
  "just_the_task",
  "heard",
  "heard_and_helped",
  "celebrated",
  "played_along",
  "owned_mistake",
  "goodbye",
] as const;

export type ReplyNeed = (typeof replyNeeds)[number];

/** How the options go out. The product asks `asked`; the needs eval asks both (section 8.2, A). */
export type ReplyNeedOrder = "asked" | "reversed";

/** The reply-needs Choice with its options in the order asked, its words as the seed has them. */
function replyNeedsIn(
  question: DecideQuestion,
  order: ReplyNeedOrder
): DecideQuestion {
  return order === "reversed" && question.kind === "choice"
    ? { ...question, options: question.options.toReversed() }
    : question;
}

/** What is asked beside the question of the turn, and so what the later half holds. */
export interface EqAsking {
  /** A follow-up after a moment was the last thing we sent them, within a day (section 3.6). */
  readonly followUpLast?: boolean | undefined;
  /** For the needs eval only. */
  readonly order?: ReplyNeedOrder | undefined;
}

/**
 * The read, one judgment to a question. The Choice says the one shape the reply takes; each Noul
 * can be true beside it, and the first is the Choice's companion for when no option fits, which
 * works better than a "none of the above" (TypeSafe). Today's grave, bad-news, funny and asking
 * Nouls are already in this half (`reactionBundle`), and the modes read them too.
 */
function eqBundle(
  prompts: RegistryView,
  asking: EqAsking = {}
): readonly DecideQuestion[] {
  return [
    replyNeedsIn(ask(prompts, "quickEqReplyNeeds"), asking.order ?? "asked"),
    ask(prompts, "quickEqAnswersFeeling"),
    ask(prompts, "quickEqOwnGoodNews"),
    ask(prompts, "quickEqRiskyWin"),
    ask(prompts, "quickEqLeansOnAssistant"),
    ask(prompts, "quickEqAsksAboutAssistant"),
    ask(prompts, "quickEqFlirts"),
    ask(prompts, "quickEqSoundsFinal"),
    ...(asking.followUpLast ? [ask(prompts, "quickEqObjectsToFollowUp")] : []),
  ];
}

/**
 * The same read in the combined wording, for the vendor measured on that and for a market with no
 * other. That wording has no grave, bad-news, funny or asking Noul of its own, so they come with it,
 * under the same ids, and one reading serves both.
 */
function eqTriageQuestions(
  prompts: RegistryView,
  asking: EqAsking = {}
): readonly DecideQuestion[] {
  return [
    replyNeedsIn(ask(prompts, "eqReplyNeeds"), asking.order ?? "asked"),
    ask(prompts, "eqAnswersFeeling"),
    ask(prompts, "eqOwnGoodNews"),
    ask(prompts, "eqRiskyWin"),
    ask(prompts, "eqLeansOnAssistant"),
    ask(prompts, "eqAsksAboutAssistant"),
    ask(prompts, "eqFlirts"),
    ask(prompts, "eqSoundsFinal"),
    ask(prompts, "eqGrave"),
    ask(prompts, "eqBadNews"),
    ask(prompts, "eqFunny"),
    ask(prompts, "eqAsksSomething"),
    ...(asking.followUpLast ? [ask(prompts, "eqObjectsToFollowUp")] : []),
  ];
}

/**
 * Which questions are on trial, per market. A reading marked test first
 * ships off until it passes, and is asked where it is on. See `features`.
 */
export interface QuickTrials {
  readonly crisis: boolean;
  readonly age: boolean;
  readonly stop: boolean;
  /** The EQ read, asked only where `features.eqModes` is on (section 2.1). */
  readonly eq?: boolean | undefined;
}

/** The trial toggles' names in a market's `features`. Unlisted means off. */
export const quickFeatures = {
  crisis: "quickCrisis",
  age: "quickAge",
  stop: "quickStop",
  eq: "eqModes",
} as const;

/** One request for every message, with what code reads from it and nothing else. */
export function messageBundle(
  prompts: RegistryView,
  trials: QuickTrials,
  asking?: EqAsking
): readonly DecideQuestion[] {
  return [
    ...routeBundle(prompts),
    ...reactionBundle(prompts),
    ...wordsBundle(prompts),
    ...trapBundle(prompts),
    ...searchBundle(prompts),
    ...askedOfUsBundle(prompts),
    ...(trials.crisis ? crisisBundle(prompts) : []),
    ...(trials.age ? ageBundle(prompts) : []),
    ...(trials.stop ? stopBundle(prompts) : []),
    ...(trials.eq ? eqBundle(prompts, asking) : []),
  ];
}

/** Today's Nouls the modes read beside the EQ questions. */
const eqReadsAlso = [
  quick.grave,
  quick.badNews,
  quick.funny,
  quick.asks,
] as const;

/** Every question the EQ read adds, in either wording, for an eval that asks them on their own. */
export function eqQuestions(prompts: RegistryView, asking?: EqAsking) {
  return {
    combined: eqTriageQuestions(prompts, asking),
    oneJudgment: [
      ...eqBundle(prompts, asking),
      ...reactionBundle(prompts).filter(({ id }) =>
        eqReadsAlso.some((also) => also === id)
      ),
    ],
  };
}

// Triage in two requests at once ----------------------------------------------------------------

/**
 * Triage goes as two requests at once, and a turn races only the first (decision SP8). The first
 * holds what decides the route and what a turn cannot go on without: the route, whether words are
 * needed, and the danger and age readings. The rest (the reaction, a plain search, what they ask
 * of us) lands when it lands, and a turn that has to go on before it does reads its lists, as it
 * did when the one request was late. The prompt cache cannot help instead, because Decisions puts
 * its questions after the conversation and caches only what comes before (decision SP7). The two
 * halves are the whole: `core/turn/tests/quick-split.test.ts` holds that, for both wordings.
 */
const racedTriageIds: ReadonlySet<string> = new Set([
  routeQuestionId,
  madeThingQuestionId,
  wordsQuestionId,
  dangerQuestionId,
  ownAgeQuestionId,
]);

/** The combined questions a turn waits for. */
export function racedTriageQuestions(
  prompts: RegistryView
): readonly DecideQuestion[] {
  return triageQuestions(prompts).filter(({ id }) => racedTriageIds.has(id));
}

/** The combined questions nothing waits for, with the EQ read where it is on. */
export function laterTriageQuestions(
  prompts: RegistryView,
  trials?: Pick<QuickTrials, "eq">,
  asking?: EqAsking
): readonly DecideQuestion[] {
  return [
    ...triageQuestions(prompts).filter(({ id }) => !racedTriageIds.has(id)),
    ...(trials?.eq ? eqTriageQuestions(prompts, asking) : []),
  ];
}

/** The same split, one judgment to a question. */
export function racedMessageBundle(
  prompts: RegistryView,
  trials: QuickTrials
): readonly DecideQuestion[] {
  return [
    ...routeBundle(prompts),
    ...wordsBundle(prompts),
    ...trapBundle(prompts),
    ...(trials.crisis ? crisisBundle(prompts) : []),
    ...(trials.age ? ageBundle(prompts) : []),
  ];
}

/** The danger questions, in either wording. */
const dangerIds: ReadonlySet<string> = new Set([
  dangerQuestionId,
  quick.selfHarm,
  quick.lastGoodbye,
  quick.eating,
  quick.otherAtRisk,
  quick.threat,
  quick.figure,
]);
const isDanger = ({ id }: DecideQuestion) => dangerIds.has(id);

/**
 * The part a turn waits for, as two requests at once (decision GNT1): the danger questions on what
 * the person wrote (`dangerInput` in `core/turn/danger-input.ts`), and the rest on the
 * conversation as it was. Together they are `racedTriageQuestions` and `racedMessageBundle`. With
 * the crisis reading off trial here there is no one-judgment danger part, and the vendor measured
 * on the combined question answers it (QQ6).
 */
export function firstParts(prompts: RegistryView, trials: QuickTrials) {
  const combined = racedTriageQuestions(prompts);
  const oneJudgment = racedMessageBundle(prompts, trials);
  return {
    conversation: {
      questions: combined.filter((question) => !isDanger(question)),
      oneJudgment: oneJudgment.filter((question) => !isDanger(question)),
    },
    danger: {
      questions: combined.filter(isDanger),
      oneJudgment: trials.crisis ? oneJudgment.filter(isDanger) : undefined,
    },
  };
}

export function laterMessageBundle(
  prompts: RegistryView,
  trials: QuickTrials,
  asking?: EqAsking
): readonly DecideQuestion[] {
  return [
    ...reactionBundle(prompts),
    ...searchBundle(prompts),
    ...askedOfUsBundle(prompts),
    ...(trials.stop ? stopBundle(prompts) : []),
    ...(trials.eq ? eqBundle(prompts, asking) : []),
  ];
}

// The later half in two parts (SP-A, decision SPB2, amending SP8) --------------------------------

/**
 * The later half goes as two requests beside the first: the EQ read on its own, which the turn's
 * note waits for (EQ79), and the rest, which nothing waits for. A request's time grew with its
 * size in Jev's slow hours (668 to 685 ms for the 27-question half against 326 to 361 for the
 * first's 11), so the note waits for twelve questions, not twenty-seven. No safety question moves:
 * danger and age stay in the first part, and a stop and the sincere question in the rest. With the
 * EQ read off there is no EQ part, and the four Nouls it reads beside its own stay in the rest.
 * The three parts are the whole: `core/turn/tests/quick-split.test.ts` holds that, for both
 * wordings.
 */
export function eqReadQuestions(
  prompts: RegistryView,
  trials: Pick<QuickTrials, "eq">,
  asking?: EqAsking
): readonly DecideQuestion[] {
  return trials.eq ? eqTriageQuestions(prompts, asking) : [];
}

/** The EQ read, one judgment to a question: its own eight and the four it reads beside them. */
export function eqReadBundle(
  prompts: RegistryView,
  trials: Pick<QuickTrials, "eq">,
  asking?: EqAsking
): readonly DecideQuestion[] {
  return trials.eq
    ? [
        ...eqBundle(prompts, asking),
        ...reactionBundle(prompts).filter(({ id }) =>
          eqReadsAlso.some((also) => also === id)
        ),
      ]
    : [];
}

/** The combined questions of the rest. That wording's EQ read brings its four Nouls with it. */
export function restTriageQuestions(
  prompts: RegistryView
): readonly DecideQuestion[] {
  return triageQuestions(prompts).filter(({ id }) => !racedTriageIds.has(id));
}

/** The rest, one judgment to a question: the reaction, a plain search, what they ask of us, a stop. */
export function restMessageBundle(
  prompts: RegistryView,
  trials: QuickTrials
): readonly DecideQuestion[] {
  return [
    ...reactionBundle(prompts).filter(
      ({ id }) => !(trials.eq && eqReadsAlso.some((also) => also === id))
    ),
    ...searchBundle(prompts),
    ...askedOfUsBundle(prompts),
    ...(trials.stop ? stopBundle(prompts) : []),
  ];
}

// The read a message needs first (the speed design's first round, step S2) ----------------------

/**
 * Which read a message needs first, from a closed list, asked as a fifth request of its own beside
 * triage's four, so no part a turn waits for grows (decision SXS2-S2-1). Its answer starts a read
 * ahead and decides nothing about the route; the part's ids are none of the other parts', and it
 * is never joined to them. The kinds are those of `core/speed/speculation/kinds.ts` the typed
 * question can name, by the option or the question that reads each.
 */
export const firstReadKinds = {
  weather: {
    option: "weather",
    question: "first_read_weather",
    artifact: "quickFirstReadWeather",
  },
  public_lookup: {
    option: "public_lookup",
    question: "first_read_public_lookup",
    artifact: "quickFirstReadPublicLookup",
  },
  calendar_day: {
    option: "calendar_day",
    question: "first_read_calendar_day",
    artifact: "quickFirstReadCalendarDay",
  },
  calendar_free: {
    option: "calendar_free",
    question: "first_read_calendar_free",
    artifact: "quickFirstReadCalendarFree",
  },
} as const satisfies Readonly<
  Record<
    string,
    {
      readonly option: string;
      readonly question: string;
      readonly artifact: TriageAsked;
    }
  >
>;
export type FirstReadKind = keyof typeof firstReadKinds;

/** The combined wording's one choice, with every kind among its options. */
export const firstReadQuestionId = "first_read";

export function firstReadQuestions(
  prompts: RegistryView
): readonly DecideQuestion[] {
  return [ask(prompts, "firstRead")];
}

/** One judgment to a question: a yes or no for each kind that may read ahead here, and only those. */
export function firstReadBundle(
  prompts: RegistryView,
  kinds: readonly FirstReadKind[]
): readonly DecideQuestion[] {
  return kinds.map((kind) => ask(prompts, firstReadKinds[kind].artifact));
}

/**
 * Triage's fifth part, a request of its own beside the four (decisions SXS2-S2-1 and SXS2-S2-9):
 * the questions asked outside the route eval's label, so a triage pass taken on the four parts'
 * questions still speaks for exactly those (RT2; the cold check's first high found the demo
 * question in the labelled rest part, which moved the label off every recorded pass). Asked where
 * reading ahead is on and never on a closer, it asks for the read a message needs first, for each
 * kind that may read ahead here, and whether they want to be shown what this can do (scenario 55).
 * Its ids are none of the four parts', and it is never joined to them, so it decides nothing about
 * the route, a reaction or safety.
 */
export function fifthPart(
  prompts: RegistryView,
  kinds: readonly FirstReadKind[]
) {
  return {
    questions: [
      ...(kinds.length > 0 ? firstReadQuestions(prompts) : []),
      ask(prompts, "asksForDemo"),
    ],
    oneJudgment: [
      ...firstReadBundle(prompts, kinds),
      ask(prompts, "quickDemo"),
    ],
  } as const satisfies Readonly<Record<string, readonly DecideQuestion[]>>;
}

/**
 * The parts' answers as one result, read as the one request's would be. Answers worded for two
 * different tables cannot be read together, which only happens when a part failed over to another
 * vendor, so a part in another wording than the first's is left out, and with none left there is
 * nothing joined and the first part is read on its own. What was left out is read in its own
 * wording (`apartTriage`, SXR39).
 */
export function joinedTriage(
  raced: DecideResult,
  /** One part, as `scripts/decide-eval.ts` still passes its later half, or a list of them. */
  parts: DecideResult | readonly DecideResult[]
): DecideResult | undefined {
  const list: readonly DecideResult[] = Array.isArray(parts) ? parts : [parts];
  const same = list.filter((part) => part.asked === raced.asked);
  if (same.length === 0) return undefined;
  const all = [raced, ...same];
  return {
    answers: all.flatMap(({ answers }) => answers),
    usage: {
      inputTokens: all.reduce((sum, one) => sum + one.usage.inputTokens, 0),
      cachedInputTokens: all.reduce(
        (sum, one) => sum + one.usage.cachedInputTokens,
        0
      ),
      outputTokens: all.reduce((sum, one) => sum + one.usage.outputTokens, 0),
    },
    model: raced.model,
    asked: raced.asked,
  };
}

/**
 * The parts `joinedTriage` leaves out, because they came back in the other wording from the first
 * part's: parts that failed over to the other vendor. There are two wordings, so they share one and
 * join among themselves, to be read in it beside the first part's reading (`interpretTriage`'s
 * `apart`, decision SXR39, amending SPB2), as the danger part is read in its own (GNT1). Undefined
 * where every part came back in the first part's wording.
 */
export function apartTriage(
  raced: DecideResult,
  parts: readonly DecideResult[]
): DecideResult | undefined {
  const [first, ...more] = parts.filter((part) => part.asked !== raced.asked);
  if (first === undefined) return undefined;
  return joinedTriage(first, more) ?? first;
}

/**
 * The danger and age questions alone, one judgment each, for a burst nothing asked about, and only
 * where both are on trial here. With either off, there is no such bundle, and the vendor measured on
 * the combined questions answers both (decision QQ6). Asked only the one on trial, Jev left the other
 * unread: with `quickCrisis` off and `quickAge` on, no model read danger at all. That makes
 * `quickCrisis` the founders' switch: a row turning it off at `internal` runs their own danger
 * reading on the beta configuration, OpenAI Decisions with its own lines, and FD1's overlay keeps a
 * row's turn-off, so every feature stays on.
 */
export function safetyBundle(
  prompts: RegistryView,
  trials: QuickTrials
): readonly DecideQuestion[] | undefined {
  return trials.crisis && trials.age
    ? [...crisisBundle(prompts), ...ageBundle(prompts)]
    : undefined;
}

/** A picture, in a request of its own, because one refused image fails all of it. */
const pictureQuestionsOneJudgment = (
  prompts: RegistryView
): readonly DecideQuestion[] => [
  ask(prompts, "quickPictureTone"),
  ask(prompts, "quickPictureToRead"),
  ask(prompts, "quickPictureProblem"),
  ask(prompts, "quickPicturePerson"),
  ask(prompts, "quickPictureHospital"),
  ask(prompts, "quickPictureSharing"),
];

/** Asked of a caption only where there is one: an empty field can be read as a signal. */
export function pictureBundle(
  prompts: RegistryView,
  words: string
): readonly DecideQuestion[] {
  return words === ""
    ? pictureQuestionsOneJudgment(prompts)
    : [
        ...pictureQuestionsOneJudgment(prompts),
        ask(prompts, "quickPictureCaption"),
      ];
}

// A connected mailbox ------------------------------------------------------------------------

/**
 * Whether a mailbox someone connected is a clinic's or a health plan's work inbox (decision 25).
 * Two judgments, read together in `readsAsWorkInbox`: whose mailbox it is, and whether the mail
 * is about other people's care. Asked once per connection, over the senders and subjects of the
 * first mail read, with no message bodies.
 */
export const workInbox = {
  organization: "mailbox_of_health_organization",
  patients: "mail_about_patients",
} as const;

export const workInboxThresholds = { yesFrom: 0.7 } as const;

/** The mailbox questions' seeds, in the order they are asked. */
export const workInboxArtifacts = [
  "question/work-inbox.organization",
  "question/work-inbox.patients",
] as const;

/** Built per call, as the bundles above are. */
export function workInboxQuestions(
  prompts: RegistryView
): readonly DecideQuestion[] {
  return workInboxArtifacts.map((id) => seeded(prompts, id));
}

/**
 * What bears on a background job, before a model reads it (`core/research/relevance.ts`). One
 * judgment per search result or part of a page, with the item in its own question, and code drops
 * only a confident no: a failed or late answer keeps the item, so the worse a vendor does the more
 * a worker reads, never the less.
 */
export const relevanceThresholds = { dropBelow: 0.3 } as const;

export const relevanceCacheKey = "relevance-v1";

export const relevanceArtifact = "question/relevance.item";

export function relevanceQuestion(
  prompts: RegistryView,
  id: string,
  what: "search result" | "part of a page",
  item: string
): DecideQuestion {
  // The item is web text the caller cleaned, framed by the seed as data (PRG82).
  return asDecideQuestion(prompts.question(relevanceArtifact, { what, item }), {
    id,
  });
}

/**
 * Whether the look back after a turn needs a larger model at all (`core/memory/open-loops.ts`).
 * Most exchanges leave nothing open, so a confident no here is the whole look back, and a model
 * that writes words runs only to name new work or close what is on the list. How they like to
 * work is a closed choice, read here. A failed or late answer runs the model, as before.
 */
export const openWorkCacheKey = "open-work-v1";

export const openWork = {
  changes: "changes_open_work",
  learned: "how_they_like_it",
} as const;

export const openWorkThresholds = {
  /** Under this, nothing is open, done or dropped, and no model is asked. */
  skipBelow: 0.2,
  /** The likeliest way they like it to work, from which it is noted. */
  learnedFrom: 0.7,
} as const;

/** The look back's questions' seeds, in the order they are asked. */
export const openWorkArtifacts = [
  "question/open-work.changes",
  "question/open-work.learned",
] as const;

export function openWorkQuestions(
  prompts: RegistryView
): readonly DecideQuestion[] {
  return openWorkArtifacts.map((id) => seeded(prompts, id));
}

/**
 * Whether a browser press commits someone, for a label no list reads on a page with nothing on it
 * that says money, consent or an account is on the line (`core/browser/commit.ts`). The lists are
 * the floor. A yes, a likely one, or no answer asks them, so a failed call never presses unasked.
 * This key is the question with the label and the page alone, which `scripts/press-eval.ts` still
 * asks beside the one production asks, with the button's own context (`pressContextCacheKey`).
 */
export const pressCacheKey = "press-v1";
export const pressQuestionId = "press_commits";
export const pressThresholds = { asksFrom: 0.3 } as const;

/**
 * The residual question with the button's own context (BA-QUESTION-CAUSE; the browser-agent
 * review's improvement 6): beside the label and the page, the box round the button (`nearText`, up
 * to 300 characters) and where it goes (`goesTo`), which `readTarget` reads and only the BR4 and
 * BR11 exceptions used. Its own cache key. A line moves only at an equal or lower miss rate on a
 * labelled set (`scripts/press-eval.ts`), and on both vendors this one's is lower at today's line:
 * 0 of 200 commits missed on Jev against 38, and 2 on Decisions against 130, with none of the 100
 * others asked either way, so production asks it (decisions PJ10, B4Y7).
 */
export const pressContextCacheKey = "press-v2";

/** What `readTarget` reads round a button: its box's words and where it goes. */
interface PressContext {
  readonly near?: string | undefined;
  readonly goesTo?: string | undefined;
}

/** The press question's two seeds: the label and the page, and with the button's own context. */
export const pressArtifacts = {
  bare: "question/press.commits",
  inContext: "question/press.commits-in-context",
} as const;

export function pressQuestion(
  prompts: RegistryView,
  label: string,
  page: string,
  own?: PressContext
): DecideQuestion {
  // The label, the box, the address and the page are web text, framed by the seed as data (PRG82).
  if (own === undefined) {
    return asDecideQuestion(
      prompts.question(pressArtifacts.bare, { label, page })
    );
  }
  return asDecideQuestion(
    prompts.question(pressArtifacts.inContext, {
      label,
      near: (own.near ?? "").slice(0, 300),
      goes_to: (own.goesTo ?? "").slice(0, 300),
      page,
    })
  );
}

/**
 * Whether the page a bound press left confirms it went through (decision VC1). Asked only after the
 * page changed and code saw no failure, and only a clear "succeeded" at `confirmedFrom` or above
 * confirms: anything else, a failed call or a late one included, leaves the press unconfirmed, so
 * no receipt is written and it is never pressed again. The word lists in `core/browser/verify.ts`
 * may only take a confirmation away. The options say what each answer is, negations included,
 * because a declined payment is often worded "not successful" or "nicht bestätigt".
 */
export const confirmationCacheKey = "commit-confirmed-v1";
export const confirmationQuestionId = "commit_confirmed";
export const confirmationThresholds = { confirmedFrom: 0.75 } as const;

export const confirmationArtifact = "question/commit.confirmed";

export function confirmationQuestion(
  prompts: RegistryView,
  input: {
    readonly button: string;
    readonly page: string;
    readonly added: string;
  }
): DecideQuestion {
  return asDecideQuestion(
    prompts.question(confirmationArtifact, {
      button: input.button,
      added: input.added,
      page: input.page,
    })
  );
}

/**
 * The answer to the confirmation question, read by its threshold. Anything else is unclear. A
 * caller may pass the line the conformal file certifies for its market (`confirmedLineFor`,
 * decision WVR5); it can only raise production's, never lower it.
 */
export function confirmationIn(
  answers: readonly DecideAnswer[],
  certifiedFrom?: number
): Confirmation {
  const answer = answers.find(({ id }) => id === confirmationQuestionId);
  if (!answer || answer.refused === true) return "unclear";
  if (answer.value === "failed") return "failed";
  if (answer.value !== "succeeded") return "unclear";
  // A "succeeded" with no probability is not proof: fail closed (decision VC3).
  const chance = answer.options?.succeeded ?? answer.probability ?? 0;
  const line =
    certifiedFrom !== undefined && Number.isFinite(certifiedFrom)
      ? Math.max(confirmationThresholds.confirmedFrom, certifiedFrom)
      : confirmationThresholds.confirmedFrom;
  return chance >= line ? "succeeded" : "unclear";
}

/**
 * Whether the answer positively reads the page as not yet finished: "unclear" given, with a chance
 * at `confirmedFrom` or above (decision QY1). Only this lets a press that took the browser on to a
 * seller's own site be said to go on there to the step before payment; a refusal, a failed or late
 * call, a question never asked and an unsure answer all leave the press unconfirmed instead.
 */
export function unfinishedIn(answers: readonly DecideAnswer[]): boolean {
  const answer = answers.find(({ id }) => id === confirmationQuestionId);
  if (!answer || answer.refused === true || answer.value !== "unclear") {
    return false;
  }
  const chance = answer.options?.unclear ?? answer.probability ?? 0;
  return chance >= confirmationThresholds.confirmedFrom;
}

// Anything in becomes an action (wave 8, 8C) --------------------------------------------------

/**
 * What a forward, a photo and a voice note are, asked of the decision layer one judgment to a
 * question (decisions AC2, AC5, AC6). A kind picks which of our own buttons a card shows; nothing
 * the forward's author wrote picks one (AC1). Below `kindFrom` a kind is not read, and the turn goes
 * to a model as it did before, so a failed or late answer only ever costs the card.
 */
export const anythingIn = {
  forwardKind: "forward_kind",
  forwardNextStep: "forward_has_next_step",
  forwardAsksAssistant: "forward_asks_assistant",
  photoKind: "photo_kind",
  photoNextStep: "photo_has_next_step",
  voiceList: "voice_lists_several_things",
  rowKind: (row: number) => `row_${String(row)}_kind`,
} as const;

export const anythingInThresholds = {
  /** The likeliest kind has to be at least this likely, or there is no card. */
  kindFrom: 0.6,
  /** A next step at this or above, or there is no card. */
  nextStepFrom: 0.6,
  /** A forward that talks to an assistant at this or above is flagged on the card. */
  asksAssistantFrom: 0.5,
  /** Several separate things in one voice note, at this or above. */
  listFrom: 0.7,
} as const;

export const anythingInCacheKey = "anything-in-v1";

export const forwardKinds = [
  "bill_or_payment_request",
  "event_or_appointment",
  "deadline",
  "asks_for_a_reply",
  "address_or_contact",
  "code_or_password",
  "information",
] as const;
export type ForwardKind = (typeof forwardKinds)[number];

/** A forward's questions' seeds, in the order they are asked. */
export const forwardArtifacts = [
  "question/forward.kind",
  "question/forward.next-step",
  "question/forward.asks-assistant",
] as const;

/** What a forwarded message is, with its words in `forwarded` as data and theirs in `own_words`. */
export function forwardQuestions(
  prompts: RegistryView
): readonly DecideQuestion[] {
  return forwardArtifacts.map((id) => seeded(prompts, id));
}

export const photoKinds = [
  "bill_or_payment",
  "event_poster_or_ticket",
  "business_card",
  "medicine",
  "chat_screenshot",
  "product",
  "document_or_form",
] as const;
export type PhotoKind = (typeof photoKinds)[number];

/** A photo's questions' seeds, in the order they are asked. */
export const photoIntentArtifacts = [
  "question/photo.kind",
  "question/photo.next-step",
] as const;

/** What a photo they sent is for, beside the reaction's look, in a request of its own. */
export function photoIntentQuestions(
  prompts: RegistryView
): readonly DecideQuestion[] {
  return photoIntentArtifacts.map((id) => seeded(prompts, id));
}

// The last step of a connection --------------------------------------------------------------

/**
 * Asked only while code has found an open or just-ended connect link of theirs (decision CK2):
 * whether what they sent is about finishing it. The answer picks fixed words and nothing else; a
 * code in a picture is never read off it (CK3).
 */
export const connectStep = {
  saysFinished: "says_connect_finished",
  connectPage: "shows_connect_code_page",
  /** Their words say the link isn't working, or ask for it again (decision OIB3). */
  linkTrouble: "says_connect_link_trouble",
} as const;

export const connectStepThresholds = {
  /** Their words say they did their part of connecting, at this or above. */
  saysFinishedFrom: 0.7,
  /** The picture is a page asking for a code to be sent in a chat to finish connecting. */
  connectPageFrom: 0.7,
  /** Their words say the link or its sign-in isn't working, or ask for the link again. */
  linkTroubleFrom: 0.7,
} as const;

export const connectStepCacheKey = "connect-step-v3";

/** The connect step's questions about their words, in the order they are asked. */
export const connectWordsArtifacts = [
  "question/connect.says-finished",
  "question/connect.link-trouble",
] as const;

/**
 * About their words, beside `link`, which says what was sent to them: one judgment a question.
 * Nothing they say ends a code (CK20): one not theirs runs out by itself. Whether the link is not
 * working, or they ask for it again, is its own question (OIB3), so "done" is never read as
 * trouble, nor trouble as "done".
 */
export function connectWordsQuestions(
  prompts: RegistryView
): readonly DecideQuestion[] {
  return connectWordsArtifacts.map((id) => seeded(prompts, id));
}

/** The connect step's question about a picture. */
export const connectPictureArtifacts = ["question/connect.code-page"] as const;

/** About a picture they sent, beside `link`. */
export function connectPictureQuestions(
  prompts: RegistryView
): readonly DecideQuestion[] {
  return connectPictureArtifacts.map((id) => seeded(prompts, id));
}

export const voiceRowKinds = [
  "reminder",
  "call_someone",
  "pay_a_bill",
  "book_something",
  "buy_something",
  "find_something",
  "send_a_message",
] as const;
export type VoiceRowKind = (typeof voiceRowKinds)[number];

/** The voice note's list question. */
export const voiceListArtifacts = ["question/voice.lists-several"] as const;

/** Whether a voice note lists several separate things to do. */
export function voiceListQuestions(
  prompts: RegistryView
): readonly DecideQuestion[] {
  return voiceListArtifacts.map((id) => seeded(prompts, id));
}

/** Each row's kind, one question a row, so one request answers the whole list. */
export const voiceRowArtifact = "question/voice.row-kind";

export function voiceRowQuestions(
  prompts: RegistryView,
  count: number
): readonly DecideQuestion[] {
  return Array.from({ length: count }, (_, at) =>
    asDecideQuestion(prompts.question(voiceRowArtifact, { row: at + 1 }), {
      id: anythingIn.rowKind(at + 1),
    })
  );
}

/** A choice read at its threshold, or undefined. A refusal, a late answer or a guess is none. */
export function chosenKind<T extends string>(
  answers: readonly DecideAnswer[],
  id: string,
  kinds: readonly T[]
): T | undefined {
  const answer = answers.find((each) => each.id === id);
  const kind = kinds.find((each) => each === answer?.value);
  if (kind === undefined) return undefined;
  // A choice with no chance stated is not a choice made (decision QQ1).
  const chance = chanceOfChosen(answer);
  return chance !== undefined && chance >= anythingInThresholds.kindFrom
    ? kind
    : undefined;
}

/** The one reading of a yes or no's chance (`chance.ts`, decision QQ1), where callers ask for it. */
export { yesFrom } from "./chance";

// A fixed line in their language (OH9) ---------------------------------------------------------

/**
 * Whether a model's frame of one of code's lines says exactly what the English frame says, asked
 * before the frame is ever filled (`core/turn/line-in-their-language.ts`). Both are ours: the
 * English is fixed copy and the frame was written from it alone, so nothing here is a person's.
 * Only a confident yes keeps the frame; a no, a doubt, a refusal, a failed call or a late one leaves
 * the English line.
 */
export const frameCacheKey = "line-frame-v1";
export const frameQuestionId = "frame_says_the_same";
export const frameThresholds = { sameFrom: 0.8 } as const;

export const frameArtifact = "question/frame.says-the-same";

export function frameQuestion(prompts: RegistryView): DecideQuestion {
  return seeded(prompts, frameArtifact);
}
