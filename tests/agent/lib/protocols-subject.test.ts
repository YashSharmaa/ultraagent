/**
 * The agent protocols ask the gate as the person they serve (ap-gate's first finding, AGB-gate-1;
 * ap-subject, AGB-gate-5 to AGB-gate-7): a market standing at `internal` opens only to a founder on
 * INTERNAL_SUBJECTS or a tester on its allowlist (FD2, CBT1), so a question asked with no subject
 * is refused there. The doors (the MCP sign-in's page, a bearer token's caller, an A2A handle's
 * owner) carry the person's subject hash to the gate, and so does every call their own turn makes
 * through the agent tools (`agent_find` reaching a peer's card and the card's screen, `agent_ask`
 * sending and the answer's screen, `agent-requests`' screen of what agents sent) and the screen an
 * app's errand passes as its run goes. A stranger at the same place is refused each time. On the
 * real composition, config, declarations, gate, adapters and screen module, with the content
 * screen a fake guard host on its own wire and another agent a fake peer behind the pinned egress;
 * the database is real SQL, and the identity rows, the taint, the keep-out fence and the routine
 * store are stood in for at their own modules. A run's words reach the ledger at the model's door,
 * by their digest, for the routine's own conversation (registry batch 7b, PRG250).
 */
import { PGlite } from "@electric-sql/pglite";
import { and, eq, inArray } from "drizzle-orm";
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
import type { Delivery } from "eve/sessions";
import { z } from "zod";
import { toStandIn } from "@tests/helpers/eve-sinks";
import type * as PeersModule from "@db/services/agent-peers";
import type * as GrantsModule from "@db/services/oauth-grants";
import type * as SignInModule from "@db/services/web-sign-in";
import type * as ProactiveModule from "@db/services/proactive";
import type * as ScheduledJobsModule from "@db/services/scheduled-agent-jobs";
import type * as ProactiveMessagingModule from "@agent/lib/messaging/proactive";
import type * as KeepOutModule from "@agent/lib/messaging/keep-out";
import type * as TaintModule from "@agent/lib/messaging/taint";
import type { FakePeer } from "@adapters/agent-peers/a2a/tests/fake-peer";
import type { ScheduledRunOutcome } from "@shared/schedules/outcome";
import { messagingAuth } from "@agent/lib/messaging/attributes";
import {
  sessionParagraphDigests,
  sessionParagraphs,
  sessionWordsDigest,
} from "@core/ports/session-words";
import { user } from "@db/schema/auth";
import { conversations } from "@db/schema/messaging";
import { sessionWords } from "@db/schema/registry";
import { sessionLedgerKey, subjectHash } from "@shared/identity/subject-hash";
import { toolContextFor } from "@tests/helpers/tool-context";

interface World {
  /** Who the stood-in identity rows say the person is. */
  externalId: string;
  database: object | undefined;
  /** Another business's agent, behind the pinned egress. */
  peer: FakePeer | undefined;
  /** Every text the fake guard host read. */
  guarded: string[];
  /** The routine's person, by their subject, as the routine store would name them. */
  routineSubject: string | undefined;
  /** Every claim the routine store hands out this tick. */
  claim: unknown;
  /** Every run sent to the scheduled-run channel, by its prompt. */
  readonly sent: string[];
  /** Every run that ended without going, by its outcome. */
  readonly ended: ScheduledRunOutcome[];
}

const world = vi.hoisted((): World => ({
  externalId: "1001",
  database: undefined,
  peer: undefined,
  guarded: [],
  routineSubject: undefined,
  claim: undefined,
  sent: [],
  ended: [],
}));

const guardUrl = "http://127.0.0.1:64759";

vi.mock("@db", async () => ({
  ...(await import("@db/schema")),
  get db() {
    return world.database;
  },
}));
vi.mock("@compose/production", async () => {
  const { adapterRegistry } = await import("@compose/registry");
  const { createComposition } = await import("@compose/stack");
  const { readAgentIdentity } = await import("@compose/agent-identity");
  const { default: controlPlane } = await import("@config/control-plane");
  const { readEverySignoff } = await import("@tests/helpers/compliance");
  const { subjectHash: hashOf } = await import("@shared/identity/subject-hash");
  const identity = readAgentIdentity(() => undefined, false).identity;
  /** The guard host's `/completion`, as llama-server answers it: Safe, sure of it. */
  const guardHost = async (url: string | URL | Request, init?: RequestInit) => {
    const address = url instanceof Request ? url.url : String(url);
    if (!address.startsWith(guardUrl)) {
      throw new TypeError(`Nothing answers at ${address}.`);
    }
    const body = z
      .looseObject({ prompt: z.string() })
      .parse(JSON.parse(z.string().parse(init?.body)));
    world.guarded.push(body.prompt);
    return Response.json({
      content: "Safety: Safe\nCategories: None",
      completion_probabilities: [
        { token: "Safety", top_logprobs: [{ token: "Safety", logprob: 0 }] },
        { token: ":", top_logprobs: [{ token: ":", logprob: 0 }] },
        { token: " Safe", top_logprobs: [{ token: " Safe", logprob: 0 }] },
      ],
    });
  };
  return {
    agentIdentity: () => identity,
    productionComposition: createComposition({
      file: controlPlane,
      registry: adapterRegistry,
      production: false,
      readSignoffs: readEverySignoff,
      // The founders' place, as the protocols lane sets it: `us` at `internal`, with one tester
      // the founders accepted on its allowlist.
      readDbOverrides: () =>
        Promise.resolve([
          { path: "markets.us.status", value: "internal" },
          {
            path: "markets.us.beta.allowlist",
            value: [hashOf("telegram", "2002")],
          },
        ]),
      readEnv: (name) =>
        ({
          INTERNAL_SUBJECTS: "telegram:1001",
          // A guard of this test's own, on the local adapter's wire (as a lane's own guard).
          LOCAL_HELPER_MODELS: "1",
          LOCAL_GUARD_URL: guardUrl,
        })[name],
      fetch: guardHost,
      // Another business's agent, at a public name, answered by the fake peer.
      pinnedEgress: {
        resolve: () =>
          Promise.resolve([{ address: "93.184.216.34", family: 4 as const }]),
        fetch: (url, init) => {
          if (!world.peer || url.hostname !== world.peer.domain) {
            return Promise.reject(new TypeError("No such agent."));
          }
          return world.peer.respond(url.href, init);
        },
      },
    }),
  };
});
vi.mock("@shared/environment/origin", () => ({
  publicOrigin: () => "https://app.example",
  publicWebOrigin: () => undefined,
  applicationOrigin: () => "https://app.example",
}));
vi.mock("@agent/lib/app/session", () => ({
  throughTheDoor: () => Promise.resolve(undefined),
}));
vi.mock("@db/services/web-sign-in", () => ({
  firstIdentityOf: (
    ...[, userId]: Parameters<typeof SignInModule.firstIdentityOf>
  ) =>
    Promise.resolve({
      channel: "telegram",
      externalId: world.externalId,
      userId,
      market: "us",
      ageStatus: "adult",
      phoneE164: "+12025550100",
    }),
}));
vi.mock("@db/services/agent-peers", async (original) => ({
  ...(await original<typeof PeersModule>()),
  ownerOfHandle: () => Promise.resolve({ userId: "person-1", blocked: [] }),
}));
vi.mock("@db/services/oauth-grants", async (original) => ({
  ...(await original<typeof GrantsModule>()),
  accessTokenOwner: () =>
    Promise.resolve({
      userId: "person-1",
      grantId: "grant-1",
      clientId: "https://desk-assistant.example/oauth/client.json",
      clientName: "Desk Assistant",
      clientHost: "desk-assistant.example",
    }),
}));
// The session's taint is the framework's state: what the tools noted is kept here.
vi.mock("@agent/lib/messaging/taint", async (original) => ({
  ...(await original<typeof TaintModule>()),
  noteConnectorRead: () => Promise.resolve(),
}));
// Nothing they asked to keep out: the fence lets these words go.
vi.mock("@agent/lib/messaging/keep-out", async (original) => ({
  ...(await original<typeof KeepOutModule>()),
  refuseKeptOut: () => Promise.resolve(),
}));
// The routine store, the channel and the clocks around a run, at their own boundaries.
vi.mock("@db/services/scheduled-agent-jobs", async (original) => ({
  ...(await original<typeof ScheduledJobsModule>()),
  // The job's host as its record holds it, by the store read's own form check (PRG214).
  appErrandHostOf: async () => {
    const { appHostOf } = await import("@core/orchestration/app-host");
    const { z: zod } = await import("zod");
    const { fromApp } = zod
      .object({ job: zod.object({ fromApp: zod.string().nullable() }) })
      .parse(world.claim).job;
    return fromApp === null ? undefined : appHostOf(fromApp);
  },
  materializeDueScheduledAgentRuns: () => Promise.resolve([]),
  claimReadyScheduledAgentRuns: () =>
    Promise.resolve(world.claim === undefined ? [] : [world.claim]),
  listRecoverableScheduledReports: () => Promise.resolve([]),
  scheduledJobStatus: () => Promise.resolve("active"),
  completeScheduledAgentRun: (
    ...[, , outcome]: Parameters<
      typeof ScheduledJobsModule.completeScheduledAgentRun
    >
  ) => {
    world.ended.push(outcome);
    return Promise.resolve(true);
  },
  holdScheduledRun: () => Promise.resolve(true),
  releaseScheduledAgentRun: () => Promise.resolve("ready"),
  setScheduledRunSession: () => Promise.resolve(true),
}));
vi.mock("@db/services/proactive", async (original) => ({
  ...(await original<typeof ProactiveModule>()),
  listSchedulesWithNoMarket: () => Promise.resolve([]),
}));
vi.mock("@agent/lib/messaging/proactive", async (original) => ({
  ...(await original<typeof ProactiveMessagingModule>()),
  mayWorkFor: () => Promise.resolve({ action: "send" }),
  deliverWorkResult: () => Promise.resolve({ outcome: "sent" }),
}));
vi.mock("@agent/lib/schedules/person", () => ({
  routinePerson: () =>
    Promise.resolve(
      world.routineSubject === undefined
        ? undefined
        : {
            subject: world.routineSubject,
            personRef: "person-ref-1",
            channel: "telegram",
          }
    ),
}));
vi.mock("@agent/lib/orchestration/recovery", () => ({
  recoverIfDown: () => Promise.resolve({ noted: true, recovered: 0, told: 0 }),
}));
vi.mock("@agent/lib/schedules/exact", () => ({
  armRemindersDueSoon: () => Promise.resolve(0),
  noteDispatcher: () => undefined,
}));
vi.mock("@agent/lib/proactive/operators", () => ({
  tellOperators: () => Promise.resolve(),
}));
vi.mock("@agent/channels/scheduled-run", () => ({
  default: { channel: "scheduled-run" },
}));

const client = new PGlite();
const database = drizzle(client);
world.database = database;

const { productionComposition } = await import("@compose/production");
const { fakePeer, signCard } =
  await import("@adapters/agent-peers/a2a/tests/fake-peer");
/** One agent for the whole file, so its key stands from one send to the next. */
const peer = fakePeer();

/**
 * Its card, named for one test alone: the screen keeps a verdict on the exact words it read
 * (CO-3), so each test's card is words the guard has not read yet.
 */
function cardNamed(name: string) {
  peer.card = signCard(
    { ...peer.card, name },
    { privateKey: peer.privateKey, kid: peer.kid },
    `https://${peer.domain}/.well-known/jwks.json`
  );
}
const { mcpCallerOf, servedIn } = await import("@agent/lib/mcp/served");
const { handleOwnerOf } = await import("@agent/lib/a2a/inbound");
const { agentAsk, agentFind, agentRequests } =
  await import("@agent/tools/agent_peers");
const { keepRequest } = await import("@db/services/agent-peers");
const { dispatchDueWork } = await import("@agent/lib/schedules/dispatch");

const founder = subjectHash("telegram", "1001");
const tester = subjectHash("telegram", "2002");
const stranger = subjectHash("telegram", "3003");

const bearerCall = () =>
  new Request("https://app.example/mcp", {
    method: "POST",
    headers: { authorization: "Bearer token-of-ours" },
  });

/** Their own turn, in their own chat at `us`, as the door hands it to the tools. */
function turnOf(subject: string, callId = "call-1") {
  return toolContextFor({
    callId,
    auth: {
      current: messagingAuth({
        userId: "owner",
        channel: "telegram",
        conversationId: "conversation-1",
        conversation: { channel: "telegram", conversationId: "chat-1" },
        market: "us",
        route: "tools",
        turnKey: `turn-${callId}`,
        inboundId: 1n,
        subjectHash: subject,
      }),
      initiator: null,
    },
  });
}

/** One request another agent left at their handle. */
async function storedRequest(text: string) {
  const kept = await keepRequest(database, {
    userId: "owner",
    handle: "H".repeat(22),
    peerOrigin: "https://agents.peer.example",
    messageId: `m-${String(Math.random())}`,
    skill: "request-meeting",
    text,
    contextId: undefined,
    now: new Date(),
    days: 30,
  });
  if (!kept) throw new Error("not kept");
  return kept.taskId;
}

/** The scheduled-run channel: what each run was told, and a session for it. */
// The run's words ride in its target as the door's turn; eve's own message is empty (PRG265).
const { to } = toStandIn(({ turn }) => {
  world.sent.push(z.string().parse(turn?.text));
  return {
    deliveryId: "delivery-1",
    result: vi.fn<Delivery["result"]>(),
    sessionId: "session-1",
    stream: vi.fn<Delivery["stream"]>(),
  };
});

/** The routine's own chat, a conversation row of ours as a messaging routine's always is. */
let routineConversation = "";

/** One run of an errand an app handed over, due now, at `us`. */
function appErrandClaim(words: string) {
  return {
    job: {
      id: "job-1",
      conversationChannel: "telegram",
      conversationId: routineConversation,
      market: "us",
      say: null,
      createdAt: new Date("2026-11-26T00:00:00Z"),
      prompt: words,
      fromApp: "desk-assistant.example",
      state: null,
      workspaceId: "workspace-1",
      createdByUserId: "better-auth:owner",
      status: "active",
      nextRunAt: null,
      timing: { kind: "once", at: "2026-11-26T00:00:05Z" },
    },
    run: {
      id: "run-1",
      leaseToken: "lease-1",
      attempts: 1,
      workerSessionId: null,
      scheduledFor: new Date("2026-11-26T00:00:05Z"),
    },
  };
}

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
  // The plane as the running process holds it, so a switch reads as it would on a turn.
  await productionComposition.source.effective();
  await database
    .insert(user)
    .values({ id: "owner", name: "Owner", email: "owner@example.com" });
  const [chat] = await database
    .insert(conversations)
    .values({
      channel: "telegram",
      providerConversationId: "chat-1",
      userId: "owner",
      market: "us",
    })
    .returning({ id: conversations.id });
  routineConversation = chat?.id ?? "";
});
afterAll(async () => {
  await client.close();
});
beforeEach(() => {
  peer.seen.length = 0;
  world.peer = peer;
  world.guarded = [];
  world.routineSubject = undefined;
  world.claim = undefined;
  world.sent.length = 0;
  world.ended.length = 0;
});

describe("the protocols' doors ask the gate as the person (AGB-gate-1)", () => {
  it("serves a founder and an accepted tester the MCP sign-in at internal, and nobody else", async () => {
    expect(await servedIn("us", founder)).toBe(true);
    expect(await servedIn("us", tester)).toBe(true);
    expect(await servedIn("us", stranger)).toBe(false);
  });

  it.each(["1001", "2002"])(
    "reads a bearer token's caller as the person %s, asked of the gate as them",
    async (externalId) => {
      world.externalId = externalId;
      expect(
        await mcpCallerOf(bearerCall(), "https://app.example")
      ).toMatchObject({
        outcome: "caller",
        caller: { subjectHash: subjectHash("telegram", externalId) },
      });
    }
  );

  it("refuses a bearer token's caller the gate does not serve at internal", async () => {
    world.externalId = "3003";
    expect(await mcpCallerOf(bearerCall(), "https://app.example")).toEqual({
      outcome: "refused",
    });
  });

  it.each(["1001", "2002"])(
    "reaches the person %s at their A2A handle, asked of the gate as them",
    async (externalId) => {
      world.externalId = externalId;
      expect(await handleOwnerOf("h".repeat(22), new Date())).toMatchObject({
        market: "us",
        subjectHash: subjectHash("telegram", externalId),
      });
    }
  );

  it("reaches nobody at a handle whose person the gate does not serve at internal", async () => {
    world.externalId = "3003";
    expect(await handleOwnerOf("h".repeat(22), new Date())).toBeUndefined();
  });
});

describe("their own turn's agent tools ask the gate as them (AGB-gate-5)", () => {
  it.each([
    ["a founder", founder],
    ["an accepted tester", tester],
  ])(
    "lets %s find another agent: its card reached, verified and read through the screen",
    async (who, subject) => {
      const name = `Peer Booking Agent for ${who}`;
      cardNamed(name);
      const found = await agentFind.execute(
        { domain: "agents.peer.example" },
        turnOf(subject)
      );
      expect(found).toMatchObject({
        found: true,
        domain: "agents.peer.example",
        name,
        skills: ["Book a table"],
        verified: true,
      });
      expect(
        world.peer?.seen.map((seen) => new URL(seen.url).pathname)
      ).toContain("/.well-known/agent-card.json");
      expect(world.guarded.join("\n")).toContain(name);
    }
  );

  it.each([
    ["a founder", founder, "call-founder"],
    ["an accepted tester", tester, "call-tester"],
  ])(
    "lets %s send their words to another agent and read its answer through the screen",
    async (who, subject, callId) => {
      const answer = `Thursday at 7 is free for ${who}.`;
      peer.reply = {
        task: {
          id: "t-1",
          contextId: "c-1",
          status: {
            state: "TASK_STATE_COMPLETED",
            message: {
              messageId: "r1",
              role: "ROLE_AGENT",
              parts: [{ text: answer }],
            },
          },
        },
      };
      const sent = await agentAsk.execute(
        { recipient: "agents.peer.example", words: "Is Thursday at 7 free?" },
        turnOf(subject, callId)
      );
      expect(sent).toMatchObject({
        sent: true,
        to: "agents.peer.example",
        answer,
      });
      const posted = world.peer?.seen.filter((seen) => seen.method === "POST");
      expect(posted?.[0]?.body).toContain("Is Thursday at 7 free?");
      expect(world.guarded.join("\n")).toContain(answer);
    }
  );

  it.each([
    ["a founder", founder],
    ["an accepted tester", tester],
  ])(
    "shows %s a request another agent left, read through the screen",
    async (_who, subject) => {
      const words = `Lunch on Friday? ${subject.slice(0, 6)}`;
      const taskId = await storedRequest(words);
      const listed = z
        .object({
          requests: z.array(
            z.looseObject({ request: z.string(), words: z.string() })
          ),
        })
        .parse(await agentRequests.execute({}, turnOf(subject)));
      expect(
        listed.requests.find((one) => one.request === taskId)
      ).toMatchObject({ words, from: "agents.peer.example" });
      expect(world.guarded.join("\n")).toContain(words);
    }
  );

  it("refuses a stranger each tool, and reaches neither the agent nor the screen", async () => {
    const words = "Dinner on Saturday?";
    await storedRequest(words);
    const found = await agentFind.execute(
      { domain: "agents.peer.example" },
      turnOf(stranger)
    );
    const sent = await agentAsk.execute(
      { recipient: "agents.peer.example", words: "Is Thursday at 7 free?" },
      turnOf(stranger, "call-stranger")
    );
    const listed = await agentRequests.execute({}, turnOf(stranger));
    expect(found).toMatchObject({ found: false });
    expect(sent).toMatchObject({ sent: false });
    expect(JSON.stringify(listed)).not.toContain(words);
    expect(world.peer?.seen).toEqual([]);
    expect(world.guarded).toEqual([]);
  });
});

describe("an app's errand passes its screen as the person it is for (AGB-gate-6)", () => {
  const errand = "Find three places for dinner near me on Friday.";

  it.each([
    ["a founder", founder],
    ["an accepted tester", tester],
  ])("runs %s's app errand past the screen", async (who, subject) => {
    // Words of this test's own: the screen keeps a verdict on words it read (CO-3).
    const words = `${errand} For ${who}.`;
    world.routineSubject = subject;
    world.claim = appErrandClaim(words);
    await dispatchDueWork(to);
    expect(world.guarded.join("\n")).toContain(words);
    expect(world.ended).toEqual([]);
    expect(world.sent).toHaveLength(1);
    expect(world.sent[0]).toContain(words);
    // Its words went on the ledger first, by their digests alone, for the routine's chat (PRG250),
    // each paragraph by its own, as the gate reads a turn eve may have joined (PRG257).
    const sent = world.sent[0] ?? "";
    const digests = sessionParagraphDigests(sessionLedgerKey(), sent);
    const kept = await database
      .selectDistinct({ digest: sessionWords.digest })
      .from(sessionWords)
      .where(
        and(
          inArray(sessionWords.digest, [...digests]),
          eq(sessionWords.conversationId, routineConversation)
        )
      );
    expect(kept.map(({ digest }) => digest).toSorted()).toEqual(
      [...digests].toSorted()
    );
    // The paragraph with this run's own words, under the routine's chat alone.
    const own = sessionParagraphs(sent).find((paragraph) =>
      paragraph.includes(words)
    );
    const theirs = await database
      .select({ conversationId: sessionWords.conversationId })
      .from(sessionWords)
      .where(
        eq(
          sessionWords.digest,
          sessionWordsDigest(sessionLedgerKey(), own ?? "")
        )
      );
    expect(theirs).toEqual([{ conversationId: routineConversation }]);
  });

  it("starts no run of a stranger's app errand, nor of one whose person nobody can name", async () => {
    for (const subject of [stranger, undefined]) {
      world.routineSubject = subject;
      world.claim = appErrandClaim(errand);
      // oxlint-disable-next-line eslint/no-await-in-loop -- One person after another, each its own tick.
      await dispatchDueWork(to);
    }
    expect(world.guarded).toEqual([]);
    expect(world.sent).toEqual([]);
    expect(world.ended).toEqual([
      expect.objectContaining({ kind: "blocked" }),
      expect.objectContaining({ kind: "blocked" }),
    ]);
  });
});
