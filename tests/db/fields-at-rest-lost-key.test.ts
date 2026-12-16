/**
 * A value sealed under a key this deployment no longer has (decision DAR13): a backup restored
 * after a rotation, a previous key dropped before the pass was done with it, or a value changed
 * since it was sealed. It is that row's own loss and never the query's: a deletion, a retention
 * batch, the end of incognito, a forget, a search, an export and the sweeps across everyone all
 * finish, none of them shows it as words, and a read through the column still fails closed. On
 * real SQL, with made-up people and words, and keys built at run time.
 */
import { generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import type { RetentionFloor } from "@core/rights/retention";
import { agentMailSent, filedItems } from "@db/schema/agent-mail";
import { conversationMessages, deferredWords } from "@db/schema/messaging";
import { incognitoWindows, statutoryHolds } from "@db/schema/rights";
import {
  FieldUnopenedError,
  fieldKeysOf,
  sealFieldWith,
} from "@db/sealing/cipher";
import { sealedJsonText, sealedPartsText } from "@db/sealing/columns";
import {
  fileItem,
  forgetFiledSince,
  forgetInFiledItems,
  listUnnotifiedFiled,
  markFiledNotified,
  stripUntoldReplyWords,
} from "@db/services/agent-mail";
import {
  openDetail,
  readAuditKeyring,
  unwrapSubjectKeys,
} from "@db/services/audit/keys";
import { eraseSubjectRows } from "@db/services/erasure";
import {
  beginMadeFileSend,
  copiesOfMadeFiles,
  createMadeFile,
  settleOpenSends,
} from "@db/services/files";
import { forgetMessagesSince, forgetWords } from "@db/services/forgetting";
import { deleteIncognitoRows } from "@db/services/incognito";
import { searchOwnMessages } from "@db/services/message-search";
import {
  claimDeferredOutbound,
  deferOutboundMessage,
  listDueDeferred,
  listExpiredDeferredClaims,
  reserveOutboundMessage,
} from "@db/services/messaging";
import { purgeMessagesBatch } from "@db/services/retention";
import { readExportRows } from "@db/services/rights";
import { aPersonWhoUsedEverything, freshDatabase } from "../rights/fixtures";

const context = freshDatabase();
const { client, database } = context;

/** A key this deployment does not have, and so the keys anything sealed under it needs. */
const lostKeys = fieldKeysOf(randomBytes(32).toString("base64"), undefined);

const { privateKey } = generateKeyPairSync("ed25519");
const { keyring } = readAuditKeyring(
  (name) =>
    ({
      AUDIT_MASTER_KEY: randomBytes(32).toString("base64"),
      AUDIT_SIGNING_KEY: privateKey
        .export({ format: "der", type: "pkcs8" })
        .subarray(-32)
        .toString("base64"),
    })[name],
  false
);

const floor = {
  class: "messages",
  days: 365,
  obligation: "in-dpdp/r8-3",
  basis: "A research reading.",
} satisfies RetentionFloor;

const dayMs = 24 * 60 * 60 * 1000;
let serial = 0;

beforeAll(async () => {
  await context.migrated();
});

afterAll(async () => {
  await client.close();
});

async function aPerson(market = "us") {
  serial += 1;
  return aPersonWhoUsedEverything(context, {
    externalId: `lost-${String(serial)}`,
    word: `word${String(serial)}`,
    market,
  });
}

/** A message whose words were sealed under the lost key, written as the database keeps it. */
async function aLostMessage(
  conversationId: string,
  input: { readonly agoMs?: number; readonly direction?: "in" | "out" } = {}
) {
  const stored = sealFieldWith(
    lostKeys,
    "conversation_messages.body",
    "words nobody can open now"
  );
  const { rows } = await client.query<{ id: string }>(
    `INSERT INTO conversation_messages (conversation_id, channel, direction, body, status, created_at)
     VALUES ($1, 'simulator', $2, $3, $4, now() - ($5::text || ' milliseconds')::interval) RETURNING id::text AS id`,
    [
      conversationId,
      input.direction ?? "in",
      stored,
      (input.direction ?? "in") === "in" ? "received" : "sent",
      String(input.agoMs ?? 0),
    ]
  );
  const id = rows[0]?.id;
  if (id === undefined) throw new Error("No message was written.");
  return { id: BigInt(id), stored };
}

/** One of theirs in the clear, kept before sealing began, written as the database keeps it. */
async function aClearMessage(conversationId: string, body: string, agoMs = 0) {
  const { rows } = await client.query<{ id: string }>(
    `INSERT INTO conversation_messages (conversation_id, channel, direction, body, status, created_at)
     VALUES ($1, 'simulator', 'in', $2, 'received', now() - ($3::text || ' milliseconds')::interval) RETURNING id::text AS id`,
    [conversationId, body, String(agoMs)]
  );
  return BigInt(rows[0]?.id ?? "0");
}

async function messagesOf(conversationId: string) {
  const { rows } = await client.query<{ id: string }>(
    "SELECT id::text AS id FROM conversation_messages WHERE conversation_id = $1 ORDER BY id",
    [conversationId]
  );
  return rows.map((row) => BigInt(row.id));
}

describe("a value no key opens (DAR13)", () => {
  it("still fails closed when read through its column", async () => {
    const person = await aPerson();
    const lost = await aLostMessage(person.conversationId);
    await expect(
      database
        .select({ body: conversationMessages.body })
        .from(conversationMessages)
        .where(eq(conversationMessages.id, lost.id))
    ).rejects.toThrow(FieldUnopenedError);
  });
});

describe("a deletion with such a message among theirs", () => {
  it("takes everything of theirs, the lost message too, and opens no words with no floor", async () => {
    const person = await aPerson();
    await aLostMessage(person.conversationId);
    const counts = await eraseSubjectRows(database, {
      userId: person.userId,
      workspaceId: person.workspaceId,
      subjectHashes: [person.subject],
      market: "us",
      now: new Date(),
      messageFloor: undefined,
      traceFloor: undefined,
      keyring,
    });
    expect(counts.messages).toBe(2);
    expect(counts.sealed).toBe(0);
    expect(await messagesOf(person.conversationId)).toEqual([]);
  });

  it("under a floor, keeps the lost message in its hold as it was stored, never as words", async () => {
    const person = await aPerson("in");
    const lost = await aLostMessage(person.conversationId);
    const counts = await eraseSubjectRows(database, {
      userId: person.userId,
      workspaceId: person.workspaceId,
      subjectHashes: [person.subject],
      market: "in",
      now: new Date(),
      messageFloor: floor,
      traceFloor: undefined,
      keyring,
    });
    expect(counts.sealed).toBe(2);
    expect(await messagesOf(person.conversationId)).toEqual([]);
    if (!keyring) throw new Error("No ledger keys.");
    const held = await database
      .select()
      .from(statutoryHolds)
      .where(eq(statutoryHolds.subjectHash, person.subject));
    const opened = held.map((hold) =>
      z
        .object({
          body: z.string().optional(),
          sealedBody: z.string().optional(),
        })
        .parse(
          JSON.parse(
            openDetail(
              unwrapSubjectKeys(keyring, hold.id, hold.wrappedKey).data,
              hold.id,
              hold.ciphertext
            )
          )
        )
    );
    expect(opened).toEqual(
      expect.arrayContaining([
        { sealedBody: lost.stored },
        { body: `said word${String(serial)}` },
      ])
    );
    expect(JSON.stringify(opened)).not.toContain("words nobody can open now");
  });
});

describe("retention with such a message at the head of the batch", () => {
  it("takes it and everyone else's past their time, and holds nobody up", async () => {
    const owner = await aPerson();
    const other = await aPerson();
    const lost = await aLostMessage(owner.conversationId, {
      agoMs: 400 * dayMs,
    });
    const old = await aClearMessage(
      other.conversationId,
      "another person's old line",
      400 * dayMs
    );
    const recent = await aClearMessage(other.conversationId, "a line of today");
    const now = new Date();
    const taken = await purgeMessagesBatch(database, {
      market: "us",
      before: new Date(now.getTime() - 365 * dayMs),
      floor: undefined,
      keyring: undefined,
      heldUsers: [],
      now,
      limit: 50,
    });
    expect(taken.taken).toBeGreaterThanOrEqual(2);
    const left = await database
      .select({ id: conversationMessages.id })
      .from(conversationMessages)
      .where(inArray(conversationMessages.id, [lost.id, old, recent]));
    expect(left.map((row) => row.id)).toEqual([recent]);
  });

  it("under a floor, holds the lost one as it was stored and still takes the batch", async () => {
    const owner = await aPerson("in");
    const lost = await aLostMessage(owner.conversationId, {
      agoMs: 100 * dayMs,
    });
    const now = new Date();
    const taken = await purgeMessagesBatch(database, {
      market: "in",
      before: new Date(now.getTime() - 30 * dayMs),
      floor,
      keyring,
      heldUsers: [],
      now,
      limit: 50,
    });
    expect(taken.sealed).toBeGreaterThanOrEqual(1);
    expect(await messagesOf(owner.conversationId)).not.toContain(lost.id);
  });
});

describe("the end of incognito with such a message in the window", () => {
  it("takes it with the window's words", async () => {
    const person = await aPerson();
    // The window starts after what they said before it, which stays.
    await new Promise((resolve) => {
      setTimeout(resolve, 10);
    });
    const since = new Date();
    await database.insert(incognitoWindows).values({
      conversationId: person.conversationId,
      userId: person.userId,
      subjectHash: person.subject,
      startedAt: since,
    });
    const before = await messagesOf(person.conversationId);
    await aLostMessage(person.conversationId);
    await aClearMessage(person.conversationId, "said in incognito");
    const ended = await deleteIncognitoRows(database, {
      conversationId: person.conversationId,
      userId: person.userId,
      subjectHash: person.subject,
      market: "us",
      since,
      now: new Date(),
      floor: undefined,
      keyring: undefined,
    });
    expect(ended.counts.messages).toBe(2);
    expect(await messagesOf(person.conversationId)).toEqual(before);
  });
});

describe("a forget with such a message among theirs", () => {
  it("forgets what it names in the rest, and takes the one it cannot read whole", async () => {
    const person = await aPerson();
    const named = await aClearMessage(
      person.conversationId,
      "remind me Meera lands at 6"
    );
    const lost = await aLostMessage(person.conversationId);
    const kept = await aClearMessage(person.conversationId, "and book a cab");
    const forgotten = await forgetWords(database, {
      userId: person.userId,
      workspaceId: person.workspaceId,
      terms: ["Meera"],
      keepTranscript: false,
    });
    expect(forgotten.messages).toBe(2);
    const left = await messagesOf(person.conversationId);
    expect(left).not.toContain(lost.id);
    const read = await database
      .select({ id: conversationMessages.id, body: conversationMessages.body })
      .from(conversationMessages)
      .where(inArray(conversationMessages.id, [named, kept]))
      .orderBy(conversationMessages.id);
    expect(read.map((row) => row.body).join("\n")).not.toContain("Meera");
    expect(read.at(-1)?.body).toBe("and book a cab");
  });
});

describe("a stretch's forget with such a message among theirs (SXR9)", () => {
  /** One of theirs a turn has taken up, in the clear, as the database keeps it. */
  async function aTakenMessage(
    conversationId: string,
    body: string,
    agoMs = 0
  ) {
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO conversation_messages (conversation_id, channel, direction, body, status, claim_key, created_at)
       VALUES ($1, 'simulator', 'in', $2, 'received', 'turn-taken', now() - ($3::text || ' milliseconds')::interval) RETURNING id::text AS id`,
      [conversationId, body, String(agoMs)]
    );
    return BigInt(rows[0]?.id ?? "0");
  }

  it("takes it whole with what it names, counts it, and the stretch goes on", async () => {
    const person = await aPerson();
    const before = await aTakenMessage(
      person.conversationId,
      "Meera from before the stretch",
      5 * 60_000
    );
    const from = new Date(Date.now() - 60_000);
    const lost = await aLostMessage(person.conversationId, {
      direction: "out",
    });
    const named = await aTakenMessage(
      person.conversationId,
      "remind me Meera lands at 6"
    );
    const kept = await aTakenMessage(person.conversationId, "and book a cab");
    const gone = await forgetMessagesSince(database, {
      userId: person.userId,
      from,
      terms: ["Meera"],
      askingTurnKey: undefined,
    });
    expect(gone).toBe(2);
    const left = await messagesOf(person.conversationId);
    expect(left).not.toContain(lost.id);
    expect(left).not.toContain(named);
    expect(left).toEqual(expect.arrayContaining([before, kept]));
  });
});

describe("a forget with a held send whose words no key opens (SXR14)", () => {
  /** A reply of ours held to go: its row's words clear, what it would send under the lost key. */
  async function aHeldSendLost(conversationId: string, key: string) {
    const id = await reserveOutboundMessage(database, {
      conversationId,
      channel: "simulator",
      idempotencyKey: key,
      body: "held",
    });
    if (id === undefined) throw new Error("No row was reserved.");
    const due = {
      retryAt: new Date(Date.now() + 60_000).toISOString(),
      firstDeferredAt: new Date(Date.now() - 60_000).toISOString(),
      landedIds: [],
    };
    await deferOutboundMessage(database, id, {
      ...due,
      bubbles: ["held"],
    });
    await client.query(
      "UPDATE conversation_messages SET deferred = $1::jsonb WHERE id = $2",
      [
        sealedPartsText(
          lostKeys,
          "conversation_messages.deferred",
          deferredWords,
          JSON.stringify({ ...due, bubbles: ["words nobody can open now"] })
        ),
        String(id),
      ]
    );
    return id;
  }

  it("forget X takes it whole with what it names, counts it, and finishes", async () => {
    const person = await aPerson();
    const named = await aClearMessage(
      person.conversationId,
      "remind me Meera lands at 6"
    );
    const lost = await aHeldSendLost(person.conversationId, "held:lost:topic");
    const forgotten = await forgetWords(database, {
      userId: person.userId,
      workspaceId: person.workspaceId,
      terms: ["Meera"],
      keepTranscript: false,
    });
    expect(forgotten.messages).toBe(2);
    const left = await messagesOf(person.conversationId);
    expect(left).not.toContain(lost);
    expect(left).toContain(named);
  });

  it("a stretch's forget with words takes it whole, counts it, and the stretch goes on", async () => {
    const person = await aPerson();
    const from = new Date(Date.now() - 60_000);
    const lost = await aHeldSendLost(person.conversationId, "held:lost:since");
    const gone = await forgetMessagesSince(database, {
      userId: person.userId,
      from,
      terms: ["Meera"],
      askingTurnKey: undefined,
    });
    expect(gone).toBe(1);
    expect(await messagesOf(person.conversationId)).not.toContain(lost);
  });
});

describe("a search with such a message among theirs", () => {
  it("finds the others and passes over it, never as words", async () => {
    const person = await aPerson();
    await aClearMessage(person.conversationId, "where was that Thai place");
    await aLostMessage(person.conversationId);
    const hits = await searchOwnMessages(database, {
      userId: person.userId,
      terms: ["thai"],
      limit: 5,
    });
    expect(hits.map((hit) => hit.body)).toEqual(["where was that Thai place"]);
    // What came after it is the lost one, so it brings nothing rather than failing.
    expect(hits[0]?.next).toBeUndefined();
  });
});

describe("an export with such a message among theirs", () => {
  it("lists it with when and where, its words null and marked, and the rest as ever", async () => {
    const person = await aPerson();
    await aLostMessage(person.conversationId);
    const rows = await readExportRows(database, {
      workspaceId: person.workspaceId,
      threadIds: [person.conversationId],
    });
    expect(rows.messages).toHaveLength(2);
    expect(rows.messages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ body: `said word${String(serial)}` }),
        expect.objectContaining({
          body: null,
          unreadable: true,
          direction: "in",
          channel: "simulator",
        }),
      ])
    );
  });
});

describe("the sweeps of held sends, with one whose words no key opens", () => {
  async function aHeldSend(conversationId: string, key: string) {
    const id = await reserveOutboundMessage(database, {
      conversationId,
      channel: "simulator",
      idempotencyKey: key,
      body: "held",
    });
    if (id === undefined) throw new Error("No row was reserved.");
    await deferOutboundMessage(database, id, {
      retryAt: new Date(Date.now() - 1000).toISOString(),
      firstDeferredAt: new Date(Date.now() - 60_000).toISOString(),
      bubbles: ["Your table at Tavo is held for 8."],
      landedIds: [],
      inboundId: "42",
    });
    return id;
  }

  async function loseItsWords(id: bigint) {
    const stored = sealedPartsText(
      lostKeys,
      "conversation_messages.deferred",
      deferredWords,
      JSON.stringify({
        retryAt: new Date(Date.now() - 1000).toISOString(),
        firstDeferredAt: new Date(Date.now() - 60_000).toISOString(),
        bubbles: ["words nobody can open now"],
        landedIds: [],
        inboundId: "42",
        traceId: "trace-lost",
      })
    );
    await client.query(
      "UPDATE conversation_messages SET deferred = $1::jsonb WHERE id = $2",
      [stored, String(id)]
    );
  }

  it("lists the one it cannot read apart, with its codes, and the rest as ever", async () => {
    const person = await aPerson();
    const lost = await aHeldSend(person.conversationId, "lost:held");
    const fine = await aHeldSend(person.conversationId, "fine:held");
    await loseItsWords(lost);
    const due = await listDueDeferred(database, { now: Date.now(), limit: 50 });
    expect(due.held.map((row) => row.id)).toContain(fine);
    expect(due.held.map((row) => row.id)).not.toContain(lost);
    expect(due.held.find((row) => row.id === fine)?.deferred?.bubbles).toEqual([
      "Your table at Tavo is held for 8.",
    ]);
    const gone = due.lost.find((row) => row.id === lost);
    expect(gone).toMatchObject({
      idempotencyKey: "lost:held",
      inboundId: "42",
      traceId: "trace-lost",
    });
    expect(gone?.why).toBeInstanceOf(FieldUnopenedError);
    expect(
      due.lost.flatMap((row) => Object.values(row).map(String)).join(" ")
    ).not.toContain("words nobody can open now");

    // And so does the sweep of claims nobody finished.
    expect(await claimDeferredOutbound(database, lost)).toBe(true);
    expect(await claimDeferredOutbound(database, fine)).toBe(true);
    const expired = await listExpiredDeferredClaims(database, {
      claimedBefore: new Date(Date.now() + 60_000),
      limit: 50,
    });
    expect(expired.held.map((row) => row.id)).toContain(fine);
    expect(expired.lost.map((row) => row.id)).toEqual([lost]);
  });
});

/** A filing whose facts were sealed under the lost key, written as the database keeps it. */
async function aLostFiling(userId: string, sourceId: string, agoMs = 0) {
  const { rows } = await client.query<{ id: string }>(
    `INSERT INTO filed_items (user_id, kind, source_id, facts, received_at, expires_at, created_at)
     VALUES ($1, 'reply', $2, $3::jsonb, now(), now() + interval '1 day', now() - ($4::text || ' milliseconds')::interval) RETURNING id::text AS id`,
    [
      userId,
      sourceId,
      sealedJsonText(
        lostKeys,
        "filed_items.facts",
        JSON.stringify({ from: "Ravi", words: "words nobody can open now" })
      ),
      String(agoMs),
    ]
  );
  return rows[0]?.id ?? "";
}

describe("the sweep of filings, with one whose facts no key opens", () => {
  it("lists it apart, takes it whole when it is marked told, and tells the rest", async () => {
    const person = await aPerson();
    const told = await fileItem(database, {
      userId: person.userId,
      kind: "reply",
      sourceId: "reply-fine",
      facts: { from: "Meera", subject: "Re: dinner", words: "See you at 8." },
      receivedAt: new Date(),
      expiresAt: new Date(Date.now() + dayMs),
    });
    const lost = await aLostFiling(person.userId, "reply-lost");
    const listed = await listUnnotifiedFiled(database, {
      since: new Date(Date.now() - dayMs),
      limit: 50,
    });
    expect(listed.filed.map((row) => row.id)).toContain(told?.id);
    expect(listed.lost.map((row) => row.id)).toEqual([lost]);
    await markFiledNotified(database, lost);
    const left = await database
      .select({ id: filedItems.id })
      .from(filedItems)
      .where(eq(filedItems.userId, person.userId));
    expect(left.map((row) => row.id)).toEqual([told?.id]);
  });

  it("takes an untold one past the edge whole, since its words cannot come out alone", async () => {
    const person = await aPerson();
    const lost = await aLostFiling(person.userId, "reply-old", 3 * dayMs);
    const stripped = await stripUntoldReplyWords(database, {
      before: new Date(Date.now() - 2 * dayMs),
    });
    expect(stripped).toBeGreaterThanOrEqual(1);
    const left = await database
      .select({ id: filedItems.id })
      .from(filedItems)
      .where(eq(filedItems.id, lost));
    expect(left).toEqual([]);
  });
});

/** The record of a mail sent for them whose subject was sealed under the lost key. */
async function aLostSent(userId: string, tag: string) {
  const { rows } = await client.query<{ id: string }>(
    `INSERT INTO agent_mail_sent (user_id, tag, recipients, subject, expires_at)
     VALUES ($1, $2, '[]'::jsonb, $3, now() + interval '1 day') RETURNING id::text AS id`,
    [
      userId,
      tag,
      sealFieldWith(
        lostKeys,
        "agent_mail_sent.subject",
        "words nobody can open now"
      ),
    ]
  );
  return rows[0]?.id ?? "";
}

/** A filing of theirs that names `who`, kept as `fileItem` keeps one. */
async function aFiling(userId: string, sourceId: string, who: string) {
  const row = await fileItem(database, {
    userId,
    kind: "reply",
    sourceId,
    facts: { from: who, subject: "Re: the letter", words: `${who} sent it.` },
    receivedAt: new Date(),
    expiresAt: new Date(Date.now() + dayMs),
  });
  return row?.id ?? "";
}

describe("a forget of their filings and sent mail, with values no key opens (SXR6)", () => {
  it("forgets what they named, takes a filing no key opens, and keeps the rest", async () => {
    const person = await aPerson();
    const named = await aFiling(person.userId, "named-1", "Meera");
    const other = await aFiling(person.userId, "other-1", "Kabir");
    const lost = await aLostFiling(person.userId, "lost-1");
    const gone = await forgetInFiledItems(database, {
      userId: person.userId,
      terms: ["meera"],
    });
    expect(gone).toBe(2);
    const left = (
      await database
        .select({ id: filedItems.id })
        .from(filedItems)
        .where(inArray(filedItems.id, [named, other, lost]))
    ).map((row) => row.id);
    expect(left).toEqual([other]);
  });

  it("takes a stretch's filings and sent mail no key opens with what it names, and the stretch goes on", async () => {
    const person = await aPerson();
    const from = new Date(Date.now() - 60 * 60_000);
    const named = await aFiling(person.userId, "named-2", "Meera");
    const other = await aFiling(person.userId, "other-2", "Kabir");
    const lost = await aLostFiling(person.userId, "lost-2");
    const sent = await database
      .insert(agentMailSent)
      .values([
        {
          userId: person.userId,
          tag: "sent-named",
          recipients: [],
          subject: "Meera's letter",
          expiresAt: new Date(Date.now() + dayMs),
        },
        {
          userId: person.userId,
          tag: "sent-other",
          recipients: [],
          subject: "Kabir's lunch",
          expiresAt: new Date(Date.now() + dayMs),
        },
      ])
      .returning({ id: agentMailSent.id, tag: agentMailSent.tag });
    const sentLost = await aLostSent(person.userId, "sent-lost");
    const gone = await forgetFiledSince(database, {
      userId: person.userId,
      from,
      terms: ["meera"],
    });
    expect(gone).toEqual({ filed: 2, sent: 2 });
    const filedLeft = (
      await database
        .select({ id: filedItems.id })
        .from(filedItems)
        .where(inArray(filedItems.id, [named, other, lost]))
    ).map((row) => row.id);
    expect(filedLeft).toEqual([other]);
    const sentLeft = (
      await database
        .select({ id: agentMailSent.id })
        .from(agentMailSent)
        .where(
          inArray(agentMailSent.id, [...sent.map((row) => row.id), sentLost])
        )
    ).map((row) => row.id);
    expect(sentLeft).toEqual(
      sent.filter((row) => row.tag === "sent-other").map((row) => row.id)
    );
  });
});

describe("a forget's settle of made things' sends, with a held one whose words no key opens (SXR6)", () => {
  async function aMadeThingHeld(
    person: { readonly userId: string; readonly conversationId: string },
    key: string,
    landed: string
  ) {
    const id = randomUUID();
    await createMadeFile(database, {
      id,
      conversationId: person.conversationId,
      userId: person.userId,
      market: "us",
      kind: "image",
      format: "png",
      title: "a drawing",
      name: "drawing.png",
      mediaType: "image/png",
      bytes: 1,
      blobKey: `made/lost/${id}`,
      expiresAt: new Date(Date.now() + dayMs),
    });
    await beginMadeFileSend(database, {
      madeFileIds: [id],
      conversationId: person.conversationId,
      key,
    });
    const message = await reserveOutboundMessage(database, {
      conversationId: person.conversationId,
      channel: "simulator",
      idempotencyKey: key,
      body: "held",
    });
    if (message === undefined) throw new Error("No row was reserved.");
    await deferOutboundMessage(database, message, {
      retryAt: new Date(Date.now() + 60_000).toISOString(),
      firstDeferredAt: new Date(Date.now() - 60_000).toISOString(),
      bubbles: ["", "Here is the drawing."],
      landedIds: [landed],
    });
    return { id, message };
  }

  it("drops it so it never goes, notes what of it landed by its ids in the clear, and settles the rest", async () => {
    const person = await aPerson();
    const lost = await aMadeThingHeld(person, "made:lost:held", "71");
    const fine = await aMadeThingHeld(person, "made:fine:held", "72");
    await client.query(
      "UPDATE conversation_messages SET deferred = $1::jsonb WHERE id = $2",
      [
        sealedPartsText(
          lostKeys,
          "conversation_messages.deferred",
          deferredWords,
          JSON.stringify({
            retryAt: new Date(Date.now() + 60_000).toISOString(),
            firstDeferredAt: new Date(Date.now() - 60_000).toISOString(),
            bubbles: ["", "words nobody can open now"],
            landedIds: ["71"],
          })
        ),
        String(lost.message),
      ]
    );
    const settled = await settleOpenSends(
      database,
      { madeFileIds: [lost.id, fine.id] },
      { dropHeld: true }
    );
    expect(settled).toBe(2);
    const copies = await copiesOfMadeFiles(database, [lost.id, fine.id]);
    expect(
      copies
        .filter((copy) => copy.kind === "message")
        .map(
          (copy) =>
            `${copy.madeFileId === lost.id ? "lost" : "fine"}:${copy.ref}`
        )
        .toSorted()
    ).toEqual(["fine:72", "lost:71"]);
    expect(
      copies
        .filter((copy) => copy.kind === "send")
        .every((copy) => copy.settledAt !== null)
    ).toBe(true);
    const statuses = await database
      .select({ status: conversationMessages.status })
      .from(conversationMessages)
      .where(inArray(conversationMessages.id, [lost.message, fine.message]));
    expect(statuses.map((row) => row.status)).toEqual([
      "suppressed",
      "suppressed",
    ]);
  });
});
