/**
 * A connect link, on real SQL. Until 2026-11-24 its button spent it once (wave 3b workstream J). By
 * decision OIB2, quoted: "A sign-in link opens again within its time until a sign-in on it comes
 * back: each press makes a new `state` and verifier in one atomic update, so only the newest
 * press's sign-in can come back, once, and whatever it holds waits for the code from the owner's
 * own chat (FX15). A key link is spent by its press, once." So a press in Telegram's own browser,
 * where Google refuses to sign in, does not use the link up for Chrome; an older press's `state`
 * finishes nothing; a sign-in that came back ends it; and its ten minutes still end it. By OIB6 a
 * press's `state` finishes only with the value its own browser was given.
 */
import { createHash } from "node:crypto";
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
import { connectorAttempts } from "@db/schema/connectors";

const client = new PGlite();
const testDb = drizzle(client);

vi.mock("@db", () => ({
  get db() {
    return testDb;
  },
}));
vi.mock("@db/services/installation-secrets", () => ({
  getInstallationSecrets: () =>
    Promise.resolve({
      secretEncryptionKey: Buffer.alloc(32, 7).toString("base64"),
    }),
}));

const {
  connectLinkOwner,
  createConnectAttempt,
  finishConnectAttempt,
  openConnectAttempt,
  renewConnectAttempt,
} = await import("@db/services/connectors");

const now = Date.parse("2026-11-10T12:00:00Z");
/** A value's plain hash, as a store that kept it unbound would. */
const plain = (value: string) =>
  createHash("sha256").update(value).digest("hex");
const at = (minutes: number) => new Date(now + minutes * 60_000);

beforeAll(async () => {
  await migrate(testDb, { migrationsFolder: "db/migrations" });
});

beforeEach(async () => {
  await testDb.delete(connectorAttempts);
  await testDb.delete(user);
  await testDb
    .insert(user)
    .values({ id: "owner", name: "n", email: "owner@channel.invalid" });
});

afterAll(async () => {
  await client.close();
});

const aLink = (provider = "google") =>
  createConnectAttempt({
    userId: "owner",
    provider,
    subjectHash: "h",
    market: "us",
    abilities: ["mail.read"],
    now,
  });

describe("opening one connect link twice (OIB2)", () => {
  it("opens again in a second browser until a sign-in comes back, and only the newest press's state finishes, once", async () => {
    const { token } = await aLink();
    expect(await connectLinkOwner(token, at(1))).toEqual({
      userId: "owner",
      provider: "google",
    });
    // Pressed in Telegram's own browser, where Google refuses to sign in.
    const first = await openConnectAttempt(token, at(1));
    expect(first?.state).toEqual(expect.any(String));
    // Still theirs, and still opens, in Chrome.
    expect(await connectLinkOwner(token, at(2))).toEqual({
      userId: "owner",
      provider: "google",
    });
    const second = await openConnectAttempt(token, at(2));
    expect(second?.state).toEqual(expect.any(String));
    expect(second?.state).not.toBe(first?.state);
    expect(second?.codeChallenge).not.toBe(first?.codeChallenge);
    // The first press's trip can no longer come back: only the newest can, once.
    expect(
      await finishConnectAttempt(
        first?.state ?? "",
        first?.browser ?? "",
        at(3)
      )
    ).toBeUndefined();
    expect(
      (
        await finishConnectAttempt(
          second?.state ?? "",
          second?.browser ?? "",
          at(3)
        )
      )?.userId
    ).toBe("owner");
    expect(
      await finishConnectAttempt(
        second?.state ?? "",
        second?.browser ?? "",
        at(3)
      )
    ).toBeUndefined();
    // A sign-in came back: the link is done, and names no one.
    expect(await openConnectAttempt(token, at(4))).toBeUndefined();
    expect(await connectLinkOwner(token, at(4))).toBeUndefined();
  });

  it("of two presses at once, only one state can ever come back", async () => {
    const { token } = await aLink();
    const both = await Promise.all([
      openConnectAttempt(token, at(1)),
      openConnectAttempt(token, at(1)),
    ]);
    const finished = await Promise.all(
      both.map((one) =>
        finishConnectAttempt(one?.state ?? "", one?.browser ?? "", at(2))
      )
    );
    expect(finished.filter(Boolean)).toHaveLength(1);
  });

  it("finishes a press only with the value its own browser was given, and another browser's spends nothing (OIB6)", async () => {
    const { token } = await aLink();
    const pressed = await openConnectAttempt(token, at(1));
    const other = await openConnectAttempt((await aLink()).token, at(1));
    const state = pressed?.state ?? "";
    expect(pressed?.browser).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    expect(pressed?.browser).not.toBe(pressed?.state);
    // No value, the state itself, or another press's browser: nothing finishes.
    expect(await finishConnectAttempt(state, "", at(2))).toBeUndefined();
    expect(await finishConnectAttempt(state, state, at(2))).toBeUndefined();
    expect(
      await finishConnectAttempt(state, other?.browser ?? "", at(2))
    ).toBeUndefined();
    // Nothing kept is the state or the browser's value, nor either one's plain hash.
    const kept = (
      await testDb
        .select({ stateHash: connectorAttempts.stateHash })
        .from(connectorAttempts)
    ).map((row) => row.stateHash);
    expect(kept.filter(Boolean)).toHaveLength(2);
    for (const value of [
      state,
      pressed?.browser ?? "",
      plain(state),
      plain(pressed?.browser ?? ""),
    ]) {
      expect(kept).not.toContain(value);
    }
    // Those tries left the press as it was: its own browser still finishes it, once.
    expect(
      (await finishConnectAttempt(state, pressed?.browser ?? "", at(3)))?.userId
    ).toBe("owner");
    expect(
      await finishConnectAttempt(state, pressed?.browser ?? "", at(3))
    ).toBeUndefined();
  });

  it("opens nothing after its ten minutes, pressed or not", async () => {
    const { token } = await aLink();
    expect(await openConnectAttempt(token, at(11))).toBeUndefined();
    const pressed = await aLink();
    expect(await openConnectAttempt(pressed.token, at(9))).toBeDefined();
    expect(await openConnectAttempt(pressed.token, at(11))).toBeUndefined();
    expect(await connectLinkOwner(pressed.token, at(11))).toBeUndefined();
  });

  it("spends a key link by its press, once, as before (IV3)", async () => {
    const { token } = await aLink("linear");
    expect(await openConnectAttempt(token, at(1))).toBeDefined();
    expect(await openConnectAttempt(token, at(2))).toBeUndefined();
    expect(await connectLinkOwner(token, at(2))).toBeUndefined();
  });
});

describe("a fresh link from their own newest one (OIB3)", () => {
  it("copies the person, account and abilities onto a new token with its own ten minutes", async () => {
    await createConnectAttempt({
      userId: "owner",
      provider: "google",
      account: "work",
      subjectHash: "h",
      market: "us",
      abilities: ["mail.read", "calendar.read"],
      now,
    });
    const fresh = await renewConnectAttempt({
      userId: "owner",
      provider: "google",
      now: now + 30 * 60_000,
    });
    expect(fresh?.minutes).toBe(10);
    const opened = await openConnectAttempt(fresh?.token ?? "", at(31));
    expect(opened).toMatchObject({
      provider: "google",
      account: "work",
      market: "us",
      subjectHash: "h",
    });
    expect([...(opened?.abilities ?? [])].toSorted()).toEqual([
      "calendar.read",
      "mail.read",
    ]);
    // Nobody else's, and none where they have no link.
    expect(
      await renewConnectAttempt({
        userId: "someone-else",
        provider: "google",
        now,
      })
    ).toBeUndefined();
    expect(
      await renewConnectAttempt({ userId: "owner", provider: "notion", now })
    ).toBeUndefined();
  });
});
