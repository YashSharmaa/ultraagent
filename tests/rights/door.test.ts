/**
 * What the door does with a request, before any gate and with no model. Who may use it matters
 * as much as what it says: a forwarded message or a file is not the person asking, a sender the
 * channel does not prove is not anyone, and someone else's thread is not where this happens.
 */
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { and, eq } from "drizzle-orm";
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
import type {
  ChannelEvent,
  ConversationRef,
  InboundAttachment,
  InboundMessage,
} from "@core/ports/channel";
import { eraseNoOption, eraseYesOption } from "@core/rights/requests";
import { conversationMessages } from "@db/schema/messaging";
import { readAuditKeyring } from "@db/services/audit/keys";
import { appendAuditEvent } from "@db/services/audit/ledger";
import { saveErasureReceipt } from "@db/services/rights";
import { consentRecords, rightsRequests } from "@db/schema/rights";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import { subjectHash } from "@shared/identity/subject-hash";
import { accessScopeForUser } from "@shared/identity/access-scope";
import { memoryDocuments } from "@db/schema/messaging";
import { freshDatabase } from "./fixtures";

const context = freshDatabase();
const { client, database } = context;

interface FarSide {
  readonly told: string[];
  readonly asked: { text: string; options: readonly { id: string }[] }[];
  readonly erasures: (string | undefined)[];
  asking: "native" | "blocked";
  /** A provider telling every send to wait this long. */
  waitMs: number;
}

const far = vi.hoisted((): FarSide => ({
  told: [],
  asked: [],
  erasures: [],
  asking: "native",
  waitMs: 0,
}));

const rate = (waitMs: number) => ({
  mode: "blocked",
  reason: "rate",
  retryAfter: new Date(Date.now() + waitMs).toISOString(),
});

vi.mock("@compose/door", () => ({
  openDoor: () =>
    Promise.resolve({
      tell: (_conversation: ConversationRef, text: string) => {
        if (far.waitMs > 0) return Promise.resolve([rate(far.waitMs)]);
        far.told.push(text);
        return Promise.resolve([{ mode: "native", id: "sent" }]);
      },
      ask: (
        _conversation: ConversationRef,
        text: string,
        options: readonly { id: string }[]
      ) => {
        if (far.waitMs > 0) return Promise.resolve(rate(far.waitMs));
        far.asked.push({ text, options });
        return Promise.resolve({ mode: "native", id: "asked" });
      },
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
  runDueErasures: (input: { readonly onlyId?: string }) => {
    far.erasures.push(input.onlyId);
    return Promise.resolve(1);
  },
  endWith: () => () => Promise.resolve(),
  receiptUrl: () => undefined,
}));

const { passRightsRequest, retryRightsAnswers } =
  await import("@agent/lib/rights/door");

const door = {
  ask: (
    _conversation: ConversationRef,
    text: string,
    options: readonly { id: string }[]
  ) => {
    if (far.waitMs > 0) return Promise.resolve(rate(far.waitMs));
    far.asked.push({ text, options });
    return Promise.resolve({ mode: far.asking });
  },
};

const conversationOf = (id: string): ConversationRef => ({
  channel: "simulator",
  conversationId: `thread-${id}`,
});

let senderId = "";
let eventCount = 0;

function aMessage(
  text: string,
  overrides: Partial<InboundMessage> = {}
): InboundMessage {
  eventCount += 1;
  return {
    type: "message.in",
    eventId: `event-${String(eventCount)}`,
    message: {
      conversation: conversationOf(senderId),
      messageId: `message-${String(eventCount)}`,
    },
    senderId,
    conversation: conversationOf(senderId),
    transport: "simulator",
    text,
    attachments: [],
    occurredAt: new Date().toISOString(),
    ...overrides,
  };
}

function aTap(optionId: string): Extract<ChannelEvent, { type: "choice.in" }> {
  eventCount += 1;
  return {
    type: "choice.in",
    eventId: `event-${String(eventCount)}`,
    message: {
      conversation: conversationOf(senderId),
      messageId: `message-${String(eventCount)}`,
    },
    senderId,
    conversation: conversationOf(senderId),
    transport: "simulator",
    optionId,
    occurredAt: new Date().toISOString(),
  };
}

const pass = (event: InboundMessage | ReturnType<typeof aTap>) =>
  passRightsRequest({
    // SAFETY: the door's two calls this path makes.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A faked door at the port's edge.
    door: door as never,
    event,
    // SAFETY: only reached by the mocked erasure, which ignores it.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Not read in this file.
    sender: (() => undefined) as never,
  });

async function run(event: Parameters<typeof pass>[0]) {
  const gate = await pass(event);
  if (gate.outcome === "handled") await gate.answer?.();
  return gate.outcome;
}

async function requestsOf() {
  return database
    .select()
    .from(rightsRequests)
    .where(eq(rightsRequests.subjectHash, subjectHash("simulator", senderId)));
}

beforeAll(async () => {
  await context.migrated();
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
});

beforeEach(async () => {
  far.told.length = 0;
  far.asked.length = 0;
  far.erasures.length = 0;
  far.asking = "native";
  far.waitMs = 0;
  eventCount += 1;
  senderId = `person-${String(eventCount)}`;
  const { identity } = await provisionChannelIdentity(database, {
    channel: "simulator",
    externalId: senderId,
    market: "dev",
    method: "channel_sender",
    syntheticEmail: `${senderId}@channel.invalid`,
  });
  await ensureConversation(database, {
    channel: "simulator",
    providerConversationId: `thread-${senderId}`,
    userId: identity.userId,
    market: "dev",
  });
});

afterAll(async () => {
  await client.close();
});

const aFile: InboundAttachment = {
  kind: "document",
  mediaType: "application/pdf",
  reference: "file-1",
};

describe("something the door does not read", () => {
  it.each([
    ["an ordinary message", () => aMessage("what's the weather")],
    ["a longer sentence", () => aMessage("delete everything in that folder")],
    [
      "a forwarded message, which is not them asking",
      () => aMessage("delete everything", { forwarded: true }),
    ],
    [
      "a caption on a file",
      () =>
        aMessage("delete everything", {
          attachments: [aFile],
        }),
    ],
    ["a typed DELETE with no question open", () => aMessage("DELETE")],
    ["a tap on someone else's option", () => aTap("something.else")],
  ])("passes %s on as usual, and writes nothing", async (_name, event) => {
    expect(await pass(event())).toEqual({ outcome: "pass" });
    expect(await requestsOf()).toEqual([]);
    expect(far.told).toEqual([]);
    expect(far.asked).toEqual([]);
  });

  it("passes on someone with no account, who has nothing to ask about", async () => {
    senderId = "nobody-yet";
    expect(await pass(aMessage("what do you know about me"))).toEqual({
      outcome: "pass",
    });
  });
});

describe("a plain request", () => {
  it("is answered, on the record, and put in no transcript", async () => {
    expect(await run(aMessage("What did you do?"))).toBe("handled");
    expect(far.told.join("\n")).toContain("My record shows");
    const [row] = await requestsOf();
    expect(row).toMatchObject({
      kind: "did",
      status: "closed",
      outcome: "answered",
    });
    expect(await database.select().from(conversationMessages)).toEqual([]);
  });

  it("happens once, whatever a provider repeats", async () => {
    const message = aMessage("what do you know about me");
    await run(message);
    await run(message);
    expect(far.told).toHaveLength(1);
    expect(await requestsOf()).toHaveLength(1);
  });
});

describe("what is said comes from the ledger", () => {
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
  const { keyring } = readAuditKeyring((name) => keys.get(name), false);

  const onTheLedger = (
    type: Parameters<typeof appendAuditEvent>[1]["type"],
    at: number,
    fields: Pick<
      Parameters<typeof appendAuditEvent>[1],
      "decision" | "reasonCode"
    > = {}
  ) =>
    appendAuditEvent(
      database,
      {
        type,
        actor: { kind: "agent" },
        subject: subjectHash("simulator", senderId),
        at,
        ...fields,
      },
      { keyring, now: Date.now }
    );

  it("does not say it finished something they said no to", async () => {
    const now = Date.now();
    await onTheLedger("approval.requested", now - 3000);
    await onTheLedger("action.irreversible_intent", now - 2000, {
      reasonCode: "confirm_commitment",
    });
    await onTheLedger("approval.denied", now - 1000, { decision: "declined" });
    await onTheLedger("action.irreversible_done", now, {
      decision: "rejected",
      reasonCode: "confirm_commitment",
    });
    await run(aMessage("what did you do"));
    const said = far.told.join("\n");
    expect(said).toContain("You said no to something I asked.");
    // Named by what its tool does (SXS2-C2-15): `confirm_commitment` books and pays, and a call
    // that books and pays is named for the money that would have moved.
    expect(said).toContain("Did not go ahead with a payment: you said no.");
    expect(said).not.toContain("Finished something");
    expect(said).not.toContain("Made a payment for you.");
  });

  it("does say so when it did", async () => {
    await onTheLedger("action.irreversible_done", Date.now(), {
      decision: "completed",
    });
    await run(aMessage("what did you do"));
    expect(far.told.join("\n")).toContain(
      "Finished something that can't be undone."
    );
  });

  it("reads a reminder as one they set", async () => {
    await onTheLedger("send.proactive", Date.now(), {
      reasonCode: "reminder",
    });
    await run(aMessage("what did you do"));
    const said = far.told.join("\n");
    expect(said).toContain("Set out to send you a reminder you set.");
    expect(said).not.toContain("without being asked");
  });

  it("folds what every model call leaves, so what they meant stays on the page", async () => {
    const now = Date.now();
    await onTheLedger("approval.granted", now - 100_000);
    /* oxlint-disable eslint/no-await-in-loop -- One chain, in order. */
    for (let turn = 0; turn < 30; turn += 1) {
      await onTheLedger("policy.exception_used", now - turn * 1000);
    }
    /* oxlint-enable eslint/no-await-in-loop */
    await run(aMessage("what did you do"));
    const said = far.told.join("\n");
    expect(said).toContain("You approved something.");
    expect(said.match(/named exception/gu)).toHaveLength(1);
    expect(said).toContain("30 times");
  });

  it("reports a row nobody really did, because the ledger says so", async () => {
    await onTheLedger("send.third_party", Date.now());
    await run(aMessage("what did you do"));
    expect(far.told.join("\n")).toContain(
      "Sent a message to someone else for you."
    );
  });

  it("reports nothing it has no row for", async () => {
    await run(aMessage("what did you do"));
    expect(far.told.join("\n")).toContain("My record shows nothing");
  });

  it("does not read anyone else's", async () => {
    await onTheLedger("send.third_party", Date.now());
    senderId = "someone-else";
    await provisionChannelIdentity(database, {
      channel: "simulator",
      externalId: senderId,
      market: "dev",
      method: "channel_sender",
      syntheticEmail: "someone-else@channel.invalid",
    });
    await run(aMessage("what did you do"));
    expect(far.told.join("\n")).not.toContain("Sent a message");
  });

  it("counts what was passed on in the past year when they ask what we know, and not before it", async () => {
    await onTheLedger("send.third_party", Date.now() - 2 * 86_400_000);
    await onTheLedger("send.third_party", Date.now() - 86_400_000);
    await onTheLedger("send.proactive", Date.now());
    await run(aMessage("my full record"));
    expect(far.told.join("\n")).toContain(
      "passed on something of yours 2 times"
    );
  });

  it("leaves that line out when nothing was", async () => {
    await run(aMessage("my full record"));
    expect(far.told.join("\n")).not.toContain("passed on");
  });

  it("says what is remembered as said to them, with nothing about a market or a number", async () => {
    const [{ userId } = { userId: "" }] = await client
      .query<{ userId: string }>(
        `SELECT user_id AS "userId" FROM channel_identities WHERE external_id = $1`,
        [senderId]
      )
      .then((result) => result.rows);
    const { workspaceId } = accessScopeForUser(`better-auth:${userId}`);
    await database.insert(memoryDocuments).values({
      key: `doc-remember-${senderId}`,
      workspaceId,
      content:
        "<!-- eve-memory-file-v1 lastAllocatedIndex=1 -->\n0: The user's dog is called Biscuit.\n1: User prefers window seats.",
    });
    await run(aMessage("what do you remember about me?"));
    const said = far.told.join("\n");
    expect(said).toContain("your dog is called Biscuit");
    expect(said).toContain("you prefer window seats");
    expect(said).not.toContain("0.");
    expect(said).not.toContain("user");
    far.told.length = 0;
    await run(aMessage("my full record"));
    const whole = far.told.join("\n");
    expect(whole).toContain("Here's what I hold about you.");
    expect(whole).toContain("your dog is called Biscuit");
    expect(whole).not.toContain("your market");
    expect(whole).not.toContain("The user");
  });

  it("answers what they asked in a line, and says how to ask for the rest", async () => {
    await run(aMessage("what do you remember about me?"));
    const said = far.told.join("\n");
    expect(said).toContain("my full record");
    expect(said).not.toContain("Here's what I hold");
    expect(said).not.toContain("your market");
    expect(said.split("\n").length).toBeLessThanOrEqual(3);
    const [row] = await requestsOf();
    expect(row).toMatchObject({
      kind: "know",
      status: "closed",
      outcome: "answered",
    });
  });
});

describe("delete everything", () => {
  it("asks, with a word to type and a button only to keep it, and deletes nothing", async () => {
    await run(aMessage("delete everything"));
    expect(far.asked).toHaveLength(1);
    expect(far.asked[0]?.text).toContain("Reply DELETE");
    // One stray tap must never be enough (LPL1): no button says yes.
    expect(far.asked[0]?.options.map(({ id }) => id)).toEqual([eraseNoOption]);
    const [row] = await requestsOf();
    expect(row).toMatchObject({ kind: "erase", status: "asked" });
    expect(far.erasures).toEqual([]);
  });

  it("does not count asking again as the yes", async () => {
    await run(aMessage("delete everything"));
    await run(aMessage("delete everything"));
    expect(far.erasures).toEqual([]);
    expect(far.asked).toHaveLength(2);
  });

  it("does not go ahead on a tap of an older prompt's yes, and says what to type (LPL1)", async () => {
    await run(aMessage("delete everything"));
    expect(await run(aTap(eraseYesOption))).toBe("handled");
    const [row] = await requestsOf();
    expect(row?.status).toBe("asked");
    expect(far.erasures).toEqual([]);
    expect(far.told.join("\n")).toContain("Reply DELETE");
  });

  it("goes ahead on a typed DELETE, with the question open", async () => {
    await run(aMessage("delete everything"));
    await run(aMessage("DELETE"));
    const [row] = await requestsOf();
    expect(row?.status).toBe("approved");
    expect(far.erasures).toEqual([row?.id]);
    expect(far.told.join("\n")).toContain("deleting it now");
  });

  it("does not take a DELETE written before the question reached them (LPL1)", async () => {
    await run(aMessage("delete everything"));
    const early = new Date(Date.now() - 60_000).toISOString();
    expect(await run(aMessage("DELETE", { occurredAt: early }))).toBe(
      "handled"
    );
    expect(far.erasures).toEqual([]);
    expect((await requestsOf())[0]?.status).toBe("asked");
    expect(far.told.join("\n")).toContain("Reply DELETE");
    // Their DELETE once it has reached them still goes ahead.
    await run(aMessage("DELETE"));
    expect(far.erasures).toHaveLength(1);
  });

  it("does not take a DELETE while the question is still held by the provider (LPL1)", async () => {
    far.waitMs = 60_000;
    await run(aMessage("delete everything"));
    far.waitMs = 0;
    await run(aMessage("DELETE"));
    expect(far.erasures).toEqual([]);
    expect((await requestsOf())[0]?.status).toBe("asked");
    // Once the question has gone, their DELETE goes ahead.
    await retryRightsAnswers(Date.now() + 61_000);
    expect(far.asked).toHaveLength(1);
    await run(aMessage("DELETE"));
    expect(far.erasures).toHaveLength(1);
  });

  it("does not go ahead on a plain yes", async () => {
    await run(aMessage("delete everything"));
    expect(await pass(aMessage("yes"))).toEqual({ outcome: "pass" });
    expect(far.erasures).toEqual([]);
  });

  it("closes on a no, and tells them nothing went", async () => {
    await run(aMessage("delete everything"));
    await run(aTap(eraseNoOption));
    const [row] = await requestsOf();
    expect(row).toMatchObject({ status: "closed", outcome: "cancelled" });
    expect(far.told.join("\n")).toContain("nothing was deleted");
    expect(far.erasures).toEqual([]);
  });

  it("says it has lapsed when the yes comes too late", async () => {
    await run(aMessage("delete everything"));
    await database
      .update(rightsRequests)
      .set({ openedAt: new Date(Date.now() - 2 * 60 * 60 * 1000) })
      .where(
        eq(rightsRequests.subjectHash, subjectHash("simulator", senderId))
      );
    await run(aTap(eraseYesOption));
    expect(far.told.join("\n")).toContain("has expired");
    expect(far.erasures).toEqual([]);
  });

  it("is not left waiting when nobody heard the question", async () => {
    far.asking = "blocked";
    await run(aMessage("delete everything"));
    const [row] = await requestsOf();
    expect(row).toMatchObject({ status: "closed", outcome: "not_asked" });
  });

  describe("when they say anything else", () => {
    const stillOpen = async () =>
      (await requestsOf()).filter((row) => row.status === "asked");

    it.each([
      "actually never mind, keep it all",
      "no",
      "keep it",
      "never mind",
      "don't delete anything",
    ])("%s keeps it, with no model, and says so", async (said) => {
      await run(aMessage("delete everything"));
      expect(await run(aMessage(said))).toBe("handled");
      expect(await stillOpen()).toEqual([]);
      const [row] = await requestsOf();
      expect(row).toMatchObject({ status: "closed", outcome: "cancelled" });
      expect(far.told.join("\n")).toContain("nothing was deleted");
    });

    it.each(["delete", "DELETE", "delete it", "yes delete"])(
      "a later %s then erases nothing",
      async (later) => {
        await run(aMessage("delete everything"));
        await run(aMessage("actually never mind, keep it all"));
        expect(await pass(aMessage(later))).toEqual({ outcome: "pass" });
        expect(far.erasures).toEqual([]);
      }
    );

    it("something else entirely keeps it too, and goes on to a model", async () => {
      await run(aMessage("delete everything"));
      expect(await pass(aMessage("what's the weather in lisbon"))).toEqual({
        outcome: "pass",
      });
      expect(await stillOpen()).toEqual([]);
      // Nothing holds up what they asked, so they hear this beside it.
      await vi.waitFor(() => {
        expect(far.told.join("\n")).toContain("nothing was deleted");
      });
      expect(await pass(aMessage("delete"))).toEqual({ outcome: "pass" });
      expect(far.erasures).toEqual([]);
    });

    it("a file, a forward or another request keeps it too", async () => {
      await run(aMessage("delete everything"));
      await pass(aMessage("look", { attachments: [aFile] }));
      expect(await stillOpen()).toEqual([]);
      await run(aMessage("delete everything"));
      await pass(aMessage("delete", { forwarded: true }));
      expect(await stillOpen()).toEqual([]);
      await run(aMessage("delete everything"));
      await run(aMessage("what did you do"));
      expect(await stillOpen()).toEqual([]);
    });

    it("a sender the channel does not prove cannot close it", async () => {
      await run(aMessage("delete everything"));
      await pass(aMessage("never mind", { transport: "sms" }));
      expect(await stillOpen()).toHaveLength(1);
    });

    it("asking twice and then saying no leaves nothing to say yes to", async () => {
      await run(aMessage("delete everything"));
      await run(aMessage("delete everything"));
      await run(aTap(eraseNoOption));
      expect(await stillOpen()).toEqual([]);
      expect(await pass(aMessage("delete"))).toEqual({ outcome: "pass" });
      expect(far.erasures).toEqual([]);
    });

    it("the word that answers it still answers it", async () => {
      await run(aMessage("delete everything"));
      await run(aMessage("delete"));
      expect(far.erasures).toHaveLength(1);
    });

    it("a delete it to a line of ours sent after the question erases nothing, keeps it, and goes on (LPZ1)", async () => {
      await run(aMessage("delete everything"));
      const [identity] = await database
        .select({ userId: rightsRequests.userId })
        .from(rightsRequests)
        .where(
          eq(rightsRequests.subjectHash, subjectHash("simulator", senderId))
        );
      const conversationId = await ensureConversation(database, {
        channel: "simulator",
        providerConversationId: `thread-${senderId}`,
        userId: identity?.userId ?? "",
        market: "dev",
      });
      // A reminder of theirs, or a draft, reaches them after the question.
      await database.insert(conversationMessages).values({
        conversationId,
        direction: "out",
        channel: "simulator",
        body: "Your draft to Sam is ready. Send it, change it, or delete it?",
        status: "sent",
        idempotencyKey: `turn-later-${senderId}:text:0`,
        turnKey: `turn-later-${senderId}`,
        createdAt: new Date(Date.now() + 1000),
      });
      expect(await pass(aMessage("delete it"))).toEqual({ outcome: "pass" });
      expect(far.erasures).toEqual([]);
      expect(await stillOpen()).toEqual([]);
      await vi.waitFor(() => {
        expect(far.told.join("\n")).toContain("nothing was deleted");
      });
    });
  });

  describe("when a provider says to wait", () => {
    it("holds the question, and asks it when the wait is over", async () => {
      far.waitMs = 60_000;
      await run(aMessage("delete everything"));
      const [row] = await requestsOf();
      expect(row).toMatchObject({ status: "asked", askedAs: "erase" });
      expect(row?.retryAt).toBeInstanceOf(Date);
      expect(far.asked).toEqual([]);
      far.waitMs = 0;
      expect(await retryRightsAnswers(Date.now())).toBe(0);
      expect(await retryRightsAnswers(Date.now() + 61_000)).toBe(1);
      expect(far.asked).toHaveLength(1);
      expect((await requestsOf())[0]?.retryAt).toBeNull();
    });

    it("answers what they asked once it can, from the record then", async () => {
      far.waitMs = 60_000;
      await run(aMessage("what did you do"));
      expect((await requestsOf())[0]).toMatchObject({
        status: "running",
        askedAs: "did",
      });
      far.waitMs = 0;
      await retryRightsAnswers(Date.now() + 61_000);
      expect(far.told.join("\n")).toContain("My record shows nothing");
      expect((await requestsOf())[0]).toMatchObject({
        status: "closed",
        outcome: "answered",
        retryAt: null,
      });
    });

    it("sends a new export link, with no token left waiting on the row", async () => {
      far.waitMs = 60_000;
      await run(aMessage("export my data"));
      const held = (await requestsOf())[0];
      expect(held).toMatchObject({ status: "running", askedAs: "export" });
      expect(JSON.stringify(held)).not.toContain("/rights/export/");
      far.waitMs = 0;
      await retryRightsAnswers(Date.now() + 61_000);
      expect(far.told.join("\n")).toContain("/rights/export/");
      expect((await requestsOf())[0]?.retryAt).toBeNull();
    });

    it("waits again if it is told to, and one person's turn comes once", async () => {
      far.waitMs = 60_000;
      await run(aMessage("what did you do"));
      await retryRightsAnswers(Date.now() + 61_000);
      expect(far.told).toEqual([]);
      expect((await requestsOf())[0]?.retryAt).toBeInstanceOf(Date);
    });
  });

  it("runs once on two DELETEs", async () => {
    await run(aMessage("delete everything"));
    await run(aMessage("DELETE"));
    await run(aMessage("DELETE"));
    expect(far.erasures).toHaveLength(1);
  });
});

describe("asking for a deletion's receipt (decision Y2)", () => {
  const receiptId = "6f4e1c9a-2222-4a2b-8c3d-0123456789ab";

  /** Someone whose account has gone, with only the closed request and its receipt left. */
  async function aDeletionWithAReceipt() {
    eventCount += 1;
    senderId = `gone-${String(eventCount)}`;
    await saveErasureReceipt(database, {
      id: receiptId,
      body: {
        version: 1,
        id: receiptId,
        requestedAt: "2026-11-08T10:00:00.000Z",
        completedAt: "2026-11-08T10:00:05.000Z",
        market: "dev",
        deleted: [{ class: "messages", count: 4 }],
        held: [
          { kind: "ledger", until: "2031-11-08", linkedUntil: "2026-11-08" },
        ],
        outside: [{ vendor: "OpenAI", days: 30 }],
        channel: "simulator",
        incomplete: [],
        elsewhere: [],
      },
      keyId: "key-1",
      signature: "sig",
      keepUntil: new Date(Date.now() + 864e5),
    });
    await client.query(
      `INSERT INTO rights_requests (kind, status, outcome, subject_hash, channel, market, due_words, target_at, closed_at, receipt_id, keep_until)
       VALUES ('erase', 'closed', 'completed', $1, 'simulator', 'dev', 'soon', now(), now(), $2, now() + interval '1 day')`,
      [subjectHash("simulator", senderId), receiptId]
    );
  }

  it("sends all of it, with the id and key to check it by, to whoever it was for", async () => {
    await aDeletionWithAReceipt();
    expect(await run(aMessage("send my receipt"))).toBe("handled");
    const said = far.told.join("\n");
    // What others hold, from the receipt's own periods, naming none of them (LPW1).
    expect(said).toContain(
      "Service providers I use delete their copies on their own schedules, within 30 days at most."
    );
    expect(said).not.toContain("OpenAI");
    expect(said).toContain(`Receipt ${receiptId}, signed by key key-1.`);
    expect(said).toContain("until 2031-11-08");
  });

  it("passes on someone with none, whose receipt is a shop's", async () => {
    expect(await run(aMessage("send me my receipt"))).toBe("pass");
    expect(far.told).toEqual([]);
  });
});

describe("a health withdrawal", () => {
  it("holds at once and takes out what reads as one, leaving the rest", async () => {
    const [{ userId } = { userId: "" }] = await client
      .query<{ userId: string }>(
        `SELECT user_id AS "userId" FROM channel_identities WHERE external_id = $1`,
        [senderId]
      )
      .then(({ rows }) => rows);
    const { workspaceId } = accessScopeForUser(`better-auth:${userId}`);
    await database.insert(memoryDocuments).values({
      key: `doc-${senderId}`,
      workspaceId,
      content:
        "<!-- eve-memory-file-v1 lastAllocatedIndex=2 -->\n1: i have asthma and carry an inhaler\n2: likes figs",
    });
    expect(await run(aMessage("forget my health details"))).toBe("handled");
    const [document] = await database
      .select({ content: memoryDocuments.content })
      .from(memoryDocuments)
      .where(eq(memoryDocuments.workspaceId, workspaceId));
    expect(document?.content).not.toContain("asthma");
    expect(document?.content).toContain("figs");
    const rows = await database
      .select()
      .from(consentRecords)
      .where(
        and(
          eq(consentRecords.subjectHash, subjectHash("simulator", senderId)),
          eq(consentRecords.scope, "health_facts")
        )
      );
    expect(rows).toEqual([
      expect.objectContaining({
        action: "withdrawn",
        source: "natural_language",
      }),
    ]);
  });
});
