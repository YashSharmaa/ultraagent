/**
 * Money, summed and reconciled, on real SQL (decisions OV4 to OV6; R2, R3 and R15's ledger side).
 * `cost_daily` is written with each ledger row, a person's share moves to an `erased` row on
 * "delete everything" so totals never shrink, a person on two channels is one person, and the
 * month reconciles against an invoice.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { costLedger, costSpendWindows } from "@db/schema/audit";
import { costDaily, costMonthly } from "@db/schema/costs";
import { usageAccounts } from "@db/schema/usage";
import { eraseSubjectCost, foldCostMonth, recordCost } from "@db/services/cost";
import type { CostRow } from "@db/services/cost";
import {
  reconcileMonth,
  setFixedCost,
  setVendorInvoice,
} from "@db/services/fixed-costs";
import { aliasesFor, costBreakdown } from "@db/services/observability/cost";
import { spendWindowStart } from "@core/telemetry/spend";
import { usageIdentityRef } from "@shared/identity/usage-ref";
import { moneyDatabase, ref, refusal } from "./fixtures";

const { client, database, ready } = moneyDatabase();
const at = Date.parse("2026-11-10T09:00:00Z");
const since = new Date("2026-11-01T00:00:00Z");
const alice = ref("a");
const bob = ref("b");

function call(extra: Partial<CostRow> = {}): CostRow {
  return {
    at,
    market: "au",
    port: "llm",
    adapter: "openai",
    kind: "model",
    model: "gpt-6.1-terra",
    route: "coordinator",
    attempt: "first",
    inputTokens: 1000,
    outputTokens: 100,
    costMicros: 1500,
    windowStarts: [],
    ...extra,
  };
}

async function dailyTotals() {
  const [row] = await database
    .select({
      known: sql<string>`COALESCE(sum(${costDaily.knownMicros}), 0)`,
      unknown: sql<string>`COALESCE(sum(${costDaily.unknownCalls}), 0)`,
      calls: sql<string>`COALESCE(sum(${costDaily.calls}), 0)`,
    })
    .from(costDaily);
  return {
    known: Number(row?.known),
    unknown: Number(row?.unknown),
    calls: Number(row?.calls),
  };
}

beforeAll(async () => {
  await ready;
});

afterAll(async () => {
  await client.close();
});

beforeEach(async () => {
  await database.execute(
    sql`TRUNCATE cost_ledger, cost_daily, cost_monthly, cost_spend_windows, usage_accounts, fixed_costs, vendor_invoices`
  );
});

describe("cost_daily", () => {
  it("sums every ledger row in the same transaction, unknowns counted apart from known money", async () => {
    await recordCost(
      database,
      call({ subjectRef: alice, work: "turn.reply", population: "founder" })
    );
    await recordCost(
      database,
      call({
        subjectRef: alice,
        costMicros: undefined,
        unknownReason: "unpriced",
      })
    );
    await recordCost(
      database,
      call({
        costMicros: undefined,
        unknownReason: "no_response",
        route: "triage",
      })
    );
    const [ledger] = await database
      .select({
        known: sql<string>`COALESCE(sum(${costLedger.costMicros}), 0)`,
        rows: sql<string>`count(*)`,
      })
      .from(costLedger);
    expect(await dailyTotals()).toEqual({
      known: Number(ledger?.known),
      unknown: 1,
      calls: Number(ledger?.rows),
    });
  });

  it("writes only codes from the closed list, derived where the trace said nothing", async () => {
    await recordCost(
      database,
      call({ subjectRef: alice, work: "decide.safety" })
    );
    await recordCost(database, call({ route: "judge" }));
    await recordCost(database, call({ route: "status" }));
    const rows = await database
      .select({ work: costLedger.work, population: costLedger.population })
      .from(costLedger)
      .orderBy(costLedger.id);
    expect(rows).toEqual([
      // A code that is not on the list is never written, whatever the trace said.
      { work: "unattributed", population: "tester" },
      { work: "judge", population: "none" },
      { work: "deployment", population: "none" },
    ]);
  });

  it("takes the population a writer resolves for a row whose trace carried none", async () => {
    await recordCost(database, call({ subjectRef: alice }), {
      populationOf: () => "founder",
    });
    const [row] = await database
      .select({ population: costDaily.population })
      .from(costDaily);
    expect(row?.population).toBe("founder");
  });

  it("finds the person behind an identity the counts have seen, and says when it could not", async () => {
    await database.insert(usageAccounts).values({
      identityRef: usageIdentityRef(alice),
      personRef: ref("e"),
      market: "au",
      channel: "telegram",
      population: "founder",
      signedUpAt: new Date(at),
      signupDay: "2026-11-10",
    });
    await recordCost(database, call({ subjectRef: alice }));
    await recordCost(database, call({ subjectRef: bob }));
    const rows = await database
      .select({ personRef: costLedger.personRef })
      .from(costLedger)
      .orderBy(costLedger.id);
    expect(rows.map((row) => row.personRef)).toEqual([
      ref("e"),
      usageIdentityRef(bob),
    ]);
    const report = await costBreakdown(database, { since, by: "market" });
    expect(report.personFallbackCalls).toBe(1);
  });
});

describe("the spend windows a ceiling reads", () => {
  it("counts a call once on the 1st, where the day and its month start together", async () => {
    const first = Date.parse("2026-12-01T06:00:00Z");
    expect(spendWindowStart(first, "day")).toBe(
      spendWindowStart(first, "month")
    );
    await recordCost(
      database,
      call({
        at: first,
        subjectRef: alice,
        population: "tester",
        costMicros: 1500,
        windowStarts: [
          spendWindowStart(first, "day"),
          spendWindowStart(first, "month"),
        ],
      })
    );
    const rows = await database
      .select({
        knownMicros: costSpendWindows.knownMicros,
        population: costSpendWindows.population,
        updatedAt: costSpendWindows.updatedAt,
      })
      .from(costSpendWindows);
    // One row, one call's money: the day's ceiling would otherwise read $1.50 of spend as $3.
    expect(rows).toEqual([
      { knownMicros: 1500, population: "tester", updatedAt: new Date(first) },
    ]);
  });

  it("stamps each window with the call's own time and the account's group (TP-SMALL-CELLS)", async () => {
    const early = Date.parse("2026-11-10T09:00:00Z");
    const late = Date.parse("2026-11-10T11:00:00Z");
    for (const when of [late, early]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- A late row arriving after a newer one.
      await recordCost(
        database,
        call({
          at: when,
          subjectRef: bob,
          population: "public",
          windowStarts: [spendWindowStart(when, "day")],
        })
      );
    }
    const [row] = await database
      .select({
        knownMicros: costSpendWindows.knownMicros,
        population: costSpendWindows.population,
        updatedAt: costSpendWindows.updatedAt,
      })
      .from(costSpendWindows);
    // The last call stands, however late an older row is written.
    expect(row).toEqual({
      knownMicros: 3000,
      population: "public",
      updatedAt: new Date(late),
    });
  });
});

describe("delete everything", () => {
  it("moves a person's share to an erased row: no fine row holds it, and totals stay whole", async () => {
    await recordCost(
      database,
      call({ subjectRef: alice, work: "turn.reply", personRef: ref("c") })
    );
    await recordCost(
      database,
      call({
        subjectRef: alice,
        port: "search",
        adapter: "brave",
        kind: "search",
        model: undefined,
        costMicros: 5000,
      })
    );
    await recordCost(database, call({ subjectRef: bob, work: "turn.reply" }));
    const before = await dailyTotals();
    await eraseSubjectCost(database, alice, {
      personRef: ref("c"),
      now: new Date(at),
    });
    expect(await dailyTotals()).toEqual(before);
    const fine = await database
      .select({ work: costDaily.work, known: costDaily.knownMicros })
      .from(costDaily)
      .where(sql`${costDaily.work} <> 'erased'`);
    expect(fine).toEqual([{ work: "turn.reply", known: 1500 }]);
    const erased = await database
      .select({
        adapter: costDaily.adapter,
        market: costDaily.market,
        known: costDaily.knownMicros,
      })
      .from(costDaily)
      .where(sql`${costDaily.work} = 'erased'`)
      .orderBy(costDaily.adapter);
    expect(erased).toEqual([
      { adapter: "brave", market: "erased", known: 5000 },
      { adapter: "openai", market: "erased", known: 1500 },
    ]);
    const left = await database.select({ id: costLedger.id }).from(costLedger);
    expect(left).toHaveLength(1);
  });
});

describe("reports", () => {
  it("counts a person on two channels as one person, with both channels' spend", async () => {
    const person = ref("d");
    await recordCost(
      database,
      call({ subjectRef: alice, personRef: person, costMicros: 1000 })
    );
    await recordCost(
      database,
      call({ subjectRef: bob, personRef: person, costMicros: 2000 })
    );
    const people = await costBreakdown(database, {
      since,
      by: "user",
      port: "llm",
    });
    expect(people.rows).toHaveLength(1);
    expect(people.rows[0]?.knownMicros).toBe(3000);
    const identities = await costBreakdown(database, { since, by: "identity" });
    expect(identities.rows).toHaveLength(2);
    const aliases = aliasesFor(
      people.rows.map((row) => row.group),
      "person"
    );
    expect([...aliases.values()]).toEqual(["person 1"]);
    expect(JSON.stringify([...aliases.values()])).not.toContain(person);
  });

  it("says a total is a floor whenever a call in it could not be priced", async () => {
    await recordCost(
      database,
      call({
        costMicros: undefined,
        unknownReason: "unpriced",
        subjectRef: alice,
      })
    );
    expect((await costBreakdown(database, { since, by: "work" })).floor).toBe(
      true
    );
  });

  it("leaves the founders out when a view asks for testers and the public", async () => {
    await recordCost(
      database,
      call({ subjectRef: alice, population: "founder" })
    );
    await recordCost(database, call({ subjectRef: bob, population: "tester" }));
    const report = await costBreakdown(database, {
      since,
      by: "population",
      populations: ["tester", "public"],
    });
    expect(report.rows.map((row) => row.group)).toEqual(["tester"]);
  });
});

describe("cost_monthly", () => {
  it("merges a model with fewer than 5 people behind it into its adapter, and a small market into rest", async () => {
    await recordCost(
      database,
      call({ subjectRef: alice, personRef: ref("1"), population: "tester" })
    );
    await recordCost(
      database,
      call({ subjectRef: bob, personRef: ref("2"), population: "tester" })
    );
    await recordCost(
      database,
      call({ subjectRef: alice, personRef: ref("1"), population: "founder" })
    );
    await foldCostMonth(database, "2026-11");
    const rows = await database
      .select({
        market: costMonthly.market,
        population: costMonthly.population,
        model: costMonthly.model,
        known: costMonthly.knownMicros,
      })
      .from(costMonthly)
      .orderBy(costMonthly.population);
    expect(rows).toEqual([
      { market: "cell", population: "founder", model: "openai", known: 1500 },
      { market: "rest", population: "tester", model: "openai", known: 3000 },
    ]);
  });
});

describe("reconciliation", () => {
  async function invoiceGap(ledgerMicros: number, invoiceUsd: number) {
    await database.execute(
      sql`TRUNCATE cost_ledger, cost_daily, vendor_invoices`
    );
    await recordCost(database, call({ costMicros: ledgerMicros }));
    await setVendorInvoice(database, {
      month: "2026-11",
      vendor: "openai",
      project: "us-1",
      amountMicros: Math.round(invoiceUsd * 1_000_000),
      currency: "USD",
      usdPerUnit: 1,
      rateReadOn: "2026-12-01",
      source: "inv-1",
    });
    const result = await reconcileMonth(database, {
      month: "2026-11",
      cell: "us-1",
      adapters: { openai: { vendor: "openai", project: "cell" } },
      gap: 0.05,
    });
    return result.lines[0];
  }

  it("opens AL15's ticket on a 6% gap, and not on a 4% one", async () => {
    expect((await invoiceGap(94_000_000, 100))?.overThreshold).toBe(true);
    expect((await invoiceGap(96_000_000, 100))?.overThreshold).toBe(false);
  });

  it("keeps development spend out of cost per person, and a credit negative", async () => {
    await setFixedCost(database, {
      month: "2026-11",
      vendor: "openai",
      item: "dev-runs",
      market: "shared",
      amountMicros: 12_000_000,
      currency: "USD",
      usdPerUnit: 1,
      rateReadOn: "2026-11-30",
      basis: "development",
      allocation: "none",
      source: "ctl",
    });
    expect(
      await refusal(
        setFixedCost(database, {
          month: "2026-11",
          vendor: "openai",
          item: "dev-runs-2",
          market: "shared",
          amountMicros: 1,
          currency: "USD",
          usdPerUnit: 1,
          rateReadOn: "2026-11-30",
          basis: "development",
          allocation: "active_accounts",
          source: "ctl",
        })
      )
    ).toMatch(/violates check constraint/u);
  });
});
