/**
 * Finding a time with someone, in the person's own chat (agents round 2, s1; AGR-s1-1 to AGR-s1-3).
 * An agent's meeting request is answered with three free times from circle-find-time's own slot
 * picker and never anything on the calendar; a find picks its route in order, the circle first,
 * then the other person's own AI assistant at a domain whose card verifies, then email; nothing is
 * sent by the find itself; a calendar that cannot be read offers nothing; and the errand keeps one
 * status that each route's send moves on. Only on the person's own turn, never in a group or for a
 * worker. On real SQL and the real slot picker; the gate, the calendar's grant, the circle's scope
 * and the peer's card are stood in for at their owning modules. Made-up names and domains.
 */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { z } from "zod";
import type * as Buyer from "@agent/lib/commerce/buyer";
import type * as Client from "@agent/lib/google-workspace/client";
import type * as Reach from "@agent/lib/circles/reach";
import type * as Scopes from "@agent/lib/circles/scopes";
import type * as Circles from "@db/services/circles";
import type * as Trace from "@agent/lib/messaging/trace";
import { messagingAuth } from "@agent/lib/messaging/attributes";
import { verification } from "@db/schema/auth";
import type { VerifiedPeer } from "@core/ports/agent-peers";
import { PortError } from "@core/ports/common";
import { toolContextFor } from "@tests/helpers/tool-context";

type Busy = { start: string; end: string }[];

interface World {
  database: object | undefined;
  features: Set<string>;
  /** Their own calendar's busy times, or `unread` where no grant reads it. */
  mine: Busy | "unread";
  theirs: Busy | "unread";
  /** Whether the person in their circle shares free and busy times. */
  shares: boolean;
  inCircle: boolean;
  peer: VerifiedPeer | "missing";
  found: string[];
  failures: string[];
}

const world = vi.hoisted((): World => ({
  database: undefined,
  features: new Set(),
  mine: [],
  theirs: [],
  shares: true,
  inCircle: true,
  peer: "missing",
  found: [],
  failures: [],
}));

vi.mock("@db", async () => ({
  ...(await import("@db/schema")),
  get db() {
    return world.database;
  },
}));
vi.mock("@agent/lib/commerce/buyer", async (importOriginal) => ({
  ...(await importOriginal<typeof Buyer>()),
  featureOn: (_market: string, feature: string) => world.features.has(feature),
}));
vi.mock("@compose/production", () => ({
  agentIdentity: () => undefined,
  productionComposition: {
    stackFor: () => ({
      // The gate serves the person for each switch the test turns on, as them.
      authorize: (action: { readonly features?: readonly string[] }) =>
        Promise.resolve({
          outcome: (action.features ?? []).every((feature) =>
            world.features.has(feature)
          )
            ? "allow"
            : "deny",
        }),
      agentPeers: {
        find: (request: { readonly domain: string }) => {
          world.found.push(request.domain);
          return world.peer === "missing"
            ? Promise.reject(new PortError("agent_peers.not_found", "none"))
            : Promise.resolve(world.peer);
        },
      },
    }),
  },
}));
/** A calendar's free and busy answer, as each person's own grant gives it. */
const freeBusy = (busy: Busy | "unread") =>
  busy === "unread"
    ? Promise.reject(new Error("no grant"))
    : Promise.resolve([{ busy }]);
vi.mock("@agent/lib/google-workspace/client", async (importOriginal) => ({
  ...(await importOriginal<typeof Client>()),
  withConnectedAccount: () => freeBusy(world.mine),
  onConnectedAccount: () => freeBusy(world.theirs),
}));
const chat = (conversationId: string, timezone: string) => ({
  conversationId,
  conversation: { channel: "telegram", conversationId: "chat-1" },
  market: "au",
  subjectHash: "a".repeat(32),
  userId: "owner",
  timezone,
  row: { timezone, timezoneSource: "assumed" },
});
vi.mock("@agent/lib/circles/reach", async (importOriginal) => ({
  ...(await importOriginal<typeof Reach>()),
  chatOf: (conversationId: string) =>
    Promise.resolve(chat(conversationId, "Australia/Sydney")),
  homeChatOf: () => Promise.resolve(chat("their-chat", "Asia/Kolkata")),
}));
vi.mock("@agent/lib/circles/scopes", async (importOriginal) => ({
  ...(await importOriginal<typeof Scopes>()),
  personResolved: (_userId: string, name: string) =>
    Promise.resolve(
      world.inCircle && name === "Papa"
        ? {
            person: {
              otherUserId: "papa",
              called: "Papa",
              calledBy: "Kid",
              link: { id: "link-1" },
            },
            maybe: [],
          }
        : { person: undefined, maybe: [] }
    ),
}));
vi.mock("@db/services/circles", async (importOriginal) => ({
  ...(await importOriginal<typeof Circles>()),
  liveScope: () => Promise.resolve(world.shares),
}));
vi.mock("@agent/lib/messaging/trace", async (importOriginal) => ({
  ...(await importOriginal<typeof Trace>()),
  auditLater: () => undefined,
  logFailure: (what: string) => {
    world.failures.push(what);
  },
}));

const client = new PGlite();
const database = drizzle(client);
world.database = database;

const { findTimeTool } = await import("@agent/tools/find_time");
const { keepRequest, answerRequest } = await import("@db/services/agent-peers");
const { noteMeetSent } = await import("@agent/lib/a2a/find-time");

function persons(inGroup = false) {
  return {
    current: messagingAuth({
      userId: "owner",
      channel: "telegram",
      conversationId: "conversation-1",
      conversation: { channel: "telegram", conversationId: "chat-1" },
      market: "au",
      route: "tools",
      turnKey: "turn-1",
      inboundId: 1n,
      subjectHash: "a".repeat(32),
      inGroup,
    }),
    initiator: null,
  };
}

const own = () => toolContextFor({ auth: persons(), callId: "call-1" });

const key = { kid: "k1", x: "x".repeat(43) };
const verified: VerifiedPeer = {
  domain: "assist.example",
  name: "Priya's assistant",
  endpoint: "https://assist.example/a2a",
  binding: "HTTP+JSON",
  version: "1.0",
  skills: [{ id: "request-meeting", name: "Meetings" }],
  signedWith: key,
  keys: [key],
};

/** A window on Monday and Tuesday in Sydney, with Monday's morning busy. */
const from = "2026-11-30T09:00:00+11:00";
const to = "2026-12-01T18:00:00+11:00";
const busyMonday: Busy = [
  { start: "2026-11-29T22:00:00Z", end: "2026-11-30T03:00:00Z" },
];

/** A refusal, with its note. */
const refusal = z.looseObject({ found: z.literal(false), note: z.string() });

const found = z.looseObject({
  found: z.literal(true),
  route: z.string(),
  slots: z.array(z.unknown()),
});

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-26T00:00:00Z"));
});
afterAll(async () => {
  vi.useRealTimers();
  await client.close();
});
beforeEach(async () => {
  await database.delete(verification);
  world.features = new Set([
    "a2aInbound",
    "a2aOutbound",
    "circles",
    "agentEmail",
  ]);
  world.mine = busyMonday;
  world.theirs = [];
  world.shares = true;
  world.inCircle = true;
  world.peer = "missing";
  world.found = [];
  world.failures = [];
});

async function meetingRequest(skill = "request-meeting") {
  const kept = await keepRequest(database, {
    userId: "owner",
    handle: "H".repeat(22),
    peerOrigin: "https://agents.recruit.example",
    messageId: `m-${String(Math.random())}`,
    skill,
    text: "Could they do 30 minutes this week?",
    contextId: undefined,
    now: new Date(),
    days: 30,
  });
  if (!kept) throw new Error("not kept");
  return kept.taskId;
}

describe("an agent's meeting request, answered with free times (AGR-s1-1)", () => {
  it("offers three free times from their own calendar, and nothing else from it", async () => {
    const request = await meetingRequest();
    const answer = z
      .looseObject({
        found: z.literal(true),
        route: z.literal("agent_request"),
        to: z.string(),
        slots: z.array(z.string()),
        answer: z.string(),
      })
      .parse(
        await findTimeTool.execute({ request, minutes: 30, from, to }, own())
      );
    expect(answer.to).toBe("agents.recruit.example");
    expect(answer.slots).toHaveLength(3);
    // Never on Monday morning, which their calendar holds; each time on their clock.
    for (const slot of answer.slots) expect(slot).toMatch(/AEDT$/u);
    expect(answer.slots.join(" ")).not.toMatch(
      /Mon 30 Nov, (?:9|10|11|12|1):/u
    );
    expect(answer.answer).toContain("for 30 minutes");
    expect(answer.answer).toMatch(/\(2026-1[12]-\d\dT\d\d:\d\dZ\)/u);
    // Nothing went to the agent: the request still waits for their yes to the words.
    expect(
      await answerRequest(database, {
        userId: "owner",
        taskId: request,
        reply: "x",
        now: new Date(),
      })
    ).toMatchObject({ state: "completed" });
  });

  it("offers nothing when their calendar cannot be read, and nothing for a request that is not a meeting", async () => {
    world.mine = "unread";
    expect(
      await findTimeTool.execute(
        { request: await meetingRequest(), minutes: 30, from, to },
        own()
      )
    ).toMatchObject({ found: false });
    world.mine = [];
    expect(
      refusal.parse(
        await findTimeTool.execute(
          { request: await meetingRequest("send-offer"), minutes: 30 },
          own()
        )
      ).note
    ).toContain("doesn't ask for a meeting");
    // An answered request is not offered times again.
    const done = await meetingRequest();
    await answerRequest(database, {
      userId: "owner",
      taskId: done,
      reply: undefined,
      now: new Date(),
    });
    expect(
      await findTimeTool.execute({ request: done, minutes: 30 }, own())
    ).toMatchObject({ found: false });
  });
});

describe("one find, by the best route (AGR-s1-2)", () => {
  it("uses their circle first, with both calendars, and keeps the errand", async () => {
    const result = found.parse(
      await findTimeTool.execute(
        { with: "Papa", address: "papa@assist.example", minutes: 30, from, to },
        own()
      )
    );
    expect(result.route).toBe("circle");
    expect(result.slots).toHaveLength(3);
    expect(world.found).toEqual([]);
    expect(result.status).toBe(
      "Finding 30 minutes with Papa in your circle: 3 free times ready, nothing sent yet."
    );
  });

  it("goes on to their own AI assistant when the circle can't be used, and drafts only free times", async () => {
    world.shares = false;
    world.peer = verified;
    const result = z
      .looseObject({
        route: z.literal("agent"),
        to: z.string(),
        words: z.string(),
        status: z.string(),
      })
      .parse(
        await findTimeTool.execute(
          {
            with: "Papa",
            address: "papa@assist.example",
            minutes: 30,
            from,
            to,
          },
          own()
        )
      );
    expect(world.found).toEqual(["assist.example"]);
    expect(result.to).toBe("assist.example");
    expect(result.words).toContain("would like 30 minutes with Papa");
    expect(result.words).toContain("These times are free on their side");
    // Its send moves the errand on, and an agent's pause is a question for the person.
    expect(
      await noteMeetSent({
        userId: "owner",
        route: "agent",
        target: "assist.example",
        peerState: "input-required",
      })
    ).toContain("That is a question for you to answer here, not a yes.");
    expect(result.status).toContain("3 free times ready, nothing sent yet");
  });

  it("falls back to email when no agent verifies at the domain", async () => {
    world.inCircle = false;
    const result = z
      .looseObject({
        route: z.literal("email"),
        to: z.string(),
        subject: z.string(),
        body: z.string(),
      })
      .parse(
        await findTimeTool.execute(
          { address: "Priya@Assist.Example", minutes: 45, from, to },
          own()
        )
      );
    expect(world.found).toEqual(["assist.example"]);
    expect(result.to).toBe("priya@assist.example");
    expect(result.subject).toBe("Finding 45 minutes to meet");
    expect(result.body).toContain("45 minutes with you");
    expect(
      await noteMeetSent({
        userId: "owner",
        route: "email",
        target: "priya@assist.example",
      })
    ).toContain("by email to priya@assist.example: asked");
  });

  it("asks for a way to reach them when there is none, and each switch that is off closes its route", async () => {
    world.inCircle = false;
    expect(
      refusal.parse(
        await findTimeTool.execute({ with: "Priya", minutes: 30 }, own())
      ).note
    ).toContain("Ask for Priya's email");
    world.features = new Set(["circles"]);
    world.peer = verified;
    expect(
      await findTimeTool.execute(
        { address: "priya@assist.example", minutes: 30 },
        own()
      )
    ).toMatchObject({ found: false });
    // The peer is never even looked up where A2A is off for them.
    expect(world.found).toEqual([]);
  });

  it("refuses a window in the past or too far ahead", async () => {
    expect(
      await findTimeTool.execute(
        {
          with: "Papa",
          minutes: 30,
          from: "2026-11-01T09:00:00Z",
          to: "2026-11-02T09:00:00Z",
        },
        own()
      )
    ).toMatchObject({ found: false });
    expect(
      await findTimeTool.execute(
        { with: "Papa", minutes: 30, to: "2027-02-01T09:00:00Z" },
        own()
      )
    ).toMatchObject({ found: false });
  });

  it("answers nobody in a group or for a worker", async () => {
    const group = await findTimeTool.execute(
      { with: "Papa", minutes: 30 },
      toolContextFor({ auth: persons(true) })
    );
    const worker = await findTimeTool.execute(
      { with: "Papa", minutes: 30 },
      toolContextFor({
        auth: {
          current: {
            authenticator: "task-worker",
            principalId: "better-auth:owner",
            principalType: "service" as const,
            attributes: {},
          },
          initiator: null,
        },
      })
    );
    for (const each of [group, worker]) {
      expect(each).toMatchObject({ found: false });
    }
    expect(await database.select().from(verification)).toEqual([]);
  });
});
