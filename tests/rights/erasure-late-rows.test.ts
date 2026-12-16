/**
 * An erasure's second pass (D13), on real SQL: a cost or usage row a replica held in its buffer
 * lands after the deletion, and the pass takes it. It runs however long the scheduler was down
 * (finding 131), and it takes a row on any chat of theirs and one keyed by the person alone
 * (finding 132). However late it runs, it takes what a pass on time would have taken, the rows
 * from the deletion's own seventy minutes, and never what the person did after them (A2S2).
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { spendWindowStart } from "@core/telemetry/spend";
import { recordCost } from "@db/services/cost";
import { eraseLateRows, noteLateRowSubjects } from "@db/services/erasure";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import { costBreakdown } from "@db/services/observability/cost";
import { usageIdentityRef, usagePersonRef } from "@shared/identity/usage-ref";
import { countRows, freshDatabase } from "./fixtures";

const context = freshDatabase();
const { client, database } = context;
const hourMs = 3_600_000;
const dayMs = 24 * hourMs;
const utcDay = (at: number) => new Date(at).toISOString().slice(0, 10);

/** A closed erase request, closed this long ago or at this instant, with the hashes it took. */
async function closedErasure(input: {
  readonly closedAgoMs: number;
  readonly subject: string;
  readonly lateRowsAt?: Date;
  readonly closedAt?: Date;
}) {
  const id = randomUUID();
  const closedAt = input.closedAt ?? new Date(Date.now() - input.closedAgoMs);
  await client.query(
    `INSERT INTO rights_requests (id, kind, status, subject_hash, channel, market, opened_at, due_words, target_at, closed_at, keep_until, late_rows_at)
     VALUES ($1, 'erase', 'closed', $2, 'telegram', 'us', $3, 'soon', $3, $3, now() + interval '1 year', $4)`,
    [id, input.subject, closedAt, input.lateRowsAt ?? null]
  );
  return id;
}

/**
 * A cost row. `at` is when its work happened, which is what the row carries however late a
 * replica's buffer lands it (`recordCost` writes the event's own time).
 */
async function lateCostRow(input: {
  readonly subject?: string;
  readonly personRef?: string;
  readonly at?: Date;
}) {
  await client.query(
    `INSERT INTO cost_ledger (at, market, port, adapter, kind, subject_ref, person_ref, unknown_reason)
     VALUES ($3, 'us', 'llm', 'openai', 'llm', $1, $2, 'none')`,
    [
      input.subject ?? `someone-else-${randomUUID()}`,
      input.personRef ?? null,
      input.at ?? new Date(),
    ]
  );
}

async function spendWindow(subject: string, start: Date) {
  await client.query(
    `INSERT INTO cost_spend_windows (subject_ref, market, window_start, known_micros) VALUES ($1, 'us', $2, 5)`,
    [subject, start]
  );
}

async function usageDay(identityRef: string, personRef: string, day: string) {
  await client.query(
    `INSERT INTO usage_days (identity_ref, day, person_ref, market, channel, population) VALUES ($1, $2, $3, 'us', 'telegram', 'none')`,
    [identityRef, day, personRef]
  );
}

async function usageAccount(input: {
  readonly identityRef: string;
  readonly personRef: string;
  readonly signupDay: string;
  readonly lastActiveDay: string | null;
}) {
  await client.query(
    `INSERT INTO usage_accounts (identity_ref, person_ref, market, channel, population, signed_up_at, signup_day, last_active_day)
     VALUES ($1, $2, 'us', 'telegram', 'none', now(), $3, $4)`,
    [input.identityRef, input.personRef, input.signupDay, input.lastActiveDay]
  );
}

const costRows = () => countRows(client, `SELECT count(*) n FROM cost_ledger`);

beforeAll(async () => {
  await context.migrated();
});

beforeEach(async () => {
  await client.exec(
    `TRUNCATE rights_requests, cost_ledger, cost_spend_windows, cost_daily, conversation_messages, background_tasks, usage_days, usage_accounts CASCADE;`
  );
});

afterAll(async () => {
  await client.close();
});

describe("an erasure's second pass", () => {
  it("notes each pass it finishes, so the production doctor can tell it still runs (cold audit 29)", async () => {
    const at = new Date();
    await eraseLateRows(database, { now: at });
    expect(
      await countRows(
        client,
        `SELECT count(*) n FROM schedule_runs WHERE name = 'erasure-late-rows' AND last_run_at = '${at.toISOString()}'`
      ),
      "the second pass ran and left no heartbeat for the doctor"
    ).toBe(1);
  });

  it("still runs for a deletion closed three hours ago that no pass has seen (finding 131)", async () => {
    const subject = `asking-${randomUUID()}`;
    await closedErasure({ closedAgoMs: 3 * hourMs, subject });
    // The work was done before the deletion; its row landed after.
    await lateCostRow({ subject, at: new Date(Date.now() - 3 * hourMs) });
    await eraseLateRows(database, { now: new Date() });
    expect(await costRows(), "a late row outlived the deletion").toBe(0);
  });

  it("run days late, takes the rows from the deletion's own seventy minutes and leaves what the person did after them (A2S2)", async () => {
    const subject = `asking-${randomUUID()}`;
    const closed = Date.now() - 3 * dayMs;
    await closedErasure({ closedAgoMs: 3 * dayMs, subject });
    await lateCostRow({ subject, at: new Date(closed - 60_000) });
    await lateCostRow({ subject, at: new Date(closed + 30 * 60_000) });
    // They came back: two hours after the deletion, and again today.
    await lateCostRow({ subject, at: new Date(closed + 2 * hourMs) });
    await lateCostRow({ subject, at: new Date() });
    await spendWindow(subject, new Date(closed - hourMs));
    await spendWindow(subject, new Date(Date.now() - hourMs));
    await eraseLateRows(database, { now: new Date() });
    expect(
      await countRows(
        client,
        `SELECT count(*) n FROM cost_ledger WHERE at <= to_timestamp(${String((closed + 70 * 60_000) / 1000)})`
      ),
      "a row from the deletion's own seventy minutes outlived the pass"
    ).toBe(0);
    expect(
      await costRows(),
      "a pass that ran late took what the person did after the deletion"
    ).toBe(2);
    expect(
      await countRows(client, `SELECT count(*) n FROM cost_spend_windows`),
      "today's spend counter went with the old one, or the old one stayed"
    ).toBe(1);
  });

  it("run days late, takes the usage days of the deletion's time and an account not used since, and leaves the days and the account of someone who came back (A2S2)", async () => {
    const asking = `asking-${randomUUID()}`;
    const second = `second-${randomUUID()}`;
    const userId = `user-${randomUUID()}`;
    const closed = Date.now() - 5 * dayMs;
    const id = await closedErasure({ closedAgoMs: 5 * dayMs, subject: asking });
    await noteLateRowSubjects(database, {
      requestId: id,
      userId,
      subjectHashes: [asking, second],
    });
    const person = usagePersonRef(userId);
    const back = usageIdentityRef(asking);
    const gone = usageIdentityRef(second);
    // The chat they came back on: a late row for the deletion's day, then days of their own.
    await usageDay(back, person, utcDay(closed));
    await usageDay(back, person, utcDay(Date.now() - dayMs));
    await usageDay(back, person, utcDay(Date.now()));
    await usageAccount({
      identityRef: back,
      personRef: person,
      signupDay: utcDay(closed),
      lastActiveDay: utcDay(Date.now()),
    });
    // The chat they never used again: a replica's late rows made its account anew.
    await usageDay(gone, person, utcDay(closed));
    await usageAccount({
      identityRef: gone,
      personRef: person,
      signupDay: utcDay(closed),
      lastActiveDay: utcDay(closed),
    });
    await eraseLateRows(database, { now: new Date() });
    expect(
      await countRows(
        client,
        `SELECT count(*) n FROM usage_days WHERE day <= '${utcDay(closed)}'`
      ),
      "a usage day from the deletion's time outlived the pass"
    ).toBe(0);
    expect(
      await countRows(client, `SELECT count(*) n FROM usage_days`),
      "a pass that ran late took the days of someone who came back"
    ).toBe(2);
    expect(
      await countRows(
        client,
        `SELECT count(*) n FROM usage_accounts WHERE identity_ref = '${gone}'`
      ),
      "an account nobody used since the deletion outlived the pass"
    ).toBe(0);
    expect(
      await countRows(
        client,
        `SELECT count(*) n FROM usage_accounts WHERE identity_ref = '${back}'`
      ),
      "a pass that ran late took the account of someone who came back"
    ).toBe(1);
  });

  it("on time, takes everything of theirs there is, as it always did", async () => {
    const subject = `asking-${randomUUID()}`;
    const closed = Date.now() - 20 * 60_000;
    await closedErasure({ closedAgoMs: 20 * 60_000, subject });
    await lateCostRow({ subject, at: new Date(closed - 60_000) });
    await lateCostRow({ subject, at: new Date() });
    await spendWindow(subject, new Date(closed - hourMs));
    await usageDay(
      usageIdentityRef(subject),
      usagePersonRef("someone"),
      utcDay(Date.now())
    );
    await eraseLateRows(database, { now: new Date() });
    expect(await costRows()).toBe(0);
    expect(
      await countRows(client, `SELECT count(*) n FROM cost_spend_windows`)
    ).toBe(0);
    expect(await countRows(client, `SELECT count(*) n FROM usage_days`)).toBe(
      0
    );
  });

  it("does not pass again a deletion already passed after its seventy-minute mark", async () => {
    const subject = `asking-${randomUUID()}`;
    await closedErasure({
      closedAgoMs: 3 * hourMs,
      subject,
      lateRowsAt: new Date(Date.now() - hourMs),
    });
    await lateCostRow({ subject });
    await eraseLateRows(database, { now: new Date() });
    expect(await costRows()).toBe(1);
  });

  it("takes a late row on their second chat, and one keyed by the person alone (finding 132)", async () => {
    const asking = `asking-${randomUUID()}`;
    const second = `second-${randomUUID()}`;
    const userId = `user-${randomUUID()}`;
    const id = await closedErasure({
      closedAgoMs: 20 * 60_000,
      subject: asking,
    });
    await noteLateRowSubjects(database, {
      requestId: id,
      userId,
      subjectHashes: [asking, second],
    });
    await lateCostRow({ subject: second });
    await lateCostRow({ personRef: usagePersonRef(userId) });
    await eraseLateRows(database, { now: new Date() });
    expect(
      await costRows(),
      "a late row of theirs under another hash was left"
    ).toBe(0);
  });
});

/**
 * Someone who came back inside a deletion's seventy minutes (SXS4-3), on the 2026-11-26 acceptance
 * run's own times: the founder's account reset at 12:54 IST, the run from 13:19 to 14:02, and the
 * ledger read after it held 13 OpenAI calls, none on the reply route, which the second pass
 * explains: it took every row under their hash whose work was by 14:04. A turn a message of theirs
 * began after the deletion, or a job begun after it, is theirs since they came back; everything
 * else inside the reach goes as before.
 */
describe("an erasure's second pass, and someone who came back inside its seventy minutes", () => {
  const closed = new Date("2026-11-26T07:24:00.000Z");
  // The first pass after the seventy-minute mark, at 14:14 IST.
  const pass = new Date("2026-11-26T08:44:00.000Z");

  async function conversationOf(externalId: string) {
    const { identity } = await provisionChannelIdentity(database, {
      channel: "simulator",
      externalId,
      market: "us",
      method: "channel_sender",
      syntheticEmail: `${externalId}@messaging.invalid`,
    });
    const conversationId = await ensureConversation(database, {
      channel: "simulator",
      providerConversationId: `thread-${externalId}`,
      userId: identity.userId,
      market: "us",
    });
    return { conversationId, userId: identity.userId };
  }

  /** An inbound message that began a trace at this instant, with made-up words. */
  async function messageAt(
    conversationId: string,
    traceId: string,
    at: string
  ) {
    await client.query(
      `INSERT INTO conversation_messages (conversation_id, channel, direction, body, status, trace_id, created_at)
       VALUES ($1, 'simulator', 'in', 'made-up words', 'received', $2, $3)`,
      [conversationId, traceId, new Date(at)]
    );
  }

  /** A background job with a trace of its own, started at this instant, with made-up words. */
  async function jobAt(input: {
    readonly conversationId: string;
    readonly userId: string;
    readonly subject: string;
    readonly traceId: string;
    readonly at: string;
  }) {
    const id = randomUUID();
    await client.query(
      `INSERT INTO background_tasks (id, conversation_id, user_id, market, channel, subject_hash, root_id, kind, label, request, assignment, step_limit, deadline_at, budget_micros, trace_id, status, granted_tools, created_at)
       VALUES ($1, $2, $3, 'us', 'simulator', $4, $1, 'research', 'a job', 'a job', 'a job', 16, $5, 420000, $6, 'running', '[]', $5)`,
      [
        id,
        input.conversationId,
        input.userId,
        input.subject,
        new Date(input.at),
        input.traceId,
      ]
    );
  }

  /** A model call's row as the meter writes it, day row and spend windows with it. */
  async function callAt(input: {
    readonly subject: string;
    readonly at: string;
    readonly traceId?: string;
    readonly route: string;
    readonly model: string;
    readonly costMicros: number;
  }) {
    const at = Date.parse(input.at);
    await recordCost(database, {
      at,
      traceId: input.traceId,
      subjectRef: input.subject,
      market: "us",
      port: "llm",
      adapter: "openai",
      kind: "model",
      model: input.model,
      route: input.route,
      attempt: "first",
      inputTokens: 12_000,
      cachedTokens: 8400,
      outputTokens: 60,
      costMicros: input.costMicros,
      population: "founder",
      windowStarts: [
        spendWindowStart(at, "day"),
        spendWindowStart(at, "month"),
      ],
    });
  }

  it("keeps the cost of every turn they began after the deletion, the chat reply's among them, and takes the rest as before", async () => {
    const subject = `founder-${randomUUID()}`;
    await closedErasure({ closedAgoMs: 0, closedAt: closed, subject });
    const { conversationId, userId } = await conversationOf(
      `back-${randomUUID()}`
    );
    // 06, the deep research, sent at 13:26:20 IST, whose job has a trace of its own; 07, the
    // stressed message, at 13:28:14.
    await messageAt(conversationId, "trace-06", "2026-11-26T07:56:20.000Z");
    await jobAt({
      conversationId,
      userId,
      subject,
      traceId: "job-06",
      at: "2026-11-26T07:56:30.000Z",
    });
    await messageAt(conversationId, "trace-07", "2026-11-26T07:58:14.000Z");
    // A message and a job from before the deletion that something kept prove nothing.
    await messageAt(conversationId, "trace-before", "2026-11-26T07:20:00.000Z");
    await jobAt({
      conversationId,
      userId,
      subject,
      traceId: "job-before",
      at: "2026-11-26T07:10:00.000Z",
    });
    // 07's answer on the reply route ("reply after 10 s"), and a step of 06's job on its trace.
    await callAt({
      subject,
      at: "2026-11-26T07:58:24.000Z",
      traceId: "trace-07",
      route: "reply",
      model: "gpt-6.1-terra",
      costMicros: 4320,
    });
    await callAt({
      subject,
      at: "2026-11-26T07:59:50.000Z",
      traceId: "job-06",
      route: "deep",
      model: "gpt-6.2-sol",
      costMicros: 30_000,
    });
    // Theirs from before: the deletion's own turn still running as it closed, a row a replica
    // landed late, one with no trace, one whose message came before the deletion and a step of a
    // job that did.
    await callAt({
      subject,
      at: "2026-11-26T07:35:00.000Z",
      traceId: "job-before",
      route: "deep",
      model: "gpt-6.2-sol",
      costMicros: 5000,
    });
    await callAt({
      subject,
      at: "2026-11-26T07:24:30.000Z",
      traceId: "trace-delete",
      route: "reply",
      model: "gpt-6.1-terra",
      costMicros: 900,
    });
    await callAt({
      subject,
      at: "2026-11-26T07:23:00.000Z",
      traceId: "trace-old",
      route: "coordinator",
      model: "gpt-6.1-terra",
      costMicros: 800,
    });
    await callAt({
      subject,
      at: "2026-11-26T07:40:00.000Z",
      route: "memory",
      model: "gpt-6-luna",
      costMicros: 70,
    });
    await callAt({
      subject,
      at: "2026-11-26T07:30:00.000Z",
      traceId: "trace-before",
      route: "reply",
      model: "gpt-6.1-terra",
      costMicros: 600,
    });
    // Past the pass's reach (A2S2), which it never took.
    await callAt({
      subject,
      at: "2026-11-26T08:40:00.000Z",
      traceId: "trace-later",
      route: "triage",
      model: "gpt-6-luna",
      costMicros: 50,
    });

    await eraseLateRows(database, { now: pass });

    const { rows } = await client.query(
      `SELECT route, trace_id FROM cost_ledger ORDER BY at`
    );
    expect(
      rows,
      "a turn begun after the deletion lost its cost, or a row from before it stayed"
    ).toEqual([
      { route: "reply", trace_id: "trace-07" },
      { route: "deep", trace_id: "job-06" },
      { route: "triage", trace_id: "trace-later" },
    ]);
    // Their ceiling counts what they spent since they came back, day and month.
    const windows = await client.query(
      `SELECT window_start, known_micros, population FROM cost_spend_windows WHERE subject_ref = $1 ORDER BY window_start`,
      [subject]
    );
    expect(windows.rows).toEqual([
      {
        window_start: new Date("2026-11-01T00:00:00.000Z"),
        known_micros: 34_370,
        population: "founder",
      },
      {
        window_start: new Date("2026-11-26T00:00:00.000Z"),
        known_micros: 34_370,
        population: "founder",
      },
    ]);
    // The day's sums: what stays under its route, what went under `erased` (OV4).
    expect(
      await countRows(
        client,
        `SELECT coalesce(sum(calls), 0) n FROM cost_daily WHERE route = 'reply' AND population = 'founder'`
      ),
      "the reply route's call left the day's sums"
    ).toBe(1);
    expect(
      await countRows(
        client,
        `SELECT coalesce(sum(calls), 0) n FROM cost_daily WHERE work = 'erased'`
      )
    ).toBe(5);
    // And the view an acceptance run reads shows the reply route again.
    const byRoute = await costBreakdown(database, {
      since: new Date("2026-11-26T00:00:00.000Z"),
      by: "route",
      populations: ["founder", "tester", "public", "none"],
    });
    expect(
      Object.fromEntries(
        byRoute.rows.map(({ group, calls }) => [group, calls])
      ),
      "the run's reply route is missing from `ctl cost --by route`"
    ).toEqual({ deep: 1, reply: 1, triage: 1 });
  });
});
