/**
 * Batch 1's golden test for the rest of the quick questions (registry design 5.3, decision PRG70):
 * every question moved out of code into `config/prompts/question/` beside the judge's, filled from
 * its seed, is byte for byte the question the code wrote before, with the same id, options and
 * order, and each call's cache key is the code's own key while every artifact is at its seed.
 * `golden/batch1-rest-questions.json` was recorded from the code-era literals before any swap, so
 * the move changed nothing a vendor reads.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { orderMailQuestions } from "@core/commerce/after-sale/order-mail";
import { shoppingQuestions } from "@core/commerce/shopping";
import {
  handoffWordCacheKey,
  handoffWordQuestions,
} from "@core/browser/handoff";
import { lookCacheKey, lookQuestions } from "@core/design/verify";
import { namedFormQuestion, separateAsksQuestion } from "@core/errands/words";
import { handleReading } from "@core/agent-mail/handle-reading";
import { soundCacheKey, soundQuestions } from "@core/media/made-sound";
import {
  momentCalledOffKey,
  momentLookBackKey,
  momentQuestions,
} from "@core/memory/moments";
import { ruleAppliesQuestion } from "@core/memory/rules";
import { errandReplyKey, errandReplyQuestions } from "@core/monitors/errand";
import {
  errandClaimKey,
  errandClaimQuestions,
  provisionalHeldKey,
  provisionalHeldQuestions,
  publicCheckKey,
  publicCheckQuestions,
} from "@core/monitors/resolution";
import {
  unavailableCacheKey,
  unavailableQuestions,
} from "@core/orchestration/fan-in";
import {
  followsUpQuestion,
  jobKindQuestions,
} from "@core/orchestration/job-kind";
import {
  madeByTurnQuestion,
  pictureQuestion,
} from "@core/orchestration/picture-ask";
import {
  bearingCacheKey,
  bearingQuestionFor,
  whichCacheKey,
  whichQuestionFor,
} from "@core/orchestration/second-look";
import { answeredBesideQuestion } from "@core/orchestration/task";
import { helpKey, worthItQuestion } from "@core/proactive/worth-it";
import {
  beforeCacheKeyOf,
  beforeQuestions,
  followUpCacheKeyOf,
  followUpQuestions,
} from "@core/proactive/moments";
import type {
  BeforeCandidate,
  FollowUpCandidate,
} from "@core/proactive/moments";
import {
  nextStepQuestion,
  stepCacheKey,
  stepEffectQuestion,
} from "@core/steps/questions";
import { burstLedgerCacheKey, burstLedgerQuestions } from "@core/turn/burst";
import {
  generalOfferQuestions,
  offerCacheKey,
  offerQuestions,
} from "@core/turn/offer";
import type { OpenOffer } from "@core/turn/offer";
import { asDecideQuestion } from "@core/control-plane/registry/snapshot";
import type { DecideQuestion } from "@core/ports/llm";
import { seedPrompts } from "@tests/helpers/prompts";
import { recordedJson } from "@tests/helpers/questions";

const golden = z
  .record(z.string(), z.record(z.string(), z.json()))
  .parse(
    JSON.parse(
      readFileSync("tests/registry/golden/batch1-rest-questions.json", "utf8")
    )
  );

/** What the code wrote before the swap, by family and name. */
function recorded(family: string, name: string) {
  return golden[family]?.[name];
}

/** JSON, as the record was written: a field left undefined is a field left out. */
function asRecorded(
  value: DecideQuestion | readonly DecideQuestion[] | undefined
) {
  return z.json().parse(JSON.parse(recordedJson(value)));
}

const prompts = seedPrompts;

/** A question an agent file asks from its seed alone, as that file builds it. */
function seeded(id: Parameters<typeof prompts.question>[0]): DecideQuestion {
  return asDecideQuestion(prompts.question(id));
}

/** The record's ids that are this batch's, leaving out the questions not moved yet. */
function only(
  questions: readonly DecideQuestion[],
  ids: readonly string[]
): readonly DecideQuestion[] {
  return questions.filter(({ id }) => ids.includes(id));
}

function recordedOnly(family: string, name: string, ids: readonly string[]) {
  return z
    .array(z.object({ id: z.string() }).loose())
    .parse(recorded(family, name))
    .filter(({ id }) => ids.includes(id));
}

const offer: OpenOffer = {
  kind: "checkout",
  label: "a cot",
  pick: 1,
  picks: [
    { number: 1, title: "Cot A", site: "Shop", link: "https://a.example/" },
    { number: 2, title: "Cot B", site: "Shop", link: "https://b.example/" },
  ],
};

/** One event after it, and one before it, as the recording asked about them. */
const followUp: FollowUpCandidate = {
  source: "calendar",
  key: "moment:golden",
  endsAt: 0,
  kind: "pitch",
  asked: false,
  occasion: "Pitch",
  otherPeople: 0,
  outsidePeople: 0,
  eventZone: undefined,
  index: undefined,
  healthPattern: false,
};
const before: BeforeCandidate = {
  key: "before:golden",
  seriesPrefix: "golden",
  startsAt: 0,
  occasion: "Pitch",
  member: { name: "Sam", relation: "son" },
  recurring: false,
  otherPeople: 0,
  eventZone: undefined,
  healthPattern: false,
};

const momentIds = [
  "mentions_upcoming_occasion",
  "occasion_kind",
  "asks_check_in",
];

describe("batch 1's rest are the code-era questions, byte for byte", () => {
  it("memory: the look back's moments and the rule in a job", () => {
    expect(asRecorded(only(momentQuestions(prompts), momentIds))).toEqual(
      recordedOnly("memoryMoments", "questions", momentIds)
    );
    expect(asRecorded(ruleAppliesQuestion(prompts))).toEqual(
      recorded("memoryRules", "question")
    );
  });

  it("made sound: each kind's question and the description's", () => {
    expect(asRecorded(soundQuestions(prompts, "effect"))).toEqual(
      recorded("madeSound", "effect")
    );
    expect(asRecorded(soundQuestions(prompts, "music"))).toEqual(
      recorded("madeSound", "music")
    );
  });

  it("the agent's own: taint, the link, health, the draft offer, errands, forgetting, erasing", () => {
    expect(asRecorded(seeded("question/taint.asked-to-keep"))).toEqual(
      recorded("taint", "askedToKeep")
    );
    expect(asRecorded(seeded("question/taint.restates"))).toEqual(
      recorded("taint", "restates")
    );
    expect(asRecorded(seeded("question/grant.link-again"))).toEqual(
      recorded("grantAnswers", "linkAgain")
    );
    expect(asRecorded(seeded("question/health.carried"))).toEqual(
      recorded("health", "carried")
    );
    expect(asRecorded(seeded("question/draft-offer.said"))).toEqual(
      recorded("offers", "said")
    );
    expect(asRecorded(seeded("question/rights.whole-erase"))).toEqual(
      recorded("eraseScope", "whole")
    );
    // The errand questions carried their cache key beside them, taken off before the call.
    for (const [name, id] of [
      ["takesUp", "question/errand.takes-up-offer"],
      ["asksForErrand", "question/errand.asks-for-errand"],
    ] as const) {
      const { cacheKey, ...question } = z
        .object({ cacheKey: z.string() })
        .loose()
        .parse(recorded("errandControl", name));
      expect(asRecorded(seeded(id))).toEqual(question);
      expect(prompts.cacheKeyOf(cacheKey, [id])).toBe(cacheKey);
    }
    const forgotten = (count: number) =>
      Array.from({ length: count }, (_, index) =>
        asDecideQuestion(
          prompts.question("question/forget.in-passing", { number: index + 1 }),
          { id: `in_passing_${String(index + 1)}` }
        )
      );
    expect(asRecorded(forgotten(1)[0])).toEqual(recorded("unsend", "first"));
    expect(asRecorded(forgotten(12)[11])).toEqual(
      recorded("unsend", "twelfth")
    );
  });

  it("offers, the burst ledger and the address reading", () => {
    expect(asRecorded(offerQuestions(prompts, offer)[0])).toEqual(
      z.array(z.json()).parse(recorded("offer", "offerQuestions"))[0]
    );
    expect(asRecorded(generalOfferQuestions(prompts))).toEqual(
      recorded("offer", "general")
    );
    expect(asRecorded(burstLedgerQuestions(prompts, 3))).toEqual(
      recorded("burst", "three")
    );
    const { request } = handleReading(prompts, ["smith"], "UltraAgent", {
      first: "Jo",
      last: "Smith",
    });
    expect(asRecorded(request.questions[0])).toEqual(
      recorded("handleReading", "name")
    );
  });

  it("moments: after and before an event", () => {
    const followIds = [
      "friend_would_ask",
      "already_told",
      "recent_hard_news",
      "occasion_kind",
    ];
    expect(
      asRecorded(
        only(
          followUpQuestions({
            prompts,
            candidate: followUp,
            hasMessagesSince: true,
            hasRecentMessages: true,
          }),
          followIds
        )
      )
    ).toEqual(recordedOnly("proactiveFollowUp", "notAsked", followIds));
    expect(
      asRecorded(
        followUpQuestions({
          prompts,
          candidate: { ...followUp, kind: undefined, occasion: undefined },
          hasMessagesSince: false,
          hasRecentMessages: false,
        })
      )
    ).toEqual(recorded("proactiveFollowUp", "kindAsked"));
    const beforeIds = [
      "before_friend_would_wish",
      "before_family_event",
      "before_called_off",
      "recent_hard_news",
      "before_occasion_kind",
    ];
    expect(
      asRecorded(
        only(
          beforeQuestions({
            prompts,
            candidate: before,
            hasRecentMessages: true,
          }),
          beforeIds
        )
      )
    ).toEqual(recordedOnly("proactiveBefore", "member", beforeIds));
    expect(asRecorded(worthItQuestion(prompts))).toEqual(
      recorded("help", "worthIt")
    );
  });

  it("a job's start: its kind, a follow-up, a tool's answer, a picture and what the turn makes", () => {
    expect(asRecorded(jobKindQuestions(prompts))).toEqual(
      recorded("jobKind", "questions")
    );
    expect(asRecorded(followsUpQuestion(prompts))).toEqual(
      recorded("jobKind", "followsUp")
    );
    expect(asRecorded(answeredBesideQuestion(prompts))).toEqual(
      recorded("task", "answeredBeside")
    );
    expect(asRecorded(pictureQuestion(prompts))).toEqual(
      recorded("pictureAsk", "picture")
    );
    expect(
      asRecorded(
        madeByTurnQuestion(prompts, [
          "spoken_audio",
          "sound_or_music",
          "video",
          "file_from_chat",
        ])
      )
    ).toEqual(recorded("pictureAsk", "allMade"));
    expect(
      asRecorded(madeByTurnQuestion(prompts, ["video", "spoken_audio"]))
    ).toEqual(recorded("pictureAsk", "someMade"));
    expect(asRecorded(madeByTurnQuestion(prompts, []))).toEqual(
      recorded("pictureAsk", "noneMade")
    );
    expect(asRecorded(separateAsksQuestion(prompts))).toEqual(
      recorded("errandWords", "separateAsks")
    );
    expect(asRecorded(namedFormQuestion(prompts))).toEqual(
      recorded("errandWords", "namedForm")
    );
    expect(asRecorded(shoppingQuestions(prompts))).toEqual(
      recorded("shopping", "questions")
    );
  });

  it("the second look and the composed answer's sentences", () => {
    expect(asRecorded(bearingQuestionFor(prompts, true))).toEqual(
      recorded("secondLook", "mayCorrect")
    );
    expect(asRecorded(bearingQuestionFor(prompts, false))).toEqual(
      recorded("secondLook", "open")
    );
    expect(asRecorded(whichQuestionFor(prompts, "corrects", 3))).toEqual(
      recorded("secondLook", "whichCorrects")
    );
    expect(asRecorded(whichQuestionFor(prompts, "changes_plan", 9))).toEqual(
      recorded("secondLook", "whichChanges")
    );
    expect(asRecorded(whichQuestionFor(prompts, "corrects", 0))).toEqual(
      recorded("secondLook", "whichNone")
    );
    expect(asRecorded(unavailableQuestions(prompts, ["a.", "b."]))).toEqual(
      recorded("fanIn", "two")
    );
  });

  it("monitors, the design look, an order's mail, the hand-off word and the step checks", () => {
    expect(asRecorded(errandReplyQuestions(prompts))).toEqual(
      recorded("monitors", "errandReply")
    );
    expect(asRecorded(errandClaimQuestions(prompts))).toEqual(
      recorded("monitors", "errandClaim")
    );
    expect(asRecorded(publicCheckQuestions(prompts))).toEqual(
      recorded("monitors", "publicCheck")
    );
    expect(asRecorded(provisionalHeldQuestions(prompts))).toEqual(
      recorded("monitors", "provisionalHeld")
    );
    expect(asRecorded(lookQuestions(prompts))).toEqual(
      recorded("design", "look")
    );
    expect(asRecorded(orderMailQuestions(prompts))).toEqual(
      recorded("orderMail", "questions")
    );
    expect(asRecorded(handoffWordQuestions(prompts))).toEqual(
      recorded("handoff", "questions")
    );
    expect(asRecorded(stepEffectQuestion(prompts))).toEqual(
      recorded("steps", "stepEffect")
    );
    expect(asRecorded(nextStepQuestion(prompts))).toEqual(
      recorded("steps", "nextStep")
    );
  });

  it("every call's cache key is the code's own key while its seeds serve", () => {
    expect({
      lookBack: momentLookBackKey(prompts),
      calledOff: momentCalledOffKey(prompts),
      effect: soundCacheKey(prompts, "effect"),
      music: soundCacheKey(prompts, "music"),
      offer: offerCacheKey(prompts, true),
      general: offerCacheKey(prompts, false),
      burst: burstLedgerCacheKey(prompts),
      followUp: followUpCacheKeyOf(prompts),
      before: beforeCacheKeyOf(prompts),
      help: helpKey(prompts),
      bearing: bearingCacheKey(prompts, true),
      openBearing: bearingCacheKey(prompts, false),
      whichCorrects: whichCacheKey(prompts, "corrects"),
      whichChanges: whichCacheKey(prompts, "changes_plan"),
      unavailable: unavailableCacheKey(prompts),
      errandReply: errandReplyKey(prompts),
      errandClaim: errandClaimKey(prompts),
      publicCheck: publicCheckKey(prompts),
      provisionalHeld: provisionalHeldKey(prompts),
      look: lookCacheKey(prompts),
      handoff: handoffWordCacheKey(prompts),
      steps: stepCacheKey(prompts),
    }).toEqual({
      lookBack: "look-back-moments-v1",
      calledOff: "look-back-moments-called-off-v1",
      effect: "imitates_real_person-only_describes_a_sound-v1",
      music: "names_real_music-only_describes_a_sound-v1",
      offer: "offer-reply-v1",
      general: "offer-reply-v1-general",
      burst: "burst-answers-v1",
      followUp: "moment-follow-up-v1",
      before: "moment-before-v1",
      help: "help-worth-v1",
      bearing: "second-look-bearing-v4",
      openBearing: "second-look-open-bearing-v3",
      whichCorrects: "second-look-which-corrects-v1",
      whichChanges: "second-look-which-changes_plan-v2",
      unavailable: "says-unavailable-v2",
      errandReply: "errand-reply-kind-v1",
      errandClaim: "errand-claim-v1",
      publicCheck: "errand-public-v1",
      provisionalHeld: "errand-provisional-held-v1",
      look: "design-look-v2",
      handoff: "live-handoff-word-v1",
      steps: "steps-v1",
    });
    expect(
      handleReading(prompts, ["smith"], "UltraAgent", {}).request.promptCacheKey
    ).toBe("agent-address-reads-v3");
  });
});
