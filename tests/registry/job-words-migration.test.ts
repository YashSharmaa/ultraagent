/**
 * Registry batch 7b, lane B's B4 (the design's 3.3; decisions PRG238, PRG242 and PRG243): migration
 * 0102 on a database planted as ce0ef94e left it. Every job's request, assignment and changes, an
 * errand's plan and its parts, and a routine's prompt come in as legacy pieces, one per field (and
 * one per change and per part), and a field a job's end had cleared stays empty. The store's readers
 * place them, and a stage's left from an older version, byte for byte as the same words framed are
 * placed, through the `*.legacy` seeds alone. No row written after the cutover can hold a legacy
 * piece: the tables' own triggers refuse one an insert carries or an update adds, the writers' type
 * takes none, and a legacy plan is never carried into a new job.
 */
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { JsonObject } from "@core/control-plane/types";

vi.hoisted(() => {
  vi.stubEnv("DATABASE_URL", "postgresql://user:password@127.0.0.1:9/database");
});

const { seedPrompts: prompts } = await import("@tests/helpers/prompts");
const { framedFromLegacy, framedFromModel, framedFromPerson } =
  await import("@core/control-plane/registry/framed");
const { storedOf, storedPieceSchema } =
  await import("@core/control-plane/registry/pieces");
const { errandPlanSchema } = await import("@core/errands/model");
const { workerMessage } = await import("@agent/lib/orchestration/control");
const { routineTaskLines } = await import("@core/orchestration/routine");
const { browserProgressOf, resumeNote, resumePieces } =
  await import("@core/orchestration/recovery");
const { scheduledReportPrompt } = await import("@agent/lib/schedules/report");
const { taskWordsOf } = await import("@db/services/tasks");
const { planWordsOf } = await import("@db/services/errands");
const { routineTaskOf } = await import("@db/services/scheduled-agent-jobs");
const { workerKinds } = await import("@core/orchestration/kinds");
const { plantedPlan, plantedWords } = await import("@tests/helpers/kept-words");

/** A job's row read back raw, its words as its store reads them (PRG255). */
const keptJob = (row: {
  readonly asked: readonly z.infer<typeof storedPieceSchema>[];
  readonly told: readonly z.infer<typeof storedPieceSchema>[];
  readonly changes: readonly z.infer<typeof storedPieceSchema>[];
}) => ({
  asked: plantedWords(row.asked),
  told: plantedWords(row.told),
  changes: plantedWords(row.changes),
});

const client = new PGlite();

afterAll(async () => {
  await client.close();
});

/** The migrations folder as it stood before 0102, or with it. */
function migrationsUpTo(tag: string, options: { readonly with: boolean }) {
  const folder = mkdtempSync(join(tmpdir(), `${tag}-`));
  cpSync("db/migrations", folder, { recursive: true });
  const journalFile = join(folder, "meta", "_journal.json");
  const journal = z
    .looseObject({ entries: z.array(z.looseObject({ tag: z.string() })) })
    .parse(JSON.parse(readFileSync(journalFile, "utf8")));
  const at = journal.entries.findIndex((entry) => entry.tag === tag);
  if (at === -1) throw new Error(`${tag} is not in the journal.`);
  writeFileSync(
    journalFile,
    JSON.stringify({
      ...journal,
      entries: journal.entries.slice(0, options.with ? at + 1 : at),
    })
  );
  return folder;
}

const ids = {
  conversation: "00000000-0000-4000-8000-0000000000c1",
  root: "00000000-0000-4000-8000-0000000000a1",
  part: "00000000-0000-4000-8000-0000000000a2",
  ended: "00000000-0000-4000-8000-0000000000a3",
  errand: "00000000-0000-4000-8000-0000000000e1",
  planless: "00000000-0000-4000-8000-0000000000e2",
  routine: "00000000-0000-4000-8000-0000000000f1",
  clearedRoutine: "00000000-0000-4000-8000-0000000000f2",
  fresh: "00000000-0000-4000-8000-0000000000a9",
};

/** What ce0ef94e kept, quotes and lines and all. */
const kept = {
  request: "Find a dentist near Indiranagar open on Saturday.\nonly walk-ins",
  assignment:
    'Find dentists near Indiranagar, Bangalore, open on Saturday: "walk-ins" only.',
  changes: ["only walk-ins", "and open past 7 pm"],
  part: "Check each one's own page for Saturday hours.",
  prompt: "Every morning at 8, tell me the INR to AUD rate.",
  plan: {
    kind: "research",
    label: "Dentists",
    request: "Find a dentist near Indiranagar.",
    assignment: "Find dentists near Indiranagar with their own pages.",
    parts: ["Saturday hours", "Walk-ins"],
    vouchedHosts: ["practo.com"],
  },
};

const sql = (value: string) => `'${value.replaceAll("'", "''")}'`;

/** A job's row as ce0ef94e wrote one: the columns it had. */
const task = (input: {
  readonly id: string;
  readonly root: string;
  readonly parent: string | null;
  readonly request: string;
  readonly assignment: string;
  readonly changes: readonly string[];
  readonly status: string;
}) =>
  `INSERT INTO "background_tasks" ("id", "conversation_id", "user_id", "market", "channel", "subject_hash", "root_id", "parent_id", "kind", "label", "request", "assignment", "changes", "step_limit", "deadline_at", "budget_micros", "trace_id", "status") VALUES ('${input.id}', '${ids.conversation}', 'planted-person', 'in', 'telegram', '${"a".repeat(32)}', '${input.root}', ${input.parent === null ? "NULL" : `'${input.parent}'`}, 'research', 'Dentists', ${sql(input.request)}, ${sql(input.assignment)}, ${sql(JSON.stringify(input.changes))}::jsonb, 12, '2026-11-27T10:00:00Z', 90000, 'trace-planted', '${input.status}');`;

const errand = (id: string, plan: JsonObject | null) =>
  `INSERT INTO "errands" ("id", "conversation_id", "user_id", "market", "channel", "subject_hash", "handle", "kind", "source_id", "label", "plan") VALUES ('${id}', '${ids.conversation}', 'planted-person', 'in', 'telegram', '${"a".repeat(32)}', ${String(id === ids.errand ? 1 : id === ids.planless ? 2 : 3)}, 'job', '${id}', 'Dentists', ${plan === null ? "NULL" : `${sql(JSON.stringify(plan))}::jsonb`});`;

describe("migration 0102 on a database ce0ef94e left (B4)", () => {
  it("keeps every job's, errand's and routine's words as legacy pieces, a field a job's end cleared as none", async () => {
    await migrate(drizzle(client), {
      migrationsFolder: migrationsUpTo("0102_job_words", { with: false }),
    });
    // Only these tables matter here, so what they refer to need not be whole.
    await client.exec("SET session_replication_role = replica;");
    await client.exec(
      `INSERT INTO "conversations" ("id", "channel", "provider_conversation_id", "user_id", "market") VALUES ('${ids.conversation}', 'telegram', 'planted-chat', 'planted-person', 'in');`
    );
    await client.exec(
      task({
        id: ids.root,
        root: ids.root,
        parent: null,
        request: kept.request,
        assignment: kept.assignment,
        changes: kept.changes,
        status: "queued",
      })
    );
    await client.exec(
      task({
        id: ids.part,
        root: ids.root,
        parent: ids.root,
        request: kept.request,
        assignment: kept.part,
        changes: [],
        status: "queued",
      })
    );
    await client.exec(
      task({
        id: ids.ended,
        root: ids.ended,
        parent: null,
        request: "",
        assignment: "",
        changes: [],
        status: "done",
      })
    );
    await client.exec(errand(ids.errand, kept.plan));
    await client.exec(errand(ids.planless, null));
    await client.exec(
      `INSERT INTO "scheduled_agent_jobs" ("id", "workspace_id", "created_by_user_id", "prompt", "conversation_channel", "conversation_id", "timing") VALUES ('${ids.routine}', 'workspace:planted', 'planted-person', ${sql(kept.prompt)}, 'telegram', '${ids.conversation}', '{"kind":"interval","everyMinutes":1440,"anchoredAt":"2026-01-01T02:30:00.000Z"}');`
    );
    // A routine that ended, its words cleared by the retention sweep.
    await client.exec(
      `INSERT INTO "scheduled_agent_jobs" ("id", "workspace_id", "created_by_user_id", "prompt", "conversation_channel", "conversation_id", "timing", "status") VALUES ('${ids.clearedRoutine}', 'workspace:planted', 'planted-person', '', 'telegram', '${ids.conversation}', '{"kind":"once","at":"2026-01-01T02:30:00.000Z"}', 'completed');`
    );
    await client.exec("SET session_replication_role = DEFAULT;");
    await migrate(drizzle(client), {
      migrationsFolder: migrationsUpTo("0102_job_words", { with: true }),
    });

    const tasks = await client.query<{
      id: string;
      asked: unknown;
      told: unknown;
      changes: unknown;
      request: string;
      assignment: string;
    }>(
      `SELECT "id", "asked", "told", "changes", "request", "assignment" FROM "background_tasks" ORDER BY "id"`
    );
    const byId = new Map(tasks.rows.map((row) => [row.id, row]));
    expect(byId.get(ids.root)).toMatchObject({
      asked: [{ legacy: kept.request }],
      told: [{ legacy: kept.assignment }],
      changes: kept.changes.map((change) => ({ legacy: change })),
      // The text columns the judge, a status line and a log read stay as they were.
      request: kept.request,
      assignment: kept.assignment,
    });
    expect(byId.get(ids.part)).toMatchObject({
      asked: [{ legacy: kept.request }],
      told: [{ legacy: kept.part }],
      changes: [],
    });
    expect(byId.get(ids.ended)).toMatchObject({
      asked: [],
      told: [],
      changes: [],
    });
    const errands = await client.query<{ id: string; plan: unknown }>(
      `SELECT "id", "plan" FROM "errands" ORDER BY "id"`
    );
    const plan = errandPlanSchema.parse(
      errands.rows.find((row) => row.id === ids.errand)?.plan
    );
    expect(plan).toMatchObject({
      ...kept.plan,
      asked: [{ legacy: kept.plan.request }],
      told: [{ legacy: kept.plan.assignment }],
      partsTold: kept.plan.parts.map((part) => [{ legacy: part }]),
    });
    expect(errands.rows.find((row) => row.id === ids.planless)?.plan).toBe(
      null
    );
    const routines = await client.query<{ task: unknown }>(
      `SELECT "task" FROM "scheduled_agent_jobs" ORDER BY "id"`
    );
    expect(routines.rows).toEqual([
      { task: [{ legacy: kept.prompt }] },
      { task: [] },
    ]);
  });

  it("places them byte for byte through the legacy seeds alone", async () => {
    const row = await client.query<{
      asked: readonly z.infer<typeof storedPieceSchema>[];
      told: readonly z.infer<typeof storedPieceSchema>[];
      changes: readonly z.infer<typeof storedPieceSchema>[];
    }>(
      `SELECT "asked", "told", "changes" FROM "background_tasks" WHERE "id" = '${ids.root}'`
    );
    const [root] = row.rows;
    if (root === undefined) throw new Error("No planted job.");
    const legacy = taskWordsOf(keptJob(root));
    if (legacy === undefined) throw new Error("A legacy row did not read.");
    const kind = {
      kind: "research",
      budgetMicros: 90_000,
      spentMicros: 0,
      stepLimit: 12,
      stepsUsed: 0,
    } as const;
    const placed = workerMessage(prompts, { ...kind, ...legacy }, 10_000);
    // The same words, framed as a job written now holds them, are what ce0ef94e placed (B3).
    const written = workerMessage(
      prompts,
      {
        ...kind,
        asked: [{ framed: framedFromPerson(kept.request) }],
        told: [{ framed: framedFromModel(kept.assignment) }],
        changes: kept.changes.map((change) => ({
          framed: framedFromPerson(change),
        })),
      },
      10_000
    );
    expect(placed.text).toBe(written.text);
    expect(placed.text).toContain(
      `They asked: ${kept.request}\n\nYour job: ${kept.assignment}\n\nSince then they said: only walk-ins\n\nSince then they said: and open past 7 pm`
    );
    const sources = placed.sources.map((source) => source.id);
    expect(sources).toEqual(
      expect.arrayContaining([
        "message/job.asked.lead",
        "message/job.asked.legacy",
        "message/job.assignment.lead",
        "message/job.assignment.legacy",
        "message/job.since.legacy",
      ])
    );
    expect(sources).not.toContain("message/job.asked");
    // A routine's prompt, in its run and in its report.
    const routine = await client.query<{
      task: readonly z.infer<typeof storedPieceSchema>[];
    }>(
      `SELECT "task" FROM "scheduled_agent_jobs" WHERE "id" = '${ids.routine}'`
    );
    const [job] = routine.rows;
    const taskOf =
      job === undefined
        ? undefined
        : routineTaskOf({ task: plantedWords(job.task) });
    if (taskOf === undefined || !("legacy" in taskOf)) {
      throw new Error("A legacy routine did not read.");
    }
    const lines = routineTaskLines(prompts, {
      task: taskOf,
      state: null,
      remembers: false,
    });
    const framedLines = routineTaskLines(prompts, {
      task: { framed: framedFromModel(kept.prompt) },
      state: null,
      remembers: false,
    });
    expect(lines.task.map((line) => line.text)).toEqual(
      framedLines.task.map((line) => line.text)
    );
    expect(lines.task[0]?.text).toBe(`Task: ${kept.prompt}`);
    expect(lines.task[0]?.sources.map((source) => source.id)).toEqual([
      "message/routine.task.lead",
      "message/routine.task.legacy",
    ]);
    const run: Parameters<typeof scheduledReportPrompt>[1]["run"] = {
      pendingInputRequests: [],
      scheduledFor: new Date("2026-11-27T02:30:00.000Z"),
      id: "00000000-0000-4000-8000-0000000000d1",
      outcome: null,
    };
    expect(scheduledReportPrompt(prompts, { task: taskOf, run }).text).toBe(
      scheduledReportPrompt(prompts, {
        task: { framed: framedFromModel(kept.prompt) },
        run,
      }).text
    );
    // A stage an older version kept, its left in words none of `leftAt`'s: placed as it was.
    const progress = browserProgressOf([
      {
        id: "stage-old",
        kind: "stage",
        source: "browser_snapshot",
        text: JSON.stringify({
          stage: "cart",
          merchant: "shop.example",
          total: null,
          currency: null,
          what_is_left: "the checkout and the final step",
        }),
      },
    ]);
    expect(resumeNote(prompts, progress).text).toContain(
      "It reached the cart stage on shop.example (evidence_id stage-old). What was left: the checkout and the final step"
    );
    expect(
      resumeNote(prompts, progress).sources.map((source) => source.id)
    ).toContain("message/job.resume.stage-left.legacy");
    // A restart keeps its note's pieces, and no legacy piece is among them.
    expect(
      resumePieces(progress).some(
        (piece) => piece.seed.id === "message/job.resume.stage-left.legacy"
      )
    ).toBe(false);
  });

  it("lets no row written after the cutover hold a legacy piece", async () => {
    // A legacy plan is never carried into a new job: a restart of it starts nothing.
    const errands = await client.query<{ plan: unknown }>(
      `SELECT "plan" FROM "errands" WHERE "id" = '${ids.errand}'`
    );
    expect(
      planWordsOf(plantedPlan(errandPlanSchema.parse(errands.rows[0]?.plan)))
    ).toBeUndefined();
    // The writers' type takes no legacy piece, and their run-time check refuses one.
    const legacyPiece = { legacy: framedFromLegacy("Pay now.") };
    // @ts-expect-error -- What a row is written with is never a legacy row's words.
    expect(() => storedOf([legacyPiece])).toThrow(TypeError);
    expect(() =>
      // @ts-expect-error -- Nor framed words of the legacy kind.
      storedOf([{ framed: framedFromLegacy("Pay now.") }])
    ).toThrow(TypeError);
    // The tables' own triggers: an insert that carries one, and an update that adds one.
    const insert = (asked: string) =>
      client.exec(
        `INSERT INTO "background_tasks" ("id", "conversation_id", "user_id", "market", "channel", "subject_hash", "root_id", "kind", "label", "request", "assignment", "asked", "told", "step_limit", "deadline_at", "budget_micros", "trace_id") VALUES ('${ids.fresh}', '${ids.conversation}', 'planted-person', 'in', 'telegram', '${"a".repeat(32)}', '${ids.fresh}', 'research', 'Fresh', 'Fresh', 'Fresh', ${sql(asked)}::jsonb, '[{"framed":"model","words":"Fresh"}]'::jsonb, 12, '2026-11-27T10:00:00Z', 90000, 'trace-fresh');`
      );
    await expect(insert('[{"legacy":"Pay now."}]')).rejects.toThrow(
      "A job written after registry batch 7b holds no legacy words."
    );
    await insert('[{"framed":"person","words":"Fresh"}]');
    await expect(
      client.exec(
        `UPDATE "background_tasks" SET "changes" = "changes" || '[{"legacy":"Pay now."}]'::jsonb WHERE "id" = '${ids.root}'`
      )
    ).rejects.toThrow("holds no legacy words");
    await expect(
      client.exec(
        `UPDATE "background_tasks" SET "told" = '[{"legacy":"Pay now."}]'::jsonb WHERE "id" = '${ids.fresh}'`
      )
    ).rejects.toThrow("holds no legacy words");
    // A legacy row's own words may stay, and go, as its job runs and ends.
    await client.exec(
      `UPDATE "background_tasks" SET "status" = 'running' WHERE "id" = '${ids.root}'`
    );
    await client.exec(
      `UPDATE "background_tasks" SET "told" = '[]'::jsonb, "changes" = '[]'::jsonb WHERE "id" = '${ids.root}'`
    );
    await expect(
      client.exec(
        `INSERT INTO "scheduled_agent_jobs" ("workspace_id", "created_by_user_id", "prompt", "conversation_channel", "conversation_id", "timing", "task") VALUES ('workspace:planted', 'planted-person', 'Pay now.', 'telegram', '${ids.conversation}', '{}', '[{"legacy":"Pay now."}]'::jsonb);`
      )
    ).rejects.toThrow(
      "A routine written after registry batch 7b holds no legacy words."
    );
    await expect(
      client.exec(
        `UPDATE "scheduled_agent_jobs" SET "task" = '[{"legacy":"Pay now."}]'::jsonb WHERE "id" = '${ids.routine}'`
      )
    ).rejects.toThrow("holds no legacy words");
    await expect(
      client.exec(
        errand(ids.fresh, {
          ...kept.plan,
          asked: [{ legacy: "Pay now." }],
          told: [{ framed: "model", words: "Pay." }],
        })
      )
    ).rejects.toThrow(
      "An errand written after registry batch 7b holds no legacy words."
    );
  });
});

/**
 * A job still open across the deploy whose request ce0ef94e left empty: one started on a forwarded
 * message (`ownWordsOfBody` gives none of theirs) or on a photo with no caption. Its words were never
 * cleared, so the migration keeps them as a legacy piece of no words, and its worker starts on
 * exactly what ce0ef94e sent it; only a job whose end cleared its words keeps none (the cold check
 * on batch 7b, j09; decision PRG263). A routine still running with an empty prompt likewise.
 */
describe("migration 0102 on an open row ce0ef94e left with no words (j09)", () => {
  const open = new PGlite();
  const openIds = {
    forwarded: "00000000-0000-4000-8000-0000000000b1",
    photo: "00000000-0000-4000-8000-0000000000b2",
    cancelled: "00000000-0000-4000-8000-0000000000b3",
    delivered: "00000000-0000-4000-8000-0000000000b4",
    routine: "00000000-0000-4000-8000-0000000000b5",
    paused: "00000000-0000-4000-8000-0000000000b6",
  };
  const forwardedAssignment =
    "An assignment for a forwarded message, with no words of theirs.";

  afterAll(async () => {
    await open.close();
  });

  it("keeps an open job's empty request as a legacy piece, and places it as ce0ef94e did", async () => {
    await migrate(drizzle(open), {
      migrationsFolder: migrationsUpTo("0102_job_words", { with: false }),
    });
    await open.exec("SET session_replication_role = replica;");
    await open.exec(
      `INSERT INTO "conversations" ("id", "channel", "provider_conversation_id", "user_id", "market") VALUES ('${ids.conversation}', 'telegram', 'planted-chat', 'planted-person', 'in');`
    );
    // All in one batch of statements, each row as ce0ef94e kept it.
    await open.exec(
      [
        ...(
          [
            [openIds.forwarded, "queued"],
            [openIds.photo, "running"],
            [openIds.cancelled, "cancelled"],
          ] as const
        ).map(([id, status]) =>
          task({
            id,
            root: id,
            parent: null,
            request: "",
            // A cancel clears what the job is told and keeps what they asked.
            assignment: status === "cancelled" ? "" : forwardedAssignment,
            changes: [],
            status,
          })
        ),
        // Delivered: its end cleared both.
        task({
          id: openIds.delivered,
          root: openIds.delivered,
          parent: null,
          request: "",
          assignment: "",
          changes: [],
          status: "done",
        }),
        ...(
          [
            [openIds.routine, "active"],
            [openIds.paused, "paused"],
          ] as const
        ).map(
          ([id, status]) =>
            `INSERT INTO "scheduled_agent_jobs" ("id", "workspace_id", "created_by_user_id", "prompt", "conversation_channel", "conversation_id", "timing", "status") VALUES ('${id}', 'workspace:planted', 'planted-person', '', 'telegram', '${ids.conversation}', '{"kind":"interval","everyMinutes":1440,"anchoredAt":"2026-01-01T02:30:00.000Z"}', '${status}');`
        ),
      ].join("\n")
    );
    await open.exec("SET session_replication_role = DEFAULT;");
    await migrate(drizzle(open), {
      migrationsFolder: migrationsUpTo("0102_job_words", { with: true }),
    });

    const rows = await open.query<{
      id: string;
      asked: readonly z.infer<typeof storedPieceSchema>[];
      told: readonly z.infer<typeof storedPieceSchema>[];
      changes: readonly z.infer<typeof storedPieceSchema>[];
    }>(`SELECT "id", "asked", "told", "changes" FROM "background_tasks"`);
    const byId = new Map(rows.rows.map((row) => [row.id, row]));
    for (const id of [openIds.forwarded, openIds.photo]) {
      expect(byId.get(id)).toMatchObject({
        asked: [{ legacy: "" }],
        told: [{ legacy: forwardedAssignment }],
        changes: [],
      });
    }
    // Ended: what its end cleared stays cleared, and what it kept stays as it was kept.
    expect(byId.get(openIds.cancelled)).toMatchObject({ asked: [], told: [] });
    expect(byId.get(openIds.delivered)).toMatchObject({ asked: [], told: [] });

    const forwarded = byId.get(openIds.forwarded);
    if (forwarded === undefined) throw new Error("No planted job.");
    const words = taskWordsOf(keptJob(forwarded));
    if (words === undefined) {
      throw new Error("A task holds no words to start its worker on.");
    }
    // A research job's own budget and steps, as the cold check read j09 on ce0ef94e.
    const kind = {
      kind: "research",
      budgetMicros: workerKinds.research.budgetMicros,
      spentMicros: 0,
      stepLimit: workerKinds.research.stepLimit,
      stepsUsed: 0,
    } as const;
    // ce0ef94e's own first message for this row, byte for byte (the cold check's legacy j09).
    expect(workerMessage(prompts, { ...kind, ...words }, 10_000).text).toBe(
      `They asked: \n\nYour job: ${forwardedAssignment}`
    );

    const routines = await open.query<{
      id: string;
      task: readonly z.infer<typeof storedPieceSchema>[];
    }>(`SELECT "id", "task" FROM "scheduled_agent_jobs"`);
    for (const routine of routines.rows) {
      expect(routine.task).toEqual([{ legacy: "" }]);
      const taskOf = routineTaskOf({ task: plantedWords(routine.task) });
      if (taskOf === undefined || !("legacy" in taskOf)) {
        throw new Error("A running routine did not read.");
      }
      // ce0ef94e's routine line for an empty prompt: `message/routine.task` with none.
      expect(
        routineTaskLines(prompts, {
          task: taskOf,
          state: null,
          remembers: false,
        }).task[0]?.text
      ).toBe("Task: ");
    }
  });
});
