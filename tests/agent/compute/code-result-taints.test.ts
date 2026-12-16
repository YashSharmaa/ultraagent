/**
 * What a code job hands back came from someone's files, so the turn after it is a turn that has
 * read something (R13, S-INJ-1): settling the code agent's reply, or our own line for a run that
 * stopped, marks the job as having read, and once it is delivered the conversation's next turn takes
 * that taint, so a send, a pay or a post whose values they never said is asked about with the value
 * shown and bound to it (`slotApproval`, tested in `tests/agent/messaging/taint.test.ts`). Taken
 * once. Real SQL; made-up people and jobs only.
 */
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as Database from "@db";
import { workerKinds } from "@core/orchestration/kinds";
import { backgroundTasks } from "@db/schema/tasks";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import { takeTaintFromWork } from "@db/services/tasks";
import { applyTreeSchema } from "../../helpers/living-world";

interface Working {
  taskId: string;
}

const working = vi.hoisted((): Working => ({ taskId: "" }));

vi.mock("@agent/lib/orchestration/identity", () => ({
  taskWorkerIdentity: () => ({ taskId: working.taskId, kind: "code" }),
}));

const client = new PGlite();
const database = drizzle(client);
const { settleCodeReply, stoppedCodeReply } =
  await import("@agent/subagents/code-agent/lib/settle");

beforeAll(async () => {
  await applyTreeSchema(client, database);
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
});
afterAll(async () => {
  await client.close();
});

let people = 0;

/** A conversation with one code job running in it. */
async function codeJob() {
  people += 1;
  const { identity } = await provisionChannelIdentity(database, {
    channel: "simulator",
    externalId: `code-taint-${String(people)}`,
    market: "dev",
    method: "channel_sender",
    syntheticEmail: `code-taint-${String(people)}@channel.invalid`,
  });
  const conversationId = await ensureConversation(database, {
    channel: "simulator",
    providerConversationId: `thread-code-taint-${String(people)}`,
    userId: identity.userId,
    market: "dev",
  });
  const id = randomUUID();
  const spec = workerKinds.code;
  await database.insert(backgroundTasks).values({
    id,
    rootId: id,
    conversationId,
    userId: identity.userId,
    market: "dev",
    channel: "simulator",
    subjectHash: "h",
    kind: "code",
    label: "Statement check",
    request: "total my statement",
    assignment: "Total the spend in their statement.",
    grantedTools: [...spec.tools],
    readOnly: spec.readOnly,
    tainted: false,
    stepLimit: spec.stepLimit,
    deadlineAt: new Date(Date.now() + spec.deadlineMs),
    budgetMicros: spec.budgetMicros,
    traceId: randomUUID().replaceAll("-", ""),
  });
  working.taskId = id;
  return { id, conversationId };
}

async function delivered(id: string) {
  await database
    .update(backgroundTasks)
    .set({ status: "done", deliveredAt: new Date() })
    .where(eq(backgroundTasks.id, id));
}

const auth = { current: null, initiator: null };

describe("a code job's result, for the turn after it", () => {
  it("marks the turn after a settled reply as one that has read something, once", async () => {
    const job = await codeJob();
    await settleCodeReply(auth, {
      status: "success",
      message: "Totalled it.",
      claims: [{ text: "The statement comes to $412.50.", evidence: [] }],
      could_not_check: [],
      made_files: [],
    });
    // Not before it is delivered: until then nobody has read it.
    expect(await takeTaintFromWork(database, job.conversationId)).toBe(false);
    await delivered(job.id);
    expect(await takeTaintFromWork(database, job.conversationId)).toBe(true);
    expect(await takeTaintFromWork(database, job.conversationId)).toBe(false);
  });

  it("does the same for a run that stopped, whose own line is ours", async () => {
    const job = await codeJob();
    const reply = await stoppedCodeReply(auth, "The code job stopped.");
    expect(reply.status).toBe("failure");
    await delivered(job.id);
    expect(await takeTaintFromWork(database, job.conversationId)).toBe(true);
  });
});
