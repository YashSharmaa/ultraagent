/**
 * A worker granted a tool that makes a file holds the design skills' loader at every step, as its
 * grant does (finding 26; decision FDX2): the step's own tool list, which outranks the grant,
 * used to leave it out. Real SQL on PGlite; a made-up job.
 */
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as Database from "@db";
import { workerKinds } from "@core/orchestration/kinds";
import { backgroundTasks } from "@db/schema/tasks";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import { readTask } from "@db/services/tasks";
import {
  taskWorkerAuth,
  taskWorkerIdentity,
} from "@agent/lib/orchestration/identity";
import { applyTreeSchema } from "../../helpers/living-world";

vi.mock("@compose/production", async () => {
  const { default: plane } = await import("@config/control-plane");
  return {
    productionComposition: {
      source: { effective: async () => ({ plane }) },
      meter: { flush: async () => undefined },
    },
  };
});

const client = new PGlite();
const database = drizzle(client);
const { beforeWorkerStep } = await import("@agent/lib/orchestration/worker");

beforeAll(async () => {
  await applyTreeSchema(client, database);
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
});
afterAll(async () => {
  await client.close();
});

async function aResearchJob(grantedTools: readonly string[]) {
  const externalId = `worker-${randomUUID()}`;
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
  const id = randomUUID();
  const spec = workerKinds.research;
  await database.insert(backgroundTasks).values({
    id,
    rootId: id,
    conversationId,
    userId: identity.userId,
    market: "dev",
    channel: "simulator",
    subjectHash: "h",
    originTurnKey: `turn-${id}`,
    kind: "research",
    status: "running",
    label: "a brief on cots",
    request: "write me a brief on baby cots",
    assignment: "write a brief on baby cots",
    grantedTools: [...grantedTools],
    readOnly: spec.readOnly,
    tainted: false,
    stepLimit: spec.stepLimit,
    deadlineAt: new Date(Date.now() + spec.deadlineMs),
    budgetMicros: spec.budgetMicros,
    traceId: randomUUID().replaceAll("-", ""),
  });
  const row = await readTask(database, id);
  if (!row) throw new Error("no task");
  const worker = taskWorkerIdentity({
    current: taskWorkerAuth(row),
    initiator: null,
  });
  if (!worker) throw new Error("no worker");
  return worker;
}

describe("a worker's step tools (finding 26)", () => {
  it("hold the design skills' loader for a worker granted make_document", async () => {
    const step = await beforeWorkerStep(
      await aResearchJob(["web_search", "make_document", "finish_task"])
    );
    expect(step.onlyTools).toContain("eve__skill");
  });

  it("hold no loader for a worker that makes no file", async () => {
    const step = await beforeWorkerStep(
      await aResearchJob(["web_search", "finish_task"])
    );
    expect(step.onlyTools).not.toContain("eve__skill");
  });
});
