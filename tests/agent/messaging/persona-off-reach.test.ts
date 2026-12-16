/**
 * Words of ours that go with no turn behind them go through what a reply goes through (finding 54,
 * decision A2B12): where a market has dropped the persona (New York's unverified mode), the guard
 * takes flattery, appeals to emotion and opinions out of a job's result as it does from a reply,
 * and the voice layer's always-on lists take an unprompted feelings question out everywhere.
 * Real SQL on PGlite; made-up people.
 */
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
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
import * as Database from "@db";
import { channelIdentities } from "@db/schema/messaging";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import type { ConversationRef } from "@core/ports/channel";
import { applyTreeSchema } from "../../helpers/living-world";

interface Seen {
  readonly said: string[];
}
const seen = vi.hoisted((): Seen => ({ said: [] }));

vi.mock("@compose/production", async () => {
  const { default: plane } = await import("@config/control-plane");
  return {
    ledgerKeyring: () => undefined,
    productionComposition: {
      ledger: { require: async () => undefined, append: async () => undefined },
      source: { effective: async () => ({ plane, signoffs: [] }) },
      stackFor: () => ({
        channel: {
          policy: async () => ({
            canSendFreeform: true,
            canInitiate: "yes",
            budget: {},
          }),
          say: async (
            _conversation: ConversationRef,
            parts: readonly { readonly text?: string }[]
          ) => {
            for (const part of parts) seen.said.push(part.text ?? "");
            return parts.map(() => ({ mode: "native", id: "sent-1" }));
          },
        },
      }),
    },
  };
});
vi.mock("@agent/lib/messaging/trace", () => ({
  logFailure: () => undefined,
  auditLater: () => undefined,
  currentTrace: () => undefined,
  closeTraceWithoutTurn: () => undefined,
  newTraceId: () => "trace-1",
  traceSpan: () => undefined,
  traceMetric: () => undefined,
  recordTag: () => undefined,
  withTrace: <T>(_trace: { readonly traceId: string }, run: () => T) => run(),
}));

const client = new PGlite();
const database = drizzle(client);
const { deliverWorkResult } = await import("@agent/lib/messaging/proactive");

beforeAll(async () => {
  await applyTreeSchema(client, database);
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
});
afterAll(async () => {
  await client.close();
});
beforeEach(() => {
  seen.said.length = 0;
});

let count = 0;

/** Someone on Telegram in this market, told what this is. */
async function someoneIn(market: string) {
  count += 1;
  const telegramId = String(94_000 + count);
  const { identity } = await provisionChannelIdentity(database, {
    channel: "telegram",
    externalId: telegramId,
    market,
    method: "channel_sender",
    syntheticEmail: `persona-${String(count)}@channel.invalid`,
  });
  await database
    .update(channelIdentities)
    .set({ disclosedAt: new Date() })
    .where(eq(channelIdentities.externalId, telegramId));
  return ensureConversation(database, {
    channel: "telegram",
    providerConversationId: telegramId,
    userId: identity.userId,
    market,
  });
}

const result =
  "Great question! The cheapest train leaves at 7:15 from Penn Station. How are you feeling about the trip?";

describe("a job's result, with no turn behind it (finding 54)", () => {
  it("loses its flattery and its feelings question where the persona is off", async () => {
    const conversationId = await someoneIn("us-ny");
    await deliverWorkResult({
      conversationId,
      key: `result-${String(count)}`,
      text: result,
      requestedAt: Date.now(),
    });
    const said = seen.said.join("\n");
    expect(said).toContain("The cheapest train leaves at 7:15");
    expect(said, "flattery goes where the persona is off").not.toMatch(
      /great question/iu
    );
    expect(said, "an unprompted feelings question goes").not.toMatch(
      /how are you feeling/iu
    );
  });

  it("keeps its warmth where the persona is on, and still loses the feelings question", async () => {
    const conversationId = await someoneIn("us");
    await deliverWorkResult({
      conversationId,
      key: `result-${String(count)}`,
      text: result,
      requestedAt: Date.now(),
    });
    const said = seen.said.join("\n");
    expect(said).toContain("Great question!");
    expect(said).toContain("The cheapest train leaves at 7:15");
    expect(said).not.toMatch(/how are you feeling/iu);
  });
});
