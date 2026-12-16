/**
 * A place held by message keeps the chat it was held from (C3F13, ruling R8): its channel, its
 * address sealed like the number, and the decline's own subject, so the notice can go "right
 * here" as `placeHeld` says, and a stop said in that chat (a Telegram stop carries no number)
 * finds the row. Real SQL on PGlite, migrated; the market and its gate faked at the composition's
 * edge; made-up numbers.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as Database from "@db";
import type { ConversationRef, InboundMessage } from "@core/ports/channel";
import { waitlistEntries } from "@db/schema/waitlist";
import {
  leaveWaitlistByChat,
  openWaitlistAddress,
} from "@db/services/waitlist";
import { subjectHash } from "@shared/identity/subject-hash";
import { freshDatabase } from "../../rights/fixtures";

// Made at run time: no key is written in this file.
const secret = vi.hoisted(() =>
  Buffer.from(Array.from({ length: 32 }, (_, index) => index + 7)).toString(
    "base64"
  )
);

vi.mock("@compose/production", async () => {
  const { default: file } = await import("@config/control-plane");
  const au = file.markets.au;
  if (!au) throw new Error("the file has no au market");
  // A market that keeps a list and is not open to them: the decline that can hold a place.
  const plane = {
    ...file,
    markets: {
      ...file.markets,
      au: {
        ...au,
        status: "waitlist",
        decline: { ...au.decline, mode: "waitlist" },
      },
    },
  };
  const { readAuditKeyring } = await import("@db/services/audit/keys");
  // The development keyring, made in memory: a hold writes its consent to the ledger.
  const { keyring } = readAuditKeyring(() => undefined, false);
  return {
    ledgerKeyring: () => keyring,
    productionComposition: {
      source: { effective: async () => ({ plane, signoffs: [] }) },
      recordPreMarketDecline: () => undefined,
      stackFor: () => ({
        authorize: async () => ({
          outcome: "deny",
          reasons: [{ step: "market", code: "market.waitlist" }],
        }),
      }),
    },
  };
});
vi.mock("@db/services/installation-secrets", () => ({
  getInstallationSecrets: () =>
    Promise.resolve({ secretEncryptionKey: secret }),
}));
vi.mock("@agent/lib/messaging/portal", () => ({
  visitBehind: async () => undefined,
  bindVisitOnProof: async () => undefined,
}));
vi.mock("@agent/lib/messaging/trace", () => ({
  logFailure: (what: string, cause: unknown) => {
    throw new Error(`${what}: ${String(cause)}`);
  },
  auditLater: () => undefined,
  currentTrace: () => undefined,
}));

const context = freshDatabase();
const { database } = context;
const { admit } = await import("@agent/lib/messaging/admission");
const { ledgerKeyring } = await import("@compose/production");

const door = {
  adapter: "fake",
  entry: { numberProof: "verified" },
} as const;

let count = 0;
function asking(
  channel: "telegram" | "imessage",
  senderId: string,
  phone: string,
  conversationId: string,
  deliveryHint?: string,
  text = "Tell me when it opens"
): InboundMessage {
  count += 1;
  const conversation = { channel, conversationId, deliveryHint };
  return {
    type: "message.in",
    eventId: `hold-${String(count)}`,
    message: { conversation, messageId: `message-${String(count)}` },
    senderId,
    conversation,
    transport: channel,
    text,
    attachments: [],
    occurredAt: new Date().toISOString(),
    verifiedPhone: phone,
  };
}

beforeAll(async () => {
  await context.migrated();
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
});

beforeEach(async () => {
  await database.delete(waitlistEntries);
});

describe("a place held by message keeps its chat (C3F13, R8)", () => {
  it("keeps a Telegram hold's channel, sealed chat and subject, and its stop finds it", async () => {
    const admission = await admit(
      asking("telegram", "8101", "+61400000201", "tg-8101"),
      // SAFETY: admit reads only `adapter` and `entry.numberProof` here.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A faked door at the port's edge.
      door as never,
      new AbortController().signal
    );
    expect(admission).toMatchObject({ outcome: "declined", heldPlace: true });
    const [row, ...others] = await database.select().from(waitlistEntries);
    expect(others).toEqual([]);
    expect(row).toMatchObject({
      channel: "telegram",
      chatHash: subjectHash("telegram", "8101"),
    });
    if (!row?.sealedAddress) throw new Error("no chat address was kept");
    expect(row.sealedAddress).not.toContain("tg-8101");
    expect(
      openWaitlistAddress({ ...row, sealedAddress: row.sealedAddress }, secret)
    ).toEqual({
      conversationId: "tg-8101",
    });
    // "stop" in that chat, with no number: the chat alone finds it.
    const went = await leaveWaitlistByChat(database, {
      chatHash: subjectHash("telegram", "8101"),
      numberHashes: [],
      channel: "telegram",
      now: Date.now(),
      keyring: () => ledgerKeyring(),
    });
    expect(went).toEqual({ markets: ["au"], first: true });
    expect(await database.select().from(waitlistEntries)).toEqual([]);
  });

  it("keeps an iMessage hold's thread and its routing hint", async () => {
    await admit(
      // An iMessage is looked at for a hold when it carries the page's reference.
      asking(
        "imessage",
        "+61400000202",
        "+61400000202",
        "linq-chat-202",
        "hint-202",
        "Tell me when it opens (ref K7QF2M)"
      ),
      // SAFETY: as above.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A faked door at the port's edge.
      door as never,
      new AbortController().signal
    );
    const [row] = await database.select().from(waitlistEntries);
    expect(row).toMatchObject({
      channel: "imessage",
      chatHash: subjectHash("imessage", "+61400000202"),
    });
    if (!row?.sealedAddress) throw new Error("no chat address was kept");
    expect(
      openWaitlistAddress({ ...row, sealedAddress: row.sealedAddress }, secret)
    ).toEqual({
      conversationId: "linq-chat-202",
      deliveryHint: "hint-202",
    });
  });
});

/** What the faked door answers a send with: one bubble, landed. */
const landed = () => Promise.resolve([{ mode: "native", id: "sent" }]);

// A place held after the chat already declined them is still answered (the fix stage, UIV4; the
// words builder's finding): `declineOnce` tells a decline once a window (`claimDecline`), and a hold
// asked later in that window is not a repeat of it but the answer to what they asked (FI6). Before,
// the place was kept and `placeHeld` never sent, so "Done, you're on the list" was silent.
describe("a hold asked after a decline (UIV4)", () => {
  it("is answered with placeHeld, though the decline already took this window", async () => {
    const { declineOnce } = await import("@agent/lib/messaging/inbound");
    const { fillName } = await import("@core/turn/entry");
    const { default: plane } = await import("@config/control-plane");
    const said: string[] = [];
    // As a provider does, a key it has sent under is the same message again, and sends nothing.
    const keys = new Set<string>();
    const send = (text: string, key: string | undefined) => {
      if (key !== undefined && keys.has(key)) return landed();
      if (key !== undefined) keys.add(key);
      said.push(text);
      return landed();
    };
    const fakeDoor = {
      ...door,
      decline: (_conversation: ConversationRef, text: string, key: string) =>
        send(text, key),
      tell: (
        _conversation: ConversationRef,
        text: string,
        options: { readonly idempotencyKey?: string }
      ) => send(text, options.idempotencyKey),
    };
    const run = async (text: string) => {
      const message = asking(
        "imessage",
        "+61400000301",
        "+61400000301",
        "linq-chat-301",
        "hint-301",
        text
      );
      const admission = await admit(
        message,
        // SAFETY: as above.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A faked door at the port's edge.
        fakeDoor as never,
        new AbortController().signal
      );
      if (admission.outcome !== "declined") throw new Error("not declined");
      // SAFETY: declineOnce reads only `decline` and `tell` of the door here.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A faked door at the port's edge.
      await declineOnce(fakeDoor as never, message, admission);
      return admission;
    };
    // First a plain hello: the decline, which claims the window.
    expect(await run("hello")).not.toHaveProperty("heldPlace", true);
    expect(said).toHaveLength(1);
    // Then the sign-up page's hold, with its reference: kept, and said.
    expect(await run("Tell me when it opens (ref K7QF2M)")).toMatchObject({
      heldPlace: true,
    });
    expect(await database.select().from(waitlistEntries)).toHaveLength(1);
    expect(said).toHaveLength(2);
    expect(said[1]).toContain(fillName(plane, plane.copy.onboarding.placeHeld));
  });
});
