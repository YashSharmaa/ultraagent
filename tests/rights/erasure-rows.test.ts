/**
 * What goes when someone asks for everything to go, on real SQL. A scan afterwards is the test:
 * the words are planted in every table a person's rows reach, and none of them should turn up.
 * A law's floor changes where a message goes and not whether it can be read. The whole path with
 * a real framework and a real server is in `scripts/e2e-rights.ts`.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  openDetail,
  readAuditKeyring,
  unwrapSubjectKeys,
} from "@db/services/audit/keys";
import { eraseSubjectRows, readErasureScope } from "@db/services/erasure";
import { rightsRequests, statutoryHolds } from "@db/schema/rights";
import { generateKeyPairSync } from "node:crypto";
import { eq } from "drizzle-orm";
import type { RetentionFloor } from "@core/rights/retention";
import {
  aPersonWhoUsedEverything,
  countRows,
  freshDatabase,
  tablesHolding,
} from "./fixtures";

const context = freshDatabase();
const { client, database } = context;

const { privateKey } = generateKeyPairSync("ed25519");
const { keyring } = readAuditKeyring(
  (name) =>
    ({
      AUDIT_MASTER_KEY: randomBytes(32).toString("base64"),
      AUDIT_SIGNING_KEY: privateKey
        .export({ format: "der", type: "pkcs8" })
        .subarray(-32)
        .toString("base64"),
    })[name],
  false
);

const floor = {
  class: "messages",
  days: 365,
  obligation: "in-dpdp/r8-3",
  basis: "A research reading.",
} satisfies RetentionFloor;

async function erase(
  person: Awaited<ReturnType<typeof aPersonWhoUsedEverything>>,
  floors: {
    readonly messageFloor?: RetentionFloor;
    readonly traceFloor?: RetentionFloor;
    readonly market?: string;
  } = {}
) {
  return eraseSubjectRows(database, {
    userId: person.userId,
    workspaceId: person.workspaceId,
    subjectHashes: [person.subject],
    market: floors.market ?? "us",
    now: new Date(),
    messageFloor: floors.messageFloor,
    traceFloor: floors.traceFloor,
    keyring,
  });
}

beforeAll(async () => {
  await context.migrated();
});

afterAll(async () => {
  await client.close();
});

describe("a deletion", () => {
  it("leaves none of a person's words in any table, and nobody else's goes", async () => {
    const person = await aPersonWhoUsedEverything(context, {
      externalId: "rowan-1",
      word: "rowanword",
    });
    const other = await aPersonWhoUsedEverything(context, {
      externalId: "cedar-1",
      word: "cedarword",
    });
    const before = await tablesHolding(client, "rowanword");
    // Planted everywhere it can be, or a clean scan would prove nothing.
    expect(before).toEqual(
      expect.arrayContaining([
        "browser_image_artifacts",
        "browser_traces",
        "chats",
        "conversation_messages",
        "encrypted_secrets",
        "memory_documents",
        "scheduled_agent_jobs",
        "third_party_contacts",
        "user_profiles",
        "vault_items",
        "workstreams",
      ])
    );
    const otherBefore = await tablesHolding(client, "cedarword");

    const counts = await erase(person);

    expect(await tablesHolding(client, "rowanword")).toEqual([]);
    expect(await tablesHolding(client, "cedarword")).toEqual(otherBefore);
    expect(counts).toMatchObject({
      messages: 1,
      memory: 1,
      profile: 1,
      account: 1,
      cases: 1,
      vault: 2,
    });
    expect(counts.spend).toBeGreaterThan(0);
    expect(counts.traces).toBeGreaterThanOrEqual(4);

    const leftBehind = [
      `SELECT count(*) AS n FROM channel_identities WHERE user_id = '${person.userId}'`,
      `SELECT count(*) AS n FROM conversations WHERE user_id = '${person.userId}'`,
      `SELECT count(*) AS n FROM telemetry_spans WHERE trace_id = '${person.trace}'`,
      `SELECT count(*) AS n FROM delivered_messages WHERE turn_key = '${person.turn}'`,
      `SELECT count(*) AS n FROM message_sources WHERE trace_id = '${person.trace}'`,
      `SELECT count(*) AS n FROM control_plane_decisions WHERE trace_id = '${person.trace}'`,
      `SELECT count(*) AS n FROM cost_ledger WHERE subject_ref = '${person.subject}'`,
      `SELECT count(*) AS n FROM channel_onboarding WHERE handle_hash = '${person.subject}'`,
      `SELECT count(*) AS n FROM channel_declines WHERE handle_hash = '${person.subject}'`,
      `SELECT count(*) AS n FROM channel_business_connections WHERE owner_hash = '${person.subject}'`,
      `SELECT count(*) AS n FROM compliance_cases WHERE subject_hash = '${person.subject}'`,
      `SELECT count(*) AS n FROM agent_sessions WHERE created_by_user_id = '${person.owner}'`,
      `SELECT count(*) AS n FROM browser_sessions WHERE created_by_user_id = '${person.owner}'`,
    ];
    expect(
      await Promise.all(leftBehind.map((query) => countRows(client, query)))
    ).toEqual(leftBehind.map(() => 0));
    expect(
      await countRows(
        client,
        `SELECT count(*) AS n FROM compliance_cases WHERE subject_hash = '${other.subject}'`
      )
    ).toBe(1);
  });

  it("can be run again, because the process running it can die partway", async () => {
    const person = await aPersonWhoUsedEverything(context, {
      externalId: "rowan-2",
      word: "secondword",
    });
    await erase(person);
    const again = await erase(person);
    expect(again).toMatchObject({ messages: 0, memory: 0, account: 0 });
  });

  it("knows what it has to find before it starts, including the bytes", async () => {
    const person = await aPersonWhoUsedEverything(context, {
      externalId: "rowan-3",
      word: "thirdword",
    });
    const scope = await readErasureScope(database, { userId: person.userId });
    expect(scope.conversations).toHaveLength(1);
    expect(scope.identities).toHaveLength(1);
    expect(scope.imagePaths).toEqual(["browser-images/rowan-3"]);
    expect(scope.browserProfiles).toBe(1);
    await erase(person);
  });
});

describe("what else they had asked for", () => {
  it("ends with them, and leaves nothing that could reach them or name them", async () => {
    const person = await aPersonWhoUsedEverything(context, {
      externalId: "open-export",
      word: "openexportword",
    });
    const asked = (kind: "export" | "know", status: "running" | "closed") =>
      database
        .insert(rightsRequests)
        .values({
          kind,
          status,
          subjectHash: person.subject,
          userId: person.userId,
          workspaceId: person.workspaceId,
          channel: "telegram",
          market: "us",
          providerConversationId: "their-telegram-id",
          deliveryHint: "their-hint",
          dueWords: "soon",
          targetAt: new Date(),
          keepUntil: new Date(Date.now() + 86_400_000),
        })
        .returning({ id: rightsRequests.id });
    const [open] = await asked("export", "running");
    const [closed] = await asked("know", "closed");
    await erase(person);
    const rows = await database.select().from(rightsRequests);
    const openRow = rows.find((row) => row.id === open?.id);
    expect(openRow).toMatchObject({
      status: "closed",
      outcome: "erased",
      providerConversationId: null,
      deliveryHint: null,
      subjectHash: null,
      userId: null,
    });
    expect(rows.find((row) => row.id === closed?.id)).toMatchObject({
      subjectHash: null,
      userId: null,
      workspaceId: null,
    });
    expect(JSON.stringify(rows)).not.toContain("their-telegram-id");
  });
});

describe("a floor in force", () => {
  it("seals each message where no table can read it, under its own key, until its date", async () => {
    const person = await aPersonWhoUsedEverything(context, {
      externalId: "aspen-1",
      word: "aspenword",
      market: "in",
    });
    const counts = await erase(person, { messageFloor: floor, market: "in" });
    expect(counts.sealed).toBe(1);
    expect(counts.sealedUntil?.getTime()).toBeGreaterThan(
      Date.now() + 360 * 24 * 60 * 60 * 1000
    );

    // No table can read it, the sealed one included.
    expect(await tablesHolding(client, "aspenword")).toEqual([]);

    const [held] = await database
      .select()
      .from(statutoryHolds)
      .where(eq(statutoryHolds.subjectHash, person.subject));
    if (!held || !keyring) throw new Error("Nothing was sealed.");
    expect(held).toMatchObject({
      market: "in",
      class: "messages",
      obligation: "in-dpdp/r8-3",
    });

    // And it is still there, for the one reason it is kept, with a key nothing else opens.
    const keys = unwrapSubjectKeys(keyring, held.id, held.wrappedKey);
    expect(openDetail(keys.data, held.id, held.ciphertext)).toContain(
      "aspenword"
    );
  });

  it("does not seal what has already had its year", async () => {
    const person = await aPersonWhoUsedEverything(context, {
      externalId: "aspen-2",
      word: "oldword",
      market: "in",
    });
    await client.query(
      `UPDATE conversation_messages SET created_at = now() - interval '400 days' WHERE conversation_id = $1`,
      [person.conversationId]
    );
    const counts = await erase(person, { messageFloor: floor, market: "in" });
    expect(counts.sealed).toBe(0);
    expect(counts.messages).toBe(1);
  });

  it("refuses rather than delete what must be kept, where it has no keys to seal with", async () => {
    const person = await aPersonWhoUsedEverything(context, {
      externalId: "aspen-3",
      word: "keptword",
      market: "in",
    });
    await expect(
      eraseSubjectRows(database, {
        userId: person.userId,
        workspaceId: person.workspaceId,
        subjectHashes: [person.subject],
        market: "in",
        now: new Date(),
        messageFloor: floor,
        traceFloor: undefined,
        keyring: undefined,
      })
    ).rejects.toThrow(/sealed/u);
    // One transaction: nothing went, and it can be tried again.
    expect(await tablesHolding(client, "keptword")).toContain(
      "conversation_messages"
    );
    await erase(person, { messageFloor: floor, market: "in" });
  });

  it("keeps traces where a floor says so, which hold no words", async () => {
    const person = await aPersonWhoUsedEverything(context, {
      externalId: "aspen-4",
      word: "traceword",
      market: "br",
    });
    const counts = await erase(person, {
      traceFloor: { ...floor, class: "traces" },
      market: "br",
    });
    expect(counts.traces).toBe(0);
    expect(
      await countRows(
        client,
        `SELECT count(*) AS n FROM telemetry_spans WHERE trace_id = '${person.trace}'`
      )
    ).toBe(1);
    expect(await tablesHolding(client, "traceword")).toEqual([]);
  });
});

/** A Link attempt's row, named as `db/services/auth/link.ts` names one. */
function identifierOf(userId: string) {
  return `link-eve:${JSON.stringify([userId, randomUUID()])}`;
}

describe("a Link sign-in a deletion leaves behind (finding 317)", () => {
  it("takes their link-eve rows, and nobody else's", async () => {
    const person = await aPersonWhoUsedEverything(context, {
      externalId: "link-317",
      word: "link317word",
    });
    const other = await aPersonWhoUsedEverything(context, {
      externalId: "link-317-other",
      word: "link317other",
    });
    await client.query(
      `INSERT INTO verification (id, identifier, value, "expiresAt") VALUES ($1, $2, 'https://app.example/eve/v1/connections/link', now() + interval '10 minutes'), ($3, $4, 'https://app.example/eve/v1/connections/link', now() + interval '10 minutes')`,
      [
        randomUUID(),
        identifierOf(person.userId),
        randomUUID(),
        identifierOf(other.userId),
      ]
    );
    await erase(person);
    expect(
      await countRows(
        client,
        `SELECT count(*) n FROM verification WHERE identifier LIKE 'link-eve:%' AND position('${person.userId}' in identifier) > 0`
      ),
      "a Link attempt naming them outlived their deletion"
    ).toBe(0);
    expect(
      await countRows(
        client,
        `SELECT count(*) n FROM verification WHERE position('${other.userId}' in identifier) > 0`
      )
    ).toBe(1);
  });
});
