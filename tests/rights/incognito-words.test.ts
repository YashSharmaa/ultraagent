/**
 * How far incognito's end and a stretch's forget reach the session ledger (`session_words`) and a
 * chain's and a job's words, on the real schema with foreign keys on (the convergence cold check on
 * registry 7b, its probe kept in the tree). Incognito's end now takes the words written in its window
 * into a chain and a job made before it (item 4), by `words_at` (0107). The ledger's rows of a session
 * of no conversation (a routine's report turn, an evaluation's) are reached by no person's stretch
 * forget, by decision: no conversation of theirs names them, and deleting the shared row would make
 * every other such session's text unknown; they are keyed digests, never words, and go 40 days after
 * their last use.
 */
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { TaskLimits } from "@core/orchestration/limits";

vi.hoisted(() => {
  vi.stubEnv("DATABASE_URL", "postgresql://user:password@127.0.0.1:9/database");
});

const { applyTreeSchema } = await import("@tests/helpers/living-world");
const { freshDatabase } = await import("@tests/rights/fixtures");
const {
  forgetSessionWordsSince,
  knownSessionDigests,
  purgeSessionWords,
  recordSessionDigests,
} = await import("@db/services/session-words");
const { sessionWordsDigest } = await import("@core/ports/session-words");
const { deleteIncognitoRows } = await import("@db/services/incognito");
const { createChain, replaceChainPlan, readChain, stepsOfChain } =
  await import("@db/services/chains");
const { createTask, addTaskChange, markTaskDelivered, moveTask } =
  await import("@db/services/tasks");
const { errandOfSource, markErrandEnded, readErrand } =
  await import("@db/services/errands");
const { chainPlanSchema } = await import("@core/errands/plan");
const { modelPlanWords } = await import("@agent/lib/errands/plan-words");
const { framedFromPerson } =
  await import("@core/control-plane/registry/framed");
const { jobWords } = await import("@tests/helpers/job-words");
const { backgroundTasks } = await import("@db/schema/tasks");
const { sessionWords } = await import("@db/schema/registry");

const { client, database } = freshDatabase();
const chat = {
  a: "00000000-0000-4000-8000-0000000000a1",
  b: "00000000-0000-4000-8000-0000000000b1",
  inc: "00000000-0000-4000-8000-0000000000e1",
} as const;
const key = Uint8Array.from({ length: 32 }, (_, index) => index + 1);
const digest = (words: string) => sessionWordsDigest(key, words);

beforeAll(async () => {
  await applyTreeSchema(client, database);
  await client.exec("SET session_replication_role = replica;");
  await client.query(
    `INSERT INTO "conversations" ("id", "channel", "provider_conversation_id", "user_id", "market") VALUES ($1, 'telegram', $2, 'person-a', 'in'), ($3, 'telegram', $4, 'person-b', 'in'), ($5, 'telegram', $6, 'person-a', 'in')`,
    [
      chat.a,
      `probe-${chat.a}`,
      chat.b,
      `probe-${chat.b}`,
      chat.inc,
      `probe-${chat.inc}`,
    ]
  );
  await client.exec("SET session_replication_role = DEFAULT;");
}, 120_000);
afterAll(async () => {
  await client.close();
});

const rows = async () =>
  database
    .select({
      conversationId: sessionWords.conversationId,
      digest: sessionWords.digest,
      createdAt: sessionWords.createdAt,
      seenAt: sessionWords.seenAt,
    })
    .from(sessionWords);

describe("session_words rows of no conversation", () => {
  it("are reached by no person's stretch forget, by decision, and a session of none keeps its row seen", async () => {
    const shared = digest("Meera is allergic to peanuts.");
    await recordSessionDigests(database, {
      conversationId: null,
      digests: [shared],
    });
    await recordSessionDigests(database, {
      conversationId: chat.a,
      digests: [shared],
    });
    const gone = await forgetSessionWordsSince(database, {
      userId: "person-a",
      from: new Date(0),
    });
    expect(gone).toBe(1);
    const left = await rows();
    expect(left.filter((row) => row.digest === shared)).toEqual([
      expect.objectContaining({ conversationId: null }),
    ]);
    // Age the null row and let another null-conversation session's gate read find it.
    await client.query(
      `UPDATE session_words SET seen_at = now() - interval '39 days' WHERE conversation_id IS NULL`
    );
    const found = await knownSessionDigests(database, {
      conversationId: null,
      digests: [shared],
    });
    expect([...found]).toEqual([shared]);
    const after = (await rows()).find((row) => row.conversationId === null);
    expect(Date.now() - (after?.seenAt.getTime() ?? 0)).toBeLessThan(60_000);
  });
});

describe("keep-alive is per conversation", () => {
  it("another conversation's read does not bump; the own conversation's does; the purge goes by seen_at", async () => {
    const own = digest("Book the dentist for Tuesday.");
    await recordSessionDigests(database, {
      conversationId: chat.a,
      digests: [own],
    });
    await client.query(
      `UPDATE session_words SET seen_at = now() - interval '41 days', created_at = now() - interval '300 days' WHERE conversation_id = $1 AND digest = $2`,
      [chat.a, own]
    );
    const other = await knownSessionDigests(database, {
      conversationId: chat.b,
      digests: [own],
    });
    expect([...other]).toEqual([]);
    const purged = await purgeSessionWords(
      database,
      new Date(Date.now() - 40 * 86_400_000)
    );
    expect(purged).toBeGreaterThanOrEqual(1);
    expect((await rows()).some((row) => row.digest === own)).toBe(false);
    // A row 300 days old by created_at but seen yesterday is kept: no upper bound.
    await recordSessionDigests(database, {
      conversationId: chat.a,
      digests: [own],
    });
    await client.query(
      `UPDATE session_words SET seen_at = now() - interval '1 day', created_at = now() - interval '300 days' WHERE conversation_id = $1 AND digest = $2`,
      [chat.a, own]
    );
    await purgeSessionWords(database, new Date(Date.now() - 40 * 86_400_000));
    expect((await rows()).some((row) => row.digest === own)).toBe(true);
  });

  it("a conversation's deletion takes its rows (ON DELETE CASCADE)", async () => {
    const d = digest("Something said in chat b.");
    await recordSessionDigests(database, {
      conversationId: chat.b,
      digests: [d],
    });
    await client.query(`DELETE FROM conversations WHERE id = $1`, [chat.b]);
    expect((await rows()).some((row) => row.digest === d)).toBe(false);
  });
});

const limits: TaskLimits = {
  openPerPerson: 10,
  workersPerPerson: 10,
  workersPerMarket: 50,
  chatHeadroom: 0,
  minBudgetMicros: 0,
  stepMarginMicros: 0,
};

describe("incognito's end", () => {
  it("takes rows made in the window, and the words written in it into rows made before", async () => {
    const hour = 3_600_000;
    const before = Date.now() - 2 * hour;
    const since = new Date(Date.now() - hour);
    const owner = {
      conversationId: chat.inc,
      userId: "person-a",
      market: "in",
      channel: "telegram",
      subjectHash: "s".repeat(32),
    };
    // Before the window: a chain, a job, and one digest.
    const plan = chainPlanSchema.parse({
      label: "Dinner",
      steps: [
        {
          kind: "job",
          label: "Find a table",
          worker: "browser",
          assignment: "Find a table.",
          legs: 1,
        },
      ],
    });
    const { chain } = await createChain(database, {
      ...owner,
      plan,
      words: modelPlanWords(plan),
      asked: framedFromPerson("Book dinner"),
      estimateMicros: 0,
      endsAt: Date.now() + 86_400_000,
      zone: undefined,
      line: "Planning it.",
      now: before,
    });
    const created = await createTask(database, {
      ...owner,
      kind: "shopping",
      label: "A gift",
      ...jobWords({
        request: "Find a gift",
        assignment: "Find a gift under 2000.",
      }),
      vouchedHosts: [],
      grantedTools: ["web_search", "finish_task"],
      readOnly: true,
      tainted: false,
      stepLimit: 12,
      deadlineAt: new Date(Date.now() + 6 * 60_000),
      askedMicros: 1000,
      ceiling: undefined,
      limits,
      traceIdFor: () => "trace-inc",
      now: before,
    });
    if (created.outcome !== "created") throw new Error("No job.");
    await database
      .update(backgroundTasks)
      .set({ createdAt: new Date(before) })
      .where(eq(backgroundTasks.id, created.root.id));
    const old = digest("Hello there");
    await recordSessionDigests(database, {
      conversationId: chat.inc,
      digests: [old],
    });
    await client.query(
      `UPDATE session_words SET created_at = $2, seen_at = $2 WHERE conversation_id = $1`,
      [chat.inc, new Date(before).toISOString()]
    );
    // In the window: a new plan and a change, in the window's words, and digests.
    const secret = "Meera's surprise party at Olive";
    const changed = chainPlanSchema.parse({
      label: `Dinner: ${secret}`,
      steps: [
        {
          kind: "job",
          label: "Find a table",
          worker: "browser",
          assignment: `Find a table for ${secret}.`,
          legs: 1,
        },
      ],
    });
    await replaceChainPlan(database, {
      chainId: chain.id,
      plan: changed,
      words: modelPlanWords(changed),
      estimateMicros: 0,
      endsAt: Date.now() + 86_400_000,
      zone: undefined,
      line: "Changed.",
      now: Date.now(),
    });
    await addTaskChange(database, {
      taskId: created.root.id,
      change: framedFromPerson(`Make it for ${secret}`),
      now: Date.now(),
    });
    const fresh = digest(secret);
    await recordSessionDigests(database, {
      conversationId: chat.inc,
      digests: [fresh, old],
    });
    const result = await deleteIncognitoRows(database, {
      conversationId: chat.inc,
      userId: "person-a",
      subjectHash: "s".repeat(32),
      market: "in",
      since,
      now: new Date(),
      floor: undefined,
      keyring: undefined,
    });
    const ledger = (await rows()).filter(
      (row) => row.conversationId === chat.inc
    );
    const kept = await readChain(database, chain.id);
    const steps = await stepsOfChain(database, chain.id);
    const [task] = await database
      .select()
      .from(backgroundTasks)
      .where(eq(backgroundTasks.id, created.root.id));
    // The digest first made in the window goes; the one made before stays, seen in the window: its
    // paragraph was handed before the window too, so it holds no word of the window's own.
    expect(ledger.map((row) => row.digest)).toEqual([old]);
    expect((ledger[0]?.seenAt.getTime() ?? 0) >= since.getTime()).toBe(true);
    // The window's words written into the older chain and job go with their other words, and the
    // chain, planned again in the window, ends for the caller to stop.
    expect(JSON.stringify(kept)).not.toContain("Meera");
    expect(kept?.status).toBe("cancelled");
    expect(JSON.stringify(steps)).not.toContain("Meera");
    expect(JSON.stringify(task)).not.toContain("Meera");
    expect(result.endedChains.map(({ id }) => id)).toEqual([chain.id]);
    expect(result.counts.work).toBe(2);
  });

  // The cold check on the convergence fixes (PRG293): an end that only takes words out counted as
  // words written in the window, so a job and its errand from before it lost every word.
  it("keeps every word of a job made before the window that only ended and was delivered in it, and counts no work", async () => {
    const hour = 3_600_000;
    const before = Date.now() - 2 * hour;
    const since = new Date(Date.now() - hour);
    const conversationId = "00000000-0000-4000-8000-0000000000e2";
    await client.exec("SET session_replication_role = replica;");
    await client.query(
      `INSERT INTO "conversations" ("id", "channel", "provider_conversation_id", "user_id", "market") VALUES ($1, 'telegram', $2, 'person-a', 'in')`,
      [conversationId, `probe-${conversationId}`]
    );
    await client.exec("SET session_replication_role = DEFAULT;");
    const created = await createTask(database, {
      conversationId,
      userId: "person-a",
      market: "in",
      channel: "telegram",
      subjectHash: "s".repeat(32),
      kind: "research",
      label: "Research CRMs",
      ...jobWords({
        request: "Research CRMs",
        assignment: "Compare three CRMs.",
      }),
      vouchedHosts: [],
      grantedTools: ["web_search", "finish_task"],
      readOnly: true,
      tainted: false,
      stepLimit: 12,
      deadlineAt: new Date(Date.now() + 6 * 60_000),
      askedMicros: 1000,
      ceiling: undefined,
      limits,
      traceIdFor: () => "trace-inc-ended",
      now: before,
      errand: {
        label: "Research CRMs",
        plan: { kind: "research", label: "Research CRMs", vouchedHosts: [] },
      },
    });
    if (created.outcome !== "created") throw new Error("No job.");
    await database
      .update(backgroundTasks)
      .set({ createdAt: new Date(before) })
      .where(eq(backgroundTasks.id, created.root.id));
    const errand = await errandOfSource(database, {
      kind: "job",
      sourceId: created.root.id,
    });
    if (errand === undefined) throw new Error("No errand.");
    await client.query(
      `UPDATE "errands" SET "created_at" = $2 WHERE "id" = $1`,
      [errand.id, new Date(before).toISOString()]
    );
    // In the window it only ended, was delivered and its errand closed: no word written then.
    const now = Date.now();
    await moveTask(database, {
      taskId: created.root.id,
      to: "cancelled",
      now,
    });
    await markTaskDelivered(database, { rootId: created.root.id, now });
    await markErrandEnded(database, {
      errandId: errand.id,
      outcome: "cancelled",
      now,
    });
    const result = await deleteIncognitoRows(database, {
      conversationId,
      userId: "person-a",
      subjectHash: "s".repeat(32),
      market: "in",
      since,
      now: new Date(),
      floor: undefined,
      keyring: undefined,
    });
    const [task] = await database
      .select()
      .from(backgroundTasks)
      .where(eq(backgroundTasks.id, created.root.id));
    expect(task?.label).toBe("Research CRMs");
    expect((await readErrand(database, errand.id))?.label).toBe(
      "Research CRMs"
    );
    expect(result.counts.work ?? 0).toBe(0);
  });
});
