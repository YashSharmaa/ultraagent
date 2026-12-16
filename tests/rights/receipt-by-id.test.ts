/**
 * A deletion's receipt asked for by its id (C3F14, finding 121). The chat line that closes a
 * deletion names the receipt's id, and "send receipt <id>" answers with the whole receipt from any
 * chat for as long as it is kept (24 months or more), long after the 30 days its request still
 * links it to the person who asked. "send my receipt" keeps working for those 30 days. A receipt
 * names nobody, and its id is already the web page's bearer. Real SQL, the door at its edge.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as Database from "@db";
import controlPlane from "@config/control-plane";
import type { ConversationRef, InboundMessage } from "@core/ports/channel";
import { receiptSummary } from "@core/rights/receipt";
import { saveErasureReceipt } from "@db/services/rights";
import { subjectHash } from "@shared/identity/subject-hash";
import { freshDatabase } from "./fixtures";

const context = freshDatabase();
const { client, database } = context;

interface FarSide {
  readonly told: string[];
}

const far = vi.hoisted((): FarSide => ({ told: [] }));

vi.mock("@compose/door", () => ({
  openDoor: () =>
    Promise.resolve({
      tell: (_conversation: ConversationRef, text: string) => {
        far.told.push(text);
        return Promise.resolve([{ mode: "native", id: "sent" }]);
      },
      ask: () => Promise.resolve({ mode: "native", id: "asked" }),
    }),
}));

vi.mock("@compose/production", () => ({
  productionComposition: {
    source: {
      effective: async () => {
        const { default: plane } = await import("@config/control-plane");
        return { plane };
      },
    },
    ledger: {
      record: () => Promise.resolve(true),
      require: () => Promise.resolve(),
    },
    telemetry: {
      newTraceId: () => "0".repeat(32),
      span: () => undefined,
      metric: () => undefined,
    },
  },
  ledgerJobs: {},
  ledgerKeyring: () => undefined,
}));

vi.mock("@agent/lib/rights/erasure", () => ({
  runDueErasures: () => Promise.resolve(1),
  endWith: () => () => Promise.resolve(),
  // No phone-reachable address, as on this machine: the line says to ask by id instead.
  receiptUrl: () => undefined,
}));

const { passRightsRequest } = await import("@agent/lib/rights/door");

const dayMs = 864e5;
let eventCount = 0;

function aMessage(senderId: string, text: string): InboundMessage {
  eventCount += 1;
  const conversation = {
    channel: "simulator" as const,
    conversationId: `thread-${senderId}`,
  };
  return {
    type: "message.in",
    eventId: `receipt-by-id-${String(eventCount)}`,
    message: { conversation, messageId: `message-${String(eventCount)}` },
    senderId,
    conversation,
    transport: "simulator",
    text,
    attachments: [],
    occurredAt: new Date().toISOString(),
  };
}

async function run(event: InboundMessage) {
  const gate = await passRightsRequest({
    // SAFETY: the door's calls this path makes are the mocked `@compose/door`'s; this one is unused.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A faked door at the port's edge.
    door: {} as never,
    event,
    // SAFETY: only reached by the mocked erasure, which ignores it.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Not read in this file.
    sender: (() => undefined) as never,
  });
  if (gate.outcome === "handled") await gate.answer?.();
  return gate.outcome;
}

const receiptId = "7a1d2c3b-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const body = {
  version: 1 as const,
  id: receiptId,
  requestedAt: "2026-10-01T10:00:00.000Z",
  completedAt: "2026-10-01T10:00:05.000Z",
  market: "dev",
  deleted: [{ class: "messages" as const, count: 4 }],
  held: [
    { kind: "ledger" as const, until: "2031-10-01", linkedUntil: "2026-10-01" },
  ],
  outside: [{ vendor: "OpenAI", days: 30 }],
  channel: "simulator" as const,
  incomplete: [],
  elsewhere: [],
};

/** A deletion closed 31 days ago: the receipt kept, the request no longer linked to anyone. */
async function anOldDeletion() {
  await saveErasureReceipt(database, {
    id: receiptId,
    body,
    keyId: "key-1",
    signature: "sig",
    keepUntil: new Date(Date.now() + 700 * dayMs),
  });
  await client.query(
    `INSERT INTO rights_requests (kind, status, outcome, subject_hash, channel, market, due_words, target_at, closed_at, receipt_id, keep_until)
     VALUES ('erase', 'closed', 'completed', NULL, 'simulator', 'dev', 'soon', now() - interval '31 days', now() - interval '31 days', $1, now() + interval '700 days')`,
    [receiptId]
  );
}

beforeAll(async () => {
  await context.migrated();
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
  await anOldDeletion();
});

beforeEach(() => {
  far.told.length = 0;
});

describe("a deletion's receipt by its id (C3F14)", () => {
  it("names the id in the chat's line, and says to ask by it for 24 months", () => {
    const lines = receiptSummary({
      copy: controlPlane.copy.rights,
      receipt: body,
      channelName: "Simulator",
      url: undefined,
    });
    expect(lines.at(-1)).toContain(
      `Your signed receipt is ${receiptId}. Say "send receipt ${receiptId}" any time in the next 24 months to get it.`
    );
    expect(lines.join("\n")).not.toContain('"send my receipt"');
  });

  it("answers with the whole receipt, from a chat it was never linked to, 31 days on", async () => {
    // The subject hash was cleared at 30 days: "send my receipt" finds nothing now.
    expect(await run(aMessage("someone-new", "send my receipt"))).toBe("pass");
    expect(
      await run(
        aMessage("someone-new", `Send receipt "${receiptId.toUpperCase()}"`)
      )
    ).toBe("handled");
    const said = far.told.join("\n");
    expect(said).toContain(`Receipt ${receiptId}, signed by key key-1.`);
    // What others hold, from the receipt's own periods, naming none of them (LPW1).
    expect(said).toContain(
      "Service providers I use delete their copies on their own schedules, within 30 days at most."
    );
    expect(said).not.toContain("OpenAI");
    expect(said).toContain("until 2031-10-01");
  });

  it("says plainly when no receipt has that id, to someone it can answer", async () => {
    const { provisionChannelIdentity, ensureConversation } =
      await import("@db/services/messaging");
    const { identity } = await provisionChannelIdentity(database, {
      channel: "simulator",
      externalId: "asks-wrong-id",
      market: "dev",
      method: "channel_sender",
      syntheticEmail: "asks-wrong-id@channel.invalid",
    });
    await ensureConversation(database, {
      channel: "simulator",
      providerConversationId: "thread-asks-wrong-id",
      userId: identity.userId,
      market: "dev",
    });
    expect(
      await run(
        aMessage(
          "asks-wrong-id",
          "send receipt 00000000-0000-4000-8000-000000000000"
        )
      )
    ).toBe("handled");
    expect(far.told.join("\n")).toContain(
      "I can't find a receipt with that id."
    );
    // Nothing else of anyone's.
    expect(far.told.join("\n")).not.toContain(receiptId);
    expect(subjectHash("simulator", "asks-wrong-id")).not.toBe("");
  });
});
