/**
 * The record of purchases and limits, and rotating the vault's key, on real SQL. Made-up stores,
 * items, people and keys.
 */
import { createCipheriv, randomBytes } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { user } from "@db/schema/auth";
import type { LedgerEntry } from "@core/pay-mandates/types";
import { payLedger } from "@db/schema/pay-mandates";
import { purchases, spendLimits } from "@db/schema/purchases";
import { encryptedSecrets } from "@db/schema/vault";
import { workspaces } from "@db/schema/workspaces";
import {
  erasePurchasesOf,
  purchasesForExport,
  readSpendLimits,
  recordPurchase,
  saveSpendLimits,
  spentSince,
  travelBooked,
  updatePurchase,
} from "@db/services/purchases";
import { resealVaultSecrets } from "@db/services/vault";

/** A payment under a mandate as the pay ledger keeps it. Made up. */
function ledgerRow(
  key: string,
  state: LedgerEntry["state"],
  amountMinor: number,
  more: Partial<LedgerEntry> = {}
) {
  const at = new Date().toISOString();
  const body: LedgerEntry = {
    idempotencyKey: key,
    personRef: "buyer",
    requestId: key,
    provider: "stripe",
    payee: { id: "https://bistro.example", name: "Sample Bistro" },
    amount: { amountMinor, currency: "USD" },
    purpose: "Deposit",
    state,
    refundedMinor: 0,
    createdAt: at,
    updatedAt: at,
    ...more,
  };
  return {
    idempotencyKey: key,
    userId: "buyer",
    state,
    refundOf: body.refundOf ?? null,
    body,
  };
}

const client = new PGlite();
const database = drizzle(client);

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
});

beforeEach(async () => {
  await database.delete(payLedger);
  await database.delete(purchases);
  await database.delete(spendLimits);
  await database.delete(encryptedSecrets);
  await database.delete(user);
  await database
    .insert(user)
    .values({ id: "buyer", name: "n", email: "buyer@channel.invalid" });
});

afterAll(async () => {
  await client.close();
});

const row = (approvalHash: string, amountMinor = 2400) => ({
  id: crypto.randomUUID(),
  userId: "buyer",
  market: "us",
  kind: "purchase" as const,
  rail: "link",
  mode: "link_token",
  merchantOrigin: "https://store.example",
  merchantName: "Sample Store",
  items: [{ name: "Sample mug", quantity: 2, unitMinor: 1200 }],
  amountMinor,
  currency: "USD",
  approvalHash,
  status: "approved" as const,
});

describe("an order confirmation's terms", () => {
  it("are kept on the row and come out in an export as they were agreed", async () => {
    await recordPurchase(database, {
      ...row("h1"),
      fees: [
        { label: "resort fee", amount: { amountMinor: 4500, currency: "USD" } },
      ],
      refundTerms: "Free cancellation until 1 December.",
      cancelBy: new Date("2026-12-01T23:59:00Z"),
      merchantContact: "https://store.example/help",
    });
    const exported = await purchasesForExport(database, "buyer");
    expect(exported.purchases[0]).toMatchObject({
      fees: [
        { label: "resort fee", amount: { amountMinor: 4500, currency: "USD" } },
      ],
      refundTerms: "Free cancellation until 1 December.",
      cancelBy: "2026-12-01T23:59:00.000Z",
      merchantContact: "https://store.example/help",
    });
  });

  it("is an empty fee list and no terms on a row that never had them", async () => {
    const made = await recordPurchase(database, row("h1"));
    expect(made.fees).toEqual([]);
    expect(made.refundTerms).toBeNull();
  });
});

describe("a purchase record", () => {
  it("is one row per yes, so a retry finds the first", async () => {
    const first = await recordPurchase(database, row("h1"));
    const again = await recordPurchase(database, row("h1"));
    expect(again.id).toBe(first.id);
    expect(await database.select().from(purchases)).toHaveLength(1);
  });

  it("keeps one person's yes apart from another's, even for the same hash", async () => {
    await database
      .insert(user)
      .values({ id: "other", name: "n", email: "other@channel.invalid" });
    const first = await recordPurchase(database, row("h1"));
    const theirs = await recordPurchase(database, {
      ...row("h1"),
      userId: "other",
    });
    expect(theirs.id).not.toBe(first.id);
    expect(theirs.userId).toBe("other");
    expect(await database.select().from(purchases)).toHaveLength(2);
  });

  it("counts what was agreed against a limit, and not what failed or was refused", async () => {
    const paid = await recordPurchase(database, row("h1", 2400));
    await updatePurchase(database, "buyer", paid.id, { status: "paid" });
    const failed = await recordPurchase(database, row("h2", 9000));
    await updatePurchase(database, "buyer", failed.id, { status: "failed" });
    await recordPurchase(database, row("h3", 100));
    expect(await spentSince(database, "buyer", "USD", new Date(0))).toBe(2500);
    expect(await spentSince(database, "buyer", "EUR", new Date(0))).toBe(0);
  });

  // Finding 37 (cold audit, 2026-11-18): a payment under a mandate is kept on the pay ledger,
  // which a limit never read, so a $50 daily limit let a second $50 through the same day.
  it("counts a payment under a mandate, less what was refunded, and never one that failed", async () => {
    await database
      .insert(payLedger)
      .values([
        ledgerRow("p1", "succeeded", 5000, { refundedMinor: 1000 }),
        ledgerRow("p2", "scheduled", 2000),
        ledgerRow("p3", "failed", 9000),
        ledgerRow("r1", "succeeded", 1000, { refundOf: "p1" }),
      ]);
    await recordPurchase(database, row("h1", 100));
    expect(await spentSince(database, "buyer", "USD", new Date(0))).toBe(
      100 + 4000 + 2000
    );
    expect(await spentSince(database, "buyer", "INR", new Date(0))).toBe(0);
  });

  it("counts a purchase whose rail is still starting, and a return not yet refunded", async () => {
    const starting = await recordPurchase(database, row("h1", 2400));
    await updatePurchase(database, "buyer", starting.id, {
      status: "starting",
    });
    const returning = await recordPurchase(database, row("h2", 600));
    await updatePurchase(database, "buyer", returning.id, {
      status: "return_requested",
    });
    for (const [hash, status] of [
      ["h3", "failed"],
      ["h4", "denied"],
      ["h5", "expired"],
      ["h6", "cancelled"],
    ] as const) {
      /* oxlint-disable eslint/no-await-in-loop -- Each row, then its status. */
      const gone = await recordPurchase(database, row(hash, 50_000));
      await updatePurchase(database, "buyer", gone.id, { status });
      /* oxlint-enable eslint/no-await-in-loop */
    }
    expect(await spentSince(database, "buyer", "USD", new Date(0))).toBe(3000);
  });

  it("refuses a status nobody defined", async () => {
    const made = await recordPurchase(database, row("h1"));
    await expect(
      database.execute(
        sql`update purchases set status = 'refunded' where id = ${made.id}`
      )
    ).rejects.toThrow("Failed query");
  });

  it("keeps travel for the one-service-per-trip rule", async () => {
    const stay = await recordPurchase(database, {
      ...row("h1"),
      kind: "booking",
      travelKind: "stay",
      travelFrom: "2026-12-04",
      travelTo: "2026-12-07",
    });
    expect(await travelBooked(database, "buyer")).toEqual([]);
    await updatePurchase(database, "buyer", stay.id, { status: "booked" });
    expect(await travelBooked(database, "buyer")).toEqual([
      { kind: "stay", from: "2026-12-04", to: "2026-12-07" },
    ]);
  });

  // tools-5 (cold audit, 2026-11-18): a call naming one limit cleared the two it left out, so
  // "make my daily limit 2,000" took away the per-purchase and 30-day caps.
  it("keeps a limit a change leaves out, clears one only when told, and keeps none across a currency change", async () => {
    await saveSpendLimits(database, "buyer", {
      currency: "INR",
      perPurchaseMinor: 500_000,
      thirtyDayMinor: 5_000_000,
    });
    const changed = await saveSpendLimits(database, "buyer", {
      currency: "INR",
      dailyMinor: 200_000,
    });
    expect(await readSpendLimits(database, "buyer")).toEqual({
      currency: "INR",
      perPurchaseMinor: 500_000,
      dailyMinor: 200_000,
      thirtyDayMinor: 5_000_000,
    });
    expect(changed).toEqual({ saved: true });
    await saveSpendLimits(database, "buyer", {
      currency: "INR",
      thirtyDayMinor: null,
    });
    expect(await readSpendLimits(database, "buyer")).toEqual({
      currency: "INR",
      perPurchaseMinor: 500_000,
      dailyMinor: 200_000,
      thirtyDayMinor: undefined,
    });
    // An amount in rupees is not one in dollars: a new currency with a limit left out is refused,
    // and what was saved stands.
    expect(
      await saveSpendLimits(database, "buyer", {
        currency: "USD",
        dailyMinor: 5_000,
      })
    ).toEqual({ saved: false, reason: "currency_changed" });
    expect(await readSpendLimits(database, "buyer")).toMatchObject({
      currency: "INR",
      dailyMinor: 200_000,
    });
    expect(
      await saveSpendLimits(database, "buyer", {
        currency: "USD",
        perPurchaseMinor: 10_000,
        dailyMinor: 5_000,
        thirtyDayMinor: null,
      })
    ).toEqual({ saved: true });
    expect(await readSpendLimits(database, "buyer")).toEqual({
      currency: "USD",
      perPurchaseMinor: 10_000,
      dailyMinor: 5_000,
      thirtyDayMinor: undefined,
    });
  });

  it("goes in an export, with the limits, and goes entirely with an erasure or the account", async () => {
    await recordPurchase(database, row("h1"));
    await saveSpendLimits(database, "buyer", {
      currency: "USD",
      perPurchaseMinor: 5000,
    });
    expect(await readSpendLimits(database, "buyer")).toEqual({
      currency: "USD",
      perPurchaseMinor: 5000,
      dailyMinor: undefined,
      thirtyDayMinor: undefined,
    });
    const exported = await purchasesForExport(database, "buyer");
    expect(exported.purchases).toHaveLength(1);
    expect(exported.purchases[0]).toMatchObject({
      merchant: "Sample Store",
      amountMinor: 2400,
    });
    expect(JSON.stringify(exported)).not.toContain("h1");
    expect(await erasePurchasesOf(database, "buyer")).toBe(1);
    expect(await readSpendLimits(database, "buyer")).toBeUndefined();
    await recordPurchase(database, row("h2"));
    await database.delete(user);
    expect(await database.select().from(purchases)).toEqual([]);
  });
});

function sealed(key: Buffer, workspaceId: string, id: string, value: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(`${workspaceId}\u0000vault\u0000${id}`));
  const text = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return [
    "v1",
    iv.toString("base64url"),
    cipher.getAuthTag().toString("base64url"),
    text.toString("base64url"),
  ].join(".");
}

describe("rotating the vault's key", () => {
  const oldKey = Buffer.alloc(32, 3);
  const newKey = Buffer.alloc(32, 9);

  it("seals every value again under the new key, so the old one can be destroyed", async () => {
    await database
      .insert(workspaces)
      .values({ id: "w1" })
      .onConflictDoNothing();
    await database.insert(encryptedSecrets).values([
      {
        workspaceId: "w1",
        namespace: "vault",
        id: "a",
        encryptedValue: sealed(oldKey, "w1", "a", "made-up login"),
      },
      {
        workspaceId: "w1",
        namespace: "vault",
        id: "b",
        encryptedValue: sealed(newKey, "w1", "b", "already new"),
      },
      {
        workspaceId: "w1",
        namespace: "vault",
        id: "c",
        encryptedValue: sealed(Buffer.alloc(32, 5), "w1", "c", "lost"),
      },
    ]);
    const keys = {
      current: newKey.toString("base64"),
      previous: oldKey.toString("base64"),
    };
    expect(await resealVaultSecrets(database, keys)).toEqual({
      resealed: 1,
      current: 1,
      unreadable: 1,
    });
    expect(
      await resealVaultSecrets(database, {
        current: keys.current,
        previous: undefined,
      })
    ).toEqual({ resealed: 0, current: 2, unreadable: 1 });
  });
});
