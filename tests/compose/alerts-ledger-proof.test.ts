/**
 * AL9 on what the ledger's own tables say of its proof (decisions OPH3, OPH4), on real SQL: a
 * verify that failed pages until one passes, counted by the errors it named, and checkpoints that
 * nothing outside this host holds page once they have gone a while without a copy, however fresh
 * the newest is. The founders' cell had both for a week and AL9 read neither: the checkpoint job
 * wrote an unanchored checkpoint's age as 0, which read as a checkpoint signed that minute.
 */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { alertRules } from "@config/settings";
import controlPlane from "@config/control-plane";
import { createAlertJobs } from "@compose/alerts";
import type { AlertJobsInput } from "@compose/alerts";
import {
  opsAlertEvents,
  opsAlertRuns,
  opsAlertStates,
} from "@db/schema/alerts";
import { telemetryPoints } from "@db/schema/audit";
import { alertQueries } from "@db/services/alerts";
import type { AnchorStanding } from "@db/services/audit/checkpoint";
import type { NewestVerify } from "@db/services/audit/verify";
import type { FoundersCounts } from "@db/services/founders";
import { writeMetricPoints } from "@db/services/telemetry";
import { applyTreeSchema } from "@tests/helpers/living-world";

const pglite = new PGlite();
const testDb = drizzle(pglite);
const start = Date.parse("2026-11-30T04:00:00Z");
const minuteMs = 60_000;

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

const sent: string[] = [];

function jobs(proof: AlertJobsInput["ledgerProof"]) {
  let now = start;
  const job = createAlertJobs({
    queries: {
      ...alertQueries(testDb),
      foundersCounts: () => Promise.resolve(quietCounts),
    },
    rules: alertRules,
    plane: () => Promise.resolve(controlPlane),
    budgets: {},
    onAccountFailure: () => undefined,
    mail: () =>
      Promise.resolve({
        port: {
          domain: () => "mail.example.com",
          send: (mail) => {
            sent.push(mail.text);
            return Promise.resolve({ id: `mail-${String(sent.length)}` });
          },
        },
      }),
    operatorAddresses: () => Promise.resolve(["founder@example.com"]),
    opsOrigin: () => undefined,
    productName: "Agent",
    now: () => now,
    log: () => undefined,
    ledgerProof: proof,
  });
  return {
    tick: (at: number) => {
      now = at;
      return job.tick();
    },
  };
}

/** The founders' cell on the morning of 30 Nov: 161 checkpoints with no copy outside since 23 Nov. */
const theHost: AnchorStanding = {
  newest: { seq: 523, at: new Date(start - 53 * minuteMs) },
  lastSent: {
    seq: 362,
    at: new Date("2026-11-23T11:37:00.048Z"),
    adapter: "local-file",
    sentAt: new Date("2026-11-23T11:37:00.100Z"),
    onServerOnly: false,
  },
  unsent: {
    fromSeq: 363,
    toSeq: 523,
    count: 161,
    since: new Date("2026-11-23T13:07:00.000Z"),
  },
};
const failedLastNight: NewestVerify = {
  at: new Date("2026-11-30T02:23:03.055Z"),
  failed: true,
  errors: ["checkpoint_broken_link", "anchor_unavailable"],
  more: false,
};

async function al9() {
  return (await testDb.select().from(opsAlertEvents))
    .filter((event) => event.rule === "AL9")
    .map((event) => `${event.scope}:${String(event.value)}`)
    .toSorted();
}

beforeAll(async () => {
  await applyTreeSchema(pglite, testDb);
});

afterAll(async () => {
  await pglite.close();
});

beforeEach(async () => {
  sent.length = 0;
  await testDb.delete(opsAlertEvents);
  await testDb.delete(opsAlertStates);
  await testDb.delete(opsAlertRuns);
  await testDb.delete(telemetryPoints);
});

describe("AL9 on the ledger's own proof", () => {
  it("pages a failed verify by its errors, and checkpoints nothing outside holds by how many", async () => {
    // What the hourly job wrote at :07 on the host: no copy outside, as an age and never as 0.
    await writeMetricPoints(testDb, [
      {
        name: "audit.checkpoint_age_seconds",
        value: (start - Date.parse("2026-11-23T13:07:00.000Z")) / 1000,
        labels: { outcome: "unanchored" },
        at: start - 53 * minuteMs,
      },
    ]);
    await jobs(() =>
      Promise.resolve({ anchors: theHost, lastVerify: failedLastNight })
    ).tick(start);
    expect(await al9()).toEqual([
      "metric:audit.unanchored:161",
      "metric:audit.verify_failed:2",
    ]);
    expect(sent.toSorted()).toEqual([
      "Operator alert AL9, audit ledger (page): 161 signed checkpoints of the audit ledger have no copy outside this host. Every row is still written and signed, but nothing outside this host can show it was not rewritten since. The console's overview says since when. More: pnpm ctl alerts.",
      "Operator alert AL9, audit ledger (page): the audit ledger's newest verify failed. The console's overview names every error, and pnpm ctl audit verify says where each one is. More: pnpm ctl alerts.",
    ]);
  });

  it("stays quiet on a verify that passed and a checkpoint sent a minute after it was signed", async () => {
    const signed = new Date(start - 2 * minuteMs);
    await jobs(() =>
      Promise.resolve({
        anchors: {
          newest: { seq: 9, at: signed },
          lastSent: {
            seq: 8,
            at: new Date(start - 62 * minuteMs),
            adapter: "s3-object-lock",
            sentAt: new Date(start - 62 * minuteMs),
            onServerOnly: false,
          },
          unsent: { fromSeq: 9, toSeq: 9, count: 1, since: signed },
        },
        lastVerify: {
          at: new Date(start - 90 * minuteMs),
          failed: false,
          errors: [],
          more: false,
        },
      })
    ).tick(start);
    expect(await al9()).toEqual([]);
  });

  it("reads an unanchored checkpoint's age as no checkpoint's, so it never pages as a late one", async () => {
    // Where nothing hands it the tables, it is the jobs' own numbers: the age the checkpoint job
    // wrote for copies not sent is not how old the newest checkpoint is.
    await writeMetricPoints(testDb, [
      {
        name: "audit.checkpoint_age_seconds",
        value: 7 * 24 * 60 * 60,
        labels: { outcome: "unanchored" },
        at: start - 53 * minuteMs,
      },
      {
        name: "audit.checkpoint_age_seconds",
        value: 16 * 60,
        labels: {},
        at: start - 97 * minuteMs,
      },
    ]);
    await jobs(undefined).tick(start);
    expect(await al9()).toEqual([]);
  });
});
