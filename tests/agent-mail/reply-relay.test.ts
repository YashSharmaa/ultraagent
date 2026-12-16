/**
 * A third party's reply to mail the agent sent (C3F20, rulings R2 and R5), with real wiring: the
 * real mail route, gate and control plane, the real Resend adapter to a fake Resend in its own wire
 * format, the real Telegram adapter to a fake Bot API, the real proactive path and real SQL. The
 * reply reaches the chat once with its own words, whole, at once or when quiet hours or the day's
 * cap let it go; the assistant's mail store keeps who, the subject and when, and the words only
 * until the line is told, never past 2 days. No real mail is read or sent.
 */
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { eq, like } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import type * as EveChannels from "eve/channels";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import type { Composition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import { readEverySignoff } from "@tests/helpers/compliance";
import type { JsonObject, JsonValue } from "@core/control-plane/types";
import { readsAsPromotion } from "@core/proactive/words";
import { readsAsHealthFact } from "@core/safety/health";
import { consentOptionId } from "@core/turn/onboarding";
import { user } from "@db/schema/auth";
import {
  channelDeclines,
  channelDoorEvents,
  channelIdentities,
  channelOnboarding,
  conversationMessages,
  conversations,
  conversationTurns,
} from "@db/schema/messaging";
import {
  agentMailAddresses,
  agentMailSenders,
  agentMailSent,
  filedItems,
} from "@db/schema/agent-mail";
import { monitors } from "@db/schema/monitors";
import { fieldKeysOf } from "@db/sealing/cipher";
import { sealedJsonText } from "@db/sealing/columns";
import { recordSent } from "@db/services/agent-mail";
import {
  fakeCdnHost,
  fakeResend,
  ourAuthserv,
  ourDomain,
  receivedEvent,
  signedWebhook,
  webhookSecret,
} from "@adapters/agent-mail/resend/tests/fake-resend";
import type { FakeMail } from "@adapters/agent-mail/resend/tests/fake-resend";
import { workspaceMemberships, workspaces } from "@db/schema/workspaces";
import { readConversationActivity } from "@db/services/messaging";
import { startFakeOpenai } from "@tests/helpers/fake-openai";
import type { FakeOpenai, FakeReply } from "@tests/helpers/fake-openai";
import {
  contactUpdate,
  startFakeTelegram,
  tapUpdate,
  textOf,
  textUpdate,
} from "@tests/helpers/fake-telegram";
import type { FakeTelegram } from "@tests/helpers/fake-telegram";

vi.setConfig({ testTimeout: 20_000 });

const pglite = new PGlite();
const testDb = drizzle(pglite);
const token = "987654:reply-relay-token-never-to-appear";
const secret = "reply-relay-secret";
const secretHeader = "x-telegram-bot-api-secret-token";
const person = 4343;
const usNumber = "+12025550124";
const blobDir = mkdtempSync(join(tmpdir(), "reply-relay-blob-"));
const startedAt = Date.now();
const baseNow = Date.parse("2026-11-10T12:00:00Z");
const dayMs = 24 * 60 * 60 * 1000;
let skewMs = 0;

interface HoistedWiring {
  composition?: Composition;
  database?: typeof testDb;
}

const state = vi.hoisted((): HoistedWiring => ({}));

vi.mock("eve/channels", async (importOriginal) => ({
  ...(await importOriginal<typeof EveChannels>()),
  defineChannel: <T>(definition: T) => definition,
}));
vi.mock("@db", async () => ({
  ...(await import("@db/schema")),
  get db() {
    return state.database;
  },
}));
vi.mock("@compose/production", () => ({
  get productionComposition() {
    return state.composition;
  },
}));

const { createMessagingChannel } = await import("@agent/lib/messaging/channel");
const { default: mailChannel } = await import("@agent/channels/agent-mail");
const { recipientHashOf, retryFiledNotices } =
  await import("@agent/lib/agent-mail/inbound");

interface Route {
  readonly path: string;
  handler(
    request: Request,
    args: ReturnType<typeof routeArgs>
  ): Promise<Response>;
}

// SAFETY: `defineChannel` is mocked above to return its definition unchanged, and its routes are
// what a channel hands to the framework.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-chained-type-assertions -- The channel value is opaque by design.
const mailRoutes = mailChannel as unknown as {
  readonly routes: readonly Route[];
};
// SAFETY: as above: a channel's definition, unchanged by the mocked `defineChannel`.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-chained-type-assertions -- As above.
const channel = createMessagingChannel({
  channel: "telegram",
  path: "/webhooks/telegram",
}) as unknown as { readonly routes: readonly Route[] };

const inbox: FakeMail[] = [];
const resend = fakeResend(inbox);

const usMarket = controlPlane.markets.us;
if (!usMarket) throw new Error("No US market.");
const mailOn = {
  ...controlPlane,
  markets: {
    ...controlPlane.markets,
    us: {
      ...usMarket,
      features: { ...usMarket.features, agentEmail: true },
      dataPolicy: { ...usMarket.dataPolicy, requireNoTraining: false },
    },
  },
};

const pending: Promise<void>[] = [];

function routeArgs() {
  return {
    from: () => ({
      send: () => Promise.resolve(),
      end: () => Promise.resolve(),
      compact: () => Promise.resolve(),
      respond: (_answers: JsonValue) => Promise.resolve(),
    }),
    resolveSession: () =>
      Promise.resolve({
        // oxlint-disable-next-line require-yield -- A session with nothing open in it.
        async *stream() {
          await Promise.resolve();
        },
      }),
    waitUntil: (task: Promise<void>) => {
      pending.push(task);
    },
    params: {},
    requestIp: null,
  };
}

let bot: FakeTelegram;
let ai: FakeOpenai;
let liveComposition = 0;

function buildComposition(file: typeof mailOn = mailOn): Composition {
  liveComposition += 1;
  const thisComposition = liveComposition;
  return createComposition({
    file,
    registry: adapterRegistry,
    production: false,
    readSignoffs: readEverySignoff,
    now: () => baseNow + (Date.now() - startedAt) + skewMs,
    conversationActivity: (conversation) =>
      readConversationActivity(testDb, {
        channel: conversation.channel,
        providerConversationId: conversation.conversationId,
        now: Date.now(),
      }),
    readEnv: (name) => {
      switch (name) {
        case "CONTROL_PLANE_OVERRIDES":
          return JSON.stringify({ "markets.us.status": "internal" });
        case "OPENAI_API_KEY":
          return "test-key";
        case "RESEND_API_KEY":
          return "re_test_key";
        case "RESEND_WEBHOOK_SECRET":
          return webhookSecret;
        case "AGENT_MAIL_DOMAIN":
          return ourDomain;
        case "AGENT_MAIL_AUTHSERV_ID":
          return ourAuthserv;
        case "TELEGRAM_BOT_TOKEN":
          return token;
        case "TELEGRAM_WEBHOOK_SECRET_TOKEN":
          return secret;
        case "INTERNAL_SUBJECTS":
          return `telegram:${String(person)}`;
        case "BLOB_LOCAL_DIR":
          return blobDir;
        default:
          return undefined;
      }
    },
    fetch: (input, init) => {
      if (thisComposition !== liveComposition) {
        return Promise.reject(new TypeError("That process has gone away."));
      }
      const url = new URL(input instanceof Request ? input.url : input);
      if (url.host === "api.resend.com" || url.host === fakeCdnHost) {
        return resend.fetch(input, init);
      }
      return url.host === "api.telegram.org"
        ? bot.fetch(input, init)
        : ai.fetch(input, init);
    },
  });
}

async function settled() {
  await Promise.all(pending.splice(0));
}

async function deliver(update: JsonObject) {
  skewMs += 5000;
  const route = channel.routes[0];
  if (!route) throw new Error("The channel has no webhook route.");
  const response = await route.handler(
    new Request("http://127.0.0.1/webhooks/telegram", {
      method: "POST",
      headers: { [secretHeader]: secret },
      body: JSON.stringify(update),
    }),
    routeArgs()
  );
  await settled();
  return response;
}

function spoken() {
  return bot.callsTo("sendMessage").map(textOf);
}

const chatTriage: FakeReply = {
  kind: "json",
  body: {
    answers: [
      { type: "choice", name: "route", choice: "chat", confidence: 1 },
      { type: "choice", name: "reaction", choice: "none", confidence: 1 },
    ],
  },
};

/** A zone where the local hour is `hour` right now. */
function zoneAt(hour: number) {
  const ahead = (hour - new Date().getUTCHours() + 24) % 24;
  const offset = ahead > 14 ? ahead - 24 : ahead;
  // The Etc zones count the other way round: Etc/GMT-3 is three hours ahead of UTC.
  return offset === 0
    ? "Etc/GMT"
    : `Etc/GMT${offset > 0 ? "-" : "+"}${String(Math.abs(offset))}`;
}

async function setZone(zone: string) {
  await testDb
    .update(channelIdentities)
    .set({ timezone: zone, timezoneSource: "stated" });
}

const tag = "k7m2p9qa";
const replyTo = `ana.abcdefghjk+${tag}@${ourDomain}`;

/** Through the whole way in, then an address of ours and one mail it sent to Ana. */
async function personWhoWroteToAna(zone: string) {
  await deliver(textUpdate("/start", { fromId: person, chatId: person }));
  await deliver(
    tapUpdate(`c:${consentOptionId}`, { fromId: person, chatId: person })
  );
  await deliver(
    contactUpdate(usNumber, { fromId: person, chatId: person, userId: person })
  );
  const [identity] = await testDb.select().from(channelIdentities);
  if (!identity) throw new Error("Nobody was admitted.");
  await setZone(zone);
  // An address made before, with AM1's random tail, which keeps receiving (AMH6).
  await testDb.insert(agentMailAddresses).values({
    userId: identity.userId,
    market: "us",
    localPart: "ana.abcdefghjk",
  });
  await recordSent(testDb, {
    userId: identity.userId,
    tag,
    recipients: [recipientHashOf("ana@host.example")],
    subject: "Arriving late",
    expiresAt: new Date(Date.now() + dayMs),
  });
  bot.calls.length = 0;
  return identity;
}

async function replyArrives(id: string, words: string) {
  inbox.push({
    id,
    from: "Ana Host <ana@host.example>",
    to: [replyTo],
    subject: "Re: Arriving late",
    authentication: { spf: "pass", dkim: "pass", dmarc: "pass" },
    text: [
      words,
      "",
      `On Mon, 9 Nov 2026 at 10:00, Yash's assistant <${replyTo}> wrote:`,
      "> We'll be arriving after 9.",
    ].join("\n"),
  });
  const at = baseNow + (Date.now() - startedAt) + skewMs;
  const webhook = signedWebhook(receivedEvent(id, [replyTo], []), { at });
  const route = mailRoutes.routes[0];
  if (!route) throw new Error("No mail route.");
  const response = await route.handler(
    new Request(webhook.url, {
      method: "POST",
      headers: webhook.headers,
      body: webhook.body,
    }),
    routeArgs()
  );
  await settled();
  expect(response.status).toBe(200);
  const [filed] = await testDb.select().from(filedItems);
  if (!filed) throw new Error("The reply was not filed.");
  return filed;
}

async function filedNow() {
  const [filed] = await testDb.select().from(filedItems);
  if (!filed) throw new Error("The filed reply is gone.");
  return filed;
}

async function relayRows() {
  return testDb
    .select()
    .from(conversationMessages)
    .where(
      like(conversationMessages.idempotencyKey, "proactive:agent-mail:reply:%")
    );
}

const lineOf = (words: string) =>
  `Ana Host replied to "Arriving late":\n\n${words}`;

beforeAll(async () => {
  await migrate(testDb, { migrationsFolder: "db/migrations" });
  state.database = testDb;
  bot = await startFakeTelegram(token);
  ai = await startFakeOpenai();
});

beforeEach(async () => {
  await testDb.delete(monitors);
  await testDb.delete(agentMailSent);
  await testDb.delete(filedItems);
  await testDb.delete(agentMailSenders);
  await testDb.delete(agentMailAddresses);
  inbox.length = 0;
  await testDb.delete(conversationTurns);
  await testDb.delete(conversationMessages);
  await testDb.delete(conversations);
  await testDb.delete(channelIdentities);
  await testDb.delete(channelDeclines);
  await testDb.delete(channelOnboarding);
  await testDb.delete(channelDoorEvents);
  await testDb.delete(workspaceMemberships);
  await testDb.delete(workspaces);
  await testDb.delete(user);
  bot.reset();
  ai.requests.length = 0;
  ai.script(chatTriage);
  state.composition = buildComposition();
});

afterAll(async () => {
  await bot.close();
  await ai.close();
  await pglite.close();
  rmSync(blobDir, { recursive: true, force: true });
});

describe("a reply to mail the agent sent", () => {
  it("reaches the chat once with what they wrote, and the store then keeps no words", async () => {
    await personWhoWroteToAna(zoneAt(14));
    const words = "Sure, 10pm is fine. The lockbox code is 4821.";
    const filed = await replyArrives("em_reply_now", words);
    // One line, with their words, and no offer to read them later.
    expect(spoken()).toEqual([lineOf(words)]);
    expect(spoken().join("\n")).not.toContain("Want the gist?");
    const rows = await relayRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.idempotencyKey).toBe(
      `proactive:agent-mail:reply:${filed.id}`
    );
    expect(rows[0]?.body).toContain(words);
    const after = await filedNow();
    expect(after.notifiedAt).not.toBeNull();
    expect(after.facts).toEqual({
      title: "Reply from Ana Host",
      sender: "Ana Host",
      subject: "Arriving late",
    });
    // Told once: the sweep finds nothing more to say.
    bot.calls.length = 0;
    await retryFiledNotices();
    await settled();
    expect(spoken()).toEqual([]);
  });

  it("waits out quiet hours with its words kept, then says them once and keeps them no longer", async () => {
    await personWhoWroteToAna(zoneAt(3));
    const words = "Of course, see you after 9. Ring the bell at the side gate.";
    await replyArrives("em_reply_night", words);
    // A held line writes no row: the words wait in the filing, and nowhere else.
    expect(spoken()).toEqual([]);
    expect(await relayRows()).toEqual([]);
    const held = await filedNow();
    expect(held.notifiedAt).toBeNull();
    expect(held.facts).toMatchObject({ words });
    // Quiet hours over: the sweep says it, words and all, and the store lets them go.
    await setZone(zoneAt(14));
    await retryFiledNotices();
    await settled();
    expect(spoken()).toEqual([lineOf(words)]);
    const told = await filedNow();
    expect(told.notifiedAt).not.toBeNull();
    expect(told.facts).not.toHaveProperty("words");
  });

  it("drops a filing whose facts no key we hold opens, and still says the one beside it (DAR13)", async () => {
    const identity = await personWhoWroteToAna(zoneAt(3));
    const words = "See you after 9.";
    await replyArrives("em_reply_beside", words);
    // Another filing of theirs, its facts as a key this deployment no longer has sealed them.
    await pglite.query(
      `INSERT INTO filed_items (user_id, kind, source_id, facts, received_at, expires_at)
       VALUES ($1, 'reply', 'em_reply_lost', $2::jsonb, now(), now() + interval '1 day')`,
      [
        identity.userId,
        sealedJsonText(
          fieldKeysOf(randomBytes(32).toString("base64"), undefined),
          "filed_items.facts",
          JSON.stringify({ sender: "Ana Host", words: "words nobody can open" })
        ),
      ]
    );
    await setZone(zoneAt(14));
    await retryFiledNotices();
    await settled();
    expect(spoken()).toEqual([lineOf(words)]);
    const left = await testDb
      .select({ sourceId: filedItems.sourceId })
      .from(filedItems);
    expect(left.map((row) => row.sourceId)).toEqual(["em_reply_beside"]);
  });

  it("waits out the day's cap with its words kept, then says them once the day has room", async () => {
    const identity = await personWhoWroteToAna(zoneAt(14));
    const [chat] = await testDb
      .select()
      .from(conversations)
      .where(eq(conversations.userId, identity.userId));
    if (!chat) throw new Error("No chat.");
    // The day's cap already spent on other lines of ours.
    const cap = mailOn.markets.us.proactive.dailyCap;
    for (let index = 0; index < cap; index += 1) {
      /* oxlint-disable-next-line eslint/no-await-in-loop -- Rows in order. */
      await testDb.insert(conversationMessages).values({
        conversationId: chat.id,
        channel: "telegram",
        direction: "out",
        body: "An earlier report.",
        idempotencyKey: `proactive:report:earlier-${String(index)}`,
        status: "sent",
      });
    }
    const words = "Yes, the room will be ready at 3.";
    await replyArrives("em_reply_capped", words);
    expect(spoken()).toEqual([]);
    expect(await relayRows()).toEqual([]);
    const held = await filedNow();
    expect(held.notifiedAt).toBeNull();
    expect(held.facts).toMatchObject({ words });
    // The next day: yesterday's lines no longer count.
    await testDb
      .update(conversationMessages)
      .set({ createdAt: new Date(Date.now() - 1.5 * dayMs) })
      .where(like(conversationMessages.idempotencyKey, "proactive:report:%"));
    await retryFiledNotices();
    await settled();
    expect(spoken()).toEqual([lineOf(words)]);
    expect((await filedNow()).facts).not.toHaveProperty("words");
  });

  it("passes a shop's offer code on whole: the words are theirs, not an advert of ours", async () => {
    await personWhoWroteToAna(zoneAt(14));
    const words =
      "Your table is held. Use code SAVE10 at the desk for 10% off.";
    expect(readsAsPromotion(words, "report")).toBe(true);
    await replyArrives("em_reply_code", words);
    expect(spoken()).toEqual([lineOf(words)]);
    expect((await filedNow()).facts).not.toHaveProperty("words");
  });

  it("passes a clinic's words on whole, never swapped for a line about health", async () => {
    await personWhoWroteToAna(zoneAt(14));
    const words =
      "Your blood test results are back, and the doctor says all is well.";
    expect(readsAsHealthFact(words)).toBe(true);
    await replyArrives("em_reply_clinic", words);
    expect(spoken()).toEqual([lineOf(words)]);
  });

  it("still takes card details out", async () => {
    await personWhoWroteToAna(zoneAt(14));
    await replyArrives(
      "em_reply_card",
      "Pay on arrival, or use the card 4242 4242 4242 4242 if you like."
    );
    expect(spoken().join("\n")).not.toContain("4242 4242 4242 4242");
  });

  // C3V4 (cold verifier c2's F20 hole): a filing's words are scrubbed of card details at filing, so
  // this writes a told-not-yet reply straight into the store and holds the scrub at the relay point.
  it("takes card details out at the relay point too, whatever the store holds", async () => {
    await personWhoWroteToAna(zoneAt(3));
    await replyArrives("em_reply_card_store", "Fine by me.");
    const filed = await filedNow();
    await testDb
      .update(filedItems)
      .set({
        facts: {
          title: "Reply from Ana Host",
          sender: "Ana Host",
          subject: "Arriving late",
          words: "Pay with 4242 4242 4242 4242 if you like.",
        },
      })
      .where(eq(filedItems.id, filed.id));
    await setZone(zoneAt(14));
    await retryFiledNotices();
    await settled();
    expect(spoken()).toHaveLength(1);
    expect(spoken().join("\n")).not.toContain("4242 4242 4242 4242");
  });

  // C3V5 (cold verifier c4): an override of the reply line kept from before the deploy says
  // "Want the gist?" and has no place for the words. The words would then be stripped unsaid, so
  // they go after the line instead.
  it("still says their words where a kept override of the line has no place for them", async () => {
    state.composition = buildComposition({
      ...mailOn,
      copy: {
        ...mailOn.copy,
        agentMail: {
          ...mailOn.copy.agentMail,
          replied: '{{who}} replied to "{{subject}}". Want the gist?',
        },
      },
    });
    try {
      await personWhoWroteToAna(zoneAt(14));
      const words = "Sure, 10pm is fine.";
      await replyArrives("em_reply_override", words);
      expect(spoken()).toHaveLength(1);
      expect(spoken()[0]).toContain(words);
      expect((await filedNow()).facts).not.toHaveProperty("words");
    } finally {
      state.composition = buildComposition();
    }
  });

  it("says nothing of a reply untold past 2 days, and its words are gone", async () => {
    await personWhoWroteToAna(zoneAt(3));
    const words = "Fine by me.";
    await replyArrives("em_reply_stale", words);
    expect((await filedNow()).facts).toMatchObject({ words });
    await testDb
      .update(filedItems)
      .set({ createdAt: new Date(Date.now() - 2 * dayMs - 60_000) });
    await setZone(zoneAt(14));
    await retryFiledNotices();
    await settled();
    expect(spoken()).toEqual([]);
    expect(await relayRows()).toEqual([]);
    const stale = await filedNow();
    expect(stale.facts).not.toHaveProperty("words");
    expect(stale.facts).toMatchObject({
      sender: "Ana Host",
      subject: "Arriving late",
    });
  });
});
