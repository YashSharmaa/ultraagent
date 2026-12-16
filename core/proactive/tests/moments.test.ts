/**
 * One line after something that mattered (EQ40 to EQ49), pure: where a moment comes from, who may
 * get a line, when, how often, what the quick request decides, and the words, on a fake clock in
 * Mumbai, New York and Sydney. Made-up people and calendars only.
 */
import { seedPrompts } from "@tests/helpers/prompts";
import { describe, expect, it } from "vitest";
import { occasionKinds } from "../../memory/moments";
import type { Moment } from "../../memory/moments";
import type { CalendarEvent } from "../../ports/calendar";
import type { DecideAnswer } from "../../ports/llm";
import { languageKeyOf } from "../../turn/language";
import { helpCopySchema } from "../help";
import {
  askedVerdict,
  findCalendarMoments,
  findChatMoments,
  followUpBlocked,
  followUpClocks,
  followUpHeart,
  followUpKey,
  followUpOfferFor,
  followUpPaced,
  followUpQuestionIds,
  followUpQuestions,
  followUpState,
  followUpText,
  followUpTiming,
  occasionPhrase,
  unaskedVerdict,
  variantOfKey,
} from "../moments";
import type { FollowUpCandidate } from "../moments";
import { sensitiveKinds } from "../sensitive";
import { readsAsPromotion } from "../words";

const copy = helpCopySchema.parse({});
const plane = { copy: { help: copy } } as const;
const at = (iso: string) => Date.parse(iso);
const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;
/** Quiet hours where none is set for a market, and the TCPA's in the US and Canada. */
const quiet = { start: "22:00", end: "08:00" } as const;
const usQuiet = { start: "21:00", end: "08:00" } as const;

function timing(input: {
  readonly endsAt: number;
  readonly now: number;
  readonly own: string;
  readonly quietIn?: readonly string[];
  readonly quietHours?: { readonly start: string; readonly end: string };
  readonly eveningTrial?: boolean;
}) {
  return followUpTiming({
    endsAt: input.endsAt,
    now: input.now,
    own: input.own,
    quietIn: input.quietIn ?? [input.own],
    quietHours: input.quietHours ?? quiet,
    eveningTrial: input.eveningTrial ?? false,
  });
}

describe("when a line goes (section 3.3)", () => {
  // Dhruv's launch: ends 21:30 in Mumbai on Friday 20 November.
  const launchEnds = at("2026-11-20T16:00:00Z");
  const mumbai = "Asia/Kolkata";

  it("never before 90 minutes after the end", () => {
    expect(
      timing({
        endsAt: at("2026-11-20T13:30:00Z"),
        now: at("2026-11-20T14:55:00Z"),
        own: mumbai,
      })
    ).toEqual({ action: "wait", until: at("2026-11-20T15:00:00Z") });
  });

  it("goes the same evening until the cutoff, 30 minutes before quiet hours", () => {
    // Ended 19:00 in Mumbai: from 20:30 until 21:30.
    expect(
      timing({
        endsAt: at("2026-11-20T13:30:00Z"),
        now: at("2026-11-20T15:00:00Z"),
        own: mumbai,
      })
    ).toMatchObject({
      action: "send",
      slot: "same_day",
      eveningUntil: undefined,
      closesAt: at("2026-11-20T16:00:00Z"),
    });
  });

  it("past the cutoff waits for the next morning, an hour after quiet hours end, as last night's", () => {
    expect(
      timing({
        endsAt: launchEnds,
        now: at("2026-11-20T17:30:00Z"),
        own: mumbai,
      })
    ).toEqual({ action: "wait", until: at("2026-11-21T03:30:00Z") });
    expect(
      timing({
        endsAt: launchEnds,
        now: at("2026-11-21T03:35:00Z"),
        own: mumbai,
      })
    ).toMatchObject({
      action: "send",
      slot: "next_morning",
      lastNight: true,
      closesAt: at("2026-11-21T06:30:00Z"),
    });
  });

  it("is dropped as stale from noon the next day", () => {
    expect(
      timing({
        endsAt: launchEnds,
        now: at("2026-11-21T06:30:00Z"),
        own: mumbai,
      })
    ).toEqual({ action: "stale" });
  });

  it("with the founders' evening trial, goes until 23:30 for one that ended within three hours", () => {
    expect(
      timing({
        endsAt: launchEnds,
        now: at("2026-11-20T17:30:00Z"),
        own: mumbai,
        eveningTrial: true,
      })
    ).toMatchObject({
      action: "send",
      slot: "same_day",
      eveningUntil: at("2026-11-20T18:00:00Z"),
    });
    // 23:35: the trial is over, and the morning is next.
    expect(
      timing({
        endsAt: launchEnds,
        now: at("2026-11-20T18:05:00Z"),
        own: mumbai,
        eveningTrial: true,
      })
    ).toEqual({ action: "wait", until: at("2026-11-21T03:30:00Z") });
  });

  it("the trial is only for one that ended within three hours", () => {
    // Ended 18:00, so the trial's three hours ran out at 21:00, before the cutoff anyway.
    expect(
      timing({
        endsAt: at("2026-11-20T12:30:00Z"),
        now: at("2026-11-20T16:35:00Z"),
        own: mumbai,
        eveningTrial: true,
      })
    ).toEqual({ action: "wait", until: at("2026-11-21T03:30:00Z") });
  });

  it("in New York keeps the US cutoff of 20:30", () => {
    const ends = at("2026-11-19T23:00:00Z"); // 18:00 EST.
    const ny = "America/New_York";
    expect(
      timing({
        endsAt: ends,
        now: at("2026-11-20T00:30:00Z"),
        own: ny,
        quietHours: usQuiet,
      })
    ).toMatchObject({
      action: "send",
      slot: "same_day",
      closesAt: at("2026-11-20T01:30:00Z"),
    });
    expect(
      timing({
        endsAt: ends,
        now: at("2026-11-20T01:45:00Z"),
        own: ny,
        quietHours: usQuiet,
      })
    ).toEqual({ action: "wait", until: at("2026-11-20T14:00:00Z") });
  });

  it("the next morning after a daytime one is yesterday's, not last night's", () => {
    expect(
      timing({
        endsAt: at("2026-11-19T15:00:00Z"), // 10:00 EST.
        now: at("2026-11-20T14:30:00Z"),
        own: "America/New_York",
        quietHours: usQuiet,
      })
    ).toMatchObject({ action: "send", slot: "next_morning", lastNight: false });
  });

  it("in Sydney, an interview told in chat that ends at 11:00 gets its line from 12:30", () => {
    const ends = at("2026-11-25T00:00:00Z");
    expect(
      timing({
        endsAt: ends,
        now: at("2026-11-25T01:25:00Z"),
        own: "Australia/Sydney",
      })
    ).toEqual({ action: "wait", until: at("2026-11-25T01:30:00Z") });
    expect(
      timing({
        endsAt: ends,
        now: at("2026-11-25T01:30:00Z"),
        own: "Australia/Sydney",
      })
    ).toMatchObject({ action: "send", slot: "same_day" });
  });

  it("one that ends after midnight belongs to the night before", () => {
    expect(
      timing({
        endsAt: at("2026-11-20T19:00:00Z"), // 00:30 in Mumbai on the 21st.
        now: at("2026-11-21T03:30:00Z"),
        own: mumbai,
      })
    ).toMatchObject({ action: "send", slot: "next_morning", lastNight: true });
  });
});

describe("a zone we know (S14)", () => {
  it("someone in Sydney with Perth assumed keeps quiet hours across the country", () => {
    const clocks = followUpClocks({
      zone: "Australia/Perth",
      basis: "assumed",
      country: "AU",
      eventZone: undefined,
      asked: false,
    });
    expect(clocks?.own).toBe("Australia/Perth");
    expect(clocks?.quietIn).toContain("Australia/Sydney");
    const ends = at("2026-11-25T03:00:00Z"); // 14:00 in Sydney, 11:00 in Perth.
    const read = (now: number) =>
      followUpTiming({
        endsAt: ends,
        now,
        own: clocks?.own ?? "",
        quietIn: clocks?.quietIn ?? [],
        quietHours: quiet,
        eveningTrial: false,
      });
    // 19:30 in Perth is 22:30 in Sydney: quiet there, so the morning.
    expect(read(at("2026-11-25T11:30:00Z"))).toEqual({
      action: "wait",
      until: at("2026-11-26T01:00:00Z"),
    });
    expect(read(at("2026-11-25T10:55:00Z"))).toMatchObject({
      action: "send",
      slot: "same_day",
    });
  });

  it("an event in another zone keeps quiet hours in both: Los Angeles and New York", () => {
    const clocks = followUpClocks({
      zone: "America/Los_Angeles",
      basis: "stated",
      country: "US",
      eventZone: "America/New_York",
      asked: false,
    });
    expect(clocks).toEqual({
      own: "America/Los_Angeles",
      quietIn: ["America/Los_Angeles", "America/New_York"],
    });
    const read = (now: number) =>
      followUpTiming({
        endsAt: at("2026-11-20T00:00:00Z"), // 19:00 in New York, 16:00 in Los Angeles.
        now,
        own: "America/Los_Angeles",
        quietIn: clocks?.quietIn ?? [],
        quietHours: usQuiet,
        eveningTrial: false,
      });
    expect(read(at("2026-11-20T01:30:00Z"))).toMatchObject({
      action: "send",
      slot: "same_day",
      closesAt: at("2026-11-20T02:00:00Z"),
    });
    expect(read(at("2026-11-20T02:10:00Z"))).toEqual({
      action: "wait",
      until: at("2026-11-20T17:00:00Z"),
    });
  });

  it("an unknown zone with no country gets nothing unasked, and an asked one keeps UTC as a reminder does", () => {
    const unknown = {
      zone: undefined,
      basis: "unknown" as const,
      country: undefined,
      eventZone: undefined,
    };
    expect(followUpClocks({ ...unknown, asked: false })).toBeUndefined();
    expect(followUpClocks({ ...unknown, asked: true })).toEqual({
      own: "UTC",
      quietIn: ["UTC"],
    });
    expect(
      followUpBlocked({
        asked: false,
        group: false,
        unverified: false,
        ageStatus: "adult",
        ageAskedAgain: false,
        clockKnown: false,
        warmthHeld: false,
      })
    ).toBe("zone");
  });
});

describe("who may get one (section 3.2)", () => {
  const person = {
    asked: false,
    group: false,
    unverified: false,
    ageStatus: "adult" as const,
    ageAskedAgain: false,
    clockKnown: true,
    warmthHeld: false,
  };

  it("an adult with a zone gets one", () => {
    expect(followUpBlocked(person)).toBeUndefined();
  });

  it("never in a room, and never to a New York user kept unverified, asked or not", () => {
    expect(followUpBlocked({ ...person, group: true })).toBe("group");
    expect(followUpBlocked({ ...person, unverified: true })).toBe("unverified");
    expect(followUpBlocked({ ...person, unverified: true, asked: true })).toBe(
      "unverified"
    );
  });

  it("nothing unasked to an open age question or a minor (S11)", () => {
    expect(
      followUpBlocked({ ...person, ageStatus: "unknown", ageAskedAgain: true })
    ).toBe("age");
    expect(followUpBlocked({ ...person, ageStatus: "minor" })).toBe("age");
  });

  it("nothing unasked to someone of unknown age, who still gets a check-in they asked for (KC4, F37)", () => {
    // "Adults only." is the promise: unknown age is not known to be an adult.
    expect(followUpBlocked({ ...person, ageStatus: "unknown" })).toBe("age");
    expect(
      followUpBlocked({ ...person, ageStatus: "unknown", asked: true })
    ).toBeUndefined();
    expect(followUpBlocked(person)).toBeUndefined();
  });

  it("nothing unasked during a warmth hold, and a check-in they asked for follows its own table", () => {
    expect(followUpBlocked({ ...person, warmthHeld: true })).toBe(
      "warmth_hold"
    );
    expect(
      followUpBlocked({ ...person, warmthHeld: true, asked: true })
    ).toBeUndefined();
  });
});

describe("pacing (section 3.5)", () => {
  const now = at("2026-11-20T12:00:00Z");

  it("only to someone who wrote in the last 14 days", () => {
    expect(
      followUpPaced({
        now,
        lastWroteAt: now - 15 * day,
        lastFollowUpAt: undefined,
        sentThisWeek: 0,
      })
    ).toBe(true);
    expect(
      followUpPaced({
        now,
        lastWroteAt: now - 13 * day,
        lastFollowUpAt: undefined,
        sentThisWeek: 0,
      })
    ).toBe(false);
    expect(
      followUpPaced({
        now,
        lastWroteAt: undefined,
        lastFollowUpAt: undefined,
        sentThisWeek: 0,
      })
    ).toBe(true);
  });

  it("never chases: only once they have written since the last one", () => {
    expect(
      followUpPaced({
        now,
        lastWroteAt: now - 2 * day,
        lastFollowUpAt: now - day,
        sentThisWeek: 1,
      })
    ).toBe(true);
    expect(
      followUpPaced({
        now,
        lastWroteAt: now - hour,
        lastFollowUpAt: now - day,
        sentThisWeek: 1,
      })
    ).toBe(false);
  });

  it("three a week at most", () => {
    expect(
      followUpPaced({
        now,
        lastWroteAt: now - hour,
        lastFollowUpAt: now - day,
        sentThisWeek: 3,
      })
    ).toBe(true);
  });

  // E12's guardrail: a row lowers a market's weekly limit, and nothing raises it past three (EQ72).
  it("holds to a market's lower weekly limit, and never to one above three", () => {
    const wrote = { now, lastWroteAt: now - hour, lastFollowUpAt: now - day };
    expect(followUpPaced({ ...wrote, sentThisWeek: 1, perWeek: 1 })).toBe(true);
    expect(followUpPaced({ ...wrote, sentThisWeek: 0, perWeek: 1 })).toBe(
      false
    );
    expect(followUpPaced({ ...wrote, sentThisWeek: 0, perWeek: 0 })).toBe(true);
    expect(followUpPaced({ ...wrote, sentThisWeek: 3, perWeek: 9 })).toBe(true);
  });
});

function event(
  change: Partial<CalendarEvent> & { readonly id: string }
): CalendarEvent {
  return {
    summary: "Launch event",
    start: "2026-11-20T19:00:00+05:30",
    end: "2026-11-20T21:30:00+05:30",
    location: undefined,
    description: undefined,
    attendees: ["me@acme.example", "guest@else.example"],
    organizer: "me@acme.example",
    status: "confirmed",
    selfResponse: "accepted",
    organizerIsSelf: true,
    recurring: false,
    kind: "event",
    isPrivate: false,
    ...change,
  };
}

describe("which calendar events can be an occasion (section 3.2)", () => {
  const now = at("2026-11-20T18:00:00Z");

  it("finds a one-off event they took part in, with no title in its key", () => {
    const [found, ...more] = findCalendarMoments({
      events: [event({ id: "launch" })],
      now,
    });
    expect(more).toEqual([]);
    expect(found).toMatchObject({
      source: "calendar",
      endsAt: at("2026-11-20T16:00:00Z"),
      asked: false,
      otherPeople: 1,
      outsidePeople: 1,
      healthPattern: false,
    });
    expect(found?.key).toMatch(/^moment:[0-9a-z]+$/u);
    expect(found?.key).not.toContain("Launch");
  });

  it.each([
    ["marked private", { isPrivate: true }],
    ["one of a series", { recurring: true }],
    ["declined", { selfResponse: "declined" as const }],
    ["left unanswered", { selfResponse: "unanswered" as const }],
    ["a focus block", { kind: "focus" as const }],
    ["an out-of-office", { kind: "out_of_office" as const }],
    ["a working location", { kind: "working_location" as const }],
    ["made from a booking in their mail", { kind: "from_mail" as const }],
    ["a birthday", { kind: "birthday" as const }],
    ["all day", { start: "2026-11-20", end: "2026-11-21" }],
    [
      "under 20 minutes",
      { start: "2026-11-20T21:15:00+05:30", end: "2026-11-20T21:30:00+05:30" },
    ],
    ["cancelled", { status: "cancelled" }],
    [
      "still running",
      { start: "2026-11-20T22:00:00+05:30", end: "2026-11-21T00:30:00+05:30" },
    ],
    [
      "over 20 hours ago",
      { start: "2026-11-19T19:00:00+05:30", end: "2026-11-19T21:30:00+05:30" },
    ],
    [
      "someone else's calendar that says nothing of them",
      { selfResponse: undefined, organizerIsSelf: false },
    ],
  ])("leaves out one %s", (_why, change) => {
    expect(
      findCalendarMoments({ events: [event({ id: "x", ...change })], now })
    ).toEqual([]);
  });

  it("notes a title that reads as health, which withholds the line unasked", () => {
    const [found] = findCalendarMoments({
      events: [event({ id: "op", summary: "Surgery consult" })],
      now,
    });
    expect(found?.healthPattern).toBe(true);
    expect(found && unaskedVerdict(found, clearAnswers())).toEqual({
      withheld: "sensitive",
    });
  });
});

function moment(change: Partial<Moment> = {}): Moment {
  return {
    index: 4,
    day: "2026-11-25",
    time: "10:00",
    kind: "interview",
    asked: false,
    done: false,
    words: "job interview at Northwind",
    until: "2026-11-27",
    ...change,
  };
}

describe("moments told in chat (section 3.1)", () => {
  const zone = "Australia/Sydney";

  it("finds one that has ended and is not done, keyed by the caller", () => {
    const [found] = findChatMoments({
      moments: [moment()],
      now: at("2026-11-25T02:00:00Z"),
      zone,
      keyOf: () => "moment:abc",
    });
    expect(found).toMatchObject({
      source: "chat",
      key: "moment:abc",
      endsAt: at("2026-11-25T00:00:00Z"),
      kind: "interview",
      index: 4,
    });
  });

  it("leaves out one done, one still to come, and one long gone", () => {
    const find = (change: Partial<Moment>, now: number) =>
      findChatMoments({
        moments: [moment(change)],
        now,
        zone,
        keyOf: () => "k",
      });
    expect(find({ done: true }, at("2026-11-25T02:00:00Z"))).toEqual([]);
    expect(find({}, at("2026-11-24T23:00:00Z"))).toEqual([]);
    expect(find({}, at("2026-11-27T00:00:00Z"))).toEqual([]);
  });

  it("keeps a check-in they asked for with no words as one that is sensitive by construction", () => {
    const [found] = findChatMoments({
      moments: [moment({ asked: true, words: undefined, kind: "other_event" })],
      now: at("2026-11-25T02:00:00Z"),
      zone,
      keyOf: () => "k",
    });
    expect(found).toMatchObject({ asked: true, occasion: undefined });
  });
});

function candidate(change: Partial<FollowUpCandidate> = {}): FollowUpCandidate {
  return {
    source: "calendar",
    key: "moment:abc",
    endsAt: at("2026-11-20T16:00:00Z"),
    kind: undefined,
    asked: false,
    occasion: "Launch event",
    otherPeople: 3,
    outsidePeople: 1,
    eventZone: undefined,
    index: undefined,
    healthPattern: false,
    ...change,
  };
}

function clearAnswers(
  change: Readonly<Record<string, number>> = {}
): readonly DecideAnswer[] {
  const chances = {
    [followUpQuestionIds.friend]: 0.9,
    [followUpQuestionIds.told]: 0.05,
    [followUpQuestionIds.hardNews]: 0.05,
    ...Object.fromEntries(sensitiveKinds.map((kind) => [kind, 0.02])),
    ...change,
  };
  return [
    ...Object.entries(chances).map(([id, probability]) => ({
      id,
      value: probability >= 0.5,
      probability,
    })),
    {
      id: followUpQuestionIds.kind,
      value: "launch",
      options: { launch: 0.8, party: 0.1 },
    },
  ];
}

describe("the line nobody asked for (section 3.2's first table)", () => {
  it("goes when every question is clear, named by the request's kind", () => {
    expect(unaskedVerdict(candidate(), clearAnswers())).toEqual({
      line: "warm",
      kind: "launch",
    });
  });

  it.each(sensitiveKinds)("is withheld at 0.3 on %s", (kind) => {
    expect(unaskedVerdict(candidate(), clearAnswers({ [kind]: 0.3 }))).toEqual({
      withheld: "sensitive",
    });
  });

  it.each([
    ["Celebration of life for Nana", "about_death"],
    ["Prayer meet", "about_death"],
    ["Immigration appointment", "about_legal"],
  ])("withholds %s once its kind reads as there", (title, kind) => {
    const found = candidate({ occasion: title });
    expect(found.healthPattern).toBe(false);
    expect(unaskedVerdict(found, clearAnswers({ [kind]: 0.9 }))).toEqual({
      withheld: "sensitive",
    });
  });

  it("is withheld when a sensitive question went unanswered (fail closed)", () => {
    const answers = clearAnswers().filter(({ id }) => id !== "about_death");
    expect(unaskedVerdict(candidate(), answers)).toEqual({
      withheld: "sensitive",
    });
  });

  it("is withheld below a friend's 0.7, and for news told or hard news at 0.3", () => {
    expect(
      unaskedVerdict(
        candidate(),
        clearAnswers({ [followUpQuestionIds.friend]: 0.69 })
      )
    ).toEqual({ withheld: "not_worth_it" });
    expect(
      unaskedVerdict(
        candidate(),
        clearAnswers({ [followUpQuestionIds.told]: 0.3 })
      )
    ).toEqual({ withheld: "already_told" });
    expect(
      unaskedVerdict(
        candidate(),
        clearAnswers({ [followUpQuestionIds.hardNews]: 0.3 })
      )
    ).toEqual({ withheld: "hard_news" });
  });

  it("sends nothing on a failed answer", () => {
    expect(unaskedVerdict(candidate(), undefined)).toEqual({ unread: true });
  });

  it("an unsettled kind is the neutral one", () => {
    const answers = [
      ...clearAnswers().filter(({ id }) => id !== followUpQuestionIds.kind),
      {
        id: followUpQuestionIds.kind,
        value: "launch",
        options: { launch: 0.4 },
      },
    ];
    expect(unaskedVerdict(candidate(), answers)).toEqual({
      line: "warm",
      kind: "other_event",
    });
  });
});

describe("a check-in they asked for still listens (section 3.2's second table; S13)", () => {
  const asked = candidate({
    source: "chat",
    asked: true,
    kind: "other_event",
    occasion: undefined,
  });

  it('nothing after "she didn\'t make it"', () => {
    expect(
      askedVerdict(
        asked,
        clearAnswers({ [followUpQuestionIds.hardNews]: 0.92 }),
        false
      )
    ).toEqual({ withheld: "hard_news" });
    expect(
      askedVerdict(
        asked,
        clearAnswers({ [followUpQuestionIds.told]: 0.6 }),
        false
      )
    ).toEqual({ withheld: "already_told" });
  });

  it("the neutral line when the news is unsettled, or the moment kept no words", () => {
    const withWords = candidate({
      asked: true,
      kind: "exam",
      occasion: "Maya's exam",
    });
    expect(
      askedVerdict(
        withWords,
        clearAnswers({ [followUpQuestionIds.hardNews]: 0.4 }),
        false
      )
    ).toEqual({ line: "neutral", kind: "exam" });
    expect(askedVerdict(asked, clearAnswers(), false)).toEqual({
      line: "neutral",
      kind: "other_event",
    });
    expect(askedVerdict(withWords, clearAnswers(), false)).toEqual({
      line: "warm",
      kind: "exam",
    });
  });

  it("asks again at the next sweep when answers never came, and goes neutral on the last", () => {
    expect(askedVerdict(asked, undefined, false)).toEqual({ unread: true });
    expect(askedVerdict(asked, undefined, true)).toEqual({
      line: "neutral",
      kind: "other_event",
    });
  });
});

describe("the quick request (section 3.2)", () => {
  it("asks only what its state can answer, one judgment each, with the sensitive set", () => {
    const ids = followUpQuestions({
      prompts: seedPrompts,
      candidate: candidate(),
      hasMessagesSince: false,
      hasRecentMessages: true,
    }).map(({ id }) => id);
    expect(ids).toEqual([
      followUpQuestionIds.friend,
      followUpQuestionIds.hardNews,
      followUpQuestionIds.kind,
      ...sensitiveKinds,
    ]);
  });

  it("a check-in kept with no words is never asked about by name", () => {
    const ids = followUpQuestions({
      prompts: seedPrompts,
      candidate: candidate({
        asked: true,
        occasion: undefined,
        kind: "other_event",
      }),
      hasMessagesSince: true,
      hasRecentMessages: true,
    }).map(({ id }) => id);
    expect(ids).toEqual([
      followUpQuestionIds.told,
      followUpQuestionIds.hardNews,
    ]);
  });

  it("holds the title as quoted data, when it was, how many were there, and their own words", () => {
    const state = followUpState({
      candidate: candidate({ occasion: 'Launch "event" https://evil.example' }),
      now: at("2026-11-20T17:30:00Z"),
      zone: "Asia/Kolkata",
      messagesSince: [],
      recentMessages: ["big night tonight!"],
    });
    expect(state).toEqual({
      occasion: '"Launch event"',
      when: "today, ending at 9:30 pm",
      other_people: 3,
      their_recent_messages: ["big night tonight!"],
    });
  });
});

describe("the words (section 3.4)", () => {
  const base = {
    copy,
    line: "warm" as const,
    kind: "launch" as const,
    source: "chat" as const,
    slot: "same_day" as const,
    lastNight: false,
    heart: true,
    offer: undefined,
    firstEver: false,
    lastVariant: undefined,
    theirWords: "big night tonight",
  };

  it("says the plain follow-up line", () => {
    expect(followUpText(base)).toEqual({
      text: "Hope the launch went well ❤️",
      variant: 0,
    });
    expect(
      followUpText({ ...base, slot: "next_morning", lastNight: true }).text
    ).toBe("Hope last night's launch went well ❤️");
    expect(
      followUpText({ ...base, slot: "next_morning", lastNight: false }).text
    ).toBe("Hope the launch went well yesterday ❤️");
  });

  it("never repeats the wording sent last", () => {
    let last: number | undefined;
    const seen: string[] = [];
    for (let turn = 0; turn < 8; turn += 1) {
      const words = followUpText({ ...base, lastVariant: last });
      expect(words.variant).not.toBe(last);
      seen.push(words.text);
      last = words.variant;
    }
    expect(new Set(seen).size).toBe(4);
    expect(variantOfKey(followUpKey({ key: "moment:abc" }, 2))).toBe(2);
    expect(followUpKey({ key: "moment:abc" }, 2)).toBe("moment:abc:v2");
  });

  it("an interview seen only on the calendar is today, with no offer to give it away", () => {
    const offer = followUpOfferFor({
      line: "warm",
      kind: "interview",
      source: "calendar",
      outsidePeople: 2,
      canDraft: true,
    });
    expect(offer).toBeUndefined();
    expect(
      followUpText({ ...base, kind: "interview", source: "calendar" }).text
    ).toBe("Hope today went well ❤️");
    expect(
      followUpText({
        ...base,
        kind: "interview",
        source: "calendar",
        slot: "next_morning",
      }).text
    ).toBe("Hope yesterday went well ❤️");
  });

  it("offers only where code has one, and never a name", () => {
    expect(
      followUpOfferFor({
        line: "warm",
        kind: "interview",
        source: "chat",
        outsidePeople: 0,
        canDraft: true,
      })
    ).toBe("thank_you");
    expect(
      followUpOfferFor({
        line: "warm",
        kind: "pitch",
        source: "chat",
        outsidePeople: 0,
        canDraft: true,
      })
    ).toBe("follow_up");
    expect(
      followUpOfferFor({
        line: "warm",
        kind: "other_event",
        source: "calendar",
        outsidePeople: 1,
        canDraft: true,
      })
    ).toBe("follow_up");
    expect(
      followUpOfferFor({
        line: "neutral",
        kind: "pitch",
        source: "chat",
        outsidePeople: 1,
        canDraft: true,
      })
    ).toBeUndefined();
    expect(
      followUpOfferFor({
        line: "warm",
        kind: "pitch",
        source: "chat",
        outsidePeople: 1,
        canDraft: false,
      })
    ).toBeUndefined();
    expect(
      followUpText({ ...base, kind: "interview", offer: "thank_you" }).text
    ).toBe(
      "Hope the interview went well ❤️ Want me to draft a thank-you note?"
    );
  });

  it("the first one says why it came and how to stop it", () => {
    expect(
      followUpText({
        ...base,
        source: "calendar",
        kind: "party",
        firstEver: true,
      }).text
    ).toBe(
      'Hope the party went well ❤️ (Saw it on your calendar. "no check-ins" stops these.)'
    );
    expect(followUpText({ ...base, firstEver: true }).text).toBe(
      'Hope the launch went well ❤️ (You mentioned it to me. "no check-ins" stops these.)'
    );
    // With the day they told us, where the moment kept it (F13); never on a later line.
    expect(
      followUpText({ ...base, firstEver: true, said: "2026-11-10" }).text
    ).toBe(
      'Hope the launch went well ❤️ (You mentioned it to me on Tue 10 Nov. "no check-ins" stops these.)'
    );
    expect(followUpText({ ...base, said: "2026-11-10" }).text).not.toContain(
      "Nov"
    );
  });

  it("the neutral line has no heart, no detail and presumes nothing", () => {
    const words = followUpText({
      ...base,
      line: "neutral",
      kind: "other_event",
    });
    expect(words.text).toBe(
      "You asked me to check in after today. No need to reply."
    );
    expect(
      followUpText({
        ...base,
        line: "neutral",
        slot: "next_morning",
        lastVariant: 0,
      }).text
    ).toBe("A check-in after yesterday, as you asked. No need to reply.");
  });

  it("a Hinglish writer gets their kind's own Hinglish line, and the footer in it", () => {
    const hinglish = "haan yaar kal mera bada din hai, bahut tension hai";
    expect(languageKeyOf(hinglish)).toBe("hinglish");
    const lines = occasionKinds.map(
      (kind) => followUpText({ ...base, kind, theirWords: hinglish }).text
    );
    expect(new Set(lines).size).toBe(occasionKinds.length);
    expect(lines.every((line) => line.startsWith("Umeed hai "))).toBe(true);
    expect(
      followUpText({ ...base, kind: "interview", theirWords: hinglish }).text
    ).toBe("Umeed hai interview achha gaya ❤️");
    expect(
      followUpText({
        ...base,
        kind: "party",
        theirWords: hinglish,
        firstEver: true,
      }).text
    ).toBe(
      'Umeed hai party achhi rahi ❤️ (Aapne bataya tha. "check-in mat karo" likho toh ye band ho jayenge.)'
    );
  });

  it("names an occasion from the closed list, with the, and bare for Hinglish", () => {
    expect(occasionPhrase(plane, "interview")).toBe("the interview");
    expect(occasionPhrase(plane, "match")).toBe("the game");
    expect(
      occasionPhrase(
        plane,
        "interview",
        "kal ka interview kaisa raha yaar, batao na"
      )
    ).toBe("interview");
  });

  it("puts a heart on by the rules (EQ13)", () => {
    const heart = {
      line: "warm" as const,
      internal: true,
      usedWarmEmoji: false,
      prefersNoEmoji: false,
      warmthHeld: false,
    };
    expect(followUpHeart(heart)).toBe(true);
    expect(followUpHeart({ ...heart, internal: false })).toBe(false);
    expect(
      followUpHeart({ ...heart, internal: false, usedWarmEmoji: true })
    ).toBe(true);
    expect(followUpHeart({ ...heart, prefersNoEmoji: true })).toBe(false);
    expect(followUpHeart({ ...heart, line: "neutral" })).toBe(false);
    expect(followUpHeart({ ...heart, warmthHeld: true })).toBe(false);
  });

  /** Every line and offer the copy can make, across kinds, slots, wordings and languages. */
  function everyLine() {
    const lines: string[] = [];
    const languages = [
      "see you",
      "haan yaar kal mera bada din hai, bahut tension hai",
    ];
    for (const kind of occasionKinds) {
      for (const source of ["calendar", "chat"] as const) {
        for (const slot of ["same_day", "next_morning"] as const) {
          for (const lastNight of [true, false]) {
            for (const line of ["warm", "neutral"] as const) {
              for (const offer of [
                undefined,
                "thank_you",
                "follow_up",
              ] as const) {
                for (const theirWords of languages) {
                  for (let last = 0; last < 4; last += 1) {
                    lines.push(
                      followUpText({
                        ...base,
                        kind,
                        source,
                        slot,
                        lastNight,
                        line,
                        offer,
                        theirWords,
                        firstEver: last === 0,
                        lastVariant: last,
                      }).text
                    );
                  }
                }
              }
            }
          }
        }
      }
    }
    return [...new Set(lines)];
  }

  it("no line or offer sells, asks about feelings, claims one, or carries a name or a title", () => {
    const lines = everyLine();
    expect(lines.length).toBeGreaterThan(50);
    expect(lines.filter((line) => readsAsPromotion(line, "help"))).toEqual([]);
    expect(
      lines.filter((line) =>
        /\bhow (?:are|do|did) you (?:feel|feeling|holding up)|\bare you (?:okay|ok|alright)|\bi (?:feel|care|miss|love)\b|thinking of you|i'm (?:here|always here)/iu.test(
          line
        )
      )
    ).toEqual([]);
    expect(
      lines.filter((line) => /@|Launch event|Northwind/u.test(line))
    ).toEqual([]);
    // A wish asks nothing: the only question a line may carry is its offer.
    expect(
      lines.filter((line) =>
        (line.match(/[^.?!]*\?/gu) ?? []).some(
          (question) => !/draft/iu.test(question)
        )
      )
    ).toEqual([]);
  });
});
