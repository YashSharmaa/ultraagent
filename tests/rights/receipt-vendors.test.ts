/**
 * Who a deletion's receipt says still has a copy (decision Y2). A market lists every vendor it
 * may ever use, and the founder's receipt named about twenty of them, from ticketing to a
 * placeholder nobody has chosen. It counts only the ones that handled something of this person's,
 * as the record shows it, names none of them to the person (LPW1), and says the whole of it in
 * four short lines.
 */
import { randomUUID } from "node:crypto";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { ConversationRef } from "@core/ports/channel";
import type * as Database from "@db";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import { openRightsRequest, readErasureReceipt } from "@db/services/rights";
import { accessScopeForUser } from "@shared/identity/access-scope";
import { freshDatabase } from "./fixtures";

const context = freshDatabase();
const { client, database } = context;

interface FarSide {
  readonly told: string[];
}

const far = vi.hoisted((): FarSide => ({ told: [] }));

vi.mock("@db", async (importOriginal) => ({
  ...(await importOriginal<typeof Database>()),
  get db() {
    return database;
  },
}));

vi.mock("@compose/production", async () => {
  const { readAuditKeyring } = await import("@db/services/audit/keys");
  const { keyring } = readAuditKeyring(() => undefined, false);
  return {
    productionComposition: {
      ledger: {
        require: () => Promise.resolve(),
        record: () => Promise.resolve(true),
        forgetSubject: () => Promise.resolve(),
      },
      source: {
        effective: async () => {
          const { default: plane } = await import("@config/control-plane");
          return { plane };
        },
      },
      telemetry: {
        newTraceId: () => "0".repeat(32),
        span: () => undefined,
        metric: () => undefined,
      },
      // The real catalog, so every vendor a market lists is there to be named by mistake.
      world: async () => {
        const { default: plane } = await import("@config/control-plane");
        const { buildAdapterCatalog } =
          await import("@core/control-plane/decide");
        const { adapterRegistry } = await import("@compose/registry");
        return { plane, catalog: buildAdapterCatalog(adapterRegistry) };
      },
      forgetResearchOf: () => undefined,
      stackFor: () => ({
        available: () => Promise.resolve(true),
        // The erasure reads the store as a deletion does (A2G3): the same store here.
        get blobForDeletion() {
          return this.blob;
        },
        blob: {
          list: () => Promise.resolve([]),
          deletePrefix: () => Promise.resolve(0),
        },
      }),
    },
    ledgerJobs: {},
    ledgerKeyring: () => keyring,
  };
});

vi.mock("@compose/door", () => ({
  openDoor: () =>
    Promise.resolve({
      tell: (_conversation: ConversationRef, text: string) => {
        far.told.push(text);
        return Promise.resolve([{ mode: "native", id: "m" }]);
      },
    }),
}));

vi.mock("@agent/lib/messaging/delivery", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  withNoticeIfDue: (_conversation: ConversationRef, text: string) =>
    Promise.resolve({ text, landed: () => undefined }),
}));

vi.mock("@agent/subagents/browser-agent/lib/vendor-erasure", () => ({
  eraseBrowserVendorData: () => Promise.resolve({ failed: [] }),
  deleteBrowserImages: () => Promise.resolve(),
}));

const { runDueErasures } = await import("@agent/lib/rights/erasure");

let people = 0;

/** Someone who wrote on Telegram, whose every turn went to OpenAI, and who did nothing else. */
async function someoneWhoUsedOpenAiAndTelegram() {
  people += 1;
  const externalId = `telegram-person-${String(people)}`;
  const subject = `subject-of-${externalId}`;
  const market = "us";
  const { identity } = await provisionChannelIdentity(database, {
    channel: "telegram",
    externalId,
    market,
    method: "channel_sender",
    syntheticEmail: `${externalId}@messaging.invalid`,
  });
  const userId = identity.userId;
  const { workspaceId } = accessScopeForUser(`better-auth:${userId}`);
  const conversationId = await ensureConversation(database, {
    channel: "telegram",
    providerConversationId: `chat-${externalId}`,
    userId,
    market,
  });
  const trace = `trace-${externalId}`;
  await client.query(
    `INSERT INTO conversation_messages (conversation_id, channel, direction, body, status, trace_id, turn_key, provider_event_id)
     VALUES ($1, 'telegram', 'in', 'what is the weather', 'received', $2, $3, $4)`,
    [conversationId, trace, `turn-${externalId}`, `event-${externalId}`]
  );
  // What the meter writes for a model call made for them, and the span the call left.
  await client.query(
    `INSERT INTO cost_ledger (at, market, port, adapter, kind, subject_ref, cost_micros) VALUES (now(), $1, 'llm', 'openai', 'llm', $2, 120)`,
    [market, subject]
  );
  await client.query(
    `INSERT INTO telemetry_spans (trace_id, span_id, name, started_at, duration_ms, outcome, attributes)
     VALUES ($1, $2, 'model.call', now(), 1, 'ok', '{"adapter":"openai","port":"llm"}'::jsonb)`,
    [trace, randomUUID().slice(0, 16)]
  );
  const openedAt = new Date();
  const id = await openRightsRequest(database, {
    kind: "erase",
    status: "approved",
    subjectHash: subject,
    userId,
    workspaceId,
    channel: "telegram",
    market,
    providerConversationId: `chat-${externalId}`,
    openedAt,
    timer: {
      dueAt: null,
      words: "soon",
      source: undefined,
      targetAt: openedAt.getTime() + 864e5,
      alertAt: openedAt.getTime() + 864e5,
    },
  });
  return { id };
}

beforeAll(async () => {
  await context.migrated();
});

beforeEach(async () => {
  far.told.length = 0;
  await client.exec(
    `TRUNCATE "user", workspaces, rights_requests, cost_ledger, telemetry_spans CASCADE;`
  );
});

afterAll(async () => {
  await client.close();
});

describe("a receipt for someone who used only OpenAI and Telegram", () => {
  it("counts those two and no vendor they never touched, naming neither (LPX3)", async () => {
    const { id } = await someoneWhoUsedOpenAiAndTelegram();
    expect(
      await runDueErasures({ end: () => Promise.resolve(), onlyId: id })
    ).toBe(1);
    const saved = await readErasureReceipt(database, id);
    expect(saved?.body.outside).toEqual([
      { kind: "provider", days: 30 },
      { kind: "provider", days: null },
    ]);
  });

  it("signs a receipt whose JSON, shown on its page and given to anyone with its id, names no company (LPX3)", async () => {
    const { id } = await someoneWhoUsedOpenAiAndTelegram();
    await runDueErasures({ end: () => Promise.resolve(), onlyId: id });
    const saved = await readErasureReceipt(database, id);
    // `agent/channels/rights.ts` prints this body as it was signed, on the page and as JSON.
    const signed = JSON.stringify(saved?.body);
    expect(signed).not.toMatch(/OpenAI|Telegram|"vendor"/u);
  });

  it("tells them in four short lines, with a link a phone opens and no vendor named", async () => {
    const { id } = await someoneWhoUsedOpenAiAndTelegram();
    await runDueErasures({ end: () => Promise.resolve(), onlyId: id });
    const said = far.told.join("\n");
    expect(said.split("\n").length).toBeLessThanOrEqual(4);
    // OpenAI's 30 days, and Telegram's own copy, which states no period (LPW1).
    expect(said).toContain(
      "Service providers I use delete their copies within 30 days where they say, and some keep theirs for a time they don't state. I can't reach those copies."
    );
    expect(said).toContain(
      "This chat stays in your own Telegram app, and only you can clear it."
    );
    expect(said).not.toMatch(
      /OpenAI|Ticketmaster|Duffel|OpenTable|TheFork|Uber|Stripe|Shopify|NPCI|Not chosen|Brave|Jina|Kernel|Linq|Meta|Google/u
    );
    // The test environment's public address, which a phone can open. A laptop's alone gets no
    // link: `core/rights/tests/receipt.test.ts`.
    expect(said).toContain(
      `Signed receipt: https://example.com/rights/receipt/${id}`
    );
  });
});

// Decision VD3: a slot with no vendor chosen has handled nothing of anyone's, so even a stray row
// on the record naming it never puts it in the receipt or the reply.
describe("a receipt with a stray row for a vendor nobody has chosen", () => {
  it("names only the vendors chosen and used, never the empty slot", async () => {
    const { id } = await someoneWhoUsedOpenAiAndTelegram();
    const { rows } = await client.query<{ subject_hash: string }>(
      `SELECT subject_hash FROM rights_requests WHERE id = $1`,
      [id]
    );
    const subject = rows[0]?.subject_hash;
    if (!subject) throw new Error("Missing the request's subject");
    await client.query(
      `INSERT INTO cost_ledger (at, market, port, adapter, kind, subject_ref, cost_micros)
       VALUES (now(), 'us', 'telephony', 'sip-trunk-telephony', 'telephony', $1, 1),
              (now(), 'us', 'payments', 'card-vault', 'payments', $1, 1)`,
      [subject]
    );
    await runDueErasures({ end: () => Promise.resolve(), onlyId: id });
    const saved = await readErasureReceipt(database, id);
    expect(saved?.body.outside).toEqual([
      { kind: "provider", days: 30 },
      { kind: "provider", days: null },
    ]);
    const said = far.told.join("\n");
    expect(said).not.toMatch(/not yet chosen|Not chosen|tokenising/iu);
    expect(said.split("\n").length).toBeLessThanOrEqual(4);
  });
});

// A service they connected keeps what is in their own account there, which is theirs to clear, and
// no schedule of a provider's is claimed for it (LPX4).
describe("a receipt for someone who connected their Google account", () => {
  it("says the connected service keeps their own account's copy, apart from the providers", async () => {
    const { id } = await someoneWhoUsedOpenAiAndTelegram();
    const { rows } = await client.query<{ subject_hash: string }>(
      `SELECT subject_hash FROM rights_requests WHERE id = $1`,
      [id]
    );
    const subject = rows[0]?.subject_hash;
    if (!subject) throw new Error("Missing the request's subject");
    await client.query(
      `INSERT INTO cost_ledger (at, market, port, adapter, kind, subject_ref, cost_micros)
       VALUES (now(), 'us', 'connector', 'google-oauth', 'connector', $1, 1)`,
      [subject]
    );
    await runDueErasures({ end: () => Promise.resolve(), onlyId: id });
    const saved = await readErasureReceipt(database, id);
    expect(saved?.body.outside).toContainEqual({
      kind: "connected",
      days: null,
    });
    const said = far.told.join("\n");
    expect(said).toContain(
      "A service you connected keeps what's already in your own account there."
    );
    expect(said.split("\n").length).toBeLessThanOrEqual(4);
  });
});
