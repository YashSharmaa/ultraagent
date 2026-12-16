/**
 * The alert job on real SQL (PGlite with the tree's schema): what each minute reads, what it
 * keeps, and what it sends (requirement R13, as far as one process shows it). Everything is real
 * but the P0 rule's own counts, which read people's turns and jobs and are handed in here, the
 * mail port, which is a fake that keeps what it was given, and the founders' alert list.
 */
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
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
import { z } from "zod";
import { alertRules } from "@config/settings";
import controlPlane from "@config/control-plane";
import {
  opsAlertEvents,
  opsAlertRuns,
  opsAlertStates,
} from "@db/schema/alerts";
import { costLedger, telemetryPoints } from "@db/schema/audit";
import { complianceIncidents } from "@db/schema/compliance";
import { backgroundTasks } from "@db/schema/tasks";
import { alertQueries, pagesOwed } from "@db/services/alerts";
import type { FoundersCounts } from "@db/services/founders";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import { applyTreeSchema } from "@tests/helpers/living-world";
import { createAlertJobs } from "@compose/alerts";
import { createLedger } from "@compose/ledger";
import type { TelemetryHub } from "@compose/telemetry";

const pglite = new PGlite();
const testDb = drizzle(pglite);
const start = Date.parse("2026-11-10T12:00:00Z");
const trace = "d".repeat(32);

const quietCounts: FoundersCounts = {
  failedJobs: 0,
  failedTraces: [],
  brokenTurns: [],
  stopReasons: [],
  judgeRefused: 0,
  replyP90Ms: undefined,
  replies: 0,
  spentMicros: 0,
  accountsOverSpend: 0,
  spendAboveMicros: 500_000,
  unpricedCalls: 0,
  turns: 0,
  toolCalls: 0,
  topWork: [],
};

let counts = quietCounts;
const sent: {
  readonly to: readonly string[];
  readonly subject: string;
  readonly text: string;
}[] = [];
const accountFailures: (readonly [string, string])[] = [];

function jobs(
  options: { readonly mail?: boolean; readonly opsOrigin?: string } = {}
) {
  let now = start;
  const job = createAlertJobs({
    queries: {
      ...alertQueries(testDb),
      foundersCounts: () => Promise.resolve(counts),
    },
    rules: alertRules,
    plane: () => Promise.resolve(controlPlane),
    budgets: {},
    onAccountFailure: (adapter, market) => {
      accountFailures.push([adapter, market]);
    },
    mail: () =>
      Promise.resolve(
        options.mail === false
          ? undefined
          : {
              port: {
                domain: () => "mail.example.com",
                send: (mail) => {
                  sent.push({
                    to: mail.to,
                    subject: mail.subject,
                    text: mail.text,
                  });
                  return Promise.resolve({ id: `mail-${String(sent.length)}` });
                },
              },
            }
      ),
    operatorAddresses: () => Promise.resolve(["founder@example.com"]),
    opsOrigin: () => options.opsOrigin,
    productName: "Agent",
    now: () => now,
    log: () => undefined,
  });
  return {
    tick: (at: number) => {
      now = at;
      return job.tick();
    },
  };
}

async function events() {
  return testDb.select().from(opsAlertEvents);
}

beforeAll(async () => {
  await applyTreeSchema(pglite, testDb);
});

afterAll(async () => {
  await pglite.close();
});

beforeEach(async () => {
  counts = quietCounts;
  sent.length = 0;
  accountFailures.length = 0;
  await testDb.delete(opsAlertEvents);
  await testDb.delete(opsAlertStates);
  await testDb.delete(opsAlertRuns);
  await testDb.delete(telemetryPoints);
  await testDb.delete(costLedger);
  await testDb.delete(complianceIncidents);
  await testDb.delete(backgroundTasks);
});

/** What the ledger counted when its writer was down, as the telemetry hub would keep it. */
async function ledgerFailures(
  mode: "require" | "record",
  at = new Date(start - 30_000)
) {
  const seen: { name: string; labels: Record<string, string> }[] = [];
  const hub: TelemetryHub = {
    newTraceId: () => "0".repeat(32),
    newSpanId: () => "0".repeat(16),
    span: () => undefined,
    metric: (name, _value, labels = {}) => {
      seen.push({
        name,
        labels: Object.fromEntries(
          Object.entries(labels).flatMap(([key, value]) => {
            // Every label the ledger writes is a code.
            const code = z.string().safeParse(value);
            return code.success ? [[key, code.data]] : [];
          })
        ),
      });
    },
    flush: () => Promise.resolve(),
  };
  const ledger = createLedger({
    writer: { append: () => Promise.reject(new Error("ledger down")) },
    telemetry: hub,
    now: () => start,
    onError: () => undefined,
  });
  const event = {
    type: "operator.audit_read",
    actor: { kind: "operator" },
  } as const;
  // `require` stops the action; `record` lets it go ahead and says it could not keep the row.
  const outcome =
    mode === "require"
      ? await ledger.require(event).then(
          () => "written",
          () => "refused"
        )
      : await ledger
          .record(event)
          .then((kept) => (kept ? "written" : "unrecorded"));
  expect(outcome).toBe(mode === "require" ? "refused" : "unrecorded");
  await testDb.insert(telemetryPoints).values(
    seen.map((point) => ({
      name: point.name,
      value: 1,
      labels: point.labels,
      at,
    }))
  );
  return seen;
}

/** A finished job of someone's, as the founders' own count reads it, for AL18's denominator. */
async function finishedJobs(statuses: readonly ("done" | "failed")[]) {
  const { identity } = await provisionChannelIdentity(testDb, {
    channel: "simulator",
    externalId: "person-al18",
    market: "dev",
    method: "channel_sender",
    syntheticEmail: "person-al18@channel.invalid",
  });
  const conversationId = await ensureConversation(testDb, {
    channel: "simulator",
    providerConversationId: "thread-al18",
    userId: identity.userId,
    market: "dev",
  });
  await testDb.insert(backgroundTasks).values(
    statuses.map((status) => {
      const id = randomUUID();
      return {
        id,
        rootId: id,
        conversationId,
        userId: identity.userId,
        market: "dev",
        channel: "simulator",
        subjectHash: "h",
        kind: "research",
        status,
        label: "label",
        request: "request",
        assignment: "assignment",
        stepLimit: 20,
        deadlineAt: new Date(start + 60 * 60_000),
        budgetMicros: 1,
        traceId: "0".repeat(32),
        updatedAt: new Date(start - 2 * 60_000),
      };
    })
  );
}

/** How many audit gaps a run of points counted (KI4). */
function gaps(points: readonly { name: string }[]) {
  return points.filter((point) => point.name === "audit.gap_count").length;
}
describe("the alert job each minute", () => {
  it("pages AL18 once, mails the list once, in codes and numbers only", async () => {
    counts = { ...quietCounts, failedJobs: 3, failedTraces: [trace] };
    const job = jobs();
    expect(await job.tick(start)).toEqual(
      expect.objectContaining({ evaluated: true })
    );
    const owed = await pagesOwed(testDb, {
      since: new Date(start - 60_000),
      channel: "chat",
    });
    expect(owed.map((page) => page.rule)).toEqual(["AL18"]);
    expect(sent).toEqual([
      {
        to: ["founder@example.com"],
        subject: "Operator alert AL18",
        // Three is a count under ten, so the line says "some", with its traces, never how many.
        text: `Operator alert AL18, background jobs failing (page): some background jobs failed in 10 minutes, more than usually fail. Their work did not finish. Traces: ${trace}. More: pnpm ctl alerts.`,
      },
    ]);
    // A minute on, still failing: nothing new is said.
    await job.tick(start + 60_000);
    expect(sent).toHaveLength(1);
    expect(
      (await events()).filter((event) => event.rule === "AL18")
    ).toHaveLength(1);
  });

  it("evaluates each minute once between replicas", async () => {
    const one = jobs();
    const two = jobs();
    expect((await one.tick(start)).evaluated).toBe(true);
    expect((await two.tick(start + 10_000)).evaluated).toBe(false);
    expect((await two.tick(start + 60_000)).evaluated).toBe(true);
  });

  it("lets a vendor refusing the account page once: AL6 holds back the P0 rule's AL18", async () => {
    await testDb.insert(complianceIncidents).values({
      kind: "vendor_account",
      adapter: "openai",
      markets: ["us"],
      noticedAt: new Date(start - 30_000),
      summary: "openai refused this account.",
      openedBy: "system",
    });
    counts = { ...quietCounts, failedJobs: 4, failedTraces: [trace] };
    await jobs().tick(start);
    const all = await events();
    expect(
      all.map((event) => `${event.rule}:${String(event.inhibited)}`).toSorted()
    ).toEqual(["AL18:true", "AL6:false"]);
    // The incident already said it in chat; mail is the second path, and says it once.
    expect(sent.map((mail) => mail.subject)).toEqual(["Operator alert AL6"]);
  });

  it("takes a burst of `connector.unauthorized` from one adapter to the account's own incident", async () => {
    const at = new Date(start - 5 * 60_000);
    await testDb.insert(telemetryPoints).values(
      [1, 2, 3].map(() => ({
        name: "vendor.errors",
        value: 1,
        labels: {
          adapter: "google-gmail",
          error_tag: "connector.unauthorized",
        },
        at,
      }))
    );
    await jobs().tick(start);
    expect(accountFailures).toEqual([["google-gmail", "deployment"]]);
  });

  it("pages nobody for one person's expired connection", async () => {
    await testDb.insert(telemetryPoints).values({
      name: "vendor.errors",
      value: 1,
      labels: { adapter: "google-gmail", error_tag: "connector.unauthorized" },
      at: new Date(start - 60_000),
    });
    await jobs().tick(start);
    expect(accountFailures).toEqual([]);
    expect(await events()).toEqual([]);
  });

  it("opens AL16's ticket on a burst of 404s, and pages no one for it", async () => {
    const at = new Date(start - 2 * 60_000);
    await testDb.insert(telemetryPoints).values(
      Array.from({ length: 6 }, () => ({
        name: "vendor.refusals",
        value: 1,
        labels: { adapter: "openai", error_tag: "status_404" },
        at,
      }))
    );
    await testDb.insert(costLedger).values(
      Array.from({ length: 10 }, () => ({
        at,
        market: "us",
        port: "llm",
        adapter: "openai",
        kind: "model",
        costMicros: 10,
      }))
    );
    await jobs().tick(start);
    const all = await events();
    expect(all.map((event) => `${event.rule}:${event.severity}`)).toEqual([
      "AL16:ticket",
    ]);
    expect(sent).toEqual([]);
  });

  it("pages a counter that must stay at zero, and keeps each line free of any hash", async () => {
    await testDb.insert(telemetryPoints).values({
      name: "telemetry.content_canary",
      value: 12,
      labels: { type: "api" },
      at: new Date(start - 30_000),
    });
    await jobs().tick(start);
    expect(sent.map((mail) => mail.text)).toEqual([
      "Operator alert AL8, a count that must stay at zero (page): telemetry was handed something that is not a code, 12 times: a writer may be putting words in the counts. Nothing is lost, but no word may reach telemetry: find the writer. More: pnpm ctl alerts.",
    ]);
    for (const mail of sent) {
      expect(mail.text).not.toMatch(/[a-f0-9]{8}/u);
    }
  });

  // Round 7's cold check: nothing said when a mailbox's pushes stopped reaching us.
  it("pages when a safety read found mail no Gmail push announced, and says what to check", async () => {
    await testDb.insert(telemetryPoints).values({
      name: "mail_push.missed",
      value: 1,
      labels: { market: "us" },
      at: new Date(start - 30_000),
    });
    await jobs().tick(start);
    expect(sent.map((mail) => mail.text)).toEqual([
      "Operator alert AL8, a count that must stay at zero (page): a safety read found mail no Gmail push had announced, in some mailboxes: their pushes stopped reaching us, or Google dropped one. That mail waited for the safety read, and those mailboxes' watches read on their own until a ping comes. Check the push subscription, its OIDC and the route's tunnel. More: pnpm ctl alerts.",
    ]);
  });

  // OLK23: the founders' Outlook of 2026-11-27 went active and its first read could not be made,
  // and nothing told an operator. Each count is its own scope by app and market, and names nobody.
  it("pages an app connection that never finished, and an app's first read that failed, by app and market alone (OLK23)", async () => {
    await testDb.insert(telemetryPoints).values([
      {
        name: "apps.first_read_failed",
        value: 1,
        labels: { app: "outlook", market: "au", outcome: "refused" },
        at: new Date(start - 30_000),
      },
      {
        name: "apps.first_read_failed",
        value: 1,
        labels: { app: "outlook", market: "au", outcome: "not_connected" },
        at: new Date(start - 20_000),
      },
      {
        name: "apps.connect_unfinished",
        value: 1,
        labels: { app: "slack", market: "us" },
        at: new Date(start - 10_000),
      },
    ]);
    await jobs().tick(start);
    const fired = await testDb.select().from(opsAlertStates);
    expect(
      fired
        .filter((row) => row.rule === "AL8" && row.firing !== null)
        .map((row) => row.scope)
        .toSorted()
    ).toEqual([
      "metric:apps.connect_unfinished.slack.us",
      "metric:apps.first_read_failed.outlook.au",
    ]);
    expect(sent.map((mail) => mail.text).toSorted()).toEqual([
      "Operator alert AL8, a count that must stay at zero (page): outlook in the au market: some first reads after connecting failed as not connected or refused, so what we said on connecting is not what it can do. They were told it could not be read, and nothing was changed. Connect that app yourself in that market and ask for a read. More: pnpm ctl alerts.",
      "Operator alert AL8, a count that must stay at zero (page): slack in the us market: some connects never finished, the code never coming within its hold. Nothing of theirs was kept: the sweep deletes the held account. Connect that app yourself in that market to see where it stops. More: pnpm ctl alerts.",
    ]);
  });

  it("pages AL18 on the share of finished jobs, not the count alone (AA3)", async () => {
    // Three failures among thirty finished jobs is ordinary at one in ten: no page.
    await finishedJobs([
      ...Array.from({ length: 27 }, () => "done" as const),
      "failed",
      "failed",
      "failed",
    ]);
    counts = { ...quietCounts, failedJobs: 3, failedTraces: [trace] };
    await jobs().tick(start);
    expect((await events()).map((event) => event.rule)).toEqual([]);
  });

  it("pages AL18 when three failures are most of what finished, as the P0 rule always has", async () => {
    await finishedJobs(["done", "failed", "failed", "failed"]);
    counts = { ...quietCounts, failedJobs: 3, failedTraces: [trace] };
    await jobs().tick(start);
    expect(
      (await events()).map((event) => `${event.rule}:${event.severity}`)
    ).toEqual(["AL18:page"]);
  });

  it("tells a refused read from an unrecorded one, and says which (AL9, AA4)", async () => {
    const refused = await ledgerFailures("require");
    expect(
      refused.find((point) => point.name === "audit.write_failures")?.labels
    ).toMatchObject({ kind: "refused", type: "operator.audit_read" });
    await jobs().tick(start);
    expect(sent.map((mail) => mail.text)).toEqual([
      "Operator alert AL9, audit ledger (page): the audit ledger could not record some events that must have a record, so each action stopped there. Nothing was read or changed without a record. More: pnpm ctl alerts.",
    ]);
    sent.length = 0;
    const unrecorded = await ledgerFailures("record");
    expect(
      unrecorded.find((point) => point.name === "audit.write_failures")?.labels
    ).toMatchObject({ kind: "unrecorded" });
    await jobs().tick(start + 60_000);
    expect(sent.map((mail) => mail.text)).toEqual([
      "Operator alert AL9, audit ledger (page): some things happened in the last 26 hours whose record could not be written: an audit row, a cost row or a delivery row. Those records are missing, though what they record went ahead. More: pnpm ctl alerts.",
    ]);
    expect(
      (await events())
        .filter((event) => event.rule === "AL9")
        .map((event) => event.scope)
        .toSorted()
    ).toEqual(["metric:audit.refused", "metric:audit.unrecorded"]);
  });

  it("counts a gap only for a record that went missing, never for a refusal (KI4)", async () => {
    // The action stopped, so nothing happened without its row: a write failure, not a gap.
    const refused = await ledgerFailures("require");
    expect(gaps(refused)).toBe(0);
    expect(
      refused.filter((point) => point.name === "audit.write_failures")
    ).toHaveLength(1);
    // It went ahead with no row: that row is missing, and counted once.
    expect(gaps(await ledgerFailures("record"))).toBe(1);
  });

  it("lets a refused read page only while it is recent, and keeps an unrecorded one a day", async () => {
    // An hour old: a refusal is over, so nothing pages for it.
    await ledgerFailures("require", new Date(start - 60 * 60_000));
    await jobs().tick(start);
    expect(await events()).toEqual([]);
    // A gap twenty hours old still pages: someone has to look at it.
    await ledgerFailures("record", new Date(start - 20 * 60 * 60_000));
    await jobs().tick(start + 60_000);
    expect((await events()).map((event) => event.scope)).toEqual([
      "metric:audit.unrecorded",
    ]);
  });

  it("never reads a failure the ledger did not mark as a refusal: a recent one is unrecorded, an old one gone", async () => {
    // Before the ledger marked its failures (AA4), a write failure said only its type. An old one
    // pages nothing, so the founders' refused reads of 12 November do not read as a gap.
    await testDb.insert(telemetryPoints).values({
      name: "audit.write_failures",
      value: 1,
      labels: { type: "operator.audit_read", error_tag: "audit.key_missing" },
      at: new Date(start - 30 * 60_000),
    });
    await jobs().tick(start);
    expect(await events()).toEqual([]);
    // A recent unmarked one, or a cost row the stack could not write, is a gap.
    await testDb.insert(telemetryPoints).values([
      {
        name: "audit.write_failures",
        value: 1,
        labels: { type: "operator.audit_read", error_tag: "x" },
        at: new Date(start + 30_000),
      },
      {
        name: "audit.write_failures",
        value: 1,
        labels: { type: "cost" },
        at: new Date(start - 5 * 60 * 60_000),
      },
    ]);
    await jobs().tick(start + 60_000);
    const al9 = (await events()).filter((event) => event.rule === "AL9");
    expect(al9.map((event) => `${event.scope}:${String(event.value)}`)).toEqual(
      ["metric:audit.unrecorded:2"]
    );
  });

  it("links /ops in mail only where a phone can open it", async () => {
    counts = { ...quietCounts, failedJobs: 3, failedTraces: [] };
    await jobs({ opsOrigin: "https://agent.example" }).tick(start);
    expect(sent.map((mail) => mail.text)).toEqual([
      "Operator alert AL18, background jobs failing (page): some background jobs failed in 10 minutes, more than usually fail. Their work did not finish. Open https://agent.example/ops/dashboard#alerts.",
    ]);
  });

  it("sends no mail where no mail port may serve, and owes it until one can", async () => {
    counts = { ...quietCounts, failedJobs: 3, failedTraces: [] };
    await jobs({ mail: false }).tick(start);
    expect(sent).toEqual([]);
    const owed = await pagesOwed(testDb, {
      since: new Date(start - 60_000),
      channel: "mail",
    });
    expect(owed).toHaveLength(1);
    await testDb.execute(
      sql`UPDATE ops_alert_runs SET ran_at = to_timestamp(0)`
    );
    await jobs().tick(start + 60_000);
    expect(sent).toHaveLength(1);
  });
});

/** What the database said when it refused a row: drizzle keeps it as the cause. */
const refusedBy = z.object({ cause: z.object({ message: z.string() }) });

describe("the content screen's AL5 counts reads, not requests (W13)", () => {
  /** What the guard's adapter and the screen counted in the window, as the run of 2026-11-20 had it. */
  async function guardMinute(input: {
    readonly requestErrors: number;
    readonly reads: { readonly clean: number; readonly unscreened: number };
  }) {
    const at = new Date(start - 3 * 60_000);
    await testDb.insert(telemetryPoints).values([
      {
        name: "vendor.errors",
        value: input.requestErrors,
        // The guard the stacks list, which is OpenAI's since round l12 (LG1); the local one was
        // listed when the run of 2026-11-20 counted these.
        labels: { adapter: "openai-guard", error_tag: "TimeoutError" },
        at,
      },
      {
        name: "content_screen.checks",
        value: input.reads.clean,
        labels: { outcome: "clean", kind: "web_page" },
        at,
      },
      {
        name: "content_screen.checks",
        value: input.reads.unscreened,
        labels: { outcome: "unscreened", kind: "web_page" },
        at,
      },
    ]);
  }

  it("pages nobody for many timed-out guard requests when only a few reads went unchecked", async () => {
    await guardMinute({
      requestErrors: 84,
      reads: { clean: 13, unscreened: 2 },
    });
    await jobs().tick(start);
    expect((await events()).filter((event) => event.rule === "AL5")).toEqual(
      []
    );
    expect(sent).toEqual([]);
  });

  it("pages once for the reads that went unchecked, and says plainly that nothing failed", async () => {
    await guardMinute({
      requestErrors: 84,
      reads: { clean: 3, unscreened: 12 },
    });
    await jobs().tick(start);
    const al5 = (await events()).filter((event) => event.rule === "AL5");
    expect(al5.map((event) => `${event.scope}:${event.severity}`)).toEqual([
      "metric:content_screen:page",
    ]);
    expect(sent.map((mail) => mail.text)).toEqual([
      expect.stringContaining(
        "12 of the pages and mails we read in 10 minutes went unscreened: the content screen was down, too slow, or the text was too long for it. Nothing failed with them"
      ),
    ]);
    expect(sent[0]?.text).not.toContain("Those calls failed");
  });
});

describe("what a database row may hold", () => {
  it("refuses a scope that is not a code, and a trace list that is not trace ids", async () => {
    const scope = await testDb
      .insert(opsAlertStates)
      .values({
        rule: "AL3",
        scope: "market:somebody wrote this",
        evaluatedAt: new Date(start),
      })
      .then(
        () => undefined,
        (cause: unknown) => cause
      );
    expect(refusedBy.parse(scope).cause.message).toMatch(
      /ops_alert_states_scope_check/u
    );
    const traces = await testDb
      .insert(opsAlertEvents)
      .values({
        rule: "AL18",
        scope: "cell",
        kind: "fired",
        severity: "page",
        at: new Date(start),
        traces: ["not a trace id"],
      })
      .then(
        () => undefined,
        (cause: unknown) => cause
      );
    expect(refusedBy.parse(traces).cause.message).toMatch(
      /ops_alert_events_traces_check/u
    );
  });
});

vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });
