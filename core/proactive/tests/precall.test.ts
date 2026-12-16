/**
 * The nudge before a call, pure (B7, PCN1 to PCN10): which calls, when a look sends one, the plan,
 * their notes, and the warm line. Made-up people, calendars and notes only.
 */
import { describe, expect, it } from "vitest";
import type { CalendarEvent } from "../../ports/calendar";
import type { MeetingNote } from "../../ports/work-apps";
import { helpCopySchema } from "../help";
import { sensitiveKinds } from "../sensitive";
import {
  callOfKey,
  chooseWarm,
  noteFor,
  pointsOf,
  PrecallPlan,
  precallDueNow,
  precallEvents,
  precallText,
  precallWithheldBeforeAsking,
  readsPrecallWorthIt,
  rememberedFor,
  warmLines,
  warmOfKey,
  warmSuffix,
} from "../precall";
import type { PrecallRow, WarmLine } from "../precall";

const copy = helpCopySchema.parse({});
const minute = 60_000;
const timing = {
  leadMinutes: 10,
  earliestMinutes: 12,
  latestMinutes: 8,
  tickMinutes: 2,
  planAheadMinutes: 50,
};
const own = "asha.mehta@acme.example";
const now = Date.parse("2026-11-16T03:30:00Z");

function call(
  id: string,
  startsIn: number,
  change: Partial<CalendarEvent> = {}
): CalendarEvent {
  const start = now + startsIn * minute;
  return {
    id,
    summary: `Call ${id}`,
    start: new Date(start).toISOString(),
    end: new Date(start + 30 * minute).toISOString(),
    location: undefined,
    description: undefined,
    attendees: [own, "neha.rao@northwind.example"],
    organizer: own,
    organizerIsSelf: true,
    status: "confirmed",
    ...change,
  };
}

function row(change: Partial<PrecallRow> = {}): PrecallRow {
  return {
    key: "precall:abc:1",
    prepKey: "prep:abc:1",
    eventId: "e1",
    start: now + 10 * minute,
    title: "Northwind pricing review",
    others: ["neha.rao@northwind.example"],
    recurring: false,
    ...change,
  };
}

describe("which calls get a nudge", () => {
  it("takes calls with someone else or a video link, and never a cancelled, declined, all-day or focus one (KC2)", () => {
    const rows = precallEvents({
      events: [
        call("with-neha", 20),
        call("cancelled", 20, { status: "cancelled" }),
        call("declined", 20, { selfResponse: "declined" }),
        call("solo", 20, { attendees: [], organizer: own }),
        call("solo-video", 20, {
          attendees: [],
          organizer: own,
          videoLink: "https://meet.example/abc",
        }),
        call("focus", 20, { kind: "focus" }),
        call("all-day", 20, { start: "2026-11-16", end: "2026-11-17" }),
        call("too-far", 90),
        call("too-near", 5),
      ],
      now,
      own,
      timing,
    });
    expect(rows.map(({ eventId }) => eventId)).toEqual([
      "with-neha",
      "solo-video",
    ]);
    expect(rows[0]?.others).toEqual(["neha.rao@northwind.example"]);
  });
});

describe("when a look sends one (PCN2)", () => {
  it("lands every start time inside 8 to 12 minutes, at exactly one first look, for a look every 2 or 4 minutes", () => {
    for (const tickMinutes of [1, 2, 4]) {
      const settings = { ...timing, tickMinutes };
      // Starts every 15 seconds across two hours, against looks on the clock's own minutes.
      for (let offset = 0; offset < 120 * minute; offset += 15_000) {
        const start = now + 60 * minute + offset;
        const looks: number[] = [];
        for (
          let at = now - (now % (tickMinutes * minute));
          at < start;
          at += tickMinutes * minute
        ) {
          if (precallDueNow(start, at, settings)) looks.push(start - at);
        }
        const [first] = looks;
        expect(first, `start +${String(offset)} ms`).toBeDefined();
        expect(first).toBeGreaterThanOrEqual(8 * minute);
        expect(first).toBeLessThanOrEqual(12 * minute);
      }
    }
  });
});

describe("the plan", () => {
  it("drops a call the next sweep no longer reads, so a cancelled one gets nothing", () => {
    const plan = new PrecallPlan();
    const person = {
      userId: "u1",
      market: "in",
      conversationId: "c1",
      zone: "Asia/Kolkata",
      subject: "s1",
    };
    const first = precallEvents({
      events: [call("a", 20), call("b", 30)],
      now,
      own,
      timing,
    });
    plan.plan(person, first);
    for (const each of first) plan.settleVerdict("u1", each.key, "yes");
    // Later, "b" was cancelled: the sweep's read leaves it out.
    plan.plan(
      person,
      precallEvents({
        events: [call("a", 20), call("b", 30, { status: "cancelled" })],
        now,
        own,
        timing,
      })
    );
    expect(plan.size).toBe(1);
    expect(plan.unasked("u1")).toEqual([]);
    const due = plan.due(now + 10 * minute, timing);
    expect(due.map(({ row: each }) => each.eventId)).toEqual(["a"]);
  });

  it("sends nothing Jev said no to", () => {
    const plan = new PrecallPlan();
    const person = {
      userId: "u1",
      market: "in",
      conversationId: "c1",
      zone: "UTC",
      subject: "s1",
    };
    const rows = precallEvents({ events: [call("a", 20)], now, own, timing });
    plan.plan(person, rows);
    plan.settleVerdict("u1", rows[0]?.key ?? "", "no");
    expect(plan.due(now + 10 * minute, timing)).toEqual([]);
  });
});

const answers = (worth: number, health = 0) => [
  { id: "worth_interrupting_now", value: worth >= 0.5, probability: worth },
  ...sensitiveKinds.map((id) => {
    const chance = id === "about_health" ? health : 0.01;
    return { id, value: chance >= 0.5, probability: chance };
  }),
];

describe("Jev's gate (KC1)", () => {
  it("needs a clear yes and nothing sensitive, failing closed", () => {
    expect(readsPrecallWorthIt(row(), now, answers(0.9))).toBe(true);
    // A sensitive answer missing is no answer: withheld.
    expect(readsPrecallWorthIt(row(), now, answers(0.9).slice(0, 1))).toBe(
      false
    );
    expect(readsPrecallWorthIt(row(), now, answers(0.4))).toBe(false);
    expect(readsPrecallWorthIt(row(), now, answers(0.9, 0.8))).toBe(false);
  });

  it("withholds a health title or an empty one before any call", () => {
    expect(
      precallWithheldBeforeAsking(row({ title: "Therapy session" }), now)
    ).toBe(true);
    expect(precallWithheldBeforeAsking(row({ title: " " }), now)).toBe(true);
    expect(precallWithheldBeforeAsking(row(), now)).toBe(false);
  });
});

describe("their notes (PCN9)", () => {
  const notes: MeetingNote[] = [
    {
      id: "n-old",
      title: "Northwind intro",
      startedAt: "2026-10-01T05:00:00Z",
      attendees: ["Asha Mehta", "Neha Rao"],
      url: undefined,
    },
    {
      id: "n-new",
      title: "Pricing follow-up",
      startedAt: "2026-11-09T05:00:00Z",
      attendees: ["Asha Mehta", "Neha Rao"],
      url: undefined,
    },
    {
      id: "n-other",
      title: "Board prep",
      startedAt: "2026-11-12T05:00:00Z",
      attendees: ["Asha Mehta", "Ravi Iyer"],
      url: undefined,
    },
  ];

  it("finds their newest note with someone from the call, and never one only they were in", () => {
    expect(noteFor({ notes, row: row(), now, own })?.id).toBe("n-new");
    const withRavi = row({
      others: ["kiran.shah@other.example"],
      title: "Hiring sync",
    });
    expect(noteFor({ notes, row: withRavi, now, own })).toBeUndefined();
  });

  it("finds one by its title when the names say nothing", () => {
    const board = row({ others: [], title: "Board prep" });
    expect(noteFor({ notes, row: board, now, own })?.id).toBe("n-other");
  });

  it("takes two action items, or the summary's first sentence", () => {
    expect(
      pointsOf({
        summary: "We agreed.",
        actionItems: [
          "Send Neha the revised quote",
          "Confirm the start date",
          "x",
        ],
      })
    ).toEqual(["Send Neha the revised quote", "Confirm the start date"]);
    expect(
      pointsOf({
        summary: "Neha wants a 12-month term. Then lunch.",
        actionItems: [],
      })
    ).toEqual(["Neha wants a 12-month term"]);
  });

  it("finds a memory line naming someone in it, and never a health one", () => {
    expect(
      rememberedFor({
        lines: ["Neha Rao has a daughter starting school", "Likes oat milk"],
        row: row(),
        own,
        readsAsHealth: () => false,
      })
    ).toBe("Neha Rao has a daughter starting school");
    expect(
      rememberedFor({
        lines: ["Neha Rao is recovering from surgery"],
        row: row(),
        own,
        readsAsHealth: (text) => text.includes("surgery"),
      })
    ).toBeUndefined();
  });
});

describe("the words", () => {
  const closed = (title: string) =>
    new Set([
      copy.precallWarmLuck,
      copy.precallWarmBest.replace("{{title}}", title),
      copy.precallWarmHope,
    ]);

  it("puts their note in the nudge when there is one", () => {
    const { text, warm } = precallText({
      row: row(),
      now,
      copy,
      briefWent: false,
      note: {
        title: "Pricing follow-up",
        points: ["Send Neha the revised quote"],
      },
      open: [],
    });
    expect(text).toBe(
      "Northwind pricing review in 10 minutes.\nFrom your notes on Pricing follow-up: Send Neha the revised quote"
    );
    expect(warm).toBeUndefined();
  });

  it("with no notes, says the call and one line from the closed set", () => {
    const { text, warm } = precallText({
      row: row(),
      now,
      copy,
      briefWent: false,
      open: [],
    });
    // The wish that names the call leads, with the time (FDY8); the others follow the head.
    const allowed =
      warm === "best"
        ? ["All the best with Northwind pricing review in 10 minutes"]
        : [...closed("Northwind pricing review")].map(
            (line) => `Northwind pricing review in 10 minutes. ${line}`
          );
    expect(allowed).toContain(text);
    expect(warm).not.toBe("forget");
    expect(text).not.toMatch(/[!\u{1F300}-\u{1FAFF}]/u);
  });

  it("with the brief gone already, is one line: an item not to forget, or a warm one (PCN5)", () => {
    const withItem = precallText({
      row: row(),
      now,
      copy,
      briefWent: true,
      note: {
        title: "Pricing follow-up",
        points: ["Send Neha the revised quote"],
      },
      open: [],
    });
    expect(withItem.text).toBe("Don't forget to send Neha the revised quote");
    expect(withItem.text.split("\n")).toHaveLength(1);
    const plain = precallText({
      row: row(),
      now,
      copy,
      briefWent: true,
      open: [],
    });
    expect(plain.text.split("\n")).toHaveLength(1);
    expect(closed("Northwind pricing review").has(plain.text)).toBe(true);
  });

  it("never sends the same warm line twice in a row to one person, over 200 calls (PCN7)", () => {
    let last: WarmLine | undefined;
    const counts = new Map<WarmLine, number>();
    for (let index = 0; index < 200; index += 1) {
      const item = index % 3 === 0 ? "the deck" : undefined;
      const warm = chooseWarm({
        key: `precall:k${String(index)}:1`,
        last,
        item,
      });
      expect(warm).not.toBe(last);
      // "Don't forget" only ever with something to not forget.
      expect(warm !== "forget" || item !== undefined).toBe(true);
      counts.set(warm, (counts.get(warm) ?? 0) + 1);
      last = warm;
    }
    expect([...counts.keys()].toSorted()).toEqual([...warmLines].toSorted());
  });

  it("keys the warm line on the ledger and reads it back, and the call whichever went", () => {
    for (const line of warmLines) {
      const key = `precall:abc:1${warmSuffix(line)}`;
      expect(warmOfKey(key)).toBe(line);
      expect(callOfKey(key)).toBe("precall:abc:1");
    }
    expect(callOfKey(`precall:abc:1${warmSuffix(undefined)}`)).toBe(
      "precall:abc:1"
    );
  });
});
