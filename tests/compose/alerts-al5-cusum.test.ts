/**
 * AL5's CUSUM through the alert job on real SQL (decision DOP3, `TP-AL5-ALIVE.2`): 29 days of a
 * vendor's billed tries and errors at rest, then three hours that either stay at rest or rise to
 * ten times the error share. The job reads each minute's errors out of tries over the chart's six
 * hours, the adapter's own history before them for the share at rest and the bootstrap's line, and
 * the judge pages on the chart. A rise of 2 errors in each ten minutes never reaches the share
 * arm's 5, so only the chart can find it. PGlite with the tree's schema; nothing here is anyone's.
 */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { alertRules } from "@config/settings";
import controlPlane from "@config/control-plane";
import type { AlertRule } from "@core/control-plane/alerts";
import {
  opsAlertEvents,
  opsAlertRuns,
  opsAlertStates,
} from "@db/schema/alerts";
import { costLedger, telemetryPoints } from "@db/schema/audit";
import { alertQueries } from "@db/services/alerts";
import type { FoundersCounts } from "@db/services/founders";
import { applyTreeSchema } from "@tests/helpers/living-world";
import { createAlertJobs } from "@compose/alerts";

const pglite = new PGlite();
const testDb = drizzle(pglite);
const now = Date.parse("2026-11-17T12:00:00Z");
const minute = 60_000;
const historyMinutes = 29 * 24 * 60;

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

/** The values `config/settings.ts` gives AL5's chart, until it has them. */
const requestedCusum = {
  p1Cap: 0.5,
  h: 9.5,
  windowMinutes: 360,
  blockMinutes: 60,
  replicates: 2000,
  windowFalseShare: 1 / 360,
} as const;

const fileRule = alertRules.find((rule) => rule.kind === "vendor_errors");
if (fileRule?.kind !== "vendor_errors")
  throw new Error("No AL5 in the settings.");
const al5: AlertRule = fileRule.cusum
  ? fileRule
  : { ...fileRule, cusum: requestedCusum };
const rules: readonly AlertRule[] = alertRules.map((rule) =>
  rule.id === "AL5" ? al5 : rule
);

function job() {
  return createAlertJobs({
    queries: {
      ...alertQueries(testDb),
      foundersCounts: () => Promise.resolve(quietCounts),
    },
    rules,
    plane: () => Promise.resolve(controlPlane),
    budgets: {},
    onAccountFailure: () => undefined,
    mail: () => Promise.resolve(undefined),
    operatorAddresses: () => Promise.resolve([]),
    productName: "Agent",
    now: () => now,
    log: () => undefined,
  });
}

/**
 * One billed try a minute for 29 days and the last `recentMinutes`, an error on every 50th minute
 * at rest (2%), and on every 5th in the recent part when it `rises` (20%: two in ten minutes).
 */
async function plant(input: { readonly rises: boolean }) {
  const recentMinutes = 3 * 60;
  const first = now - (historyMinutes + recentMinutes) * minute;
  const tries: (typeof costLedger.$inferInsert)[] = [];
  const errors: (typeof telemetryPoints.$inferInsert)[] = [];
  for (let index = 0; index < historyMinutes + recentMinutes; index += 1) {
    const at = new Date(first + index * minute + 30_000);
    tries.push({
      at,
      market: "us",
      port: "llm",
      adapter: "openai",
      kind: "model",
      costMicros: 10,
    });
    const recent = index >= historyMinutes;
    const every = recent && input.rises ? 5 : 50;
    if (index % every === 0) {
      errors.push({
        name: "vendor.errors",
        value: 1,
        labels: { adapter: "openai", error_tag: "status_500" },
        at,
      });
    }
  }
  for (let from = 0; from < tries.length; from += 5000) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- One batch at a time, so PGlite keeps up.
    await testDb.insert(costLedger).values(tries.slice(from, from + 5000));
  }
  await testDb.insert(telemetryPoints).values(errors);
}

async function al5Events() {
  return (await testDb.select().from(opsAlertEvents)).filter(
    (event) => event.rule === "AL5"
  );
}

beforeAll(async () => {
  await applyTreeSchema(pglite, testDb);
});

afterAll(async () => {
  await pglite.close();
});

beforeEach(async () => {
  await testDb.delete(opsAlertEvents);
  await testDb.delete(opsAlertStates);
  await testDb.delete(opsAlertRuns);
  await testDb.delete(telemetryPoints);
  await testDb.delete(costLedger);
});

describe("AL5's CUSUM through the job (DOP3)", () => {
  // 50,000 billed rows each, written and read by PGlite: sized to that work, not to a bar.
  it("pages on a rise the share arm cannot see", async () => {
    await plant({ rises: true });
    expect(await job().tick()).toEqual(
      expect.objectContaining({ evaluated: true })
    );
    expect((await al5Events()).map((event) => event.severity)).toEqual([
      "page",
    ]);
  }, 120_000);

  it("stays quiet at rest", async () => {
    await plant({ rises: false });
    expect(await job().tick()).toEqual(
      expect.objectContaining({ evaluated: true })
    );
    expect(await al5Events()).toEqual([]);
  }, 120_000);
});
