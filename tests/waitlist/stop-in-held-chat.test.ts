/**
 * "Say stop any time and I'll forget your number" (`placeHeld`), made true (C3F13): a stop sent in
 * the chat a place was held from takes that place off the list at once, on the ledger as consent
 * ended, and says so in fixed words. A Telegram stop carries no number, so the chat itself finds
 * the row; an iMessage sender is the number, so its page forms find one held before migration
 * 0073 too. A stop from someone with no place hears what it always did. Real SQL, the door faked
 * at its edge, as the rights door's own tests do.
 */
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { sql } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as Database from "@db";
import controlPlane from "@config/control-plane";
import type { ConversationRef, InboundMessage } from "@core/ports/channel";
import { fillName } from "@core/turn/entry";
import { auditEvents } from "@db/schema/audit";
import { waitlistEntries } from "@db/schema/waitlist";
import { readAuditKeyring } from "@db/services/audit/keys";
import type { AuditKeyring } from "@db/services/audit/keys";
import { consentWordingDigest, joinWaitlist } from "@db/services/waitlist";
import { subjectHash } from "@shared/identity/subject-hash";
import { freshDatabase } from "../rights/fixtures";

const context = freshDatabase();
const { database } = context;

interface FarSide {
  readonly told: string[];
  keyring?: AuditKeyring | undefined;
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
  ledgerKeyring: () => far.keyring,
}));

vi.mock("@agent/lib/rights/erasure", () => ({
  runDueErasures: () => Promise.resolve(1),
  endWith: () => () => Promise.resolve(),
  receiptUrl: () => undefined,
}));

const { passRightsRequest } = await import("@agent/lib/rights/door");

/** A ledger keyring made at run time, as the rights door's tests make one: no key is written here. */
function madeKeyring() {
  const { privateKey } = generateKeyPairSync("ed25519");
  const keys = new Map(
    Object.entries({
      AUDIT_MASTER_KEY: randomBytes(32).toString("base64"),
      AUDIT_SIGNING_KEY: privateKey
        .export({ format: "der", type: "pkcs8" })
        .subarray(-32)
        .toString("base64"),
    })
  );
  return readAuditKeyring((name) => keys.get(name), false).keyring;
}

let eventCount = 0;
// Made at run time: no key is written in this file.
const secret = Buffer.from(
  Array.from({ length: 32 }, (_, index) => index)
).toString("base64");

function aStop(
  channel: "telegram" | "imessage",
  senderId: string,
  extra: Partial<InboundMessage> = {}
): InboundMessage {
  eventCount += 1;
  const conversation = { channel, conversationId: `chat-${senderId}` };
  return {
    type: "message.in",
    eventId: `stop-${String(eventCount)}`,
    message: { conversation, messageId: `message-${String(eventCount)}` },
    senderId,
    conversation,
    transport: channel,
    text: "stop",
    attachments: [],
    occurredAt: new Date().toISOString(),
    ...extra,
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

/** A place held by message from this chat, as `holdAPlace` keeps it. */
async function heldFrom(
  channel: "telegram" | "imessage",
  senderId: string,
  e164: string
) {
  await joinWaitlist(database, {
    numberHash: subjectHash("waitlist", e164),
    number: e164,
    country: "AU",
    market: "au",
    consentWording: consentWordingDigest(
      fillName(controlPlane, controlPlane.copy.onboarding.placeHeld)
    ),
    now: Date.now(),
    secretEncryptionKey: secret,
    keyring: far.keyring,
    chat: {
      channel,
      address: { conversationId: `chat-${senderId}` },
      chatHash: subjectHash(channel, senderId),
    },
  });
}

async function revoked() {
  const rows = await database.select().from(auditEvents);
  return rows.filter((row) => row.type === "consent.revoked");
}

const forgotten = fillName(
  controlPlane,
  controlPlane.copy.onboarding.placeForgotten
);

beforeAll(async () => {
  far.keyring = madeKeyring();
  await context.migrated();
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
});

beforeEach(async () => {
  far.told.length = 0;
  await database.delete(waitlistEntries);
});

describe("a stop in the chat a place was held from (C3F13)", () => {
  it("forgets a Telegram hold by its chat, with no number in the stop", async () => {
    await heldFrom("telegram", "7001", "+61400000101");
    const before = (await revoked()).length;
    expect(await run(aStop("telegram", "7001"))).toBe("handled");
    expect(await database.select().from(waitlistEntries)).toEqual([]);
    expect((await revoked()).length).toBe(before + 1);
    expect(far.told.join("\n")).toContain(forgotten);
    expect(forgotten).toMatch(/I've forgotten your number/u);
  });

  it("forgets an iMessage hold, found by the chat or by the number it came from", async () => {
    await heldFrom("imessage", "+61400000102", "+61400000102");
    expect(await run(aStop("imessage", "+61400000102"))).toBe("handled");
    expect(await database.select().from(waitlistEntries)).toEqual([]);
    expect(far.told.join("\n")).toContain(forgotten);
    // A hold from before 0073 kept no chat, and an iMessage sender is the number: it goes too.
    await database.insert(waitlistEntries).values({
      numberHash: subjectHash("waitlist", "+61400000103"),
      sealedNumber: "sealed",
      country: "AU",
      market: "au",
      consentWording: "0123456789abcdef",
      consentedAt: new Date(),
      expiresAt: new Date(Date.now() + 864e5),
    });
    expect(await run(aStop("imessage", "+61400000103"))).toBe("handled");
    expect(await database.select().from(waitlistEntries)).toEqual([]);
  });

  it("leaves a stop from someone with no place to the door, as before", async () => {
    await heldFrom("telegram", "7004", "+61400000104");
    expect(await run(aStop("telegram", "7999"))).toBe("pass");
    expect(far.told).toEqual([]);
    // Someone else's place stays.
    expect(await database.select().from(waitlistEntries)).toHaveLength(1);
  });

  // R14: the stop is a promise, so a failure inside it is never swallowed and never falls through
  // to the door's own lines. It throws, the place stays, the channel says it broke and asks the
  // provider for the message again (tests/agent/messaging/channel.test.ts holds that half), and
  // the same message brought back takes the place and says so.
  it("keeps the place when the ledger's key is missing, and the message brought back takes it (R14)", async () => {
    await heldFrom("telegram", "7006", "+61400000106");
    const stop = aStop("telegram", "7006");
    const kept = far.keyring;
    far.keyring = undefined;
    try {
      await expect(run(stop)).rejects.toThrow(
        "The ledger's keys are not available here."
      );
    } finally {
      far.keyring = kept;
    }
    expect(await database.select().from(waitlistEntries)).toHaveLength(1);
    expect(far.told).toEqual([]);
    expect(await run(stop)).toBe("handled");
    expect(await database.select().from(waitlistEntries)).toEqual([]);
    expect(far.told.join("\n")).toContain(forgotten);
  });

  it("keeps the place when the delete fails, and the message brought back takes it (R14)", async () => {
    await heldFrom("telegram", "7007", "+61400000107");
    const stop = aStop("telegram", "7007");
    const failOnce = vi
      .spyOn(database, "transaction")
      .mockRejectedValueOnce(new Error("connection lost"));
    try {
      await expect(run(stop)).rejects.toThrow("connection lost");
    } finally {
      failOnce.mockRestore();
    }
    expect(await database.select().from(waitlistEntries)).toHaveLength(1);
    expect(far.told).toEqual([]);
    expect(await run(stop)).toBe("handled");
    expect(await database.select().from(waitlistEntries)).toEqual([]);
    expect(far.told.join("\n")).toContain(forgotten);
  });

  it("takes the place and marks the message answered together, so one that fails to be marked is done again (R14)", async () => {
    await heldFrom("telegram", "7008", "+61400000108");
    const stop = aStop("telegram", "7008");
    // The door's own event row cannot be written: nothing of the stop may stick without it, or the
    // message brought back would find no place and fall through to the door's own lines.
    await database.execute(
      sql`CREATE OR REPLACE FUNCTION refuse_door_event() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'door events unavailable'; END $$ LANGUAGE plpgsql`
    );
    await database.execute(
      sql`CREATE TRIGGER refuse_door_event BEFORE INSERT ON channel_door_events FOR EACH ROW EXECUTE FUNCTION refuse_door_event()`
    );
    try {
      await expect(run(stop)).rejects.toThrow(
        `Failed query: insert into "channel_door_events"`
      );
    } finally {
      await database.execute(
        sql`DROP TRIGGER refuse_door_event ON channel_door_events`
      );
    }
    expect(await database.select().from(waitlistEntries)).toHaveLength(1);
    expect(await run(stop)).toBe("handled");
    expect(await database.select().from(waitlistEntries)).toEqual([]);
    expect(far.told.join("\n")).toContain(forgotten);
  });

  it("takes a place only on a stop, never on anything else said there", async () => {
    await heldFrom("telegram", "7005", "+61400000105");
    expect(
      await run(aStop("telegram", "7005", { text: "when will you open?" }))
    ).toBe("pass");
    expect(await database.select().from(waitlistEntries)).toHaveLength(1);
  });
});
