/**
 * The nudge before a call, through the real planner and dispatcher (B7, PCN1 to PCN10), on a fake
 * clock over a 30-call day in Kolkata. The sweep's plan, Jev's gate, the ledger's reads, Granola and
 * the send are stood in for at their boundaries; the send applies the real `decideInitiate`, so
 * quiet hours, help's yes and both caps are the product's own. Made-up people, calls and notes only.
 */
import { seedRegistry } from "@tests/helpers/prompts";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CalendarEvent } from "@core/ports/calendar";
import type { DecideAnswer, DecideQuestion } from "@core/ports/llm";
import { dayStartOf, decideInitiate } from "@core/proactive/decide";
import type { ProactiveKind } from "@core/proactive/decide";
import { prepKeyOf, precallKeyOf } from "@core/proactive/help";
import {
  callOfKey,
  precallSettingsSchema,
  warmOfKey,
} from "@core/proactive/precall";
import type { PrecallSettings } from "@core/proactive/precall";
import type * as Client from "@agent/lib/google-workspace/client";
import type * as Settings from "@config/settings";
import type * as Database from "@db";

interface Sent {
  readonly userId: string;
  readonly key: string;
  readonly at: number;
  readonly text: string;
}
interface FixtureNote {
  readonly id: string;
  readonly title: string;
  readonly startedAt: string;
  readonly attendees: readonly string[];
  readonly url: undefined;
}
interface Seen {
  now: number;
  ledger: Sent[];
  calendarCalls: number;
  notesCalls: number;
  asked: number;
  /** The settings the code reads, as shipped unless a test changes them. */
  precall: PrecallSettings;
  marketCap: number;
  notes: FixtureNote[];
}
const out = vi.hoisted((): Seen => ({
  now: 0,
  ledger: [],
  calendarCalls: 0,
  notesCalls: 0,
  asked: 0,
  precall: {
    enabled: { internal: true, otherwise: true },
    leadMinutes: 10,
    earliestMinutes: 12,
    latestMinutes: 8,
    tickMinutes: 2,
    planAheadMinutes: 50,
    dailyMost: 6,
    asksPerSweep: 6,
    notesBackDays: 60,
    notesMost: 30,
    readLimitMs: 4000,
  },
  marketCap: 8,
  notes: [],
}));

vi.mock("@config/settings", async (importOriginal) => {
  const actual = await importOriginal<typeof Settings>();
  // On here at every status: the market's own status (it stands at waitlist in the file) is not
  // what these cases are about; tests/agent/proactive/switches-by-status.test.ts is (FON1).
  Object.assign(out.precall, actual.precallNudge, {
    enabled: { internal: true, otherwise: true },
  });
  return { ...actual, precallNudge: out.precall };
});

/** Jev, scripted: a standup is routine, a divorce lawyer is legal, the rest are worth a nudge. */
function answerFor(question: DecideQuestion, state: string): DecideAnswer {
  const chance =
    question.id === "worth_interrupting_now"
      ? state.includes("standup")
        ? 0.2
        : 0.9
      : question.id === "about_legal" && state.includes("Divorce")
        ? 0.9
        : 0.01;
  return { id: question.id, value: chance >= 0.5, probability: chance };
}

vi.mock("@compose/production", async () => {
  const { default: base } = await import("@config/control-plane");
  const india = base.markets.in;
  if (!india) throw new Error("No market in.");
  const plane = {
    ...base,
    markets: {
      ...base.markets,
      in: { ...india, features: { ...india.features, proactiveHelp: true } },
    },
  };
  const stack = {
    available: async () => true,
    calendar: {
      listEvents: async () => {
        out.calendarCalls += 1;
        return [];
      },
    },
    meetingNotes: {
      list: async () => {
        out.notesCalls += 1;
        return out.notes;
      },
      read: async (request: { noteId: string }) => {
        out.notesCalls += 1;
        const note = out.notes.find(({ id }) => id === request.noteId);
        if (!note) throw new Error("no such note");
        return {
          note,
          summary: "Neha wants a 12-month term.",
          actionItems: ["Send Neha the revised quote"],
        };
      },
    },
    llm: {
      decide: async (request: {
        questions: readonly DecideQuestion[];
        input: readonly { content: readonly { text: string }[] }[];
      }) => {
        out.asked += 1;
        const state = request.input[0]?.content[0]?.text ?? "";
        return {
          answers: request.questions.map((each) => answerFor(each, state)),
          usage: { inputTokens: 0, outputTokens: 0 },
        };
      },
    },
  };
  return {
    productionComposition: {
      // The real registry on its deployed seeds: questions are worded as production words them.
      get prompts() {
        return seedRegistry;
      },
      source: { effective: async () => ({ plane }) },
      stackFor: () => stack,
    },
  };
});

vi.mock("@db", () => ({ db: {} }));
vi.mock("@db/services/memory-page", () => ({
  memoryDayOf: async () => "2026-11-16",
  memoryOfPerson: async () => [],
}));
vi.mock("@db/services/proactive-help", () => ({
  helpSaidTo: async (
    _database: typeof Database.db,
    input: { userId: string }
  ) =>
    new Set(
      out.ledger
        .filter(
          (each) =>
            each.userId === input.userId &&
            each.key.startsWith("proactive:help:")
        )
        .map(({ key }) => key.slice("proactive:help:".length))
    ),
  precallSaidTo: async (
    _database: typeof Database.db,
    input: { userId: string }
  ) =>
    out.ledger
      .filter(
        (each) =>
          each.userId === input.userId &&
          each.key.startsWith("proactive:precall:")
      )
      .toReversed()
      .map(({ key }) => key.slice("proactive:".length)),
}));
/** Their account, stood in for: the call runs on the stack it was handed, with a made-up token. */
const onConnectedAccount: typeof Client.onConnectedAccount = async (input) =>
  input.execute(input.stack, { accessToken: "made-up" }, input.ctl());
vi.mock("@agent/lib/google-workspace/client", () => ({ onConnectedAccount }));
vi.mock("@agent/lib/proactive/busy", () => ({
  ownAddressOf: async () => "asha.mehta@acme.example",
}));
vi.mock("@agent/lib/proactive/prep", () => ({ openWith: async () => [] }));
vi.mock("@agent/lib/messaging/trace", () => ({
  logFailure: () => undefined,
  traceMetric: () => undefined,
}));
vi.mock("@agent/lib/messaging/proactive", async () => {
  const { default: base } = await import("@config/control-plane");
  const { precallNudge } = await import("@config/settings");
  return {
    reachPerson: async (request: {
      kind: ProactiveKind;
      conversationId: string;
      key: string;
      text: string;
    }) => {
      const userId = request.conversationId.replace(/^chat-/u, "");
      const key = `proactive:${request.key}`;
      if (out.ledger.some((each) => each.key === key))
        return { outcome: "sent" };
      const timezone = "Asia/Kolkata";
      const dayStart = dayStartOf({ timezone, now: out.now });
      const today = out.ledger.filter(
        (each) => each.userId === userId && each.at >= dayStart
      );
      const decision = decideInitiate({
        kind: request.kind,
        now: out.now,
        askedForThisTime: false,
        quietHours: base.markets.in?.proactive.quietHours ?? {
          start: "21:00",
          end: "08:00",
        },
        timezone,
        withdrawn: false,
        proactiveStopped: false,
        helpConsented: true,
        precallToday: {
          sent: today.filter(({ key: each }) =>
            each.startsWith("proactive:precall:")
          ).length,
          cap: precallNudge.dailyMost,
        },
        promotionalOptIn: false,
        promotional: "off",
        sentToday: today.length,
        dailyCap: out.marketCap,
      });
      if (decision.action !== "send") return decision;
      out.ledger.push({ userId, key, at: out.now, text: request.text });
      return { outcome: "sent" };
    },
  };
});

const { dispatchPrecall, planPrecall } =
  await import("@agent/lib/proactive/precall");
const { default: plane } = await import("@config/control-plane");
const { precallNudge } = await import("@config/settings");
const shippedMost = precallNudge.dailyMost;

const minute = 60_000;
const zone = "Asia/Kolkata";
// Midnight on Monday 16 November in Kolkata, in UTC.
const midnight = Date.parse("2026-11-15T18:30:00Z");
const local = (hours: number, minutes = 0) =>
  midnight + (hours * 60 + minutes) * minute;

type Role =
  | "call"
  | "cancelled"
  | "declined"
  | "solo"
  | "standup"
  | "therapy"
  | "divorce"
  | "neha"
  | "briefed";

function roleOf(index: number): Role {
  if (index === 4) return "therapy";
  if (index === 8) return "standup";
  if (index === 12) return "solo";
  if (index === 15) return "divorce";
  if (index === 10 || index === 21) return "neha";
  if (index === 17) return "briefed";
  if (index % 10 === 3) return "cancelled";
  if (index % 10 === 6) return "declined";
  return "call";
}

/** Thirty calls from 06:00 to 22:55, one every 35 minutes, of every role the gates read. */
function dayOf(): readonly (CalendarEvent & { role: Role })[] {
  return Array.from({ length: 30 }, (_, index) => {
    const role = roleOf(index);
    const start = local(6) + index * 35 * minute;
    const other =
      role === "neha"
        ? "neha.rao@northwind.example"
        : `p${String(index)}@client${String(index)}.example`;
    return {
      id: `ev-${String(index)}`,
      role,
      summary:
        role === "therapy"
          ? "Therapy session"
          : role === "standup"
            ? "Daily standup"
            : role === "divorce"
              ? "Divorce lawyer consult"
              : role === "neha"
                ? "Northwind pricing review"
                : `Client call ${String(index)}`,
      start: new Date(start).toISOString(),
      end: new Date(start + 30 * minute).toISOString(),
      location: undefined,
      description: undefined,
      attendees: role === "solo" ? [] : ["asha.mehta@acme.example", other],
      organizer: "asha.mehta@acme.example",
      organizerIsSelf: true,
      status: role === "cancelled" ? "cancelled" : "confirmed",
      selfResponse: role === "declined" ? "declined" : "accepted",
      recurring: role === "standup",
    };
  });
}

function clockOf(text: string) {
  const [hours = "0", minutes = "0"] = text.split(":");
  return Number(hours) * 60 + Number(minutes);
}

/** Whether quiet hours (21:00 to 08:00 there) hold a line at this moment. */
function quietAt(at: number) {
  const { start, end } = plane.markets.in?.proactive.quietHours ?? {
    start: "21:00",
    end: "08:00",
  };
  const minutes = Math.floor((at - midnight) / minute) % (24 * 60);
  return minutes >= clockOf(start) || minutes < clockOf(end);
}

/** The day on the fake clock: a sweep every quarter hour, a look every `tickMinutes`. */
async function runDay(userId: string) {
  const events = dayOf();
  const person = {
    userId,
    market: "in",
    conversationId: `chat-${userId}`,
    zone,
    subject: `subject-${userId}`,
  };
  const briefed = events.find(({ role }) => role === "briefed");
  const lookCalendarCalls: number[] = [];
  for (let at = local(5); at <= local(23, 59); at += minute) {
    out.now = at;
    const sinceMidnight = Math.round((at - midnight) / minute);
    if (briefed && at === Date.parse(briefed.start) - 25 * minute) {
      // The 20 to 35 minute brief went for this one, as the sweep sends it.
      out.ledger.push({
        userId,
        key: `proactive:help:${prepKeyOf(briefed.id, Date.parse(briefed.start))}`,
        at,
        text: "brief",
      });
    }
    if (sinceMidnight % 15 === 0) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- The clock runs in order.
      await planPrecall({ person, events, plane: await planeNow(), now: at });
    }
    if (sinceMidnight % precallNudge.tickMinutes === 0) {
      const before = out.calendarCalls;
      // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
      await dispatchPrecall(at);
      lookCalendarCalls.push(out.calendarCalls - before);
    }
  }
  const sent = out.ledger.filter(
    (each) =>
      each.userId === userId && each.key.startsWith("proactive:precall:")
  );
  return { events, sent, lookCalendarCalls };
}

async function planeNow() {
  const { productionComposition } = await import("@compose/production");
  return (await productionComposition.source.effective()).plane;
}

const gated: ReadonlySet<Role> = new Set([
  "cancelled",
  "declined",
  "solo",
  "standup",
  "therapy",
  "divorce",
]);

function eligibleOf(events: ReturnType<typeof dayOf>) {
  return events.filter(
    (event) =>
      !gated.has(event.role) &&
      !quietAt(Date.parse(event.start) - precallNudge.leadMinutes * minute)
  );
}

beforeEach(() => {
  out.ledger = [];
  out.calendarCalls = 0;
  out.notesCalls = 0;
  out.asked = 0;
  out.precall.dailyMost = shippedMost;
  out.marketCap = 8;
  out.notes = [
    {
      id: "note-neha",
      title: "Pricing follow-up",
      startedAt: "2026-11-09T05:00:00Z",
      attendees: ["Asha Mehta", "Neha Rao"],
      url: undefined,
    },
  ];
});

describe("the settings", () => {
  it("are valid, and the dispatcher's cron looks as often as they say", () => {
    expect(precallSettingsSchema.safeParse({ ...precallNudge }).success).toBe(
      true
    );
    const schedule = readFileSync(
      join(import.meta.dirname, "../../../agent/schedules/precall.ts"),
      "utf8"
    );
    expect(schedule).toContain(
      `cron: "*/${String(precallNudge.tickMinutes)} * * * *"`
    );
  });
});

describe("a 30-call day on a fake clock", () => {
  it("with the caps lifted, every eligible call gets one nudge 8 to 12 minutes before, and nothing else gets one", async () => {
    out.precall.dailyMost = 30;
    out.marketCap = 40;
    const { events, sent, lookCalendarCalls } = await runDay("lifted");
    const eligible = eligibleOf(events);
    const byCall = new Map<string, Sent[]>();
    for (const each of sent) {
      const call = callOfKey(each.key.slice("proactive:".length));
      byCall.set(call, [...(byCall.get(call) ?? []), each]);
    }
    // 0 duplicates: one row per call on the ledger.
    expect([...byCall.values()].every((rows) => rows.length === 1)).toBe(true);
    expect(byCall.size).toBe(eligible.length);
    for (const event of eligible) {
      const start = Date.parse(event.start);
      const [nudge] = byCall.get(precallKeyOf(event.id, start)) ?? [];
      expect(nudge).toBeDefined();
      const lead = start - (nudge?.at ?? 0);
      expect(lead).toBeGreaterThanOrEqual(8 * minute);
      expect(lead).toBeLessThanOrEqual(12 * minute);
    }
    // Cancelled, declined, sensitive, routine, solo and quiet-hour calls: 0 nudges.
    for (const event of events.filter((each) => !eligible.includes(each))) {
      expect(byCall.has(precallKeyOf(event.id, Date.parse(event.start)))).toBe(
        false
      );
    }
    // Cached reads only: the dispatcher made 0 calendar calls on every look.
    expect(lookCalendarCalls.length).toBeGreaterThan(500);
    expect(lookCalendarCalls.every((calls) => calls === 0)).toBe(true);
    expect(out.calendarCalls).toBe(0);
    console.info(
      `lifted: ${String(events.length)} calls, ${String(eligible.length)} eligible, ${String(sent.length)} nudges, leads ${[
        ...new Set(
          sent.map((each) => {
            const call = callOfKey(each.key.slice("proactive:".length));
            const event = events.find(
              (one) => precallKeyOf(one.id, Date.parse(one.start)) === call
            );
            return (Date.parse(event?.start ?? "") - each.at) / minute;
          })
        ),
      ].join(",")} min, ${String(lookCalendarCalls.length)} looks`
    );
  });

  it("puts their Granola note in for the same people, and a closed-set line where there is none", async () => {
    out.precall.dailyMost = 30;
    out.marketCap = 40;
    const { events, sent } = await runDay("notes");
    const textOf = (role: Role) =>
      events
        .filter((each) => each.role === role)
        .map(
          (event) =>
            sent.find(
              (each) =>
                callOfKey(each.key.slice("proactive:".length)) ===
                precallKeyOf(event.id, Date.parse(event.start))
            )?.text
        );
    for (const text of textOf("neha")) {
      expect(text).toContain(
        "From your notes on Pricing follow-up: Send Neha the revised quote"
      );
    }
    const closed =
      /^(?:Client call \d+ in \d+ minutes\. (?:Good luck for the call|Hope it goes well)|All the best with Client call \d+ in \d+ minutes)$/u;
    const plain = textOf("call").filter((text) => text !== undefined);
    expect(plain.length).toBeGreaterThan(5);
    for (const text of plain) expect(text).toMatch(closed);
  });

  it("is one line when the brief already went: at most 1 extra line", async () => {
    out.precall.dailyMost = 30;
    out.marketCap = 40;
    const { events, sent } = await runDay("briefed");
    const event = events.find(({ role }) => role === "briefed");
    const nudge = sent.find(
      (each) =>
        callOfKey(each.key.slice("proactive:".length)) ===
        precallKeyOf(event?.id ?? "", Date.parse(event?.start ?? ""))
    );
    expect(nudge?.text.split("\n")).toHaveLength(1);
    expect(nudge?.text).toMatch(
      /^(?:Good luck for the call|All the best with Client call 17|Hope it goes well)$/u
    );
  });

  it("never sends the same warm line twice in a row to one person", async () => {
    out.precall.dailyMost = 30;
    out.marketCap = 40;
    out.notes = [];
    const { sent } = await runDay("warm");
    const lines = sent.map((each) => warmOfKey(each.key));
    expect(lines.length).toBeGreaterThan(10);
    for (let index = 1; index < lines.length; index += 1) {
      expect(lines[index]).not.toBe(lines[index - 1]);
    }
  });

  it("as shipped, holds to its own cap of 6 a day, each still 8 to 12 minutes before, and none late", async () => {
    const { events, sent } = await runDay("shipped");
    const eligible = eligibleOf(events);
    expect(sent).toHaveLength(precallNudge.dailyMost);
    const firstSix = eligible.slice(0, precallNudge.dailyMost);
    sent.forEach((each, index) => {
      const event = firstSix[index];
      expect(callOfKey(each.key.slice("proactive:".length))).toBe(
        precallKeyOf(event?.id ?? "", Date.parse(event?.start ?? ""))
      );
      const lead = Date.parse(event?.start ?? "") - each.at;
      expect(lead).toBeGreaterThanOrEqual(8 * minute);
      expect(lead).toBeLessThanOrEqual(12 * minute);
    });
    console.info(
      `shipped: ${String(eligible.length)} eligible, ${String(sent.length)} sent, Jev asks ${String(out.asked)}`
    );
  });
});
