/**
 * `confirm_commitment` is the yes a spend in the browser rests on, so the person's own spend
 * limits hold there too, as they do for an order, a booking, a paid hold and tickets (cold audit
 * 36's sibling, decision A2V12): over a limit, the yes does not count and no intent is recorded.
 * Real SQL on PGlite for the limits; the ledger, the routing and the circle's second yes are the
 * boundaries faked. Made-up people.
 */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as Database from "@db";
import { user } from "@db/schema/auth";
import { saveSpendLimits } from "@db/services/purchases";
import { messagingAuth } from "@agent/lib/messaging/attributes";
import { toolContextFor } from "@tests/helpers/tool-context";

/** What the ledger was asked to hold: only whether one was asked is read here. */
interface Intent {
  readonly type: string;
}
const intents = vi.hoisted((): Intent[] => []);

vi.mock("@compose/production", () => ({
  productionComposition: {
    ledger: {
      require: async (event: Intent) => {
        intents.push(event);
      },
    },
  },
}));
vi.mock("@agent/lib/turn-routing", () => ({
  resolveTurnRouting: async () => ({
    market: "us",
    channel: "simulator",
    correlationHash: "feedfacefeedface",
    traceId: "trace",
  }),
}));
vi.mock("@agent/lib/circles/approvals", () => ({
  secondYesFor: async () => ({ outcome: "clear" }),
  secondYesNote: () => "",
}));

const { confirmCommitment } = await import("@agent/tools/commitment");

const client = new PGlite();
const database = drizzle(client);
beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
  await database.insert(user).values({
    id: "spender",
    name: "made up",
    email: "spender@example.invalid",
  });
}, 60_000);
afterAll(async () => {
  await client.close();
});

const auth = {
  current: messagingAuth({
    userId: "spender",
    channel: "simulator",
    conversationId: "conversation",
    conversation: { channel: "simulator", conversationId: "thread" },
    market: "us",
    route: "tools",
    turnKey: "commitment-turn",
    inboundId: 1n,
    subjectHash: "feedfacefeedface",
  }),
  initiator: null,
};

const spend = {
  what: "Two concert tickets",
  payee: "Sample Hall",
  amountMinor: 12_000,
  currency: "USD",
  terms: "No refunds.",
};

describe("confirm_commitment and their spend limits (cold audit 36's sibling)", () => {
  it("does not count a yes to a spend past a limit they set, and records no intent", async () => {
    await saveSpendLimits(database, "spender", {
      currency: "USD",
      perPurchaseMinor: 5000,
    });
    const answer = await confirmCommitment.execute(
      spend,
      toolContextFor({ auth, callId: "call-over" })
    );
    expect(
      answer,
      "a yes to a spend past their own limit counted, so the browser could press pay"
    ).toMatchObject({ approved: false });
    expect(JSON.stringify(answer)).toContain("Nothing was paid");
    expect(intents).toEqual([]);
  });

  it("counts a yes within their limits, and one with no amount at all", async () => {
    const within = await confirmCommitment.execute(
      { ...spend, amountMinor: 4000 },
      toolContextFor({ auth, callId: "call-within" })
    );
    expect(within).toMatchObject({ approved: true });
    const promise = await confirmCommitment.execute(
      { what: "Hold the table", payee: "Sample Bistro", terms: "Free." },
      toolContextFor({ auth, callId: "call-promise" })
    );
    expect(promise).toMatchObject({ approved: true });
  });
});
