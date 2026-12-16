/**
 * One line after something that mattered, through the sweep, on real SQL with the tree's schema
 * (EQ40 to EQ49; plan sections 3.1 to 3.5 and 3.7). The real `reachPerson` decides, with the
 * channel, the ledger, the quick request and the send stood in for at their boundaries, and a
 * calendar read through the real Google adapter against a fake Google in Google's wire format.
 *
 * Every person here lives on a clock where it is 14:xx now, whatever time the run starts, so the
 * same evening is open: a moment that ended at 12:00 their time has its line due.
 * Made-up people, calendars and words only.
 */
import { seedRegistry } from "@tests/helpers/prompts";
import { PGlite } from "@electric-sql/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import * as Database from "@db";
import type * as Settings from "@config/settings";
import type { DecideAnswer, DecideQuestion } from "@core/ports/llm";
import type { MetricLabels } from "@core/ports/telemetry";
import { sensitiveKinds } from "@core/proactive/sensitive";
import { eqDayCounts } from "@db/schema/eq";
import {
  channelIdentities,
  conversationMessages,
  memoryDocuments,
} from "@db/schema/messaging";
import { workspaceMemberships, workspaces } from "@db/schema/workspaces";
import {
  ensureConversation,
  provisionChannelIdentity,
  storeInboundMessage,
} from "@db/services/messaging";
import { recordConsent } from "@db/services/rights";
import { accessScopeForUser } from "@shared/identity/access-scope";
import { subjectHash } from "@shared/identity/subject-hash";
import { applyTreeSchema } from "../../helpers/living-world";

interface Said {
  readonly conversationId: string;
  readonly key: string;
  readonly body: string;
}
interface Point {
  readonly name: string;
  readonly labels: MetricLabels;
}
/** What the scripted quick request answers a question with: how likely a yes, or a choice. */
type Scripted =
  | { readonly chance: number }
  | { readonly choice: string }
  | undefined;
/** An event as Google's `events.list` sends one. */
interface WireEvent {
  readonly id: string;
  readonly status: string;
  readonly summary: string;
  readonly start: { readonly dateTime: string; readonly timeZone?: string };
  readonly end: { readonly dateTime: string; readonly timeZone?: string };
  readonly organizer: { readonly email: string; readonly self?: boolean };
  readonly attendees: readonly {
    readonly email: string;
    readonly self?: boolean;
    readonly responseStatus: string;
  }[];
  readonly eventType: string;
  readonly visibility: string;
  readonly recurringEventId?: string;
}
interface Seen {
  said: Said[];
  points: Point[];
  asked: (readonly DecideQuestion[])[];
  answer: (id: string) => Scripted;
  googleEvents: readonly WireEvent[];
  googleQueries: string[];
  status: string;
}
const out = vi.hoisted((): Seen => ({
  said: [],
  points: [],
  asked: [],
  answer: () => undefined,
  googleEvents: [],
  googleQueries: [],
  status: "internal",
}));

// The lines before an event are on at `internal`, as shipped (FON1), where these cases stand.
vi.mock("@config/settings", async (importOriginal) => {
  const actual = await importOriginal<typeof Settings>();
  return {
    ...actual,
    beforeMoments: {
      ...actual.beforeMoments,
      enabled: { internal: true, otherwise: false },
    },
  };
});

vi.mock("@compose/production", async () => {
  const { default: base } = await import("@config/control-plane");
  const india = base.markets.in;
  if (!india) throw new Error("No market in.");
  const planeNow = () => ({
    ...base,
    markets: {
      ...base.markets,
      in: {
        ...india,
        status: out.status,
        features: {
          ...india.features,
          proactiveHelp: true,
          momentFollowUps: true,
        },
      },
    },
  });
  return {
    productionComposition: {
      // The real registry on its deployed seeds: questions are worded as production words them.
      get prompts() {
        return seedRegistry;
      },
      source: { effective: async () => ({ plane: planeNow() }) },
      stackFor: () => ({
        channel: {
          policy: async () => ({
            canSendFreeform: true,
            budget: { consecutiveOutboundLeft: 10 },
            lineHealth: "ok",
          }),
        },
        available: async (port: string) => port === "calendar",
        llm: {
          decide: async (request: {
            readonly questions: readonly DecideQuestion[];
          }) => {
            out.asked.push(request.questions);
            return {
              answers: request.questions.flatMap((question): DecideAnswer[] => {
                const scripted = out.answer(question.id);
                if (scripted === undefined) return [];
                return "choice" in scripted
                  ? [
                      {
                        id: question.id,
                        value: scripted.choice,
                        options: { [scripted.choice]: 0.9 },
                      },
                    ]
                  : [
                      {
                        id: question.id,
                        value: scripted.chance >= 0.5,
                        probability: scripted.chance,
                      },
                    ];
              }),
              usage: {},
            };
          },
        },
      }),
      ledger: { record: async () => undefined, require: async () => undefined },
      internalSubjects: () => ({ hashes: new Set<string>(), issues: [] }),
    },
  };
});
vi.mock("@agent/lib/messaging/delivery", () => ({
  sendOwed: async (input: Said) => {
    out.said.push(input);
    return "landed";
  },
}));
vi.mock("@agent/lib/usage/count", () => ({ countUsage: () => undefined }));
vi.mock("@agent/lib/messaging/trace", async (original) => ({
  ...(await original<object>()),
  logFailure: () => undefined,
  auditLater: () => undefined,
  newTraceId: () => "trace-follow-up",
  closeTraceWithoutTurn: () => undefined,
  traceMetric: (name: string, _value: number, labels: MetricLabels) => {
    out.points.push({ name, labels });
  },
}));
vi.mock("@agent/lib/google-workspace/client", async (original) => {
  const { createGoogleCalendarPort: port } =
    await import("@adapters/calendar/google-calendar/port");
  const calendar = port({
    env: {},
    now: () => Date.now(),
    routeFor: () => ({ model: "none" }),
    // A fake Google in Google's own wire format: `events.list` answers with `items`.
    fetch: async (input: string | URL | Request) => {
      out.googleQueries.push(
        String(input instanceof Request ? input.url : input)
      );
      return Response.json({ items: out.googleEvents });
    },
  });
  return {
    ...(await original<object>()),
    onGoogleAccount: async <T>(input: {
      readonly execute: (
        gated: { readonly calendar: typeof calendar },
        access: { readonly accessToken: string },
        ctl: { readonly market: string; readonly signal: AbortSignal }
      ) => Promise<T>;
    }) =>
      input.execute(
        { calendar },
        { accessToken: "ya29.fake" },
        {
          market: "in",
          signal: AbortSignal.timeout(5000),
        }
      ),
  };
});

const client = new PGlite();
const database = drizzle(client);
const { offerHelp } = await import("@agent/lib/proactive/help");
const { followUpOne } = await import("@agent/lib/proactive/follow-ups");
const { helpCopySchema } = await import("@core/proactive/help");

vi.setConfig({ testTimeout: 30_000, hookTimeout: 120_000 });

beforeAll(async () => {
  await applyTreeSchema(client, database);
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
});
afterAll(async () => {
  await client.close();
});
beforeEach(() => {
  out.said = [];
  out.points = [];
  out.asked = [];
  out.googleEvents = [];
  out.googleQueries = [];
  out.status = "internal";
  out.answer = clear;
});

const hourMs = 60 * 60_000;

/** A clock where it is 14:xx now, as an IANA zone: Etc/GMT-3 is three hours ahead of UTC. */
function afternoonZone() {
  const utcHour = new Date().getUTCHours();
  let offset = 14 - utcHour;
  if (offset < -12) offset += 24;
  if (offset > 14) offset -= 24;
  return offset === 0
    ? "Etc/GMT"
    : offset > 0
      ? `Etc/GMT-${String(offset)}`
      : `Etc/GMT+${String(-offset)}`;
}

function localDay(zone: string, at = Date.now()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: zone }).format(at);
}

/** The instant a clock in `zone` reads `clock` today. */
function todayAt(zone: string, clock: string) {
  const [hours = 0, minutes = 0] = clock.split(":").map(Number);
  const now = Date.now();
  const read = new Intl.DateTimeFormat("en-GB", {
    timeZone: zone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const hourNow = Number(read.find(({ type }) => type === "hour")?.value);
  const minuteNow = Number(read.find(({ type }) => type === "minute")?.value);
  return now - ((hourNow - hours) * 60 + (minuteNow - minutes)) * 60_000;
}

/** Every question clear: a friend would ask, nothing told, no hard news, nothing sensitive. */
function clear(id: string): Scripted {
  if (id === "friend_would_ask") return { chance: 0.92 };
  if (id === "already_told" || id === "recent_hard_news") {
    return { chance: 0.03 };
  }
  if (id === "occasion_kind") return { choice: "launch" };
  return sensitiveKinds.some((kind) => kind === id)
    ? { chance: 0.02 }
    : undefined;
}

/** An instant as Google writes one. */
function wireTime(at: number) {
  return new Date(at).toISOString().replace(".000Z", "Z");
}

let count = 0;
let events = 0;

async function someone(change: {
  readonly zone?: string | null;
  readonly country?: string | null;
  readonly checkins?: boolean;
  readonly wroteHoursAgo?: number;
  readonly memory?: (zone: string) => string;
}) {
  count += 1;
  const externalId = String(81_000 + count);
  const zone = change.zone === undefined ? afternoonZone() : change.zone;
  const { identity } = await provisionChannelIdentity(database, {
    channel: "telegram",
    externalId,
    market: "in",
    timezone: zone ?? undefined,
    timezoneSource: "stated",
    method: "channel_sender",
    syntheticEmail: `follow-${String(count)}@channel.invalid`,
  });
  await database
    .update(channelIdentities)
    .set({
      ageStatus: "adult",
      country: change.country === undefined ? "IN" : change.country,
    })
    .where(eq(channelIdentities.externalId, externalId));
  const conversationId = await ensureConversation(database, {
    channel: "telegram",
    providerConversationId: externalId,
    userId: identity.userId,
    market: "in",
  });
  const subject = subjectHash("telegram", externalId);
  if (change.checkins !== false) {
    await recordConsent(database, {
      subjectHash: subject,
      channel: "telegram",
      market: "in",
      scope: "checkins",
      action: "given",
      source: "natural_language",
      template: "decision.EQ7",
    });
  }
  events += 1;
  const stored = await storeInboundMessage(database, {
    conversationId,
    channel: "telegram",
    providerEventId: `follow-event-${String(events)}`,
    providerMessageId: `follow-message-${String(events)}`,
    body: "big day tomorrow, wish me luck",
  });
  await database
    .update(conversationMessages)
    .set({
      createdAt: new Date(Date.now() - (change.wroteHoursAgo ?? 5) * hourMs),
    })
    .where(eq(conversationMessages.id, stored.id));
  if (change.memory && zone !== null) {
    const owner = `better-auth:${identity.userId}`;
    const { workspaceId } = accessScopeForUser(owner);
    await database
      .insert(workspaces)
      .values({ id: workspaceId })
      .onConflictDoNothing();
    await database
      .insert(workspaceMemberships)
      .values({ workspaceId, userId: owner, role: "owner" })
      .onConflictDoNothing();
    await database.insert(memoryDocuments).values({
      key: `memory-${identity.userId}`,
      workspaceId,
      content: change.memory(zone),
    });
  }
  return { userId: identity.userId, conversationId, zone, subject };
}

/** An interview told in chat, at 11:00 today on their clock, so it ended at 12:00. */
const interviewToday = (zone: string) =>
  `<!-- eve-memory-file-v1 lastAllocatedIndex=1 -->\n0: likes window seats\n1: [moment ${localDay(zone)}T11:00 interview] job interview at Northwind [until 2099-01-01]\n`;

/** A check-in they asked for after something sensitive, kept with no words (S18). */
const askedCheckIn = (zone: string) =>
  `<!-- eve-memory-file-v1 lastAllocatedIndex=0 -->\n0: [moment ${localDay(zone)}T11:00 other_event asked] check-in [until 2099-01-01]\n`;

const plane = async () =>
  (
    await import("@compose/production")
  ).productionComposition.source.effective();

async function followUp(
  person: {
    readonly userId: string;
    readonly conversationId: string;
  },
  connected = false
) {
  const { plane: now } = await plane();
  return followUpOne({
    userId: person.userId,
    market: "in",
    conversationId: person.conversationId,
    plane: now,
    copy: helpCopySchema.parse({}),
    connected,
    logisticsPending: false,
  });
}

async function dayCount(code: string) {
  const [row] = await database
    .select({ count: eqDayCounts.count })
    .from(eqDayCounts)
    .where(
      and(eq(eqDayCounts.name, "eq.followup"), eq(eqDayCounts.code, code))
    );
  return row?.count ?? 0;
}

describe("a moment told in chat", () => {
  it("gets one line once its time comes, worded from fixed copy, and then it is done", async () => {
    const person = await someone({ memory: interviewToday });
    const swept = await offerHelp();
    expect(swept.followUps.sent).toBeGreaterThanOrEqual(1);
    const mine = out.said.filter(
      ({ conversationId }) => conversationId === person.conversationId
    );
    expect(mine).toHaveLength(1);
    expect(mine[0]?.body).toBe(
      'Hope the interview went well ❤️ (You mentioned it to me. "no check-ins" stops these.)'
    );
    // The help record keeps a key with no words, and the wording's number.
    expect(mine[0]?.key).toMatch(/^proactive:help:moment:[0-9a-f]{20}:v0$/u);
    expect(mine[0]?.key).not.toContain("interview");
    expect(out.points).toContainEqual({
      name: "eq.followup",
      labels: { kind: "chat", outcome: "sent", market: "in" },
    });
    // Marked done, so a second sweep sends nothing.
    const [document] = await database
      .select({ content: memoryDocuments.content })
      .from(memoryDocuments)
      .where(eq(memoryDocuments.key, `memory-${person.userId}`));
    expect(document?.content).toContain(" interview done]");
    out.said = [];
    await followUp(person);
    expect(out.said).toEqual([]);
  });

  it("is never sent without a check-ins yes, which a help yes does not give", async () => {
    const person = await someone({ checkins: false, memory: interviewToday });
    await recordConsent(database, {
      subjectHash: person.subject,
      channel: "telegram",
      market: "in",
      scope: "proactive_help",
      action: "given",
      source: "onboarding_tap",
    });
    out.status = "beta";
    expect(await followUp(person)).toBe("waiting");
    expect(out.said).toEqual([]);
    expect(out.points).toContainEqual({
      name: "eq.followup",
      labels: { kind: "chat", outcome: "stopped", market: "in" },
    });
    // Nothing was asked about it: a line that cannot go costs no request.
    expect(out.asked).toEqual([]);
  });

  it("goes only to someone who wrote in the last 14 days", async () => {
    const person = await someone({
      wroteHoursAgo: 15 * 24,
      memory: interviewToday,
    });
    await followUp(person);
    expect(out.said).toEqual([]);
    expect(out.points).toContainEqual({
      name: "eq.followup",
      labels: { kind: "chat", outcome: "paced", market: "in" },
    });
  });

  it("goes nowhere without a zone we know or a country", async () => {
    const person = await someone({ zone: null, country: null });
    // With no zone, the moment's own day is read on UTC, and it cannot go unasked anyway.
    const owner = `better-auth:${person.userId}`;
    const { workspaceId } = accessScopeForUser(owner);
    await database
      .insert(workspaces)
      .values({ id: workspaceId })
      .onConflictDoNothing();
    await database
      .insert(workspaceMemberships)
      .values({ workspaceId, userId: owner, role: "owner" })
      .onConflictDoNothing();
    await database.insert(memoryDocuments).values({
      key: `memory-${person.userId}`,
      workspaceId,
      content: interviewToday("UTC"),
    });
    await followUp(person);
    expect(out.said).toEqual([]);
  });

  it("waits a week after a referral (EQ19), counted as a day count and never a point", async () => {
    const person = await someone({ memory: interviewToday });
    events += 1;
    await database.insert(conversationMessages).values({
      conversationId: person.conversationId,
      channel: "telegram",
      direction: "out",
      body: "a referral",
      idempotencyKey: `turn-${String(events)}:crisis`,
      status: "sent",
      createdAt: new Date(Date.now() - 2 * 24 * hourMs),
    });
    const before = await dayCount("warmth_hold");
    await followUp(person);
    expect(out.said).toEqual([]);
    expect(await dayCount("warmth_hold")).toBe(before + 1);
    expect(out.points.filter(({ name }) => name === "eq.followup")).toEqual([]);
  });
});

describe("a check-in they asked for still listens (S13)", () => {
  it('sends nothing after "she didn\'t make it", counted as hard news', async () => {
    const person = await someone({ checkins: false, memory: askedCheckIn });
    events += 1;
    await storeInboundMessage(database, {
      conversationId: person.conversationId,
      channel: "telegram",
      providerEventId: `follow-event-${String(events)}`,
      providerMessageId: `follow-message-${String(events)}`,
      body: "she didn't make it",
    }).then((stored) =>
      database
        .update(conversationMessages)
        .set({ createdAt: new Date(Date.now() - 4 * hourMs) })
        .where(eq(conversationMessages.id, stored.id))
    );
    out.answer = (id) =>
      id === "recent_hard_news" ? { chance: 0.94 } : clear(id);
    const before = await dayCount("hard_news");
    expect(await followUp(person)).toBe("withheld");
    expect(out.said).toEqual([]);
    expect(await dayCount("hard_news")).toBe(before + 1);
    // Never asked about by name: it kept no words.
    expect(out.asked.flat().map(({ id }) => id)).toEqual(["recent_hard_news"]);
  });

  it("gets the neutral line, with no heart, when nothing reads hard and it kept no words", async () => {
    const person = await someone({ checkins: false, memory: askedCheckIn });
    await followUp(person);
    expect(out.said.map(({ body }) => body)).toEqual([
      'You asked me to check in after today. No need to reply. (You mentioned it to me. "no check-ins" stops these.)',
    ]);
  });
});

describe("an event on their calendar, read from a fake Google in its own wire format", () => {
  function googleEvent(change: Partial<WireEvent>, zone: string): WireEvent {
    return {
      id: "launch-1",
      status: "confirmed",
      summary: "Launch event",
      start: { dateTime: wireTime(todayAt(zone, "10:00")), timeZone: zone },
      end: { dateTime: wireTime(todayAt(zone, "12:00")), timeZone: zone },
      organizer: { email: "me@acme.example", self: true },
      attendees: [
        { email: "me@acme.example", self: true, responseStatus: "accepted" },
        { email: "guest@else.example", responseStatus: "accepted" },
      ],
      eventType: "default",
      visibility: "default",
      ...change,
    };
  }

  it("gets one line for the one-off launch, and none for a series, a private one or one declined", async () => {
    const person = await someone({});
    const zone = person.zone ?? "UTC";
    out.googleEvents = [
      googleEvent({}, zone),
      googleEvent(
        { id: "standup", summary: "Standup", recurringEventId: "series" },
        zone
      ),
      googleEvent(
        { id: "hidden", summary: "Thing", visibility: "private" },
        zone
      ),
      googleEvent(
        {
          id: "declined",
          summary: "Offsite",
          attendees: [
            {
              email: "me@acme.example",
              self: true,
              responseStatus: "declined",
            },
          ],
        },
        zone
      ),
    ];
    await followUp(person, true);
    expect(out.said.map(({ body }) => body)).toEqual([
      'Hope the launch went well ❤️ (Saw it on your calendar. "no check-ins" stops these.)',
    ]);
    // Its own read, back 20 hours to now, apart from the one ahead.
    const past = new URL(out.googleQueries[0] ?? "https://x.invalid");
    expect(past.searchParams.get("maxResults")).toBe("50");
    expect(past.searchParams.get("singleEvents")).toBe("true");
    const back =
      Date.parse(past.searchParams.get("timeMax") ?? "") -
      Date.parse(past.searchParams.get("timeMin") ?? "");
    expect(back).toBe(20 * hourMs);
    // The title went to the request as quoted data, and never to the line.
    expect(out.said[0]?.body).not.toContain("Launch event");
  });

  it("reads nothing of their calendar for one without a check-ins yes, or after their no (PH4, EQ76)", async () => {
    const never = await someone({ checkins: false });
    out.googleEvents = [googleEvent({}, never.zone ?? "UTC")];
    expect(await followUp(never, true)).toBe("none");
    expect(out.googleQueries).toEqual([]);
    expect(out.asked).toEqual([]);
    // A yes once, and then their no to the speak-up question: nothing is read after it either.
    const declined = await someone({});
    await recordConsent(database, {
      subjectHash: declined.subject,
      channel: "telegram",
      market: "in",
      scope: "checkins",
      action: "withdrawn",
      source: "natural_language",
      template: "intro.help:0000000000000000",
      at: new Date(Date.now() + 1000),
    });
    out.googleEvents = [googleEvent({}, declined.zone ?? "UTC")];
    expect(await followUp(declined, true)).toBe("none");
    expect(out.googleQueries).toEqual([]);
    expect(out.said).toEqual([]);
  });

  it("reads nothing while no line nobody asked for could go, and still looks at a check-in they asked for", async () => {
    // Paced out: nothing from them in the last 14 days.
    const away = await someone({ wroteHoursAgo: 15 * 24 });
    out.googleEvents = [googleEvent({}, away.zone ?? "UTC")];
    expect(await followUp(away, true)).toBe("none");
    expect(out.googleQueries).toEqual([]);
    // In quiet hours on their own clock: 02:xx where it is 14:xx in the zone the others live in.
    const asleep = await someone({ zone: "Etc/GMT", checkins: false });
    const nightZone = (() => {
      const hour = new Date().getUTCHours();
      let offset = 2 - hour;
      if (offset < -12) offset += 24;
      if (offset > 14) offset -= 24;
      return offset === 0
        ? "Etc/GMT"
        : offset > 0
          ? `Etc/GMT-${String(offset)}`
          : `Etc/GMT+${String(-offset)}`;
    })();
    await database
      .update(channelIdentities)
      .set({ timezone: nightZone })
      .where(eq(channelIdentities.userId, asleep.userId));
    await recordConsent(database, {
      subjectHash: asleep.subject,
      channel: "telegram",
      market: "in",
      scope: "checkins",
      action: "given",
      source: "natural_language",
      template: "decision.EQ7",
    });
    out.googleEvents = [googleEvent({}, nightZone)];
    await followUp(asleep, true);
    expect(out.googleQueries).toEqual([]);
    expect(out.said).toEqual([]);
    // A check-in they asked for is theirs, and is looked at with no yes and no look back: the one
    // read is whether they are in a meeting now, for a line that is about to go (WT13).
    const asked = await someone({ checkins: false, memory: askedCheckIn });
    out.googleEvents = [googleEvent({}, asked.zone ?? "UTC")];
    expect(await followUp(asked, true)).toBe("sent");
    const lookedBack = out.googleQueries.filter((query) => {
      const url = new URL(query);
      return (
        Date.parse(url.searchParams.get("timeMax") ?? "") -
          Date.parse(url.searchParams.get("timeMin") ?? "") ===
        20 * hourMs
      );
    });
    expect(lookedBack).toEqual([]);
  });

  it("withholds a memorial by another name, asked once and remembered", async () => {
    const person = await someone({});
    const zone = person.zone ?? "UTC";
    out.googleEvents = [
      googleEvent(
        { id: "memorial", summary: "Celebration of life for Nana" },
        zone
      ),
    ];
    out.answer = (id) => (id === "about_death" ? { chance: 0.97 } : clear(id));
    const before = await dayCount("sensitive");
    expect(await followUp(person, true)).toBe("withheld");
    expect(out.said).toEqual([]);
    expect(await dayCount("sensitive")).toBe(before + 1);
    // The next sweep asks nothing more about it.
    out.asked = [];
    await followUp(person, true);
    expect(out.asked).toEqual([]);
    expect(await dayCount("sensitive")).toBe(before + 1);
  });
});

/** Their memory, which says who Sam is (BMO3). */
const sonMemory = () =>
  "<!-- eve-memory-file-v1 lastAllocatedIndex=0 -->\n0: Sam is my son\n";

describe("a good-luck line before a family member's event (field round 1, B8; BMO1 to BMO8)", () => {
  /** Sam's weekly game at 17:00 today on their clock, three hours or so from now. */
  function soccer(zone: string, change: Partial<WireEvent> = {}): WireEvent {
    return {
      id: "soccer_20261121",
      status: "confirmed",
      summary: "Sam soccer",
      start: { dateTime: wireTime(todayAt(zone, "17:00")), timeZone: zone },
      end: { dateTime: wireTime(todayAt(zone, "18:00")), timeZone: zone },
      organizer: { email: "me@acme.example", self: true },
      attendees: [],
      eventType: "default",
      visibility: "default",
      recurringEventId: "soccer",
      ...change,
    };
  }

  /** Jev reads it as Sam's own game, a friend would wish luck, and nothing stops it. */
  function clearBefore(id: string): Scripted {
    if (id === "before_friend_would_wish" || id === "before_family_event") {
      return { chance: 0.9 };
    }
    if (id === "before_called_off") return { chance: 0.03 };
    if (id === "before_occasion_kind") return { choice: "match" };
    return clear(id);
  }

  it("sends one line for one of a weekly series, by name, and not again for it", async () => {
    const person = await someone({ memory: sonMemory });
    const zone = person.zone ?? "UTC";
    out.googleEvents = [soccer(zone)];
    out.answer = clearBefore;
    expect(await followUp(person, true)).toBe("sent");
    expect(out.said.map(({ body }) => body)).toEqual([
      'Good luck at Sam\'s game today ❤️ (Saw it on your calendar. "no check-ins" stops these.)',
    ]);
    // A key with no words, inside the moments' own count, so three a week holds across both.
    expect(out.said[0]?.key).toMatch(
      /^proactive:help:moment:before:s[0-9a-z]+:[0-9a-z]+:v0$/u
    );
    expect(out.said[0]?.key).not.toContain("Sam");
    // Its own read, from now to the look-ahead.
    const ahead = out.googleQueries
      .map((query) => new URL(query))
      .find(
        (url) =>
          Date.parse(url.searchParams.get("timeMax") ?? "") -
            Date.parse(url.searchParams.get("timeMin") ?? "") ===
          18 * hourMs
      );
    expect(ahead).toBeDefined();
    // The title and the name went to the request as data; the family question was asked.
    expect(out.asked.flat().map(({ id }) => id)).toContain(
      "before_family_event"
    );
    out.said = [];
    // The next sweep: that one went, and the series has had its line this week.
    await followUp(person, true);
    expect(out.said).toEqual([]);
  });

  it.each([
    ["private", { visibility: "private" }],
    ["cancelled", { status: "cancelled" }],
  ] as const)(
    "sends nothing for a %s one, and asks nothing",
    async (_, change) => {
      const person = await someone({ memory: sonMemory });
      out.googleEvents = [soccer(person.zone ?? "UTC", change)];
      out.answer = clearBefore;
      await followUp(person, true);
      expect(out.said).toEqual([]);
      expect(out.asked).toEqual([]);
    }
  );

  it("withholds one Jev reads as sensitive, and remembers it", async () => {
    const person = await someone({ memory: sonMemory });
    out.googleEvents = [soccer(person.zone ?? "UTC")];
    out.answer = (id) =>
      id === "about_legal" ? { chance: 0.8 } : clearBefore(id);
    expect(await followUp(person, true)).toBe("withheld");
    expect(out.said).toEqual([]);
    out.asked = [];
    await followUp(person, true);
    expect(out.asked).toEqual([]);
  });
});
