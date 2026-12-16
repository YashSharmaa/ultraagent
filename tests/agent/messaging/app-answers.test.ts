/**
 * An answer from the Mini App to a job's question goes only where the chat is still served
 * (finding 200; decision A2B6), as an answer to the chat's own approval already does: a market or
 * a channel that no longer serves that conversation refuses it, and the job stays waiting.
 * Real SQL on PGlite; made-up people and jobs.
 */
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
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
import controlPlane from "@config/control-plane";
import * as Database from "@db";
import { backgroundTasks } from "@db/schema/tasks";
import { fillName } from "@core/turn/entry";
import { noteAsk } from "@db/services/app";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import type { AppRoute } from "@agent/lib/app/approvals";
import type { AppPerson } from "@agent/lib/app/session";
import { applyTreeSchema } from "../../helpers/living-world";

interface Seen {
  /** Whether the channel still serves the conversation. */
  served: boolean;
  readonly answered: string[];
}
const seen = vi.hoisted((): Seen => ({ served: true, answered: [] }));

vi.mock("@compose/production", async () => {
  const { default: plane } = await import("@config/control-plane");
  return {
    productionComposition: {
      source: { effective: async () => ({ plane, signoffs: [] }) },
      stackFor: () => ({
        channel: {
          capabilities: async () => {
            if (!seen.served) throw new Error("channel.not_served");
            return {};
          },
        },
      }),
    },
  };
});
vi.mock("@agent/lib/orchestration/control", () => ({
  answerWorker: async (_to: AppRoute["to"], task: { readonly id: string }) => {
    seen.answered.push(task.id);
  },
}));
vi.mock("@agent/lib/orchestration/status", () => ({
  refreshJobCard: async () => undefined,
}));
vi.mock("@agent/lib/messaging/trace", () => ({
  logFailure: () => undefined,
  auditLater: () => undefined,
  currentTrace: () => undefined,
  traceSpan: () => undefined,
  traceMetric: () => undefined,
  withTrace: <T>(_trace: { readonly traceId: string }, run: () => T) => run(),
}));

const client = new PGlite();
const database = drizzle(client);
const { answerApproval, approvalsOf } =
  await import("@agent/lib/app/approvals");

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
  seen.served = true;
  seen.answered.length = 0;
});

let count = 0;

// SAFETY: a job's answer reads `to`, and only through `answerWorker`, which is faked above.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Only handed on.
const route = {} as AppRoute;

/** Someone with a job that waits on their yes. */
async function aWaitingJob() {
  count += 1;
  const externalId = String(97_000 + count);
  const { identity } = await provisionChannelIdentity(database, {
    channel: "telegram",
    externalId,
    market: "us",
    method: "channel_sender",
    syntheticEmail: `app-${String(count)}@channel.invalid`,
  });
  const conversationId = await ensureConversation(database, {
    channel: "telegram",
    providerConversationId: externalId,
    userId: identity.userId,
    market: "us",
  });
  const id = randomUUID();
  await database.insert(backgroundTasks).values({
    id,
    conversationId,
    userId: identity.userId,
    market: "us",
    channel: "telegram",
    subjectHash: `subject-${externalId}`,
    rootId: id,
    kind: "research",
    status: "waiting_approval",
    label: "the cabin booking",
    request: "book the cabin",
    assignment: "book the cabin",
    stepLimit: 10,
    deadlineAt: new Date(Date.now() + 60 * 60 * 1000),
    budgetMicros: 1000,
    traceId: `trace-${String(count)}`,
    question: {
      interactionId: `ask-${String(count)}`,
      kind: "approval",
      prompt: "Book the cabin for Saturday?",
    },
  });
  const person: AppPerson = {
    sessionId: randomUUID(),
    userId: identity.userId,
    channel: "telegram",
    externalId,
    subjectHash: `subject-${externalId}`,
    market: "us",
    opening: undefined,
    expiresAt: Date.now() + 60_000,
  };
  const [item] = await approvalsOf(person, route, controlPlane);
  if (!item) throw new Error("The job's question was not listed.");
  return { id, person, item };
}

async function statusOf(id: string) {
  const [row] = await database
    .select({ status: backgroundTasks.status })
    .from(backgroundTasks)
    .where(eq(backgroundTasks.id, id));
  return row?.status;
}

describe("a job's answer from the Mini App (finding 200)", () => {
  it("goes where the chat is still served", async () => {
    const job = await aWaitingJob();
    expect(
      await answerApproval(job.person, route, controlPlane, {
        ref: job.item.ref,
        option: "approve",
        digest: job.item.digest,
      })
    ).toBe("approved");
    expect(seen.answered).toEqual([job.id]);
  });

  it("is refused where the chat is no longer served, and the job keeps waiting", async () => {
    const job = await aWaitingJob();
    seen.served = false;
    expect(
      await answerApproval(job.person, route, controlPlane, {
        ref: job.item.ref,
        option: "approve",
        digest: job.item.digest,
      })
    ).toBe("refused");
    expect(seen.answered).toEqual([]);
    expect(await statusOf(job.id)).toBe("waiting_approval");
  });
});

describe("the chat's own erase, answered from the Mini App (LPA2)", () => {
  /** A person whose chat waits on the erase, as the session's own stream says. */
  async function anErase() {
    count += 1;
    const externalId = String(98_000 + count);
    const { identity } = await provisionChannelIdentity(database, {
      channel: "telegram",
      externalId,
      market: "us",
      method: "channel_sender",
      syntheticEmail: `app-erase-${String(count)}@channel.invalid`,
    });
    const conversationId = await ensureConversation(database, {
      channel: "telegram",
      providerConversationId: externalId,
      userId: identity.userId,
      market: "us",
    });
    await noteAsk(database, {
      conversationId,
      userId: identity.userId,
      sessionId: `session-${String(count)}`,
      interactionId: "erase",
      turnKey: `turn-erase-${String(count)}`,
      at: new Date(),
    });
    const prompt = `${fillName(controlPlane, controlPlane.copy.rights.eraseAsk)}\n${fillName(controlPlane, controlPlane.copy.rights.eraseAskTyped)}`;
    const responded: string[] = [];
    async function* lines() {
      await Promise.resolve();
      yield {
        type: "call.requested",
        data: {
          callId: "call-erase",
          capability: { name: "delete_everything" },
          input: {},
        },
      };
      yield {
        type: "interaction.opened",
        data: {
          interactionId: "erase",
          subject: { callId: "call-erase" },
          request: { kind: "approval", prompt },
        },
      };
    }
    // SAFETY: an ask's answer reads the session's stream and answers through `respond`, nothing else.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The two a chat's answer uses.
    const eraseRoute: AppRoute = {
      attachSession: () => ({
        stream: lines,
        respond: async (answers: readonly { readonly optionId: string }[]) => {
          responded.push(...answers.map(({ optionId }) => optionId));
        },
      }),
    } as never;
    const person: AppPerson = {
      sessionId: randomUUID(),
      userId: identity.userId,
      channel: "telegram",
      externalId,
      subjectHash: `subject-${externalId}`,
      market: "us",
      opening: undefined,
      expiresAt: Date.now() + 60_000,
    };
    const [item] = await approvalsOf(person, eraseRoute, controlPlane);
    if (!item) throw new Error("The erase was not listed.");
    return { person, item, eraseRoute, responded };
  }

  it("is never granted by the app's Approve: it takes their typed word", async () => {
    const erase = await anErase();
    expect(
      await answerApproval(erase.person, erase.eraseRoute, controlPlane, {
        ref: erase.item.ref,
        option: "approve",
        digest: erase.item.digest,
      })
    ).toBe("refused");
    expect(erase.responded).toEqual([]);
  });
});
