/**
 * The vault's link as the framework gets it. It goes straight to the person, and no model gets it,
 * because one that had read a live token could be talked into putting it in a URL. The rest of the
 * path, with a scripted model on a real server, is in `pnpm test:e2e-market`.
 */
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type * as EveTools from "eve/tools";
import type { ToolContext } from "eve/tools";
import { z } from "zod";
import * as Database from "@db";
import type { JsonObject } from "@core/control-plane/types";
import type { ConversationRef } from "@core/ports/channel";
import { webGrants } from "@db/schema/web-grants";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import { messagingAuth } from "@agent/lib/messaging/attributes";
import { dynamicContextFor, evaluateDynamic } from "@tests/helpers/dynamic";
import { toolContextFor } from "@tests/helpers/tool-context";
import { freshDatabase } from "./fixtures";

interface FarSide {
  readonly said: string[];
  landing: boolean;
}

const far = vi.hoisted((): FarSide => ({ said: [], landing: true }));

vi.mock("eve/tools", async (importOriginal) => ({
  ...(await importOriginal<typeof EveTools>()),
  defineDynamic: <T>(definition: T) => definition,
}));

vi.mock("@compose/door", () => ({
  openDoor: () =>
    Promise.resolve({
      tell: (_conversation: ConversationRef, text: string) => {
        far.said.push(text);
        return Promise.resolve(
          far.landing
            ? [{ mode: "native", id: `sent-${String(far.said.length)}` }]
            : [{ mode: "blocked", reason: "down" }]
        );
      },
    }),
}));

vi.mock("@compose/production", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  productionComposition: {
    source: {
      effective: async () => {
        const { default: plane } = await import("@config/control-plane");
        return { plane };
      },
    },
    ledger: {
      record: () => Promise.resolve(true),
      require: () => Promise.resolve(),
    },
    telemetry: {
      newTraceId: () => "0".repeat(32),
      span: () => undefined,
      metric: () => undefined,
    },
    world: () => Promise.resolve({}),
    stackFor: () => ({}),
  },
  ledgerJobs: {},
  ledgerKeyring: () => undefined,
}));

const { default: vault } = await import("@agent/tools/vault");

interface ToolAnswer {
  readonly said: boolean;
  readonly note: string;
}

const vaultToolSchema = z.object({
  availableInSubagents: z.boolean().optional(),
  endsTurn: z.custom<(answer: ToolAnswer) => boolean>(),
  execute:
    z.custom<
      (input: JsonObject, context: ToolContext) => Promise<ToolAnswer>
    >(),
});

const { client, database, migrated } = freshDatabase();
let userId = "";
let conversationId = "";

function turnAuth(turnKey: string) {
  return {
    current: messagingAuth({
      userId,
      channel: "simulator",
      conversationId,
      conversation: { channel: "simulator", conversationId: "thread" },
      market: "dev",
      route: "tools",
      turnKey,
      inboundId: 1n,
      subjectHash: "subject",
    }),
    initiator: null,
  };
}

async function theTool(name: string) {
  const tools = await evaluateDynamic(
    vault,
    dynamicContextFor({ auth: turnAuth("turn-tools") })
  );
  return vaultToolSchema.parse(
    z.record(z.string(), z.unknown()).parse(tools)[name]
  );
}

beforeAll(async () => {
  await migrated();
  // SAFETY: PGlite implements the query-builder surface these services use.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Only the driver differs here.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
});

beforeEach(async () => {
  far.said.length = 0;
  far.landing = true;
  await database.delete(webGrants);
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
});

afterAll(async () => {
  vi.restoreAllMocks();
  await client.close();
});

describe("a link to the vault's page", () => {
  it("goes to them, with a target only for this page, and no model gets a token", async () => {
    const tool = await theTool("request_vault_setup");
    const answer = await tool.execute(
      { target: "vault", kind: "address" },
      toolContextFor({ auth: turnAuth("turn-a") })
    );
    const [said] = far.said;
    const token = /\/grant\/(?<token>[\w-]{43})/u.exec(said ?? "")?.groups
      ?.token;
    if (!token) throw new Error(`No link in: ${String(said)}`);
    expect(JSON.stringify(answer)).not.toContain(token);
    expect(answer.said).toBe(true);
    expect(tool.endsTurn(answer)).toBe(true);
    expect(tool.availableInSubagents).toBe(false);
    const rows = await database.select().from(webGrants);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.target).toBe("/vault?setup=vault&kind=address");
    expect(JSON.stringify(rows)).not.toContain(token);
  });

  it("takes someone to the importer the same way", async () => {
    const tool = await theTool("request_vault_import");
    const answer = await tool.execute(
      {},
      toolContextFor({ auth: turnAuth("turn-b") })
    );
    expect(answer.said).toBe(true);
    const rows = await database.select().from(webGrants);
    expect(rows[0]?.target).toBe("/vault?import=chrome");
  });

  it("says so honestly when it did not land, and the model does not get to carry on as if it had", async () => {
    far.landing = false;
    const tool = await theTool("request_vault_setup");
    const answer = await tool.execute(
      { target: "vault", kind: "address" },
      toolContextFor({ auth: turnAuth("turn-c") })
    );
    expect(answer.said).toBe(false);
    expect(tool.endsTurn(answer)).toBe(false);
  });

  it("has nobody to go to outside a conversation with the person", async () => {
    const tool = await theTool("request_vault_setup");
    const answer = await tool.execute(
      { target: "vault", kind: "address" },
      toolContextFor({
        auth: {
          current: {
            attributes: {},
            authenticator: "operator",
            principalId: "operator",
            principalType: "service",
          },
          initiator: null,
        },
      })
    );
    expect(answer.said).toBe(false);
    expect(far.said).toEqual([]);
    expect(await database.select().from(webGrants)).toEqual([]);
  });
});
