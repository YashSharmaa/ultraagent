/**
 * A connection's grant on real SQL, through a key rotation and a renewal. The grant opens with the
 * key before the current one while a rotation is under way, and `pnpm ctl vault reseal` seals it
 * again under the new one (cold audit 152). A renewal can only keep or shrink what was allowed,
 * never widen it (cold audit 319). The token a disconnect hands to the vendor's revoke is the one
 * that vendor takes back: Slack's access token, everyone else's refresh token (cold audit 16).
 */
import { randomBytes } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { user } from "@db/schema/auth";
import { connectorAccounts } from "@db/schema/connectors";
import { linkConfirmations } from "@db/schema/confirmations";

const client = new PGlite();
const testDb = drizzle(client);

/** Made-up keys, built at run time. */
const oldKey = randomBytes(32).toString("base64");
const newKey = randomBytes(32).toString("base64");
/** The deployment's key now, and the one before it while a rotation is under way. */
const keys = new Map<"current" | "previous", string>([["current", oldKey]]);

vi.mock("@db", () => ({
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

const {
  holdConnectorGrant,
  readConnectorAccount,
  releaseHeldGrant,
  removeConnectorAccounts,
  renewConnectorAccount,
  resealConnectorKeys,
} = await import("@db/services/connectors");

beforeAll(async () => {
  await migrate(testDb, { migrationsFolder: "db/migrations" });
});

beforeEach(async () => {
  keys.set("current", oldKey);
  keys.delete("previous");
  await testDb.delete(connectorAccounts);
  await testDb.delete(linkConfirmations);
  await testDb.delete(user);
  await testDb
    .insert(user)
    .values({ id: "owner", name: "n", email: "owner@channel.invalid" });
});

afterAll(async () => {
  await client.close();
});

/** Connected as a person connects: the grant held, then confirmed from their chat. */
async function connect(
  provider: string,
  abilities: readonly ("mail.read" | "mail.send" | "chat.read")[]
) {
  await holdConnectorGrant({
    userId: "owner",
    provider,
    subjectHash: "h",
    market: "us",
    now: Date.now(),
    grant: {
      accessToken: `access-${provider}`,
      refreshToken: `refresh-${provider}`,
      expiresAt: Date.now() + 3_600_000,
      abilities,
    },
  });
  const [held] = await testDb.select().from(linkConfirmations);
  if (!held) throw new Error("Nothing was held.");
  await releaseHeldGrant(held);
  await testDb.delete(linkConfirmations);
}

describe("a connection through a key rotation", () => {
  it("opens with the previous key, and after reseal with the new one alone", async () => {
    await connect("google", ["mail.read"]);
    keys.set("current", newKey);
    keys.set("previous", oldKey);
    expect((await readConnectorAccount("owner", "google"))?.accessToken).toBe(
      "access-google"
    );
    expect(
      await resealConnectorKeys(testDb, {
        current: newKey,
        previous: oldKey,
      })
    ).toEqual({ resealed: 1, current: 0, unreadable: 0 });
    keys.delete("previous");
    expect((await readConnectorAccount("owner", "google"))?.accessToken).toBe(
      "access-google"
    );
    const [removed] = await removeConnectorAccounts("owner", "google");
    expect(removed?.token).toBe("refresh-google");
  });
});

describe("a renewal", () => {
  it("never widens what is held, and keeps it when it names nothing", async () => {
    await connect("google", ["mail.read"]);
    const widened = await renewConnectorAccount("owner", "google", () =>
      Promise.resolve({
        accessToken: "access-2",
        expiresAt: Date.now() + 3_600_000,
        abilities: ["mail.read", "mail.send"],
      })
    );
    expect(widened?.abilities).toEqual(["mail.read"]);
    expect((await readConnectorAccount("owner", "google"))?.abilities).toEqual([
      "mail.read",
    ]);
    const silent = await renewConnectorAccount(
      "owner",
      "google",
      async (held) => ({
        accessToken: "access-3",
        // Forced past its expiry so this renewal runs.
        expiresAt: held.accessExpiresAt + 1,
        abilities: [],
      })
    );
    expect(silent?.abilities).toEqual(["mail.read"]);
  });
});

describe("the token a disconnect revokes", () => {
  it("is Slack's access token, which is what Slack's revoke takes back", async () => {
    await connect("slack", ["chat.read"]);
    const [removed] = await removeConnectorAccounts("owner", "slack");
    expect(removed?.token).toBe("access-slack");
  });
});

/**
 * Boxes left unticked at Google (OB-10): the link asked for more than came back, so the confirmed
 * grant says what was left off, for the chat's confirmation to name; what the account holds is
 * what came back, and what was asked is never saved with it.
 */
describe("a grant narrower than its link asked", () => {
  it("names what was left off once confirmed, and saves only what came back", async () => {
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
      asked: ["mail.read", "mail.send"],
    });
    const [held] = await testDb.select().from(linkConfirmations);
    if (!held) throw new Error("Nothing was held.");
    const released = await releaseHeldGrant(held);
    expect(released?.abilities).toEqual(["mail.read"]);
    expect(released?.leftOff).toEqual(["mail.send"]);
    expect((await readConnectorAccount("owner", "google"))?.abilities).toEqual([
      "mail.read",
    ]);
  });

  it("names nothing left off where everything asked came back, or nothing was recorded as asked", async () => {
    await holdConnectorGrant({
      userId: "owner",
      provider: "slack",
      subjectHash: "h",
      market: "us",
      now: Date.now(),
      grant: {
        accessToken: "access-slack",
        refreshToken: "refresh-slack",
        expiresAt: Date.now() + 3_600_000,
        abilities: ["chat.read"],
      },
      asked: ["chat.read"],
    });
    const [held] = await testDb.select().from(linkConfirmations);
    if (!held) throw new Error("Nothing was held.");
    expect((await releaseHeldGrant(held))?.leftOff).toEqual([]);
    await testDb.delete(linkConfirmations);
    // A grant held with no record of what was asked (the key page's) names nothing either.
    await holdConnectorGrant({
      userId: "owner",
      provider: "google",
      subjectHash: "h",
      market: "us",
      now: Date.now(),
      grant: {
        accessToken: "access-google",
        expiresAt: Date.now() + 3_600_000,
        abilities: ["mail.read"],
      },
    });
    const [plain] = await testDb.select().from(linkConfirmations);
    if (!plain) throw new Error("Nothing was held.");
    expect((await releaseHeldGrant(plain))?.leftOff).toEqual([]);
  });
});
