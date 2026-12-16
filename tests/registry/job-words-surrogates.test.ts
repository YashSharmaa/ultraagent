/**
 * A cut that splits an emoji in a job's or a routine's words (the cold check on batch 7b; decision
 * PRG262). ce0ef94e kept those words only in text columns, which store the lone half as U+FFFD, as
 * the driver writes any string; since batch 7b they are also kept by their pieces in jsonb, which
 * Postgres refuses half an emoji in ("invalid input syntax for type json"), so the write failed: a
 * chain's make leg stalled for good, "keep going" threw, and a reaction's reminder was refused. A
 * piece keeps well-formed words (`storedOf`), the very U+FFFD the text column stores, so each write
 * goes and the worker reads what ce0ef94e's row read back. Each case is a real builder of ours,
 * written through the real schema the way `createTask` and `createScheduledAgentJob` write it.
 */
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  vi.stubEnv("DATABASE_URL", "postgresql://user:password@127.0.0.1:9/database");
});

const { seedPrompts: prompts } = await import("@tests/helpers/prompts");
const { backgroundTasks } = await import("@db/schema/tasks");
const { scheduledAgentJobs } = await import("@db/schema/schedules");
const { askedKinds, piecesOfKinds, storedOf } =
  await import("@core/control-plane/registry/pieces");
const { framedFromModel, framedFromPerson, framedFromRecord } =
  await import("@core/control-plane/registry/framed");
const { piecesText } = await import("@core/orchestration/job-words");
const { routineTaskLines } = await import("@core/orchestration/routine");
const { chainPlanSchema } = await import("@core/errands/plan");
const { chainLegWords } = await import("@agent/lib/errands/conductor");
const { keptLegWords } = await import("@tests/helpers/chain-words");
const { findingsData } = await import("@agent/lib/errands/chain-events");
const { reactionReminderOf } = await import("@agent/lib/messaging/shortcuts");
const { restartJobWords } = await import("@agent/lib/errands/restart");
const { createTask, taskWordsOf } = await import("@db/services/tasks");
const { readErrand } = await import("@db/services/errands");
const { routineTaskOf } = await import("@db/services/scheduled-agent-jobs");

type JobWords = ReturnType<typeof restartJobWords>;

const client = new PGlite();
const database = drizzle(client);
const conversation = "00000000-0000-4000-8000-0000000000c1";
let made = 0;
const uuid = () =>
  `00000000-0000-4000-8000-${String(++made).padStart(12, "0")}`;

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
  await client.exec("SET session_replication_role = replica;");
  await client.query(
    `INSERT INTO "conversations" ("id", "channel", "provider_conversation_id", "user_id", "market") VALUES ($1, 'telegram', 'planted-chat', 'planted-person', 'in')`,
    [conversation]
  );
});

afterAll(async () => {
  await client.close();
});

/** Whether a string holds half an emoji: a surrogate with no partner beside it. */
const holdsLoneHalf = (words: string) => !words.isWellFormed();

/**
 * A job written as `createTask` writes one: its pieces, and their plain text in the text columns,
 * read back by the store's own reader. What the worker places from its pieces is what the text
 * column read back, as ce0ef94e's worker read it.
 */
async function writtenAndRead(words: JobWords) {
  const id = uuid();
  const request = piecesText(prompts, words.asked);
  const assignment = piecesText(prompts, words.told);
  expect(holdsLoneHalf(request) || holdsLoneHalf(assignment)).toBe(true);
  await database.insert(backgroundTasks).values({
    id,
    rootId: id,
    conversationId: conversation,
    userId: "planted-person",
    market: "in",
    channel: "telegram",
    subjectHash: "a".repeat(32),
    kind: "research",
    label: "Planted",
    request,
    assignment,
    asked: storedOf(words.asked),
    told: storedOf(words.told),
    stepLimit: 12,
    deadlineAt: new Date("2026-11-27T10:00:00Z"),
    budgetMicros: 90_000,
    traceId: "trace",
  });
  const [row] = await database
    .select()
    .from(backgroundTasks)
    .where(eq(backgroundTasks.id, id));
  if (row === undefined) throw new Error("No row was written.");
  const read = taskWordsOf(row);
  if (read === undefined) throw new Error("The row's words did not read.");
  expect(piecesText(prompts, read.asked)).toBe(row.request);
  expect(piecesText(prompts, read.told)).toBe(row.assignment);
  expect(row.request).toBe(request.toWellFormed());
  expect(row.assignment).toBe(assignment.toWellFormed());
  return read;
}

describe("a cut emoji in a job's or a routine's words (PRG262)", () => {
  it("a chain's make leg, its earlier step's findings cut at 3,000 characters inside an emoji", async () => {
    const items = Array.from({ length: 20 }, (_, at) => ({
      key: `k${String(at)}`,
      title: at === 0 ? `${"x".repeat(2996)}🏠 flat` : `Flat ${String(at)}`,
      site: "nobroker.in",
    }));
    const data = findingsData({ items });
    expect(data?.length).toBe(3000);
    expect(data?.charCodeAt(2999)).toBe(0xd83c);
    const [spec] = chainPlanSchema.parse({
      label: "Flats",
      steps: [{ kind: "make", label: "Flat list", what: "page", from: [1] }],
    }).steps;
    if (spec?.kind !== "make") throw new Error("A make step.");
    const kept = keptLegWords(
      chainPlanSchema.parse({ label: "Flats", steps: [spec] }),
      1,
      "Find flats and make me a page."
    );
    const words = chainLegWords({
      spec,
      stepLabel: kept.stepLabel,
      worker: "research",
      leg: 1,
      carry: null,
      found: [framedFromRecord(data ?? "")],
      request: kept.request,
      planLabel: kept.planLabel,
      assignment: kept.told,
    });
    const read = await writtenAndRead(words);
    expect(piecesText(prompts, read.told)).toContain(
      `${"x".repeat(2996)}\u{fffd}`
    );
  });

  it("an errand kept going, what it last told them cut at 1,500 characters inside an emoji", async () => {
    const told = `${"y".repeat(1499)}🎉 and the rest of the result`;
    const words = restartJobWords({
      asked: [
        { framed: framedFromPerson("Find me a vet open late."), read: "turn" },
      ],
      told: [
        {
          framed: framedFromModel("Find vets open after 9 pm."),
          read: "start_task",
        },
      ],
      progress: undefined,
      toldThem: framedFromRecord(told),
      words: framedFromPerson("keep going"),
    });
    const read = await writtenAndRead(words);
    expect(piecesText(prompts, read.told)).toContain(
      `${"y".repeat(1499)}\u{fffd}`
    );
  });

  it("a reaction's reminder, the message cut inside an emoji", async () => {
    const body = `${"z".repeat(118)}😊 see you at the dentist on Thursday`;
    const { words, task } = reactionReminderOf(body);
    expect(words?.charCodeAt(118)).toBe(0xd83d);
    const id = uuid();
    await database.insert(scheduledAgentJobs).values({
      id,
      workspaceId: "workspace:planted",
      createdByUserId: "planted-person",
      prompt: `Remind them of what they reacted to: ${words ?? ""}`,
      task: storedOf([task]),
      conversationChannel: "telegram",
      conversationId: conversation,
      timing: { kind: "once", at: "2026-12-01T09:00:00.000Z" },
    });
    const [row] = await database
      .select()
      .from(scheduledAgentJobs)
      .where(eq(scheduledAgentJobs.id, id));
    if (row === undefined) throw new Error("No routine was written.");
    const [read] =
      piecesOfKinds([routineTaskOf(row) ?? task], askedKinds) ?? [];
    if (read === undefined) throw new Error("The routine's task did not read.");
    const placed = routineTaskLines(prompts, {
      task: read,
      state: null,
      remembers: false,
    }).task.map((line) => line.text);
    // The half the cut left is the U+FFFD ce0ef94e's prompt column kept.
    expect(placed.join("\n")).toContain(`${"z".repeat(118)}\u{fffd}`);
    expect(placed.join("\n").isWellFormed()).toBe(true);
    expect(row.prompt).toBe(
      `Remind them of what they reacted to: ${words ?? ""}`.toWellFormed()
    );
  });

  // The cold check on batch 7b's fixes (LOW): a job's errand keeps its plan's text cut to the
  // plan's own lengths, in the same jsonb as its pieces, so a cut inside an emoji failed the write
  // of the whole job, as the pieces' did before PRG262.
  it("a job's errand, its plan's name, request, assignment and parts cut inside an emoji", async () => {
    const now = Date.now();
    const parts = [
      [{ framed: framedFromModel(`${"p".repeat(999)}😊 one part`) }],
      [{ framed: framedFromModel("The other part.") }],
    ] as const;
    const created = await createTask(database, {
      conversationId: conversation,
      userId: "planted-person",
      market: "in",
      channel: "telegram",
      subjectHash: "b".repeat(32),
      kind: "research",
      label: "Planted",
      asked: [{ framed: framedFromPerson(`${"r".repeat(3999)}🏠 flat`) }],
      told: [{ framed: framedFromModel(`${"a".repeat(7999)}🎉 and go`) }],
      parts,
      prompts,
      vouchedHosts: [],
      grantedTools: ["web_search", "finish_task"],
      readOnly: true,
      tainted: false,
      stepLimit: 12,
      deadlineAt: new Date(now + 6 * 60_000),
      askedMicros: 1000,
      ceiling: undefined,
      limits: {
        openPerPerson: 10,
        workersPerPerson: 10,
        workersPerMarket: 50,
        chatHeadroom: 0,
        minBudgetMicros: 0,
        stepMarginMicros: 0,
      },
      traceIdFor: () => "trace-cut",
      now,
      errand: {
        label: "Planted",
        plan: {
          kind: "research",
          label: `${"l".repeat(59)}🏠 flats`,
          vouchedHosts: [],
        },
      },
    });
    if (created.outcome !== "created") throw new Error("No job was made.");
    const plan = (await readErrand(database, created.errand?.id ?? ""))?.plan;
    if (plan === null || plan === undefined) throw new Error("No plan.");
    // Each cut keeps the half it left as the U+FFFD a text column stores, and nothing else moves.
    expect({
      label: plan.label,
      request: plan.request,
      assignment: plan.assignment,
      parts: plan.parts,
    }).toEqual({
      label: `${"l".repeat(59)}\u{fffd}`,
      request: `${"r".repeat(3999)}\u{fffd}`,
      assignment: `${"a".repeat(7999)}\u{fffd}`,
      parts: [`${"p".repeat(999)}\u{fffd}`, "The other part."],
    });
  });

  it("keeps well-formed words exactly as they were", () => {
    const whole = "ಬೆಂಗಳೂರು 🏠 flat under ₹40,000 — नमस्ते \u{2028} 東京";
    expect(storedOf([{ framed: framedFromPerson(whole) }])).toEqual([
      { framed: "person", words: whole, read: undefined, joined: undefined },
    ]);
  });
});
