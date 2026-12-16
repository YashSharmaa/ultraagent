/**
 * A replay after a restore keeps what a market's floor keeps (cold audit 151): it deletes again
 * with the same floors a live erasure uses, so a Brazil person's processing logs stay their 184
 * days, and the signed receipt says they were held. The harness is the replay test's own: a real
 * backup of a real database, a list outside it, and `rights replay-erasures`. Made-up person.
 */
import { generateKeyPairSync } from "node:crypto";
import { chmod, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import { rightsTimer } from "@core/rights/timer";
import { user } from "@db/schema/auth";
import { telemetrySpans } from "@db/schema/audit";
import { conversationMessages } from "@db/schema/messaging";
import { erasureReceipts } from "@db/schema/rights";
import { readAuditKeyring } from "@db/services/audit/keys";
import { eraseSubjectRows, readErasureScope } from "@db/services/erasure";
import { appendErasureEntry } from "@db/services/erasure-list";
import {
  ensureConversation,
  provisionChannelIdentity,
  storeInboundMessage,
} from "@db/services/messaging";
import {
  markReceiptOwed,
  openRightsRequest,
  saveErasureReceipt,
} from "@db/services/rights";
import { accessScopeForUser } from "@shared/identity/access-scope";
import { subjectHash } from "@shared/identity/subject-hash";
import { runCtl } from "../../scripts/ctl/commands";

// Each case takes and restores real database copies; the whole suite runs these beside 2,000
// other files, where the default 5 s was lost to load alone (the verifier's full gate).
vi.setConfig({ testTimeout: 30_000 });

// A made-up ledger key, built here at run time and never written down.
const pair = generateKeyPairSync("ed25519");
const seed = pair.privateKey
  .export({ format: "der", type: "pkcs8" })
  .subarray(-32)
  .toString("base64");
let anchorDir = "";
let workDir = "";
const environment = () =>
  new Map(
    Object.entries({
      AUDIT_MASTER_KEY: Buffer.alloc(32, 7).toString("base64"),
      AUDIT_SIGNING_KEY: seed,
      AUDIT_VERIFY_KEY: pair.publicKey
        .export({ format: "der", type: "spki" })
        .toString("base64"),
      AUDIT_ANCHOR_DIR: anchorDir,
    })
  );
const readEnv = (name: string) => environment().get(name);
const keyring = () => {
  const { keyring: ring } = readAuditKeyring(readEnv, false);
  if (!ring) throw new Error("no test keyring");
  return ring;
};
const erasedAt = Date.parse("2026-11-12T09:00:00.000Z");
const restoredAt = Date.parse("2026-11-14T09:00:00.000Z");
const cell = controlPlane.cell.id;

function openDatabase(client: PGlite) {
  return drizzle(client);
}
type Database = ReturnType<typeof openDatabase>;

/** The deployment's write-once store, as the erasure path finds it. */
async function theStore() {
  const store = await createComposition({
    file: controlPlane,
    registry: adapterRegistry,
    readEnv,
    production: false,
  }).anchor();
  if (!store) throw new Error("no store serves this test");
  return store.port;
}

async function operate(
  database: Database,
  args: readonly string[],
  at = restoredAt
) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runCtl(args, {
    file: controlPlane,
    registry: adapterRegistry,
    readEnv,
    production: false,
    actor: "test-operator",
    database,
    print: (line) => out.push(line),
    printError: (line) => err.push(line),
    now: () => at,
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

/** Someone with a number, a name and words, every one of which must stay off the list. */
interface Person {
  readonly userId: string;
  readonly workspaceId: string;
  readonly externalId: string;
  readonly phone: string;
  readonly name: string;
  readonly words: string;
  readonly subject: string;
}

async function aPerson(database: Database, n: number): Promise<Person> {
  const phone = `+1202555${String(1000 + n)}`;
  const externalId = `tg-${String(778_000 + n)}`;
  const name = `Priya Ramaswamy ${String(n)}`;
  const words = `my secret plan for the harbour picnic number ${String(n)}`;
  const { identity } = await provisionChannelIdentity(database, {
    channel: "simulator",
    externalId,
    market: "br",
    method: "channel_sender",
    verifiedPhone: phone,
    syntheticEmail: `${externalId}@channel.invalid`,
  });
  await database.update(user).set({ name }).where(eq(user.id, identity.userId));
  const conversationId = await ensureConversation(database, {
    channel: "simulator",
    providerConversationId: `thread-${externalId}`,
    userId: identity.userId,
    market: "br",
  });
  await storeInboundMessage(database, {
    conversationId,
    channel: "simulator",
    providerEventId: `event-${externalId}`,
    providerMessageId: `message-${externalId}`,
    body: words,
  });
  // The turn's processing log: a trace with no words in it, which Brazil keeps 184 days.
  await database
    .update(conversationMessages)
    .set({ traceId: `trace-${externalId}` })
    .where(eq(conversationMessages.conversationId, conversationId));
  await database.insert(telemetrySpans).values({
    traceId: `trace-${externalId}`,
    spanId: `span-${externalId}`,
    name: "turn",
    startedAt: new Date(erasedAt - 120_000),
    durationMs: 12,
    outcome: "ok",
    attributes: {},
  });
  return {
    userId: identity.userId,
    workspaceId: accessScopeForUser(`better-auth:${identity.userId}`)
      .workspaceId,
    externalId,
    phone,
    name,
    words,
    subject: subjectHash("simulator", externalId),
  };
}

/**
 * What the erasure path does, in its order: the rows go, the receipt is signed and saved, the
 * deletion goes on the list outside, and the receipt is owed. `list: false` is a deletion whose
 * write to the store did not get through.
 */
async function erase(
  database: Database,
  person: Person,
  options: { readonly list: boolean } = { list: true }
) {
  const requestId = await openRightsRequest(database, {
    kind: "erase",
    status: "running",
    subjectHash: person.subject,
    userId: person.userId,
    workspaceId: person.workspaceId,
    channel: "simulator",
    market: "br",
    providerConversationId: `thread-${person.externalId}`,
    openedAt: new Date(erasedAt - 60_000),
    timer: rightsTimer({
      regimes: [],
      marketRegimes: [],
      openedAt: erasedAt - 60_000,
    }),
  });
  const scope = await readErasureScope(database, { userId: person.userId });
  const subjects = [
    person.subject,
    ...scope.identities.flatMap((identity) =>
      identity.phone ? [subjectHash("waitlist", identity.phone)] : []
    ),
  ];
  await eraseSubjectRows(database, {
    userId: person.userId,
    workspaceId: person.workspaceId,
    subjectHashes: subjects,
    market: "br",
    now: new Date(erasedAt),
    messageFloor: undefined,
    traceFloor: undefined,
    keyring: undefined,
  });
  const body = {
    version: 1 as const,
    id: requestId,
    requestedAt: new Date(erasedAt - 60_000).toISOString(),
    completedAt: new Date(erasedAt).toISOString(),
    market: "br",
    deleted: [],
    held: [],
    outside: [],
    channel: "simulator",
    incomplete: [],
    elsewhere: [],
  };
  await saveErasureReceipt(database, {
    id: requestId,
    body,
    keyId: keyring().keyId ?? "",
    signature: "unused-here",
    keepUntil: new Date(erasedAt + 400 * 86_400_000),
  });
  if (options.list) {
    await appendErasureEntry({
      anchor: await theStore(),
      keyring: keyring(),
      cell,
      listed: {
        requestId,
        receiptId: requestId,
        userId: person.userId,
        workspaceId: person.workspaceId,
        market: "br",
        channel: "simulator",
        subjectHashes: subjects,
        at: erasedAt,
      },
      now: erasedAt,
      ctl: { market: "deployment", signal: AbortSignal.timeout(5000) },
    });
  }
  await markReceiptOwed(database, requestId, { receiptId: requestId });
  return requestId;
}

async function present(database: Database, person: Person) {
  const rows = await database
    .select({ id: user.id })
    .from(user)
    .where(eq(user.id, person.userId));
  return rows.length === 1;
}

/**
 * The schema, migrated once for the file: each case starts from a copy of it, so a full run under
 * load spends its time on the restores and replays it checks, not on 12 migrations.
 */
let migrated: Blob | File | undefined;
async function migratedDatabase() {
  if (!migrated) {
    const first = new PGlite();
    await migrate(openDatabase(first), { migrationsFolder: "db/migrations" });
    migrated = await first.dumpDataDir("none");
    await first.close();
  }
  return new PGlite({ loadDataDir: migrated });
}

/** A live database, a backup of it taken before anyone is deleted, and that backup restored. */
async function scenario(count: number) {
  const live = await migratedDatabase();
  const liveDb = openDatabase(live);
  const people: Person[] = [];
  for (let n = 0; n < count; n += 1) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- In order, so ids are stable.
    people.push(await aPerson(liveDb, n + count * 10));
  }
  const backup = await live.dumpDataDir("none");
  return {
    live,
    liveDb,
    people,
    async restore() {
      const restored = new PGlite({ loadDataDir: backup });
      return {
        client: restored,
        db: openDatabase(restored),
      };
    },
  };
}

async function freshAnchor() {
  if (anchorDir) {
    await chmod(anchorDir, 0o700).catch(() => undefined);
    await rm(anchorDir, { recursive: true, force: true });
  }
  anchorDir = await mkdtemp(join(workDir, "anchor-"));
}

beforeAll(async () => {
  workDir = await mkdtemp(join(tmpdir(), "rba-replay-"));
  await migratedDatabase().then((database) => database.close());
});

afterAll(async () => {
  await rm(workDir, { recursive: true, force: true });
});

describe("a replay in a market with a floor (cold audit 151)", () => {
  it("keeps a Brazil person's processing logs, and says so on the receipt", async () => {
    await freshAnchor();
    const world = await scenario(1);
    const [gone] = world.people;
    if (!gone) throw new Error("fixture");
    await erase(world.liveDb, gone);
    const { client, db } = await world.restore();
    const { code, err } = await operate(db, ["rights", "replay-erasures"]);
    expect(err).toBe("");
    expect(code).toBe(0);
    expect(await present(db, gone)).toBe(false);
    expect(
      await db
        .select({ id: telemetrySpans.spanId })
        .from(telemetrySpans)
        .where(eq(telemetrySpans.traceId, `trace-${gone.externalId}`)),
      "the replay deleted logs Brazil's floor keeps"
    ).toHaveLength(1);
    const receipts = await db.select().from(erasureReceipts);
    const replayed = receipts.find(
      (row) =>
        JSON.stringify(row.body).includes('"traces"') &&
        row.signature !== "unused-here"
    );
    expect(JSON.stringify(replayed?.body.held ?? [])).toContain(
      "br-marco-civil/application-logs-6-months"
    );
    await client.close();
    await world.live.close();
  });
});
