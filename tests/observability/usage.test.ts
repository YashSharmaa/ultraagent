/**
 * Usage counts per person, on real SQL (decision OV8; R9's write side and R16's inputs): sessions
 * on a 30-minute gap, active days and minutes in the person's own day, activation and first
 * value, lifetime totals beside the day's, deny by default, a stop that freezes and an erasure
 * that takes everything. Counts, codes, days and durations only.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { createTelemetryHub } from "@compose/telemetry";
import { createUsageMeter } from "@compose/usage";
import { usageAccounts, usageDays } from "@db/schema/usage";
import {
  applyUsage,
  eraseUsage,
  freezeUsage,
  purgeUsageDays,
  usageOfPerson,
} from "@db/services/usage";
import { localDayOf } from "@core/telemetry/usage";
import type { UsageEvent } from "@core/telemetry/usage";
import { usageIdentityRef } from "@shared/identity/usage-ref";
import { moneyDatabase, ref, refusal } from "./fixtures";

const { client, database, ready } = moneyDatabase();
const start = Date.parse("2026-11-10T09:00:00Z");
const minute = 60_000;
const telegram = ref("1");
const imessage = ref("2");
const person = ref("9");

function meter(
  countsIn = (market: string) => Promise.resolve(market === "au")
) {
  return createUsageMeter({
    telemetry: createTelemetryHub({
      discard: true,
      now: Date.now,
      world: () => Promise.reject(new Error("no world in this test")),
      port: () => {
        throw new Error("no telemetry port in this test");
      },
    }),
    countsIn,
    write: async (rows) => {
      await applyUsage(database, rows);
    },
    onError: (cause) => {
      throw cause;
    },
  });
}

const inbound = (at: number, kind: "text" | "voice" = "text"): UsageEvent => ({
  type: "inbound",
  at,
  kind,
  day: localDayOf(at, "Australia/Sydney", "au"),
});

beforeAll(async () => {
  await ready;
});

afterAll(async () => {
  await client.close();
});

beforeEach(async () => {
  await database.execute(sql`TRUNCATE usage_accounts, usage_days`);
});

describe("the usage meter", () => {
  it("counts sessions on a 30-minute gap, active minutes and an engaged session", async () => {
    const counting = meter();
    const door = {
      subject: telegram,
      market: "au",
      personRef: person,
      channel: "telegram",
      population: "founder" as const,
    };
    counting.note({ ...door, event: inbound(start) });
    counting.note({ ...door, event: inbound(start + 20_000, "voice") });
    counting.note({
      ...door,
      event: {
        type: "turn",
        at: start + 25_000,
        failed: false,
        bubbles: 2,
        deliveredMs: 2400,
      },
    });
    counting.note({ ...door, event: inbound(start + 45 * minute) });
    await counting.flush();
    const [account] = await database.select().from(usageAccounts);
    expect(account).toMatchObject({
      personRef: person,
      population: "founder",
      sessions: 2,
      engagedSessions: 1,
      activeMinutes: 2,
      turns: 1,
      bubblesOut: 2,
      activeDays: 1,
      inboundByKind: { text: 2, voice: 1 },
    });
    // The first session lasted from its first message until our reply arrived.
    expect(account?.sessionMs).toBe(25_000);
    const [day] = await database.select().from(usageDays);
    expect(day?.sessions).toBe(2);
    expect(day?.deliveredCounts.reduce((a, b) => a + b, 0)).toBe(1);
  });

  it("activates an account on its first job done, and keeps how long that took", async () => {
    const counting = meter();
    const door = {
      subject: telegram,
      market: "au",
      personRef: person,
      channel: "telegram",
      population: "tester" as const,
    };
    counting.note({ ...door, event: inbound(start) });
    counting.note({
      subject: telegram,
      market: "au",
      event: {
        type: "tool",
        at: start + 5000,
        family: "lookup",
        outcome: "ok",
        value: true,
      },
    });
    counting.note({
      subject: telegram,
      market: "au",
      event: {
        type: "tool",
        at: start + 6000,
        family: "setup",
        outcome: "denied",
        value: false,
      },
    });
    counting.note({
      subject: telegram,
      market: "au",
      event: {
        type: "task",
        at: start + 9000,
        kind: "research",
        phase: "done",
        wallMs: 60_000,
      },
    });
    await counting.flush();
    const [account] = await database.select().from(usageAccounts);
    expect(account).toMatchObject({
      firstValueKind: "lookup",
      firstValueMs: 5000,
      valueEvents: 2,
      valueByFamily: { lookup: 1, tasks: 1 },
      toolCallsByFamily: {
        lookup: { ok: 1, failed: 0, denied: 0 },
        setup: { ok: 0, failed: 0, denied: 1 },
      },
      tasksByKind: { research: { started: 0, done: 1 } },
      agentMs: 60_000,
    });
  });

  it("writes nothing where usage counts are off, and nothing before someone's first message", async () => {
    const counting = meter();
    counting.note({
      subject: telegram,
      market: "in",
      personRef: person,
      channel: "telegram",
      event: inbound(start),
    });
    counting.note({
      subject: imessage,
      market: "au",
      event: { type: "turn", at: start, failed: false, bubbles: 1 },
    });
    await counting.flush();
    expect(await database.select().from(usageAccounts)).toEqual([]);
  });

  it("counts a linked person once across both channels, and keeps lifetime totals past the days", async () => {
    const counting = meter();
    counting.note({
      subject: telegram,
      market: "au",
      personRef: person,
      channel: "telegram",
      event: inbound(start),
    });
    counting.note({
      subject: imessage,
      market: "au",
      personRef: person,
      channel: "imessage",
      event: inbound(start + minute),
    });
    await counting.flush();
    const people = await database
      .select({
        people: sql<string>`count(DISTINCT ${usageAccounts.personRef})`,
        accounts: sql<string>`count(*)`,
      })
      .from(usageAccounts);
    expect(
      people.map((row) => [Number(row.people), Number(row.accounts)])
    ).toEqual([[1, 2]]);
    await purgeUsageDays(database, { before: "2026-12-31" });
    expect(await database.select().from(usageDays)).toEqual([]);
    const [kept] = await database
      .select({ turns: usageAccounts.activeDays })
      .from(usageAccounts)
      .where(sql`${usageAccounts.identityRef} = ${usageIdentityRef(telegram)}`);
    expect(kept?.turns).toBe(1);
  });

  it("freezes on a stop, and takes every row on delete everything, by identity or by person", async () => {
    const counting = meter();
    counting.note({
      subject: telegram,
      market: "au",
      personRef: person,
      channel: "telegram",
      event: inbound(start),
    });
    counting.note({
      subject: imessage,
      market: "au",
      personRef: person,
      channel: "imessage",
      event: inbound(start),
    });
    await counting.flush();
    await freezeUsage(database, {
      identityRefs: [usageIdentityRef(telegram)],
      at: new Date(start),
    });
    counting.note({
      subject: telegram,
      market: "au",
      event: inbound(start + 2 * minute),
    });
    await counting.flush();
    const [frozen] = await database
      .select({ sessions: usageAccounts.sessions })
      .from(usageAccounts)
      .where(sql`${usageAccounts.identityRef} = ${usageIdentityRef(telegram)}`);
    expect(frozen?.sessions).toBe(1);
    const exported = await usageOfPerson(database, {
      identityRefs: [],
      personRef: person,
    });
    expect(exported.accounts).toHaveLength(2);
    expect(JSON.stringify(exported)).not.toMatch(/[a-f0-9]{32}/u);
    const gone = await eraseUsage(database, {
      identityRefs: [usageIdentityRef(telegram)],
      personRef: person,
    });
    expect(gone).toBe(4);
    expect(await database.select().from(usageAccounts)).toEqual([]);
    // The second pass finds nothing left, and fails on nothing.
    expect(
      await eraseUsage(database, {
        identityRefs: [usageIdentityRef(telegram)],
        personRef: person,
      })
    ).toBe(0);
  });

  it("refuses a word where a code belongs, at the database itself", async () => {
    expect(
      await refusal(
        database.insert(usageAccounts).values({
          identityRef: ref("a"),
          personRef: ref("b"),
          market: "au",
          channel: "telegram",
          population: "tester",
          signedUpAt: new Date(start),
          signupDay: "2026-11-10",
          inboundByKind: { "a sentence they wrote": 1 },
        })
      )
    ).toMatch(/violates check constraint/u);
    expect(
      await refusal(
        database.insert(usageAccounts).values({
          identityRef: ref("a"),
          personRef: ref("b"),
          market: "au",
          channel: "telegram",
          population: "tester",
          signedUpAt: new Date(start),
          signupDay: "2026-11-10",
          subnational: "Lord Howe Island",
        })
      )
    ).toMatch(/violates check constraint/u);
  });

  it("takes a region only as an ISO 3166-2 code or unknown, and India only at country level (R14)", async () => {
    let made = 0;
    const accountIn = (subnational: string, market: string) => {
      made += 1;
      return database.insert(usageAccounts).values({
        identityRef: ref(`c${made.toString(16)}`),
        personRef: ref("d"),
        market,
        channel: "telegram",
        population: "tester",
        signedUpAt: new Date(start),
        signupDay: "2026-11-10",
        subnational,
      });
    };
    for (const [subnational, market] of [
      ["US-CA", "us"],
      ["AU-NSW", "au"],
      ["unknown", "in"],
    ] as const) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One insert at a time.
      expect(await refusal(accountIn(subnational, market))).toBe("");
    }
    // A city, a zone, a postcode, a code in no ISO shape, and anything below India itself.
    for (const [subnational, market] of [
      ["Sydney", "au"],
      ["Australia/Lord_Howe", "au"],
      ["2000", "au"],
      ["au-nsw", "au"],
      ["IN-MH", "in"],
      ["US-CA", "in"],
    ] as const) {
      expect(
        // oxlint-disable-next-line eslint/no-await-in-loop -- One insert at a time.
        await refusal(accountIn(subnational, market)),
        `${market} ${subnational}`
      ).toMatch(/violates check constraint/u);
    }
  });
});
