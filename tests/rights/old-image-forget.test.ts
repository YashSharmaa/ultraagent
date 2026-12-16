/**
 * A forget an older image ran on this schema, during a deploy or a rollback (the convergence cold
 * check on registry 7b, item 4): v0.33.17's `forgetInTaskWords` scrubbed a job's label and request
 * and knew nothing of the fields this version keeps by their pieces (0102), which still held the
 * words. The retention schedule's nightly pass (`clearKeptWordsTheirTextLeft`) clears each such field
 * whose words the job's own text no longer holds, and "forget X" said again now reaches every field
 * a job keeps, its assignment, what it was told and each change among them. `words_cut_at` (0107) is
 * stamped by the table whoever writes it, the older image included, so the pass finds the row; a
 * forget writes no words, so `words_at`, which a stretch's forget reads, stays (its cold check,
 * PRG293).
 */
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { TaskLimits } from "@core/orchestration/limits";

vi.hoisted(() => {
  vi.stubEnv("DATABASE_URL", "postgresql://user:password@127.0.0.1:9/database");
});

const {
  createTask,
  addTaskChange,
  forgetInTaskWords,
  markTaskDelivered,
  moveTask,
} = await import("@db/services/tasks");
const { errandOfSource, markErrandAfterPress, markErrandEnded, readErrand } =
  await import("@db/services/errands");
const { createChain, forgetInChains, readChain } =
  await import("@db/services/chains");
const { chainPlanSchema } = await import("@core/errands/plan");
const { modelPlanWords } = await import("@agent/lib/errands/plan-words");
const { clearKeptWordsTheirTextLeft } = await import("@db/services/forgetting");
const { framedFromPerson } =
  await import("@core/control-plane/registry/framed");
const { withoutTerms } = await import("@core/memory/edits");
const { jobWords } = await import("@tests/helpers/job-words");
const { backgroundTasks } = await import("@db/schema/tasks");

const client = new PGlite();
const database = drizzle(client);
const conversation = "00000000-0000-4000-8000-0000000000c5";
const person = "00000000-0000-4000-8000-0000000000d5";
const heldPerson = "00000000-0000-4000-8000-0000000000d6";

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
  await client.exec("SET session_replication_role = replica;");
  await client.query(
    `INSERT INTO "conversations" ("id", "channel", "provider_conversation_id", "user_id", "market") VALUES ($1, 'telegram', 'old-image-chat', $2, 'in')`,
    [conversation, person]
  );
  await client.exec("SET session_replication_role = DEFAULT;");
}, 120_000);
afterAll(async () => {
  await client.close();
});

const limits: TaskLimits = {
  openPerPerson: 10,
  workersPerPerson: 10,
  workersPerMarket: 50,
  chatHeadroom: 0,
  minBudgetMicros: 0,
  stepMarginMicros: 0,
};

async function jobFor(
  userId: string,
  errand?: { readonly label: string; readonly kind: string }
) {
  const created = await createTask(database, {
    conversationId: conversation,
    userId,
    market: "in",
    channel: "telegram",
    subjectHash: "s".repeat(32),
    kind: "shopping",
    label: "A gift for Meera",
    ...jobWords({
      request: "Find a gift for Meera",
      assignment: "Find a gift for Meera under 2000.",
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
    traceIdFor: () => "trace-old-image",
    now: Date.now(),
    errand:
      errand === undefined
        ? undefined
        : {
            label: errand.label,
            plan: { kind: errand.kind, label: errand.label, vouchedHosts: [] },
          },
  });
  if (created.outcome !== "created") throw new Error("No job was made.");
  await addTaskChange(database, {
    taskId: created.root.id,
    change: framedFromPerson("make it for Meera's party"),
    now: Date.now(),
  });
  return created.root.id;
}

/** A time this many minutes from now, for a write that sets its own. */
function minutes(count: number) {
  return Date.now() + count * 60_000;
}

/** v0.33.17's `forgetInTaskWords`, column for column: its label and request, and no `updated_at`. */
async function oldImageForget(taskId: string, terms: readonly string[]) {
  const [row] = await database
    .select({ label: backgroundTasks.label, request: backgroundTasks.request })
    .from(backgroundTasks)
    .where(eq(backgroundTasks.id, taskId));
  if (row === undefined) throw new Error("No job.");
  await client.query(
    `UPDATE "background_tasks" SET "label" = $2, "request" = $3 WHERE "id" = $1`,
    [
      taskId,
      withoutTerms(row.label, terms).trim() || "that",
      withoutTerms(row.request, terms),
    ]
  );
}

/**
 * v0.33.19's `eraseJobTrees` (SF24, f6eeceef `db/services/tasks.ts`; v0.33.20's is the same), column
 * for column, as that image writes it on this schema: a forget of their files empties a job tree's
 * text and leaves no mark, and knows nothing of what the job keeps by its pieces.
 */
async function oldImageEraseJobTree(rootId: string) {
  await client.query(
    `UPDATE "background_tasks" SET "label" = 'that', "request" = '', "assignment" = '', "changes" = '[]'::jsonb, "readable_addresses" = '[]'::jsonb, "vouched_hosts" = '[]'::jsonb, "report" = NULL, "judged" = NULL, "question" = NULL, "delivered_at" = COALESCE("delivered_at", now()), "updated_at" = now() WHERE "root_id" = $1`,
    [rootId]
  );
}

/** v0.33.19's `markTaskDelivered`, column for column: their request and its assignment emptied. */
async function oldImageDelivery(rootId: string) {
  await client.query(
    `UPDATE "background_tasks" SET "delivered_at" = now(), "delivery_lease_until" = NULL, "request" = '', "vouched_hosts" = '[]'::jsonb, "report" = NULL, "judged" = NULL, "assignment" = '', "question" = NULL WHERE "root_id" = $1`,
    [rootId]
  );
}

async function wordsOf(taskId: string) {
  const [row] = await database
    .select()
    .from(backgroundTasks)
    .where(eq(backgroundTasks.id, taskId));
  if (row === undefined) throw new Error("No job.");
  return row;
}

describe("a forget an older image ran on this schema", () => {
  it("leaves the job's pieces holding the words, and the table stamps when words went out of it, never as words written", async () => {
    const taskId = await jobFor(person);
    const before = await wordsOf(taskId);
    await new Promise((resolve) => setTimeout(resolve, 5));
    await oldImageForget(taskId, ["Meera"]);
    const row = await wordsOf(taskId);
    expect(row.request).not.toContain("Meera");
    expect(JSON.stringify(row.asked)).toContain("Meera");
    expect(JSON.stringify(row.changes)).toContain("Meera");
    // Its write set no `updated_at`, and the table still stamped when words went (PRG293), while
    // when its words were written stays: a forget writes none, so no stretch's forget reads it as
    // work worded then.
    expect(before.wordsCutAt).toBeNull();
    expect(row.wordsCutAt?.getTime() ?? 0).toBeGreaterThan(
      before.wordsAt.getTime()
    );
    expect(row.wordsAt).toEqual(before.wordsAt);
  });

  it("is cleared on the next night's pass: each field its text no longer holds goes", async () => {
    const taskId = await jobFor(person);
    await oldImageForget(taskId, ["Meera"]);
    const cleared = await clearKeptWordsTheirTextLeft(database, {
      now: new Date(),
      heldUsers: [],
    });
    expect(cleared).toBeGreaterThanOrEqual(2);
    const row = await wordsOf(taskId);
    expect(row.asked).toEqual([]);
    expect(row.changes).toEqual([]);
    // What it was told still stands in its assignment, which that forget never scrubbed: kept.
    expect(JSON.stringify(row.told)).toContain("Meera");
    expect(row.assignment).toContain("Meera");
  });

  // The merge's cold check (PRG306): v0.33.19 or v0.33.20 is this release's older image, during the
  // deploy or after the host's own rollback, and its forget of their files and its delivery empty a
  // job's text with no "[forgotten]" mark, which the pass once read for before it read a row.
  it("is cleared on the next night's pass after an older image emptied its text, with no mark: a forget of their files and a delivery", async () => {
    const erased = await jobFor(person);
    const delivered = await jobFor(person);
    await new Promise((resolve) => setTimeout(resolve, 5));
    await oldImageEraseJobTree(erased);
    await oldImageDelivery(delivered);
    const emptied = await Promise.all([erased, delivered].map(wordsOf));
    for (const row of emptied) {
      expect(row.request).toBe("");
      expect(row.assignment).toBe("");
      expect(JSON.stringify([row.asked, row.told])).toContain("Meera");
      expect(row.wordsCutAt).not.toBeNull();
    }
    await clearKeptWordsTheirTextLeft(database, {
      now: new Date(),
      heldUsers: [],
    });
    const cleared = await Promise.all([erased, delivered].map(wordsOf));
    for (const row of cleared) {
      expect(row.asked).toEqual([]);
      expect(row.told).toEqual([]);
      expect(row.changes).toEqual([]);
    }
  });

  it("keeps a held person's job as it is", async () => {
    const taskId = await jobFor(heldPerson);
    await oldImageForget(taskId, ["Meera"]);
    await clearKeptWordsTheirTextLeft(database, {
      now: new Date(),
      heldUsers: [heldPerson],
    });
    expect(JSON.stringify((await wordsOf(taskId)).asked)).toContain("Meera");
  });

  it("is cleared whole when they say it again: the new forget reads every field a job keeps", async () => {
    const taskId = await jobFor(person);
    await oldImageForget(taskId, ["Meera"]);
    await forgetInTaskWords(database, {
      userId: person,
      terms: ["Meera"],
      without: (text) => withoutTerms(text, ["Meera"]),
    });
    const row = await wordsOf(taskId);
    expect(
      JSON.stringify([
        row.label,
        row.request,
        row.assignment,
        row.asked,
        row.told,
        row.changes,
      ])
    ).not.toContain("Meera");
  });
});

describe("words_at (0107), stamped by the table whoever writes", () => {
  it("is when it was made, stays on a write of no words, takes a words write's time, and moves with a made time no words followed", async () => {
    const taskId = await jobFor(person);
    const made = await wordsOf(taskId);
    // Made, then changed (`addTaskChange` wrote words at its own time).
    expect(made.wordsAt.getTime()).toBeGreaterThanOrEqual(
      made.createdAt.getTime()
    );
    const quiet = new Date(Date.now() + 60_000);
    await database
      .update(backgroundTasks)
      .set({ status: "running", updatedAt: quiet })
      .where(eq(backgroundTasks.id, taskId));
    expect((await wordsOf(taskId)).wordsAt).toEqual(made.wordsAt);
    const wordsTime = new Date(Date.now() + 120_000);
    await database
      .update(backgroundTasks)
      .set({ label: "A present", updatedAt: wordsTime })
      .where(eq(backgroundTasks.id, taskId));
    expect((await wordsOf(taskId)).wordsAt).toEqual(wordsTime);
    // A row whose words were written only when it was made follows its made time.
    const fresh = await createTask(database, {
      conversationId: conversation,
      userId: person,
      market: "in",
      channel: "telegram",
      subjectHash: "s".repeat(32),
      kind: "shopping",
      label: "Socks",
      ...jobWords({ request: "Buy socks", assignment: "Find socks." }),
      vouchedHosts: [],
      grantedTools: ["web_search", "finish_task"],
      readOnly: true,
      tainted: false,
      stepLimit: 12,
      deadlineAt: new Date(Date.now() + 6 * 60_000),
      askedMicros: 1000,
      ceiling: undefined,
      limits,
      traceIdFor: () => "trace-socks",
      now: Date.now(),
    });
    if (fresh.outcome !== "created") throw new Error("No job was made.");
    const earlier = new Date(Date.now() - 86_400_000);
    await database
      .update(backgroundTasks)
      .set({ createdAt: earlier })
      .where(eq(backgroundTasks.id, fresh.root.id));
    expect((await wordsOf(fresh.root.id)).wordsAt).toEqual(earlier);
  });

  it("reads a field's words as its trigger does: its strings and numbers, no key, no shape's kind, none of a forget's marks (PRG293)", async () => {
    /** The words the trigger reads in a field, handed as the JSON text a column holds. */
    const held = async (json: string) =>
      (
        await client.query<{ words: string[] }>(
          `SELECT words_held($1::jsonb) AS words`,
          [json]
        )
      ).rows[0]?.words;
    expect(await held(JSON.stringify("A gift for [forgotten], soon…"))).toEqual(
      ["A", "gift", "for", "soon"]
    );
    expect(await held(JSON.stringify("that"))).toEqual([]);
    expect(await held(JSON.stringify("…"))).toEqual([]);
    expect(
      await held(
        JSON.stringify({ label: "…", steps: [{ kind: "tell", label: "…" }] })
      )
    ).toEqual([]);
    expect(
      await held(
        JSON.stringify({
          kind: "research",
          afterPress: true,
          parts: ["Look", 4500],
        })
      )
    ).toEqual(["Look", "4500"]);
    // A slot that happens to be called `kind` and keeps words is read.
    expect(
      await held(
        JSON.stringify([
          {
            seed: "message/x",
            values: { kind: { framed: "person", words: "Meera" } },
          },
        ])
      )
    ).toContain("Meera");
    expect(await held(JSON.stringify("मीरा के लिए उपहार"))).toEqual([
      "मीरा",
      "के",
      "लिए",
      "उपहार",
    ]);
  });

  // The cold check on the convergence fixes (PRG293): a write that only takes words out, or writes
  // none, counted as words written, so a stretch's forget took the words of a job made long before
  // that merely ended, was delivered or was pressed on in it.
  it("stays where a write only takes words out or writes none: a press's flag, a forget, a cancel, a delivery, an errand's end and the nightly's clear", async () => {
    const taskId = await jobFor(person, {
      label: "Research CRMs",
      kind: "research",
    });
    const errand = await errandOfSource(database, {
      kind: "job",
      sourceId: taskId,
    });
    if (errand === undefined) throw new Error("No errand.");
    const made = await wordsOf(taskId);
    await markErrandAfterPress(database, taskId);
    await forgetInTaskWords(database, {
      userId: person,
      terms: ["Meera"],
      without: (text) => withoutTerms(text, ["Meera"]),
    });
    const forgotten = await wordsOf(taskId);
    expect(forgotten.label).toBe("A gift for [forgotten]");
    expect(forgotten.wordsAt).toEqual(made.wordsAt);
    // Words went: when they did is kept, for the nightly pass.
    expect(forgotten.wordsCutAt?.getTime() ?? 0).toBeGreaterThanOrEqual(
      made.wordsAt.getTime()
    );
    // A word written that the field did not hold moves it, at that write's own time.
    await addTaskChange(database, {
      taskId,
      change: framedFromPerson("and the sales one"),
      now: minutes(1),
    });
    const changed = await wordsOf(taskId);
    expect(changed.wordsAt.getTime()).toBeGreaterThan(made.wordsAt.getTime());
    await moveTask(database, { taskId, to: "cancelled", now: minutes(5) });
    await markTaskDelivered(database, { rootId: taskId, now: minutes(6) });
    await markErrandEnded(database, {
      errandId: errand.id,
      outcome: "cancelled",
      now: minutes(7),
    });
    await clearKeptWordsTheirTextLeft(database, {
      now: new Date(minutes(8)),
      heldUsers: [],
    });
    const after = await wordsOf(taskId);
    expect(after.assignment).toBe("");
    expect(after.request).toBe("");
    expect(after.wordsAt).toEqual(changed.wordsAt);
    expect(after.wordsCutAt).not.toBeNull();
    const ended = await readErrand(database, errand.id);
    expect(ended?.plan ?? null).toBeNull();
    expect(ended?.wordsAt).toEqual(errand.wordsAt);
  });

  it("stays for a chain's forget, of one word or of every word, and moves when words went", async () => {
    const plan = chainPlanSchema.parse({
      label: "Party venues",
      steps: [
        {
          kind: "job",
          label: "Look",
          worker: "research",
          assignment: "Find venues for Meera's party.",
          legs: 1,
        },
      ],
    });
    const { chain } = await createChain(database, {
      conversationId: conversation,
      userId: person,
      market: "in",
      channel: "telegram",
      subjectHash: "s".repeat(32),
      plan,
      words: modelPlanWords(plan),
      asked: framedFromPerson("Find venues for Meera's party"),
      estimateMicros: 0,
      endsAt: Date.now() + 86_400_000,
      zone: undefined,
      line: "Planning it.",
      now: Date.now() - 3_600_000,
    });
    const made = await readChain(database, chain.id);
    if (made === undefined) throw new Error("No chain.");
    await forgetInChains(database, {
      userId: person,
      terms: ["Meera"],
      now: Date.now(),
    });
    const forgotten = await readChain(database, chain.id);
    expect(JSON.stringify(forgotten?.plan)).not.toContain("Meera");
    expect(forgotten?.status).toBe("cancelled");
    expect(forgotten?.wordsAt).toEqual(made.wordsAt);
    expect(made.wordsCutAt).toBeNull();
    expect(forgotten?.wordsCutAt).not.toBeNull();
  });
});
