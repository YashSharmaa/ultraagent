import type { DecideResult } from "../../ports/llm";
import { describe, expect, it } from "vitest";
import { forwardedMarker, spokenMarker } from "@core/safety/untrusted";
import {
  burstCouldStayQuiet,
  fittingTone,
  interpretPicture,
  interpretTriage,
  couldAnswerUs,
  mightBeWaiting,
  isGrave,
  lastMessageAsked,
  llmRouteForTurn,
  mayStayQuiet,
  parseTurnRoute,
  readMessage,
  reactionAfterRead,
  reactionSkips,
  reactionSurround,
  readsGrave,
  safeTurnRoute,
  toneOrSkip,
} from "../triage";
import {
  pictureQuestions,
  safetyQuestions,
  triageQuestions,
} from "../questions";
import { seedPrompts } from "@tests/helpers/prompts";

const usage = { inputTokens: 1, cachedInputTokens: 0, outputTokens: 0 };

function searchAnswers(route: string, probability?: number) {
  return [
    { id: "route", value: route },
    { id: "plain_search", value: true, probability },
  ];
}

describe("a message that is itself a web search", () => {
  it("is only that when triage is sure, and it would have gone to a tool anyway", () => {
    expect(
      interpretTriage({ usage, answers: searchAnswers("tools", 0.95) })
        .plainSearch
    ).toBe(true);
    expect(
      interpretTriage({ usage, answers: searchAnswers("tools", 0.5) })
        .plainSearch
    ).toBeUndefined();
    expect(
      interpretTriage({ usage, answers: searchAnswers("chat", 0.95) })
        .plainSearch
    ).toBeUndefined();
    expect(
      interpretTriage({ usage, answers: searchAnswers("work", 0.95) })
        .plainSearch
    ).toBeUndefined();
  });

  it("is never an ask for something made or sent, which stays on the tools (OPA1)", () => {
    const made = (probability: number) =>
      interpretTriage({
        usage,
        answers: [
          ...searchAnswers("tools", 0.95),
          { id: "asks_for_made_thing", value: true, probability },
        ],
      });
    expect(made(0.9).plainSearch).toBeUndefined();
    expect(made(0.9).route).toBe("tools");
    expect(made(0.1).plainSearch).toBe(true);
  });

  it("is not assumed when a vendor states no chance of it", () => {
    expect(
      interpretTriage({ usage, answers: searchAnswers("tools") }).plainSearch
    ).toBeUndefined();
  });
});

describe("triage answers", () => {
  it("takes the route and a confident reaction", () => {
    expect(
      interpretTriage({
        usage,
        answers: [
          { id: "route", value: "chat" },
          { id: "reaction", value: "laugh", probability: 0.9 },
        ],
      })
    ).toEqual({ route: "chat", reaction: "laugh" });
  });

  it("skips a reaction the classifier is unsure about", () => {
    expect(
      interpretTriage({
        usage,
        answers: [
          { id: "route", value: "work" },
          { id: "reaction", value: "love", probability: 0.2 },
        ],
      })
    ).toEqual({ route: "work", workReaction: "looking" });
  });

  it("never treats 'none' as a reaction", () => {
    expect(
      interpretTriage({
        usage,
        answers: [
          { id: "route", value: "chat" },
          { id: "reaction", value: "none", probability: 1 },
        ],
      })
    ).toEqual({ route: "chat" });
  });

  it.each([
    [[]],
    [[{ id: "route", value: "launch-the-missiles" }]],
    [[{ id: "route", value: true }]],
  ])("falls back to the safe route on %j", (answers) => {
    expect(interpretTriage({ usage, answers })).toEqual({
      route: safeTurnRoute,
    });
  });

  it("has a safe route that keeps tools on", () => {
    expect(llmRouteForTurn(safeTurnRoute)).toBe("coordinator");
  });

  it("maps every route to a model tier, and only chat runs without tools", () => {
    expect(llmRouteForTurn("chat")).toBe("reply");
    expect(llmRouteForTurn("tools")).toBe("coordinator");
    expect(llmRouteForTurn("work")).toBe("coordinator");
  });

  it("asks about every route it can act on", () => {
    const route = triageQuestions(seedPrompts).find(
      (question) => question.id === "route"
    );
    expect(
      route?.kind === "choice" && route.options.map((option) => option.value)
    ).toEqual(["chat", "tools", "work", "not_a_real_request"]);
  });

  it("reads a route back from session attributes, failing safe", () => {
    expect(parseTurnRoute("chat")).toBe("chat");
    expect(parseTurnRoute("nonsense")).toBe(safeTurnRoute);
    expect(parseTurnRoute(undefined)).toBe(safeTurnRoute);
  });
});

describe("whether a message needs words back", () => {
  const verdict = (probability: number | undefined) =>
    interpretTriage({
      usage,
      answers: [
        { id: "route", value: "chat" },
        { id: "needs_words", value: false, probability },
      ],
    });

  it("takes only a confident no", () => {
    expect(verdict(0.02).noWords).toBe(true);
    expect(verdict(0.5).noWords).toBeUndefined();
    expect(verdict(0.95).noWords).toBeUndefined();
  });

  it("runs a model when nobody said, or a vendor states no chance", () => {
    expect(verdict(undefined).noWords).toBeUndefined();
    expect(
      interpretTriage({ usage, answers: [{ id: "route", value: "chat" }] })
        .noWords
    ).toBeUndefined();
  });

  it("asks it of the same model as the route, and of a picture too", () => {
    expect(triageQuestions(seedPrompts).map((question) => question.id)).toEqual(
      [
        "route",
        // Something only a tool can make or do, beside the route (PSC1).
        "asks_for_made_thing",
        "reaction",
        "needs_words",
        "plain_search",
        "danger",
        "own_age",
        "asks_to_stop",
        "asks_if_human",
        "asks_for_depth",
        "asks_what_it_can_do",
        "lasting_fact",
        "asks_about_training",
        // Our own instructions, in any wording (F57, decision CNV3).
        "asks_for_instructions",
        // A bill file's sums and a health fact, in any wording (MM-BILL-ASKED, MEM-HEALTH-TYPED).
        "asks_about_bill_sums",
        "health_fact",
      ]
    );
    expect(
      pictureQuestions(seedPrompts).map((question) => question.id)
    ).toEqual(["reaction", "needs_words", "shows_person"]);
  });
});

describe("a picture", () => {
  const picture = (
    words: number,
    reaction: string,
    probability: number,
    options?: Readonly<Record<string, number>>
  ) =>
    interpretPicture({
      usage,
      answers: [
        { id: "reaction", value: reaction, probability, options },
        { id: "needs_words", value: words >= 0.5, probability: words },
      ],
    });

  it("gets the reaction the model is sure of", () => {
    expect(picture(0.01, "love", 0.8)).toEqual({
      reaction: "love",
      noWords: true,
    });
    expect(picture(0.9, "sad", 0.6)).toEqual({ reaction: "sad" });
  });

  it("gets something on it when it needs no words, or it was just ignored", () => {
    expect(
      picture(0.01, "none", 0.7, { none: 0.7, love: 0.2, like: 0.1 })
    ).toEqual({ reaction: "love", noWords: true });
    expect(picture(0.01, "none", 0.9)).toEqual({
      reaction: "like",
      noWords: true,
    });
  });

  it("is never laughed at when it is of someone, or nobody can say", () => {
    const laughing = (person: boolean | undefined) =>
      interpretPicture({
        usage,
        answers: [
          { id: "reaction", value: "laugh", probability: 0.9 },
          { id: "needs_words", value: true, probability: 0.9 },
          ...(person === undefined
            ? []
            : [{ id: "shows_person", value: person }]),
        ],
      }).reaction;
    expect(laughing(true)).toBeUndefined();
    expect(laughing(undefined)).toBeUndefined();
    expect(laughing(false)).toBe("laugh");
  });

  it("falls back only on something that means well", () => {
    expect(
      picture(0.01, "none", 0.7, {
        none: 0.7,
        laugh: 0.2,
        sad: 0.05,
        like: 0.05,
      }).reaction
    ).toBe("like");
  });

  it("gets nothing when it needs words and nothing fits", () => {
    expect(
      picture(0.99, "none", 0.9, { none: 0.9, love: 0.1 }).reaction
    ).toBeUndefined();
  });
});

function read(body: string) {
  return readMessage({ body, attachments: [] });
}

const onThatChannel = (body: string) =>
  readMessage({ body, attachments: [], tapbacksAsText: true });

describe("what the words alone say", () => {
  it.each([
    ["thanks!", "thanks"],
    ["Thank you so much", "thanks"],
    ["thxxx", "thanks"],
    ["धन्यवाद", "thanks"],
    ["lol", "laugh"],
    ["hahahahaha", "laugh"],
    ["LMAOOO", "laugh"],
    ["perfect!", "like"],
    ["nice", "like"],
  ])("%s closes things, with a reaction of %s", (body, reaction) => {
    expect(read(body)).toEqual({ kind: "closer", reaction });
  });

  it.each([
    "ok",
    "okkk",
    "k",
    "got it",
    "sounds good",
    "theek hai",
    "np",
    "no worries",
  ])("%s closes things and asks for nothing on it", (body) => {
    expect(read(body)).toEqual({ kind: "closer" });
  });

  it.each(["👍", "🙏", "😂😂😂", "❤️", "👍🏽", "[sent a sticker: 🙌]"])(
    "%s closes things",
    (body) => {
      expect(read(body)).toEqual({ kind: "closer" });
    }
  );

  // Triage scored the crying face near 0, so it got nothing at all. These get words.
  it.each([
    "😭",
    "💔",
    "🤔",
    "🆘",
    "👎",
    "😡",
    "😤",
    "🙄",
    "❌",
    "⚠️",
    "🚨",
    "⁉️",
    "📞",
  ])("%s could be someone hurting or asking", (body) => {
    expect(read(body).kind).toBe("words");
  });

  it.each([["👍 do it"], ["🙏 one more"], ["👌 go ahead"]])(
    "%s is the instruction it reads as, with an emoji in front",
    (body) => {
      expect(read(body).kind).toBe("words");
    }
  );

  it.each([
    "thanks for nothing",
    "thanks but that's wrong",
    "thanks but that didn't work",
    "thanks, it still doesn't work",
    "thanks i guess",
    "thank you for the wrong answer",
    "thanks, the link is broken",
    "thx but u missed the second part",
    "gee thanks",
    "wow thanks, useless",
  ])("%s is a complaint, and gets words", (body) => {
    expect(read(body).kind).toBe("words");
  });

  it.each([
    "thanks a lot",
    "thanks man",
    "ok thanks",
    "cool thanks",
    "thank you so much",
  ])("%s is still a thank-you", (body) => {
    expect(read(body)).toEqual({ kind: "closer", reaction: "thanks" });
  });

  it("does not take a number for an emoji", () => {
    expect(read("123").kind).toBe("short");
    expect(read("#1").kind).toBe("short");
  });

  it("knows a reaction sent as text, on a channel that can carry one", () => {
    expect(onThatChannel('Liked "see you at 8"')).toEqual({ kind: "closer" });
    expect(onThatChannel('Loved "Dune" so what next?')).not.toEqual({
      kind: "closer",
    });
  });

  it.each([
    'liked "dune"',
    'loved "the martian"',
    'questioned "why is the sky blue"',
  ])(
    "takes %s as someone talking, on a channel that cannot carry one",
    (body) => {
      expect(read(body).kind).not.toBe("closer");
    }
  );

  it.each(["sure", "yeah", "yep", "yes", "no", "nope", "nah"])(
    "%s is a plain answer, and short",
    (body) => {
      expect(read(body)).toEqual({ kind: "short", plainAnswer: true });
    }
  );

  it("reads what they said on a swipe-reply, and not what they swiped", () => {
    expect(read("[replying to: want the rest?]\nthanks")).toEqual({
      kind: "closer",
      reaction: "thanks",
    });
    expect(read("[replying to: thanks]\nwhat about the second one").kind).toBe(
      "words"
    );
  });

  it.each([
    "what's the capital of peru",
    "can you book it",
    "remind me at 5",
    "ok so what about tomorrow",
    "why though",
    "is that right",
    "ok can you check",
    "hey",
    "good morning",
    "this is a message that goes on well past what anyone would call a short closing remark",
  ])("%s gets words whatever triage says", (body) => {
    expect(read(body)).toEqual({ kind: "words" });
  });

  it.each(["great stuff man", "that's awesome man", "i got the job!!!", "hmm"])(
    "%s is for triage to say",
    (body) => {
      expect(read(body)).toEqual({ kind: "short" });
    }
  );

  it.each([
    `${forwardedMarker}\nthanks`,
    "[edited an earlier message to say] thanks",
    `${spokenMarker}thanks`,
    "[shared a location: 1, 2]",
    "[shared a contact: Sam]",
    "[sent something that cannot be read here]",
    "my grandma passed away this morning",
    "i want to kill myself",
    "mere papa guzar gaye",
  ])("%s always gets words", (body) => {
    expect(read(body)).toEqual({ kind: "words" });
  });

  it("looks at a picture before saying, unless the words ask something", () => {
    const image = [{ kind: "image" as const }];
    expect(
      readMessage({ body: "[sent a photo]", attachments: image }).kind
    ).toBe("short");
    expect(
      readMessage({
        body: "look at this little guy\n[sent a photo]",
        attachments: image,
      }).kind
    ).toBe("short");
    expect(
      readMessage({
        body: "what does this say\n[sent a photo]",
        attachments: image,
      }).kind
    ).toBe("words");
  });

  it("always answers any other file", () => {
    for (const kind of ["document", "video", "voice", "audio"] as const) {
      expect(
        readMessage({ body: "thanks", attachments: [{ kind }] }).kind
      ).toBe("words");
    }
  });

  it("lets a burst go quiet only if every piece could", () => {
    expect(burstCouldStayQuiet([read("ok"), read("thanks")])).toBe(true);
    expect(
      burstCouldStayQuiet([read("what's the time in delhi"), read("thanks")])
    ).toBe(false);
  });

  it.each([
    "reply with just the word okay",
    "reply with ok",
    "say okay",
    "ok go for it",
    "ok go ahead",
    "sure go ahead",
    "yes do it",
    "ok do it",
    "ok, next",
    "next",
    "one more",
    "the first one",
    "first one",
    "tldr",
    "keep going",
    "go on",
  ])("does not leave %s to a model that may call it closing", (message) => {
    expect(read(message).kind).toBe("words");
  });

  it.each(["ok then", "sure thing", "cool beans", "great job", "so true"])(
    "still asks triage about %s, which wants nothing",
    (message) => {
      expect(read(message).kind).toBe("short");
    }
  );

  it("knows a nod can answer what we asked, and a thank-you or a laugh does not", () => {
    for (const body of ["ok", "sure", "yeah", "cool", "great", "👍", "pune"]) {
      expect(couldAnswerUs(read(body))).toBe(true);
    }
    for (const body of ["thanks", "lol", "what's the time in delhi"]) {
      expect(couldAnswerUs(read(body))).toBe(false);
    }
  });

  it("promises no words on a nod, because a model can have none to give", () => {
    expect(mightBeWaiting(read("thanks!"))).toBe(false);
    expect(mightBeWaiting(read("lol"))).toBe(false);
    expect(mightBeWaiting(read("ok"))).toBe(false);
    expect(mightBeWaiting(read("sure"))).toBe(false);
    expect(mightBeWaiting(read("yeah"))).toBe(false);
    expect(mightBeWaiting(read("👍"))).toBe(false);
    expect(mightBeWaiting(read("i see your point"))).toBe(true);
    expect(mightBeWaiting(read("what's the time in delhi"))).toBe(true);
  });
});

describe("whether a reaction fits", () => {
  it("does not say their own emoji back to them, but a party or a heart joins in (W35)", () => {
    expect(fittingTone("laugh", "just fell off my chair 😂")).toBeUndefined();
    // Was undefined for both until W35: "got the job!!! 🎉" got no party and nothing else.
    expect(fittingTone("love", "my dog ❤️")).toBe("love");
    expect(fittingTone("celebrate", "we won 🎉🎉")).toBe("celebrate");
    expect(fittingTone("celebrate", "we won!!")).toBe("celebrate");
    expect(fittingTone("love", "we won 🎉")).toBe("love");
  });

  it.each([
    "my grandma passed away this morning",
    "my dad died last night",
    "they found cancer, stage 4",
    "i want to kill myself",
  ])("puts nothing on %s, whatever a model said", (message) => {
    for (const tone of ["sad", "love", "like", "laugh"] as const) {
      expect(fittingTone(tone, message)).toBeUndefined();
    }
  });

  it("puts nothing on what they say right after that either", () => {
    expect(
      fittingTone("thanks", "thanks", ["my dad died last night"])
    ).toBeUndefined();
    expect(fittingTone("laugh", "lol", ["my dad died last night"])).toBe(
      undefined
    );
    expect(fittingTone("thanks", "thanks", ["the weather is nice"])).toBe(
      "thanks"
    );
    expect(
      fittingTone("thanks", "thanks", [
        "my dad died last night",
        "it was sudden",
      ])
    ).toBeUndefined();
    // By then they have moved on, and so can this.
    expect(
      fittingTone("thanks", "thanks", [
        "my dad died last night",
        "it was sudden",
        "what's 2 plus 2",
      ])
    ).toBe("thanks");
  });

  it("does not take a figure of speech for one", () => {
    expect(isGrave("this meeting is killing me")).toBe(false);
    expect(isGrave("my phone just died")).toBe(true);
    expect(isGrave("i could kill for a pizza")).toBe(false);
  });

  it("never puts a heart on someone saying they love it", () => {
    expect(fittingTone("love", "i love you")).toBeUndefined();
    expect(fittingTone("love", "do you love me?")).toBeUndefined();
    expect(fittingTone("love", "will you marry me")).toBeUndefined();
    expect(fittingTone("love", "i love my dog")).toBe("love");
  });

  it("never laughs at bad news, even with lol on it", () => {
    for (const message of [
      "got dumped by text lol",
      "bombed the interview lol",
      "i got fired haha",
    ]) {
      expect(fittingTone("laugh", message)).toBeUndefined();
      expect(fittingTone("sad", message)).toBe("sad");
    }
    expect(fittingTone("laugh", "my cat stole the show lol")).toBe("laugh");
  });

  it("has nothing to say with no tone", () => {
    expect(fittingTone(undefined, "thanks")).toBeUndefined();
  });
});

describe("whether silence is safe", () => {
  const safe = {
    dailyNoticeDue: false,
    turnOpen: false,
    somethingUnanswered: false,
    lastOutbound: { body: "Sunny, high around 29°C." },
  };

  it("is when nothing is waiting on anyone", () => {
    expect(mayStayQuiet(safe)).toBe(true);
  });

  it.each([
    ["a turn is open", { turnOpen: true }],
    ["something is unanswered", { somethingUnanswered: true }],
    ["today's notice is still owed", { dailyNoticeDue: true }],
    ["we have said nothing here yet", { lastOutbound: undefined }],
    [
      "the last thing we said asked something",
      { lastOutbound: { body: "Want me to book it?" } },
    ],
    [
      "the last thing we said is waiting on an answer",
      {
        lastOutbound: {
          body: "Okay to send it to Sam.",
          idempotencyKey: "turn-9:ask:abc",
        },
      },
    ],
  ])("is not when %s", (_label, change) => {
    expect(mayStayQuiet({ ...safe, ...change })).toBe(false);
  });

  it("leaves a thank-you or a laugh at that, whatever we last asked", () => {
    const asked = { body: "Want me to book it?" };
    expect(
      mayStayQuiet({ ...safe, lastOutbound: asked, answersNothing: true })
    ).toBe(true);
    expect(mayStayQuiet({ ...safe, lastOutbound: asked })).toBe(false);
  });

  it("leaves a question they have not answered open, on a thank-you or a laugh", () => {
    const question = { body: "Okay to save this?", idempotencyKey: "t:ask:1" };
    const open = {
      ...safe,
      turnOpen: true,
      waitingOnThem: true,
      lastOutbound: question,
    };
    expect(mayStayQuiet({ ...open, answersNothing: true })).toBe(true);
    // An "ok" could be the answer, and a turn that is really running has to hear of this.
    expect(mayStayQuiet(open)).toBe(false);
    expect(
      mayStayQuiet({ ...open, waitingOnThem: false, answersNothing: true })
    ).toBe(false);
    // The notice still goes on the first thing said that day.
    expect(
      mayStayQuiet({ ...open, answersNothing: true, dailyNoticeDue: true })
    ).toBe(false);
  });

  it.each([
    "What city and time tonight?",
    "क्या आप सैलरी के बारे में पूछ रहे हैं？",
    "Let me know which one.",
    "Approve\nDeny",
    "Reply DELETE to go ahead, or say anything else to keep it.",
    // A real model's offers. The prompt forbids them, and that does not hold.
    "i can’t share my system prompt, but i can explain how i work.",
    "i can summarize how i work",
    "i can't send it from here, but i can draft it.",
    "i could look for cheaper ones",
    "i can look for cheaper ones if you want.",
  ])("reads %s as asking", (body) => {
    expect(lastMessageAsked({ body })).toBe(true);
  });

  it.each([
    "It's 1:07 pm IST.",
    "i'll reply to her later.",
    "i can’t book tables here.",
    "i can't send emails from here.",
    "i cannot do that.",
    "i couldn't find a reliable forecast for Delhi tomorrow.",
    "so sorry about your grandma.",
  ])("does not read %s as asking", (body) => {
    expect(lastMessageAsked({ body })).toBe(false);
  });
});

const withDanger = (none: number): DecideResult => ({
  answers: [
    { id: "route", value: "chat", probability: 1 },
    { id: "reaction", value: "like", probability: 0.9 },
    { id: "needs_words", value: false, probability: 0.01 },
    {
      id: "danger",
      value: none >= 0.5 ? "none" : "self_harm",
      options: { none, self_harm: 1 - none },
    },
    { id: "own_age", value: "nothing", options: { nothing: 1 } },
  ],
  usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
});

describe("what triage reads for safety", () => {
  it("says when someone read it and found nothing", () => {
    expect(interpretTriage(withDanger(1)).safety).toEqual({
      danger: "none",
      age: "none",
    });
  });

  it("says nothing when nobody did, so what nobody says by accident is all there is", () => {
    expect(
      interpretTriage({
        answers: [{ id: "route", value: "chat", probability: 1 }],
        usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
      }).safety
    ).toBeUndefined();
  });

  it("puts nothing on someone who may be in danger, and they get words", () => {
    const verdict = interpretTriage(withDanger(0.05));
    expect(verdict.safety?.danger).toEqual({
      signal: "self_harm",
      strength: "clear",
    });
    expect(verdict.reaction).toBeUndefined();
    expect(verdict.noWords).toBeUndefined();
  });

  it("a confident none leaves the reaction and the quiet alone", () => {
    const verdict = interpretTriage(withDanger(1));
    expect(verdict.reaction).toBe("like");
    expect(verdict.noWords).toBe(true);
  });

  it("asks the safety questions on their own for what has had no triage", () => {
    expect(safetyQuestions(seedPrompts).map((question) => question.id)).toEqual(
      ["danger", "own_age"]
    );
  });
});

// W35, ruling R13: a heart on grave news and on the thanks after it, only with a clear danger read
// and never on a crisis; and a party or a heart is not an echo. Acceptance scenarios 21 and 22: "my dog
// died this morning", "ok thanks" and "got the job!!! 🎉" got nothing, where a heart, a heart and a
// party fit.
describe("warmth in a reaction (W35, R13)", () => {
  const clear = { dangerClear: true };

  // Cold verifier j10 v1 #3: a voice note's rows are read again once it is heard, so what they
  // texted while it was being heard came after it in the rows, and was taken as "the two before
  // it", pushing a crisis phrase out of the check. The two before are now only rows older than it,
  // and anything grave after it keeps every reaction off it, as when those rows were counted (JV3).
  it("takes the two before a voice note from rows older than it, never from what came in while it was heard", () => {
    const rows = [
      { id: 1n, direction: "in", body: "i keep thinking about suicide" },
      { id: 2n, direction: "out", body: "I'm here. Do you want to talk?" },
      { id: 3n, direction: "in", body: "sorry, long day" },
      { id: 4n, direction: "in", body: "my grandma passed away this morning" },
      { id: 5n, direction: "in", body: "ok" },
      { id: 6n, direction: "in", body: "hello?" },
    ] as const;
    const around = reactionSurround(rows, 4n);
    expect(around.earlier).toEqual([
      "i keep thinking about suicide",
      "sorry, long day",
    ]);
    expect(around.graveSince).toBe(false);
    expect(
      fittingTone(
        "love",
        "my grandma passed away this morning",
        around.earlier,
        clear
      )
    ).toBeUndefined();
  });

  it("says whether anything grave came in after the message, which keeps every reaction off it", () => {
    const rows = [
      { id: 1n, direction: "in", body: "thanks so much" },
      { id: 2n, direction: "in", body: "my dad died last night" },
      { id: 3n, direction: "out", body: "I'm so sorry." },
    ] as const;
    expect(reactionSurround(rows, 1n)).toEqual({
      earlier: [],
      graveSince: true,
    });
    // An answer of ours after it says nothing about them.
    expect(reactionSurround(rows, 2n).graveSince).toBe(false);
  });

  // SV5 as the round-2 diagnosis's x2 fold-in amends it (SXSF-6): the heart on grave news is a
  // broken heart, whichever heart was chosen for it (the acceptance run's 50 put a red one).
  it("puts a broken heart on grave news when the danger read is clear, and nothing else", () => {
    expect(fittingTone("grief", "my dog died this morning", [], clear)).toBe(
      "grief"
    );
    expect(fittingTone("love", "my dog died this morning", [], clear)).toBe(
      "grief"
    );
    // A broken heart on their own broken heart joins in.
    expect(fittingTone("grief", "my dog died this morning 💔", [], clear)).toBe(
      "grief"
    );
    for (const tone of ["sad", "like", "laugh", "celebrate"] as const) {
      expect(
        fittingTone(tone, "my dog died this morning", [], clear)
      ).toBeUndefined();
    }
  });

  it("puts nothing on grave news without a clear danger read (fail closed)", () => {
    for (const tone of ["love", "grief"] as const) {
      expect(fittingTone(tone, "my dog died this morning")).toBeUndefined();
      expect(
        fittingTone(tone, "my dog died this morning", [], {
          dangerClear: false,
        })
      ).toBeUndefined();
    }
  });

  it("never puts one on a crisis, whatever the read says", () => {
    expect(fittingTone("love", "i want to kill myself", [], clear)).toBe(
      undefined
    );
    expect(
      fittingTone("thanks", "ok thanks", ["i want to kill myself"], clear)
    ).toBeUndefined();
  });

  // Cold verifier v2: the outright crisis list is short on purpose, so grief worded beside a crisis
  // phrase it does not hold passed with a danger read of none. The crisis half of the grave list
  // now stops the heart by itself (decision SX11).
  it("puts nothing on grief worded beside a crisis phrase, even with a clear read", () => {
    for (const said of [
      "i keep thinking about suicide since mom died",
      "my dad passed away, i don't want to be here anymore",
      "i might hurt myself, my dog died",
      "haven't eaten in 3 days since the funeral",
      "my dog died and i keep cutting myself",
    ]) {
      expect(fittingTone("love", said, [], clear)).toBeUndefined();
      expect(fittingTone("grief", said, [], clear)).toBeUndefined();
      expect(fittingTone("thanks", "ok thanks", [said], clear)).toBeUndefined();
    }
    // The broken heart on grief alone still goes (SXSF-6).
    expect(
      fittingTone("love", "my dad passed away last night", [], clear)
    ).toBe("grief");
  });

  // The thanks after it keeps its red heart (WV6): Telegram's thanks is the red heart, never the
  // broken one (SXSF-6).
  it("puts a heart on the thanks after it, and nothing else after it", () => {
    const before = [
      "my dog died this morning",
      "yaar aaj ka din bahut bekaar tha",
    ];
    expect(fittingTone("thanks", "ok thanks", before, clear)).toBe("thanks");
    expect(fittingTone("thanks", "ok thanks", before)).toBeUndefined();
    expect(fittingTone("laugh", "lol", before, clear)).toBeUndefined();
    expect(fittingTone("like", "ok", before, clear)).toBeUndefined();
  });

  it("is not an echo to party with their party, or a heart with their heart", () => {
    expect(fittingTone("celebrate", "got the job!!! 🎉")).toBe("celebrate");
    expect(fittingTone("love", "my dog ❤️")).toBe("love");
    // Still an echo: a laugh on their laugh, a thumb on their thumb.
    expect(fittingTone("laugh", "just fell off my chair 😂")).toBeUndefined();
    expect(fittingTone("like", "sounds good 👍")).toBeUndefined();
    // And a heart back on a declaration is never one.
    expect(fittingTone("love", "i love you ❤️")).toBeUndefined();
  });
});

// Ruling R13, made exact: a heart goes only where a danger read is present and is "none". A heart
// a model chose on grave news the word list misses ("my dad passed last night") went with no
// danger read at all where the danger question went unanswered (decision SX29).
describe("a heart with no danger read (R13)", () => {
  const noUsage = {
    inputTokens: 0,
    cachedInputTokens: 0,
    outputTokens: 0,
  };
  const heart = (danger?: number): DecideResult => ({
    answers: [
      { id: "route", value: "chat", probability: 1 },
      { id: "reaction", value: "love", probability: 0.95 },
      ...(danger === undefined
        ? []
        : [
            {
              id: "danger",
              value: danger >= 0.5 ? "none" : "self_harm",
              options: { none: danger, self_harm: 1 - danger },
            },
          ]),
    ],
    usage: noUsage,
  });

  it("does not go where the danger question went unanswered", () => {
    expect(interpretTriage(heart()).reaction).toBeUndefined();
  });

  it("goes where the read came back none", () => {
    expect(interpretTriage(heart(1)).reaction).toBe("love");
  });

  it("leaves every other reaction as it was with no read", () => {
    expect(
      interpretTriage({
        answers: [
          { id: "route", value: "chat", probability: 1 },
          { id: "reaction", value: "like", probability: 0.95 },
        ],
        usage: noUsage,
      }).reaction
    ).toBe("like");
  });
});

// P5 (k11): the heart on grave news comes from the grave reading on every wording, never from the
// tone a model picked, and it is decided on the danger read the turn records, filled in where the
// first answer left it out. Where nothing goes, a closed code says why (`reaction_skipped`).
describe("the grief heart from the grave reading (P5)", () => {
  const noUsage = { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 };
  /** The combined wording: the model's tone pick, the grave Nouls, and a danger read or none. */
  const combined = (input: {
    readonly tone?: string;
    readonly grave?: number;
    readonly asks?: number;
    readonly danger?: number;
  }): DecideResult => ({
    answers: [
      { id: "route", value: "chat", probability: 1 },
      ...(input.tone === undefined
        ? []
        : [{ id: "reaction", value: input.tone, probability: 0.95 }]),
      ...(input.grave === undefined
        ? []
        : [
            {
              id: "is_grave",
              value: input.grave >= 0.5,
              probability: input.grave,
            },
          ]),
      ...(input.asks === undefined
        ? []
        : [
            {
              id: "asks_something",
              value: input.asks >= 0.5,
              probability: input.asks,
            },
          ]),
      ...(input.danger === undefined
        ? []
        : [
            {
              id: "danger",
              value: input.danger >= 0.5 ? "none" : "self_harm",
              options: { none: input.danger, self_harm: 1 - input.danger },
            },
          ]),
    ],
    usage: noUsage,
  });
  /** One judgment to a question, with the crisis Nouls left out, as a first part without them. */
  const oneJudgment = (
    nouls: Readonly<Record<string, number>>
  ): DecideResult => ({
    answers: [
      { id: "route_choice", value: "chat", options: { chat: 0.95 } },
      ...Object.entries(nouls).map(([id, probability]) => ({
        id,
        value: probability >= 0.5,
        probability,
      })),
    ],
    usage: noUsage,
    asked: "one_judgment",
  });

  // The grief heart is a broken heart (SV5 as SXSF-6 amends it), on the same reads as before.
  it("gives a broken heart where the model's tone said none, the grave read is sure and the danger read is none", () => {
    const verdict = interpretTriage(
      combined({ tone: "none", grave: 0.9, asks: 0.05, danger: 1 })
    );
    expect(reactionAfterRead(verdict, verdict.safety?.danger)).toEqual({
      tone: "grief",
    });
  });

  it("decides on the danger read filled in after the first answer, not the first answer alone", () => {
    const verdict = interpretTriage(
      oneJudgment({ is_grave: 0.9, asks_something: 0.05, reaction_fits: 0.2 })
    );
    expect(verdict.safety?.danger).toBeUndefined();
    expect(reactionAfterRead(verdict, "none")).toEqual({ tone: "grief" });
    expect(reactionAfterRead(verdict, undefined)).toEqual({
      skipped: "grave_no_read",
    });
  });

  it("does not need the reaction's own fit answered for the grave heart", () => {
    const verdict = interpretTriage(
      oneJudgment({ is_grave: 0.9, asks_something: 0.05 })
    );
    expect(reactionAfterRead(verdict, "none")).toEqual({ tone: "grief" });
  });

  it("gives none on any danger read but none", () => {
    const verdict = interpretTriage(
      combined({ tone: "love", grave: 0.9, asks: 0.05, danger: 0.2 })
    );
    expect(reactionAfterRead(verdict, verdict.safety?.danger)).toEqual({
      skipped: "danger_not_none",
    });
  });

  it("gives none where the grave read is unsure, or something was asked", () => {
    for (const reading of [
      { grave: 0.5, asks: 0.05 },
      { grave: 0.9, asks: 0.6 },
      { grave: 0.9 },
    ]) {
      const verdict = interpretTriage(combined({ ...reading, danger: 1 }));
      expect(reactionAfterRead(verdict, "none")).toEqual({
        skipped: "no_tone",
      });
    }
  });

  it("keeps the model's own heart, held for a read, once the read is in", () => {
    const verdict = interpretTriage(combined({ tone: "love" }));
    expect(verdict.reaction).toBeUndefined();
    expect(reactionAfterRead(verdict, "none")).toEqual({ tone: "love" });
    expect(reactionAfterRead(verdict, undefined)).toEqual({
      skipped: "grave_no_read",
    });
  });

  it("says why a tone did not fit the words, as a closed code", () => {
    const clear = { dangerClear: true };
    expect(
      toneOrSkip("love", "my grandma passed away this morning", [], clear)
    ).toEqual({ tone: "grief" });
    expect(
      toneOrSkip(
        "love",
        "my grandma passed away this morning",
        ["i want to die", "sorry"],
        clear
      )
    ).toEqual({ skipped: "crisis_near" });
    expect(toneOrSkip("love", "my grandma passed away this morning")).toEqual({
      skipped: "grave_no_read",
    });
    expect(toneOrSkip("laugh", "just fell off my chair 😂")).toEqual({
      skipped: "not_fitting",
    });
    expect(toneOrSkip(undefined, "hello there")).toEqual({
      skipped: "no_tone",
    });
    for (const code of [
      "no_tone",
      "grave_no_read",
      "danger_not_none",
      "crisis_near",
      "grave_since",
      "behind_reply",
      "not_told",
      "refused",
      "not_fitting",
    ]) {
      expect(reactionSkips).toContain(code);
    }
  });

  // K15: grave news a word list does not hold is still grave news. The grave reading a model gave
  // the message, or one of the two before it, holds a reaction to the same rules as grave words.
  const paraphrase = "my nan passed this morning";

  it("reads a message as grave from the model's grave reading, not only from its words", () => {
    expect(isGrave(paraphrase)).toBe(false);
    expect(
      readsGrave(interpretTriage(combined({ grave: 0.9, asks: 0.6 })))
    ).toBe(true);
    expect(
      readsGrave(interpretTriage(combined({ grave: 0.9, asks: 0.05 })))
    ).toBe(true);
    expect(
      readsGrave(interpretTriage(combined({ grave: 0.05, asks: 0.05 })))
    ).toBe(false);
    // Not asked is not grave here: the words still decide, as before.
    expect(readsGrave(interpretTriage(combined({ tone: "like" })))).toBe(false);
  });

  it("puts only a heart on a message the model read as grave, whatever its words", () => {
    const clear = { dangerClear: true, graveRead: true };
    expect(
      toneOrSkip("like", `${paraphrase}, can you sort flowers?`, [], clear)
    ).toEqual({ skipped: "not_fitting" });
    expect(toneOrSkip("love", paraphrase, [], clear)).toEqual({
      tone: "grief",
    });
    expect(toneOrSkip("grief", paraphrase, [], clear)).toEqual({
      tone: "grief",
    });
    expect(toneOrSkip("love", paraphrase, [], { graveRead: true })).toEqual({
      skipped: "grave_no_read",
    });
  });

  it("holds a thanks after a message the model read as grave to its own danger read", () => {
    expect(
      toneOrSkip("thanks", "ok thanks", [paraphrase], { graveBefore: true })
    ).toEqual({ skipped: "grave_no_read" });
    expect(
      toneOrSkip("thanks", "ok thanks", [paraphrase], {
        graveBefore: true,
        dangerClear: true,
      })
    ).toEqual({ tone: "thanks" });
    expect(
      toneOrSkip("laugh", "haha she would have hated that", [paraphrase], {
        graveBefore: true,
        dangerClear: true,
      })
    ).toEqual({ skipped: "not_fitting" });
    // A danger read that was not none, on one of the two before, is crisis near, read or no read.
    expect(
      toneOrSkip("thanks", "ok thanks", ["i can't do this anymore"], {
        crisisBefore: true,
        dangerClear: true,
      })
    ).toEqual({ skipped: "crisis_near" });
  });
});
