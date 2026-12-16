/**
 * A paused or stopped person's investor desk does nothing for them (finding 42; decision A2B5):
 * the portfolio chase reads no mail and says nothing, a deal flow run is not taken up again, and
 * ending their work stops a run still reading. Real SQL on PGlite; made-up people and companies.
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
import { dealFlowRuns } from "@db/schema/investors";
import {
  chasesToWatch,
  createChase,
  createDealFlowRun,
} from "@db/services/investors";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import { pauseAccount } from "@db/services/pauses";
import type * as Mail from "@agent/lib/investors/mail";
import type * as Delivery from "@agent/lib/messaging/delivery";
import { applyTreeSchema } from "../../helpers/living-world";

interface Seen {
  /** Every mail search a chase made, by whose account. */
  readonly searched: string[];
  readonly said: string[];
}
const seen = vi.hoisted((): Seen => ({ searched: [], said: [] }));

vi.mock("@compose/production", async () => {
  const { default: plane } = await import("@config/control-plane");
  return {
    ledgerKeyring: () => undefined,
    productionComposition: {
      source: { effective: async () => ({ plane, signoffs: [] }) },
      stackFor: () => ({
        channel: {
          policy: async () => ({
            canSendFreeform: true,
            canInitiate: "yes",
            budget: {},
          }),
        },
      }),
    },
  };
});
vi.mock("@agent/lib/investors/mail", async (importOriginal) => ({
  ...(await importOriginal<typeof Mail>()),
  offTurn: async (input: { readonly userId: string }) => {
    seen.searched.push(input.userId);
    return [];
  },
}));
vi.mock("@agent/lib/messaging/delivery", async (importOriginal) => ({
  ...(await importOriginal<typeof Delivery>()),
  sendOwed: async (input: { readonly key: string }) => {
    seen.said.push(input.key);
    return "landed";
  },
}));
vi.mock("@agent/lib/messaging/trace", () => ({
  logFailure: () => undefined,
  auditLater: () => undefined,
  currentTrace: () => undefined,
  traceSpan: () => undefined,
  traceMetric: () => undefined,
  recordTag: () => undefined,
  withTrace: <T>(_trace: { readonly traceId: string }, run: () => T) => run(),
}));

const client = new PGlite();
const database = drizzle(client);
const { watchChases } = await import("@agent/lib/investors/portfolio");
const { endWorkOf } = await import("@agent/lib/orchestration/ending");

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
  seen.searched.length = 0;
  seen.said.length = 0;
});

let count = 0;
const hour = 60 * 60 * 1000;

async function investor() {
  count += 1;
  const externalId = String(95_000 + count);
  const { identity } = await provisionChannelIdentity(database, {
    channel: "telegram",
    externalId,
    market: "us",
    method: "channel_sender",
    syntheticEmail: `investor-${String(count)}@channel.invalid`,
  });
  const conversationId = await ensureConversation(database, {
    channel: "telegram",
    providerConversationId: externalId,
    userId: identity.userId,
    market: "us",
  });
  return { userId: identity.userId, externalId, conversationId };
}

type Investor = Awaited<ReturnType<typeof investor>>;

/** A chase for one company's update, last looked at an hour ago. */
async function aChase(who: Investor) {
  return createChase({
    userId: who.userId,
    conversationId: who.conversationId,
    market: "us",
    subjectHash: `subject-${who.externalId}`,
    provider: "google",
    month: "October",
    since: Date.now() - 30 * 24 * hour,
    rows: [
      {
        company: { name: "Acme Robotics", domain: "acme.example" },
        update: undefined,
      },
    ],
    now: Date.now() - hour,
  });
}

/** Whether a chase of theirs is still one the minute sweep would look at. */
async function watched(who: Investor) {
  return (await chasesToWatch(Date.now(), 1000)).some(
    ({ userId }) => userId === who.userId
  );
}

describe("the investor desk for someone paused or stopped (finding 42)", () => {
  it("a chase reads their mail when nothing has stopped them", async () => {
    const who = await investor();
    await aChase(who);
    await watchChases();
    expect(seen.searched).toContain(who.userId);
  });

  it("a paused person's chase reads no mail and sends nothing", async () => {
    const who = await investor();
    await aChase(who);
    await pauseAccount(database, {
      userId: who.userId,
      channel: "telegram",
      subject: `subject-${who.externalId}`,
    });
    await watchChases();
    expect(seen.searched).not.toContain(who.userId);
    expect(seen.said).toEqual([]);
  });

  it("ending their work stops a deal flow run still reading", async () => {
    const who = await investor();
    const run = await createDealFlowRun({
      userId: who.userId,
      conversationId: who.conversationId,
      market: "us",
      subjectHash: `subject-${who.externalId}`,
      provider: "google",
      since: Date.now() - 7 * 24 * hour,
      decks: [
        {
          messageId: "m-1",
          threadId: "t-1",
          attachmentId: "a-1",
          fileName: "acme-seed.pdf",
          sender: "Founder",
          senderAddress: undefined,
          subject: "Acme seed deck",
          receivedAt: Date.now() - hour,
          docsendUrl: undefined,
        },
      ],
      now: Date.now(),
    });
    expect(run.status).toBe("reading");
    await endWorkOf({ userIds: [who.userId], reason: "stopped" });
    const [row] = await database
      .select({ status: dealFlowRuns.status })
      .from(dealFlowRuns)
      .where(eq(dealFlowRuns.id, run.id));
    expect(row?.status).toBe("stopped");
  });

  it("a stop of everything ends their open chases, by account or by chat", async () => {
    const byAccount = await investor();
    await aChase(byAccount);
    const byChat = await investor();
    await aChase(byChat);
    expect(await watched(byAccount)).toBe(true);
    expect(await watched(byChat)).toBe(true);
    await endWorkOf({ userIds: [byAccount.userId], reason: "age" });
    // A stop said at the door names their chat alone.
    await endWorkOf({
      conversationId: byChat.conversationId,
      reason: "stopped",
    });
    expect(await watched(byAccount)).toBe(false);
    expect(await watched(byChat)).toBe(false);
  });

  it("a crisis pause holds a chase and does not end it, since the pause ends", async () => {
    const who = await investor();
    await aChase(who);
    await endWorkOf({ userIds: [who.userId], reason: "crisis" });
    expect(await watched(who)).toBe(true);
  });
});

describe("what a paused person sends by any way in (finding 49)", () => {
  it("is held at the turn's own door, and a reaction answers nothing for them", async () => {
    const { readFile } = await import("node:fs/promises");
    const inbound = await readFile("agent/lib/messaging/inbound.ts", "utf8");
    const accept = inbound.slice(
      inbound.indexOf("export async function acceptInboundMessage("),
      inbound.indexOf(
        "\n}\n",
        inbound.indexOf("export async function acceptInboundMessage(")
      )
    );
    const gate = accept.indexOf(
      "if (await pausedSender(channel, message.senderId))"
    );
    expect(gate, "a paused sender's message runs a turn").toBeGreaterThan(0);
    expect(gate).toBeLessThan(accept.indexOf("countInbound("));
    const events = await readFile("agent/lib/messaging/events.ts", "utf8");
    const start = events.indexOf('case "reaction.in":');
    const reaction = events.slice(start, events.indexOf("case ", start + 20));
    expect(
      reaction,
      "a paused person's thumbs-up still answers an approval"
    ).toContain("pausedSender(channel, event.senderId)");
  });
});
