/**
 * What a person's relayed line came to, on each channel's real adapter behind the real `sendOwed`
 * (LAH7; the cold check of LAH1, 2026-12-08). "That may have reached them" is said only where the
 * request left for the vendor and its answer was lost: a timeout or a broken connection after it
 * was written, or a 5xx. A vendor's plain refusal, and a failure before anything left (a refused
 * connection, a missing key, a stop before it began), is `refused`, so its sender hears it did not
 * go and may send it again, as before LAH1. The cold checker's own WhatsApp probes are the first
 * three rows, as written. Real SQL on PGlite; each adapter on a fake wire. Made-up people.
 */
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import * as Database from "@db";
import type { JsonObject } from "@core/control-plane/types";
import type { ChannelPort, ConversationRef } from "@core/ports/channel";
import { channelIdentities } from "@db/schema/messaging";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import { subjectHash } from "@shared/identity/subject-hash";
import { applyTreeSchema } from "../../helpers/living-world";

type Wire = "whatsapp" | "telegram" | "imessage";

/** One real adapter on the fake wire, and the conversation it reaches. */
interface Reached {
  readonly port: ChannelPort;
  readonly conversation: ConversationRef;
}

interface Seen {
  wire: Wire;
  answer: () => Promise<Response>;
  /** The adapter's keys, where a row takes one away. */
  env: Readonly<Record<string, string | undefined>> | undefined;
  /** The send is stopped before it begins. */
  stopped: boolean;
  requests: number;
}
const seen = vi.hoisted((): Seen => ({
  wire: "whatsapp",
  answer: () => Promise.reject(new TypeError("unset")),
  env: undefined,
  stopped: false,
  requests: 0,
}));

vi.mock("@compose/production", async () => {
  const { default: controlPlane } = await import("@config/control-plane");
  const whatsapp =
    await import("@adapters/channel/whatsapp-cloud/tests/harness");
  const { createTelegramPort } =
    await import("@adapters/channel/telegram/port");
  const { createLinqPort } =
    await import("@adapters/channel/linq-imessage/port");
  const wire: typeof fetch = () => {
    seen.requests += 1;
    return seen.answer();
  };
  const adapterFor = (): Reached => {
    if (seen.wire === "whatsapp") {
      return {
        port: whatsapp.portOn(wire, { env: seen.env }),
        conversation: whatsapp.threadWith(whatsapp.germanId, {
          lastInboundId: "wamid.L",
        }),
      };
    }
    if (seen.wire === "telegram") {
      return {
        port: createTelegramPort({
          env: seen.env ?? {
            TELEGRAM_BOT_TOKEN: "123456:unclear-test-token",
            TELEGRAM_WEBHOOK_SECRET_TOKEN: "unclear-test-secret",
          },
          fetch: wire,
          now: Date.now,
          routeFor: () => {
            throw new Error("A channel reads no model route.");
          },
        }),
        conversation: { channel: "telegram", conversationId: "4242" },
      };
    }
    return {
      port: createLinqPort({
        env: seen.env ?? {
          LINQ_API_KEY: "test-linq-key",
          LINQ_WEBHOOK_SECRET: "whsec_c2VjcmV0",
        },
        fetch: wire,
        now: Date.now,
        routeFor: () => {
          throw new Error("A channel reads no model route.");
        },
        conversationActivity: () => Promise.resolve(undefined),
      }),
      conversation: {
        channel: "imessage",
        conversationId: "chat-1",
        deliveryHint: "imessage|dm|+12025551234",
      },
    };
  };
  return {
    ledgerKeyring: () => undefined,
    productionComposition: {
      source: {
        effective: async () => ({ plane: controlPlane, signoffs: [] }),
      },
      stackFor: () => ({
        channel: {
          policy: async () => ({
            canSendFreeform: true,
            canInitiate: "yes",
            budget: {},
          }),
          say: (
            _conversation: ConversationRef,
            bubbles: Parameters<ChannelPort["say"]>[1],
            options: Parameters<ChannelPort["say"]>[2],
            ctl: Parameters<ChannelPort["say"]>[3]
          ) => {
            const { port, conversation } = adapterFor();
            const signal = seen.stopped ? AbortSignal.abort() : ctl.signal;
            return port.say(conversation, bubbles, options, {
              ...ctl,
              signal,
            });
          },
        },
      }),
    },
  };
});
vi.mock("@agent/lib/messaging/trace", () => ({
  logFailure: () => undefined,
  auditLater: () => undefined,
  currentTrace: () => undefined,
  traceSpan: () => undefined,
  traceMetric: () => undefined,
  recordTag: () => undefined,
  recordStage: () => undefined,
  withTrace: <T>(
    _trace: { readonly traceId: string } | undefined,
    run: () => T
  ) => run(),
}));

const client = new PGlite();
const database = drizzle(client);
const { sendOwed } = await import("@agent/lib/messaging/delivery");

beforeAll(async () => {
  await applyTreeSchema(client, database);
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
});
afterAll(async () => {
  await client.close();
});
beforeEach(() => {
  seen.requests = 0;
  seen.env = undefined;
  seen.stopped = false;
});

let count = 0;
/** Someone whose line goes out, already told what this is. */
async function aPerson() {
  count += 1;
  const telegramId = String(74_000 + count);
  const { identity } = await provisionChannelIdentity(database, {
    channel: "telegram",
    externalId: telegramId,
    market: "us",
    method: "channel_sender",
    syntheticEmail: `unclear-wire-${String(count)}@channel.invalid`,
  });
  await database
    .update(channelIdentities)
    .set({ disclosedAt: new Date() })
    .where(eq(channelIdentities.externalId, telegramId));
  const conversationId = await ensureConversation(database, {
    channel: "telegram",
    providerConversationId: telegramId,
    userId: identity.userId,
    market: "us",
  });
  return {
    conversationId,
    conversation: { channel: "telegram" as const, conversationId: telegramId },
    market: "us",
    subjectHash: subjectHash("telegram", telegramId),
  };
}

/** A fetch that failed before a byte was written: the connection was refused. */
const refusedConnection = () =>
  Promise.reject(
    new TypeError("fetch failed", {
      cause: Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:443"), {
        code: "ECONNREFUSED",
        syscall: "connect",
      }),
    })
  );
/** A fetch whose socket closed after the request was written. */
const brokeAfterItLeft = () =>
  Promise.reject(
    new TypeError("fetch failed", {
      cause: Object.assign(new Error("other side closed"), {
        code: "UND_ERR_SOCKET",
      }),
    })
  );
const answered = (status: number, body: JsonObject) => () =>
  Promise.resolve(Response.json(body, { status }));
const emptyAnswer = (status: number) => () =>
  Promise.resolve(new Response("", { status }));

async function relayed(): Promise<string> {
  const who = await aPerson();
  return sendOwed({
    ...who,
    key: `proactive:px:wire${String(count)}`,
    body: "↪ Meera: lunch at 1?",
    bubbles: ["↪ Meera: lunch at 1?"],
    saysUnclear: true,
  });
}

describe("cold: a relayed line on the real WhatsApp adapter (LAH1)", () => {
  it.each([
    [
      "Meta's own 400 refusal",
      () =>
        Promise.resolve(
          Response.json(
            { error: { code: 131_026, message: "undeliverable" } },
            { status: 400 }
          )
        ),
      "refused",
    ],
    [
      "Meta's 401 (token expired)",
      () =>
        Promise.resolve(
          Response.json({ error: { code: 190 } }, { status: 401 })
        ),
      "refused",
    ],
    [
      "a request that broke after it left",
      () => Promise.reject(new TypeError("fetch failed")),
      "unclear",
    ],
  ] as const)("%s is %s", async (_how, answer, said) => {
    seen.wire = "whatsapp";
    seen.answer = answer;
    expect(await relayed()).toBe(said);
  });
});

describe("what a relayed line came to, channel by channel (LAH7)", () => {
  it.each([
    // WhatsApp
    [
      "whatsapp",
      "a connection refused before it left",
      "refused",
      refusedConnection,
    ],
    [
      "whatsapp",
      "Meta's 500 with its own code",
      "unclear",
      answered(500, { error: { code: 131_000 } }),
    ],
    ["whatsapp", "a 503 with no body", "unclear", emptyAnswer(503)],
    [
      "whatsapp",
      "a 200 cut off mid-body",
      "unclear",
      () =>
        Promise.resolve(
          new Response('{"messages":[{"id":"wam', { status: 200 })
        ),
    ],
    // Telegram
    ["telegram", "a 502 with no answer", "unclear", emptyAnswer(502)],
    ["telegram", "a socket closed after it left", "unclear", brokeAfterItLeft],
    [
      "telegram",
      "Telegram's own 400 refusal",
      "refused",
      answered(400, {
        ok: false,
        error_code: 400,
        description: "Bad Request: message text is empty",
      }),
    ],
    [
      "telegram",
      "a connection refused before it left",
      "refused",
      refusedConnection,
    ],
    // iMessage, through Linq
    [
      "imessage",
      "Linq's own 400 refusal",
      "refused",
      answered(400, { error: { code: 1001, message: "bad request" } }),
    ],
    ["imessage", "a 500 on every try", "unclear", emptyAnswer(500)],
    ["imessage", "a socket closed after it left", "unclear", brokeAfterItLeft],
    [
      "imessage",
      "a connection refused on every try",
      "refused",
      refusedConnection,
    ],
  ] as const)("%s: %s is %s", async (wire, _how, said, answer) => {
    seen.wire = wire;
    seen.answer = answer;
    expect(await relayed()).toBe(said);
    expect(seen.requests).toBeGreaterThan(0);
  });

  it.each(["whatsapp", "telegram", "imessage"] as const)(
    "%s: a send stopped before it began never left, and is refused",
    async (wire) => {
      seen.wire = wire;
      seen.stopped = true;
      seen.answer = emptyAnswer(500);
      expect(await relayed()).toBe("refused");
      expect(seen.requests).toBe(0);
    }
  );

  it.each([
    ["whatsapp", { WHATSAPP_PHONE_NUMBER_ID: "1" }],
    ["imessage", { LINQ_WEBHOOK_SECRET: "whsec_c2VjcmV0" }],
  ] as const)(
    "%s: a missing key sends nothing, and is refused",
    async (wire, env) => {
      seen.wire = wire;
      seen.env = env;
      seen.answer = emptyAnswer(500);
      expect(await relayed()).toBe("refused");
      expect(seen.requests).toBe(0);
    }
  );
});
