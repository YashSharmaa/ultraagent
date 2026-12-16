/**
 * ORL1 and ORL2 through the real fan-in, on real SQL (PGlite with the tree's migrations): a person
 * who connected their calendar and mail asks about their own day, their free times or their inbox,
 * and the job's worker read it. Where the own-records check cuts every claim, or its reading times
 * out twice, they get our code's lines of what was read, item by item on their clock, and never
 * "couldn't back up ... A link or file to work from would help". Where the reading answers, once or
 * on its one re-ask after a late first, the worker's own answer stands. The judge, the screen and
 * the decision layer are stood in for at their own boundaries; the figure reading, the outcome and
 * the fan-in are the real ones. Made-up people, events and mail.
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
import * as Database from "@db";
import { decideOutcome } from "@core/judge/verdict";
import { framedFromModel } from "@core/control-plane/registry/framed";
import { seedPrompts, seedRegistry } from "@tests/helpers/prompts";
import type { ClaimJudgment } from "@core/judge/verdict";
import { workerKinds } from "@core/orchestration/kinds";
import type { JsonObject } from "@core/control-plane/types";
import type { DecideRequest, DecideResult } from "@core/ports/llm";
import type { EvidenceItem, WorkerClaim } from "@core/orchestration/report";
import { backgroundTasks } from "@db/schema/tasks";
import { channelIdentities } from "@db/schema/messaging";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import { moveTask, saveEvidence, saveTaskReport } from "@db/services/tasks";

/** How the decision layer answers the own-records claim questions in this case. */
type Reading = "yes" | "no" | "late" | "late then yes";

interface State {
  readonly results: string[];
  reading: Reading;
  /** How many own-records questions were asked, each try counted. */
  asked: number;
}
const state = vi.hoisted((): State => ({
  results: [],
  reading: "no",
  asked: 0,
}));

vi.mock("@agent/lib/orchestration/control", () => ({
  tickSoon: () => undefined,
  retireWorkers: async () => undefined,
}));
vi.mock("@agent/lib/messaging/proactive", () => ({
  deliverWorkResult: async (input: { text: string }) => {
    state.results.push(input.text);
    return { outcome: "sent" };
  },
}));
vi.mock("@agent/lib/documents/results", async (original) => ({
  ...(await original<object>()),
  prepareResultFile: async () => undefined,
}));
// The judge supports every claim: what is held to the test is the own-records reading after it.
vi.mock("@agent/lib/orchestration/judge", () => ({
  judgeResult: async (input: {
    readonly claims: readonly WorkerClaim[];
    readonly stood?: ReadonlySet<WorkerClaim>;
    readonly onJudged?: (
      judgments: readonly ClaimJudgment[],
      steering: {
        readonly sure: ReadonlySet<string>;
        readonly known: ReadonlyMap<string, number>;
        readonly flagged: ReadonlySet<string>;
        readonly unread: ReadonlySet<string>;
      }
    ) => void;
  }) => {
    const judgments = input.claims.map((claim): ClaimJudgment => ({
      claim,
      state: "supported",
    }));
    input.onJudged?.(judgments, {
      sure: new Set(),
      known: new Map(),
      flagged: new Set(),
      unread: new Set(),
    });
    return decideOutcome({
      prompts: seedPrompts,
      judgments: judgments.map((judged) =>
        Object.assign({ said: framedFromModel(judged.claim.text) }, judged)
      ),
      coverage: "complete",
      mayRetry: false,
      stood: input.stood,
    });
  },
}));
// The screen passes every text; its port is stood in for as every reading's test does.
vi.mock("@agent/lib/messaging/screen", async (original) => ({
  ...(await original<object>()),
  ...(await import("@tests/helpers/background-screen")).backgroundScreen({
    held: () => false,
  }),
}));
vi.mock("@compose/production", async () => {
  const { default: plane } = await import("@config/control-plane");
  /** The decision layer: the own-records claim questions answered as the case says, else none. */
  const decide = async (
    request: DecideRequest,
    ctl: { readonly signal: AbortSignal }
  ): Promise<DecideResult> => {
    if (!request.questions.every(({ id }) => id.startsWith("claim_stated_"))) {
      throw new Error("No decision layer here.");
    }
    state.asked += 1;
    const late =
      state.reading === "late" ||
      (state.reading === "late then yes" && state.asked === 1);
    if (late) {
      // Never answers: the call's own deadline ends it, as a late arm's does.
      await new Promise((_resolve, reject) => {
        ctl.signal.addEventListener("abort", () => {
          reject(new Error("The call ran out of time."));
        });
      });
    }
    const chance = state.reading === "no" ? 0.05 : 0.95;
    return {
      answers: request.questions.map(({ id }) => ({
        id,
        value: chance >= 0.5,
        probability: chance,
      })),
      usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
      answeredBy: "typesafe",
    };
  };
  return {
    productionComposition: {
      get prompts() {
        return seedRegistry;
      },
      source: { effective: async () => ({ plane }) },
      meter: { flush: async () => undefined },
      stackFor: () => ({ llm: { decide }, contentScreen: {} }),
      telemetry: {
        metric: () => undefined,
        span: () => undefined,
        newTraceId: () => "0".repeat(32),
      },
      ledger: {
        require: async () => undefined,
        record: async () => undefined,
      },
    },
  };
});

const client = new PGlite();
const database = drizzle(client);
const { concludeWorker } = await import("@agent/lib/orchestration/outcome");

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
}, 120_000);
afterAll(async () => {
  await client.close();
});
beforeEach(() => {
  state.results.length = 0;
  state.reading = "no";
  state.asked = 0;
});

/** A read as our connector door keeps it: the screened JSON, its whole lists named. */
const kept = (id: string, read: JsonObject): EvidenceItem => ({
  id,
  kind: "connector",
  source: "connector_read",
  text: JSON.stringify(read),
});

const day = kept("day", {
  events: [
    {
      id: "e1",
      summary: "Standup",
      start: "2026-12-09T10:00:00+05:30",
      end: "2026-12-09T10:30:00+05:30",
    },
    {
      id: "e2",
      summary: "Lunch with Priya",
      start: "2026-12-09T13:00:00+05:30",
      end: "2026-12-09T14:00:00+05:30",
    },
    {
      id: "e3",
      summary: "Board pack review",
      start: "2026-12-09T16:00:00+05:30",
      end: "2026-12-09T17:00:00+05:30",
    },
  ],
  listed_whole: ["events"],
});

const free = kept("free", {
  found: true,
  slots: [
    {
      start: "2026-12-14T04:30:00.000Z",
      end: "2026-12-14T05:30:00.000Z",
      clocks: [{ name: "Asha", time: "Mon 14 Dec, 10:00 am IST" }],
      insideEveryonesHours: true,
      stretches: [],
    },
    {
      start: "2026-12-15T09:00:00.000Z",
      end: "2026-12-15T10:00:00.000Z",
      clocks: [{ name: "Asha", time: "Tue 15 Dec, 2:30 pm IST" }],
      insideEveryonesHours: true,
      stretches: [],
    },
  ],
  insideEveryonesHours: true,
  unseenCalendars: [],
  note: "Show each slot on everyone's clock as listed.",
});

const inbox = kept("inbox", {
  messages: [
    {
      id: "m1",
      threadId: "t1",
      from: "Priya Shah <priya@acme.example>",
      subject: "Invoice for November",
      date: "Mon, 7 Dec 2026 10:15:00 +0530",
      snippet: "Could you confirm the amount?",
      labels: ["INBOX"],
    },
    {
      id: "m2",
      threadId: "t2",
      from: "rohan@builders.example",
      subject: "Site visit on Friday",
      date: "Tue, 8 Dec 2026 18:40:00 +0530",
      snippet: "Does Friday work?",
      labels: ["INBOX"],
    },
  ],
  listed_whole: ["messages"],
});

/** A connector job its worker handed back, in a chat whose zone is India's. */
async function handedBack(input: {
  readonly name: string;
  readonly request: string;
  readonly evidence: readonly EvidenceItem[];
  readonly claims: readonly string[];
}) {
  const { identity } = await provisionChannelIdentity(database, {
    channel: "simulator",
    externalId: `own-lines-${input.name}`,
    market: "dev",
    method: "channel_sender",
    syntheticEmail: `own-lines-${input.name}@channel.invalid`,
  });
  await database
    .update(channelIdentities)
    .set({ timezone: "Asia/Kolkata", timezoneSource: "stated" })
    .where(eq(channelIdentities.userId, identity.userId));
  const conversationId = await ensureConversation(database, {
    channel: "simulator",
    providerConversationId: `thread-own-lines-${input.name}`,
    userId: identity.userId,
    market: "dev",
  });
  const id = randomUUID();
  const spec = workerKinds.connector;
  await database.insert(backgroundTasks).values({
    id,
    rootId: id,
    conversationId,
    userId: identity.userId,
    market: "dev",
    channel: "simulator",
    subjectHash: "h",
    originTurnKey: `turn-${input.name}`,
    kind: "connector",
    label: "your day",
    request: input.request,
    assignment: input.request,
    grantedTools: [...spec.tools],
    readOnly: spec.readOnly,
    tainted: false,
    stepLimit: spec.stepLimit,
    deadlineAt: new Date(Date.now() + spec.deadlineMs),
    budgetMicros: spec.budgetMicros,
    traceId: randomUUID().replaceAll("-", ""),
  });
  await saveEvidence(database, { taskId: id, items: [...input.evidence] });
  await moveTask(database, { taskId: id, to: "running", now: Date.now() });
  const ids = input.evidence.map((item) => item.id);
  await saveTaskReport(database, {
    taskId: id,
    report: {
      claims: input.claims.map((text) => ({ text, evidence: ids })),
      could_not_check: [],
    },
  });
  await concludeWorker(id, { canContinue: false });
  return { said: state.results.join("\n"), messages: state.results.length };
}

/** Never the honest line's "couldn't back up", nor its ask for a link or a file. */
function expectNoHonestLine(said: string) {
  expect(said).not.toMatch(/couldn't back up|won't guess/iu);
  expect(said).not.toMatch(/link or file/iu);
}

const dayClaim =
  "Your day has a standup, lunch with Priya and the board pack review.";
const freeClaim = "You have free time early next week for the board pack.";
const inboxClaim = "Priya is waiting on you about her invoice.";

const asks = [
  {
    case: "a calendar day, in English",
    request: "what's on my day today?",
    evidence: [day],
    claim: dayClaim,
    lines: [
      "Here's what I read on your calendar (3):",
      "• Standup, Wed 9 Dec, 10:00-10:30 am IST",
      "• Lunch with Priya, Wed 9 Dec, 1:00-2:00 pm IST",
      "• Board pack review, Wed 9 Dec, 4:00-5:00 pm IST",
    ],
  },
  {
    case: "a calendar day, in Hinglish",
    request: "aaj mere calendar mein kya hai, bata do na",
    evidence: [day],
    claim: dayClaim,
    lines: [
      "Aapke calendar mein maine yeh padha (3):",
      "• Standup, Wed 9 Dec, 10:00-10:30 am IST",
    ],
  },
  {
    case: "free times, in English",
    request: "free times on my calendar this week?",
    evidence: [free],
    claim: freeClaim,
    lines: [
      "Here are the free times I found on your calendar (2):",
      "• Mon 14 Dec, 10:00-11:00 am IST",
      "• Tue 15 Dec, 2:30-3:30 pm IST",
    ],
  },
  {
    case: "free times, in Hinglish",
    request: "is hafte mere calendar mein free time kab hai?",
    evidence: [free],
    claim: freeClaim,
    lines: [
      "Aapke calendar mein mujhe yeh free time mile (2):",
      "• Mon 14 Dec, 10:00-11:00 am IST",
    ],
  },
  {
    case: "an inbox, in English",
    request: "anything I need to reply to?",
    evidence: [inbox],
    claim: inboxClaim,
    lines: [
      "Here's what I read in your mail (2):",
      '• Priya Shah, "Invoice for November", Mon 7 Dec',
      '• rohan@builders.example, "Site visit on Friday", Tue 8 Dec',
    ],
  },
  {
    case: "an inbox, in Hinglish",
    request: "kya koi mail hai jiska mujhe jawab dena hai?",
    evidence: [inbox],
    claim: inboxClaim,
    lines: [
      "Aapke mail mein maine yeh padha (2):",
      '• Priya Shah, "Invoice for November", Mon 7 Dec',
    ],
  },
] as const;

describe("their own calendar and mail, read, with every claim cut (ORL1)", () => {
  for (const ask of asks) {
    it(`says what was read, item by item, where the check cuts: ${ask.case}`, async () => {
      state.reading = "no";
      const result = await handedBack({
        name: `cut-${ask.case}`,
        request: ask.request,
        evidence: ask.evidence,
        claims: [ask.claim],
      });
      expect(result.messages).toBe(1);
      for (const line of ask.lines) expect(result.said).toContain(line);
      expectNoHonestLine(result.said);
      // Nothing that judges: the worker's cut claim is never said.
      expect(result.said).not.toContain(ask.claim);
    });
  }

  it("says the same where the reading is late twice, after its one re-ask (ORL2)", async () => {
    state.reading = "late";
    const result = await handedBack({
      name: "late-day",
      request: "what's on my day today?",
      evidence: [day],
      claims: [dayClaim],
    });
    expect(state.asked).toBe(2);
    expect(result.messages).toBe(1);
    expect(result.said).toContain(
      "• Lunch with Priya, Wed 9 Dec, 1:00-2:00 pm IST"
    );
    expectNoHonestLine(result.said);
  }, 20_000);

  it("keeps the worker's own answer where the reading passes", async () => {
    state.reading = "yes";
    const result = await handedBack({
      name: "pass-inbox",
      request: "anything I need to reply to?",
      evidence: [inbox],
      claims: [inboxClaim],
    });
    expect(result.messages).toBe(1);
    expect(result.said).toContain(inboxClaim);
    expect(result.said).not.toContain("Here's what I read in your mail");
    expectNoHonestLine(result.said);
  });

  it("keeps the worker's own answer where the reading passes on its one re-ask after a late first (ORL2)", async () => {
    state.reading = "late then yes";
    const result = await handedBack({
      name: "late-then-pass-free",
      request: "free times on my calendar this week?",
      evidence: [free],
      claims: [freeClaim],
    });
    expect(state.asked).toBe(2);
    expect(result.said).toContain(freeClaim);
    expectNoHonestLine(result.said);
  }, 20_000);

  it("keeps the line it said before where no read of theirs came back", async () => {
    state.reading = "no";
    const result = await handedBack({
      name: "no-read",
      request: "what's on my day today?",
      evidence: [],
      claims: [dayClaim],
    });
    expect(result.messages).toBe(1);
    expect(result.said).not.toContain("Here's what I read");
    expect(result.said).not.toContain(dayClaim);
  });
});
