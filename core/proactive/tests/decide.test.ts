import { describe, expect, it } from "vitest";
import {
  dayStartOf,
  decideInitiate,
  heldByDailyCap,
  inMeetingUntil,
  quietHoursEnd,
} from "../decide";
import type { InitiateInput } from "../decide";

const at = (iso: string) => Date.parse(iso);

const base: InitiateInput = {
  kind: "report",
  now: at("2026-11-05T20:00:00Z"),
  askedForThisTime: false,
  quietHours: { start: "22:00", end: "08:00" },
  timezone: "UTC",
  withdrawn: false,
  proactiveStopped: false,
  helpConsented: false,
  promotionalOptIn: false,
  promotional: "off",
  sentToday: 0,
  dailyCap: 8,
};

const decide = (change: Partial<InitiateInput>) =>
  decideInitiate({ ...base, ...change });

describe("what a person said beats everything", () => {
  it("drops for someone who stopped, whatever they asked for earlier", () => {
    expect(
      decide({ kind: "reminder", askedForThisTime: true, withdrawn: true })
    ).toEqual({ action: "drop", reason: "withdrawn" });
  });

  it("drops for someone who said not to message them first", () => {
    expect(
      decide({
        kind: "reminder",
        askedForThisTime: true,
        proactiveStopped: true,
      })
    ).toEqual({ action: "drop", reason: "proactive_off" });
  });

  it("drops for someone under age", () => {
    expect(decide({ ageStatus: "minor" })).toEqual({
      action: "drop",
      reason: "minor",
    });
  });

  it("drops what the agent thought of itself until they have agreed to it", () => {
    expect(decide({ kind: "help" })).toEqual({
      action: "drop",
      reason: "no_consent",
    });
    expect(
      decide({
        kind: "help",
        helpConsented: true,
        helpToday: { all: 0, sameKind: 0 },
      }).action
    ).toBe("send");
  });
});

describe("no promotional content", () => {
  it("is off wherever a market says off, opt-in or not", () => {
    expect(decide({ kind: "promotional", promotionalOptIn: true })).toEqual({
      action: "drop",
      reason: "promotional_off",
    });
  });

  it("needs a written opt-in even where a market allows one", () => {
    expect(
      decide({ kind: "promotional", promotional: "written_opt_in" })
    ).toEqual({ action: "drop", reason: "promotional_off" });
  });
});

describe("quiet hours in their time zone", () => {
  const night = at("2026-11-05T23:30:00Z");

  it("holds what they did not name a time for until the morning", () => {
    expect(decide({ now: night })).toEqual({
      action: "hold",
      until: at("2026-11-06T08:00:00Z"),
      reason: "quiet_hours",
    });
  });

  it("goes by their clock and not ours", () => {
    // 23:30 UTC is 18:30 in New York, so nothing holds it.
    expect(decide({ now: night, timezone: "America/New_York" }).action).toBe(
      "send"
    );
    // 20:00 UTC is 01:30 in Kolkata.
    expect(decide({ timezone: "Asia/Kolkata" })).toMatchObject({
      action: "hold",
      reason: "quiet_hours",
    });
  });

  it("lets through a time they named themselves", () => {
    expect(
      decide({ now: night, kind: "reminder", askedForThisTime: true }).action
    ).toBe("send");
  });

  it("lets through what will not wait", () => {
    expect(decide({ now: night, urgent: true }).action).toBe("send");
  });

  it("keeps quiet in every zone of a country when it knows nothing narrower", () => {
    // 04:00 UTC is 23:00 in New York and 20:00 in Los Angeles.
    const decision = decide({
      now: at("2026-11-05T04:00:00Z"),
      timezone: undefined,
      country: "US",
    });
    expect(decision).toMatchObject({ action: "hold", reason: "quiet_hours" });
  });

  it("finds a time inside a day, even across a wide country", () => {
    const until = quietHoursEnd({
      now: at("2026-11-05T04:00:00Z"),
      country: "US",
      quietHours: base.quietHours,
    });
    expect(until).toBeGreaterThan(at("2026-11-05T04:00:00Z"));
    expect(until).toBeLessThanOrEqual(at("2026-11-06T04:00:00Z"));
  });

  it("does not take a zone that does not exist", () => {
    expect(() => decide({ timezone: "Not/AZone" })).not.toThrow();
  });
});

describe("a cap per day", () => {
  it("holds the next one until tomorrow morning, and loses nothing", () => {
    expect(decide({ sentToday: 8 })).toEqual({
      action: "hold",
      until: at("2026-11-06T08:00:00Z"),
      reason: "daily_cap",
    });
  });

  // The founders' N12 (decision NL13): the cap never holds what they named a time for. Before it,
  // the 9th thing of the day, a reminder at 6 pm they set themselves, waited until 08:00.
  it("never holds a reminder or a report at a time they named", () => {
    expect(
      decide({ sentToday: 8, kind: "reminder", askedForThisTime: true })
    ).toEqual({ action: "send" });
    expect(
      decide({ sentToday: 12, kind: "report", askedForThisTime: true })
    ).toEqual({ action: "send" });
  });

  it("still holds a reminder at a time a model picked, and help", () => {
    expect(
      decide({ sentToday: 8, kind: "reminder", askedForThisTime: false })
    ).toMatchObject({ action: "hold", reason: "daily_cap" });
    expect(heldByDailyCap({ kind: "help", askedForThisTime: true })).toBe(true);
    expect(heldByDailyCap({ kind: "result", askedForThisTime: false })).toBe(
      false
    );
  });

  it("twelve reminders at named times all go on the day (S68)", () => {
    const sent = Array.from({ length: 12 }, (_, index) =>
      decide({ sentToday: index, kind: "reminder", askedForThisTime: true })
    );
    expect(sent.every((decision) => decision.action === "send")).toBe(true);
  });

  it("counts from their midnight", () => {
    expect(
      dayStartOf({ now: at("2026-11-05T20:00:30Z"), timezone: "UTC" }) -
        at("2026-11-05T00:00:00Z")
    ).toBeLessThan(60_000);
  });
});

describe("whether this is worth breaking in for", () => {
  it("waits until they are not in the middle of something", () => {
    expect(decide({ turnOpen: true })).toMatchObject({
      action: "hold",
      reason: "busy",
    });
    expect(decide({ lastInboundAt: base.now - 60_000 })).toMatchObject({
      action: "hold",
      reason: "busy",
    });
  });

  it("does not wait with something they named a time for", () => {
    expect(
      decide({ turnOpen: true, kind: "reminder", askedForThisTime: true })
        .action
    ).toBe("send");
  });

  it("an operator line waits while they are talking, until its latest time (FCV4)", () => {
    const gapMs = 10 * 60_000;
    const page = {
      kind: "report" as const,
      askedForThisTime: true,
      urgent: true,
      holdWhileTalking: { gapMs, latestAt: base.now + 30 * 60_000 },
    };
    // A turn open: held a whole pause from now.
    expect(decide({ ...page, turnOpen: true })).toEqual({
      action: "hold",
      until: base.now + gapMs,
      reason: "busy",
    });
    // They wrote a minute ago: tried again once ten minutes have passed since.
    expect(decide({ ...page, lastInboundAt: base.now - 60_000 })).toEqual({
      action: "hold",
      until: base.now - 60_000 + gapMs,
      reason: "busy",
    });
    // Never held past its latest time.
    expect(
      decide({
        ...page,
        turnOpen: true,
        holdWhileTalking: { gapMs, latestAt: base.now + 60_000 },
      })
    ).toEqual({ action: "hold", until: base.now + 60_000, reason: "busy" });
    // At its latest time it goes, whatever the chat is doing.
    expect(
      decide({
        ...page,
        turnOpen: true,
        holdWhileTalking: { gapMs, latestAt: base.now },
      }).action
    ).toBe("send");
    // A quiet chat: it goes.
    expect(decide({ ...page, lastInboundAt: base.now - gapMs }).action).toBe(
      "send"
    );
    expect(decide(page).action).toBe("send");
    // Quiet hours still do not hold it.
    expect(decide({ ...page, now: at("2026-11-05T23:00:00Z") }).action).toBe(
      "send"
    );
    // Without the hold (an incident, a reminder) it still breaks in at once.
    expect(
      decide({ ...page, holdWhileTalking: undefined, turnOpen: true }).action
    ).toBe("send");
  });

  it("does not hold a reminder they asked for minutes ago because they are still writing (RC1)", () => {
    const writing = {
      kind: "reminder" as const,
      lastInboundAt: base.now - 60_000,
      turnOpen: true,
    };
    expect(decide({ ...writing, requestedAt: base.now - 120_000 }).action).toBe(
      "send"
    );
    // One set long ago still waits for a pause, and so does anything that is not a reminder.
    expect(
      decide({ ...writing, requestedAt: base.now - 2 * 3_600_000 })
    ).toMatchObject({ action: "hold", reason: "busy" });
    expect(
      decide({ ...writing, kind: "report", requestedAt: base.now - 120_000 })
    ).toMatchObject({ action: "hold", reason: "busy" });
    // Quiet hours still hold one nobody named a time for.
    expect(
      decide({
        ...writing,
        requestedAt: base.now - 120_000,
        now: at("2026-11-05T23:00:00Z"),
        lastInboundAt: at("2026-11-05T22:59:00Z"),
      })
    ).toMatchObject({ action: "hold", reason: "quiet_hours" });
  });

  it("gives way to a channel's budget for what the agent thought of itself", () => {
    expect(
      decide({
        kind: "help",
        helpConsented: true,
        helpToday: { all: 0, sameKind: 0 },
        channel: { canSendFreeform: true, consecutiveOutboundLeft: 0 },
      })
    ).toMatchObject({ action: "hold", reason: "channel_budget" });
    expect(
      decide({
        kind: "report",
        channel: { canSendFreeform: true, consecutiveOutboundLeft: 0 },
      }).action
    ).toBe("send");
  });

  it("drops what a channel will not carry at all", () => {
    expect(decide({ channel: { canSendFreeform: false } })).toEqual({
      action: "drop",
      reason: "channel_refuses",
    });
  });
});

describe("a crisis pause", () => {
  it("holds everything until it ends, even what they named a time for", () => {
    const crisisUntil = base.now + 60_000;
    expect(
      decide({ crisisUntil, kind: "reminder", askedForThisTime: true })
    ).toEqual({ action: "hold", until: crisisUntil, reason: "crisis" });
  });

  it("is over when its time is", () => {
    expect(decide({ crisisUntil: base.now - 1 }).action).toBe("send");
  });
});

describe("help the agent thought of itself, on a fake clock", () => {
  const help = (change: Partial<InitiateInput>) =>
    decide({
      kind: "help",
      helpConsented: true,
      helpToday: { all: 0, sameKind: 0 },
      ...change,
    });

  it("never sends without their yes to it, whatever else they agreed to", () => {
    expect(help({ helpConsented: false })).toEqual({
      action: "drop",
      reason: "no_consent",
    });
    // A stop on being messaged first ends it too, and outranks the yes.
    expect(help({ proactiveStopped: true })).toEqual({
      action: "drop",
      reason: "proactive_off",
    });
  });

  it("holds a cap nobody counted, rather than sending past it", () => {
    expect(help({ helpToday: undefined })).toMatchObject({
      action: "hold",
      reason: "daily_cap",
    });
  });

  it("sends two a day at most, and the third waits for the morning", () => {
    expect(help({ helpToday: { all: 1, sameKind: 0 } }).action).toBe("send");
    const third = help({ helpToday: { all: 2, sameKind: 0 } });
    expect(third).toEqual({
      action: "hold",
      reason: "daily_cap",
      until: at("2026-11-06T08:00:00Z"),
    });
  });

  it("holds a second of the same kind the same day", () => {
    expect(help({ helpToday: { all: 1, sameKind: 1 } })).toMatchObject({
      action: "hold",
      reason: "daily_cap",
    });
  });

  it("holds for quiet hours on their clock, even marked as not waiting", () => {
    const night = help({
      now: at("2026-11-05T23:30:00Z"),
      urgent: true,
      askedForThisTime: true,
    });
    expect(night).toEqual({
      action: "hold",
      reason: "quiet_hours",
      until: at("2026-11-06T08:00:00Z"),
    });
    // 07:00 in Mumbai is quiet there, though it is 01:30 in UTC.
    expect(
      help({ now: at("2026-11-06T01:30:00Z"), timezone: "Asia/Kolkata" })
    ).toMatchObject({ action: "hold", reason: "quiet_hours" });
    expect(
      help({ now: at("2026-11-06T04:30:00Z"), timezone: "Asia/Kolkata" }).action
    ).toBe("send");
  });

  it("waits while they are in the middle of something", () => {
    expect(help({ lastInboundAt: at("2026-11-05T19:58:00Z") })).toMatchObject({
      action: "hold",
      reason: "busy",
    });
  });
});

describe("the one nudge", () => {
  it("goes without a yes to help, and not to someone who said no to it", () => {
    expect(decide({ kind: "nudge" }).action).toBe("send");
    expect(decide({ kind: "nudge", helpDeclined: true })).toEqual({
      action: "drop",
      reason: "no_consent",
    });
  });

  it("keeps quiet hours, a stop and the cap like anything we start", () => {
    expect(
      decide({ kind: "nudge", now: at("2026-11-05T23:00:00Z"), urgent: true })
    ).toMatchObject({ action: "hold", reason: "quiet_hours" });
    expect(decide({ kind: "nudge", proactiveStopped: true })).toEqual({
      action: "drop",
      reason: "proactive_off",
    });
    expect(decide({ kind: "nudge", sentToday: 8 })).toMatchObject({
      action: "hold",
      reason: "daily_cap",
    });
  });
});

describe("a line after a moment (EQ5, EQ7, EQ9)", () => {
  const help = {
    kind: "help" as const,
    helpConsented: true,
    helpToday: { all: 0, sameKind: 0 },
    now: at("2026-11-20T15:00:00Z"),
  };
  const moment = { asked: false, checkinsAllowed: true, quietIn: [] };

  it("needs its own yes, never help's", () => {
    expect(
      decide({ ...help, moment: { ...moment, checkinsAllowed: false } })
    ).toEqual({ action: "drop", reason: "no_consent" });
    expect(decide({ ...help, moment })).toEqual({ action: "send" });
    expect(
      decide({
        ...help,
        helpConsented: false,
        moment: { ...moment, checkinsAllowed: true },
      })
    ).toEqual({ action: "send" });
  });

  it("one a day, inside help's two", () => {
    expect(
      decide({ ...help, helpToday: { all: 1, sameKind: 1 }, moment })
    ).toMatchObject({ action: "hold", reason: "daily_cap" });
    expect(
      decide({ ...help, helpToday: { all: 1, sameKind: 0 }, moment })
    ).toEqual({ action: "send" });
  });

  it("one they asked for needs no yes, and a stop of everything still stops it", () => {
    const asked = { ...moment, asked: true, checkinsAllowed: false };
    expect(decide({ ...help, helpConsented: false, moment: asked })).toEqual({
      action: "send",
    });
    expect(decide({ ...help, moment: asked, proactiveStopped: true })).toEqual({
      action: "drop",
      reason: "proactive_off",
    });
  });

  it("keeps quiet hours on every clock it is held to", () => {
    // 15:00 UTC is fine in UTC and 01:00 the next morning in Sydney.
    expect(
      decide({
        ...help,
        moment: { ...moment, quietIn: ["UTC", "Australia/Sydney"] },
      })
    ).toMatchObject({ action: "hold", reason: "quiet_hours" });
    const held = decide({
      ...help,
      moment: { ...moment, quietIn: ["Australia/Sydney"] },
    });
    // Until 08:00 in Sydney.
    expect(held).toEqual({
      action: "hold",
      until: at("2026-11-20T21:00:00Z"),
      reason: "quiet_hours",
    });
  });

  it("lets the founders' evening trial through quiet hours, and nothing else", () => {
    const late = at("2026-11-20T17:45:00Z"); // 23:15 in Mumbai.
    const inMumbai = { ...moment, quietIn: ["Asia/Kolkata"] };
    expect(decide({ ...help, now: late, moment: inMumbai })).toMatchObject({
      action: "hold",
      reason: "quiet_hours",
    });
    expect(
      decide({
        ...help,
        now: late,
        moment: { ...inMumbai, eveningUntil: at("2026-11-20T18:00:00Z") },
      })
    ).toEqual({ action: "send" });
    expect(
      decide({
        ...help,
        now: late,
        helpToday: { all: 2, sameKind: 0 },
        moment: { ...inMumbai, eveningUntil: at("2026-11-20T18:00:00Z") },
      })
    ).toMatchObject({ action: "hold", reason: "daily_cap" });
  });
});

describe("a meeting they declined (EQ41)", () => {
  it("is not one they are sitting in", () => {
    const now = at("2026-11-20T15:30:00Z");
    const meeting = {
      id: "m",
      summary: "Board review",
      start: "2026-11-20T15:00:00Z",
      end: "2026-11-20T16:00:00Z",
      location: undefined,
      description: undefined,
      attendees: ["me@acme.example", "board@else.example"],
      organizer: "board@else.example",
      status: "confirmed",
    };
    expect(inMeetingUntil([meeting], now)).toBe(at("2026-11-20T16:00:00Z"));
    expect(
      inMeetingUntil([{ ...meeting, selfResponse: "declined" }], now)
    ).toBeUndefined();
  });
});

describe("a nudge before a call (B7, PCN1, PCN6)", () => {
  const precall = (change: Partial<InitiateInput>) =>
    decide({
      kind: "precall",
      helpConsented: true,
      precallToday: { sent: 0, cap: 6 },
      ...change,
    });

  it("goes on help's yes, and on nothing else", () => {
    expect(precall({})).toEqual({ action: "send" });
    expect(precall({ helpConsented: false })).toEqual({
      action: "drop",
      reason: "no_consent",
    });
    expect(precall({ proactiveStopped: true })).toEqual({
      action: "drop",
      reason: "proactive_off",
    });
  });

  it("never goes through quiet hours", () => {
    expect(precall({ now: at("2026-11-05T23:00:00Z") })).toMatchObject({
      action: "hold",
      reason: "quiet_hours",
    });
  });

  it("holds at its own cap, at the market's, and when nobody counted", () => {
    expect(precall({ precallToday: { sent: 6, cap: 6 } })).toMatchObject({
      action: "hold",
      reason: "daily_cap",
    });
    expect(precall({ sentToday: 8 })).toMatchObject({
      action: "hold",
      reason: "daily_cap",
    });
    expect(precall({ precallToday: undefined })).toMatchObject({
      action: "hold",
      reason: "daily_cap",
    });
  });

  it("does not count against help's two a day", () => {
    expect(
      decide({
        kind: "help",
        helpConsented: true,
        helpToday: { all: 1, sameKind: 0 },
        sentToday: 5,
      })
    ).toEqual({ action: "send" });
  });
});
