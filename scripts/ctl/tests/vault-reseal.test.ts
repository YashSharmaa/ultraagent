/**
 * `pnpm ctl vault reseal` after a key rotation, on real SQL: a Google connection sealed under the
 * old key opens with the new key alone once it has run (cold audit 152), and so does a code
 * project's sealed key (A2V13); the stores it does not cover are named so the old key is not
 * destroyed while they still need it.
 */
import { randomBytes } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type * as Schema from "@db/schema";
import { user } from "@db/schema/auth";
import { linkConfirmations } from "@db/schema/confirmations";
import { conversationMessages } from "@db/schema/messaging";

const client = new PGlite();
const testDb = drizzle(client);

/** Made-up keys, built at run time. */
const oldKey = randomBytes(32).toString("base64");
const newKey = randomBytes(32).toString("base64");
/** The deployment's key now, and the one before it while a rotation is under way. */
const keys = new Map<"current" | "previous", string>([["current", oldKey]]);

vi.mock("@db", async () => ({
  ...(await vi.importActual<typeof Schema>("@db/schema")),
  get db() {
    return testDb;
  },
}));
vi.mock("@db/services/installation-secrets", () => ({
  getInstallationSecrets: () =>
    Promise.resolve({ secretEncryptionKey: keys.get("current") }),
}));
vi.mock("@shared/environment", () => ({
  env: {
    get SECRET_ENCRYPTION_KEY_PREVIOUS() {
      return keys.get("previous");
    },
  },
}));

const { holdConnectorGrant, readConnectorAccount, releaseHeldGrant } =
  await import("@db/services/connectors");
const { identityForRestore, openProject } =
  await import("@db/services/compute-projects");
const { ensureConversation } = await import("@db/services/messaging");
const { runFieldsStanding, runFieldsUnseal, runVaultReseal } =
  await import("../vault");

beforeAll(async () => {
  await migrate(testDb, { migrationsFolder: "db/migrations" });
  await testDb
    .insert(user)
    .values({ id: "owner", name: "n", email: "owner@channel.invalid" });
});

afterAll(async () => {
  await client.close();
});

describe("vault reseal", () => {
  it("seals connections again under the new key, and names what it does not cover", async () => {
    await holdConnectorGrant({
      userId: "owner",
      provider: "google",
      subjectHash: "h",
      market: "us",
      now: Date.now(),
      grant: {
        accessToken: "access-google",
        refreshToken: "refresh-google",
        expiresAt: Date.now() + 3_600_000,
        abilities: ["mail.read"],
      },
    });
    const [held] = await testDb.select().from(linkConfirmations);
    if (!held) throw new Error("Nothing was held.");
    await releaseHeldGrant(held);

    keys.set("current", newKey);
    keys.set("previous", oldKey);
    const printed: string[] = [];
    await runVaultReseal({
      readEnv: (name) =>
        name === "SECRET_ENCRYPTION_KEY"
          ? newKey
          : name === "SECRET_ENCRYPTION_KEY_PREVIOUS"
            ? oldKey
            : undefined,
      database: testDb,
      print: (line) => printed.push(line),
    });
    expect(printed.join("\n")).toMatch(/connections: 1 sealed again/u);
    expect(printed.join("\n")).toMatch(/not covered/u);
    // The landing site's list is sealed under the current key alone too (cold check R5).
    expect(printed.join("\n")).toContain(
      "the website waitlist's sealed names and emails"
    );

    keys.delete("previous");
    expect((await readConnectorAccount("owner", "google"))?.accessToken).toBe(
      "access-google"
    );
  });

  it("seals a code project's key again, so it still restores once the old key is gone", async () => {
    keys.set("current", oldKey);
    keys.delete("previous");
    const conversationId = await ensureConversation(testDb, {
      channel: "telegram",
      providerConversationId: "reseal-chat",
      userId: "owner",
      market: "us",
    });
    const project = await openProject(testDb, {
      conversationId,
      ref: "project-ref-reseal",
      market: "us",
      now: Date.now(),
    });
    const before = await identityForRestore(testDb, project.id);
    expect(before).toBeDefined();

    keys.set("current", newKey);
    keys.set("previous", oldKey);
    const printed: string[] = [];
    await runVaultReseal({
      readEnv: (name) =>
        name === "SECRET_ENCRYPTION_KEY"
          ? newKey
          : name === "SECRET_ENCRYPTION_KEY_PREVIOUS"
            ? oldKey
            : undefined,
      database: testDb,
      print: (line) => printed.push(line),
    });
    expect(printed.join("\n")).toMatch(/code projects: 1 sealed again/u);
    expect(printed.join("\n")).not.toMatch(/not covered: code projects/u);

    keys.delete("previous");
    expect(
      await identityForRestore(testDb, project.id),
      "a code project's copies could no longer be opened once the old key was dropped"
    ).toBe(before);
  });

  it("seals the fields kept at rest again, so the transcript still opens once the old key is gone (DAR7)", async () => {
    const conversationId = await ensureConversation(testDb, {
      channel: "telegram",
      providerConversationId: "reseal-fields",
      userId: "owner",
      market: "us",
    });
    // Written while the old key was the deployment's, through the column, so sealed under it.
    vi.stubEnv("SECRET_ENCRYPTION_KEY", oldKey);
    await testDb.insert(conversationMessages).values({
      conversationId,
      channel: "telegram",
      direction: "in",
      body: "my locker code is with Meera",
      status: "received",
    });

    vi.stubEnv("SECRET_ENCRYPTION_KEY", newKey);
    vi.stubEnv("SECRET_ENCRYPTION_KEY_PREVIOUS", oldKey);
    const printed: string[] = [];
    await runVaultReseal({
      readEnv: (name) =>
        name === "SECRET_ENCRYPTION_KEY"
          ? newKey
          : name === "SECRET_ENCRYPTION_KEY_PREVIOUS"
            ? oldKey
            : undefined,
      database: testDb,
      print: (line) => printed.push(line),
    });
    expect(printed.join("\n")).toMatch(
      /fields kept at rest: 1 sealed again under the current key/u
    );

    vi.stubEnv("SECRET_ENCRYPTION_KEY_PREVIOUS", "");
    const [row] = await testDb
      .select({ body: conversationMessages.body })
      .from(conversationMessages)
      .where(eq(conversationMessages.conversationId, conversationId));
    expect(
      row?.body,
      "the transcript could no longer be read once the old key was dropped"
    ).toBe("my locker code is with Meera");
  });

  it("refuses to call the rotation done while a field is under a key neither opens", async () => {
    const conversationId = await ensureConversation(testDb, {
      channel: "telegram",
      providerConversationId: "reseal-lost",
      userId: "owner",
      market: "us",
    });
    vi.stubEnv("SECRET_ENCRYPTION_KEY", randomBytes(32).toString("base64"));
    await testDb.insert(conversationMessages).values({
      conversationId,
      channel: "telegram",
      direction: "in",
      body: "sealed under a key since lost",
      status: "received",
    });
    vi.stubEnv("SECRET_ENCRYPTION_KEY", newKey);
    await expect(
      runVaultReseal({
        readEnv: (name) =>
          name === "SECRET_ENCRYPTION_KEY"
            ? newKey
            : name === "SECRET_ENCRYPTION_KEY_PREVIOUS"
              ? oldKey
              : undefined,
        database: testDb,
        print: () => undefined,
      })
    ).rejects.toThrow(/fields kept at rest open under neither key/u);
    await testDb
      .delete(conversationMessages)
      .where(eq(conversationMessages.conversationId, conversationId));
  });
});

describe("vault unseal", () => {
  it("writes nothing back in the clear without --for-rollback", async () => {
    await expect(
      runFieldsUnseal(
        {
          readEnv: (name) =>
            name === "SECRET_ENCRYPTION_KEY" ? newKey : undefined,
          database: testDb,
          print: () => undefined,
        },
        { forRollback: false }
      )
    ).rejects.toThrow(/--for-rollback/u);
    const stored = await testDb.execute(
      sql`SELECT body FROM conversation_messages WHERE body NOT LIKE 'sf1.%'`
    );
    expect(stored.rows).toEqual([]);
  });
});

describe("vault fields", () => {
  it("says where each field stands by its stored form, and fails while any is not under the current key", async () => {
    vi.stubEnv("SECRET_ENCRYPTION_KEY", newKey);
    const printed: string[] = [];
    await runFieldsStanding({
      readEnv: (name) =>
        name === "SECRET_ENCRYPTION_KEY" ? newKey : undefined,
      database: testDb,
      print: (line) => printed.push(line),
    });
    expect(printed.join("\n")).toMatch(
      /conversation_messages\.body: 1 rows, 1 under the current key, 0 with anything in the clear\./u
    );
    expect(printed.join("\n")).not.toMatch(/Meera/u);

    await testDb.execute(
      sql`INSERT INTO conversation_messages (conversation_id, channel, direction, body, status) SELECT id, 'telegram', 'in', 'kept before sealing began', 'received' FROM conversations WHERE provider_conversation_id = 'reseal-fields'`
    );
    await expect(
      runFieldsStanding({
        readEnv: (name) =>
          name === "SECRET_ENCRYPTION_KEY" ? newKey : undefined,
        database: testDb,
        print: () => undefined,
      })
    ).rejects.toThrow(/not yet all under the current key/u);
  });
});
