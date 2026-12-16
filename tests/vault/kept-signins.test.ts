/**
 * Kept sign-ins on /vault and in chat (F50, WANTED-011): a sign-in kept with "keep me signed in"
 * is listed by its host and its end, never by what it holds, deleted by the same button every
 * vault item has, and forgotten in chat by the site they name ("forget my login for Amazon").
 * Real SQL with the real migrations and the real vault sealing; made-up sites and cookies.
 */
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type * as EveTools from "eve/tools";
import type { ToolContext } from "eve/tools";
import { z } from "zod";
import * as Database from "@db";
import { encryptedSecrets, vaultItems } from "@db";
import type { JsonObject } from "@core/control-plane/types";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import { messagingAuth } from "@agent/lib/messaging/attributes";
import { scopeFromPrincipal } from "@agent/lib/principal-scope";
import { dynamicContextFor, evaluateDynamic } from "@tests/helpers/dynamic";
import { toolContextFor } from "@tests/helpers/tool-context";
import { freshDatabase } from "../rights/fixtures";

vi.mock("eve/tools", async (importOriginal) => ({
  ...(await importOriginal<typeof EveTools>()),
  defineDynamic: <T>(definition: T) => definition,
}));
vi.mock("@agent/lib/messaging/trace", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  auditLater: () => undefined,
}));

const vault = await import("@db/services/vault");
const { appRouter } = await import("@web/trpc/router");
const { default: forgetLogin } = await import("@agent/tools/forget_login");

const { client, database, migrated } = freshDatabase();
const now = Date.now();
const day = 86_400_000;
let userId = "";
let conversationId = "";

function turnAuth() {
  const current = messagingAuth({
    userId,
    channel: "simulator",
    conversationId,
    conversation: { channel: "simulator", conversationId: "thread" },
    market: "dev",
    route: "tools",
    turnKey: `turn-${crypto.randomUUID()}`,
    inboundId: 1n,
    subjectHash: "subject",
  });
  return { current, initiator: null };
}

const scopeOf = () => scopeFromPrincipal(turnAuth().current);

async function keep(origin: string, days: number) {
  return vault.saveSignInSession(scopeOf(), {
    origin,
    state: {
      origin,
      cookies: [
        {
          name: "session",
          value: "made-up-cookie-value",
          domain: new URL(origin).host,
          path: "/",
          expires: Math.floor((now + days * day) / 1000),
          httpOnly: true,
          secure: true,
          sameSite: "Lax",
        },
      ],
      localStorage: [],
    },
    now,
  });
}

const toolSchema = z.object({
  availableInSubagents: z.boolean().optional(),
  execute:
    z.custom<
      (input: JsonObject, context: ToolContext) => Promise<ForgetLoginAnswer>
    >(),
});
/** What forget_login hands back: the hosts gone, and what is still kept when none matched. */
interface ForgetLoginAnswer {
  readonly forgotten: readonly string[];
  readonly kept?: readonly string[];
  readonly note?: string;
}
type ForgetLoginTool = z.infer<typeof toolSchema>;

async function theTool(): Promise<ForgetLoginTool | undefined> {
  const auth = turnAuth();
  const tools = await evaluateDynamic(forgetLogin, dynamicContextFor({ auth }));
  if (tools === null) return undefined;
  return toolSchema.parse(
    z.record(z.string(), z.unknown()).parse(tools).forget_login
  );
}

beforeAll(async () => {
  await migrated();
  // SAFETY: PGlite implements the query-builder surface these services use.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Only the driver differs here.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
  const externalId = `person-${crypto.randomUUID()}`;
  const { identity } = await provisionChannelIdentity(database, {
    channel: "simulator",
    externalId,
    market: "dev",
    method: "channel_sender",
    syntheticEmail: `${externalId}@channel.invalid`,
  });
  userId = identity.userId;
  conversationId = await ensureConversation(database, {
    channel: "simulator",
    providerConversationId: `thread-${externalId}`,
    userId,
    market: "dev",
  });
}, 120_000);

afterAll(async () => {
  vi.restoreAllMocks();
  await client.close();
});

describe("kept sign-ins on /vault and in chat (F50)", () => {
  it("names a site the way people do", () => {
    expect(vault.signInHostMatches("www.amazon.in", "Amazon")).toBe(true);
    expect(vault.signInHostMatches("www.amazon.in", "amazon.in")).toBe(true);
    expect(
      vault.signInHostMatches("www.amazon.in", "https://www.amazon.in/cart")
    ).toBe(true);
    expect(vault.signInHostMatches("accounts.zomato.com", "zomato")).toBe(true);
    expect(vault.signInHostMatches("www.amazon.in", "zomato")).toBe(false);
    expect(vault.signInHostMatches("www.amazon.in", "amazon.com")).toBe(false);
    expect(vault.signInHostMatches("www.amazon.in", "")).toBe(false);
  });

  it("lists a kept sign-in by host and end, deletes it by its button, and the tool forgets one by host", async () => {
    // Nothing kept: the tool is not offered.
    expect(await theTool()).toBeUndefined();
    await keep("https://www.amazon.in", 10);
    await keep("https://www.zomato.com", 40);
    await keep("https://www.swiggy.com", 5);

    const listed = await vault.keptSignInsOf(scopeOf(), now);
    expect(listed.map(({ host }) => host).toSorted()).toEqual([
      "www.amazon.in",
      "www.swiggy.com",
      "www.zomato.com",
    ]);
    // Its end is its latest cookie's, never past 30 days; nothing it holds is listed.
    expect(
      listed.find(({ host }) => host === "www.zomato.com")?.expiresAt
    ).toBe(now + 30 * day);
    expect(JSON.stringify(listed)).not.toContain("made-up-cookie-value");

    // /vault's delete button: the same `vault.remove` every item has.
    const swiggy = listed.find(({ host }) => host === "www.swiggy.com");
    await appRouter
      .createCaller({ scope: scopeOf() })
      .vault.remove({ id: swiggy?.id ?? "" });
    expect(
      (await vault.keptSignInsOf(scopeOf(), now)).map(({ host }) => host)
    ).not.toContain("www.swiggy.com");

    // In chat: "forget my login for Amazon".
    const tool = await theTool();
    expect(tool?.availableInSubagents).toBe(false);
    const answer = await tool?.execute(
      { site: "Amazon" },
      toolContextFor({ auth: turnAuth() })
    );
    expect(answer).toMatchObject({ forgotten: ["www.amazon.in"] });
    expect(
      (await vault.keptSignInsOf(scopeOf(), now)).map(({ host }) => host)
    ).toEqual(["www.zomato.com"]);
    expect(
      await vault.readSignInSession(scopeOf(), "https://www.amazon.in", now)
    ).toBeUndefined();

    // A site with nothing kept takes nothing, and says what is kept.
    const none = await tool?.execute(
      { site: "Flipkart" },
      toolContextFor({ auth: turnAuth() })
    );
    expect(none).toMatchObject({ forgotten: [], kept: ["www.zomato.com"] });
  });

  it("ends at its latest cookie's end, never past 30 days, and drops ended cookies on restore (C3F15)", async () => {
    const origin = "https://shop.example";
    const cookie = (name: string, days: number) => ({
      name,
      value: `made-up-${name}`,
      domain: "shop.example",
      path: "/",
      expires: Math.floor((now + days * day) / 1000),
      httpOnly: true,
      secure: true,
      sameSite: "Lax" as const,
    });
    const kept = await vault.saveSignInSession(scopeOf(), {
      origin,
      state: {
        origin,
        cookies: [cookie("short", 1), cookie("long", 20)],
        localStorage: [],
      },
      now,
    });
    // The site's longest-lived sign-in cookie sets the end, not its shortest.
    expect(kept.expiresAt).toBe(Math.floor((now + 20 * day) / 1000) * 1000);
    // Two days on, the one-day cookie has ended and is not put back.
    const restored = await vault.readSignInSession(
      scopeOf(),
      origin,
      now + 2 * day
    );
    expect(restored?.cookies.map(({ name }) => name)).toEqual(["long"]);
    // A cookie that would outlive 30 days still ends the kept sign-in at 30.
    const capped = await vault.saveSignInSession(scopeOf(), {
      origin,
      state: { origin, cookies: [cookie("year", 365)], localStorage: [] },
      now,
    });
    expect(capped.expiresAt).toBe(now + 30 * day);
    await vault.forgetSignInSession(scopeOf(), origin);
  });

  it("drops one past its end from the list", async () => {
    expect(
      (await vault.keptSignInsOf(scopeOf(), now + 31 * day)).map(
        ({ host }) => host
      )
    ).toEqual([]);
  });
});

// SAF1 and SAF2 (G1 of the outside review of 3 December): a kept sign-in goes only on proof (its
// sealed value is gone, or it reads and has ended). One whose value cannot be opened, as after a
// key rotation with no previous key set, or no longer parses after a deploy, is kept, never
// deleted by the read that runs on every turn. SAF10 (G7): a bare ending names no site.
describe("a kept sign-in that cannot be read (SAF1, SAF2, SAF10)", () => {
  async function stillThere(id: string) {
    return (
      (
        await database
          .select({ id: vaultItems.id })
          .from(vaultItems)
          .where(eq(vaultItems.id, id))
      ).length === 1
    );
  }

  it("is kept and not listed when its sealed value cannot be opened, and goes only when they ask", async () => {
    const kept = await keep("https://www.flipkart.com", 10);
    // Sealed under a key this process no longer holds: opening it throws.
    await database
      .update(encryptedSecrets)
      .set({ encryptedValue: "v1.AAAA.BBBB.CCCC" })
      .where(eq(encryptedSecrets.id, kept.id));
    expect(
      (await vault.keptSignInsOf(scopeOf(), now)).map(({ host }) => host)
    ).not.toContain("www.flipkart.com");
    expect(await stillThere(kept.id)).toBe(true);
    await expect(
      vault.readSignInSession(scopeOf(), "https://www.flipkart.com", now)
    ).rejects.toThrow(/authentication tag/u);
    expect(await stillThere(kept.id)).toBe(true);
    // The tool is still offered, and their own ask takes it: the ask is the proof.
    expect(await theTool()).toBeDefined();
    expect(await vault.forgetSignInsNamed(scopeOf(), "flipkart", now)).toEqual([
      "www.flipkart.com",
    ]);
    expect(await stillThere(kept.id)).toBe(false);
  });

  it("is kept while a value that no longer parses says no end that has passed, and goes once it has", async () => {
    const origin = "https://www.myntra.com";
    const kept = await vault.saveSignInSession(scopeOf(), {
      origin,
      // SAFETY: a value kept before a later schema, which no longer parses as one.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- An older shape on purpose.
      state: {
        origin,
        cookies: [{ name: "session", sameSite: "Weird" }],
        localStorage: [],
      } as never,
      now,
    });
    expect(
      (await vault.keptSignInsOf(scopeOf(), now)).map(({ host }) => host)
    ).not.toContain("www.myntra.com");
    await expect(
      vault.readSignInSession(scopeOf(), origin, now)
    ).rejects.toThrow("A kept sign-in does not read as one.");
    expect(await stillThere(kept.id)).toBe(true);
    await vault.keptSignInsOf(scopeOf(), kept.expiresAt + 1);
    expect(await stillThere(kept.id)).toBe(false);
  });

  it("goes, unread, once the most any kept sign-in lasts has passed since it was kept", async () => {
    const kept = await keep("https://www.meesho.com", 10);
    await database
      .update(encryptedSecrets)
      .set({ encryptedValue: "v1.AAAA.BBBB.CCCC" })
      .where(eq(encryptedSecrets.id, kept.id));
    await vault.keptSignInsOf(scopeOf(), now + 29 * day);
    expect(await stillThere(kept.id)).toBe(true);
    await vault.keptSignInsOf(scopeOf(), now + 31 * day);
    expect(await stillThere(kept.id)).toBe(false);
  });

  it("goes when its sealed value is gone", async () => {
    const kept = await keep("https://www.nykaa.com", 10);
    await database
      .delete(encryptedSecrets)
      .where(eq(encryptedSecrets.id, kept.id));
    expect(
      (await vault.keptSignInsOf(scopeOf(), now)).map(({ host }) => host)
    ).not.toContain("www.nykaa.com");
    expect(await stillThere(kept.id)).toBe(false);
  });

  it("matches nothing for a bare ending, which names no site (SAF10)", async () => {
    expect(vault.signInHostMatches("www.amazon.com", "com")).toBe(false);
    expect(vault.signInHostMatches("www.amazon.co.uk", "co.uk")).toBe(false);
    expect(vault.signInHostMatches("www.amazon.co.uk", "amazon.co.uk")).toBe(
      true
    );
    expect(vault.signInHostMatches("www.amazon.com", "amazon.com")).toBe(true);
    // The cold check's spellings of a bare ending: cased, dotted, as an address, with www, or a
    // two-level ending siteOf knows by rule rather than by list.
    for (const said of [
      "COM",
      ".com",
      "com.",
      "www.com",
      "https://com",
      " co.uk ",
      "com.br",
      "co.in",
    ]) {
      expect(vault.signInHostMatches("www.amazon.com", said)).toBe(false);
      expect(vault.signInHostMatches("www.amazon.co.uk", said)).toBe(false);
      expect(vault.signInHostMatches("www.amazon.com.br", said)).toBe(false);
      expect(vault.signInHostMatches("www.amazon.co.in", said)).toBe(false);
    }
    expect(vault.signInHostMatches("www.amazon.com.br", "Amazon")).toBe(true);
    const kept = await keep("https://www.ajio.com", 10);
    expect(await vault.forgetSignInsNamed(scopeOf(), "com", now)).toEqual([]);
    expect(await stillThere(kept.id)).toBe(true);
    await vault.forgetSignInSession(scopeOf(), "https://www.ajio.com");
  });
});
