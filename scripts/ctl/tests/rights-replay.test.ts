/**
 * Erased stays erased across a restore (decisions RBA1 to RBA6). A real backup of a real
 * database is taken (PGlite's own data directory), someone is deleted after it, the backup is
 * restored, and `rights replay-erasures` has to delete them again from the list kept outside the
 * database. The list holds nothing about anyone; a list cut short or changed fails loudly and is
 * not acted on; a replay writes one signed receipt per person and finds nobody the second time.
 */
import { generateKeyPairSync } from "node:crypto";
import {
  chmod,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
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
import { conversationMessages } from "@db/schema/messaging";
import { erasureReceipts } from "@db/schema/rights";
import { waitlistEntries } from "@db/schema/waitlist";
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
import { runCtl } from "../commands";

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

function digitsOf(value: string) {
  return value.replaceAll(/\D/gu, "");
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
    market: "us",
    method: "channel_sender",
    verifiedPhone: phone,
    syntheticEmail: `${externalId}@channel.invalid`,
  });
  await database.update(user).set({ name }).where(eq(user.id, identity.userId));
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
    body: words,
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
    market: "us",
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
    market: "us",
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
    market: "us",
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
        market: "us",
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

async function storedFiles() {
  const folder = join(anchorDir, "erasures", cell);
  const names = (await readdir(folder)).toSorted();
  return names.map((name) => join(folder, name));
}

beforeAll(async () => {
  workDir = await mkdtemp(join(tmpdir(), "rba-replay-"));
  await migratedDatabase().then((database) => database.close());
});

afterAll(async () => {
  await rm(workDir, { recursive: true, force: true });
});

describe("a restore and the deletions after its backup", () => {
  it("deletes again someone erased after the backup was taken, and nobody else", async () => {
    await freshAnchor();
    const world = await scenario(2);
    const [gone, staying] = world.people;
    if (!gone || !staying) throw new Error("fixture");
    await erase(world.liveDb, gone);
    expect(await present(world.liveDb, gone)).toBe(false);

    const { client, db } = await world.restore();
    // The restored database is the backup: it has them back, and its own list does not know.
    expect(await present(db, gone)).toBe(true);
    const { code, out, err } = await operate(db, ["rights", "replay-erasures"]);
    expect(err).toBe("");
    expect(code).toBe(0);
    expect(out).toContain("1 entries, checks hold");
    expect(out).toContain("1 deletions on the list, 1 came back");
    expect(await present(db, gone)).toBe(false);
    // Their words are sealed at rest (DAR3): read through the column, never matched in SQL.
    expect(
      (await db.select().from(conversationMessages)).filter(
        (row) => row.body === gone.words
      )
    ).toEqual([]);
    expect(await present(db, staying)).toBe(true);
    await client.close();
    await world.live.close();
  });
});

describe("what the list holds", () => {
  it("names nobody: no number, name or words of theirs, in the store or a shipped copy", async () => {
    await freshAnchor();
    const world = await scenario(2);
    for (const person of world.people) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One chain, in order.
      await erase(world.liveDb, person);
    }
    const copy = join(workDir, `copy-${String(Date.now())}.jsonl`);
    const exported = await operate(world.liveDb, [
      "rights",
      "erasure-list",
      "export",
      "--out",
      copy,
    ]);
    expect(exported.code).toBe(0);
    const texts = [
      ...(await Promise.all(
        (await storedFiles()).map((path) => readFile(path, "utf8"))
      )),
      await readFile(copy, "utf8"),
    ];
    expect(texts).toHaveLength(3);
    for (const text of texts) {
      for (const person of world.people) {
        expect(text).not.toContain(person.phone);
        expect(text).not.toContain(digitsOf(person.phone));
        expect(text).not.toContain(digitsOf(person.phone).slice(-10));
        expect(text).not.toContain(person.externalId);
        expect(text).not.toContain(person.name);
        expect(text).not.toContain(person.name.split(" ")[0] ?? "");
        for (const word of person.words
          .split(" ")
          .filter((w) => w.length > 4)) {
          expect(text).not.toContain(word);
        }
      }
    }
    await world.live.close();
  });
});

describe("a list that has been cut or changed", () => {
  async function shipped() {
    await freshAnchor();
    const world = await scenario(3);
    for (const person of world.people) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One chain, in order.
      await erase(world.liveDb, person);
    }
    const copy = join(workDir, `copy-${String(Math.random()).slice(2)}.jsonl`);
    expect(
      (
        await operate(world.liveDb, [
          "rights",
          "erasure-list",
          "export",
          "--out",
          copy,
        ])
      ).code
    ).toBe(0);
    const lines = (await readFile(copy, "utf8")).trimEnd().split("\n");
    expect(lines).toHaveLength(4);
    const { client, db } = await world.restore();
    return { world, lines, client, db };
  }

  async function replayFrom(db: Database, lines: readonly string[]) {
    const path = join(workDir, `bad-${String(Math.random()).slice(2)}.jsonl`);
    await writeFile(path, `${lines.join("\n")}\n`);
    return operate(db, ["rights", "replay-erasures", "--from", path]);
  }

  it("replays a whole shipped copy", async () => {
    const { world, lines, client, db } = await shipped();
    const { code, out } = await replayFrom(db, lines);
    expect(code).toBe(0);
    expect(out).toContain("a shipped copy, 3 entries, checks hold");
    expect(out).toContain("3 came back");
    await client.close();
    await world.live.close();
  });

  it("fails loudly on a copy cut short, and on one with an entry taken out", async () => {
    const { world, lines, client, db } = await shipped();
    const cut = await replayFrom(db, lines.slice(0, 2));
    expect(cut.code).toBe(1);
    expect(cut.err).toContain("cut short");
    const sealKept = await replayFrom(db, [
      ...lines.slice(0, 2),
      lines[3] ?? "",
    ]);
    expect(sealKept.code).toBe(1);
    expect(sealKept.err).toContain("does not match");
    const middle = await replayFrom(db, [
      lines[0] ?? "",
      lines[2] ?? "",
      lines[3] ?? "",
    ]);
    expect(middle.code).toBe(1);
    expect(middle.err).toContain("missing");
    const halfLine = await replayFrom(db, [
      ...lines.slice(0, 3),
      (lines[3] ?? "").slice(0, 40),
    ]);
    expect(halfLine.code).toBe(1);
    await client.close();
    await world.live.close();
  });

  it("fails loudly on a changed entry, and touches nobody it names", async () => {
    const { world, lines, client, db } = await shipped();
    const [first, second] = world.people;
    if (!first || !second) throw new Error("fixture");
    // Someone points the first entry at a person nobody erased.
    const bystander = await aPerson(db, 999);
    const changed = (lines[0] ?? "").replace(first.userId, bystander.userId);
    expect(changed).not.toBe(lines[0]);
    const result = await replayFrom(db, [changed, ...lines.slice(1)]);
    expect(result.code).toBe(1);
    expect(result.err).toContain("signature does not hold");
    expect(await present(db, bystander)).toBe(true);
    // A changed number in the chain is caught too.
    const renumbered = (lines[1] ?? "").replace('"seq":1', '"seq":5');
    expect(
      (await replayFrom(db, [lines[0] ?? "", renumbered, ...lines.slice(2)]))
        .code
    ).toBe(1);
    await client.close();
    await world.live.close();
  });

  it("fails loudly when the store's own copy is cut or changed, or there is no list at all", async () => {
    const { world, client, db } = await shipped();
    const files = await storedFiles();
    const middle = files[1] ?? "";
    await chmod(middle, 0o600);
    const original = await readFile(middle, "utf8");
    await writeFile(middle, original.replace('"market":"us"', '"market":"in"'));
    const altered = await operate(db, ["rights", "replay-erasures"]);
    expect(altered.code).toBe(1);
    expect(altered.err).toContain("fails its own checks");
    await rm(middle);
    const gap = await operate(db, ["rights", "replay-erasures"]);
    expect(gap.code).toBe(1);
    expect(gap.err).toContain("missing");
    const none = await operate(db, [
      "rights",
      "replay-erasures",
      "--from",
      join(workDir, "no-such-copy.jsonl"),
    ]);
    expect(none.code).toBe(1);
    expect(none.err).toContain("is missing");
    await client.close();
    await world.live.close();
  });

  it("fails when the list lacks a deletion the database knows of, until it is shipped", async () => {
    await freshAnchor();
    const world = await scenario(2);
    const [listed, unlisted] = world.people;
    if (!listed || !unlisted) throw new Error("fixture");
    await erase(world.liveDb, listed);
    await erase(world.liveDb, unlisted, { list: false });
    const short = await operate(world.liveDb, ["rights", "replay-erasures"]);
    expect(short.code).toBe(1);
    expect(short.err).toContain("lacks 1 deletions");
    const ship = await operate(world.liveDb, [
      "rights",
      "erasure-list",
      "ship",
    ]);
    expect(ship.code).toBe(0);
    expect(ship.out).toContain(
      "2 deletions in this database's window, 1 added"
    );
    expect(
      (await operate(world.liveDb, ["rights", "erasure-list", "verify"])).code
    ).toBe(0);
    expect(
      (await operate(world.liveDb, ["rights", "replay-erasures"])).code
    ).toBe(0);
    await world.live.close();
  });
});

describe("a replay run twice", () => {
  it("writes one signed receipt per person deleted again, and nothing the second time", async () => {
    await freshAnchor();
    const world = await scenario(3);
    const [a, b, staying] = world.people;
    if (!a || !b || !staying) throw new Error("fixture");
    await erase(world.liveDb, a);
    await erase(world.liveDb, b);
    const { client, db } = await world.restore();
    const before = await db
      .select({ id: erasureReceipts.id })
      .from(erasureReceipts);
    const first = await operate(db, ["rights", "replay-erasures"]);
    expect(first.code).toBe(0);
    expect(first.out).toContain("2 deletions on the list, 2 came back");
    const ids = [...first.out.matchAll(/receipt ([0-9a-f-]{36})/gu)].map(
      (match) => match[1] ?? ""
    );
    expect(ids).toHaveLength(2);
    for (const id of ids) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Each is checked as any receipt is.
      const checked = await operate(db, ["rights", "receipt", id]);
      expect(checked.code).toBe(0);
      expect(checked.out).toContain("signature: good");
    }
    const after = await db
      .select({ id: erasureReceipts.id })
      .from(erasureReceipts);
    expect(after.length - before.length).toBe(2);

    const second = await operate(db, ["rights", "replay-erasures"]);
    expect(second.code).toBe(0);
    expect(second.out).toContain("0 came back");
    expect(second.out).not.toContain("receipt ");
    expect(
      (await db.select({ id: erasureReceipts.id }).from(erasureReceipts)).length
    ).toBe(after.length);
    expect(await present(db, staying)).toBe(true);
    await client.close();
    await world.live.close();
  });
});

describe("the verifier's attacks on the list (RBV)", () => {
  async function erasedAndShipped(count: number, sealedAt = restoredAt) {
    await freshAnchor();
    const world = await scenario(count);
    for (const person of world.people) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One chain, in order.
      await erase(world.liveDb, person);
    }
    const copy = join(workDir, `copy-${String(Math.random()).slice(2)}.jsonl`);
    expect(
      (
        await operate(
          world.liveDb,
          ["rights", "erasure-list", "export", "--out", copy],
          sealedAt
        )
      ).code
    ).toBe(0);
    return { world, copy };
  }

  async function replayText(db: Database, text: string) {
    const path = join(
      workDir,
      `attack-${String(Math.random()).slice(2)}.jsonl`
    );
    await writeFile(path, text);
    return operate(db, ["rights", "replay-erasures", "--from", path]);
  }

  it("fails loudly on an older copy, though every line of it is genuine, and still deletes whoever it names", async () => {
    // The copy beside the dump, or any night's but the newest, knows only who went before it.
    const { world, copy } = await erasedAndShipped(
      2,
      restoredAt - 47 * 60 * 60 * 1000
    );
    const [first] = world.people;
    if (!first) throw new Error("fixture");
    const { client, db } = await world.restore();
    const result = await operate(db, [
      "rights",
      "replay-erasures",
      "--from",
      copy,
    ]);
    expect(result.code).toBe(1);
    expect(result.err).toContain("sealed");
    expect(result.err).toContain("47 hours");
    // What it does name is genuine, so they are deleted again all the same.
    expect(await present(db, first)).toBe(false);
    await client.close();
    await world.live.close();
  });

  it("fails loudly on a copy whose lines are reordered, or an empty file", async () => {
    const { world, copy } = await erasedAndShipped(3);
    const lines = (await readFile(copy, "utf8")).trimEnd().split("\n");
    const { client, db } = await world.restore();
    const swapped = await replayText(
      db,
      `${[lines[1], lines[0], lines[2], lines[3]].join("\n")}\n`
    );
    expect(swapped.code).toBe(1);
    expect(swapped.err).toContain("fails its own checks");
    for (const person of world.people) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Each checked.
      expect(await present(db, person)).toBe(true);
    }
    const empty = await replayText(db, "");
    expect(empty.code).toBe(1);
    expect(empty.err).toContain("cut short");
    await client.close();
    await world.live.close();
  });

  it("fails loudly when one stored entry is swapped for another's bytes", async () => {
    const { world } = await erasedAndShipped(3);
    const files = await storedFiles();
    const [zero, one] = files;
    if (!zero || !one) throw new Error("fixture");
    await chmod(one, 0o600);
    await writeFile(one, await readFile(zero, "utf8"));
    const { client, db } = await world.restore();
    const result = await operate(db, ["rights", "replay-erasures"]);
    expect(result.code).toBe(1);
    expect(result.err).toContain("another entry's key");
    await client.close();
    await world.live.close();
  });

  it("deletes again a number left on the waitlist before the backup, whose account came after it", async () => {
    await freshAnchor();
    const live = await migratedDatabase();
    const liveDb = openDatabase(live);
    const phone = "+12025555321";
    const numberHash = subjectHash("waitlist", phone);
    await liveDb.insert(waitlistEntries).values({
      numberHash,
      sealedNumber: "sealed-made-up",
      country: "US",
      market: "us",
      consentWording: "0123456789abcdef",
      consentedAt: new Date(erasedAt - 86_400_000),
      expiresAt: new Date(erasedAt + 86_400_000 * 90),
    });
    const backup = await live.dumpDataDir("none");
    // After the backup: they start chatting with that number, and then ask to be deleted.
    const person = await aPerson(liveDb, 4321);
    expect(person.phone).toBe(phone);
    await erase(liveDb, person);
    const restored = new PGlite({ loadDataDir: backup });
    const db = openDatabase(restored);
    const waiting = () =>
      db
        .select({ numberHash: waitlistEntries.numberHash })
        .from(waitlistEntries)
        .where(eq(waitlistEntries.numberHash, numberHash));
    expect(await waiting()).toHaveLength(1);
    const first = await operate(db, ["rights", "replay-erasures"]);
    expect(first.err).toBe("");
    expect(first.code).toBe(0);
    expect(first.out).toContain("1 came back");
    expect(await waiting()).toEqual([]);
    const again = await operate(db, ["rights", "replay-erasures"]);
    expect(again.code).toBe(0);
    expect(again.out).toContain(" 0 came back");
    await restored.close();
    await live.close();
  });
});
