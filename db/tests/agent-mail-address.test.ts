/**
 * The agent's professional address on real SQL with the real migrations (rows AMH1 to AMH3 and
 * AMH6): a handle claimed in order, first name, first.last, then the smallest free number, never
 * random characters; one claim per handle, a concurrent claim getting the next; a change that
 * leaves the old address receiving for 30 days and held from anyone else, then stopping; an
 * address made before with a random tail still theirs; and the cold check's probes (am-close): no
 * address ever given is given again, after a change, a deletion, an erasure or a fold (AMH8), and
 * one change per 30 days with one old address held (AMH9).
 */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { user } from "@db/schema/auth";
import {
  agentMailAddresses,
  agentMailOldAddresses,
  agentMailRetiredAddresses,
} from "@db/schema/agent-mail";
import {
  claimAddress,
  ensureAddress,
  handlesOnOffer,
  markAddressTold,
  ownerOfLocalPart,
  purgeExpiredFiled,
  untoldAddressInConversation,
} from "@db/services/agent-mail";
import { ensureConversation } from "@db/services/messaging";

const client = new PGlite();
const database = drizzle(client);
const people = ["p1", "p2", "p3", "p4", "p5"] as const;
const yash = { preferred: ["yash", "yash.sharma"], base: "yash" } as const;
const nothingUsable = { preferred: [], base: undefined } as const;
const dayMs = 24 * 60 * 60 * 1000;
/** The product's name, which no handle may use; the agent reads it from config. */
const productName = "UltraAgent";

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
});

afterAll(async () => {
  await client.close();
});

beforeEach(async () => {
  await database.delete(agentMailOldAddresses);
  await database.delete(agentMailAddresses);
  await database.delete(agentMailRetiredAddresses);
  await database.delete(user);
  await database.insert(user).values(
    people.map((id) => ({
      id,
      name: id,
      email: `${id}@people.example`,
      emailVerified: true,
    }))
  );
});

const never = () => {
  throw new Error("No word pair is needed for a usable name.");
};

describe("a handle claimed from their name (AMH1, AMH2)", () => {
  it("takes their first name, then first.last, then the smallest free number", async () => {
    const made = [];
    for (const userId of people.slice(0, 4)) {
      made.push(
        // oxlint-disable-next-line eslint/no-await-in-loop -- One sign-up after another, as they come.
        await ensureAddress(database, {
          userId,
          market: "au",
          name: yash,
          wordPair: never,
          productName,
        })
      );
    }
    expect(made.map((row) => row.localPart)).toEqual([
      "yash.ua",
      "yash.sharma.ua",
      "yash2.ua",
      "yash3.ua",
    ]);
    // Asked again, the same one: it is made once.
    const again = await ensureAddress(database, {
      userId: "p1",
      market: "au",
      name: { preferred: ["other"], base: "other" },
      wordPair: never,
      productName,
    });
    expect(again.localPart).toBe("yash.ua");
  });

  it("gives each of several people claiming at once a handle of their own", async () => {
    const made = await Promise.all(
      people.slice(0, 4).map((userId) =>
        ensureAddress(database, {
          userId,
          market: "au",
          name: yash,
          wordPair: never,
          productName,
        })
      )
    );
    expect(new Set(made.map((row) => row.localPart))).toEqual(
      new Set(["yash.ua", "yash.sharma.ua", "yash2.ua", "yash3.ua"])
    );
  });

  it("falls back to a word pair, and a pair taken gets a number, never random characters", async () => {
    const pairs = ["calm.otter", "calm.otter"];
    const made = [];
    for (const userId of ["p1", "p2"]) {
      made.push(
        // oxlint-disable-next-line eslint/no-await-in-loop -- One after the other.
        await ensureAddress(database, {
          userId,
          market: "au",
          name: nothingUsable,
          wordPair: () => pairs.shift() ?? "bold.fox",
          productName,
        })
      );
    }
    expect(made.map((row) => row.localPart)).toEqual([
      "calm.otter.ua",
      "calm.otter2.ua",
    ]);
  });

  it("keeps an address made before with a random tail, and makes none new for them (AMH6)", async () => {
    await database
      .insert(agentMailAddresses)
      .values({ userId: "p1", market: "au", localPart: "yash.k7m2p9qa3b" });
    const kept = await ensureAddress(database, {
      userId: "p1",
      market: "au",
      name: yash,
      wordPair: never,
      productName,
    });
    expect(kept.localPart).toBe("yash.k7m2p9qa3b");
    expect(await ownerOfLocalPart(database, "yash.k7m2p9qa3b")).toMatchObject({
      userId: "p1",
    });
  });
});

describe("a change of handle (AMH3)", () => {
  it("leaves the old address receiving for 30 days, held from anyone else, then stops", async () => {
    await ensureAddress(database, {
      userId: "p1",
      market: "au",
      name: yash,
      wordPair: never,
      productName,
    });
    const before = Date.now();
    const changed = await claimAddress(database, {
      userId: "p1",
      market: "au",
      localPart: "yashsharma.ua",
    });
    expect(changed).toMatchObject({
      outcome: "changed",
      previous: "yash.ua",
    });
    if (changed.outcome !== "changed") throw new Error("Not changed.");
    const until = changed.receivesUntil.getTime();
    expect(until).toBeGreaterThanOrEqual(before + 30 * dayMs);
    expect(until).toBeLessThanOrEqual(Date.now() + 30 * dayMs);
    // Both reach them now: the new one, and the old one until its day.
    expect(await ownerOfLocalPart(database, "yashsharma.ua")).toMatchObject({
      userId: "p1",
      localPart: "yashsharma.ua",
    });
    expect(await ownerOfLocalPart(database, "yash.ua")).toMatchObject({
      userId: "p1",
      market: "au",
      localPart: "yash.ua",
    });
    // Nobody else may take it while it still reaches them, whether asked for or by name.
    expect(
      await claimAddress(database, {
        userId: "p2",
        market: "au",
        localPart: "yash.ua",
      })
    ).toEqual({ outcome: "taken" });
    const other = await ensureAddress(database, {
      userId: "p2",
      market: "au",
      name: yash,
      wordPair: never,
      productName,
    });
    expect(other.localPart).toBe("yash.sharma.ua");
    // Past its day it stops: no longer theirs, and the sweep deletes the record of it.
    await database
      .update(agentMailOldAddresses)
      .set({ receivesUntil: new Date(Date.now() - 1000) })
      .where(eq(agentMailOldAddresses.localPart, "yash.ua"));
    expect(await ownerOfLocalPart(database, "yash.ua")).toBeUndefined();
    await purgeExpiredFiled(database);
    expect(await database.select().from(agentMailOldAddresses)).toEqual([]);
    // Replaced (am-close, AMH8): this used to hand the stopped address to p3. A handle once given
    // is never given to anyone else, so it stays taken for good.
    expect(
      await claimAddress(database, {
        userId: "p3",
        market: "au",
        localPart: "yash.ua",
      })
    ).toEqual({ outcome: "taken" });
  });

  // Replaced (am-close, AMH9): this used to let them take their old one back at once. A take-back
  // is a change too, and waits out the 30 days like any other.
  it("says when it is already theirs, and holds a take-back to the 30 days", async () => {
    await ensureAddress(database, {
      userId: "p1",
      market: "au",
      name: yash,
      wordPair: never,
      productName,
    });
    await claimAddress(database, {
      userId: "p1",
      market: "au",
      localPart: "yashsharma.ua",
    });
    expect(
      await claimAddress(database, {
        userId: "p1",
        market: "au",
        localPart: "yash.ua",
      })
    ).toMatchObject({ outcome: "too_soon" });
    expect(
      await claimAddress(database, {
        userId: "p1",
        market: "au",
        localPart: "yashsharma.ua",
      })
    ).toEqual({ outcome: "same", localPart: "yashsharma.ua" });
  });

  // Replaced (AMH11): this held `addressSuggestions`, which offered first.last and a number for any
  // handle someone typed. A change now picks only from `handlesOnOffer`: the forms of their own
  // name already read as theirs, free and not the one they hold, and the first form with the
  // smallest free number where someone else has it. Nothing they type is ever offered.
  it("offers only the free forms of their own name, then the first with the smallest free number", async () => {
    for (const userId of ["p1", "p2"]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One after the other.
      await ensureAddress(database, {
        userId,
        market: "au",
        name: { preferred: ["yash"], base: "yash" },
        wordPair: never,
        productName,
      });
    }
    const forms = ["yash", "yash.sharma", "sharma"];
    // p1 holds yash and p2 yash2; p3 is another Yash Sharma.
    expect(await handlesOnOffer(database, { forms, productName })).toEqual([
      "yash.sharma",
      "sharma",
      "yash3",
    ]);
    // Their own address is not offered, and is no reason to offer a number.
    expect(
      await handlesOnOffer(database, {
        forms,
        current: "yash.ua",
        productName,
      })
    ).toEqual(["yash.sharma", "sharma"]);
    // An old address still receiving counts as taken.
    await claimAddress(database, {
      userId: "p1",
      market: "au",
      localPart: "yash.sharma.ua",
    });
    expect(await handlesOnOffer(database, { forms, productName })).toEqual([
      "sharma",
      "yash3",
    ]);
    // A form the lists refuse is never offered, whatever it is given.
    expect(
      await handlesOnOffer(database, {
        forms: ["support", "sharma"],
        productName,
      })
    ).toEqual(["sharma"]);
    expect(await handlesOnOffer(database, { forms: [], productName })).toEqual(
      []
    );
  });
});

// The founders' decision of 2026-11-25 (AMH13), on positive proof (AMH19): each person is told
// their address once, marked only for the address the delivered words said.
describe("telling them their address once (AMH13, AMH19)", () => {
  it("reads it as untold in their chat until marked, marks only the address said, and only once", async () => {
    const chat = await ensureConversation(database, {
      channel: "simulator",
      providerConversationId: "told-p1",
      userId: "p1",
      market: "au",
    });
    // Nobody holds one yet: nothing is untold.
    expect(await untoldAddressInConversation(database, chat)).toBeUndefined();
    await ensureAddress(database, {
      userId: "p1",
      market: "au",
      name: yash,
      wordPair: never,
      productName,
    });
    expect(await untoldAddressInConversation(database, chat)).toEqual({
      userId: "p1",
      localPart: "yash.ua",
    });
    // Words that said another local part (one changed away from since) mark nothing.
    expect(
      await markAddressTold(database, { userId: "p1", localPart: "yash3.ua" })
    ).toBe(false);
    expect((await addressOfRow("p1"))?.toldAt).toBeNull();
    const marks = await Promise.all(
      Array.from({ length: 4 }, () =>
        markAddressTold(database, { userId: "p1", localPart: "yash.ua" })
      )
    );
    expect(marks.filter(Boolean)).toHaveLength(1);
    expect((await addressOfRow("p1"))?.toldAt).toBeInstanceOf(Date);
    expect(await untoldAddressInConversation(database, chat)).toBeUndefined();
    // Someone else's is untouched.
    await ensureAddress(database, {
      userId: "p2",
      market: "au",
      name: yash,
      wordPair: never,
      productName,
    });
    expect((await addressOfRow("p2"))?.toldAt).toBeNull();
  });
});

/** Every row of the retired list, as the database holds it. */
async function retiredRows() {
  return database.select().from(agentMailRetiredAddresses);
}

// The cold check's probes (am-close, AMH8): a handle once given is never given to anyone else.
describe("a handle never given twice (AMH8)", () => {
  it("stays taken after its holder is deleted or erased, by claim and by name", async () => {
    await ensureAddress(database, {
      userId: "p1",
      market: "au",
      name: yash,
      wordPair: never,
      productName,
    });
    // Erasure deletes the person, and their address goes with them by its foreign key.
    await database.delete(user).where(eq(user.id, "p1"));
    expect(await database.select().from(agentMailAddresses)).toEqual([]);
    expect(
      await claimAddress(database, {
        userId: "p2",
        market: "au",
        localPart: "yash.ua",
      })
    ).toEqual({ outcome: "taken" });
    const next = await ensureAddress(database, {
      userId: "p2",
      market: "au",
      name: yash,
      wordPair: never,
      productName,
    });
    expect(next.localPart).toBe("yash.sharma.ua");
  });

  it("stays taken after an account fold deletes the emptied account", async () => {
    // A fold moves the joiner's chats to the account it links to and deletes the emptied one.
    for (const userId of ["p1", "p2"]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One after the other.
      await ensureAddress(database, {
        userId,
        market: "au",
        name: yash,
        wordPair: never,
        productName,
      });
    }
    await database.delete(user).where(eq(user.id, "p2"));
    const third = await ensureAddress(database, {
      userId: "p3",
      market: "au",
      name: yash,
      wordPair: never,
      productName,
    });
    expect(third.localPart).toBe("yash2.ua");
  });

  it("is never offered again: suggestions and numbers skip one retired", async () => {
    for (const userId of ["p1", "p2", "p3"]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One after the other.
      await ensureAddress(database, {
        userId,
        market: "au",
        name: yash,
        wordPair: never,
        productName,
      });
    }
    // p2 held yash.sharma and p3 yash2; both go.
    await database.delete(user).where(eq(user.id, "p2"));
    await database.delete(user).where(eq(user.id, "p3"));
    expect(
      await handlesOnOffer(database, {
        forms: ["yash", "yash.sharma"],
        productName,
      })
    ).toEqual(["yash3"]);
  });

  it("keeps a keyed hash of each address given, with no plain handle and nobody on it", async () => {
    await ensureAddress(database, {
      userId: "p1",
      market: "au",
      name: yash,
      wordPair: never,
      productName,
    });
    await database.delete(user).where(eq(user.id, "p1"));
    const rows = await retiredRows();
    expect(rows).toHaveLength(1);
    const [row] = rows;
    expect(Object.keys(row ?? {})).toEqual(["localPartHash"]);
    expect(row?.localPartHash).toMatch(/^[0-9a-f]{32}$/u);
    expect(JSON.stringify(rows)).not.toContain("yash");
  });

  it("retires an address made before this list, the first time it is read", async () => {
    await database
      .insert(agentMailAddresses)
      .values({ userId: "p1", market: "au", localPart: "yash.ua" });
    await ensureAddress(database, {
      userId: "p1",
      market: "au",
      name: yash,
      wordPair: never,
      productName,
    });
    await database.delete(user).where(eq(user.id, "p1"));
    expect(
      await claimAddress(database, {
        userId: "p2",
        market: "au",
        localPart: "yash.ua",
      })
    ).toEqual({ outcome: "taken" });
  });
});

// The cold check's probe (am-close, AMH9): one change per 30 days, one old address at a time.
describe("how often a handle changes (AMH9)", () => {
  it("allows one change per 30 days, and says from when the next may be", async () => {
    await ensureAddress(database, {
      userId: "p1",
      market: "au",
      name: yash,
      wordPair: never,
      productName,
    });
    const first = await claimAddress(database, {
      userId: "p1",
      market: "au",
      localPart: "yashsharma.ua",
    });
    expect(first).toMatchObject({ outcome: "changed" });
    const second = await claimAddress(database, {
      userId: "p1",
      market: "au",
      localPart: "yash.s.ua",
    });
    expect(second).toMatchObject({ outcome: "too_soon" });
    if (second.outcome !== "too_soon") throw new Error("Not held.");
    expect(second.changesFrom.getTime()).toBeGreaterThan(
      Date.now() + 29 * dayMs
    );
    // Nothing moved, and the one asked for is not held for anyone.
    expect((await addressOfRow("p1"))?.localPart).toBe("yashsharma.ua");
    expect(await ownerOfLocalPart(database, "yash.s.ua")).toBeUndefined();
  });

  it("holds at most one old address at a time", async () => {
    await ensureAddress(database, {
      userId: "p1",
      market: "au",
      name: yash,
      wordPair: never,
      productName,
    });
    await claimAddress(database, {
      userId: "p1",
      market: "au",
      localPart: "yashsharma.ua",
    });
    // 31 days on, with the first old one somehow still receiving: a second change replaces it.
    await database
      .update(agentMailAddresses)
      .set({ handleChangedAt: new Date(Date.now() - 31 * dayMs) })
      .where(eq(agentMailAddresses.userId, "p1"));
    await database
      .update(agentMailOldAddresses)
      .set({ receivesUntil: new Date(Date.now() + dayMs) });
    expect(
      await claimAddress(database, {
        userId: "p1",
        market: "au",
        localPart: "yash.s.ua",
      })
    ).toMatchObject({ outcome: "changed", previous: "yashsharma.ua" });
    const old = await database.select().from(agentMailOldAddresses);
    expect(old.map((row) => row.localPart)).toEqual(["yashsharma.ua"]);
    expect(await ownerOfLocalPart(database, "yash.ua")).toBeUndefined();
    // Still nobody else's.
    expect(
      await claimAddress(database, {
        userId: "p2",
        market: "au",
        localPart: "yash.ua",
      })
    ).toEqual({ outcome: "taken" });
  });
});

async function addressOfRow(userId: string) {
  const [row] = await database
    .select()
    .from(agentMailAddresses)
    .where(eq(agentMailAddresses.userId, userId));
  return row;
}
