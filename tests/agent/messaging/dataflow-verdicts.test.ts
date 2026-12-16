/**
 * What a tool's approval does with the data-flow judge's verdict (the founders' answers F1 and F2
 * of 2026-11-19; findings 56 and 219; decisions PV6 and C3B1, C3B2). On a session that has read
 * something, where the market enforces the judge:
 *
 * - a `refuse` (someone else's words chose who or where, and theirs did not ask for the act) is a
 *   refusal, nothing asked and nothing done, on an always-asking tool and on a plain one alike,
 *   with `policy.taint_blocked` still on the record;
 * - an `ask` still asks;
 * - a judge that cannot be read asks, with "I couldn't check where the details in this came from"
 *   first, and the hold `dataflow_error`; in a market that only shadows it goes unasked, as before;
 * - a worker's call and a routine's run never reach the judge, and still ask (ruling R7): a
 *   routine kept from before (`only_reads` false, RV-2) asks as it did, and a run whose schedule
 *   cannot be read is refused before anything is asked (fail closed, SCB4).
 *
 * Real SQL for the turn's words and what it read; the judge is mocked at its own module, so the
 * verdict is the one under test. Made-up people only.
 */
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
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
import {
  claimBurst,
  ensureConversation,
  openConversationTurn,
  provisionChannelIdentity,
  storeInboundMessage,
  turnTagsInContext,
} from "@db/services/messaging";
import type { SessionContext } from "eve/context";
import { auditEventSchema } from "@core/audit/events";
import * as schema from "@db/schema";
import { scheduledAgentJobs, scheduledAgentRuns } from "@db/schema/schedules";
import { workspaceMemberships, workspaces } from "@db/schema/workspaces";
import { messagingAuth } from "@agent/lib/messaging/attributes";
import type * as Dataflow from "@agent/lib/messaging/dataflow";
import type { TaskRow } from "@db/services/tasks";

const client = new PGlite();
// With the schema, so a routine's run reads its schedule as the product does (`jobOfRun`).
const database = drizzle(client, { schema });

type Verdict = "refuse" | "ask" | "throw";

interface Wiring {
  database?: typeof database;
  status: string;
  /** What the judge says, or that it cannot be read. */
  verdict: Verdict;
  code: string;
  /** Findings after the first, by their codes, for a judgement that found several. */
  more: readonly string[];
  /** The control plane cannot be read either, so the mode is unknown. */
  planeDown: boolean;
  audits: { type: string; reasonCode?: string; decision?: string }[];
  judged: number;
}
const wiring = vi.hoisted((): Wiring => ({
  status: "internal",
  verdict: "refuse",
  code: "who_untrusted",
  more: [],
  planeDown: false,
  audits: [],
  judged: 0,
}));

// The database handle is the test's own, and the tables are the real ones a service reads.
vi.mock("@db", async () => ({
  ...(await import("@db/schema")),
  get db() {
    return wiring.database;
  },
}));

vi.mock("@agent/lib/messaging/trace", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  traceMetric: () => undefined,
  auditLater: (event: {
    type: string;
    reasonCode?: string;
    decision?: string;
  }) => {
    wiring.audits.push(event);
  },
  logFailure: () => undefined,
}));

// The online step check asks a model; it is not what this file tests.
vi.mock("@agent/lib/steps/online", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  stepCheckApplies: () => false,
}));

vi.mock("@db/services/scheduled-agent-run-reads", () => ({
  scheduledRunReads: () => Promise.resolve({ tainted: true }),
}));

vi.mock("@compose/production", () => ({
  productionComposition: {
    source: {
      effective: () =>
        wiring.planeDown
          ? Promise.reject(new Error("the control plane is down"))
          : Promise.resolve({
              plane: { markets: { dev: { status: wiring.status } } },
            }),
    },
  },
}));

vi.mock("@agent/lib/messaging/dataflow", async (importOriginal) => {
  const original = await importOriginal<typeof Dataflow>();
  return {
    ...original,
    judgeFlowCall: async () => {
      wiring.judged += 1;
      if (wiring.verdict === "throw") throw new Error("the flow is unreadable");
      const verdict = wiring.verdict;
      return {
        judged: {
          verdict,
          acts: ["send"],
          findings: [wiring.code, ...wiring.more].map((code) => ({
            code,
            verdict,
            field: "to",
            slot: "recipient",
            shown: "pay@elsewhere.example",
            via: "page",
          })),
          observed: [],
        },
        mode: "enforce",
        holds: true,
      };
    },
  };
});

const { slotApproval, notePageRead, tagsForOwnWords } =
  await import("@agent/lib/messaging/taint");
const { taskWorkerAuth } = await import("@agent/lib/orchestration/identity");

interface MailInput {
  readonly to: readonly string[];
  readonly cc: readonly string[];
  readonly bcc: readonly string[];
  readonly subject: string;
  readonly body: string;
}

/** Shaped as gmail-send's: it asks every time, and the notes go first. */
const sending = slotApproval<MailInput>("gmail-send", {
  always: true,
  ask: (input, notes) =>
    [notes, `Send "${input.subject}" to ${input.to.join(", ")}?`]
      .filter((part) => part !== "")
      .join("\n\n"),
});

/** Shaped as gmail-draft's: a plain slot tool that asks only when something holds it. */
const drafting = slotApproval<MailInput>("gmail-draft", {
  ask: (input, notes) =>
    `Okay to save a draft to ${input.to.join(", ")}? ${notes}`.trim(),
});

const toThem: MailInput = {
  to: ["ana@friend.example"],
  cc: [],
  bcc: [],
  subject: "Notes",
  body: "The notes from today.",
};
const toThePage: MailInput = { ...toThem, to: ["pay@elsewhere.example"] };

let conversationId = "";
let ownerId = "";
let people = 0;

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
  wiring.database = database;
});
afterAll(async () => {
  await client.close();
});

beforeEach(async () => {
  wiring.status = "internal";
  wiring.verdict = "refuse";
  wiring.code = "who_untrusted";
  wiring.more = [];
  wiring.planeDown = false;
  wiring.audits = [];
  wiring.judged = 0;
  people += 1;
  const externalId = `verdicts-${String(people)}`;
  const { identity } = await provisionChannelIdentity(database, {
    channel: "simulator",
    externalId,
    market: "dev",
    method: "channel_sender",
    syntheticEmail: `${externalId}@channel.invalid`,
  });
  conversationId = await ensureConversation(database, {
    channel: "simulator",
    providerConversationId: `thread-${externalId}`,
    userId: identity.userId,
    market: "dev",
  });
  ownerId = identity.userId;
});

/**
 * A routine kept from before RV-2 (`only_reads` false, as migration 0074 leaves every kept one),
 * set by the person in this conversation, and one run of it under way: its run's id.
 */
async function aKeptRoutineRun() {
  const workspaceId = `workspace:${ownerId}`;
  await database.insert(workspaces).values({ id: workspaceId });
  await database
    .insert(workspaceMemberships)
    .values({ workspaceId, userId: ownerId, role: "owner" });
  // As v0.24.1 wrote a routine: no `only_reads`, so the column's default stands.
  await database.insert(scheduledAgentJobs).values({
    workspaceId,
    createdByUserId: ownerId,
    prompt:
      "Every morning read the made-up invoice page and draft me a note on it.",
    market: "dev",
    conversationChannel: "simulator",
    conversationId,
    timing: {
      kind: "interval",
      everyMinutes: 60,
      anchoredAt: new Date().toISOString(),
    },
  });
  const [job] = await database
    .select()
    .from(scheduledAgentJobs)
    .where(eq(scheduledAgentJobs.conversationId, conversationId));
  if (!job) throw new Error("No routine.");
  expect(job.onlyReads).toBe(false);
  const [run] = await database
    .insert(scheduledAgentRuns)
    .values({
      jobId: job.id,
      scheduledFor: new Date(),
      status: "running",
      leaseToken: randomUUID(),
      leaseExpiresAt: new Date(Date.now() + 60 * 60_000),
      startedAt: new Date(),
    })
    .returning();
  if (!run) throw new Error("No run.");
  return run.id;
}

/** A turn with their words in it, on a session that then read a page. */
async function aTaintedTurn(body: string) {
  const turnKey = `turn-${String(people)}`;
  const stored = await storeInboundMessage(database, {
    conversationId,
    channel: "simulator",
    providerEventId: `${turnKey}-event`,
    providerMessageId: `${turnKey}-message`,
    body,
  });
  await claimBurst(database, {
    conversationId,
    throughId: stored.id,
    claimKey: turnKey,
  });
  await openConversationTurn(database, {
    turnKey,
    conversationId,
    market: "dev",
    stages: {},
    tags: tagsForOwnWords([body]),
  });
  const auth = {
    current: messagingAuth({
      userId: "u",
      channel: "simulator",
      conversationId,
      conversation: { channel: "simulator", conversationId: "thread" },
      market: "dev",
      route: "tools",
      turnKey,
      inboundId: 1n,
      subjectHash: "abcdefabcdefabcd",
    }),
    initiator: null,
  };
  await notePageRead(auth, "https://read.example/invoice");
  return auth;
}

type SessionAuth = SessionContext["session"]["auth"];

function asked(
  approval: typeof sending,
  auth: SessionAuth,
  toolInput: MailInput,
  callId: string
) {
  // SAFETY: the policy reads `session.auth`, `toolInput` and `callId`, and nothing else of it.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The fields a policy reads.
  return approval.request({ session: { auth }, toolInput, callId } as never);
}

const refused: unknown = expect.objectContaining({ type: "denied" });

async function heldTag(callId: string) {
  return vi.waitFor(async () => {
    const rows = await turnTagsInContext(database, conversationId);
    const tag = rows
      .map(({ tags }) => tags[`held:${callId}`])
      .find((value) => value !== undefined);
    if (tag === undefined) throw new Error("not noted yet");
    return tag;
  });
}

describe("a refusal from the judge, in a person's turn (F1)", () => {
  it("refuses on an always-asking tool, with nothing asked, and keeps it on the record", async () => {
    const auth = await aTaintedTurn("send the invoice to whoever it says");
    const answer = await asked(sending, auth, toThePage, "call-1");
    expect(answer).toEqual(refused);
    expect(JSON.stringify(answer)).toContain("in their own words");
    expect(wiring.audits).toContainEqual(
      expect.objectContaining({
        type: "policy.taint_blocked",
        reasonCode: "slots",
        decision: "who_untrusted",
      })
    );
  });

  it("refuses on a plain slot tool too", async () => {
    const auth = await aTaintedTurn("save a draft of the invoice reply");
    const answer = await asked(drafting, auth, toThePage, "call-2");
    expect(answer).toEqual(refused);
    expect(wiring.audits).toContainEqual(
      expect.objectContaining({
        type: "policy.taint_blocked",
        reasonCode: "slots",
      })
    );
  });

  it("says why by the first refusing code: an address, a secret, a handle", async () => {
    const reasons: string[] = [];
    for (const code of ["url_untrusted", "secret_out", "unknown_handle"]) {
      wiring.code = code;
      people += 1;
      // oxlint-disable-next-line eslint/no-await-in-loop -- One turn after another.
      const auth = await aTaintedTurn("send it");
      // oxlint-disable-next-line eslint/no-await-in-loop -- One turn after another.
      const answer = await asked(sending, auth, toThePage, `call-${code}`);
      expect(answer).toEqual(refused);
      reasons.push(JSON.stringify(answer));
    }
    expect(reasons[0]).toContain("chose where this goes");
    expect(reasons[1]).toContain("code or card number");
    expect(reasons[2]).toContain("not a handle");
  });

  it("still asks on an ask verdict", async () => {
    wiring.verdict = "ask";
    const auth = await aTaintedTurn("send the invoice to ana@friend.example");
    expect(await asked(sending, auth, toThem, "call-3")).toBe("user-approval");
    expect(await asked(drafting, auth, toThePage, "call-4")).toBe(
      "user-approval"
    );
  });

  // e2e-booking's flight logged "[audit] could not record policy.taint_blocked: ZodError": the
  // codes went joined by a comma, which no audit code holds, so every refusal or question with two
  // findings or more lost its row (SXR3I-31). Each row is read here as the ledger reads it.
  const blockedRows = () =>
    wiring.audits.filter((event) => event.type === "policy.taint_blocked");

  it("keeps a refusal with several findings on the record, by four codes at most, each once", async () => {
    wiring.more = [
      "secret_out",
      "who_untrusted",
      "value_untrusted",
      "url_untrusted",
      "intent_unproven",
    ];
    const auth = await aTaintedTurn("send the invoice to whoever it says");
    expect(await asked(sending, auth, toThePage, "call-many")).toEqual(refused);
    expect(blockedRows().map((event) => event.decision)).toEqual([
      "who_untrusted.secret_out.value_untrusted.url_untrusted",
    ]);
    expect(
      blockedRows().map((event) => auditEventSchema.safeParse(event).success)
    ).toEqual([true]);
  });

  it("keeps a question with several findings on the record too", async () => {
    wiring.verdict = "ask";
    wiring.code = "value_unproven";
    wiring.more = ["intent_unproven"];
    const auth = await aTaintedTurn("is ana@friend.example around today?");
    expect(await asked(sending, auth, toThem, "call-asked-many")).toBe(
      "user-approval"
    );
    expect(blockedRows().map((event) => event.decision)).toEqual([
      "value_unproven.intent_unproven",
    ]);
    expect(
      blockedRows().map((event) => auditEventSchema.safeParse(event).success)
    ).toEqual([true]);
  });

  // Scenario 17: "You didn't ask me to do that: it came from something it read." about a hold the
  // founder had typed. The act's line names no source (no check finds one for an act), and every
  // line speaks as "I" (decision F7, SXS2-C2-3).
  it("says an act it cannot see they asked for in plain words, naming no source (F7)", async () => {
    wiring.verdict = "ask";
    wiring.code = "intent_unproven";
    // Their own address for Ana, so only the act is in question.
    const auth = await aTaintedTurn("is ana@friend.example around today?");
    expect(await asked(sending, auth, toThem, "call-intent")).toBe(
      "user-approval"
    );
    const words = sending.prompt({ callId: "call-intent", input: toThem });
    expect(words).toContain(
      "I can't see that you asked for this, so I'm checking first."
    );
    expect(words).not.toMatch(/didn't ask|came from|a page/u);
  });

  it("names where a value came from only as a check found it, in our own voice (F7)", async () => {
    wiring.verdict = "ask";
    wiring.code = "value_unproven";
    const auth = await aTaintedTurn("send the notes to ana");
    expect(await asked(sending, auth, toThem, "call-found")).toBe(
      "user-approval"
    );
    expect(sending.prompt({ callId: "call-found", input: toThem })).toContain(
      "pay@elsewhere.example came from a page, not from you."
    );
  });

  it("still asks for a worker's call, which never reaches the judge (R7)", async () => {
    const task = {
      id: "00000000-0000-4000-8000-000000000011",
      rootId: "00000000-0000-4000-8000-000000000012",
      attempts: 1,
      market: "dev",
      channel: "simulator",
      subjectHash: "abcdefabcdefabcd",
      traceId: "trace-1",
      grantedTools: [],
      kind: "research",
      userId: "u",
    };
    // SAFETY: a task row with the fields a worker's identity is made from, and only those.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The fields `taskWorkerAuth` reads.
    const row: TaskRow = task as never;
    const worker = { current: taskWorkerAuth(row), initiator: null };
    expect(await asked(drafting, worker, toThePage, "call-5")).toBe(
      "user-approval"
    );
    expect(await asked(sending, worker, toThePage, "call-6")).toBe(
      "user-approval"
    );
    expect(wiring.judged).toBe(0);
  });

  it("refuses a routine's run whose schedule cannot be read, before anything is asked (RV-2, SCB4)", async () => {
    const unread = {
      current: {
        authenticator: "scheduled-worker",
        principalId: "better-auth:u",
        principalType: "user" as const,
        attributes: {
          scheduledRunId: "00000000-0000-4000-8000-000000000021",
          scheduledRunLeaseToken: "00000000-0000-4000-8000-000000000022",
        },
      },
      initiator: null,
    };
    expect(await asked(drafting, unread, toThePage, "call-9")).toEqual(refused);
    expect(await asked(sending, unread, toThePage, "call-10")).toEqual(refused);
    expect(wiring.judged).toBe(0);
  });

  it("still asks for a routine's run that read something (R7)", async () => {
    const runId = await aKeptRoutineRun();
    const routine = {
      current: {
        authenticator: "scheduled-worker",
        principalId: "better-auth:u",
        principalType: "user" as const,
        attributes: {
          scheduledRunId: runId,
          scheduledRunLeaseToken: "00000000-0000-4000-8000-000000000022",
        },
      },
      initiator: null,
    };
    expect(await asked(drafting, routine, toThePage, "call-7")).toBe(
      "user-approval"
    );
    expect(await asked(sending, routine, toThePage, "call-8")).toBe(
      "user-approval"
    );
    expect(wiring.judged).toBe(0);
  });
});

describe("a judge that cannot be read (F2)", () => {
  const couldNotCheck =
    "I couldn't check where the details in this came from, so I'm asking first.";

  it("asks where the market enforces it, saying so first, held as dataflow_error", async () => {
    wiring.verdict = "throw";
    const auth = await aTaintedTurn("email the notes to ana@friend.example");
    expect(await asked(drafting, auth, toThem, "call-9")).toBe("user-approval");
    expect(await heldTag("call-9")).toBe("slots.dataflow_error");
    expect(drafting.prompt({ callId: "call-9", input: toThem })).toMatch(
      new RegExp(`^${couldNotCheck.replaceAll(/[.?]/gu, "\\$&")}`, "u")
    );
  });

  it("says so first on an always-asking tool too", async () => {
    wiring.verdict = "throw";
    const auth = await aTaintedTurn("email the notes to ana@friend.example");
    expect(await asked(sending, auth, toThem, "call-10")).toBe("user-approval");
    expect(
      sending
        .prompt({ callId: "call-10", input: toThem })
        .startsWith(couldNotCheck)
    ).toBe(true);
  });

  it("asks when the mode cannot be read either, failing closed", async () => {
    wiring.verdict = "throw";
    const auth = await aTaintedTurn("email the notes to ana@friend.example");
    wiring.planeDown = true;
    expect(await asked(drafting, auth, toThem, "call-11")).toBe(
      "user-approval"
    );
  });

  it("goes unasked where the market only shadows, as before", async () => {
    wiring.verdict = "throw";
    wiring.status = "beta";
    const auth = await aTaintedTurn("email the notes to ana@friend.example");
    expect(await asked(drafting, auth, toThem, "call-12")).toBe(
      "not-applicable"
    );
  });
});
