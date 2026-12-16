/* oxlint-disable eslint/no-await-in-loop -- Migrations and their statements must be applied in order. */
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import type { Interaction } from "eve/events";
import { drizzle } from "drizzle-orm/pglite";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as Database from "@db";
import * as schema from "../schema";

const databases: PGlite[] = [];

/** The columns `0058_beta_gate_2` adds for what a routine's run read (decisions FC2 to FC4). */
const routineTaintColumns = [
  'ALTER TABLE "scheduled_agent_jobs" ADD COLUMN "state_tainted" boolean DEFAULT false NOT NULL;',
  'ALTER TABLE "scheduled_agent_runs" ADD COLUMN "tainted" boolean DEFAULT false NOT NULL;',
  'ALTER TABLE "scheduled_agent_runs" ADD COLUMN "taint_taken" boolean DEFAULT false NOT NULL;',
  `ALTER TABLE "scheduled_agent_runs" ADD COLUMN "readable_addresses" jsonb DEFAULT '[]'::jsonb NOT NULL;`,
  // And the one `0061_fix_round_1` adds: the connector tools a run read through (F49, KD).
  `ALTER TABLE "scheduled_agent_runs" ADD COLUMN "read_tools" jsonb DEFAULT '[]'::jsonb NOT NULL;`,
  // And the one `0074_only_reads_routines` adds: a routine that only looks things up (RV-2).
  'ALTER TABLE "scheduled_agent_jobs" ADD COLUMN "only_reads" boolean DEFAULT false NOT NULL;',
  // And the one `0088_routine_from_app` adds: which app handed a routine over (AGB-p3-4).
  'ALTER TABLE "scheduled_agent_jobs" ADD COLUMN "from_app" text;',
  // And the one `0102_job_words` adds: a routine's task by its piece (registry batch 7b, PRG238).
  `ALTER TABLE "scheduled_agent_jobs" ADD COLUMN "task" jsonb DEFAULT '[]'::jsonb NOT NULL;`,
].join(" ");

/**
 * A routine's task in their words, and the deployed seeds' view its row's text is worded from
 * (registry batch 7b, PRG238), both from the modules the store reads them with: each test resets
 * the modules, and framed words and seed pieces are known by their own module's private fields.
 */
async function theirTask(words: string) {
  const { framedFromPerson } =
    await import("@core/control-plane/registry/framed");
  const { seedPrompts } = await import("@tests/helpers/prompts");
  return { task: { framed: framedFromPerson(words) }, prompts: seedPrompts };
}

/** The same, as `createScheduledAgentJob` takes them. */
async function routineWords(words: string) {
  const { task, prompts } = await theirTask(words);
  return { prompt: task, prompts };
}

afterEach(async () => {
  vi.restoreAllMocks();
  vi.resetModules();
  await Promise.all(databases.splice(0).map((database) => database.close()));
});

describe("scheduled agent jobs", () => {
  it("materializes one occurrence, leases its worker, and persists reporting", async () => {
    const client = new PGlite();
    databases.push(client);
    for (const migration of [
      "0000_fluffy_the_spike.sql",
      "0001_better-auth.sql",
      "0002_heavy_celestials.sql",
      "0003_unusual_fabian_cortez.sql",
      "0004_kind_manta.sql",
      "0005_brave_kang.sql",
      "0006_illegal_tattoo.sql",
      "0007_known_fenris.sql",
      "0008_black_sandman.sql",
      "0009_cold_power_man.sql",
      "0010_rapid_cerise.sql",
      "0011_faulty_unicorn.sql",
      "0012_harsh_domino.sql",
    ]) {
      await applyMigration(client, migration);
    }
    // The column 0017 adds, on its own: that file also touches tables this suite skips.
    await client.exec(
      'ALTER TABLE "scheduled_agent_jobs" ADD COLUMN "market" text;'
    );
    await applyMigration(client, "0019_schedule_channels.sql");
    // And the one 0026 adds, for the same reason.
    await client.exec(
      'ALTER TABLE "scheduled_agent_jobs" ADD COLUMN "say" text;'
    );
    await client.exec(
      'ALTER TABLE "scheduled_agent_jobs" ADD COLUMN "time_named" boolean DEFAULT false NOT NULL;'
    );
    // And the two 0051 adds for routines (NL10, NL11), for the same reason.
    await client.exec(
      'ALTER TABLE "scheduled_agent_jobs" ADD COLUMN "state" text; ALTER TABLE "scheduled_agent_runs" ADD COLUMN "steps_used" integer DEFAULT 0 NOT NULL;'
    );
    // And the four 0058 adds for what a routine's run read (FC2 to FC4), for the same reason.
    await client.exec(routineTaintColumns);
    // What a legal hold reads, on its own, for the same reason.
    await client.exec(
      'CREATE TABLE "audit_subjects" ("subject_hash" text PRIMARY KEY, "subject_id" uuid NOT NULL); CREATE TABLE "audit_legal_holds" ("id" uuid PRIMARY KEY DEFAULT gen_random_uuid(), "subject_id" uuid, "reason_code" text, "released_at" timestamptz);'
    );

    const pgliteDatabase = drizzle(client, { schema });
    // SAFETY: PGlite implements the query-builder surface exercised by this service while retaining the shared Drizzle schema.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The focused test swaps only the database driver.
    vi.spyOn(Database, "db", "get").mockReturnValue(pgliteDatabase as never);
    const scope = await import("@db/services/scope");
    const jobs = await import("@db/services/scheduled-agent-jobs");
    const leases = await import("@db/services/scheduled-agent-run-leases");
    const alice = { userId: "alice", workspaceId: "workspace:alice" };
    const bob = { userId: "bob", workspaceId: "workspace:bob" };
    const aliceConversation = {
      conversationChannel: "imessage" as const,
      conversationId: "imessage:chat-alice",
    };
    const bobConversation = {
      conversationChannel: "imessage" as const,
      conversationId: "imessage:chat-bob",
    };
    await scope.ensureScope(alice);
    await scope.ensureScope(bob);

    const now = new Date("2026-09-01T12:00:00.000Z");
    const created = await jobs.createScheduledAgentJob(
      alice,
      {
        ...aliceConversation,
        missedRunPolicy: "run_latest",
        ...(await routineWords("Check for a material price change.")),
        timing: {
          anchoredAt: "2026-09-01T13:00:00.000Z",
          everyMinutes: 60,
          kind: "interval",
        },
      },
      now
    );
    expect(await jobs.listScheduledAgentJobs(bob, aliceConversation)).toEqual(
      []
    );
    expect(await jobs.listScheduledAgentJobs(alice, bobConversation)).toEqual(
      []
    );
    expect(await jobs.listScheduledAgentJobs(alice, aliceConversation)).toEqual(
      [{ ...created, latestRun: null }]
    );
    await jobs.updateScheduledAgentJob(
      alice,
      aliceConversation,
      created.id,
      { prompt: await theirTask("Check for a meaningful price change.") },
      new Date("2026-09-01T12:30:00.000Z")
    );
    expect(await jobs.listScheduledAgentJobs(alice, aliceConversation)).toEqual(
      [
        expect.objectContaining({
          nextRunAt: new Date("2026-09-01T13:00:00.000Z"),
          prompt: "Check for a meaningful price change.",
        }),
      ]
    );

    const dueAt = new Date("2026-09-01T13:00:00.000Z");
    await jobs.materializeDueScheduledAgentRuns({ limit: 25, now: dueAt });
    expect(
      await jobs.materializeDueScheduledAgentRuns({ limit: 25, now: dueAt })
    ).toEqual([]);
    let [claim] = await jobs.claimReadyScheduledAgentRuns({
      leaseForMs: 21_600_000,
      limit: 25,
      now: dueAt,
    });
    if (!claim?.run.leaseToken) throw new Error("Expected one leased run.");
    expect(claim).toMatchObject({
      job: { id: created.id, ...aliceConversation },
      run: { attempts: 1, scheduledFor: dueAt, startedAt: null },
    });
    expect(
      await jobs.claimReadyScheduledAgentRuns({
        leaseForMs: 21_600_000,
        limit: 25,
        now: dueAt,
      })
    ).toEqual([]);

    expect(
      await jobs.setScheduledRunSession(
        claim.run.id,
        claim.run.leaseToken,
        "worker-session"
      )
    ).toBe(true);
    const workerStartedAt = new Date("2026-09-01T13:00:05.000Z");
    expect(
      await jobs.markScheduledAgentRunStarted(
        claim.run.id,
        claim.run.leaseToken,
        "worker-session",
        21_600_000,
        workerStartedAt
      )
    ).toBe(true);
    expect(
      await leases.isScheduledAgentRunLeaseActive(
        claim.run.id,
        claim.run.leaseToken,
        new Date("2026-09-01T13:00:06.000Z")
      )
    ).toBe(true);
    expect(
      await jobs.markScheduledAgentRunStarted(
        claim.run.id,
        claim.run.leaseToken,
        "worker-session",
        21_600_000,
        new Date("2026-09-01T13:00:10.000Z")
      )
    ).toBe(true);
    expect(
      await jobs.markScheduledAgentRunStarted(
        claim.run.id,
        "00000000-0000-4000-8000-000000000099",
        "stale-worker-session",
        21_600_000,
        workerStartedAt
      )
    ).toBe(false);
    const [listedJob] = await jobs.listScheduledAgentJobs(
      alice,
      aliceConversation
    );
    expect(listedJob?.latestRun).toMatchObject({
      id: claim.run.id,
      startedAt: workerStartedAt,
      status: "running",
      workerSessionId: "worker-session",
    });
    const question = {
      call: {
        callId: "call-question",
        input: { prompt: "Which airport should I use?" },
        name: "ask_question",
      },
      interactionId: "interaction-question",
      request: {
        allowFreeform: true,
        kind: "question",
        prompt: "Which airport should I use?",
      },
      status: "open",
      stepIndex: 0,
      turnId: "turn-1",
    } satisfies Interaction;
    const waiting = await jobs.waitForScheduledAgentRunInput(
      claim.run.id,
      claim.run.leaseToken,
      [question],
      new Date("2026-09-01T13:01:00.000Z")
    );
    expect(waiting).toMatchObject({
      pendingInputRequests: [question],
      reportSequence: 1,
      reportStatus: "pending",
      status: "waiting_for_input",
    });
    expect(
      await jobs.claimReadyScheduledAgentRuns({
        leaseForMs: 21_600_000,
        limit: 25,
        now: new Date("2026-09-02T13:00:00.000Z"),
      })
    ).toEqual([]);
    const questionReport = await jobs.claimScheduledReport(
      claim.run.id,
      new Date("2026-09-01T13:01:30.000Z")
    );
    if (!questionReport?.run.reportLeaseToken) {
      throw new Error("Expected the pending question to be reportable.");
    }
    expect(
      await jobs.getScheduledAgentRunInputForReport(
        claim.run.id,
        questionReport.run.reportLeaseToken
      )
    ).toMatchObject({ leaseToken: claim.run.leaseToken });
    expect(
      await jobs.getScheduledAgentRunInputForReport(
        claim.run.id,
        "00000000-0000-4000-8000-000000000099"
      )
    ).toBeUndefined();
    await jobs.finalizeScheduledReport(
      claim.run.id,
      questionReport.run.reportLeaseToken,
      "suppressed"
    );
    expect(
      await jobs.listRecoverableScheduledReports(
        new Date("2026-09-01T13:06:00.000Z")
      )
    ).toEqual([]);
    expect(
      await jobs.listRecoverableScheduledReports(
        new Date("2026-09-01T13:07:00.000Z")
      )
    ).toEqual([{ conversationChannel: "imessage", runId: claim.run.id }]);
    const retriedQuestionReport = await jobs.claimScheduledReport(
      claim.run.id,
      new Date("2026-09-01T13:07:00.000Z")
    );
    if (!retriedQuestionReport?.run.reportLeaseToken) {
      throw new Error(
        "Expected the unanswered question to be reportable again."
      );
    }
    await jobs.finalizeScheduledReport(
      claim.run.id,
      retriedQuestionReport.run.reportLeaseToken,
      "delivered"
    );
    expect(
      await jobs.getScheduledAgentRunInput(bob, aliceConversation, claim.run.id)
    ).toBeUndefined();
    expect(
      await jobs.getScheduledAgentRunInput(alice, bobConversation, claim.run.id)
    ).toBeUndefined();
    expect(
      await jobs.getScheduledAgentRunInput(
        alice,
        aliceConversation,
        claim.run.id
      )
    ).toMatchObject({
      leaseToken: claim.run.leaseToken,
    });
    const resumed = await jobs.claimScheduledAgentRunInput(
      claim.run.id,
      claim.run.leaseToken,
      new Date("2026-09-01T13:02:00.000Z")
    );
    expect(resumed).toMatchObject({
      run: { pendingInputRequests: [question], status: "running" },
    });
    await jobs.finishScheduledAgentRunInput(
      claim.run.id,
      claim.run.leaseToken,
      new Date("2026-09-01T13:02:01.000Z")
    );
    // Inside the 20 minutes an answer gives a run back (NL11), nobody else takes it.
    expect(
      await jobs.claimReadyScheduledAgentRuns({
        leaseForMs: 21_600_000,
        limit: 25,
        now: new Date("2026-09-01T13:10:00.000Z"),
      })
    ).toEqual([]);
    expect(
      await jobs.releaseScheduledAgentRun(
        claim.run.id,
        claim.run.leaseToken,
        "Worker failed after resumption.",
        new Date("2026-09-01T13:10:00.000Z")
      )
    ).toBe("queued");
    expect(
      await jobs.claimReadyScheduledAgentRuns({
        leaseForMs: 21_600_000,
        limit: 25,
        now: new Date("2026-09-01T13:14:00.000Z"),
      })
    ).toEqual([]);
    const [recoveredWorker] = await jobs.claimReadyScheduledAgentRuns({
      leaseForMs: 21_600_000,
      limit: 25,
      now: new Date("2026-09-01T13:15:00.000Z"),
    });
    if (!recoveredWorker?.run.leaseToken) {
      throw new Error("Expected the interrupted worker to be reclaimed.");
    }
    expect(recoveredWorker.run).toMatchObject({
      attempts: 2,
      startedAt: null,
      workerSessionId: "worker-session",
    });
    claim = recoveredWorker;
    await jobs.setScheduledRunSession(
      claim.run.id,
      claim.run.leaseToken,
      "replacement-worker-session"
    );
    const completed = await jobs.completeScheduledAgentRun(
      claim.run.id,
      claim.run.leaseToken,
      { kind: "result", summary: "The price fell to $250.", urgency: "normal" },
      new Date("2026-09-01T13:15:03.000Z")
    );
    expect(completed).toMatchObject({
      run: {
        deferredCompletionTurnId: null,
        reportSequence: 2,
        reportStatus: "pending",
        status: "completed",
        workerSessionId: "replacement-worker-session",
      },
    });
    const report = await jobs.claimScheduledReport(claim.run.id, dueAt);
    expect(report).toMatchObject({
      job: { id: created.id },
      run: { reportStatus: "queued" },
    });
    const recovered = await Promise.all([
      jobs.listRecoverableScheduledReports(
        new Date("2026-09-01T13:10:00.000Z")
      ),
      jobs.listRecoverableScheduledReports(
        new Date("2026-09-01T13:10:00.000Z")
      ),
    ]);
    expect(recovered.flat().map(({ runId }) => runId)).toContain(claim.run.id);
    const competingClaims = await Promise.all([
      jobs.claimScheduledReport(claim.run.id, dueAt),
      jobs.claimScheduledReport(claim.run.id, dueAt),
    ]);
    expect(competingClaims.filter(Boolean)).toHaveLength(1);
    const currentReportLease = competingClaims.find(
      (candidate) => candidate !== undefined
    )?.run.reportLeaseToken;
    if (!currentReportLease) throw new Error("Expected one report lease.");
    await jobs.finalizeScheduledReport(
      claim.run.id,
      "00000000-0000-4000-8000-000000000099",
      "delivered"
    );
    expect(
      await jobs.listRecoverableScheduledReports(
        new Date("2026-09-01T13:04:00.000Z")
      )
    ).toEqual([]);
    await jobs.finalizeScheduledReport(
      claim.run.id,
      currentReportLease,
      "delivered"
    );
    expect(await jobs.listRecoverableScheduledReports(dueAt)).toEqual([]);

    expect(
      await jobs.updateScheduledAgentJob(bob, aliceConversation, created.id, {
        status: "paused",
      })
    ).toBeUndefined();
    expect(
      await jobs.updateScheduledAgentJob(alice, bobConversation, created.id, {
        status: "paused",
      })
    ).toBeUndefined();
    expect(await jobs.listScheduledAgentJobs(alice, aliceConversation)).toEqual(
      [
        expect.objectContaining({
          nextRunAt: new Date("2026-09-01T14:00:00.000Z"),
          status: "active",
        }),
      ]
    );
    await jobs.updateScheduledAgentJob(alice, aliceConversation, created.id, {
      status: "paused",
    });
    await jobs.createScheduledAgentJob(
      bob,
      {
        ...bobConversation,
        missedRunPolicy: "run_latest",
        ...(await routineWords("Check the hourly value.")),
        timing: {
          anchoredAt: "2026-09-01T13:00:00.000Z",
          everyMinutes: 60,
          kind: "interval",
        },
      },
      now
    );

    const recoveredAt = new Date("2026-09-08T13:30:00.000Z");
    await jobs.materializeDueScheduledAgentRuns({
      limit: 25,
      now: recoveredAt,
    });
    let [latestClaim] = await jobs.claimReadyScheduledAgentRuns({
      leaseForMs: 21_600_000,
      limit: 25,
      now: recoveredAt,
    });

    expect(latestClaim).toMatchObject({
      job: { nextRunAt: new Date("2026-09-08T14:00:00.000Z") },
      run: { scheduledFor: new Date("2026-09-08T13:00:00.000Z") },
    });
    let retryAt = recoveredAt;
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      if (!latestClaim?.run.leaseToken) {
        throw new Error("Expected a leased run.");
      }
      await jobs.releaseScheduledAgentRun(
        latestClaim.run.id,
        latestClaim.run.leaseToken,
        "Source unavailable.",
        retryAt
      );
      retryAt = new Date(retryAt.getTime() + 5 * 60_000);
      [latestClaim] = await jobs.claimReadyScheduledAgentRuns({
        leaseForMs: 21_600_000,
        limit: 25,
        now: retryAt,
      });
    }

    expect(await jobs.listScheduledAgentJobs(bob, bobConversation)).toEqual([
      expect.objectContaining({ lastError: "Source unavailable." }),
    ]);
    expect(
      await jobs.listScheduledAgentJobs(bob, {
        conversationChannel: "imessage",
        conversationId: "imessage:another-chat",
      })
    ).toEqual([]);

    const [acceptedRun] = await pgliteDatabase
      .insert(schema.scheduledAgentRuns)
      .values({
        attempts: 1,
        jobId: created.id,
        leaseExpiresAt: new Date("2026-09-09T13:05:00.000Z"),
        leaseToken: "00000000-0000-4000-8000-000000000010",
        scheduledFor: new Date("2026-09-09T13:00:00.000Z"),
        startedAt: null,
        status: "running",
        workerSessionId: "accepted-worker-session",
      })
      .returning();
    if (!acceptedRun) throw new Error("Expected an accepted worker run.");
    expect(
      await jobs.claimReadyScheduledAgentRuns({
        leaseForMs: 300_000,
        limit: 25,
        now: new Date("2026-09-09T13:06:00.000Z"),
      })
    ).toEqual([]);

    const [exhaustedRun] = await pgliteDatabase
      .insert(schema.scheduledAgentRuns)
      .values({
        attempts: 3,
        jobId: created.id,
        leaseExpiresAt: new Date("2026-09-09T14:05:00.000Z"),
        leaseToken: "00000000-0000-4000-8000-000000000011",
        scheduledFor: new Date("2026-09-09T14:00:00.000Z"),
        status: "running",
      })
      .returning();
    if (!exhaustedRun) throw new Error("Expected an exhausted worker run.");
    expect(
      await jobs.claimReadyScheduledAgentRuns({
        leaseForMs: 300_000,
        limit: 25,
        now: new Date("2026-09-09T14:06:00.000Z"),
      })
    ).toEqual([]);
    expect(
      await jobs.claimScheduledReport(
        exhaustedRun.id,
        new Date("2026-09-09T14:06:01.000Z")
      )
    ).toMatchObject({
      run: {
        outcome: {
          kind: "blocked",
          summary:
            "The scheduled task could not complete after three attempts.",
        },
        reportStatus: "queued",
        status: "dead_letter",
      },
    });
  }, 20_000);

  describe("a reminder waiting for its time", { timeout: 30_000 }, () => {
    const start = async () => {
      const client = new PGlite();
      databases.push(client);
      for (const migration of [
        "0000_fluffy_the_spike.sql",
        "0001_better-auth.sql",
        "0002_heavy_celestials.sql",
        "0003_unusual_fabian_cortez.sql",
        "0004_kind_manta.sql",
        "0005_brave_kang.sql",
        "0006_illegal_tattoo.sql",
        "0007_known_fenris.sql",
        "0008_black_sandman.sql",
        "0009_cold_power_man.sql",
        "0010_rapid_cerise.sql",
        "0011_faulty_unicorn.sql",
        "0012_harsh_domino.sql",
      ]) {
        await applyMigration(client, migration);
      }
      await client.exec(
        'ALTER TABLE "scheduled_agent_jobs" ADD COLUMN "market" text;'
      );
      await applyMigration(client, "0019_schedule_channels.sql");
      await client.exec(
        'ALTER TABLE "scheduled_agent_jobs" ADD COLUMN "say" text;'
      );
      await client.exec(
        'ALTER TABLE "scheduled_agent_jobs" ADD COLUMN "time_named" boolean DEFAULT false NOT NULL;'
      );
      await client.exec(
        'ALTER TABLE "scheduled_agent_jobs" ADD COLUMN "state" text; ALTER TABLE "scheduled_agent_runs" ADD COLUMN "steps_used" integer DEFAULT 0 NOT NULL;'
      );
      await client.exec(routineTaintColumns);
      await client.exec(
        'CREATE TABLE "audit_subjects" ("subject_hash" text PRIMARY KEY, "subject_id" uuid NOT NULL); CREATE TABLE "audit_legal_holds" ("id" uuid PRIMARY KEY DEFAULT gen_random_uuid(), "subject_id" uuid, "reason_code" text, "released_at" timestamptz);'
      );
      const pgliteDatabase = drizzle(client, { schema });
      // The modules were reset after the last test, so this is whichever copy they will load.
      const current = await import("@db");
      // SAFETY: As above: PGlite implements what this service uses of the driver.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The focused test swaps only the database driver.
      vi.spyOn(current, "db", "get").mockReturnValue(pgliteDatabase as never);
      const scope = await import("@db/services/scope");
      const jobs = await import("@db/services/scheduled-agent-jobs");
      await scope.ensureScope(owner);
      return { client, pgliteDatabase, jobs };
    };
    const conversation = {
      conversationChannel: "imessage",
      conversationId: "imessage:waiting",
    } as const;
    const owner = { userId: "someone", workspaceId: "workspace:someone" };

    async function aReminderDueNow() {
      const started = await start();
      const now = new Date("2026-09-01T12:00:00.000Z");
      const job = await started.jobs.createScheduledAgentJob(
        owner,
        {
          ...conversation,
          missedRunPolicy: "run_latest",
          ...(await routineWords("Tell them the words.")),
          timing: { kind: "once", at: "2026-09-01T13:00:00.000Z" },
        },
        now
      );
      const dueAt = new Date("2026-09-01T13:00:00.000Z");
      await started.jobs.materializeDueScheduledAgentRuns({
        limit: 5,
        now: dueAt,
      });
      return { ...started, job, dueAt };
    }

    // Finding 140 (cold audit, 2026-11-18): the cap of routines with a worker was counted with no
    // lock, and a paused one came back with no count, so a person could hold more than the cap.
    describe("the cap of routines with a worker (NL11)", () => {
      const routine = async (index: number) => ({
        ...conversation,
        missedRunPolicy: "run_latest" as const,
        ...(await routineWords(`Check the thing, ${String(index)}.`)),
        timing: {
          kind: "interval" as const,
          anchoredAt: "2026-09-01T12:00:00.000Z",
          everyMinutes: 60,
        },
      });

      it("holds on a resume: a paused one does not come back past it", async () => {
        const { jobs } = await start();
        const now = new Date("2026-09-01T12:00:00.000Z");
        const made = [];
        for (let index = 0; index < 10; index += 1) {
          made.push(
            await jobs.createScheduledAgentJob(owner, await routine(index), now)
          );
        }
        const [first] = made;
        if (!first) throw new Error("No routine was made.");
        await jobs.updateScheduledAgentJob(owner, conversation, first.id, {
          status: "paused",
        });
        await jobs.createScheduledAgentJob(owner, await routine(10), now);
        await expect(
          jobs.updateScheduledAgentJob(owner, conversation, first.id, {
            status: "active",
          })
        ).rejects.toBeInstanceOf(jobs.RoutineLimitError);
        expect(await jobs.scheduledJobStatus(first.id)).toBe("paused");
      });

      it("holds for two made at once at nine", async () => {
        const { client, jobs } = await start();
        const now = new Date("2026-09-01T12:00:00.000Z");
        for (let index = 0; index < 9; index += 1) {
          await jobs.createScheduledAgentJob(owner, await routine(index), now);
        }
        // PGlite runs one transaction after another, so the two below never overlap here and the
        // cap alone would hold them. What keeps two at once on Postgres apart is the lock on the
        // person: each create must take it before it counts. The real lock is wrapped by one that
        // also counts the calls on this person's key, in a sequence, which no rollback undoes.
        await client.exec(
          `CREATE SEQUENCE routine_lock_calls;
           CREATE FUNCTION public.pg_advisory_xact_lock(integer) RETURNS void LANGUAGE sql AS $$
             SELECT nextval('routine_lock_calls') WHERE $1 = hashtext('routines:${owner.workspaceId}:${owner.userId}');
             SELECT pg_catalog.pg_advisory_xact_lock($1::bigint);
           $$;
           SET search_path TO public, pg_catalog;`
        );
        const ninth = await routine(9);
        const tenth = await routine(10);
        const both = await Promise.allSettled([
          jobs.createScheduledAgentJob(owner, ninth, now),
          jobs.createScheduledAgentJob(owner, tenth, now),
        ]);
        expect(both.map((each) => each.status).toSorted()).toEqual([
          "fulfilled",
          "rejected",
        ]);
        expect(
          both.find((each) => each.status === "rejected")?.reason
        ).toBeInstanceOf(jobs.RoutineLimitError);
        const locked = await client.query<{ calls: string }>(
          "SELECT last_value::text AS calls FROM routine_lock_calls WHERE is_called"
        );
        expect(locked.rows).toEqual([{ calls: "2" }]);
      });
    });

    it.each([["deleted"], ["paused"]] as const)(
      "does not go once it is %s, whatever had it queued",
      async (status) => {
        const { jobs, job, dueAt } = await aReminderDueNow();
        await jobs.updateScheduledAgentJob(owner, conversation, job.id, {
          status,
        });
        expect(
          await jobs.claimReadyScheduledAgentRuns({
            leaseForMs: 1000,
            limit: 5,
            now: dueAt,
          })
        ).toEqual([]);
        expect(await jobs.scheduledJobStatus(job.id)).toBe(status);
      }
    );

    it("cancelled, its words go at once, with no retention run, and its run is closed", async () => {
      const { jobs, job, pgliteDatabase } = await aReminderDueNow();
      await jobs.updateScheduledAgentJob(owner, conversation, job.id, {
        status: "deleted",
      });
      const [row] = await pgliteDatabase
        .select()
        .from(schema.scheduledAgentJobs);
      expect(row?.prompt).toBe("");
      const [run] = await pgliteDatabase
        .select()
        .from(schema.scheduledAgentRuns);
      expect(run?.status).toBe("completed");
    });

    it("sent, its words go at once, with no retention run", async () => {
      const { jobs, pgliteDatabase, dueAt } = await aReminderDueNow();
      const [claim] = await jobs.claimReadyScheduledAgentRuns({
        leaseForMs: 1000,
        limit: 5,
        now: dueAt,
      });
      if (!claim?.run.leaseToken) throw new Error("Nothing was claimed.");
      await jobs.completeScheduledAgentRun(
        claim.run.id,
        claim.run.leaseToken,
        { kind: "nothing_to_report", reason: "The reminder went out." },
        dueAt
      );
      const [row] = await pgliteDatabase
        .select()
        .from(schema.scheduledAgentJobs);
      expect(row?.prompt).toBe("");
    });

    it("with a report owed, its words stay until the report is settled, then go at once", async () => {
      const { jobs, pgliteDatabase, dueAt } = await aReminderDueNow();
      const [claim] = await jobs.claimReadyScheduledAgentRuns({
        leaseForMs: 1000,
        limit: 5,
        now: dueAt,
      });
      if (!claim?.run.leaseToken) throw new Error("Nothing was claimed.");
      await jobs.completeScheduledAgentRun(
        claim.run.id,
        claim.run.leaseToken,
        { kind: "result", summary: "It went.", urgency: "normal" },
        dueAt
      );
      const words = async () => {
        const [row] = await pgliteDatabase
          .select()
          .from(schema.scheduledAgentJobs);
        return row?.prompt;
      };
      expect(await words()).toBe("Tell them the words.");
      const report = await jobs.claimScheduledReport(claim.run.id, dueAt);
      if (!report?.run.reportLeaseToken) throw new Error("No report to claim.");
      expect(
        await jobs.finalizeScheduledReport(
          claim.run.id,
          report.run.reportLeaseToken,
          "delivered"
        )
      ).toBe(true);
      expect(await words()).toBe("");
    });

    it("cancelled under a legal hold on everything, its words stay", async () => {
      const { jobs, job, pgliteDatabase, client } = await aReminderDueNow();
      await client.exec(
        `INSERT INTO "audit_legal_holds" ("reason_code") VALUES ('counsel');`
      );
      await jobs.updateScheduledAgentJob(owner, conversation, job.id, {
        status: "deleted",
      });
      const [row] = await pgliteDatabase
        .select()
        .from(schema.scheduledAgentJobs);
      expect(row?.prompt).toBe("Tell them the words.");
    });
  });
});

async function applyMigration(database: PGlite, filename: string) {
  const source = await readFile(
    new URL(`../migrations/${filename}`, import.meta.url),
    "utf8"
  );
  for (const statement of source.split("--> statement-breakpoint")) {
    if (statement.trim()) await database.exec(statement);
  }
}

const row = (channel: string, status: string) => `
  INSERT INTO "scheduled_agent_jobs"
    ("workspace_id", "created_by_user_id", "prompt", "conversation_channel",
     "conversation_id", "timing", "status")
  VALUES ('w', 'u', 'p', '${channel}', 'c', '{}', '${status}')`;

describe("the retired channel's schedules", () => {
  it("stop, because they have nowhere to report, and nothing can name it again", async () => {
    const client = new PGlite();
    databases.push(client);
    for (const migration of [
      "0000_fluffy_the_spike.sql",
      "0001_better-auth.sql",
      "0002_heavy_celestials.sql",
      "0003_unusual_fabian_cortez.sql",
      "0004_kind_manta.sql",
      "0005_brave_kang.sql",
      "0006_illegal_tattoo.sql",
      "0007_known_fenris.sql",
      "0008_black_sandman.sql",
      "0009_cold_power_man.sql",
      "0010_rapid_cerise.sql",
      "0011_faulty_unicorn.sql",
      "0012_harsh_domino.sql",
    ]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Migrations run in order.
      await applyMigration(client, migration);
    }
    // Only this table matters here, so what it refers to does not have to exist.
    await client.exec("SET session_replication_role = replica;");
    await client.exec(row("linq", "active"));
    await client.exec(row("linq", "deleted"));
    await client.exec(row("eve", "active"));

    await applyMigration(client, "0019_schedule_channels.sql");

    const { rows } = await client.query(
      'SELECT "conversation_channel", "status" FROM "scheduled_agent_jobs" ORDER BY "created_at", "status"'
    );
    expect(rows).toEqual(
      expect.arrayContaining([
        { conversation_channel: "imessage", status: "paused" },
        { conversation_channel: "imessage", status: "deleted" },
        { conversation_channel: "eve", status: "active" },
      ])
    );
    await expect(client.exec(row("linq", "active"))).rejects.toThrow(
      /conversation_channel_check/u
    );
  });
});
