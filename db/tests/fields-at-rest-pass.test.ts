/**
 * The pass that seals in place what was kept before sealing began (decisions DAR5 to DAR8), on real
 * SQL: every field's rows from before come out sealed and read back exactly as they were, with a
 * filed item's reference hash set beside its facts; a second pass finds nothing; a rotation seals
 * them again under the new key; a value under a key nobody has is left as it was and counted; a row
 * changed between the pass's read and its write keeps the change; a pass out of time starts no
 * batch; and the standing counts say where each field is, opening nothing. Made-up words and keys.
 */
import { randomBytes } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { agentMailSent, filedItems } from "../schema/agent-mail";
import { user } from "../schema/auth";
import { connectorAccounts } from "../schema/connectors";
import { groupChats, groupContext } from "../schema/groups";
import {
  conversationMessages,
  conversations,
  deferredWords,
} from "../schema/messaging";
import { workCards, workDrafts, workStyleNotes } from "../schema/work";
import {
  fieldKeysOf,
  isSealedValue,
  sealedKeyIdOf,
  fieldKeyIdOf,
  sealFieldWith,
} from "../sealing/cipher";
import { sealedJsonText, sealedPartsText } from "../sealing/columns";
import { lookupHashOf } from "../sealing/lookup";
import {
  dropUnopenedFields,
  fieldsStanding,
  openFieldsAtRest,
  sealFieldsAtRest,
} from "../services/fields-at-rest";

const client = new PGlite();
const database = drizzle(client);

/** The key the tests' own env gives (`tests/setup-env.ts`). */
const testKey = "AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=";
const newKey = randomBytes(32).toString("base64");
const lostKey = randomBytes(32).toString("base64");

const userId = "pass-1";
let conversationId = "";
let groupId = "";

const offer = {
  kind: "checkout",
  label: "a pram for Asha",
  pick: 1,
  picks: [
    {
      number: 1,
      title: "Babyhug Cocoon pram",
      site: "babyhug.in",
      link: "https://babyhug.in/p/1",
    },
  ],
};
const deferred = {
  retryAt: "2026-11-27T10:00:00.000Z",
  firstDeferredAt: "2026-11-27T09:59:00.000Z",
  bubbles: ["Your Indigo PNR is QX7ZT2"],
  landedIds: [],
  rides: "turn",
};
const card = { rows: [{ text: "Ravi asks about the Acme renewal" }] };
const note = { greeting: "Hi <first name>", signOff: "Cheers, Yash" };
const facts = { vendor: "Indigo", reference: "QX7ZT2", amount: "₹8,450" };

/** Every field's row as it was kept before sealing began: in the clear, past the columns. */
async function keptBefore() {
  await client.query(
    "INSERT INTO conversation_messages (conversation_id, channel, direction, body, cut_at, offer, deferred, status) VALUES ($1, 'telegram', 'out', 'Your Indigo PNR is QX7ZT2', 'the rest about QX7ZT2', $2::jsonb, $3::jsonb, 'deferred')",
    [conversationId, JSON.stringify(offer), JSON.stringify(deferred)]
  );
  await client.query(
    "INSERT INTO conversation_messages (conversation_id, channel, direction, body, status) VALUES ($1, 'telegram', 'in', 'thanks, Kabir says hi', 'received')",
    [conversationId]
  );
  await client.query(
    "INSERT INTO work_cards (tag, kind, user_id, scope_user_id, workspace_id, conversation_id, market, subject_hash, provider, card, expires_at) VALUES ('c1', 'inbox', $1, $1, 'w', $2, 'us', 'h', 'google', $3::jsonb, now() + interval '1 day')",
    [userId, conversationId, JSON.stringify(card)]
  );
  await client.query(
    "INSERT INTO work_drafts (user_id, provider, conversation_id, \"to\", cc, subject, body, expires_at) VALUES ($1, 'google', $2, ARRAY['ravi@acme.example'], ARRAY[]::text[], 'Acme renewal', 'Hi Ravi, fine at 12 seats.', now() + interval '1 day')",
    [userId, conversationId]
  );
  await client.query(
    "INSERT INTO work_style_notes (user_id, provider, note) VALUES ($1, 'google', $2::jsonb)",
    [userId, JSON.stringify(note)]
  );
  await client.query(
    "INSERT INTO filed_items (user_id, kind, source_id, facts, received_at, expires_at) VALUES ($1, 'trip', 'm-1', $2::jsonb, now(), now() + interval '1 day')",
    [userId, JSON.stringify(facts)]
  );
  await client.query(
    "INSERT INTO agent_mail_sent (user_id, tag, recipients, subject, expires_at) VALUES ($1, 't1', '[]'::jsonb, 'Refund for order 403-117', now() + interval '1 day')",
    [userId]
  );
  await client.query(
    "INSERT INTO group_context (group_id, provider_message_id, sender_label, body, expires_at) VALUES ($1, 'g1', 'Kabir', 'I will bring the cake', now() + interval '1 day')",
    [groupId]
  );
}

/** Every stored value of every sealed field, as the database keeps it. */
async function everyStored() {
  const result = await client.query<{ value: string }>(
    `SELECT body AS value FROM conversation_messages
     UNION ALL SELECT cut_at FROM conversation_messages WHERE cut_at IS NOT NULL
     UNION ALL SELECT offer #>> '{}' FROM conversation_messages WHERE offer IS NOT NULL
     UNION ALL SELECT deferred ->> 'sealed' FROM conversation_messages WHERE deferred IS NOT NULL
     UNION ALL SELECT card #>> '{}' FROM work_cards
     UNION ALL SELECT unnest("to") FROM work_drafts
     UNION ALL SELECT subject FROM work_drafts
     UNION ALL SELECT body FROM work_drafts
     UNION ALL SELECT note #>> '{}' FROM work_style_notes WHERE note IS NOT NULL
     UNION ALL SELECT facts #>> '{}' FROM filed_items
     UNION ALL SELECT subject FROM agent_mail_sent
     UNION ALL SELECT body FROM group_context
     UNION ALL SELECT sender_label FROM group_context WHERE sender_label IS NOT NULL`
  );
  return result.rows.map((row) => row.value);
}

/** What the columns read back, every field of it. */
async function readBack() {
  const messages = await database
    .select()
    .from(conversationMessages)
    .orderBy(conversationMessages.id);
  const [cardRow] = await database.select().from(workCards);
  const [draft] = await database.select().from(workDrafts);
  const [style] = await database.select().from(workStyleNotes);
  const [filed] = await database.select().from(filedItems);
  const [sent] = await database.select().from(agentMailSent);
  const [line] = await database.select().from(groupContext);
  return {
    messages: messages.map((row) => ({
      body: row.body,
      cutAt: row.cutAt,
      offer: row.offer,
      deferred: row.deferred,
    })),
    card: cardRow?.card,
    draft: draft && {
      to: draft.to,
      cc: draft.cc,
      subject: draft.subject,
      body: draft.body,
    },
    note: style?.note,
    facts: filed?.facts,
    referenceHash: filed?.referenceHash,
    sent: sent?.subject,
    line: line && { senderLabel: line.senderLabel, body: line.body },
  };
}

const asKept = {
  messages: [
    {
      body: "Your Indigo PNR is QX7ZT2",
      cutAt: "the rest about QX7ZT2",
      offer,
      deferred,
    },
    {
      body: "thanks, Kabir says hi",
      cutAt: null,
      offer: null,
      deferred: null,
    },
  ],
  card,
  draft: {
    to: ["ravi@acme.example"],
    cc: [],
    subject: "Acme renewal",
    body: "Hi Ravi, fine at 12 seats.",
  },
  note,
  facts,
  sent: "Refund for order 403-117",
  line: { senderLabel: "Kabir", body: "I will bring the cake" },
};

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
  await database
    .insert(user)
    .values({ id: userId, name: "n", email: `${userId}@channel.invalid` });
  const [conversation] = await database
    .insert(conversations)
    .values({
      channel: "telegram",
      providerConversationId: userId,
      userId,
      market: "us",
    })
    .returning({ id: conversations.id });
  conversationId = conversation?.id ?? "";
  await database.insert(connectorAccounts).values({
    userId,
    provider: "google",
    subjectHash: "h",
    market: "us",
    abilities: ["mail.read"],
    sealedKey: "k",
    sealedAccess: "a",
    accessExpiresAt: new Date(Date.now() + 3_600_000),
  });
  const [group] = await database
    .insert(groupChats)
    .values({
      channel: "telegram",
      providerConversationId: "g-pass-1",
      ownerUserId: userId,
      ownerSubjectHash: "h",
      market: "us",
    })
    .returning({ id: groupChats.id });
  groupId = group?.id ?? "";
});

afterEach(async () => {
  // Back to what the tests' own env gives, and no more, so no other key stands in later.
  vi.stubEnv("SECRET_ENCRYPTION_KEY", testKey);
  vi.stubEnv("SECRET_ENCRYPTION_KEY_PREVIOUS", "");
  await client.exec(
    [
      "conversation_messages",
      "work_cards",
      "work_drafts",
      "work_style_notes",
      "filed_items",
      "agent_mail_sent",
      "group_context",
    ]
      .map((table) => `DELETE FROM ${table};`)
      .join("\n")
  );
});

afterAll(async () => {
  await client.close();
});

describe("the pass that seals rows from before (DAR5, DAR6)", () => {
  it("seals every field in place, reads back what was kept, and sets the reference's hash", async () => {
    await keptBefore();
    expect((await everyStored()).some(isSealedValue)).toBe(false);
    const keys = fieldKeysOf(testKey, undefined);
    const before = await fieldsStanding(database, keys);
    // Only the draft's empty copy list is under the key already: it holds nothing to seal.
    expect(
      before.filter((field) => field.current > 0).map((field) => field.field)
    ).toEqual(["work_drafts.cc"]);
    expect(
      before.find((field) => field.field === "conversation_messages.body")
    ).toMatchObject({ rows: 2, current: 0, clear: 2 });

    const passes = await sealFieldsAtRest(database, { keys, batch: 1 });
    expect(passes.every((pass) => pass.finished)).toBe(true);
    expect(passes.reduce((sum, pass) => sum + pass.sealed, 0)).toBe(14);
    expect(
      passes.every((pass) => pass.unreadable + pass.raced + pass.resealed === 0)
    ).toBe(true);

    const stored = await everyStored();
    expect(stored).toHaveLength(14);
    for (const value of stored) {
      expect(isSealedValue(value)).toBe(true);
      expect(sealedKeyIdOf(value)).toBe(fieldKeyIdOf(testKey));
      for (const word of [
        "QX7ZT2",
        "Asha",
        "Ravi",
        "Acme",
        "Cheers",
        "403-117",
        "Kabir",
        "cake",
      ]) {
        expect(value).not.toContain(word);
      }
    }
    // A held send's times and codes are where the sweep's SQL reads them.
    const held = await client.query<{ retry: string; rides: string }>(
      "SELECT deferred->>'retryAt' AS retry, deferred->>'rides' AS rides FROM conversation_messages WHERE deferred IS NOT NULL"
    );
    expect(held.rows).toEqual([{ retry: deferred.retryAt, rides: "turn" }]);

    expect(await readBack()).toEqual({
      ...asKept,
      referenceHash: lookupHashOf("filed_items.reference", "qx7zt2"),
    });
    const after = await fieldsStanding(database, keys);
    expect(
      after.every((field) => field.current === field.rows && field.clear === 0)
    ).toBe(true);

    // Finished, so the next pass finds nothing to do.
    const again = await sealFieldsAtRest(database, { keys });
    expect(
      again.reduce((sum, pass) => sum + pass.sealed + pass.resealed, 0)
    ).toBe(0);
  });

  it("seals them again under the new key in a rotation, so they open once the old key is gone", async () => {
    await keptBefore();
    await sealFieldsAtRest(database, { keys: fieldKeysOf(testKey, undefined) });
    const rotation = await sealFieldsAtRest(database, {
      keys: fieldKeysOf(newKey, testKey),
    });
    expect(rotation.reduce((sum, pass) => sum + pass.resealed, 0)).toBe(14);
    expect(rotation.reduce((sum, pass) => sum + pass.sealed, 0)).toBe(0);
    for (const value of await everyStored()) {
      expect(sealedKeyIdOf(value)).toBe(fieldKeyIdOf(newKey));
    }
    vi.stubEnv("SECRET_ENCRYPTION_KEY", newKey);
    vi.stubEnv("SECRET_ENCRYPTION_KEY_PREVIOUS", "");
    expect(await readBack()).toEqual({
      ...asKept,
      referenceHash: lookupHashOf("filed_items.reference", "qx7zt2"),
    });
  });

  it("leaves a value under a key nobody has exactly as it was, and counts it", async () => {
    vi.stubEnv("SECRET_ENCRYPTION_KEY", lostKey);
    await database.insert(conversationMessages).values({
      conversationId,
      channel: "telegram",
      direction: "in",
      body: "sealed under a key since lost",
      status: "received",
    });
    vi.stubEnv("SECRET_ENCRYPTION_KEY", testKey);
    const [before] = await everyStored();
    const passes = await sealFieldsAtRest(database, {
      keys: fieldKeysOf(testKey, undefined),
    });
    expect(
      passes.find((pass) => pass.field === "conversation_messages.body")
    ).toMatchObject({ unreadable: 1, sealed: 0, finished: true });
    const [after] = await everyStored();
    expect(after).toBe(before);
    expect(sealedKeyIdOf(after ?? "")).toBe(fieldKeyIdOf(lostKey));
  });

  it("never writes over a change that raced it, and leaves that row to the next pass", async () => {
    await client.query(
      "INSERT INTO conversation_messages (conversation_id, channel, direction, body, status) VALUES ($1, 'telegram', 'in', 'my number is in here', 'received')",
      [conversationId]
    );
    const query = client.query.bind(client);
    let raced = false;
    // A forget lands between the pass's read and its write.
    const spy = vi
      .spyOn(client, "query")
      .mockImplementation(async (statement, parameters, options) => {
        if (!raced && statement.startsWith('UPDATE "conversation_messages"')) {
          raced = true;
          await query(
            "UPDATE conversation_messages SET body = $1 WHERE conversation_id = $2",
            ["my [forgotten] is in here", conversationId]
          );
        }
        return query(statement, parameters, options);
      });
    const passes = await sealFieldsAtRest(database, {
      keys: fieldKeysOf(testKey, undefined),
    }).finally(() => {
      spy.mockRestore();
    });
    expect(raced).toBe(true);
    expect(
      passes.find((pass) => pass.field === "conversation_messages.body")
    ).toMatchObject({ raced: 1, sealed: 0 });
    const [row] = await database
      .select({ body: conversationMessages.body })
      .from(conversationMessages);
    expect(row?.body).toBe("my [forgotten] is in here");
  });

  it("writes every field back in the clear for a roll-back, as the release before kept it (DAR12)", async () => {
    await keptBefore();
    const before = await client.query<{ value: string }>(
      `SELECT row_to_json(m)::text AS value FROM (SELECT body, cut_at, offer, deferred FROM conversation_messages ORDER BY id) m
       UNION ALL SELECT card::text FROM work_cards
       UNION ALL SELECT row_to_json(d)::text FROM (SELECT "to", cc, subject, body FROM work_drafts) d
       UNION ALL SELECT note::text FROM work_style_notes
       UNION ALL SELECT facts::text FROM filed_items
       UNION ALL SELECT subject FROM agent_mail_sent
       UNION ALL SELECT row_to_json(g)::text FROM (SELECT sender_label, body FROM group_context) g`
    );
    const keys = fieldKeysOf(testKey, undefined);
    await sealFieldsAtRest(database, { keys });
    expect((await everyStored()).every(isSealedValue)).toBe(true);

    const opened = await openFieldsAtRest(database, { keys });
    expect(opened.reduce((sum, pass) => sum + pass.opened, 0)).toBe(14);
    expect(opened.every((pass) => pass.unreadable + pass.raced === 0)).toBe(
      true
    );
    const after = await client.query<{ value: string }>(
      `SELECT row_to_json(m)::text AS value FROM (SELECT body, cut_at, offer, deferred FROM conversation_messages ORDER BY id) m
       UNION ALL SELECT card::text FROM work_cards
       UNION ALL SELECT row_to_json(d)::text FROM (SELECT "to", cc, subject, body FROM work_drafts) d
       UNION ALL SELECT note::text FROM work_style_notes
       UNION ALL SELECT facts::text FROM filed_items
       UNION ALL SELECT subject FROM agent_mail_sent
       UNION ALL SELECT row_to_json(g)::text FROM (SELECT sender_label, body FROM group_context) g`
    );
    // Byte for byte what the release before stored, so it reads its own rows again.
    expect(after.rows).toEqual(before.rows);
    expect((await everyStored()).some(isSealedValue)).toBe(false);
    expect(await readBack()).toEqual({
      ...asKept,
      referenceHash: lookupHashOf("filed_items.reference", "qx7zt2"),
    });
  });

  it("drops only what no key opens, the row or the value alone as each field says, once asked (DAR14)", async () => {
    await keptBefore();
    const keys = fieldKeysOf(testKey, undefined);
    await sealFieldsAtRest(database, { keys });
    const lost = fieldKeysOf(lostKey, undefined);
    // A third message, a held send whose words are all it holds of note.
    await client.query(
      "INSERT INTO conversation_messages (conversation_id, channel, direction, body, deferred, status) VALUES ($1, 'telegram', 'out', $2, $3::jsonb, 'deferred')",
      [
        conversationId,
        sealFieldWith(keys, "conversation_messages.body", "held for later"),
        sealedPartsText(
          lost,
          "conversation_messages.deferred",
          deferredWords,
          JSON.stringify(deferred)
        ),
      ]
    );
    const ids = (
      await client.query<{ key: string }>(
        "SELECT id::text AS key FROM conversation_messages ORDER BY conversation_messages.id"
      )
    ).rows.map((row) => row.key);
    // The first message's words, the second's cut, the style note, a filing and a sender's name,
    // each as a key since lost sealed them.
    await client.query(
      "UPDATE conversation_messages SET body = $1 WHERE id = $2",
      [
        sealFieldWith(lost, "conversation_messages.body", "gone for good"),
        ids[0],
      ]
    );
    await client.query(
      "UPDATE conversation_messages SET cut_at = $1 WHERE id = $2",
      [
        sealFieldWith(lost, "conversation_messages.cut_at", "gone for good"),
        ids[1],
      ]
    );
    await client.query("UPDATE work_style_notes SET note = $1::jsonb", [
      sealedJsonText(lost, "work_style_notes.note", JSON.stringify(note)),
    ]);
    await client.query("UPDATE filed_items SET facts = $1::jsonb", [
      sealedJsonText(lost, "filed_items.facts", JSON.stringify(facts)),
    ]);
    await client.query("UPDATE group_context SET sender_label = $1", [
      sealFieldWith(lost, "group_context.sender_label", "Kabir"),
    ]);

    // Counted first, with nothing changed.
    const counted = await dropUnopenedFields(database, { keys, drop: false });
    const dropping = new Map(
      counted.map((field) => [field.field, field.dropped])
    );
    expect(Object.fromEntries([...dropping].filter(([, n]) => n > 0))).toEqual({
      "conversation_messages.body": 1,
      "conversation_messages.cut_at": 1,
      "conversation_messages.deferred": 1,
      "work_style_notes.note": 1,
      "filed_items.facts": 1,
      "group_context.sender_label": 1,
    });
    expect(
      (await client.query("SELECT 1 FROM conversation_messages")).rows
    ).toHaveLength(3);

    const dropped = await dropUnopenedFields(database, { keys, drop: true });
    expect(dropped.reduce((sum, field) => sum + field.dropped, 0)).toBe(6);
    expect(dropped.every((field) => field.raced === 0)).toBe(true);
    // The rows a value was for went; the rest kept everything else, opening as before.
    const messages = await database
      .select({
        id: conversationMessages.id,
        body: conversationMessages.body,
        cutAt: conversationMessages.cutAt,
        deferred: conversationMessages.deferred,
        status: conversationMessages.status,
      })
      .from(conversationMessages)
      .orderBy(conversationMessages.id);
    expect(messages.map((row) => String(row.id))).toEqual([ids[1], ids[2]]);
    expect(messages[0]).toMatchObject({
      body: "thanks, Kabir says hi",
      cutAt: null,
    });
    expect(messages[1]).toMatchObject({
      body: "held for later",
      deferred: null,
      status: "failed",
    });
    const [style] = await database.select().from(workStyleNotes);
    expect(style?.note).toBeNull();
    expect(await database.select().from(filedItems)).toEqual([]);
    const [line] = await database.select().from(groupContext);
    expect(line).toMatchObject({
      senderLabel: null,
      body: "I will bring the cake",
    });
    const [cardRow] = await database.select().from(workCards);
    expect(cardRow?.card).toEqual(card);
    // A second run finds nothing more.
    expect(
      (await dropUnopenedFields(database, { keys, drop: true })).every(
        (field) => field.dropped === 0
      )
    ).toBe(true);
  });

  it("starts no batch once its time is up, and says it did not finish", async () => {
    await keptBefore();
    const passes = await sealFieldsAtRest(database, {
      keys: fieldKeysOf(testKey, undefined),
      until: Date.now() - 1,
    });
    expect(passes.every((pass) => !pass.finished && pass.sealed === 0)).toBe(
      true
    );
    expect((await everyStored()).some(isSealedValue)).toBe(false);
  });
});
