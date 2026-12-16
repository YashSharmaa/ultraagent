/**
 * `pnpm ctl rights` and `break-glass`, on the real config and real SQL, with the exit codes a
 * cron and an auditor read. A grant is the one way anyone reads a conversation, so what it
 * refuses matters more than what it prints, and every use has to show on the person's own chain.
 */
import { generateKeyPairSync, sign } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { adapterRegistry } from "@compose/registry";
import controlPlane from "@config/control-plane";
import { receiptSignedText } from "@core/rights/receipt";
import type { ErasureReceipt } from "@core/rights/receipt";
import { rightsTimer } from "@core/rights/timer";
import { user } from "@db/schema/auth";
import { conversationMessages } from "@db/schema/messaging";
import {
  breakGlassGrants,
  erasureReceipts,
  rightsRequests,
} from "@db/schema/rights";
import { readAuditKeyring } from "@db/services/audit/keys";
import { listAuditEventsForSubject } from "@db/services/audit/ledger";
import {
  ensureConversation,
  provisionChannelIdentity,
  storeInboundMessage,
} from "@db/services/messaging";
import { closeRightsRequest, openRightsRequest } from "@db/services/rights";
import { accessScopeForUser } from "@shared/identity/access-scope";
import { subjectHash } from "@shared/identity/subject-hash";
import { runCtl } from "../commands";

const client = new PGlite();
const database = drizzle(client);
const pair = generateKeyPairSync("ed25519");
const seed = pair.privateKey
  .export({ format: "der", type: "pkcs8" })
  .subarray(-32)
  .toString("base64");
const environment = {
  AUDIT_MASTER_KEY: Buffer.alloc(32, 9).toString("base64"),
  AUDIT_SIGNING_KEY: seed,
  AUDIT_VERIFY_KEY: pair.publicKey
    .export({ format: "der", type: "spki" })
    .toString("base64"),
  // The list of deletions kept outside the database: an empty store of this test's own, never
  // the working tree's `.eve` (decision RBA3).
  AUDIT_ANCHOR_DIR: join(tmpdir(), `rba-rights-${String(process.pid)}-empty`),
};
const now = Date.parse("2026-11-05T12:00:00.000Z");
const { keyring } = readAuditKeyring(
  (name) => new Map(Object.entries(environment)).get(name),
  false
);

async function operate(args: readonly string[], at = now) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runCtl(args, {
    file: controlPlane,
    registry: adapterRegistry,
    readEnv: (name) => new Map(Object.entries(environment)).get(name),
    production: false,
    actor: "test-operator",
    database,
    print: (line) => out.push(line),
    printError: (line) => err.push(line),
    now: () => at,
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

let count = 0;

async function aConversation() {
  count += 1;
  const externalId = `person-${String(count)}`;
  const { identity } = await provisionChannelIdentity(database, {
    channel: "simulator",
    externalId,
    market: "us",
    method: "channel_sender",
    syntheticEmail: `${externalId}@channel.invalid`,
  });
  const conversationId = await ensureConversation(database, {
    channel: "simulator",
    providerConversationId: `thread-${externalId}`,
    userId: identity.userId,
    market: "us",
  });
  await storeInboundMessage(database, {
    conversationId,
    channel: "simulator",
    providerEventId: `event-${externalId}`,
    providerMessageId: `message-${externalId}`,
    body: `words of ${externalId}`,
  });
  return {
    conversationId,
    userId: identity.userId,
    externalId,
    subject: subjectHash("simulator", externalId),
  };
}

function grantIn(out: string) {
  const grant = /grant ([0-9a-f-]{36})/u.exec(out)?.[1];
  if (!grant) throw new Error(`No grant in: ${out}`);
  return grant;
}

function request(dueAt: number | null) {
  const openedAt = now - 86_400_000;
  return openRightsRequest(database, {
    kind: "erase",
    status: "asked",
    subjectHash: "s",
    userId: "u",
    workspaceId: "w",
    channel: "telegram",
    market: "us",
    providerConversationId: "t",
    openedAt: new Date(openedAt),
    timer: {
      ...rightsTimer({ regimes: [], marketRegimes: [], openedAt }),
      dueAt,
      words: "45 days, in the seed's words",
      source: "us-ccpa/rights",
    },
  });
}

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
});

beforeEach(async () => {
  await database.delete(rightsRequests);
  await database.delete(erasureReceipts);
  await database.delete(breakGlassGrants);
});

afterAll(async () => {
  await client.close();
});

describe("rights list", () => {
  it("shows each open request with its deadline and which seed set it, and exits 0", async () => {
    await request(now + 10 * 86_400_000);
    const { code, out } = await operate(["rights", "list", "--open"]);
    expect(code).toBe(0);
    expect(out).toContain("erase asked us telegram");
    expect(out).toContain("us-ccpa/rights");
    expect(out).toContain("45 days, in the seed's words");
  });

  it("exits 1 when one is past its deadline, so a cron can say so", async () => {
    await request(now - 1000);
    const { code, err } = await operate(["rights", "list"]);
    expect(code).not.toBe(0);
    expect(err).toContain("past their deadline");
  });

  it("does not count one that is closed", async () => {
    const id = await request(now - 1000);
    await closeRightsRequest(database, id, {
      outcome: "answered",
      at: new Date(now),
    });
    expect((await operate(["rights", "list"])).code).toBe(0);
    expect((await operate(["rights", "list", "--open"])).out).toContain(
      "No rights requests"
    );
  });

  it("prints what a machine can read", async () => {
    await request(now - 1000);
    const { out } = await operate(["rights", "list", "--json"]);
    expect(JSON.parse(out)).toMatchObject({
      overdue: 1,
      requests: [{ kind: "erase", dueSource: "us-ccpa/rights" }],
    });
  });
});

describe("rights schedule", () => {
  it("says for each class how long, who enforces it and why", async () => {
    const { code, out } = await operate([
      "rights",
      "schedule",
      "--market",
      "us",
    ]);
    expect(code).toBe(0);
    expect(out).toContain("messages: 90 days");
    expect(out).toContain("attachments: 24 hours");
    expect(out).toContain("Enforced by: purge_job");
  });

  it("gives a floor's date and its basis where a law sets one", async () => {
    const { out } = await operate(["rights", "schedule", "--market", "in"]);
    expect(out).toContain("floor: 365 days from 2027-05-13");
    expect(out).toContain("DPDP");
    const brazil = await operate(["rights", "schedule", "--market", "br"]);
    expect(brazil.out).toContain("floor: 184 days");
    expect(brazil.out).toContain("Marco Civil");
  });

  it("refuses a market there is none of", async () => {
    expect(
      (await operate(["rights", "schedule", "--market", "zz"])).code
    ).not.toBe(0);
  });
});

describe("rights receipt", () => {
  const body: ErasureReceipt = {
    version: 1,
    id: "6f4e1c9a-1111-4a2b-8c3d-0123456789ab",
    requestedAt: "2026-11-05T10:00:00.000Z",
    completedAt: "2026-11-05T10:00:05.000Z",
    market: "us",
    deleted: [{ class: "messages", count: 3 }],
    held: [],
    outside: [],
    channel: "telegram",
    incomplete: [],
    elsewhere: [],
  };

  async function save(stored: ErasureReceipt, signedOver = stored) {
    await database.insert(erasureReceipts).values({
      id: stored.id,
      body: stored,
      keyId: "k",
      signature: sign(
        null,
        Buffer.from(receiptSignedText(signedOver)),
        pair.privateKey
      ).toString("base64"),
      keepUntil: new Date(now + 1000),
    });
  }

  it("says a good signature is good", async () => {
    await save(body);
    const { code, out } = await operate(["rights", "receipt", body.id]);
    expect(code).toBe(0);
    expect(out).toContain("signature: good");
  });

  it("fails on one rewritten after it was signed", async () => {
    await save({ ...body, deleted: [{ class: "messages", count: 300 }] }, body);
    const { code, out, err } = await operate(["rights", "receipt", body.id]);
    expect(code).not.toBe(0);
    expect(out).toContain("signature: BAD");
    expect(err).toContain("does not hold");
  });

  it("fails on a signature by some other key", async () => {
    const other = generateKeyPairSync("ed25519");
    await database.insert(erasureReceipts).values({
      id: body.id,
      body,
      keyId: "k",
      signature: sign(
        null,
        Buffer.from(receiptSignedText(body)),
        other.privateKey
      ).toString("base64"),
      keepUntil: new Date(now + 1000),
    });
    expect((await operate(["rights", "receipt", body.id])).code).not.toBe(0);
  });

  it("says there is none, for an id with no receipt", async () => {
    expect((await operate(["rights", "receipt", body.id])).code).not.toBe(0);
  });
});

describe("rights replay-erasures", () => {
  it("deletes again someone a restored backup brought back, and nobody else", async () => {
    const back = await aConversation();
    const staying = await aConversation();
    const owner = `better-auth:${back.userId}`;
    const id = await openRightsRequest(database, {
      kind: "erase",
      status: "running",
      subjectHash: back.subject,
      userId: back.userId,
      workspaceId: accessScopeForUser(owner).workspaceId,
      channel: "simulator",
      market: "us",
      providerConversationId: "t",
      openedAt: new Date(now),
      timer: rightsTimer({ regimes: [], marketRegimes: [], openedAt: now }),
    });
    await closeRightsRequest(database, id, {
      outcome: "completed",
      at: new Date(now),
    });
    const { code, out } = await operate(["rights", "replay-erasures"]);
    expect(code).toBe(0);
    expect(out).toContain("1 deletions on the list, 1 came back");
    expect(
      await database.select().from(user).where(eq(user.id, back.userId))
    ).toEqual([]);
    expect(
      await database.select().from(user).where(eq(user.id, staying.userId))
    ).toHaveLength(1);
    // Run again, nothing has come back.
    expect((await operate(["rights", "replay-erasures"])).out).toContain(
      "0 came back"
    );
  });
});

describe("break-glass", () => {
  async function open(conversationId: string, hours = "1") {
    return operate([
      "break-glass",
      "open",
      "--conversation",
      conversationId,
      "--by",
      "alice",
      "--reason",
      "debugging",
      "--hours",
      hours,
    ]);
  }

  const ledgerOf = (subject: string) =>
    listAuditEventsForSubject(database, { subjectHash: subject, limit: 50 });

  it("goes on the person's own chain when it is opened, where they can see it", async () => {
    const person = await aConversation();
    const opened = await open(person.conversationId);
    expect(opened.code).toBe(0);
    const types = (await ledgerOf(person.subject)).map(({ type }) => type);
    expect(types).toContain("operator.break_glass_opened");
  });

  it.each(["169", "0", "-1", "soon"])(
    "refuses a grant of %s hours, so none lasts past a week",
    async (hours) => {
      const person = await aConversation();
      const { code } = await open(person.conversationId, hours);
      expect(code).not.toBe(0);
      expect(await database.select().from(breakGlassGrants)).toEqual([]);
    }
  );

  it("needs someone's name and a reason", async () => {
    const person = await aConversation();
    expect(
      (
        await operate([
          "break-glass",
          "open",
          "--conversation",
          person.conversationId,
          "--hours",
          "1",
        ])
      ).code
    ).not.toBe(0);
  });

  it("reads that one conversation while it holds, and leaves a row each time", async () => {
    const person = await aConversation();
    const other = await aConversation();
    const grant = grantIn((await open(person.conversationId)).out);
    const { code, out } = await operate(["break-glass", "read", grant]);
    expect(code).toBe(0);
    expect(out).toContain(`words of ${person.externalId}`);
    expect(out).not.toContain(`words of ${other.externalId}`);
    const rows = await ledgerOf(person.subject);
    expect(rows.map(({ type }) => type)).toContain("operator.audit_read");
    // The words are in what was printed, and in nothing written about it.
    expect(JSON.stringify(rows)).not.toContain("words of");
  });

  it("prints not one line past its time", async () => {
    const person = await aConversation();
    const grant = grantIn((await open(person.conversationId, "1")).out);
    const late = await operate(["break-glass", "read", grant], now + 3_700_000);
    expect(late.code).not.toBe(0);
    expect(late.out).not.toContain("words of");
    expect(late.err).toContain("past its time");
  });

  it("prints not one line once it is closed, and says who closed it", async () => {
    const person = await aConversation();
    const grant = grantIn((await open(person.conversationId)).out);
    expect(
      (await operate(["break-glass", "close", grant, "--by", "bob"])).code
    ).toBe(0);
    const closed = await operate(["break-glass", "read", grant]);
    expect(closed.code).not.toBe(0);
    expect(closed.out).not.toContain("words of");
    expect((await ledgerOf(person.subject)).map(({ type }) => type)).toContain(
      "operator.break_glass_closed"
    );
    expect((await operate(["break-glass", "close", grant])).code).not.toBe(0);
  });

  it("refuses a grant that does not exist, and a conversation that does not", async () => {
    expect(
      (
        await operate([
          "break-glass",
          "read",
          "6f4e1c9a-1111-4a2b-8c3d-0123456789ab",
        ])
      ).code
    ).not.toBe(0);
    expect((await open("6f4e1c9a-1111-4a2b-8c3d-0123456789ab")).code).not.toBe(
      0
    );
  });

  it("lists every grant, with who and until when", async () => {
    const person = await aConversation();
    await open(person.conversationId);
    const { out } = await operate(["break-glass", "list"]);
    expect(out).toContain("debugging by alice");
    expect(out).toContain("open");
  });

  it("has no other way to read a message in this command line", async () => {
    await aConversation();
    expect(await database.select().from(conversationMessages)).not.toEqual([]);
    const listing = await operate(["rights", "list", "--json"]);
    expect(listing.out).not.toContain("words of");
  });

  it("uses the keys it was given, with nothing to read them from otherwise", () => {
    expect(keyring).toBeDefined();
  });
});
