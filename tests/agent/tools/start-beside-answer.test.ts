/**
 * One ask, one answer path (OJ-1), on real SQL. The replay of 2026-11-21 showed the coordinator
 * calling `start_task` beside a tool that already answered the same message: S03's bill check
 * (its answer thrown away, the job's gutted one sent) and S04's spreadsheet (the job's late answer
 * then said what the turn had delivered was "not available"). Here a job started beside a tool of
 * its own turn whose result already answers it is not started, the turn is told to answer from that
 * result, and nothing else is said; a job started first is ended by the tool that answers it, with
 * its own stop reason; a tool that answers something else, failed, or a reading that does not come
 * leaves the job as before. A connector job with nothing connected reads nothing and is not
 * started. The decision layer is scripted. Made-up people, other names and another script than the
 * scenarios' own.
 */
import { seedRegistry } from "@tests/helpers/prompts";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { ScheduleToFn } from "eve/schedules";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import controlPlane from "@config/control-plane";
import type { JsonValue } from "@core/control-plane/types";
import type { DecideRequest } from "@core/ports/llm";
import * as Database from "@db";
import { appConnections } from "@db/schema/app-connections";
import { conversationTurns } from "@db/schema/messaging";
import { backgroundTasks } from "@db/schema/tasks";
import {
  claimBurst,
  ensureConversation,
  openConversationTurn,
  provisionChannelIdentity,
  storeInboundMessage,
} from "@db/services/messaging";
import { messagingAuth, turnAttributes } from "@agent/lib/messaging/attributes";
import { applyTreeSchema } from "@tests/helpers/living-world";
import { toolContextFor } from "@tests/helpers/tool-context";

const client = new PGlite();
const database = drizzle(client);

/** What the decision layer says to "does this tool's result already answer the job". */
interface Reading {
  answer: "yes" | "no" | "fails";
  asked: DecideRequest[];
}

const reading: Reading = { answer: "yes", asked: [] };

vi.mock("@compose/production", () => ({
  productionComposition: {
    // The day a person spends within, as the meter holds them (PRG212): the market's here.
    spendFor: (market: string) => controlPlane.markets[market]?.spend,
    // The real registry on its deployed seeds: questions are worded as production words them.
    get prompts() {
      return seedRegistry;
    },
    source: { effective: () => Promise.resolve({ plane: controlPlane }) },
    stackFor: () => ({
      llm: {
        decide: (request: DecideRequest) => {
          const ids = request.questions.map(({ id }) => id);
          if (!ids.includes("tool_already_answers_job")) {
            return Promise.reject(new Error("No model here."));
          }
          reading.asked.push(request);
          if (reading.answer === "fails") {
            return Promise.reject(new Error("Late."));
          }
          return Promise.resolve({
            answers: [
              {
                id: "tool_already_answers_job",
                value: reading.answer === "yes",
                probability: reading.answer === "yes" ? 0.93 : 0.08,
              },
            ],
          });
        },
      },
    }),
    meter: { flush: () => Promise.resolve() },
    telemetry: { newTraceId: () => "e".repeat(32) },
  },
}));
vi.mock("@agent/lib/turn-stack", () => ({
  turnStack: () =>
    Promise.resolve({
      stack: {
        authorize: () => Promise.resolve({ outcome: "allow", reasons: [] }),
        available: () => Promise.resolve(true),
      },
      ctl: () => ({ market: "dev", signal: new AbortController().signal }),
    }),
}));
const sent: string[] = [];
vi.mock("@agent/lib/messaging/delivery", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  sendOwed: (input: { readonly body: string }) => {
    sent.push(input.body);
    return Promise.resolve({ outcome: "sent", parts: [] });
  },
}));
vi.mock("@agent/lib/messaging/trace", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  auditLater: () => undefined,
  traceMetric: () => undefined,
}));
vi.mock("@agent/lib/orchestration/control", () => ({
  startWorker: () => Promise.resolve(),
  sendToWorker: () => Promise.resolve(),
  retireWorkers: () => Promise.resolve(),
  tickSoon: () => undefined,
}));
vi.mock("@agent/lib/orchestration/status", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  silenceLaterFor: () => undefined,
  settleJobCardSoon: () => undefined,
}));
vi.mock("@agent/lib/orchestration/fan-in", () => ({
  deliverIfFinished: () => Promise.resolve(),
}));
vi.mock("@agent/lib/topics/open", () => ({ openTopicSoon: () => undefined }));
vi.mock("@agent/lib/messaging/incident-line", () => ({
  tellOfIncident: () => Promise.resolve(),
}));
vi.mock("@agent/lib/errands/siblings", () => ({
  tellSiblingsOf: () => Promise.resolve(),
}));

const {
  endJobsAnsweredBy,
  noteAnsweringRequested,
  noteAnsweringSettled,
  startTaskFromTurn,
  withJobsAnswered,
} = await import("@agent/lib/orchestration/start");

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
  reading.answer = "yes";
  reading.asked = [];
  sent.length = 0;
});

let count = 0;

/** A person's turn with one message, and a way to start a job on it. */
async function aTurn(body: string) {
  count += 1;
  const externalId = `beside-${String(count)}`;
  const { identity } = await provisionChannelIdentity(database, {
    channel: "simulator",
    externalId,
    market: "dev",
    method: "channel_sender",
    syntheticEmail: `${externalId}@channel.invalid`,
  });
  const conversationId = await ensureConversation(database, {
    channel: "simulator",
    providerConversationId: `thread-${externalId}`,
    userId: identity.userId,
    market: "dev",
  });
  const stored = await storeInboundMessage(database, {
    conversationId,
    channel: "simulator",
    providerEventId: `event-${externalId}`,
    providerMessageId: `message-${externalId}`,
    body,
  });
  const turnKey = `turn-${externalId}`;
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
    tags: {},
  });
  const auth = {
    current: messagingAuth({
      userId: identity.userId,
      channel: "simulator",
      conversationId,
      conversation: { channel: "simulator", conversationId: "thread" },
      market: "dev",
      route: "tools",
      turnKey,
      inboundId: stored.id,
      subjectHash: "abcdefabcdefabcd",
    }),
    initiator: null,
  };
  const turn = turnAttributes(auth);
  if (!turn) throw new Error("No turn.");
  const start = (job: {
    readonly kind: "code" | "research" | "connector";
    readonly label: string;
    readonly assignment: string;
  }) =>
    startTaskFromTurn(
      { ...toolContextFor({ auth }), to: vi.fn<ScheduleToFn>() },
      turn,
      { ...job, firstLine: `Working on ${job.label}.` }
    );
  const roots = async () =>
    (
      await database
        .select()
        .from(backgroundTasks)
        .where(eq(backgroundTasks.conversationId, conversationId))
    ).filter(({ id, rootId }) => id === rootId);
  const tags = async () =>
    (
      await database
        .select({ tags: conversationTurns.tags })
        .from(conversationTurns)
        .where(eq(conversationTurns.turnKey, turnKey))
    )[0]?.tags ?? {};
  return { turn, turnKey, start, roots, tags, userId: identity.userId };
}

/** A tool of the turn, asked for and back, as the hook keeps it. */
function toolCame(
  turnKey: string,
  callId: string,
  name: string,
  output: JsonValue | undefined,
  completed = true
) {
  noteAnsweringRequested(turnKey, callId, name);
  return noteAnsweringSettled(turnKey, callId, {
    completed,
    text: output === undefined ? undefined : JSON.stringify(output),
  });
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 200));

describe("a job started beside a tool that already answered it (OJ-1)", () => {
  it("is not started, and the turn is told to answer from the tool (a bill check, English)", async () => {
    const t = await aTurn(
      "Here's the contract and the PO for Halvorsen's invoice. What do I pay and by when?"
    );
    toolCame(t.turnKey, "call-bill", "check_bill", {
      total: 4120,
      due: "2027-01-14",
      differences: ["one line billed twice"],
    });
    const answer = await t.start({
      kind: "code",
      label: "Halvorsen invoice against contract",
      assignment: "Check the invoice against the contract and the PO.",
    });
    expect(answer.started).toBe(false);
    expect(answer.note).toContain("check_bill on this turn already answered");
    expect(answer.note).toContain("say nothing about a job");
    expect(await t.roots()).toHaveLength(0);
    // No first line went: the turn's own answer is the one they get.
    expect(sent).toHaveLength(0);
    await settle();
    expect(await t.tags()).toMatchObject({
      job_answered_in_turn: "check_bill",
    });
  }, 30_000);

  it("is not started beside a made page, asked in Hindi in Devanagari", async () => {
    const t = await aTurn(
      "अगले हफ़्ते की टीम मीटिंग का पूरा कार्यक्रम एक पेज पर बना दो, समय के साथ"
    );
    toolCame(t.turnKey, "call-page", "make_page", {
      made: true,
      title: "टीम मीटिंग का कार्यक्रम",
      sections: 4,
    });
    const answer = await t.start({
      kind: "research",
      label: "टीम मीटिंग कार्यक्रम",
      assignment: "Lay out next week's team meeting plan with times.",
    });
    expect(answer.started).toBe(false);
    expect(answer.note).toContain("make_page");
    expect(await t.roots()).toHaveLength(0);
  }, 30_000);

  it("waits for a tool of its own step, then is not started (the other order of one step)", async () => {
    const t = await aTurn("split this dinner bill between Ines, Tomás and me");
    noteAnsweringRequested(t.turnKey, "call-split", "split_bill");
    const starting = t.start({
      kind: "code",
      label: "Dinner bill split",
      assignment: "Split the bill three ways with the service charge.",
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    noteAnsweringSettled(t.turnKey, "call-split", {
      completed: true,
      text: JSON.stringify({ each: [{ name: "Ines", owes: 41.5 }] }),
    });
    const answer = await starting;
    expect(answer.started).toBe(false);
    expect(await t.roots()).toHaveLength(0);
  }, 30_000);

  it("starts as before when the tool's result answers something else", async () => {
    reading.answer = "no";
    const t = await aTurn(
      "make the quote a document, and find the current visa fee for Kenya"
    );
    toolCame(t.turnKey, "call-doc", "make_document", { made: "quote.docx" });
    const answer = await t.start({
      kind: "research",
      label: "Kenya visa fee",
      assignment: "Find the current e-visa fee for Kenya on official pages.",
    });
    expect(answer.started).toBe(true);
    expect(reading.asked).toHaveLength(1);
    expect(await t.roots()).toHaveLength(1);
  }, 30_000);

  it("starts as before when the tool failed, or the reading does not come", async () => {
    const failed = await aTurn("check my electricity bill for mistakes");
    toolCame(failed.turnKey, "call-bad", "check_bill", undefined, false);
    expect(
      (
        await failed.start({
          kind: "code",
          label: "Electricity bill check",
          assignment: "Check the electricity bill line by line.",
        })
      ).started
    ).toBe(true);
    expect(reading.asked).toHaveLength(0);
    reading.answer = "fails";
    const late = await aTurn("check the gym invoice");
    toolCame(late.turnKey, "call-gym", "check_bill", { total: 89 });
    expect(
      (
        await late.start({
          kind: "code",
          label: "Gym invoice check",
          assignment: "Check the gym invoice.",
        })
      ).started
    ).toBe(true);
  }, 30_000);

  it("starts as before with no answering tool on the turn, and asks nothing", async () => {
    const t = await aTurn("compare three standing desks under 400 euros");
    const answer = await t.start({
      kind: "research",
      label: "Standing desks under 400 euros",
      assignment: "Compare three standing desks under 400 euros.",
    });
    expect(answer.started).toBe(true);
    expect(reading.asked).toHaveLength(0);
  }, 30_000);
});

describe("a job started first, answered by a tool after it (OJ-1)", () => {
  it("ends with its own stop reason, before any step", async () => {
    const t = await aTurn("total my October card statement by category");
    const answer = await t.start({
      kind: "code",
      label: "October statement by category",
      assignment: "Total the October statement by category.",
    });
    expect(answer.started).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 5));
    noteAnsweringRequested(t.turnKey, "call-later", "make_document");
    const call = noteAnsweringSettled(t.turnKey, "call-later", {
      completed: true,
      text: JSON.stringify({ made: "october-by-category.xlsx", totals: 6 }),
    });
    if (!call) throw new Error("No call kept.");
    const ended = await endJobsAnsweredBy(t.turn, call);
    expect(ended).toHaveLength(1);
    const [root] = await t.roots();
    expect(root?.status).toBe("cancelled");
    expect(root?.stopReason).toBe("answered_in_turn");
  }, 30_000);

  it("leaves a job the tool did not answer running", async () => {
    reading.answer = "no";
    const t = await aTurn(
      "chart my steps, and find a running club near Coimbra"
    );
    await t.start({
      kind: "research",
      label: "Running club near Coimbra",
      assignment: "Find running clubs near Coimbra.",
    });
    await new Promise((resolve) => setTimeout(resolve, 5));
    noteAnsweringRequested(t.turnKey, "call-chart", "make_document");
    const call = noteAnsweringSettled(t.turnKey, "call-chart", {
      completed: true,
      text: JSON.stringify({ made: "steps.xlsx" }),
    });
    if (!call) throw new Error("No call kept.");
    expect(await endJobsAnsweredBy(t.turn, call)).toHaveLength(0);
    const [root] = await t.roots();
    expect(root?.status).not.toBe("cancelled");
  }, 30_000);
});

describe("a job started first in the same step, answered by the tool's own result (OX3)", () => {
  it("ends inside the tool, whose result tells the model so, and the hook asks nothing again", async () => {
    const t = await aTurn(
      "Mach mir eine Tabelle der Quartalsumsätze von Brunnhofer und Söhne"
    );
    const answer = await t.start({
      kind: "code",
      label: "Quartalsumsätze Brunnhofer",
      assignment: "Build a table of the quarter's sales by month.",
    });
    expect(answer.started).toBe(true);
    // The job has started, so this is the case where the model must hear that the tool covers it.
    // Its start is a reaction on their message, never a line (ONR5: "A background job: its start
    // is a reaction, its hand-back one message"), and the model is told so.
    expect(sent).toEqual([]);
    expect(JSON.stringify(answer)).toContain(
      "A reaction on their message says it started."
    );
    await new Promise((resolve) => setTimeout(resolve, 5));
    noteAnsweringRequested(t.turnKey, "call-sheet", "make_document");
    const result = await withJobsAnswered(
      t.turn,
      { callId: "call-sheet", name: "make_document" },
      { made: true, name: "umsaetze-q3.xlsx", holds: "3 months, 2 columns" }
    );
    expect(result).toMatchObject({ made: true });
    expect("job_stopped" in result ? result.job_stopped : "").toContain(
      "never say more is on its way"
    );
    const [root] = await t.roots();
    expect(root?.stopReason).toBe("answered_in_turn");
    expect(reading.asked).toHaveLength(1);
    // The hook then finds the tool already judged, and asks nothing more.
    const settled = noteAnsweringSettled(t.turnKey, "call-sheet", {
      completed: true,
      text: JSON.stringify(result),
    });
    expect(settled?.judged).toBe(true);
  }, 30_000);

  it("leaves the result as it was where it answers no job", async () => {
    reading.answer = "no";
    const t = await aTurn("एक PDF बना दो, और मुंबई के कोवर्किंग स्पेस भी ढूँढो");
    await t.start({
      kind: "research",
      label: "मुंबई कोवर्किंग",
      assignment: "Find coworking spaces in Mumbai under 10,000 a month.",
    });
    const result = await withJobsAnswered(
      t.turn,
      { callId: "call-pdf", name: "make_document" },
      { made: true, name: "notes.pdf" }
    );
    expect(result).not.toHaveProperty("job_stopped");
    const [root] = await t.roots();
    expect(root?.status).not.toBe("cancelled");
  }, 30_000);

  it("never ends a job that started after the tool was asked for", async () => {
    const t = await aTurn("split the cab fare with Ayodele and Kwame");
    await t.start({
      kind: "code",
      label: "Cab fare split",
      assignment: "Split the cab fare three ways.",
    });
    const ended = await endJobsAnsweredBy(t.turn, {
      name: "split_bill",
      requestedAt: Date.now() - 60_000,
      result: JSON.stringify({ done: true, total: "₦18,000" }),
    });
    expect(ended).toHaveLength(0);
    expect(reading.asked).toHaveLength(0);
  }, 30_000);
});

describe("a job that can read nothing (OJ-1, S10)", () => {
  it("is not started where nothing is connected", async () => {
    const t = await aTurn("what did we pay Brightwater Ltd in 2025?");
    const answer = await t.start({
      kind: "connector",
      label: "Payments to Brightwater 2025",
      assignment: "Search their mail for payments to Brightwater Ltd in 2025.",
    });
    expect(answer.started).toBe(false);
    expect(answer.note).toContain("no mail, calendar or contacts connected");
    expect(await t.roots()).toHaveLength(0);
  }, 30_000);

  // The founders' Yes of 2026-11-27 (OLK2): their Outlook was connected through the connection
  // service, the only account they had, and the job was refused as if nothing were connected.
  it("starts where their only account is an Outlook the connection service holds", async () => {
    const t = await aTurn("yes, summarise my recent Outlook emails");
    await database.insert(appConnections).values({
      id: `held-${t.turnKey}`,
      userId: t.userId,
      ownerRef: `u_${"f".repeat(64)}`,
      market: "dev",
      app: "outlook",
      sealedAccount: "v1.made.up.seal",
      connectKind: "oauth-managed",
      state: "active",
    });
    const answer = await t.start({
      kind: "connector",
      label: "Recent Outlook mail",
      assignment: "Summarise their recent Outlook emails.",
    });
    expect(answer.started).toBe(true);
    expect(await t.roots()).toHaveLength(1);
  }, 30_000);
});

describe("what a job reads as asked (acceptance test 16, 2026-11-26)", () => {
  it("leaves a code button's /start out, keeping their own words", async () => {
    const ask =
      "Go through my unread email from the last 3 days and tell me only what actually needs me.";
    const t = await aTurn(`/start LINK-062530\n/start LINK-823574\n${ask}`);
    const { askedInTurn } = await import("@agent/lib/orchestration/start");
    const asked = await askedInTurn(t.turn);
    expect(asked.request).toBe(ask);
    expect(asked.request).not.toContain("LINK-");
  }, 30_000);
});
