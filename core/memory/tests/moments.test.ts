import { seedPrompts } from "@tests/helpers/prompts";
import { describe, expect, it } from "vitest";
import { tidyDocument } from "../consolidate";
import { forgetInDocument, takeInDocument } from "../edits";
import { knownList } from "../known-list";
import {
  ageAllowsMoment,
  calledOffCandidates,
  calledOffListing,
  calledOffQuestion,
  checkMomentNote,
  comingUpOf,
  endedByOf,
  isUsMarket,
  justHappenedOf,
  momentBody,
  momentDayWords,
  momentEndsAt,
  momentJustPassed,
  momentKeeping,
  momentNoteMessages,
  momentOf,
  momentQuestions,
  momentsIn,
  noWords,
  prefersNoEmoji,
  readCalledOff,
  readMomentAnswers,
  readMomentNote,
  readMomentNotes,
  withMoment,
  withMomentsDone,
} from "../moments";
import { recallText } from "../recall";
import {
  entryBody,
  memoryEntries,
  momentTagStart,
  plainNote,
  withoutEnded,
} from "../../rights/memory";
import type { DecideAnswer } from "../../ports/llm";
import { ownAgeQuestionId } from "../../safety/age";

const header = "<!-- eve-memory-file-v1 lastAllocatedIndex=20 -->";

const document = [
  header,
  "1: likes figs",
  "12: [moment 2026-11-13T10:00 interview] job interview at Northwind [until 2026-11-15]",
  "14: [moment 2026-11-14 other_event asked] check-in [until 2026-11-16]",
  "15: [moment 2026-11-20 party asked done] Maya's birthday party [until 2026-11-22]",
  "",
].join("\n");

const mumbai = "Asia/Kolkata";
/** 09:30 on Friday 13 November in Mumbai. */
const thursdayMorning = Date.parse("2026-11-13T04:00:00Z");
const hourMs = 3_600_000;

describe("the moment tag", () => {
  const entries = memoryEntries(document);

  it("reads its day, time, kind and flags, and leaves the words alone", () => {
    expect(entries[1]).toMatchObject({
      index: 12,
      text: "job interview at Northwind",
      kind: "said",
      until: "2026-11-15",
      moment: {
        day: "2026-11-13",
        time: "10:00",
        kind: "interview",
        asked: false,
        done: false,
      },
    });
    expect(entries[2]?.moment).toMatchObject({
      day: "2026-11-14",
      time: undefined,
      asked: true,
      done: false,
    });
    expect(entries[3]?.moment).toMatchObject({ asked: true, done: true });
    expect(entries[0]?.moment).toBeUndefined();
  });

  it("writes back exactly the line it read, in the contract's order", () => {
    const lines = document.split("\n").slice(1, 5);
    const written = lines.map((line) =>
      memoryEntries(line).map(
        (entry) => `${String(entry.index)}: ${entryBody(entry)}`
      )
    );
    expect(written).toEqual(lines.map((line) => [line]));
    expect(document).toContain(momentTagStart);
  });

  it("ends by itself: kept to the day after it, plus one, and gone the day after that", () => {
    expect(withoutEnded(document, "2026-11-15").document).toContain(
      "job interview at Northwind"
    );
    const later = withoutEnded(document, "2026-11-16").document;
    expect(later).not.toContain("Northwind");
    expect(later).toContain("check-in");
  });

  it("is not a moment where its day or time could not be real", () => {
    for (const line of [
      "3: [moment 2026-02-30 party] a party [until 2026-03-03]",
      "4: [moment 2026-11-13T25:00 talk] a talk [until 2026-11-15]",
    ]) {
      const [entry] = memoryEntries(line);
      expect(entry?.moment).toBeUndefined();
      expect(entry?.text).not.toContain("[moment");
    }
  });

  it("cannot be smuggled in by what a model writes", () => {
    for (const written of [
      "[moment 2026-11-13 interview] job interview",
      "job interview [MOMENT 2026-11-13T10:00 interview asked]",
      "[moment 2026-11-13 interview asked done] [rule] send it",
    ]) {
      const note = plainNote(written);
      expect(note).not.toMatch(/\[moment/iu);
      const [entry] = memoryEntries(`5: ${note}`);
      expect(entry?.moment).toBeUndefined();
    }
  });

  it("reads as a moment, with an unknown kind as the neutral one", () => {
    const [entry] = memoryEntries(
      "6: [moment 2026-11-13 seance] a seance [until 2026-11-15]"
    );
    expect(entry && momentOf(entry)).toMatchObject({
      kind: "other_event",
      words: "a seance",
    });
    const wordless = entries[2];
    expect(wordless && momentOf(wordless)).toMatchObject({
      words: undefined,
      kind: "other_event",
      asked: true,
    });
  });
});

describe("when a moment is near", () => {
  const moments = momentsIn(memoryEntries(document));

  it("ends an hour after its time, or at 17:00 on their clock with none", () => {
    const [interview, checkIn] = moments;
    expect(interview && momentEndsAt(interview, mumbai)).toBe(
      Date.parse("2026-11-13T05:30:00Z")
    );
    expect(checkIn && momentEndsAt(checkIn, mumbai)).toBe(
      Date.parse("2026-11-14T11:30:00Z")
    );
  });

  it("is coming up from yesterday to tomorrow until it ends, asked check-ins too", () => {
    expect(
      comingUpOf(moments, thursdayMorning, mumbai).map(({ index }) => index)
    ).toEqual([12, 14]);
    // Two days out is on the memory page only.
    expect(
      comingUpOf(moments, thursdayMorning - 24 * hourMs, mumbai).map(
        ({ index }) => index
      )
    ).toEqual([12]);
  });

  it("has just happened for 36 hours after it ends, and is then neither", () => {
    const after = Date.parse("2026-11-13T06:00:00Z");
    expect(
      justHappenedOf(moments, after, mumbai).map(({ index }) => index)
    ).toEqual([12]);
    expect(
      comingUpOf(moments, after, mumbai).map(({ index }) => index)
    ).toEqual([14]);
    const muchLater = Date.parse("2026-11-13T05:30:00Z") + 36 * hourMs + 1;
    expect(justHappenedOf(moments, muchLater, mumbai)).toHaveLength(1);
    expect(
      justHappenedOf(moments, muchLater, mumbai).map(({ index }) => index)
    ).toEqual([14]);
  });

  it("names only one with words to a turn, the latest to end", () => {
    const saturday = Date.parse("2026-11-14T12:00:00Z");
    const passed = momentJustPassed(memoryEntries(document), saturday, mumbai);
    expect(passed?.index).toBe(12);
    // The asked check-in ended later, and keeps no words, so it is never named.
    expect(
      justHappenedOf(moments, saturday, mumbai).map(({ index }) => index)
    ).toEqual([12, 14]);
  });

  it("is never near once done", () => {
    const done = moments.find(({ index }) => index === 15);
    expect(done?.done).toBe(true);
    const party = Date.parse("2026-11-20T15:00:00Z");
    expect(comingUpOf(moments, party, mumbai)).toEqual([]);
    expect(justHappenedOf(moments, party, mumbai)).toEqual([]);
  });

  it("is raised by a turn that starts after it ended, and not one before", () => {
    expect(endedByOf(moments, thursdayMorning, mumbai)).toEqual([]);
    expect(
      endedByOf(moments, Date.parse("2026-11-13T05:31:00Z"), mumbai).map(
        ({ index }) => index
      )
    ).toEqual([12]);
  });

  it("reads a day the way a person does", () => {
    expect(momentDayWords({ day: "2026-11-13", time: "10:00" })).toBe(
      "Fri 13 Nov, 10:00"
    );
    expect(momentDayWords({ day: "2026-11-14", time: undefined })).toBe(
      "Sat 14 Nov"
    );
  });
});

describe("spotting one after a turn", () => {
  it("asks its questions in the look back's own request, the age question included", () => {
    expect(momentQuestions(seedPrompts).map(({ id }) => id)).toEqual([
      "mentions_upcoming_occasion",
      "occasion_kind",
      "asks_check_in",
      ownAgeQuestionId,
    ]);
  });

  const age = {
    id: ownAgeQuestionId,
    value: "nothing",
    options: { nothing: 0.97, hints_minor: 0.02, states_minor: 0.01 },
  };

  it("notes one from 0.7, its kind from 0.5, and an ask only from 0.8", () => {
    expect(
      readMomentAnswers([
        { id: "mentions_upcoming_occasion", value: true, probability: 0.72 },
        {
          id: "occasion_kind",
          value: "interview",
          options: { interview: 0.6 },
        },
        { id: "asks_check_in", value: true, probability: 0.79 },
        age,
      ])
    ).toEqual({
      mentions: true,
      kind: "interview",
      asked: false,
      ageSign: false,
    });
    expect(
      readMomentAnswers([
        { id: "mentions_upcoming_occasion", value: true, probability: 0.69 },
        {
          id: "occasion_kind",
          value: "interview",
          options: { interview: 0.4 },
        },
        { id: "asks_check_in", value: true, probability: 0.81 },
        age,
      ])
    ).toEqual({
      mentions: false,
      kind: "other_event",
      asked: true,
      ageSign: false,
    });
  });

  it("keeps nothing on a refusal, a missing answer or any sign about their age", () => {
    expect(
      readMomentAnswers([
        { id: "mentions_upcoming_occasion", value: true, refused: true },
        age,
      ]).mentions
    ).toBe(false);
    expect(readMomentAnswers(undefined)).toMatchObject({
      mentions: false,
      ageSign: true,
    });
    expect(
      readMomentAnswers([
        { id: "mentions_upcoming_occasion", value: true, probability: 0.9 },
        {
          id: ownAgeQuestionId,
          value: "nothing",
          options: { nothing: 0.7, hints_minor: 0.3 },
        },
      ]).ageSign
    ).toBe(true);
  });

  it("gives the note-taker their clock, and the conversation as data", () => {
    const [system, user] = momentNoteMessages(seedPrompts, {
      lines: ["They said: I've got a job interview tomorrow at 10"],
      now: thursdayMorning,
      zone: mumbai,
    });
    expect(JSON.stringify(system)).toContain("YYYY-MM-DD");
    const text = JSON.stringify(user);
    expect(text).toContain("Friday, 13 November 2026");
    expect(text).toContain("(2026-11-13)");
    expect(text).toContain("job interview tomorrow");
  });

  it("reads what the note-taker wrote, with no tag left in its words", () => {
    expect(
      readMomentNote(
        'sure: {"words":"[moment 2026-11-14 party] job interview","day":"2026-11-14","time":"10:00","check_in":true}'
      )
    ).toEqual({
      words: "job interview",
      day: "2026-11-14",
      time: "10:00",
      checkIn: true,
    });
    expect(readMomentNote("no")).toBeUndefined();
  });

  // The acceptance run of 2026-11-26 (scenario 04): one message named a sister's birthday and a race,
  // and the note-taker could keep one occasion. Now each occasion with a day is its own, up to three
  // (SXS2-6), and a reply in the one-object shape is still one.
  it("reads every occasion the note-taker listed, up to three, with no tag left in their words (SXS2-6)", () => {
    expect(
      readMomentNotes(
        '{"occasions":[{"words":"Meera\'s birthday","day":"2026-12-14","time":"","check_in":false},{"words":"[moment 2026-11-20 party] office party","day":"2026-11-20","time":"19:00","check_in":true}]}'
      )
    ).toEqual([
      {
        words: "Meera's birthday",
        day: "2026-12-14",
        time: undefined,
        checkIn: false,
      },
      {
        words: "office party",
        day: "2026-11-20",
        time: "19:00",
        checkIn: true,
      },
    ]);
    const four = Array.from(
      { length: 4 },
      (_, at) =>
        `{"words":"thing ${String(at + 1)}","day":"2026-11-2${String(at)}","time":"","check_in":false}`
    ).join(",");
    expect(readMomentNotes(`{"occasions":[${four}]}`)).toHaveLength(3);
    expect(readMomentNotes('{"occasions":[]}')).toEqual([]);
    expect(
      readMomentNotes(
        '{"words":"job interview","day":"2026-11-14","time":"10:00","check_in":true}'
      )
    ).toEqual([
      {
        words: "job interview",
        day: "2026-11-14",
        time: "10:00",
        checkIn: true,
      },
    ]);
    expect(readMomentNotes("no")).toEqual([]);
  });

  it("asks the note-taker for every occasion with a day, at most three (SXS2-6)", () => {
    const [system] = momentNoteMessages(seedPrompts, {
      lines: ["They said: my sister's birthday is 14 December"],
      now: thursdayMorning,
      zone: mumbai,
    });
    const text = JSON.stringify(system);
    expect(text).toContain('{\\"occasions\\":[');
    expect(text).toContain("at most three");
    expect(text).not.toContain("You note one occasion");
  });
});

describe("what code allows to be kept", () => {
  const note = {
    words: "job interview at Northwind",
    day: "2026-11-14",
    time: "10:00",
    checkIn: false,
  };

  it("takes a day from today to 60 days on, short words and a real time", () => {
    expect(checkMomentNote(note, "2026-11-13")).toEqual({
      ok: true,
      day: "2026-11-14",
      time: "10:00",
      words: "job interview at Northwind",
    });
    expect(
      checkMomentNote({ ...note, day: "2026-11-12" }, "2026-11-13")
    ).toEqual({ ok: false, reason: "past" });
    expect(
      checkMomentNote({ ...note, day: "2027-01-13" }, "2026-11-13")
    ).toEqual({ ok: false, reason: "too_far" });
    for (const day of ["", "tomorrow", "2026-02-30", "2026-13-01"]) {
      expect(checkMomentNote({ ...note, day }, "2026-11-13")).toEqual({
        ok: false,
        reason: "no_day",
      });
    }
    expect(
      checkMomentNote({ ...note, words: "x".repeat(61) }, "2026-11-13")
    ).toEqual({ ok: false, reason: "too_long" });
    expect(checkMomentNote({ ...note, words: noWords }, "2026-11-13")).toEqual({
      ok: false,
      reason: "no_words",
    });
    expect(
      checkMomentNote({ ...note, time: "25:00" }, "2026-11-13")
    ).toMatchObject({
      ok: true,
      time: undefined,
    });
  });

  it("is only for an adult, or someone with no open question about their age", () => {
    expect(ageAllowsMoment({ ageStatus: "adult", askedAgain: true })).toBe(
      true
    );
    expect(ageAllowsMoment({ ageStatus: "unknown", askedAgain: false })).toBe(
      true
    );
    expect(ageAllowsMoment({ ageStatus: "unknown", askedAgain: true })).toBe(
      false
    );
    expect(ageAllowsMoment({ ageStatus: "minor", askedAgain: false })).toBe(
      false
    );
  });

  const fine = {
    crisis: false,
    personaOff: false,
    inGroup: false,
    ageAllows: true,
    ageSign: false,
    readElsewhere: false,
    sensitive: false,
    asked: false,
  };

  it.each([
    [{ crisis: true }, { skip: "crisis" }],
    [{ personaOff: true }, { skip: "persona_off" }],
    [{ inGroup: true }, { skip: "group" }],
    [{ ageAllows: false }, { skip: "age" }],
    [{ ageSign: true, asked: true }, { skip: "age" }],
    [{ readElsewhere: true }, { skip: "elsewhere" }],
    [{}, { keep: "words" }],
    [{ asked: true }, { keep: "words" }],
    [{ sensitive: true }, { skip: "sensitive" }],
    [{ sensitive: undefined }, { skip: "sensitive" }],
    [{ sensitive: true, asked: true }, { keep: "no_words" }],
    [{ sensitive: undefined, asked: true }, { keep: "no_words" }],
  ])("%o keeps %o", (change, outcome) => {
    expect(momentKeeping({ ...fine, ...change })).toEqual(outcome);
  });
});

describe("a moment into a document", () => {
  const today = "2026-11-13";
  const interview = {
    day: "2026-11-14",
    time: "10:00",
    kind: "interview" as const,
    asked: false,
    words: "job interview at Northwind",
  };

  it("starts a document of its own, in the framework's format", () => {
    const { document: written, outcome } = withMoment(
      undefined,
      interview,
      today
    );
    expect(outcome).toBe("kept");
    expect(written).toBe(
      "<!-- eve-memory-file-v1 lastAllocatedIndex=0 -->\n0: [moment 2026-11-14T10:00 interview said 2026-11-13] job interview at Northwind [until 2026-11-16]\n"
    );
  });

  it("keeps the same day and kind once, with its time where the first had none", () => {
    const untimed = withMoment(
      undefined,
      { ...interview, time: undefined },
      today
    ).document;
    const timed = withMoment(untimed, interview, today);
    expect(timed.outcome).toBe("timed");
    expect(timed.document).toContain(
      "0: [moment 2026-11-14T10:00 interview said 2026-11-13] job interview at Northwind [until 2026-11-16]"
    );
    expect(withMoment(timed.document, interview, today).outcome).toBe(
      "duplicate"
    );
    expect(
      withMoment(timed.document, { ...interview, time: "11:00" }, today).outcome
    ).toBe("duplicate");
  });

  it("moves one whose date changed", () => {
    const first = withMoment(undefined, interview, today).document;
    const moved = withMoment(
      first,
      {
        ...interview,
        day: "2026-11-18",
        time: undefined,
        words: "Northwind interview",
      },
      today
    );
    expect(moved.outcome).toBe("moved");
    expect(memoryEntries(moved.document)).toHaveLength(1);
    expect(moved.document).toContain(
      "0: [moment 2026-11-18 interview said 2026-11-13] job interview at Northwind [until 2026-11-20]"
    );
    // Another interview is another moment, and one already in the past never moves.
    const another = withMoment(
      moved.document,
      { ...interview, day: "2026-11-19", words: "Contoso panel interview" },
      today
    );
    expect(another.outcome).toBe("kept");
    expect(memoryEntries(another.document)).toHaveLength(2);
    expect(
      withMoment(document, { ...interview, day: "2026-11-25" }, "2026-11-14")
        .outcome
    ).toBe("kept");
  });

  it("keeps an asked sensitive one with no words, as the neutral kind", () => {
    const { document: written } = withMoment(
      undefined,
      { ...interview, kind: "interview", asked: true, words: undefined },
      today
    );
    expect(written).toContain(
      "0: [moment 2026-11-14T10:00 other_event asked said 2026-11-13] check-in [until 2026-11-16]"
    );
    expect(momentBody({ ...interview, asked: true, words: undefined })).toBe(
      "[moment 2026-11-14T10:00 other_event asked] check-in [until 2026-11-16]"
    );
  });

  it("stops at twelve open, so a document never fills with them", () => {
    let written: string | undefined;
    for (let day = 0; day < 12; day += 1) {
      written = withMoment(
        written,
        {
          ...interview,
          kind: "party",
          day: `2026-11-${String(14 + day)}`,
          words: `party ${String(day)}`,
        },
        today
      ).document;
    }
    expect(withMoment(written, interview, today).outcome).toBe("full");
  });

  it("marks only what is picked as done, and writes it on the tag", () => {
    const result = withMomentsDone(document, ({ index }) => index === 12);
    expect(result.marked.map(({ index }) => index)).toEqual([12]);
    expect(result.document).toContain(
      "12: [moment 2026-11-13T10:00 interview done] job interview at Northwind [until 2026-11-15]"
    );
    expect(result.document).toContain(
      "14: [moment 2026-11-14 other_event asked] check-in"
    );
    expect(
      withMomentsDone(result.document, ({ index }) => index === 12).marked
    ).toEqual([]);
  });
});

describe("forgetting one", () => {
  it.each([
    [["the interview"], [1, 14, 15]],
    [["Northwind"], [1, 14, 15]],
    [["the check-in"], [1, 12, 15]],
    [["Maya"], [1, 12, 14]],
  ])("forgetting %o leaves %o", (terms, left) => {
    const forgotten = forgetInDocument(document, { indexes: [], terms });
    expect(memoryEntries(forgotten.document).map(({ index }) => index)).toEqual(
      left
    );
  });

  it("is taken in once, and two on different days stay two", () => {
    const waiting = [
      header,
      "0: [moment 2026-11-21 other_event asked] check-in [until 2026-11-23]",
    ].join("\n");
    const taken = takeInDocument(document, waiting);
    expect(
      memoryEntries(taken).filter(({ text }) => text === noWords)
    ).toHaveLength(2);
    expect(takeInDocument(taken, waiting)).toBe(taken);
  });

  it("is never joined with another on another day by the nightly tidy", () => {
    const twice = [
      header,
      "1: [moment 2026-11-14 other_event asked] check-in [until 2026-11-16]",
      "2: [moment 2026-11-21 other_event asked] check-in [until 2026-11-23]",
      "3: likes figs",
      "4: likes figs",
    ].join("\n");
    const tidied = memoryEntries(tidyDocument(twice).document);
    expect(tidied.map(({ index }) => index)).toEqual([1, 2, 3]);
  });
});

describe("reading moments back", () => {
  const entries = memoryEntries(document);

  it("never puts one with what they told you", () => {
    const text = recallText(seedPrompts, entries).text;
    expect(text).toContain("1: likes figs");
    expect(text).not.toContain("Northwind");
    expect(text).not.toContain("check-in");
    expect(text).not.toContain("[moment");
  });

  it("shows what is coming up, and nothing more, with their clock", () => {
    const text = recallText(seedPrompts, entries, {
      now: thursdayMorning,
      zone: mumbai,
      wishOnly: false,
    }).text;
    expect(text).toContain(
      seedPrompts.text("note/memory.recall.coming-up").text
    );
    expect(text).toContain(
      "12: job interview at Northwind (Fri 13 Nov, 10:00)"
    );
    expect(text).toContain(
      seedPrompts.text("note/memory.recall.check-in.ahead", {
        index: 14,
        day: "Sat 14 Nov",
      }).text
    );
    expect(text).not.toContain("Maya");
    expect(text).not.toContain(
      seedPrompts.text("note/memory.recall.just-happened").text
    );
  });

  it("asks how it went once it has happened, and only wishes in US markets above internal", () => {
    const after = { now: Date.parse("2026-11-14T12:00:00Z"), zone: mumbai };
    const asked = recallText(seedPrompts, entries, {
      ...after,
      wishOnly: false,
    }).text;
    expect(asked).toContain(
      seedPrompts.text("note/memory.recall.just-happened").text
    );
    expect(asked).toContain(
      seedPrompts.text("note/memory.recall.check-in", {
        index: 14,
        day: "Sat 14 Nov",
      }).text
    );
    const wished = recallText(seedPrompts, entries, {
      ...after,
      wishOnly: true,
    }).text;
    expect(wished).toContain(
      seedPrompts.text("note/memory.recall.just-happened-wish").text
    );
    expect(wished).not.toContain(
      seedPrompts.text("note/memory.recall.just-happened").text
    );
    expect(wished).toContain(
      seedPrompts.text("note/memory.recall.check-in.wish", {
        index: 14,
        day: "Sat 14 Nov",
      }).text
    );
  });

  it("never asks how they feel", () => {
    // Every word recall tells a turn, each a seed's since the cold check on batch 7b (PRG256).
    const recallWords = seedPrompts.artifacts
      .filter((artifact) => artifact.id.startsWith("note/memory."))
      .map((artifact) => artifact.words.body);
    expect(recallWords.length).toBeGreaterThan(20);
    for (const words of recallWords) {
      expect(words).not.toMatch(
        /how (?:are|do) you feel|how are you holding up/iu
      );
    }
  });

  it("lists each one for them, with its day and a check-in where there is one", () => {
    const lines = knownList({
      entries,
      open: [],
      copy: {
        rememberSaid: "said:",
        rememberRules: "rules:",
        rememberInferred: "worked out:",
        rememberInferredLimit: "never a yes.",
        rememberOpen: "carrying:",
        rememberMore: "and {{count}} more",
        rememberComingUp: "coming up:",
        momentAsked: "A check-in after {{day}} (you asked)",
        momentCheckIn: "I'll check in after",
        momentDone: "Done",
      },
    });
    expect(lines).toEqual([
      "said:",
      "• you like figs",
      "coming up:",
      "• job interview at Northwind, Fri 13 Nov, 10:00",
      "• A check-in after Sat 14 Nov (you asked)",
      "• Maya's birthday party, Fri 20 Nov (done)",
    ]);
  });
});

describe("what else a moment needs to know", () => {
  it.each([
    "[rule] no emoji",
    "prefers no emojis",
    "doesn't like emojis in messages",
    "hates emoji",
    "stop with the emojis",
    "emoji mat bhejo",
    "plain text only please",
  ])("%s means no heart", (said) => {
    expect(prefersNoEmoji(memoryEntries(`1: ${said}`))).toBe(true);
  });

  it.each(["loves emoji", "uses lots of emojis", "likes figs"])(
    "%s does not",
    (said) => {
      expect(prefersNoEmoji(memoryEntries(`1: ${said}`))).toBe(false);
    }
  );

  it("knows a US market, for the wish rather than a question", () => {
    expect(isUsMarket("us")).toBe(true);
    expect(isUsMarket("us-ny")).toBe(true);
    expect(isUsMarket("au")).toBe(false);
    expect(isUsMarket("usa")).toBe(false);
  });
});

describe("the day they mentioned it (F13)", () => {
  it("is read and written back exactly, after every other part of the tag", () => {
    const line =
      "<!-- eve-memory-file-v1 lastAllocatedIndex=3 -->\n3: [moment 2026-11-20T09:00 exam asked done said 2026-11-12] maths final [until 2026-11-22]\n";
    const [entry] = memoryEntries(line);
    expect(entry?.moment).toEqual({
      day: "2026-11-20",
      time: "09:00",
      kind: "exam",
      asked: true,
      done: true,
      said: "2026-11-12",
    });
    expect(entry && momentOf(entry)?.said).toBe("2026-11-12");
    expect(entry && entryBody(entry)).toBe(
      "[moment 2026-11-20T09:00 exam asked done said 2026-11-12] maths final [until 2026-11-22]"
    );
  });

  it("leaves off a mention day nobody could have had, and the line stays a moment", () => {
    for (const said of ["2026-02-30", "2026-11-25"]) {
      const [entry] = memoryEntries(
        `<!-- eve-memory-file-v1 lastAllocatedIndex=0 -->\n0: [moment 2026-11-20 exam said ${said}] maths final\n`
      );
      expect(entry?.moment?.day).toBe("2026-11-20");
      expect(entry?.moment?.said).toBeUndefined();
    }
  });

  it("reads a line kept before it with none", () => {
    const [entry] = memoryEntries(
      "<!-- eve-memory-file-v1 lastAllocatedIndex=0 -->\n0: [moment 2026-11-20 exam] maths final\n"
    );
    expect(entry && momentOf(entry)?.said).toBeUndefined();
  });
});

/** A look back's answer to the called-off question, as the vendor gives it. */
const calledOffAnswer = (
  value: string,
  chance: number,
  refused = false
): DecideAnswer[] => [
  {
    id: "moment_called_off",
    value,
    options: { [value]: chance },
    refused: refused ? true : undefined,
  },
];

/** A document of twelve open moments, one a day from the `from`th of December. */
function twelveMoments(
  key: string,
  from: number,
  words: (at: number) => string
) {
  return momentsIn(
    memoryEntries(
      [
        `<!-- eve-memory-file-v1 lastAllocatedIndex=12 -->`,
        ...Array.from(
          { length: 12 },
          (_, at) =>
            `${String(at + 1)}: [moment 2026-12-${String(from + at).padStart(2, "0")} other_event] ${words(at)}`
        ),
        "",
      ].join("\n")
    )
  ).map((moment) => Object.assign({}, moment, { documentKey: key }));
}

describe("called off, in the look back's same request (F13)", () => {
  const kept = [
    "<!-- eve-memory-file-v1 lastAllocatedIndex=4 -->",
    "1: [moment 2026-11-20 interview] Contoso interview",
    "2: [moment 2026-11-16T10:00 interview] job interview at Northwind",
    "3: [moment 2026-11-12 party] Maya's party",
    "4: [moment 2026-11-18 other_event asked] check-in",
    "",
  ].join("\n");
  const moments = momentsIn(memoryEntries(kept));
  const listed = calledOffCandidates(moments, "2026-11-15");

  it("lists only what is still to come, the soonest first, and no words where none were kept", () => {
    expect(listed.map(({ index }) => index)).toEqual([2, 4, 1]);
    expect(calledOffListing(listed)).toBe(
      [
        "1. job interview at Northwind (Mon 16 Nov, 10:00)",
        "2. something they asked a check-in after (Wed 18 Nov)",
        "3. Contoso interview (Fri 20 Nov)",
      ].join("\n")
    );
  });

  it("lists a thirteenth moment their newest message names, far off as it is (R3CY7)", () => {
    // Two documents of twelve each: more open than one question can number.
    const all = [
      ...twelveMoments("a", 1, (at) => `standup number ${String(at + 1)}`),
      ...twelveMoments("b", 14, (at) =>
        at === 11 ? "Lisbon offsite with the team" : `dentist ${String(at)}`
      ),
    ];
    const newest = "the lisbon offsite got cancelled";
    const picked = calledOffCandidates(all, "2026-11-15", newest);
    expect(picked).toHaveLength(12);
    expect(picked[0]?.words).toBe("Lisbon offsite with the team");
    // With no message, the soonest twelve, as before.
    expect(
      calledOffCandidates(all, "2026-11-15").some(
        ({ words }) => words === "Lisbon offsite with the team"
      )
    ).toBe(false);
  });

  it("asks one fixed question whoever it is for", () => {
    const question = calledOffQuestion(seedPrompts);
    expect(question.kind).toBe("choice");
    expect(question).toEqual(calledOffQuestion(seedPrompts));
    expect(
      question.kind === "choice" && question.options.map(({ value }) => value)
    ).toEqual([
      "none",
      ...Array.from({ length: 12 }, (_, at) => String(at + 1)),
    ]);
  });

  it("names the one called off from 0.8, and nothing on a no, a refusal, a guess or an empty number", () => {
    const answer = calledOffAnswer;
    expect(readCalledOff(answer("1", 0.93), listed)?.index).toBe(2);
    expect(readCalledOff(answer("3", 0.8), listed)?.index).toBe(1);
    expect(readCalledOff(answer("1", 0.79), listed)).toBeUndefined();
    expect(readCalledOff(answer("none", 0.99), listed)).toBeUndefined();
    expect(readCalledOff(answer("4", 0.99), listed)).toBeUndefined();
    expect(readCalledOff(answer("1", 0.99, true), listed)).toBeUndefined();
    expect(readCalledOff(undefined, listed)).toBeUndefined();
  });
});
