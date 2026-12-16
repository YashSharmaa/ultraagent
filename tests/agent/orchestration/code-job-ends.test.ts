/**
 * How a code job ends, on real SQL (decision HX86): one whose worker hands back nothing at all, no
 * claim, no gap and no question, failed, because its run never got anywhere, and the person hears
 * that it did not finish; one that failed with something to say, such as a gap, is judged as any
 * other job, as before, and not called broken. The judge is stood in for at its own boundary, since it
 * asks a model. Made-up people and jobs only.
 */
import { randomUUID } from "node:crypto";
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
import * as Database from "@db";
import { workerKinds } from "@core/orchestration/kinds";
import type { WorkerReport } from "@core/orchestration/report";
import { backgroundTasks } from "@db/schema/tasks";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import { moveTask, readTask, saveTaskReport } from "@db/services/tasks";

interface Heard {
  readonly results: string[];
  judged: number;
}

const out = vi.hoisted((): Heard => ({ results: [], judged: 0 }));

vi.mock("@agent/lib/orchestration/control", () => ({
  tickSoon: () => undefined,
  retireWorkers: async () => undefined,
}));
vi.mock("@agent/lib/messaging/proactive", () => ({
  deliverWorkResult: async (input: { text: string }) => {
    out.results.push(input.text);
    return { outcome: "sent" };
  },
}));
vi.mock("@agent/lib/orchestration/judge", () => ({
  judgeResult: async () => {
    out.judged += 1;
    return { action: "honest", verdict: "unsupported" };
  },
}));
vi.mock("@compose/production", async () => {
  const { default: plane } = await import("@config/control-plane");
  return {
    productionComposition: {
      source: { effective: async () => ({ plane }) },
      meter: { flush: async () => undefined },
      stackFor: () => ({}),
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
});
afterAll(async () => {
  await client.close();
});
beforeEach(() => {
  out.results.length = 0;
  out.judged = 0;
});

/** A code job its worker has finished with this report, as `finish_task` saves it. */
async function codeJobReporting(name: string, report: WorkerReport) {
  const { identity } = await provisionChannelIdentity(database, {
    channel: "simulator",
    externalId: `coder-${name}`,
    market: "dev",
    method: "channel_sender",
    syntheticEmail: `coder-${name}@channel.invalid`,
  });
  const conversationId = await ensureConversation(database, {
    channel: "simulator",
    providerConversationId: `thread-${name}`,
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
    originTurnKey: `turn-${name}`,
    kind: "code",
    label: "Statement check",
    request: "total my card statement by month",
    assignment: "Total the spend in their card statement by month.",
    grantedTools: [...spec.tools],
    readOnly: spec.readOnly,
    tainted: false,
    stepLimit: spec.stepLimit,
    deadlineAt: new Date(Date.now() + spec.deadlineMs),
    budgetMicros: spec.budgetMicros,
    traceId: randomUUID().replaceAll("-", ""),
  });
  await moveTask(database, { taskId: id, to: "running", now: Date.now() });
  await saveTaskReport(database, { taskId: id, report });
  return id;
}

describe("a code job's end", () => {
  it("is failed when its worker hands back nothing at all, and they hear it did not finish", async () => {
    const id = await codeJobReporting("nothing", {
      claims: [],
      could_not_check: [],
    });
    await concludeWorker(id, { canContinue: false });
    const task = await readTask(database, id);
    expect(task?.status).toBe("failed");
    expect(task?.stopReason).toBe("worker_failed");
    // Nothing went to the judge: there was nothing to judge.
    expect(out.judged).toBe(0);
    expect(out.results.at(-1)).toMatch(
      /Statement check didn't finish because something broke on my side/u
    );
  });

  it("is judged as any job's when it failed with something to say, and is not called broken", async () => {
    const id = await codeJobReporting("gap", {
      claims: [],
      could_not_check: ["The PDF is locked, so none of it could be read."],
    });
    await concludeWorker(id, { canContinue: false });
    const task = await readTask(database, id);
    expect(task?.status).toBe("done");
    expect(out.judged).toBe(1);
    expect(out.results.at(-1)).not.toMatch(/something broke/u);
  });
});
