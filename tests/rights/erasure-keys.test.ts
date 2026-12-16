/**
 * A person reached on two chats, with a number they once left on the waitlist page, asks from
 * one of them for everything to go. Everything said "under them" is under every one of those
 * hashes, so each read and each step of the deletion covers all three: the keys that tie the
 * ledger to them, what they agreed to, research cached in this process, and counsel's hold
 * (findings 4, 62, 64 and 225 of the cold audit).
 */
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { ConversationRef } from "@core/ports/channel";
import type * as Database from "@db";
import type * as Relays from "@db/services/relays";
import type * as Disconnect from "@db/services/disconnect";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import {
  listConsent,
  openRightsRequest,
  readErasureReceipt,
  recordConsent,
} from "@db/services/rights";
import { subjectHash } from "@shared/identity/subject-hash";
import { accessScopeForUser } from "@shared/identity/access-scope";
import { freshDatabase } from "./fixtures";

const context = freshDatabase();
const { client, database } = context;

interface FarSide {
  readonly forgotten: string[];
  /** Every prefix the store was asked to delete. */
  readonly prefixesDeleted: string[];
  /** The store cannot list (finding 61). */
  listFails: boolean;
  /** The browser vendor cannot be reached (finding 72). */
  vendorFails: boolean;
  /** What they sent through people messaging cannot be looked up (finding 205). */
  relaysFail: boolean;
  /** Their call digests in a team's Drive cannot be looked up (finding 130's sibling). */
  callItemsFail: boolean;
}
const far = vi.hoisted((): FarSide => ({
  forgotten: [],
  prefixesDeleted: [],
  listFails: false,
  vendorFails: false,
  relaysFail: false,
  callItemsFail: false,
}));

vi.mock("@db/services/disconnect", async (importOriginal) => {
  const real = await importOriginal<typeof Disconnect>();
  return {
    ...real,
    callItemsInStore: (...args: Parameters<typeof real.callItemsInStore>) =>
      far.callItemsFail
        ? Promise.reject(new Error("The call items cannot be read."))
        : real.callItemsInStore(...args),
  };
});

vi.mock("@db/services/relays", async (importOriginal) => {
  const real = await importOriginal<typeof Relays>();
  return {
    ...real,
    relaysFrom: (...args: Parameters<typeof real.relaysFrom>) =>
      far.relaysFail
        ? Promise.reject(new Error("The relay rows cannot be read."))
        : real.relaysFrom(...args),
  };
});

vi.mock("@db", async (importOriginal) => ({
  ...(await importOriginal<typeof Database>()),
  get db() {
    return database;
  },
}));

vi.mock("@compose/production", async () => {
  const { readAuditKeyring } = await import("@db/services/audit/keys");
  const { keyring } = readAuditKeyring(() => undefined, false);
  return {
    productionComposition: {
      ledger: {
        require: () => Promise.resolve(),
        record: () => Promise.resolve(true),
        forgetSubject: () => Promise.resolve(),
      },
      source: {
        effective: async () => {
          const { default: plane } = await import("@config/control-plane");
          return { plane };
        },
      },
      telemetry: {
        newTraceId: () => "0".repeat(32),
        span: () => undefined,
        metric: () => undefined,
      },
      world: async () => {
        const { default: plane } = await import("@config/control-plane");
        const { buildAdapterCatalog } =
          await import("@core/control-plane/decide");
        const { adapterRegistry } = await import("@compose/registry");
        return { plane, catalog: buildAdapterCatalog(adapterRegistry) };
      },
      forgetResearchOf: (subject: string) => {
        far.forgotten.push(subject);
      },
      stackFor: () => ({
        available: () => Promise.resolve(true),
        // The erasure reads the store as a deletion does (A2G3): the same store here.
        get blobForDeletion() {
          return this.blob;
        },
        blob: {
          list: (prefix: string) =>
            far.listFails && prefix !== "intake"
              ? Promise.reject(new Error("The store cannot list."))
              : Promise.resolve([]),
          deletePrefix: (prefix: string) => {
            far.prefixesDeleted.push(prefix);
            return Promise.resolve(0);
          },
        },
      }),
    },
    ledgerJobs: {},
    ledgerKeyring: () => keyring,
  };
});

vi.mock("@compose/door", () => ({
  openDoor: () =>
    Promise.resolve({
      tell: (_conversation: ConversationRef) =>
        Promise.resolve([{ mode: "native", id: "m" }]),
    }),
}));

vi.mock("@agent/lib/messaging/delivery", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  withNoticeIfDue: (_conversation: ConversationRef, text: string) =>
    Promise.resolve({ text, landed: () => undefined }),
}));

vi.mock("@agent/subagents/browser-agent/lib/vendor-erasure", () => ({
  eraseBrowserVendorData: () =>
    Promise.resolve({ failed: far.vendorFails ? ["browser profile"] : [] }),
  deleteBrowserImages: () => Promise.resolve(),
}));

const { runDueErasures } = await import("@agent/lib/rights/erasure");

let people = 0;

/** A ledger subject with its key row, as `subjectKeysFor` leaves one. */
async function onTheLedger(hash: string) {
  const { rows } = await client.query<{ subject_id: string }>(
    `INSERT INTO audit_subjects (subject_hash) VALUES ($1) RETURNING subject_id`,
    [hash]
  );
  const subjectId = rows[0]?.subject_id ?? "";
  await client.query(
    `INSERT INTO audit_subject_keys (subject_id, wrapped_keys) VALUES ($1, 'wrapped')`,
    [subjectId]
  );
  return subjectId;
}

/** Asked on Telegram; also linked on the simulator, with a verified number there. */
async function someoneOnTwoChats() {
  people += 1;
  const asking = `telegram-${String(people)}`;
  const joiner = `simulator-${String(people)}`;
  const phone = `+1415555${String(1000 + people)}`;
  const market = "us";
  const { identity } = await provisionChannelIdentity(database, {
    channel: "telegram",
    externalId: asking,
    market,
    method: "channel_sender",
    syntheticEmail: `${asking}@messaging.invalid`,
  });
  const { userId } = identity;
  await client.query(
    `INSERT INTO channel_identities (channel, external_id, user_id, market, method, phone_e164, phone_verified_at)
     VALUES ('simulator', $1, $2, $3, 'linked', $4, now())`,
    [joiner, userId, market, phone]
  );
  const { workspaceId } = accessScopeForUser(`better-auth:${userId}`);
  await ensureConversation(database, {
    channel: "telegram",
    providerConversationId: `chat-${asking}`,
    userId,
    market,
  });
  const hashes = {
    asking: subjectHash("telegram", asking),
    joiner: subjectHash("simulator", joiner),
    waitlist: subjectHash("waitlist", phone),
  };
  const openedAt = new Date();
  const open = () =>
    openRightsRequest(database, {
      kind: "erase",
      status: "approved",
      subjectHash: hashes.asking,
      userId,
      workspaceId,
      channel: "telegram",
      market,
      providerConversationId: `chat-${asking}`,
      openedAt,
      timer: {
        dueAt: null,
        words: "soon",
        source: undefined,
        targetAt: openedAt.getTime() + 864e5,
        alertAt: openedAt.getTime() + 864e5,
      },
    });
  return { userId, hashes, open };
}

beforeAll(async () => {
  await context.migrated();
});

beforeEach(async () => {
  far.forgotten.length = 0;
  far.prefixesDeleted.length = 0;
  far.listFails = false;
  far.vendorFails = false;
  far.relaysFail = false;
  far.callItemsFail = false;
  await client.exec(
    `TRUNCATE "user", workspaces, rights_requests, audit_subjects, audit_subject_keys,
      audit_legal_holds, consent_records, connector_accounts CASCADE;`
  );
});

afterAll(async () => {
  await client.close();
});

describe("an erasure asked from one of two linked chats", () => {
  // The first erasure here loads the whole deletion path; on a loaded machine that alone passed
  // 5 s (the cold verifier's run), so it has a budget of its own. Nothing it checks is looser.
  it(
    "schedules the key of every hash of theirs to go when the receipt says the link ends",
    { timeout: 30_000 },
    async () => {
      const person = await someoneOnTwoChats();
      const ids = await Promise.all(
        Object.values(person.hashes).map((hash) => onTheLedger(hash))
      );
      // Agreed under the joiner's hash only, so only reading that hash finds a consent to keep.
      await recordConsent(database, {
        subjectHash: person.hashes.joiner,
        channel: "simulator",
        market: "us",
        scope: "proactive",
        action: "given",
        source: "onboarding_tap",
      });
      const id = await person.open();
      expect(
        await runDueErasures({ end: () => Promise.resolve(), onlyId: id })
      ).toBe(1);
      const saved = await readErasureReceipt(database, id);
      const ledger = saved?.body.held.find((item) => item.kind === "ledger");
      expect(ledger?.kind === "ledger" ? ledger.linkedUntil : undefined).toBe(
        saved?.body.held.find((item) => item.kind === "consent")?.until
      );
      const { rows } = await client.query<{
        subject_id: string;
        destroy_at: Date | null;
      }>(`SELECT subject_id, destroy_at FROM audit_subject_keys`);
      expect(rows.map((row) => row.subject_id).toSorted()).toEqual(
        ids.toSorted()
      );
      for (const row of rows) {
        expect(
          row.destroy_at?.toISOString().slice(0, 10),
          `the key of subject ${row.subject_id} has no destruction date`
        ).toBe(ledger?.kind === "ledger" ? ledger.linkedUntil : "missing");
      }
    }
  );

  it("withdraws a consent given under the linked chat's hash", async () => {
    const person = await someoneOnTwoChats();
    await recordConsent(database, {
      subjectHash: person.hashes.joiner,
      channel: "simulator",
      market: "us",
      scope: "proactive",
      action: "given",
      source: "onboarding_tap",
    });
    const id = await person.open();
    await runDueErasures({ end: () => Promise.resolve(), onlyId: id });
    const standing = await listConsent(database, person.hashes.joiner);
    expect(standing.at(-1)?.action, "still given under the joiner").toBe(
      "withdrawn"
    );
    expect(standing.at(-1)?.source).toBe("erasure");
  });

  it("forgets research cached under every hash of theirs", async () => {
    const person = await someoneOnTwoChats();
    const id = await person.open();
    await runDueErasures({ end: () => Promise.resolve(), onlyId: id });
    expect(far.forgotten.toSorted()).toEqual(
      Object.values(person.hashes).toSorted()
    );
  });

  it("names on the receipt a connected account whose access could not be taken back (finding 63)", async () => {
    const person = await someoneOnTwoChats();
    // A grant whose key cannot be opened here: nothing could revoke it at the vendor.
    await client.query(
      `INSERT INTO connector_accounts (user_id, provider, subject_hash, market, abilities, sealed_key, sealed_access, access_expires_at)
       VALUES ($1, 'google', $2, 'us', '{mail.read}', 'not-a-sealed-key', 'a', now() + interval '1 day')`,
      [person.userId, person.hashes.asking]
    );
    const id = await person.open();
    expect(
      await runDueErasures({ end: () => Promise.resolve(), onlyId: id })
    ).toBe(1);
    const saved = await readErasureReceipt(database, id);
    expect(
      saved?.body.incomplete,
      "the receipt says nothing of a grant still standing at Google"
    ).toContain("Google access");
  });

  it("reads a purchase recorded under their other chat for the ledger's days and its last end (finding 4)", async () => {
    const person = await someoneOnTwoChats();
    const ids = await Promise.all(
      Object.values(person.hashes).map((hash) => onTheLedger(hash))
    );
    const joinerId = ids[1] ?? "";
    // A money row under the joiner's hash only, kept by the ledger for ten years.
    const keptUntil = new Date(Date.now() + 3650 * 86_400_000);
    await client.query(
      `INSERT INTO audit_events (chain_id, seq, prev_hash, row_hash, at, type, tier, actor_kind, subject_ref, expires_at)
       VALUES ('test-chain-4', 1, 'p', 'r', now(), 'purchase.placed', 'R60', 'user', $1, $2)`,
      [joinerId, keptUntil.toISOString()]
    );
    const id = await person.open();
    await runDueErasures({ end: () => Promise.resolve(), onlyId: id });
    const saved = await readErasureReceipt(database, id);
    const ledger = saved?.body.held.find((item) => item.kind === "ledger");
    expect(
      ledger?.kind === "ledger" ? ledger.until : undefined,
      "the ledger's last end was read under the asking chat alone"
    ).toBe(keptUntil.toISOString().slice(0, 10));
    const { rows } = await client.query<{ destroy_at: Date | null }>(
      `SELECT destroy_at FROM audit_subject_keys WHERE subject_id = $1`,
      [joinerId]
    );
    expect(
      rows[0]?.destroy_at?.getTime() ?? 0,
      "a purchase on their other chat did not hold the link for its months"
    ).toBeGreaterThan(Date.now() + 365 * 86_400_000);
  });

  it("keeps every hash of theirs on the request for the late-rows pass (finding 132)", async () => {
    const person = await someoneOnTwoChats();
    const id = await person.open();
    await runDueErasures({ end: () => Promise.resolve(), onlyId: id });
    const { rows } = await client.query<{ late_subjects: string[] | null }>(
      `SELECT late_subjects FROM rights_requests WHERE id = $1`,
      [id]
    );
    expect(
      (rows[0]?.late_subjects ?? []).toSorted(),
      "the late pass was given no hashes to take again"
    ).toEqual(Object.values(person.hashes).toSorted());
  });

  it("names on the receipt call notes a team's Drive may still hold (finding 130's sibling)", async () => {
    const person = await someoneOnTwoChats();
    await client.query(
      `INSERT INTO connector_accounts (user_id, provider, subject_hash, market, abilities, sealed_key, sealed_access, access_expires_at)
       VALUES ($1, 'google', $2, 'us', '{mail.read}', 'not-a-sealed-key', 'a', now() + interval '1 day')`,
      [person.userId, person.hashes.asking]
    );
    far.callItemsFail = true;
    const id = await person.open();
    await runDueErasures({ end: () => Promise.resolve(), onlyId: id });
    const saved = await readErasureReceipt(database, id);
    expect(
      saved?.body.incomplete,
      "the receipt says nothing of call notes left in a team's Drive"
    ).toContain("call notes in a team's Drive");
  });

  it("names files on the receipt when the store could not count them and gave back none (finding 61)", async () => {
    const person = await someoneOnTwoChats();
    far.listFails = true;
    const id = await person.open();
    expect(
      await runDueErasures({ end: () => Promise.resolve(), onlyId: id })
    ).toBe(1);
    const saved = await readErasureReceipt(database, id);
    expect(
      saved?.body.incomplete,
      "a store that could not say read as holding none"
    ).toContain("files");
  });

  // C3V9 (cold verifier c1): a hold's held/ copies are the same files. An erasure that runs once
  // no hold covers them takes them with the originals, so none waits for the nightly release pass
  // after the receipt has said the files are gone.
  it("takes a hold's held/ copies of their files with the files", async () => {
    const person = await someoneOnTwoChats();
    const id = await person.open();
    expect(
      await runDueErasures({ end: () => Promise.resolve(), onlyId: id })
    ).toBe(1);
    const originals = far.prefixesDeleted.filter(
      (prefix) => !prefix.startsWith("held/")
    );
    expect(originals.length).toBeGreaterThan(0);
    for (const prefix of originals) {
      expect(far.prefixesDeleted, `no held/ copy of ${prefix} went`).toContain(
        `held/${prefix}`
      );
    }
  });

  it("deletes no bytes before the vendor step, so a retry repeats nothing (finding 72)", async () => {
    const person = await someoneOnTwoChats();
    far.vendorFails = true;
    const id = await person.open();
    expect(
      await runDueErasures({ end: () => Promise.resolve(), onlyId: id })
    ).toBe(0);
    expect(
      far.prefixesDeleted,
      "bytes went before a vendor step that will be tried again"
    ).toEqual([]);
  });

  it("is tried again, their account kept, when what they sent others could not be taken back (finding 205)", async () => {
    const person = await someoneOnTwoChats();
    far.relaysFail = true;
    const id = await person.open();
    expect(
      await runDueErasures({ end: () => Promise.resolve(), onlyId: id })
    ).toBe(0);
    const { rows } = await client.query(`SELECT 1 FROM "user" WHERE id = $1`, [
      person.userId,
    ]);
    expect(
      rows,
      "the account went with its copies still out there"
    ).toHaveLength(1);
  });

  it("is held by counsel's hold on the linked chat, and nothing of theirs goes", async () => {
    const person = await someoneOnTwoChats();
    const joinerId = await onTheLedger(person.hashes.joiner);
    await client.query(
      `INSERT INTO audit_legal_holds (subject_id, reason_code) VALUES ($1, 'litigation')`,
      [joinerId]
    );
    const id = await person.open();
    expect(
      await runDueErasures({ end: () => Promise.resolve(), onlyId: id })
    ).toBe(0);
    const { rows } = await client.query<{ status: string }>(
      `SELECT status FROM rights_requests WHERE id = $1`,
      [id]
    );
    expect(rows[0]?.status, "the erasure ran under a hold").toBe("held");
    const { rows: identities } = await client.query(
      `SELECT 1 FROM channel_identities WHERE user_id = $1`,
      [person.userId]
    );
    expect(identities).toHaveLength(2);
  });
});

describe("what a legal hold kept of an incognito window, once the hold ends (finding 120)", () => {
  async function aHeldWindow() {
    const person = await someoneOnTwoChats();
    const { rows } = await client.query<{ id: string }>(
      `SELECT id FROM conversations WHERE user_id = $1`,
      [person.userId]
    );
    const conversationId = rows[0]?.id ?? "";
    const startedAt = new Date(Date.now() - 3 * 3_600_000);
    const endedAt = new Date(Date.now() - 2 * 3_600_000);
    const said = (body: string, at: Date) =>
      client.query(
        `INSERT INTO conversation_messages (conversation_id, channel, direction, body, status, created_at) VALUES ($1, 'telegram', 'in', $2, 'received', $3)`,
        [conversationId, body, at.toISOString()]
      );
    await said("beforewindow", new Date(startedAt.getTime() - 60_000));
    await said("inthewindow", new Date(startedAt.getTime() + 60_000));
    await said("afterwindow", new Date(endedAt.getTime() + 60_000));
    await client.query(
      `INSERT INTO incognito_holds (conversation_id, user_id, subject_hash, market, channel, started_at, ended_at)
       VALUES ($1, $2, $3, 'us', 'telegram', $4, $5)`,
      [
        conversationId,
        person.userId,
        person.hashes.asking,
        startedAt.toISOString(),
        endedAt.toISOString(),
      ]
    );
    return { ...person, conversationId };
  }

  async function bodies(conversationId: string) {
    const { rows } = await client.query<{ body: string }>(
      `SELECT body FROM conversation_messages WHERE conversation_id = $1 ORDER BY created_at`,
      [conversationId]
    );
    return rows.map((row) => row.body);
  }

  it("is deleted by the sweep, and nothing said before or after the window is", async () => {
    const held = await aHeldWindow();
    await runDueErasures({ end: () => Promise.resolve() });
    expect(
      await bodies(held.conversationId),
      "the sweep left what was said in the held window"
    ).toEqual(["beforewindow", "afterwindow"]);
    const { rows } = await client.query(`SELECT 1 FROM incognito_holds`);
    expect(rows).toHaveLength(0);
  });

  it("stays while a hold on their other chat still stands", async () => {
    const held = await aHeldWindow();
    const subjectId = await onTheLedger(held.hashes.joiner);
    await client.query(
      `INSERT INTO audit_legal_holds (subject_id, reason_code) VALUES ($1, 'counsel')`,
      [subjectId]
    );
    await runDueErasures({ end: () => Promise.resolve() });
    expect(await bodies(held.conversationId)).toEqual([
      "beforewindow",
      "inthewindow",
      "afterwindow",
    ]);
  });
});

describe("what a legal hold kept of an account, once the hold ends (finding 120)", () => {
  it("is deleted by the sweep, and the app's row reads as deleted here", async () => {
    const person = await someoneOnTwoChats();
    // A deletion that keeps the connection: the account stays, what was learnt from it goes.
    await client.query(
      `INSERT INTO connector_accounts (user_id, provider, subject_hash, market, abilities, sealed_key, sealed_access, access_expires_at)
       VALUES ($1, 'google', $2, 'us', '{mail.read}', 'k', 'a', $3)`,
      [
        person.userId,
        person.hashes.asking,
        new Date(Date.now() + 86_400_000).toISOString(),
      ]
    );
    await client.query(
      `INSERT INTO work_style_notes (user_id, provider, note) VALUES ($1, 'google', '{"greeting":"hi"}')`,
      [person.userId]
    );
    await client.query(
      `INSERT INTO app_deletions (user_id, subject_hash, market, scope, provider, requested_at, deleted_here_at, held)
       VALUES ($1, $2, 'us', 'imported', 'google', now(), now(), 'yes')`,
      [person.userId, person.hashes.asking]
    );
    await runDueErasures({ end: () => Promise.resolve() });
    const notes = await client.query(
      `SELECT 1 FROM work_style_notes WHERE user_id = $1`,
      [person.userId]
    );
    expect(notes.rows, "the hold ended and what it kept stayed").toHaveLength(
      0
    );
    const { rows } = await client.query<{ held: string }>(
      `SELECT held FROM app_deletions WHERE user_id = $1`,
      [person.userId]
    );
    expect(rows.map((row) => row.held)).toEqual(["no"]);
  });
});
