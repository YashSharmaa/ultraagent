/**
 * `pnpm ctl waitlist notify` (C3F13, ruling R3) on real SQL with a fake channel and a fake ledger:
 * the four locks, each alone; the claim, ledger, send and delete order; a row taken by a run that
 * crashed is never sent again; a row with no chat is reported and kept; a stop said in the held
 * chat before the run gets nothing; and one row shared by a page join and a chat hold keeps its
 * chat in either order (R8). Nothing is sent to anyone: the channel is a list in this file.
 */
import { createHash, generateKeyPairSync, randomBytes } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import controlPlane from "@config/control-plane";
import type { AuditEventInput } from "@core/audit/events";
import type { Signoff } from "@core/compliance/ladder";
import type { ControlPlane } from "@core/control-plane/types";
import { waitlistEntries } from "@db/schema/waitlist";
import { readAuditKeyring } from "@db/services/audit/keys";
import {
  claimWaitlistNotice,
  consentWordingDigest,
  joinWaitlist,
  leaveWaitlistByChat,
} from "@db/services/waitlist";
import { RefusedError, UsageError } from "../../scripts/ctl/errors";
import { runWaitlistNotify } from "../../scripts/ctl/waitlist";
import type { NoticeChat } from "../../scripts/ctl/waitlist";

const pglite = new PGlite();
const database = drizzle(pglite);
// Made at run time: no key is written in this file.
const secret = randomBytes(32).toString("base64");
const now = Date.parse("2026-11-19T12:00:00Z");

/** A ledger keyring made at run time, as the rights door's tests make one: no key is written here. */
function madeKeyring() {
  const { privateKey } = generateKeyPairSync("ed25519");
  const keys = new Map(
    Object.entries({
      AUDIT_MASTER_KEY: randomBytes(32).toString("base64"),
      AUDIT_SIGNING_KEY: privateKey
        .export({ format: "der", type: "pkcs8" })
        .subarray(-32)
        .toString("base64"),
    })
  );
  return readAuditKeyring((name) => keys.get(name), false).keyring;
}

const keyring = madeKeyring();

interface World {
  plane: ControlPlane;
  signoffs: Signoff[];
  readonly told: { chat: NoticeChat; text: string; key: string }[];
  readonly ledger: Omit<AuditEventInput, "actor">[];
  readonly printed: string[];
}

const world: World = {
  plane: controlPlane,
  signoffs: [],
  told: [],
  ledger: [],
  printed: [],
};

const context = {
  database,
  effective: () =>
    Promise.resolve({ plane: world.plane, signoffs: world.signoffs }),
  ledger: (event: Omit<AuditEventInput, "actor">) => {
    world.ledger.push(event);
    return Promise.resolve();
  },
  tell: (chat: NoticeChat, text: string, key: string) => {
    world.told.push({ chat, text, key });
    return Promise.resolve("landed" as const);
  },
  secretEncryptionKey: () => Promise.resolve(secret),
  now: () => now,
  print: (line: string) => {
    world.printed.push(line);
  },
};

const counselFor = (market: string): Signoff => ({
  obligation: `waitlist-notice/number-ownership-${market}`,
  by: "Counsel Example",
  evidence: "https://example.test/o9-opinion",
  expiresOn: "2027-06-01",
});

/** A number's keyed hash as the ledger takes a subject: hex, as `subjectHash` gives. */
const hashOf = (name: string) =>
  createHash("sha256").update(name).digest("hex").slice(0, 32);

const placeHeld = consentWordingDigest("held by chat");
const pageWords = consentWordingDigest("joined on the page");

async function heldByChat(
  numberHash: string,
  market: string,
  chat: { readonly channel: "telegram" | "imessage"; readonly id: string }
) {
  await joinWaitlist(database, {
    numberHash,
    number: "+61400000000",
    country: "AU",
    market,
    consentWording: placeHeld,
    now,
    secretEncryptionKey: secret,
    keyring,
    chat: {
      channel: chat.channel,
      address: { conversationId: chat.id },
      chatHash: hashOf(`chat-${chat.id}`),
    },
  });
}

async function joinedOnPage(numberHash: string, market: string) {
  await joinWaitlist(database, {
    numberHash,
    number: "+61400000001",
    country: "AU",
    market,
    consentWording: pageWords,
    now,
    secretEncryptionKey: secret,
    keyring,
  });
}

async function rowsOf(market: string) {
  return database
    .select()
    .from(waitlistEntries)
    .where(eq(waitlistEntries.market, market));
}

const notify = (
  market: string,
  options: { readonly send?: boolean; readonly expect?: number } = {}
) =>
  runWaitlistNotify(context, {
    market,
    send: options.send,
    expect: options.expect === undefined ? undefined : String(options.expect),
  });

/** The plane with one market's status set, as a reviewed deploy would set it. */
function withStatus(market: string, status: string): ControlPlane {
  const entry = controlPlane.markets[market];
  if (!entry) throw new Error(`No ${market} market.`);
  return {
    ...controlPlane,
    markets: {
      ...controlPlane.markets,
      // SAFETY: a status the plane's own schema lists; the test walks each one it may hold.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- One field of a real market.
      [market]: { ...entry, status: status as typeof entry.status },
    },
  };
}

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
});

afterAll(async () => {
  await pglite.close();
});

beforeEach(async () => {
  await database.delete(waitlistEntries);
  world.plane = controlPlane;
  world.signoffs = [];
  world.told.length = 0;
  world.ledger.length = 0;
  world.printed.length = 0;
});

describe("the notice's locks (R3)", () => {
  it("sends nothing without counsel's sign-off for that market, even with --send", async () => {
    await heldByChat(hashOf("h1"), "dev", { channel: "telegram", id: "5001" });
    await expect(notify("dev", { send: true, expect: 1 })).rejects.toThrow(
      new RefusedError(
        "Counsel has not cleared the waitlist notice for dev (O9), so nothing was sent."
      )
    );
    // Another market's sign-off does not open this one.
    world.signoffs = [counselFor("au")];
    await expect(notify("dev", { send: true, expect: 1 })).rejects.toThrow(
      RefusedError
    );
    expect(world.told).toEqual([]);
    expect(world.ledger).toEqual([]);
    expect(await rowsOf("dev")).toHaveLength(1);
  });

  it("refuses a market with no obligation to sign", async () => {
    await expect(notify("__deny__", { send: true, expect: 0 })).rejects.toThrow(
      /No counsel sign-off can be recorded/u
    );
  });

  it("sends nothing where the market is not open to everyone, whatever counsel said", async () => {
    await heldByChat(hashOf("h2"), "au", { channel: "telegram", id: "5002" });
    world.signoffs = [counselFor("au")];
    for (const status of ["waitlist", "beta", "internal", "off"]) {
      world.plane = withStatus("au", status);
      /* oxlint-disable-next-line eslint/no-await-in-loop -- One status at a time. */
      await expect(notify("au", { send: true, expect: 1 })).rejects.toThrow(
        /is not open to the public/u
      );
    }
    expect(world.told).toEqual([]);
    expect(await rowsOf("au")).toHaveLength(1);
  });

  it("is a dry run unless asked, and sends only for the count it was shown", async () => {
    await heldByChat(hashOf("h3"), "dev", { channel: "telegram", id: "5003" });
    world.signoffs = [counselFor("dev")];
    await notify("dev");
    expect(world.printed.join("\n")).toContain(
      "dev: 1 to tell (telegram 1, imessage 0)"
    );
    expect(world.printed.join("\n")).toContain("A dry run");
    await expect(notify("dev", { send: true })).rejects.toThrow(UsageError);
    await expect(notify("dev", { send: true, expect: 2 })).rejects.toThrow(
      /--expect 2 is not the 1 it would tell now/u
    );
    expect(world.told).toEqual([]);
    expect(await rowsOf("dev")).toHaveLength(1);
  });
});

describe("a notice that goes", () => {
  beforeEach(() => {
    world.signoffs = [counselFor("dev")];
  });

  it("takes the row, puts it on the record, sends once on the chat it was held from, and deletes it", async () => {
    await heldByChat(hashOf("h4"), "dev", {
      channel: "imessage",
      id: "linq-chat-4",
    });
    await joinedOnPage(hashOf("page-only"), "dev");
    await notify("dev", { send: true, expect: 1 });
    expect(world.ledger).toEqual([
      expect.objectContaining({
        type: "send.proactive",
        subject: hashOf("h4"),
        market: "dev",
        channel: "imessage",
        dedupeKey: `waitlist.notified:${hashOf("h4")}:dev`,
      }),
    ]);
    expect(world.told).toHaveLength(1);
    expect(world.told[0]).toMatchObject({
      chat: { channel: "imessage", conversationId: "linq-chat-4" },
      key: `waitlist:opened:${hashOf("h4")}`,
    });
    expect(world.told[0]?.text).toMatch(/is open where you are now/u);
    // The page join has no chat: reported, kept, never sent to.
    expect(world.printed.join("\n")).toContain("1 with no way to reach yet");
    expect((await rowsOf("dev")).map((row) => row.numberHash)).toEqual([
      hashOf("page-only"),
    ]);
    // A second run tells nobody again.
    world.told.length = 0;
    await notify("dev", { send: true, expect: 0 });
    expect(world.told).toEqual([]);
  });

  it("never sends again to a row a crashed run took, and lets it go", async () => {
    await heldByChat(hashOf("h5"), "dev", { channel: "telegram", id: "5005" });
    await database
      .update(waitlistEntries)
      .set({ noticeClaimedAt: new Date(now - 60_000) })
      .where(eq(waitlistEntries.numberHash, hashOf("h5")));
    await notify("dev", { send: true, expect: 0 });
    expect(world.told).toEqual([]);
    expect(world.ledger).toEqual([]);
    expect(await rowsOf("dev")).toEqual([]);
  });

  it("sends nothing to a held chat that said stop before the run", async () => {
    await heldByChat(hashOf("h6"), "dev", { channel: "telegram", id: "5006" });
    expect(
      await leaveWaitlistByChat(database, {
        chatHash: hashOf("chat-5006"),
        numberHashes: [],
        channel: "telegram",
        now,
        keyring: () => keyring,
      })
    ).toEqual({ markets: ["dev"], first: true });
    await notify("dev", { send: true, expect: 0 });
    expect(world.told).toEqual([]);
  });
});

// C3V11 (cold verifier c1): R3's order held by a test, each step alone. And a notice that provably
// never went (the market's own kill switch held it, or the ledger refused the row before it) keeps
// the row with its claim let go, so placeHeld's "I'll message you right here" is still kept by a
// later run. One that may have gone is never tried again (at most once, R3).
describe("R3's order, and a notice that did not go", () => {
  beforeEach(() => {
    world.signoffs = [counselFor("dev")];
  });

  it("puts the row on the record before it sends", async () => {
    await heldByChat(hashOf("o1"), "dev", { channel: "telegram", id: "6001" });
    const order: string[] = [];
    await runWaitlistNotify(
      {
        ...context,
        ledger: (event) => {
          order.push("ledger");
          return context.ledger(event);
        },
        tell: (chat, text, key) => {
          order.push("tell");
          return context.tell(chat, text, key);
        },
      },
      { market: "dev", send: true, expect: "1" }
    );
    expect(order).toEqual(["ledger", "tell"]);
  });

  it("sends nothing when the ledger refuses the row, and keeps the place for a later run", async () => {
    await heldByChat(hashOf("o2"), "dev", { channel: "telegram", id: "6002" });
    await expect(
      runWaitlistNotify(
        {
          ...context,
          ledger: () => Promise.reject(new Error("The ledger is down.")),
        },
        { market: "dev", send: true, expect: "1" }
      )
    ).rejects.toThrow("The ledger is down.");
    expect(world.told).toEqual([]);
    const [kept] = await rowsOf("dev");
    expect(kept).toMatchObject({ numberHash: hashOf("o2") });
    expect(kept?.noticeClaimedAt).toBeNull();
  });

  it("never sends a row another run took after this one read the list", async () => {
    await heldByChat(hashOf("o3"), "dev", { channel: "telegram", id: "6003" });
    await runWaitlistNotify(
      {
        ...context,
        // Read after the list and before the loop: another run takes the row just then.
        secretEncryptionKey: async () => {
          expect(
            await claimWaitlistNotice(database, {
              numberHash: hashOf("o3"),
              market: "dev",
              now,
            })
          ).toBe(true);
          return secret;
        },
      },
      { market: "dev", send: true, expect: "1" }
    );
    expect(world.told).toEqual([]);
    expect(world.ledger).toEqual([]);
  });

  it("takes a row only once", async () => {
    await heldByChat(hashOf("o4"), "dev", { channel: "telegram", id: "6004" });
    const claim = () =>
      claimWaitlistNotice(database, {
        numberHash: hashOf("o4"),
        market: "dev",
        now,
      });
    expect(await claim()).toBe(true);
    expect(await claim()).toBe(false);
  });

  it("keeps the row, its claim let go, when the market's own switch held the notice", async () => {
    await heldByChat(hashOf("o5"), "dev", { channel: "telegram", id: "6005" });
    await runWaitlistNotify(
      { ...context, tell: () => Promise.resolve("held" as const) },
      { market: "dev", send: true, expect: "1" }
    );
    const [kept] = await rowsOf("dev");
    expect(kept).toMatchObject({ numberHash: hashOf("o5") });
    expect(kept?.noticeClaimedAt).toBeNull();
    expect(world.printed.join("\n")).toContain("1 held back");
    // Once the switch is off, a run tells it, once.
    await notify("dev", { send: true, expect: 1 });
    expect(world.told).toHaveLength(1);
    expect(await rowsOf("dev")).toEqual([]);
  });

  it("never tries again a notice that may have gone", async () => {
    await heldByChat(hashOf("o6"), "dev", { channel: "telegram", id: "6006" });
    await runWaitlistNotify(
      { ...context, tell: () => Promise.resolve("not_landed" as const) },
      { market: "dev", send: true, expect: "1" }
    );
    expect(await rowsOf("dev")).toEqual([]);
  });
});

describe("one row shared by the page and a chat (R8)", () => {
  beforeEach(() => {
    world.signoffs = [counselFor("dev")];
  });

  it("keeps the chat when the page join comes after the chat hold", async () => {
    await heldByChat(hashOf("shared-1"), "dev", {
      channel: "telegram",
      id: "5101",
    });
    await joinedOnPage(hashOf("shared-1"), "dev");
    const [row] = await rowsOf("dev");
    expect(row).toMatchObject({
      channel: "telegram",
      chatHash: hashOf("chat-5101"),
      consentWording: pageWords,
    });
    expect(row?.sealedAddress).not.toBeNull();
    await notify("dev", { send: true, expect: 1 });
    expect(world.told[0]?.chat).toMatchObject({
      channel: "telegram",
      conversationId: "5101",
    });
  });

  it("takes the chat when the chat hold comes after the page join", async () => {
    await joinedOnPage(hashOf("shared-2"), "dev");
    expect((await rowsOf("dev"))[0]?.channel).toBeNull();
    await heldByChat(hashOf("shared-2"), "dev", {
      channel: "telegram",
      id: "5102",
    });
    expect((await rowsOf("dev"))[0]).toMatchObject({
      channel: "telegram",
      chatHash: hashOf("chat-5102"),
      consentWording: placeHeld,
    });
    await notify("dev", { send: true, expect: 1 });
    expect(world.told[0]?.chat.conversationId).toBe("5102");
  });

  it("keeps no number or address in clear", async () => {
    await heldByChat(hashOf("sealed"), "dev", {
      channel: "telegram",
      id: "5103",
    });
    const [row] = await rowsOf("dev");
    expect(JSON.stringify(row)).not.toContain("5103");
    expect(JSON.stringify(row)).not.toContain("+61400000000");
  });
});
