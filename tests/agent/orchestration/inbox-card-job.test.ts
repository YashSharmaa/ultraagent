/**
 * A connector job asked what in their inbox needs them is the inbox card's (decision SXS3-18, the
 * cold check of step x3). The acceptance run's "Go through my unread email from the last 3 days and
 * tell me only what actually needs me. Then draft a reply to the most urgent one, but don't send
 * it." (2026-11-26, scenario 16) ran as a background connector job: 2 min 18 s for one job alert,
 * "I couldn't find this in what I read", and no draft. Step x3 pointed the card's own words at the
 * ask, and nothing in code stopped the job. Here the job's start asks one typed question beside its
 * others where the card's tool is on the turn, and a clear yes starts nothing and names the card;
 * a no, an unsure answer, a turn without a mailbox and any other kind start as before. On real SQL;
 * the decision layer is scripted per question.
 */
import { seedPrompts, seedRegistry } from "@tests/helpers/prompts";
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
import type { DecideAnswer, DecideRequest } from "@core/ports/llm";
import type { TaskKind } from "@core/orchestration/kinds";
import {
  inboxCardQuestion,
  inboxCardRefusal,
  isTheInboxCards,
} from "@core/orchestration/job-kind";
import * as Database from "@db";
import { backgroundTasks } from "@db/schema";
import { appConnections } from "@db/schema/app-connections";
import { connectorAccounts } from "@db/schema/connectors";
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

const state = vi.hoisted(() => ({
  /** Each question's scripted answer by id; any other is a clear no. */
  answers: new Map<string, Omit<DecideAnswer, "id">>(),
  asked: new Array<readonly string[]>(),
}));

vi.mock("@compose/production", async () => {
  const { default: plane } = await import("@config/control-plane");
  return {
    productionComposition: {
      // A job's day is the market's, as the meter holds the person to it (PRG212).
      spendFor: (market: string) => plane.markets[market]?.spend,
      // The real registry on its deployed seeds: questions are worded as production words them.
      get prompts() {
        return seedRegistry;
      },
      source: { effective: () => Promise.resolve({ plane }) },
      stackFor: () => ({
        available: () => Promise.resolve(true),
        llm: {
          decide: (request: DecideRequest) => {
            state.asked.push(request.questions.map(({ id }) => id));
            return Promise.resolve({
              answers: request.questions.map(
                ({ id }) =>
                  ({
                    id,
                    ...(state.answers.get(id) ?? {
                      value: false,
                      probability: 0.03,
                    }),
                  }) satisfies DecideAnswer
              ),
            });
          },
        },
      }),
      meter: { flush: () => Promise.resolve() },
      telemetry: { newTraceId: () => "f".repeat(32) },
    },
  };
});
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
vi.mock("@agent/lib/messaging/delivery", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  sendOwed: () => Promise.resolve({ outcome: "sent", parts: [] }),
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
}));
vi.mock("@agent/lib/orchestration/status", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  silenceLaterFor: () => undefined,
}));
vi.mock("@agent/lib/topics/open", () => ({ openTopicSoon: () => undefined }));
vi.mock("@agent/lib/messaging/incident-line", () => ({
  tellOfIncident: () => Promise.resolve(),
}));
vi.mock("@agent/lib/errands/siblings", () => ({
  tellSiblingsOf: () => Promise.resolve(),
}));

const { startTaskFromTurn } = await import("@agent/lib/orchestration/start");

const client = new PGlite();
const database = drizzle(client);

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
  state.answers.clear();
  state.asked = [];
});

const inboxCard = "goes_through_inbox_for_what_needs_them";

/** The acceptance run's own words, scenario 16. */
const runAsked =
  "Go through my unread email from the last 3 days and tell me only what actually needs me. Then draft a reply to the most urgent one, but don't send it.";

let count = 0;

/** A person of their own, with these accounts connected, in a conversation of their own. */
async function person(providers: readonly string[]) {
  count += 1;
  const id = `inbox-${String(count)}`;
  const { identity } = await provisionChannelIdentity(database, {
    channel: "simulator",
    externalId: id,
    market: "dev",
    method: "channel_sender",
    syntheticEmail: `${id}@channel.invalid`,
  });
  const conversationId = await ensureConversation(database, {
    channel: "simulator",
    providerConversationId: `thread-${id}`,
    userId: identity.userId,
    market: "dev",
  });
  if (providers.length > 0) {
    await database.insert(connectorAccounts).values(
      providers.map((provider) => ({
        userId: identity.userId,
        provider,
        subjectHash: `hash-${id}`,
        market: "dev",
        abilities: ["mail.read"],
        sealedKey: "sealed",
        sealedAccess: "sealed",
        accessExpiresAt: new Date(Date.now() + 86_400_000),
      }))
    );
  }
  return { id, userId: identity.userId, conversationId };
}

let turns = 0;

/** One message of theirs, its turn open, and a job started from it as the coordinator named it. */
async function ask(
  who: Awaited<ReturnType<typeof person>>,
  body: string,
  kind: TaskKind,
  label: string,
  assignment = body
) {
  turns += 1;
  const stored = await storeInboundMessage(database, {
    conversationId: who.conversationId,
    channel: "simulator",
    providerEventId: `event-${who.id}-${String(turns)}`,
    providerMessageId: `message-${who.id}-${String(turns)}`,
    body,
  });
  const turnKey = `turn-${who.id}-${String(turns)}`;
  await claimBurst(database, {
    conversationId: who.conversationId,
    throughId: stored.id,
    claimKey: turnKey,
  });
  await openConversationTurn(database, {
    turnKey,
    conversationId: who.conversationId,
    market: "dev",
    stages: {},
    tags: {},
  });
  const auth = {
    current: messagingAuth({
      userId: who.userId,
      channel: "simulator",
      conversationId: who.conversationId,
      conversation: { channel: "simulator", conversationId: "thread" },
      market: "dev",
      route: "work",
      turnKey,
      inboundId: stored.id,
      subjectHash: "abcdefabcdefabcd",
    }),
    initiator: null,
  };
  const turn = turnAttributes(auth);
  if (!turn) throw new Error("No turn.");
  return startTaskFromTurn(
    { ...toolContextFor({ auth }), to: vi.fn<ScheduleToFn>() },
    turn,
    { kind, label, firstLine: `Working on ${label}.`, assignment }
  );
}

async function jobsOf(conversationId: string) {
  return database
    .select({ id: backgroundTasks.id, kind: backgroundTasks.kind })
    .from(backgroundTasks)
    .where(eq(backgroundTasks.conversationId, conversationId));
}

describe("a connector job that is the inbox card's (SXS3-18)", () => {
  it("starts no job for the run's own ask, and names the card and the draft after it", async () => {
    state.answers.set(inboxCard, { value: true, probability: 0.94 });
    const who = await person(["google"]);
    const answer = await ask(
      who,
      runAsked,
      "connector",
      "Unread email from the last 3 days",
      "Go through the unread Gmail of the last 3 days, list only what needs them, and draft a reply to the most urgent one without sending it."
    );
    // As the run went, the job started: nothing in code stopped it.
    expect(answer.started).toBe(false);
    expect(await jobsOf(who.conversationId)).toEqual([]);
    expect(state.asked.flat()).toContain(inboxCard);
    expect(answer).toEqual(inboxCardRefusal());
    expect(answer.note).toContain("Call inbox-triage now");
    expect(answer.note).toContain("mail-draft-reply with its inboxRow");
  }, 30_000);

  it("starts a connector job that looks for something particular, as before", async () => {
    const who = await person(["google"]);
    const answer = await ask(
      who,
      "find the invoice Acme sent me in October and tell me its total",
      "connector",
      "Acme's October invoice"
    );
    expect(answer.started).toBe(true);
    expect(state.asked.flat()).toContain(inboxCard);
    expect(await jobsOf(who.conversationId)).toHaveLength(1);
  }, 30_000);

  it("starts the job as before on an unsure answer", async () => {
    state.answers.set(inboxCard, { value: true, probability: 0.55 });
    const who = await person(["microsoft"]);
    const answer = await ask(
      who,
      "anything from the landlord this week I should know about?",
      "connector",
      "Landlord this week"
    );
    expect(answer.started).toBe(true);
    expect(await jobsOf(who.conversationId)).toHaveLength(1);
  }, 30_000);

  // An Outlook the connection service holds offers the card's tool as our own grants do (OLK2,
  // SXR3I-5): where someone's only mailbox is one, their ask is the card's too.
  it("starts no job where their only mailbox is an Outlook the connection service holds", async () => {
    state.answers.set(inboxCard, { value: true, probability: 0.94 });
    const who = await person([]);
    await database.insert(appConnections).values({
      id: `held-${who.id}`,
      userId: who.userId,
      ownerRef: `u_${"f".repeat(64)}`,
      market: "dev",
      app: "outlook",
      sealedAccount: "v1.made.up.seal",
      connectKind: "oauth-managed",
      state: "active",
    });
    const answer = await ask(
      who,
      runAsked,
      "connector",
      "Unread email from the last 3 days"
    );
    expect(state.asked.flat()).toContain(inboxCard);
    expect(answer).toEqual(inboxCardRefusal());
    expect(await jobsOf(who.conversationId)).toEqual([]);
  }, 30_000);

  it("never asks where no mailbox is connected, so the card is not on the turn", async () => {
    state.answers.set(inboxCard, { value: true, probability: 0.94 });
    const who = await person(["hubspot"]);
    const answer = await ask(
      who,
      "which deals went quiet this month?",
      "connector",
      "Quiet deals"
    );
    expect(answer.started).toBe(true);
    expect(state.asked.flat()).not.toContain(inboxCard);
  }, 30_000);

  it("never asks of a job of another kind", async () => {
    state.answers.set(inboxCard, { value: true, probability: 0.94 });
    const who = await person(["google"]);
    const answer = await ask(
      who,
      "compare three inbox tools that sort email for a small team",
      "research",
      "Inbox tools for a small team"
    );
    expect(answer.started).toBe(true);
    expect(state.asked.flat()).not.toContain(inboxCard);
  }, 30_000);
});

describe("the inbox card's question (SXS3-18)", () => {
  it("is one predicate over the job's own state, with a particular email on its no side", () => {
    const question = inboxCardQuestion(seedPrompts);
    expect(question.kind).toBe("predicate");
    expect(question.id).toBe(inboxCard);
    expect(question.prompt.text).toContain("`person_asked`");
    expect(question.prompt.text).toContain("`job`");
    expect(question.kind === "predicate" && question.whenFalse?.text).toMatch(
      /plain list of what is unread or who wrote/u
    );
  });

  it.each([
    ["a clear yes", [{ id: inboxCard, value: true, probability: 0.91 }], true],
    [
      "an unsure yes",
      [{ id: inboxCard, value: true, probability: 0.6 }],
      false,
    ],
    [
      "a yes with no chance on it (QQ1)",
      [{ id: inboxCard, value: true }],
      false,
    ],
    ["a clear no", [{ id: inboxCard, value: false, probability: 0.05 }], false],
    ["no answer at all", [], false],
  ] as const)("reads %s", (_, answers, card) => {
    expect(isTheInboxCards(answers)).toBe(card);
  });
});
