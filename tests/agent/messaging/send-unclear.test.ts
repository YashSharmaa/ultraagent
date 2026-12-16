/**
 * A send whose landing nobody knows, said as such where its sender asks (LAH1; an outside review,
 * 2026-12-08, part C finding 1): a person's relayed line that threw after it left read as refused,
 * so its sender heard "I couldn't get that to Dhruv just now." and could send it again, though it
 * may have arrived (and, on WhatsApp, been charged). With `saysUnclear`, `sendOwed` gives `unclear`
 * for a channel's failure whose landing is unknown or that landed in part, and `refused` where the
 * channel proved nothing went or no channel classed the throw (LAH7); a sender that does not ask
 * keeps `refused`, as before. Real SQL on PGlite,
 * the real `sendOwed`; the channel is a fake that throws as a channel adapter does. Made-up people.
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
import { ChannelSendError } from "@core/ports/channel";
import type { ConversationRef } from "@core/ports/channel";
import { channelIdentities, conversationMessages } from "@db/schema/messaging";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import { subjectHash } from "@shared/identity/subject-hash";
import { applyTreeSchema } from "../../helpers/living-world";

interface Seen {
  /** What the channel throws on a send. */
  failure: unknown;
  calls: number;
}
const seen = vi.hoisted((): Seen => ({ failure: undefined, calls: 0 }));

vi.mock("@compose/production", async () => {
  const { default: controlPlane } = await import("@config/control-plane");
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
          say: async (_conversation: ConversationRef) => {
            seen.calls += 1;
            throw seen.failure;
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
  seen.calls = 0;
});

let count = 0;

/** Someone on Telegram, already told what this is, and where a line to them goes. */
async function aPerson() {
  count += 1;
  const telegramId = String(72_000 + count);
  const { identity } = await provisionChannelIdentity(database, {
    channel: "telegram",
    externalId: telegramId,
    market: "us",
    method: "channel_sender",
    syntheticEmail: `unclear-${String(count)}@channel.invalid`,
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

const lost = (landing: "unknown" | "not_sent") =>
  new ChannelSendError("telegram.unreachable", "No answer.", {
    failure: "unreachable",
    landing,
    resendable: landing === "not_sent",
    retryable: true,
    landed: [],
  });

async function statusOf(key: string) {
  const [row] = await database
    .select({ status: conversationMessages.status })
    .from(conversationMessages)
    .where(eq(conversationMessages.idempotencyKey, key));
  return row?.status;
}

describe("a person's line whose send may have reached them (LAH1)", () => {
  it.each([
    ["a send that left and was not answered", "unclear", lost("unknown")],
    // LAH7: only the channel's own word that it left is `unclear`; a throw no adapter classed is
    // ours, before anything left (the cold check of LAH1).
    ["a throw no channel classed", "refused", new Error("socket hang up")],
    ["a send the channel proved never went", "refused", lost("not_sent")],
    [
      "a send that broke off after a part of it landed",
      "unclear",
      new ChannelSendError("telegram.bad_request", "Refused.", {
        failure: "bad_request",
        landing: "not_sent",
        resendable: true,
        retryable: false,
        landed: [{ mode: "native", id: "9" }],
      }),
    ],
  ] as const)("%s is %s where its sender asks", async (_how, said, failure) => {
    const who = await aPerson();
    seen.failure = failure;
    const key = `proactive:px:${String(count)}`;
    const result = await sendOwed({
      ...who,
      key,
      body: "↪ Meera: lunch at 1?",
      bubbles: ["↪ Meera: lunch at 1?"],
      saysUnclear: true,
    });
    expect(result).toBe(said);
    expect(seen.calls).toBe(1);
    expect(await statusOf(key)).toBe("failed");
  });

  it("a sender that does not ask keeps 'refused', as before", async () => {
    const who = await aPerson();
    seen.failure = lost("unknown");
    expect(
      await sendOwed({
        ...who,
        key: `proactive:report:${String(count)}`,
        body: "Your report is ready.",
        bubbles: ["Your report is ready."],
      })
    ).toBe("refused");
  });
});
