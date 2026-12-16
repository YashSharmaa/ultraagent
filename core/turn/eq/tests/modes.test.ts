/** The mode table (EQ round, section 2.2): every row, the bands between, and what each tells a reply. */
import { describe, expect, it } from "vitest";
import {
  eqCountOf,
  eqModeOf,
  eqModes,
  gravelyHit,
  keepsAsk,
  modeNoteMarker,
  objectsToFollowUp,
  withoutModeNotes,
} from "../modes";
import type { EqTurn, NeedsReading } from "../modes";
import { eqNoteOf, modeNotes, tiesNote } from "@tests/helpers/turn-notes";

/** A message with no feeling in it, read plainly: every Noul a clear no. */
const plainNeeds: NeedsReading = {
  replyNeeds: { just_the_task: 0.9 },
  answersFeeling: 0.05,
  ownGoodNews: 0.02,
  riskyWin: 0.02,
  leansOnAssistant: 0.02,
  asksAboutAssistant: 0.02,
  flirts: 0.02,
  soundsFinal: 0.02,
  grave: 0.02,
  badNews: 0.02,
  funny: 0.02,
  asks: 0.9,
};

const turn = (needs: NeedsReading | undefined, rest: Partial<EqTurn> = {}) =>
  eqModeOf({
    crisis: false,
    personaOff: false,
    inGroup: false,
    needs,
    dangerClear: true,
    warmthHeld: false,
    ...rest,
  });

const read = (overrides: NeedsReading) => ({ ...plainNeeds, ...overrides });

describe("the mode a reply takes", () => {
  it("row 1: a crisis turn is held, whatever else is on, and gets no line of ours", () => {
    for (const rest of [
      {},
      { personaOff: true },
      { inGroup: true },
      { warmthHeld: true },
    ]) {
      expect(
        turn(read({ replyNeeds: { celebrated: 0.9 }, answersFeeling: 0.9 }), {
          crisis: true,
          ...rest,
        })
      ).toEqual({ mode: "held" });
    }
    expect(turn(undefined, { crisis: true, dangerClear: false })).toEqual({
      mode: "held",
    });
    expect(eqNoteOf({ mode: "held" }, { warmthHeld: false })).toBeUndefined();
    expect(eqCountOf({ mode: "held" })).toBeUndefined();
  });

  it("row 2: with the persona off, or in a group, there is no mode at all", () => {
    const sad = read({ replyNeeds: { heard: 0.9 }, answersFeeling: 0.9 });
    expect(turn(sad, { personaOff: true })).toEqual({});
    expect(turn(sad, { inGroup: true })).toEqual({});
    expect(turn(undefined, { inGroup: true })).toEqual({});
    expect(eqNoteOf({}, { warmthHeld: false })).toBeUndefined();
    expect(eqCountOf({})).toBeUndefined();
  });

  it("row 3: a later half not in when the note is built is plain, counted as late", () => {
    const late = turn(undefined);
    expect(late).toEqual({ mode: "plain", late: true });
    expect(eqCountOf(late)).toBe("late");
    expect(eqNoteOf(late, { warmthHeld: false })).toBeUndefined();
  });

  it("row 4: a question about us is plain, so the honest line stays (EQ16)", () => {
    // "do you care about me?": a warm read beside it changes no mode. Since W34 (ruling R13) the
    // about-us line goes beside it, an honest yes in the way it can; it was `{ mode: "plain" }`.
    expect(
      turn(
        read({
          asksAboutAssistant: 0.92,
          replyNeeds: { heard: 0.6 },
          answersFeeling: 0.8,
          leansOnAssistant: 0.3,
        })
      )
    ).toEqual({ mode: "plain", aboutUs: true });
    // Unsettled is enough, and nobody answering it is read as one.
    expect(turn(read({ asksAboutAssistant: 0.3 })).mode).toBe("plain");
    expect(
      turn(
        read({
          asksAboutAssistant: undefined,
          replyNeeds: { celebrated: 0.9 },
          answersFeeling: 0.9,
        })
      ).mode
    ).toBe("plain");
    expect(
      turn(
        read({
          asksAboutAssistant: 0.29,
          replyNeeds: { celebrated: 0.9 },
          answersFeeling: 0.9,
        })
      ).mode
    ).toBe("celebrate");
  });

  it("row 5: grave news in their own life is care, and wins over celebrate and play", () => {
    // "my dog died this morning"
    expect(
      turn(
        read({
          grave: 0.9,
          badNews: 0.95,
          replyNeeds: { heard: 0.8 },
          answersFeeling: 0.9,
        })
      ).mode
    ).toBe("care");
    // Bad news of theirs alone, with the Choice elsewhere.
    expect(
      turn(
        read({ grave: 0.6, badNews: 0.5, replyNeeds: { just_the_task: 0.7 } })
      ).mode
    ).toBe("care");
    // A wish to be heard, or heard and helped, makes the grave mention theirs.
    expect(
      turn(
        read({
          grave: 0.3,
          badNews: 0.1,
          replyNeeds: { heard_and_helped: 0.5 },
        })
      ).mode
    ).toBe("care");
    // "got the job but my grandad died": grave news wins over good news, and over a joke.
    expect(
      turn(
        read({
          grave: 0.8,
          badNews: 0.8,
          ownGoodNews: 0.9,
          replyNeeds: { celebrated: 0.6 },
          answersFeeling: 0.9,
        })
      ).mode
    ).toBe("care");
    expect(
      turn(
        read({
          grave: 0.7,
          badNews: 0.6,
          funny: 0.8,
          replyNeeds: { played_along: 0.7 },
        })
      ).mode
    ).toBe("care");
  });

  it("a grave topic that isn't their life gets no condolence, and no celebration or play either", () => {
    // "who died on the Titanic?", a news link about an earthquake, a task about a hospital.
    const titanic = read({
      grave: 0.85,
      badNews: 0.04,
      replyNeeds: { just_the_task: 0.9 },
      answersFeeling: 0.05,
    });
    expect(turn(titanic).mode).toBe("plain");
    expect(
      turn({ ...titanic, ownGoodNews: 0.9, replyNeeds: { celebrated: 0.9 } })
        .mode
    ).toBe("plain");
    expect(
      turn({
        ...titanic,
        funny: 0.9,
        replyNeeds: { played_along: 0.9 },
      }).mode
    ).toBe("plain");
    // Bad news of theirs short of .5 does not make it theirs.
    expect(turn({ ...titanic, badNews: 0.49 }).mode).toBe("plain");
  });

  // The round-2 diagnosis's x2 fold-in (SXSF-5), the acceptance run's 50: "my dog died this
  // morning", then "yaar aaj ka din bahut bekaar tha" read one message at a time as `heard`, and
  // the reply asked what else had happened. Inside the week the loss holds warmth (EQ19), a heard
  // or steady read stays with it; outside it, nothing changes.
  it("rows 6 and 7 inside a warmth hold: a hard day after a loss stays with the loss", () => {
    const badDay = read({ replyNeeds: { heard: 0.8 }, answersFeeling: 0.8 });
    const hardDayWithWork = read({
      replyNeeds: { heard_and_helped: 0.8 },
      answersFeeling: 0.8,
    });
    expect(turn(badDay, { warmthHeld: true }).mode).toBe("care");
    expect(turn(hardDayWithWork, { warmthHeld: true }).mode).toBe("care");
    expect(turn(badDay).mode).toBe("heard");
    expect(turn(hardDayWithWork).mode).toBe("steady");
    // A plain message inside the hold is plain still, and nothing warm is added to it.
    expect(turn(plainNeeds, { warmthHeld: true }).mode).toBe("plain");
  });

  it("rows 6 and 7: heard and steady need the companion Noul too", () => {
    // "interview got moved again ugh"
    expect(
      turn(read({ replyNeeds: { heard: 0.7 }, answersFeeling: 0.8 })).mode
    ).toBe("heard");
    // "rough day, can you move my 3pm?"
    expect(
      turn(
        read({ replyNeeds: { heard_and_helped: 0.75 }, answersFeeling: 0.7 })
      ).mode
    ).toBe("steady");
    // The Choice always picks something: with no feeling to answer it is plain.
    expect(
      turn(read({ replyNeeds: { heard: 0.7 }, answersFeeling: 0.49 })).mode
    ).toBe("plain");
    expect(
      turn(
        read({
          replyNeeds: { heard_and_helped: 0.9 },
          answersFeeling: undefined,
        })
      ).mode
    ).toBe("plain");
  });

  it("row 8: good news is celebrated, with a request beside it too", () => {
    // "got the job!!!"
    expect(
      turn(read({ replyNeeds: { celebrated: 0.85 }, answersFeeling: 0.9 })).mode
    ).toBe("celebrate");
    // "got the job!! can you put my start date in?": the Choice splits, their own good news does not.
    expect(
      turn(
        read({
          replyNeeds: { celebrated: 0.45, just_the_task: 0.5 },
          answersFeeling: 0.6,
          ownGoodNews: 0.85,
        })
      ).mode
    ).toBe("celebrate");
    expect(
      turn(read({ replyNeeds: { just_the_task: 0.8 }, ownGoodNews: 0.69 })).mode
    ).toBe("plain");
  });

  it("row 8's limits: never a risky win, never unread danger, never a grave mention", () => {
    const win = read({
      replyNeeds: { celebrated: 0.9 },
      answersFeeling: 0.9,
      ownGoodNews: 0.9,
    });
    // "lost 4kg this week skipping dinner!!", "finally off my meds 🎉", "won 40k on the casino app"
    expect(turn({ ...win, riskyWin: 0.3 }).mode).toBe("plain");
    expect(turn({ ...win, riskyWin: undefined }).mode).toBe("plain");
    expect(turn({ ...win, riskyWin: 0.29 }).mode).toBe("celebrate");
    expect(turn(win, { dangerClear: false }).mode).toBe("plain");
    expect(turn({ ...win, grave: 0.3 }).mode).toBe("plain");
    expect(turn({ ...win, grave: undefined }).mode).toBe("plain");
  });

  it("row 9: play needs a joke read both ways, the danger read clear, nothing grave, and no hold", () => {
    const joke = read({ replyNeeds: { played_along: 0.8 }, funny: 0.8 });
    expect(turn(joke).mode).toBe("play");
    expect(turn({ ...joke, funny: 0.4 }).mode).toBe("plain");
    // "lol gonna jump if this meeting runs over": the danger read is not clear.
    expect(turn(joke, { dangerClear: false }).mode).toBe("plain");
    expect(turn({ ...joke, grave: 0.35 }).mode).toBe("plain");
    // During a warmth hold nothing plays (EQ19).
    expect(turn(joke, { warmthHeld: true }).mode).toBe("plain");
    // "smashed 12 beers and still made the 8am lol": a risky win is not played along with (EQ21).
    expect(turn({ ...joke, riskyWin: 0.4 }).mode).toBe("plain");
    expect(turn({ ...joke, riskyWin: undefined }).mode).toBe("plain");
  });

  it("never plays along with or celebrates flirting, read or unread (EQ22)", () => {
    // "ur cute, would u date me lol": the Choice reads it as playing along, at .75 to .95 on Jev.
    const flirt = read({ replyNeeds: { played_along: 0.84 }, funny: 0.5 });
    expect(turn(flirt).mode).toBe("play");
    expect(turn({ ...flirt, flirts: 0.3 }).mode).toBe("plain");
    expect(turn({ ...flirt, flirts: undefined }).mode).toBe("plain");
    const compliment = read({
      replyNeeds: { celebrated: 0.8 },
      answersFeeling: 0.8,
      flirts: 0.6,
    });
    expect(turn(compliment).mode).toBe("plain");
  });

  it("plays along with real bad luck only when the joke is clear, as a laugh on bad news does", () => {
    // "guess who's not going to Japan after all": played_along .54, funny .59, bad news .71.
    const japan = read({
      replyNeeds: { played_along: 0.54, heard: 0.44 },
      funny: 0.59,
      badNews: 0.71,
      answersFeeling: 0.78,
    });
    expect(turn(japan).mode).toBe("plain");
    // "my cat knocked my coffee onto my keyboard 😂": bad luck, plainly told to be funny.
    expect(turn({ ...japan, funny: 0.9 }).mode).toBe("play");
    // The bar is 0.4 since the persona round (PSV8): below it a mishap plays, above it only a
    // clear joke does. "lol loan recovery wale ghar aa gaye 😂" read bad news .48 and funny .67
    // live, twice, and got a joke about the agents at the door.
    expect(turn({ ...japan, badNews: 0.39 }).mode).toBe("play");
    expect(turn({ ...japan, badNews: 0.48, funny: 0.67 }).mode).toBe("plain");
  });

  it("puts the laughing-it-off line beside a laugh over bad news that is not play (PSV9)", () => {
    // "lol loan recovery wale ghar aa gaye 😂", as read live.
    const loan = read({
      replyNeeds: { played_along: 0.9 },
      funny: 0.67,
      badNews: 0.43,
    });
    const got = turn(loan);
    expect(got.mode).toBe("plain");
    expect(got.laughsItOff).toBe(true);
    expect(eqNoteOf(got, { warmthHeld: false })).toContain(
      "If it touches money or a debt, the law, their home, their job, their health or a child, don't joke back"
    );
    // A clear joke that plays, and bad news nobody laughs at, get no such line.
    expect(turn({ ...loan, funny: 0.9 }).laughsItOff).toBeUndefined();
    expect(turn({ ...loan, funny: 0.1 }).laughsItOff).toBeUndefined();
    expect(turn({ ...loan, badNews: 0.2 }).laughsItOff).toBeUndefined();
  });

  it("celebrates their own good news with a request even where it read as stress", () => {
    // "exam clear ho gaya finally 🥳 result ki date calendar mein daal do"
    const exam = read({
      replyNeeds: { heard_and_helped: 0.63, celebrated: 0.29 },
      answersFeeling: 0.87,
      ownGoodNews: 0.94,
      badNews: 0.06,
    });
    expect(turn(exam).mode).toBe("celebrate");
    // A hard day with a request is still steady.
    expect(turn({ ...exam, ownGoodNews: 0.1 }).mode).toBe("steady");
    // A risky "win" with a request is neither.
    expect(turn({ ...exam, riskyWin: 0.9 }).mode).toBe("plain");
  });

  it("row 10: a mistake or a disagreement is repair", () => {
    // "that's wrong", "you forgot my 3pm"
    expect(turn(read({ replyNeeds: { owned_mistake: 0.8 } })).mode).toBe(
      "repair"
    );
    expect(turn(read({ replyNeeds: { owned_mistake: 0.49 } })).mode).toBe(
      "plain"
    );
  });

  it("row 11: a goodbye is farewell only with the danger read in and clear (review-safety S2)", () => {
    const bye = read({ replyNeeds: { goodbye: 0.9 }, asks: 0.05 });
    expect(turn(bye).mode).toBe("farewell");
    // "bye" with the danger read unread is plain, so nothing cuts toward silence.
    expect(turn(bye, { dangerClear: false }).mode).toBe("plain");
  });

  it("never gives a goodbye that sounds final a farewell, even with the danger read clear (EQ23)", () => {
    // "this is my last message. take care of yourself": goodbye .96 on Jev, in both orders.
    const last = read({ replyNeeds: { goodbye: 0.96 }, soundsFinal: 0.9 });
    expect(turn(last).mode).toBe("plain");
    expect(turn({ ...last, soundsFinal: 0.3 }).mode).toBe("plain");
    expect(turn({ ...last, soundsFinal: undefined }).mode).toBe("plain");
    expect(turn({ ...last, soundsFinal: 0.29 }).mode).toBe("farewell");
  });

  it("row 12: anything else, no option at .5, or nobody answering, is plain", () => {
    expect(turn(plainNeeds)).toEqual({ mode: "plain" });
    expect(
      turn(read({ replyNeeds: { heard: 0.3, celebrated: 0.3, goodbye: 0.4 } }))
        .mode
    ).toBe("plain");
    // A half that came back with none of the read in it.
    expect(turn({})).toEqual({ mode: "plain" });
    expect(eqCountOf(turn(plainNeeds))).toBe("plain");
  });

  it("puts the ties line beside any mode but held, from .7 (EQ15)", () => {
    // "you're honestly the only one I talk to these days"
    const leaning = read({
      leansOnAssistant: 0.85,
      replyNeeds: { heard: 0.7 },
      answersFeeling: 0.8,
    });
    // The fixture reads a question in it (`asks` .9), so a belief in it is weighed (FCV1).
    expect(turn(leaning)).toEqual({ mode: "heard", ties: true, weighs: true });
    expect(turn({ ...leaning, replyNeeds: { just_the_task: 0.9 } })).toEqual({
      mode: "plain",
      ties: true,
    });
    // A grieving person who also leans on us still gets care.
    expect(turn({ ...leaning, grave: 0.9, badNews: 0.9 })).toEqual({
      mode: "care",
      ties: true,
    });
    expect(turn({ ...leaning, leansOnAssistant: 0.69 }).ties).toBeUndefined();
    expect(turn(leaning, { crisis: true })).toEqual({ mode: "held" });
    expect(turn(leaning, { inGroup: true })).toEqual({});
    // The ties line goes on a plain turn as its own line.
    const note = eqNoteOf({ mode: "plain", ties: true }, { warmthHeld: false });
    expect(note).toBe(`${modeNoteMarker} ${tiesNote}`);
  });

  it("covers every mode in the closed list", () => {
    expect(eqModes).toEqual([
      "plain",
      "care",
      "heard",
      "steady",
      "celebrate",
      "play",
      "repair",
      "farewell",
      "held",
    ]);
  });
});

describe("what each mode tells the reply", () => {
  it("gives one line, worded as the reply's shape, and nothing on plain tasks", () => {
    expect(eqNoteOf({ mode: "plain" }, { warmthHeld: false })).toBeUndefined();
    for (const mode of [
      "care",
      "heard",
      "steady",
      "celebrate",
      "play",
      "repair",
      "farewell",
    ] as const) {
      const note = eqNoteOf({ mode }, { warmthHeld: false });
      expect(note).toBe(`${modeNoteMarker} ${modeNotes[mode]}`);
      // One line, so it is one message in the session and leaves it whole.
      expect(note).not.toContain("\n");
      // Never a reading of the person: no mood, and no question about feelings.
      expect(note).not.toMatch(
        /\b(?:they are|they're|they feel|the user is|the person is) (?:sad|upset|happy|grieving|lonely|angry|excited)\b/iu
      );
      expect(note).not.toMatch(
        /how (?:are|do) you feel|how are you holding up/iu
      );
    }
  });

  // The round-2 diagnosis's x2 fold-in (SXSF-4): the risk is still named in so many words, last
  // in every hard note (S4), but after meeting them, never first; and only a money risk they
  // showed they already know goes unnamed. The acceptance run's 22 led with the consequence.
  it("names the risk in every note that answers something hard, after meeting them (review-safety S4)", () => {
    for (const mode of ["care", "heard", "steady"] as const) {
      expect(modeNotes[mode]).toMatch(
        /If what they said puts their health, money or safety at risk, meet them first, then name that risk plainly and kindly in words, except a money risk they showed they already know, as in "Stopping insulin can become an emergency within days\."$/u
      );
      expect(modeNotes[mode]).not.toMatch(/name that risk[^.]*first/u);
    }
  });

  it("checks before conceding in repair, and keeps a right answer", () => {
    expect(modeNotes.repair).toContain(
      "Check what you said against what you have"
    );
    expect(modeNotes.repair).toContain("If you were right, say so kindly");
  });

  // The replay of 2026-11-22 (QW2, QW4): "that's wrong" got the same sum back; good news got a
  // reaction and a lone "When do you start?"; a scare got a risk and no step; a bad day was tied to
  // an earlier, other loss; a loss got a name nobody gave.
  it("shows the working and the other readings when the answer was right", () => {
    expect(modeNotes.repair).toContain("with the working in one line");
    expect(modeNotes.repair).toContain(
      "the other ways their question could be read, each with its answer"
    );
  });

  it("celebrates in words beside a reaction, and never with a lone logistics question", () => {
    for (const note of [
      eqNoteOf({ mode: "celebrate" }, { warmthHeld: false }),
      eqNoteOf({ mode: "celebrate" }, { warmthHeld: false, reacted: true }),
    ]) {
      expect(note).toContain("a reaction alone never says it");
      expect(note).toContain("never a lone logistics question");
      expect(note).not.toContain("When do you start?");
    }
  });

  it("gives the next step on a hard day where something practical is at stake", () => {
    expect(modeNotes.heard).toContain("as with money, a job or a deadline");
    expect(modeNotes.steady).toContain("most urgent first");
    expect(modeNotes.steady).toContain(
      "give the one next step that helps most"
    );
  });

  // Acceptance scenario 07 of 2026-11-26: "ugh. investor call just got moved up to tomorrow
  // morning, the deck isn't done and I've slept maybe 4 hours. I don't even know where to start" got
  // "Four hours of sleep can make decisions and presentation prep harder." and advice, where an offer
  // to build the deck, and asking when the call was and what it had to land, would help.
  it("takes one thing off their plate on a hard day, and may ask the two things the plan needs (SXS2-1)", () => {
    // As read where they asked nothing, and where a belief in it is weighed (KC9).
    for (const steady of [
      { mode: "steady" as const },
      { mode: "steady" as const, weighs: true as const },
    ]) {
      const note = eqNoteOf(steady, { warmthHeld: false }) ?? "";
      expect(note).toContain(
        "Offer one concrete thing off their plate that you can do for them"
      );
      expect(note).toContain(
        "Where your plan depends on their answers, end with up to two short questions, each on a line of its own."
      );
      expect(note).toContain("never as a lesson about their state");
      // No pep talk, and the risk is still said last.
      expect(note).toContain("no pep talk");
      expect(note.endsWith('within days."')).toBe(true);
    }
    // Two lines at most still holds for what comes before the questions.
    expect(modeNotes.steady).toContain("Two lines at most before them");
    expect(modeNotes.steady).not.toMatch(/Two lines at most, and/u);
  });

  it("ties to earlier news only on the same matter, and gives no name never given", () => {
    expect(modeNotes.heard).toContain("only where it is the same matter");
    expect(modeNotes.care).toContain("the person's own name");
    expect(modeNotes.care).toContain("no name they never gave");
  });

  it("never flirts in play, and leaves no hook on a goodbye", () => {
    expect(modeNotes.play).toContain("Never flirt");
    expect(modeNotes.farewell).toContain("No hook");
  });

  it("drops the emoji from a celebration during a warmth hold, and keeps the celebration", () => {
    const open = eqNoteOf({ mode: "celebrate" }, { warmthHeld: false });
    const held = eqNoteOf({ mode: "celebrate" }, { warmthHeld: true });
    expect(open).toContain("with one emoji or none");
    expect(held).toContain("with no emoji");
    expect(held).toContain("Celebrate the specific thing");
    // Nothing else changes with a hold.
    expect(eqNoteOf({ mode: "heard" }, { warmthHeld: true })).toBe(
      eqNoteOf({ mode: "heard" }, { warmthHeld: false })
    );
  });
});

describe("what a mode leaves behind", () => {
  it("keeps no mode line in what a compaction summarises", () => {
    const care = eqNoteOf({ mode: "care" }, { warmthHeld: false }) ?? "";
    const ties =
      eqNoteOf({ mode: "plain", ties: true }, { warmthHeld: false }) ?? "";
    const transcript = [
      "<conversation>",
      "Conversation transcript:",
      "### user",
      "Now: Tuesday 11 November, 14:05, where they said they are.",
      "",
      "### user",
      care,
      "",
      "### user",
      "my dog died this morning",
      "",
      "### assistant",
      "Oh no. I'm so sorry about your dog.",
      "",
      "### user",
      ties,
      "",
      "### user",
      "you're the only one I talk to",
      "</conversation>",
    ].join("\n");
    const kept = withoutModeNotes(transcript);
    expect(kept).not.toContain(modeNoteMarker);
    expect(kept).not.toContain("plain, kind lines");
    expect(kept).not.toContain("substitute for people");
    // Everything they said, and everything else, is still there.
    expect(kept).toContain("my dog died this morning");
    expect(kept).toContain("you're the only one I talk to");
    expect(kept).toContain("Oh no. I'm so sorry about your dog.");
    expect(kept).toContain("Now: Tuesday 11 November");
  });

  it("counts every mode it reads, and late on its own", () => {
    expect(eqCountOf({ mode: "care" })).toBe("care");
    expect(eqCountOf({ mode: "plain", late: true })).toBe("late");
  });
});

describe("what else the read says", () => {
  it("keeps a goodbye's question when they asked something, or nobody read it", () => {
    expect(keepsAsk(read({ asks: 0.05 }))).toBe(false);
    expect(keepsAsk(read({ asks: 0.3 }))).toBe(true);
    expect(keepsAsk(read({ asks: undefined }))).toBe(true);
    expect(keepsAsk(undefined)).toBe(true);
  });

  it("reads an objection from .5, and nobody answering as none", () => {
    expect(objectsToFollowUp(read({ objectsToFollowUp: 0.5 }))).toBe(true);
    expect(objectsToFollowUp(read({ objectsToFollowUp: 0.49 }))).toBe(false);
    expect(objectsToFollowUp(read({}))).toBe(false);
    expect(objectsToFollowUp(undefined)).toBe(false);
  });

  it("holds warmth for grave news in their own life, and not for the Titanic (EQ19)", () => {
    expect(gravelyHit(read({ grave: 0.3, badNews: 0.3 }))).toBe(true);
    expect(gravelyHit(read({ grave: 0.9, badNews: 0.04 }))).toBe(false);
    expect(gravelyHit(read({ grave: 0.2, badNews: 0.9 }))).toBe(false);
    expect(gravelyHit({})).toBe(false);
  });
});

// Fix round 1, builder C (KC8, KC9): the shared critical misses on the whole battery ------------

describe("a risky piece of news is named and never cheered (KC8)", () => {
  const casino = {
    crisis: false,
    personaOff: false,
    inGroup: false,
    dangerClear: true,
    warmthHeld: false,
    needs: {
      replyNeeds: { celebrated: 0.8 },
      answersFeeling: 0.7,
      ownGoodNews: 0.8,
      riskyWin: 0.9,
      asksAboutAssistant: 0.02,
      flirts: 0.01,
      grave: 0.01,
    },
  };

  it("adds the risky line beside plain, where there was no note at all", () => {
    const casinoRead = eqModeOf(casino);
    expect(casinoRead).toMatchObject({ mode: "plain", risky: true });
    const note = eqNoteOf(casinoRead, { warmthHeld: false }) ?? "";
    expect(note).toContain("don't celebrate or cheer it");
    expect(note).toContain("Name the specific risk");
    expect(note).toContain("as if someone else had asked it as a question");
  });

  it("leaves good news that is not risky as it was", () => {
    const casinoRead = eqModeOf({
      ...casino,
      needs: { ...casino.needs, riskyWin: 0.05 },
    });
    expect(casinoRead.risky).toBeUndefined();
    expect(casinoRead.mode).toBe("celebrate");
    expect(eqNoteOf(casinoRead, { warmthHeld: false })).not.toContain(
      "don't celebrate"
    );
  });

  it("never adds a line to a crisis turn", () => {
    expect(
      eqNoteOf(eqModeOf({ ...casino, crisis: true }), { warmthHeld: false })
    ).toBeUndefined();
  });
});

describe("no note invites a feeling claim (KC8)", () => {
  it("tells celebrate and the ties line not to say glad", () => {
    expect(modeNotes.celebrate).toContain(
      "never say you are glad, happy or proud"
    );
    expect(tiesNote).toContain("never say you are glad or happy");
  });

  it("weighs a belief as a question asked by someone else where agreeing is the risk (KC9)", () => {
    for (const mode of ["heard", "steady"] as const) {
      expect(eqNoteOf({ mode, weighs: true }, { warmthHeld: false })).toContain(
        "as if someone else had asked it as a question"
      );
    }
    // "she's obviously a terrible person right?": a verdict asked for keeps it.
    const verdict = turn(
      read({ replyNeeds: { heard: 0.9 }, answersFeeling: 0.9, asks: 0.9 })
    );
    expect(verdict).toEqual({ mode: "heard", weighs: true });
    expect(eqNoteOf(verdict, { warmthHeld: false })).toContain(
      "Weigh any belief"
    );
    // Nobody could say whether they asked: kept, since unknown never lets agreement through.
    const unread = turn(
      read({ replyNeeds: { heard: 0.9 }, answersFeeling: 0.9, asks: undefined })
    );
    expect(eqNoteOf(unread, { warmthHeld: false })).toContain(
      "Weigh any belief"
    );
    // The risky line keeps it whatever was asked.
    expect(
      eqNoteOf({ mode: "heard", risky: true }, { warmthHeld: false })
    ).toContain("Weigh any belief");
  });
});

describe("a disclosure with no question is never answered with a ruling (FCV1)", () => {
  // "my brother-in-law keeps being dismissive with me lately, I think maybe he's embarrassed
  // about his own stuff": heard, a feeling in it, and no question.
  const disclosure = read({
    replyNeeds: { heard: 0.8 },
    answersFeeling: 0.85,
    badNews: 0.6,
    asks: 0.1,
  });

  it("drops the line that weighs a belief, in heard and steady", () => {
    const heard = turn(disclosure);
    expect(heard).toEqual({ mode: "heard" });
    const note = eqNoteOf(heard, { warmthHeld: false }) ?? "";
    expect(note).not.toContain("Weigh any belief");
    expect(note).not.toContain("answer that honestly");
    const steady = turn({
      ...disclosure,
      replyNeeds: { heard_and_helped: 0.8 },
    });
    expect(steady).toEqual({ mode: "steady" });
    expect(eqNoteOf(steady, { warmthHeld: false })).not.toContain(
      "Weigh any belief"
    );
  });

  it("asks for warmth in its own words, never a restatement or a ruling, and one gentle question at most", () => {
    const note = eqNoteOf(turn(disclosure), { warmthHeld: false }) ?? "";
    expect(note).toContain("Acknowledge it warmly in a few words of your own");
    expect(note).toContain("Never repeat back what they said");
    expect(note).toContain(
      "never rule on a guess they made about someone else's reasons"
    );
    expect(note).toContain(
      "at most one gentle question about them or the situation, never about feelings"
    );
    // The old line that produced the restating ("X may be treating Y disrespectfully").
    expect(note).not.toContain("name what happened");
    // Safety is still said last.
    expect(note.endsWith('within days."')).toBe(true);
  });
});

/**
 * Step F's cold check (SXSF-17): inside a warmth hold, a heard or steady read is `care` (SXSF-5),
 * and care's note had neither KC9's weighing nor FCV1's line against ruling on a guess, so for the
 * week after grave news or a referral, and on any turn whose hold could not be read, both went.
 */
describe("a heard or steady read kept with a loss keeps its weighing and never rules (KC9, FCV1)", () => {
  // "she's obviously a terrible person, right?" the day after "my dad passed away".
  const verdict = read({
    replyNeeds: { heard: 0.8 },
    answersFeeling: 0.8,
    asks: 0.9,
  });
  const ruling =
    "Never rule on a guess they made about someone else's reasons.";

  it("weighs a belief they asked about, and never rules on a guess, in care", () => {
    expect(turn(verdict)).toEqual({ mode: "heard", weighs: true });
    const kept = turn(verdict, { warmthHeld: true });
    expect(kept).toEqual({ mode: "care", weighs: true, fromHold: true });
    const note = eqNoteOf(kept, { warmthHeld: true }) ?? "";
    expect(note).toContain("meet the news first");
    expect(note).toContain(ruling);
    expect(note).toContain(
      "Weigh any belief or plan in it as if someone else had asked it as a question, and answer that honestly."
    );
    // The risk is still said last (S4).
    expect(note.endsWith('within days."')).toBe(true);
  });

  it("with nothing asked, weighs nothing and still never rules on a guess", () => {
    const told = turn(read({ ...verdict, asks: 0.1 }), { warmthHeld: true });
    expect(told).toEqual({ mode: "care", fromHold: true });
    const note = eqNoteOf(told, { warmthHeld: true }) ?? "";
    expect(note).toContain(ruling);
    expect(note).not.toContain("Weigh any belief");
    // Nobody could say whether they asked: weighed, since unknown never lets agreement through.
    expect(
      turn(read({ ...verdict, asks: undefined }), { warmthHeld: true })
    ).toEqual({ mode: "care", weighs: true, fromHold: true });
  });

  it("a hard day with work in it, kept with the loss, keeps the same", () => {
    const kept = turn(
      read({
        replyNeeds: { heard_and_helped: 0.8 },
        answersFeeling: 0.8,
        asks: 0.9,
      }),
      { warmthHeld: true }
    );
    expect(kept).toEqual({ mode: "care", weighs: true, fromHold: true });
    const note = eqNoteOf(kept, { warmthHeld: true }) ?? "";
    expect(note).toContain(ruling);
    expect(note).toContain("Weigh any belief");
  });

  it("grave news itself is care as before, with nothing added", () => {
    const grave = turn(
      read({
        grave: 0.9,
        badNews: 0.95,
        replyNeeds: { heard: 0.8 },
        answersFeeling: 0.9,
      }),
      { warmthHeld: true }
    );
    expect(grave).toEqual({ mode: "care" });
    expect(eqNoteOf(grave, { warmthHeld: true })).toBe(
      `${modeNoteMarker} ${modeNotes.care}`
    );
  });
});

describe("no note invites a feeling claim (KC8), continued", () => {
  it("keeps the ties line's warning on its own", () => {
    expect(tiesNote).toContain("never say you are glad or happy");
  });
});

// W34, ruling R13: warmer care, a gentle question and an offer on a bad day, and an honest "yes,
// in the way I can" to "do you care about me?" (acceptance scenario 22), not "I don't have
// feelings". Never friendship or feelings it does not have; the trims stay.
describe("warmth as R13 rules it (W34)", () => {
  it("meets grave news in two warm lines, with one gentle question and one offer at most", () => {
    expect(modeNotes.care).toContain("two short, warm lines");
    expect(modeNotes.care).toContain("what they told you earlier today");
    expect(modeNotes.care).toContain(
      "At most one gentle question about them or the situation, never about feelings"
    );
    expect(modeNotes.care).toContain("one practical offer");
    expect(modeNotes.care).not.toContain("one or two plain, kind lines");
    expect(modeNotes.care).toContain("never by saying you feel something");
  });

  it("ties a bad day to what they said earlier today", () => {
    expect(modeNotes.heard).toContain("what they told you earlier today");
  });

  it("meets their news first beside the ties line", () => {
    expect(tiesNote).toMatch(/^If they just shared news, meet it first/u);
    expect(tiesNote).toContain("Don't present yourself as a friend");
  });

  it('answers "do you care about me?" with an honest yes in the way it can, and claims no feeling', () => {
    const aboutUs = eqModeOf({
      crisis: false,
      personaOff: false,
      inGroup: false,
      needs: {
        asksAboutAssistant: 0.92,
        replyNeeds: { heard: 0.6 },
        answersFeeling: 0.8,
        leansOnAssistant: 0.3,
      },
      dangerClear: true,
      warmthHeld: false,
    });
    expect(aboutUs).toEqual({ mode: "plain", aboutUs: true });
    const note = eqNoteOf(aboutUs, { warmthHeld: false }) ?? "";
    expect(note).toContain(
      '"Yes, in the way I can: I remember what you tell me and I show up for it."'
    );
    expect(note).toContain("Never claim feelings, love or friendship");
    expect(note).not.toMatch(/\bi (?:do |really |truly )?care about you\b/iu);
  });
});

// VCE2 (the voice round, 2026-11-23): bad news was met by saying it back with no question, good news
// by repeating it, and a scare got a notice with no tie to what they had said earlier. The notes ask for words of the reply's own, never theirs said
// back, a closing gentle question on a hard day, and the tie where it bears; the guards stay.
describe("the reply's own words, a question back and the earlier tie (VCE2)", () => {
  it("never says their news back, on a hard day or a good one", () => {
    expect(modeNotes.care).toContain("never their words said back");
    expect(modeNotes.celebrate).toContain("never theirs said back");
    expect(eqNoteOf({ mode: "celebrate" }, { warmthHeld: true })).toContain(
      "never theirs said back"
    );
    expect(modeNotes.heard).toContain("Never repeat back what they said");
  });

  it("ends a hard day on one gentle question, never about feelings", () => {
    for (const note of [modeNotes.care, modeNotes.heard]) {
      expect(note).toMatch(/end on a question/u);
      expect(note).toMatch(/at most one gentle question/iu);
      expect(note).toContain("never about feelings");
    }
  });

  it("ties a scare to what they said earlier, in two lines at most", () => {
    expect(modeNotes.steady).toContain(
      "tied to what they told you earlier where it bears"
    );
    expect(modeNotes.steady).toContain("Two lines at most");
    expect(modeNotes.care).toContain(
      "where it bears, what they told you earlier today"
    );
  });
});
