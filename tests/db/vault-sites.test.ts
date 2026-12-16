/**
 * The vault on real SQL, for two promises it makes:
 * - An authenticator code is typed into the site it was saved for only. On a shared hosting name
 *   one name is a stranger to the next, so alice.github.io's code is never bob.github.io's (cold
 *   audit 144); login.example.com and www.example.com are still one site.
 * - Their own details are painted over wherever a page shows them, however many logins are newer
 *   than the contact that holds them (cold audit 328).
 */
import { randomBytes } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type * as Schema from "@db/schema";
import { user } from "@db/schema/auth";
import {
  serializeContactVaultPayload,
  serializeLoginVaultPayload,
  serializeTotpVaultPayload,
} from "@shared/vault/schema";

const client = new PGlite();
const testDb = drizzle(client);
/** A made-up key, built at run time. */
const key = randomBytes(32).toString("base64");

vi.mock("@db", async () => ({
  ...(await vi.importActual<typeof Schema>("@db/schema")),
  get db() {
    return testDb;
  },
}));
vi.mock("@db/services/installation-secrets", () => ({
  getInstallationSecrets: () => Promise.resolve({ secretEncryptionKey: key }),
}));

const { authenticatorCodeFor, saveVaultItem, shownDetailsOf, listVaultItems } =
  await import("@db/services/vault");

beforeAll(async () => {
  await migrate(testDb, { migrationsFolder: "db/migrations" });
  for (const id of ["alice", "carol"]) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- Two people, one after the other.
    await testDb
      .insert(user)
      .values({ id, name: id, email: `${id}@channel.invalid` });
  }
});

afterAll(async () => {
  await client.close();
});

/** A made-up authenticator setup key, built at run time. */
const setupKey = () => "JBSWY3DPEHPK3PXP".repeat(2);

describe("an authenticator code", () => {
  const scope = { userId: "alice", workspaceId: "ws-alice" };

  it("is never typed into another name on the same shared host", async () => {
    await saveVaultItem(scope, {
      account: "",
      kind: "totp",
      label: "Pages",
      secret: serializeTotpVaultPayload({
        kind: "totp",
        version: 1,
        origin: "https://alice.github.io",
        secret: setupKey(),
      }),
    });
    const [item] = await listVaultItems(scope);
    if (!item) throw new Error("Nothing was saved.");
    expect(
      await authenticatorCodeFor(scope, item.id, "https://bob.github.io")
    ).toMatchObject({ refused: "other_site" });
    expect(
      await authenticatorCodeFor(scope, item.id, "https://alice.github.io")
    ).toMatchObject({ digits: 6 });
  });

  it("still goes to another name of the same ordinary site", async () => {
    await saveVaultItem(scope, {
      account: "",
      kind: "totp",
      label: "Example",
      secret: serializeTotpVaultPayload({
        kind: "totp",
        version: 1,
        origin: "https://www.example.com",
        secret: setupKey(),
      }),
    });
    const item = (await listVaultItems(scope)).find(
      (one) => one.label === "Example"
    );
    if (!item) throw new Error("Nothing was saved.");
    expect(
      await authenticatorCodeFor(scope, item.id, "https://login.example.com")
    ).toMatchObject({ digits: 6 });
  });
});

describe("their own details to paint over", () => {
  it("include a contact older than 25 logins", async () => {
    const scope = { userId: "carol", workspaceId: "ws-carol" };
    await saveVaultItem(scope, {
      account: "",
      kind: "contact",
      label: "Me",
      secret: serializeContactVaultPayload({
        kind: "contact",
        version: 1,
        fullName: "Carol Standin",
      }),
    });
    for (let index = 0; index < 25; index += 1) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Each newer than the last.
      await new Promise((resolve) => setTimeout(resolve, 2));
      // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
      await saveVaultItem(scope, {
        account: `user${String(index)}`,
        kind: "login",
        label: `Site ${String(index)}`,
        secret: serializeLoginVaultPayload({
          kind: "login",
          version: 2,
          origin: `https://site${String(index)}.example`,
          identifier: {
            type: "email",
            value: `user${String(index)}@example.com`,
          },
          authentication: { type: "email_otp" },
        }),
      });
    }
    expect(await shownDetailsOf(scope)).toContain("Carol Standin");
  });
});
