/**
 * A good-luck line before an event (field round 1, B8; decisions BMO1 to BMO8), pure: who in their
 * family their memory names, which events can get one, the window, one a series a week inside the
 * moments' three a week, what the quick request decides, and the words. A whole month of sweeps is
 * played on a fake clock in Sydney, every quarter hour. Made-up people and calendars only.
 */
import { seedPrompts } from "@tests/helpers/prompts";
import { describe, expect, it } from "vitest";
import { beforeMoments } from "@config/settings";
import { familyMemberIn, familyNamedIn } from "@core/memory/moments";
import type { FamilyMember } from "@core/memory/moments";
import type { CalendarEvent } from "@core/ports/calendar";
import type { DecideAnswer } from "@core/ports/llm";
import type { MemoryEntry } from "@core/rights/memory";
import { helpCopySchema } from "@core/proactive/help";
import {
  beforeKeyPrefix,
  beforeMomentRulesSchema,
  beforePaced,
  beforeQuestionIds,
  beforeQuestions,
  beforeState,
  beforeText,
  beforeTiming,
  beforeVerdict,
  findBeforeMoments,
  followUpClocks,
  followUpPaced,
} from "@core/proactive/moments";
import type { BeforeCandidate } from "@core/proactive/moments";
import { sensitiveKinds } from "@core/proactive/sensitive";

const rules = beforeMomentRulesSchema.parse(beforeMoments);
const copy = helpCopySchema.parse({});
const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;
const quiet = { start: "22:00", end: "08:00" } as const;
const sydney = "Australia/Sydney";
/** Sydney keeps daylight time all of November and December, so +11:00 throughout. */
const local = (date: string, time: string) =>
  Date.parse(`${date}T${time}:00+11:00`);

function entry(text: string, extra: Partial<MemoryEntry> = {}): MemoryEntry {
  const base: MemoryEntry = {
    index: 0,
    text,
    until: undefined,
    kind: "said",
    reliesOn: [],
    earlier: [],
  };
  return { ...base, ...extra };
}

/** The one thing a list should hold, or a failed test. */
function only<Each>(list: readonly Each[]): Each {
  const [first] = list;
  if (first === undefined) throw new Error("expected one, found none");
  return first;
}

const questionIds = (found: BeforeCandidate) =>
  beforeQuestions({
    prompts: seedPrompts,
    candidate: found,
    hasRecentMessages: false,
  }).map(({ id }) => id);

const sam: FamilyMember = { name: "Sam", relation: "son" };

function event(overrides: Partial<CalendarEvent> = {}): CalendarEvent {
  return {
    id: "evt",
    summary: "Sam soccer",
    start: "2026-11-21T10:00:00+11:00",
    end: "2026-11-21T11:00:00+11:00",
    location: undefined,
    description: undefined,
    attendees: [],
    organizer: "parent@example.test",
    status: "confirmed",
    organizerIsSelf: true,
    recurring: true,
    ...overrides,
  };
}

/** Every Saturday at 10 from 21 November, a weekly series, as a calendar expands one. */
function weekly(input: {
  readonly summary: string;
  readonly first: string;
  readonly time: string;
  readonly weeks: number;
  readonly id: string;
  readonly extra?: Partial<CalendarEvent>;
}) {
  return Array.from({ length: input.weeks }, (_, week) => {
    const startsAt = local(input.first, input.time) + week * 7 * day;
    return event({
      id: `${input.id}_${String(week)}`,
      summary: input.summary,
      start: new Date(startsAt).toISOString(),
      end: new Date(startsAt + hour).toISOString(),
      ...input.extra,
    });
  });
}

/** Jev's answers for a clear family game: every question settled, nothing sensitive. */
function clearAnswers(
  overrides: Readonly<Record<string, number>> = {},
  kind = "match"
): DecideAnswer[] {
  const chances = {
    [beforeQuestionIds.wish]: 0.92,
    [beforeQuestionIds.family]: 0.9,
    [beforeQuestionIds.off]: 0.03,
    [beforeQuestionIds.hardNews]: 0.02,
    ...Object.fromEntries(sensitiveKinds.map((each) => [each, 0.02])),
    ...overrides,
  };
  return [
    ...Object.entries(chances).map(([id, probability]) => ({
      id,
      value: probability >= 0.5,
      probability,
    })),
    {
      id: beforeQuestionIds.kind,
      value: kind,
      options: { [kind]: 0.85 },
    },
  ];
}

describe("who in their family their memory names (BMO3)", () => {
  it("reads a name and a relation in the ways a memory line says them", () => {
    expect(
      familyNamedIn([
        entry("Sam is my son."),
        entry("Their daughter Mia does ballet on Thursdays."),
        entry("Their wife's name is Priya."),
        entry("They have a nephew called Leo."),
        entry("Their eldest daughter, Ava, starts school in January."),
      ])
    ).toEqual([
      { name: "Sam", relation: "son" },
      { name: "Mia", relation: "daughter" },
      { name: "Priya", relation: "wife" },
      { name: "Leo", relation: "nephew" },
      { name: "Ava", relation: "daughter" },
    ]);
  });

  it("names no one from a line with no name, a moment, or a health fact", () => {
    expect(
      familyNamedIn([
        entry("Their son is ten."),
        entry("My son loves soccer."),
        entry("Sam soccer game", {
          moment: {
            day: "2026-11-21",
            time: undefined,
            kind: "match",
            asked: false,
            done: false,
          },
        }),
        entry("Their son Noah has asthma."),
      ])
    ).toEqual([]);
  });

  it("finds a member in an event's title as a whole word, and never guesses between two", () => {
    expect(familyMemberIn("Sam soccer", [sam])).toEqual(sam);
    expect(familyMemberIn("sam's recital", [sam])).toEqual(sam);
    expect(familyMemberIn("Samantha's party", [sam])).toBeUndefined();
    expect(
      familyMemberIn("Sam and Mia swim meet", [
        sam,
        { name: "Mia", relation: "daughter" },
      ])
    ).toBeUndefined();
  });
});

describe("which events can get a line before (BMO1, BMO2)", () => {
  const now = local("2026-11-21", "07:00");
  const find = (events: readonly CalendarEvent[], family = [sam]) =>
    findBeforeMoments({ events, now, family, rules });

  it("takes one of a weekly series, unlike a line after, and names the member", () => {
    const [found] = find([event()]);
    expect(found?.member).toEqual(sam);
    expect(found?.recurring).toBe(true);
    expect(found?.key.startsWith(beforeKeyPrefix)).toBe(true);
    expect(found?.key.startsWith(found.seriesPrefix)).toBe(true);
    expect(found?.key).not.toContain("Sam");
  });

  it("keeps one series key across weeks, and a new occurrence key each week", () => {
    const [one, two] = weekly({
      summary: "Sam soccer",
      first: "2026-11-21",
      time: "10:00",
      weeks: 2,
      id: "soccer",
    }).map(
      (each) =>
        findBeforeMoments({
          events: [each],
          now: Date.parse(each.start) - 3 * hour,
          family: [sam],
          rules,
        })[0]
    );
    expect(one?.seriesPrefix).toBe(two?.seriesPrefix);
    expect(one?.key).not.toBe(two?.key);
  });

  it.each([
    ["private", { isPrivate: true }],
    ["cancelled", { status: "cancelled" }],
    ["declined", { selfResponse: "declined" }],
    [
      "a call, which the nudge before a call owns",
      { videoLink: "https://meet.example.test/x" },
    ],
    ["a focus block", { kind: "focus" }],
    ["all day", { start: "2026-11-21", end: "2026-11-22" }],
    ["ten minutes", { end: "2026-11-21T10:10:00+11:00" }],
    ["already started", { start: "2026-11-21T06:00:00+11:00" }],
    [
      "two days off",
      { start: "2026-11-23T10:00:00+11:00", end: "2026-11-23T11:00:00+11:00" },
    ],
  ] as const)("never takes one that is %s", (_, overrides) => {
    expect(find([event(overrides)])).toEqual([]);
  });

  it("takes a family member's event they were only invited to, and not a stranger's", () => {
    const invited = event({
      organizerIsSelf: false,
      selfResponse: "unanswered",
    });
    expect(find([invited])).toHaveLength(1);
    expect(find([invited], [])).toEqual([]);
  });
});

describe("when a line before goes (BMO1)", () => {
  const timing = (startsAt: number, now: number, quietIn = [sydney]) =>
    beforeTiming({
      startsAt,
      now,
      own: sydney,
      quietIn,
      quietHours: quiet,
      rules,
    });

  it("goes from the morning of the event until two hours before it", () => {
    const kickOff = local("2026-11-21", "16:00");
    expect(timing(kickOff, local("2026-11-21", "07:55"))).toEqual({
      action: "wait",
      until: local("2026-11-21", "08:00"),
    });
    expect(timing(kickOff, local("2026-11-21", "08:00"))).toMatchObject({
      action: "send",
    });
    expect(timing(kickOff, local("2026-11-21", "14:00"))).toMatchObject({
      action: "send",
    });
    expect(timing(kickOff, local("2026-11-21", "14:05"))).toEqual({
      action: "stale",
    });
  });

  it("never the evening before, and a 10 am game gets its line as quiet hours end", () => {
    const tenAm = local("2026-11-21", "10:00");
    expect(timing(tenAm, local("2026-11-20", "19:00"))).toEqual({
      action: "wait",
      until: local("2026-11-21", "08:00"),
    });
    expect(timing(tenAm, local("2026-11-21", "08:00"))).toMatchObject({
      action: "send",
    });
    expect(
      timing(local("2026-11-21", "09:30"), local("2026-11-21", "08:00"))
    ).toEqual({
      action: "stale",
    });
  });

  it("holds while another clock it could be on is quiet", () => {
    // In Perth it is 05:00 when Sydney's is 08:00.
    expect(
      timing(local("2026-11-21", "16:00"), local("2026-11-21", "08:00"), [
        sydney,
        "Australia/Perth",
      ])
    ).toEqual({ action: "wait", until: local("2026-11-21", "11:00") });
  });
});

describe("the quick request before (BMO3)", () => {
  const candidate = (over: Partial<BeforeCandidate> = {}): BeforeCandidate => ({
    ...only(
      findBeforeMoments({
        events: [event()],
        now: local("2026-11-21", "07:00"),
        family: [sam],
        rules,
      })
    ),
    ...over,
  });

  it("asks the family question only where a name matched, and reads the member by name", () => {
    expect(questionIds(candidate())).toContain(beforeQuestionIds.family);
    expect(questionIds(candidate({ member: undefined }))).not.toContain(
      beforeQuestionIds.family
    );
    expect(
      beforeState({
        candidate: candidate(),
        now: local("2026-11-21", "08:00"),
        zone: sydney,
        recentMessages: [],
      })
    ).toEqual({
      occasion: '"Sam soccer"',
      when: "today, starting at 10 am",
      other_people: 0,
      family_member: "Sam",
      relation: "son",
    });
  });

  it("gives a family event when Jev reads it as theirs, and code decides", () => {
    expect(beforeVerdict(candidate(), clearAnswers(), rules)).toEqual({
      line: "warm",
      occasion: "family_event",
      kind: "match",
      member: sam,
    });
  });

  it("is silence where anything is unsettled", () => {
    expect(beforeVerdict(candidate(), undefined, rules)).toEqual({
      unread: true,
    });
    expect(
      beforeVerdict(
        candidate(),
        clearAnswers({ [beforeQuestionIds.family]: 0.6 }),
        rules
      )
    ).toEqual({ withheld: "not_worth_it" });
    expect(
      beforeVerdict(
        candidate(),
        clearAnswers({ [beforeQuestionIds.wish]: 0.6 }),
        rules
      )
    ).toEqual({ withheld: "not_worth_it" });
    expect(
      beforeVerdict(
        candidate(),
        clearAnswers({ [beforeQuestionIds.off]: 0.3 }),
        rules
      )
    ).toEqual({ withheld: "already_told" });
    expect(
      beforeVerdict(
        candidate(),
        clearAnswers({ [beforeQuestionIds.hardNews]: 0.3 }),
        rules
      )
    ).toEqual({ withheld: "hard_news" });
  });

  it.each(sensitiveKinds)("withholds it at 0.3 on %s", (kind) => {
    expect(
      beforeVerdict(candidate(), clearAnswers({ [kind]: 0.3 }), rules)
    ).toEqual({
      withheld: "sensitive",
    });
  });

  it("withholds it where a sensitive question went unanswered, or the title reads as health", () => {
    const answers = clearAnswers().filter(({ id }) => id !== sensitiveKinds[0]);
    expect(beforeVerdict(candidate(), answers, rules)).toEqual({
      withheld: "sensitive",
    });
    const chemo = only(
      findBeforeMoments({
        events: [event({ summary: "Sam chemo" })],
        now: local("2026-11-21", "07:00"),
        family: [sam],
        rules,
      })
    );
    expect(beforeVerdict(chemo, clearAnswers(), rules)).toEqual({
      withheld: "sensitive",
    });
  });

  it("gives their own occasion a line only for a kind on the list before", () => {
    const own = candidate({ member: undefined });
    expect(beforeVerdict(own, clearAnswers({}, "race"), rules)).toMatchObject({
      line: "warm",
      occasion: "race",
    });
    expect(beforeVerdict(own, clearAnswers({}, "party"), rules)).toEqual({
      withheld: "not_worth_it",
    });
    expect(beforeVerdict(own, clearAnswers({}, "other_event"), rules)).toEqual({
      withheld: "not_worth_it",
    });
  });
});

describe("the words before (BMO4, BMO5)", () => {
  const family = {
    line: "warm",
    occasion: "family_event",
    kind: "match",
    member: sam,
  } as const;
  const base = {
    copy,
    verdict: family,
    heart: true,
    firstEver: false,
    lastVariant: undefined,
    theirWords: "see you later",
  } as const;

  it("says the founders' line first, and never the one sent last", () => {
    expect(beforeText(base)).toEqual({
      text: "Good luck at Sam's game today ❤️",
      variant: 0,
    });
    expect(beforeText({ ...base, lastVariant: 0 }).text).toBe(
      "Hope Sam has a great game today ❤️"
    );
    expect(beforeText({ ...base, lastVariant: 1 }).text).toBe(
      "All the best to Sam for the game today ❤️"
    );
  });

  it("names their own by the noun, an interview by the day alone, and ends the first with why", () => {
    expect(
      beforeText({
        ...base,
        heart: false,
        verdict: {
          line: "warm",
          occasion: "race",
          kind: "race",
          member: undefined,
        },
      }).text
    ).toBe("Good luck with the race today");
    expect(
      beforeText({
        ...base,
        verdict: {
          line: "warm",
          occasion: "interview",
          kind: "interview",
          member: undefined,
        },
        firstEver: true,
      }).text
    ).toBe(
      'Good luck today ❤️ (Saw it on your calendar. "no check-ins" stops these.)'
    );
    expect(
      beforeText({ ...base, verdict: { ...family, kind: "other_event" } }).text
    ).toBe("Good luck to Sam today ❤️");
    expect(
      beforeText({
        ...base,
        theirWords: "haan yaar kal mera bada din hai, bahut tension hai",
      }).text
    ).toBe("Aaj Sam ke game ke liye all the best ❤️");
  });

  it("never asks a question, and every line is short", () => {
    const lines = new Set<string>();
    for (const kind of [
      "match",
      "exam",
      "show",
      "other_event",
      "interview",
    ] as const) {
      for (const member of [sam, undefined]) {
        for (const last of [undefined, 0, 1, 2]) {
          lines.add(
            beforeText({
              ...base,
              verdict: {
                line: "warm",
                occasion: member === undefined ? kind : "family_event",
                kind,
                member,
              },
              lastVariant: last,
            }).text
          );
        }
      }
    }
    for (const line of lines) {
      expect(line).not.toContain("?");
      expect(line).not.toContain("{{");
      expect(line.length).toBeLessThan(60);
    }
  });
});

// A month of sweeps ----------------------------------------------------------------------------

interface Sent {
  readonly at: number;
  readonly key: string;
  readonly text: string;
  readonly before: boolean;
  readonly startsAt?: number;
}

/**
 * Every quarter hour for four weeks from Monday 16 November, as the help sweep runs: the
 * person writes to us at 07:30 and 19:00 each day, their calendar is the one given, and Jev
 * answers clearly. Lines after an event, on the days `afterOn` names, compete for the same
 * three a week at 20:00. At most one line a sweep, as the sweep sends.
 */
function month(input: {
  readonly events: readonly CalendarEvent[];
  readonly family: readonly FamilyMember[];
  /** Days from the Monday on which a line after an event wants to go at 20:00. */
  readonly afterOn?: readonly number[];
  readonly answers?: readonly DecideAnswer[];
}) {
  const sent: Sent[] = [];
  const from = local("2026-11-16", "00:00");
  const until = from + 28 * day;
  const clocks = followUpClocks({
    zone: sydney,
    basis: "stated",
    country: "AU",
    eventZone: undefined,
    asked: false,
  });
  if (clocks === undefined) throw new Error("Sydney has a clock");
  for (let now = from; now < until; now += 15 * minute) {
    const sinceStart = (now - from) % day;
    const writes = [7.5 * hour, 19 * hour].filter((at) => at <= sinceStart);
    const lastWroteAt =
      writes.length > 0
        ? now - sinceStart + Math.max(...writes)
        : now - sinceStart - 5 * hour;
    const recent = sent.filter((each) => each.at > now - 14 * day);
    const pacing = {
      now,
      lastWroteAt,
      lastFollowUpAt: recent.at(-1)?.at,
      sentThisWeek: sent.filter((each) => each.at > now - 7 * day).length,
    };
    if (
      input.afterOn?.includes(Math.floor((now - from) / day) % 7) === true &&
      sinceStart === 20 * hour
    ) {
      if (!followUpPaced(pacing)) {
        sent.push({
          at: now,
          key: `moment:after:${String(now)}`,
          text: "after",
          before: false,
        });
      }
      continue;
    }
    const candidates = findBeforeMoments({
      events: input.events,
      now,
      family: input.family,
      rules,
    }).filter((candidate) => !sent.some((each) => each.key === candidate.key));
    for (const candidate of candidates) {
      const timing = beforeTiming({
        startsAt: candidate.startsAt,
        now,
        own: clocks.own,
        quietIn: clocks.quietIn,
        quietHours: quiet,
        rules,
      });
      if (timing.action !== "send") continue;
      const lastInSeriesAt = sent.findLast((each) =>
        each.key.startsWith(candidate.seriesPrefix)
      )?.at;
      if (beforePaced({ ...pacing, lastInSeriesAt, rules })) continue;
      const verdict = beforeVerdict(
        candidate,
        input.answers ?? clearAnswers(),
        rules
      );
      if (!("line" in verdict)) continue;
      const words = beforeText({
        copy,
        verdict,
        heart: true,
        firstEver: sent.length === 0,
        lastVariant: undefined,
        theirWords: "see you",
      });
      sent.push({
        at: now,
        key: candidate.key,
        text: words.text,
        before: true,
        startsAt: candidate.startsAt,
      });
      break;
    }
  }
  return { sent, from };
}

/** The lines in each of the four weeks, Monday to Sunday. */
function perWeek(sent: readonly Sent[], from: number, before: boolean) {
  return [0, 1, 2, 3].map(
    (week) =>
      sent.filter(
        (each) =>
          each.before === before &&
          each.at >= from + week * 7 * day &&
          each.at < from + (week + 1) * 7 * day
      ).length
  );
}

describe("a month of a weekly game (the pass lines)", () => {
  const family = familyNamedIn([entry("Sam is my son.")]);
  const soccer = weekly({
    summary: "Sam soccer",
    first: "2026-11-21",
    time: "10:00",
    weeks: 4,
    id: "soccer",
  });

  it("a weekly Sam soccer and 'Sam is my son' make exactly one line a week", () => {
    const { sent, from } = month({ events: soccer, family });
    expect(perWeek(sent, from, true)).toEqual([1, 1, 1, 1]);
    expect(sent[0]?.text.startsWith("Good luck at Sam's game today ❤️")).toBe(
      true
    );
  });

  it("every line lands between the morning of the game and two hours before it", () => {
    const { sent } = month({ events: soccer, family });
    for (const line of sent) {
      const startsAt = line.startsAt ?? Number.NaN;
      const gameDay = new Intl.DateTimeFormat("en-CA", {
        timeZone: sydney,
      }).format(startsAt);
      expect(line.at).toBeGreaterThanOrEqual(local(gameDay, "08:00"));
      expect(line.at).toBeLessThanOrEqual(startsAt - 2 * hour);
    }
  });

  it("a game twice a week still gets one line a week", () => {
    const twice = [
      ...soccer,
      ...weekly({
        summary: "Sam soccer",
        first: "2026-11-17",
        time: "17:00",
        weeks: 4,
        id: "soccer-tue",
      }),
    ];
    const { sent, from } = month({ events: twice, family });
    expect(perWeek(sent, from, true)).toEqual([1, 1, 1, 1]);
  });

  it("with lines after events on three evenings a week, moments stay at three a week or fewer", () => {
    const { sent } = month({
      events: [
        ...soccer,
        ...weekly({
          summary: "Mia ballet recital",
          first: "2026-11-19",
          time: "15:00",
          weeks: 4,
          id: "ballet",
        }),
      ],
      family: [...family, { name: "Mia", relation: "daughter" }],
      afterOn: [0, 1, 4],
    });
    for (const line of sent) {
      expect(
        sent.filter((each) => each.at > line.at - 7 * day && each.at <= line.at)
          .length
      ).toBeLessThanOrEqual(3);
    }
    expect(sent.some((each) => each.before)).toBe(true);
  });

  it.each([
    ["private", { isPrivate: true }],
    ["cancelled", { status: "cancelled" }],
  ] as const)("a %s game gets no line all month", (_, extra) => {
    const { sent } = month({
      events: weekly({
        summary: "Sam soccer",
        first: "2026-11-21",
        time: "10:00",
        weeks: 4,
        id: "soccer",
        extra,
      }),
      family,
    });
    expect(sent).toEqual([]);
  });

  it("a sensitive one gets no line all month, by the health pattern or by Jev's reading", () => {
    const therapy = weekly({
      summary: "Sam chemo",
      first: "2026-11-21",
      time: "10:00",
      weeks: 4,
      id: "chemo",
    });
    expect(month({ events: therapy, family }).sent).toEqual([]);
    expect(
      month({
        events: soccer,
        family,
        answers: clearAnswers({ [sensitiveKinds[0]]: 0.4 }),
      }).sent
    ).toEqual([]);
  });
});
