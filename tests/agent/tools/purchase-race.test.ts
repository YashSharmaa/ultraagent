/**
 * A yes is spent once, on real SQL: buy with the real recordPurchase, claimPurchaseStart and
 * updatePurchase on PGlite with every migration, and a vendor that sends one call id twice. The
 * second recheck (2026-11-07) found two calls with the same id at the same moment both found the
 * row at approved and both started the rail. Only the call that takes it to starting starts it.
 */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import * as Database from "@db";
import { user } from "@db/schema/auth";
import { purchases } from "@db/schema/purchases";
import { toolContextFor } from "@tests/helpers/tool-context";

interface RailState {
  starts: number;
  keys: string[];
  gate: Promise<void> | undefined;
  /** The rail's read fails, as a blip would (SAF32). */
  down: boolean;
}
const rail = vi.hoisted((): RailState => ({
  starts: 0,
  keys: [],
  gate: undefined,
  down: false,
}));

vi.mock("@agent/lib/commerce/buyer", async (original) => ({
  ...(await original<object>()),
  buyerOf: () => ({ turn: {}, userId: "person-1" }),
  featureOn: () => false,
  marketNow: () => undefined,
}));
vi.mock("@db/services/purchases", async (original) => ({
  ...(await original<object>()),
  readSpendLimits: () => Promise.resolve(undefined),
  spentSince: () => Promise.resolve(0),
}));
vi.mock("@agent/lib/orchestration/worker", () => ({
  recordEvidence: () => Promise.resolve(undefined),
}));
vi.mock("@agent/lib/turn-stack", () => ({
  turnStack: () =>
    Promise.resolve({
      stack: {
        payments: {
          railFor: () =>
            rail.down
              ? Promise.reject(new Error("The rail could not be read."))
              : Promise.resolve({ rail: "link", mode: "link_token" }),
          start: async (
            _rail: string,
            purchase: { idempotencyKey: string }
          ) => {
            rail.starts += 1;
            rail.keys.push(purchase.idempotencyKey);
            await rail.gate;
            return {
              kind: "wallet_approval",
              railRef: "r",
              approvalUrl: "https://wallet.example/approve",
            };
          },
        },
      },
      ctl: () => ({ market: "us", signal: new AbortController().signal }),
      routing: { market: "us" },
    }),
}));

const database = drizzle(new PGlite());
const { buy } = await import("@agent/tools/purchases");
const cart = {
  merchant_name: "Shoe Shop",
  merchant_origin: "https://shoes.example",
  items: [{ name: "Trail shoes", quantity: 1, unit_minor: 8900 }],
  total_minor: 8900,
  currency: "USD",
  why: "the trail shoes they chose",
  // A wallet rail gives the store who is buying, at checkout (BK14).
  buyer: { name: "Asha Rao", email: "asha@example.com" },
};
const withCall = (callId: string) =>
  toolContextFor({ parentSessionId: "root-1", callId });

/** Their question for a call, asked and shown as the framework asks it, before its yes (SAF32). */
async function askedFirst(callId: string) {
  const approval = z
    .looseObject({
      request: z.custom<(context: never) => Promise<string | object>>(
        (value) => value instanceof Function
      ),
      prompt: z.custom<
        (call: {
          readonly callId: string;
          readonly input: typeof cart;
        }) => string
      >((value) => value instanceof Function),
    })
    .parse(buy.approval);
  // SAFETY: the policy reads `session`, `toolInput` and `callId`, and nothing else of it.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The fields a gate reads.
  await approval.request({
    session: withCall(callId).session,
    toolInput: cart,
    callId,
  } as never);
  return approval.prompt({ callId, input: cart });
}
const rows = async () =>
  (
    await database
      .select({ status: purchases.status })
      .from(purchases)
      .orderBy(purchases.createdAt)
  ).map(({ status }) => status);

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
  await database.insert(user).values({
    id: "person-1",
    name: "made up",
    email: "person-1@example.invalid",
  });
});

/** Held until the test lets it go, so two calls are both in flight at once. */
let release: () => void = () => undefined;

describe("one call id twice, on real SQL", () => {
  it("the original: the same cart and call_0 again starts nothing new", async () => {
    await askedFirst("call_0");
    await buy.execute(cart, withCall("call_0"));
    expect(rail.starts).toBe(1);
    const again = await buy.execute(cart, withCall("call_0"));
    expect(again).toMatchObject({ already: true, status: "awaiting_wallet" });
    expect(rail.starts).toBe(1);
  });

  it("variant: the row was paid, and call_0 comes once more", async () => {
    await database.update(purchases).set({ status: "paid" });
    const again = await buy.execute(cart, withCall("call_0"));
    expect(again).toMatchObject({ already: true, paid: true, status: "paid" });
    expect(rail.starts).toBe(1);
  });

  it("variant: the same cart on a new yes still buys", async () => {
    await askedFirst("call_9");
    await buy.execute(cart, withCall("call_9"));
    expect(rail.starts).toBe(2);
    expect(await rows()).toEqual(["paid", "awaiting_wallet"]);
  });

  it("variant: call_7 sent twice while the first is still starting", async () => {
    rail.gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const before = rail.starts;
    await askedFirst("call_7");
    const first = buy.execute(cart, withCall("call_7"));
    const second = buy.execute(cart, withCall("call_7"));
    await new Promise((resolve) => setTimeout(resolve, 200));
    release();
    await Promise.all([first, second]);
    rail.gate = undefined;
    const started = rail.starts - before;
    const keys = new Set(rail.keys.slice(before));
    // Started once, and the second call is told the yes was used.
    expect(started).toBe(1);
    expect(keys.size).toBe(1);
    expect(await rows()).toContain("awaiting_wallet");
  });
});

// SAF32 (D7): a yes this process cannot show was asked, or was asked about no rail, pays nothing.
describe("a yes whose question is not here", () => {
  it("pays nothing and is asked again, where this process never asked it", async () => {
    const before = rail.starts;
    const result = await buy.execute(cart, withCall("call_elsewhere"));
    expect(result).toMatchObject({ paid: false });
    expect(JSON.stringify(result)).toContain("Ask them again");
    expect(rail.starts).toBe(before);
  });

  it("pays nothing where the rail could not be read when it was asked, though one is there now", async () => {
    const before = rail.starts;
    rail.down = true;
    const asked = await askedFirst("call_unread");
    rail.down = false;
    expect(asked).toContain("nothing will be paid");
    const result = await buy.execute(cart, withCall("call_unread"));
    expect(result).toMatchObject({ paid: false });
    expect(rail.starts).toBe(before);
  });

  it("holds a question built where nothing was read to what it said: nothing paid", async () => {
    const before = rail.starts;
    const approval = z
      .looseObject({
        prompt: z.custom<
          (call: {
            readonly callId: string;
            readonly input: typeof cart;
          }) => string
        >((value) => value instanceof Function),
      })
      .parse(buy.approval);
    expect(
      approval.prompt({ callId: "call_shown_only", input: cart })
    ).toContain("nothing will be paid");
    const result = await buy.execute(cart, withCall("call_shown_only"));
    expect(result).toMatchObject({ paid: false });
    expect(rail.starts).toBe(before);
  });
});
