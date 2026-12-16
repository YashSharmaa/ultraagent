/**
 * A turn's reply a process died sending (DL-1; the switches diagnosis, C2; ruling R8). `sendOwed`
 * reserves the row `sending`, calls the provider, then marks it, so a death in between left the row
 * `sending` for good: never retried, read as said, and kept past retention. The sweep now settles it
 * `failed`. The person hears the honest line once, only if nothing later on that turn reached them
 * and it is younger than `stuckReplies.tellWithinMs`; older ones settle silently, and so does any
 * whose person has said stop, or whose stop could not be read. Real SQL on PGlite; made-up people.
 */
import { PGlite } from "@electric-sql/pglite";
import { asc, eq } from "drizzle-orm";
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
import plane from "@config/control-plane";
import { stuckReplies } from "@config/settings";
import { failureText } from "@core/turn/entry";
import { channelIdentities, conversationMessages } from "@db/schema/messaging";
import {
  deferOutboundMessage,
  ensureConversation,
  provisionChannelIdentity,
  reserveOutboundMessage,
  retryFailedOutboundMessage,
} from "@db/services/messaging";
import { subjectHash } from "@shared/identity/subject-hash";
import type { ConversationRef } from "@core/ports/channel";
import type * as Pauses from "@db/services/pauses";
import { applyTreeSchema } from "../../helpers/living-world";

interface Seen {
  readonly said: string[];
  readonly metrics: {
    name: string;
    labels: Readonly<Record<string, string | undefined>>;
  }[];
  pauseReadFails: boolean;
  /** While set, the provider has the send and has not answered yet. */
  providerHolds: Promise<void> | undefined;
}
const seen = vi.hoisted((): Seen => ({
  said: [],
  metrics: [],
  pauseReadFails: false,
  providerHolds: undefined,
}));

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
          say: async (
            _conversation: ConversationRef,
            parts: readonly { readonly text?: string }[]
          ) => {
            await seen.providerHolds;
            for (const part of parts) seen.said.push(part.text ?? "");
            return parts.map(() => ({ mode: "native", id: "sent-1" }));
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
  traceMetric: (
    name: string,
    _value: number,
    labels: Readonly<Record<string, string | undefined>>
  ) => {
    seen.metrics.push({ name, labels });
  },
  recordTag: () => undefined,
  recordStage: () => undefined,
  withTrace: <T>(
    _trace: { readonly traceId: string } | undefined,
    run: () => T
  ) => run(),
}));
vi.mock("@db/services/pauses", async (importOriginal) => {
  const original = await importOriginal<typeof Pauses>();
  return {
    ...original,
    pauseOver: async (...args: Parameters<typeof original.pauseOver>) => {
      if (seen.pauseReadFails) throw new Error("The read failed.");
      return original.pauseOver(...args);
    },
  };
});

const client = new PGlite();
const database = drizzle(client);
const { resendDueMessages, sendOwed } =
  await import("@agent/lib/messaging/delivery");
const { stopFromTurn } = await import("@agent/lib/messaging/onboarding");

// Nobody knows whether a stuck reply landed, so the line says it may not have (G7V2).
const honestLine = failureText(plane, "reply_unsure");
const minute = 60_000;

beforeAll(async () => {
  await applyTreeSchema(client, database);
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
});
afterAll(async () => {
  await client.close();
});
beforeEach(async () => {
  seen.said.length = 0;
  seen.metrics.length = 0;
  seen.pauseReadFails = false;
  seen.providerHolds = undefined;
  // Each case starts from what it plants: an earlier case's rows would be swept again here.
  await database.delete(conversationMessages);
});

let count = 0;

/** Someone on Telegram, already told what this is. */
async function aPerson() {
  count += 1;
  const telegramId = String(71_000 + count);
  const { identity } = await provisionChannelIdentity(database, {
    channel: "telegram",
    externalId: telegramId,
    market: "us",
    method: "channel_sender",
    syntheticEmail: `stuck-${String(count)}@channel.invalid`,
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
  return { userId: identity.userId, telegramId, conversationId };
}

type Person = Awaited<ReturnType<typeof aPerson>>;

/** A row as v0.24.1 leaves it: reserved, then set to the status it ended in, `agoMs` ago. */
async function aRow(
  who: Person,
  input: {
    readonly key: string;
    readonly turnKey?: string | null;
    readonly status?: "sending" | "sent" | "failed" | "suppressed";
    readonly agoMs: number;
    readonly attempt?: boolean;
  }
) {
  const id =
    (await reserveOutboundMessage(database, {
      conversationId: who.conversationId,
      channel: "telegram",
      idempotencyKey: input.key,
      turnKey:
        input.turnKey === null
          ? undefined
          : (input.turnKey ?? turnOf(input.key)),
      body: `words of ${input.key}`,
      attempt: input.attempt ? { tries: 1 } : undefined,
    })) ?? 0n;
  await database
    .update(conversationMessages)
    .set({
      status: input.status ?? "sending",
      createdAt: new Date(Date.now() - input.agoMs),
    })
    .where(eq(conversationMessages.id, id));
  return id;
}

function turnOf(key: string) {
  return key.split(":")[0] ?? key;
}

async function rowOf(id: bigint) {
  const [row] = await database
    .select({ status: conversationMessages.status })
    .from(conversationMessages)
    .where(eq(conversationMessages.id, id));
  return row?.status;
}

async function statusOfKey(key: string) {
  const [row] = await database
    .select({ status: conversationMessages.status })
    .from(conversationMessages)
    .where(eq(conversationMessages.idempotencyKey, key));
  return row?.status;
}

async function createdAtOf(id: bigint) {
  const [row] = await database
    .select({ at: conversationMessages.createdAt })
    .from(conversationMessages)
    .where(eq(conversationMessages.id, id));
  return row?.at.getTime();
}

/** Where a send to them goes, as a turn's reply carries it. */
function addressOf(who: Person) {
  return {
    conversationId: who.conversationId,
    conversation: {
      channel: "telegram" as const,
      conversationId: who.telegramId,
    },
    market: "us",
    subjectHash: subjectHash("telegram", who.telegramId),
  };
}

async function failureRows(turnKey: string) {
  return database
    .select({ status: conversationMessages.status })
    .from(conversationMessages)
    .where(eq(conversationMessages.idempotencyKey, `${turnKey}:failure`));
}

/** In id order, for a count that does not depend on the order rows were settled in. */
function byId(left: bigint, right: bigint) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function byText(left: string | undefined, right: string | undefined) {
  return (left ?? "").localeCompare(right ?? "");
}

function settled() {
  return seen.metrics
    .filter((metric) => metric.name === "send.stuck_settled")
    .map((metric) => metric.labels.outcome);
}

describe("a reply row a crash left sending (DL-1)", () => {
  it("whose turn sent a later reply is settled failed and nobody is told", async () => {
    const who = await aPerson();
    const stuck = await aRow(who, {
      key: "t1:reply:run_4.0",
      agoMs: 10 * minute,
    });
    await aRow(who, {
      key: "t1:reply:run_5.0",
      agoMs: 9 * minute,
      status: "sent",
    });
    await resendDueMessages(Date.now());
    expect(await rowOf(stuck)).toBe("failed");
    expect(seen.said).toEqual([]);
    expect(await failureRows("t1")).toEqual([]);
    expect(settled()).toEqual(["later_reply"]);
  });

  it("with no later reply, inside the cut-off, is settled failed and the person is told once", async () => {
    const who = await aPerson();
    await aRow(who, {
      key: "t2:reply:run_4.0-first",
      agoMs: 10 * minute,
      status: "sent",
    });
    const stuck = await aRow(who, {
      key: "t2:reply:run_4.0",
      agoMs: 10 * minute,
    });
    await resendDueMessages(Date.now());
    await resendDueMessages(Date.now() + minute);
    expect(await rowOf(stuck)).toBe("failed");
    expect(seen.said).toEqual([honestLine]);
    expect(await failureRows("t2")).toEqual([{ status: "sent" }]);
    expect(settled()).toEqual(["told"]);
  });

  it("past the cut-off is settled failed and nobody is told", async () => {
    const who = await aPerson();
    const stuck = await aRow(who, {
      key: "t3:reply:run_4.0",
      agoMs: stuckReplies.tellWithinMs + minute,
    });
    await resendDueMessages(Date.now());
    expect(await rowOf(stuck)).toBe("failed");
    expect(seen.said).toEqual([]);
    expect(settled()).toEqual(["old"]);
  });

  it("inside the lease is left for the send that may still be running", async () => {
    const who = await aPerson();
    const live = await aRow(who, { key: "t4:reply:run_4.0", agoMs: 30_000 });
    await resendDueMessages(Date.now());
    expect(await rowOf(live)).toBe("sending");
    expect(seen.said).toEqual([]);
    expect(settled()).toEqual([]);
  });

  it("two sweeps at once: one takes the row, and the line goes once", async () => {
    const who = await aPerson();
    const stuck = await aRow(who, {
      key: "t5:reply:run_4.0",
      agoMs: 10 * minute,
    });
    await Promise.all([
      resendDueMessages(Date.now()),
      resendDueMessages(Date.now()),
    ]);
    expect(await rowOf(stuck)).toBe("failed");
    expect(seen.said).toEqual([honestLine]);
    expect(await failureRows("t5")).toEqual([{ status: "sent" }]);
    expect(settled()).toEqual(["told"]);
  });

  it("whose person said stop since is settled and nobody is told", async () => {
    const who = await aPerson();
    const stuck = await aRow(who, {
      key: "t6:reply:run_4.0",
      agoMs: 10 * minute,
    });
    await stopFromTurn({
      channel: "telegram",
      subject: subjectHash("telegram", who.telegramId),
      providerConversationId: who.telegramId,
      turnKey: "t6-stop",
      userId: who.userId,
    });
    seen.said.length = 0;
    await resendDueMessages(Date.now());
    expect(await rowOf(stuck)).toBe("failed");
    expect(seen.said).toEqual([]);
    expect(settled()).toEqual(["stopped"]);
  });

  it("whose stop could not be read is settled and nobody is told: a failed read never reads as allowed", async () => {
    const who = await aPerson();
    const stuck = await aRow(who, {
      key: "t7:reply:run_4.0",
      agoMs: 10 * minute,
    });
    seen.pauseReadFails = true;
    await resendDueMessages(Date.now());
    expect(await rowOf(stuck)).toBe("failed");
    expect(seen.said).toEqual([]);
    expect(settled()).toEqual(["unread"]);
  });

  it("a send still with the provider past the lease is left alone, lands, and nobody is told it broke (G7V2)", async () => {
    const who = await aPerson();
    const provider = Promise.withResolvers<undefined>();
    seen.providerHolds = provider.promise.then(() => undefined);
    const sending = sendOwed({
      ...addressOf(who),
      key: "t8:reply:run_4.0",
      turnKey: "t8",
      body: "a slow reply",
      bubbles: ["a slow reply"],
    });
    await vi.waitFor(async () => {
      expect(await statusOfKey("t8:reply:run_4.0")).toBe("sending");
    });
    // Three minutes on, the provider still has it: past the lease, but this process is sending it.
    await resendDueMessages(Date.now() + 3 * minute);
    expect(await statusOfKey("t8:reply:run_4.0")).toBe("sending");
    expect(settled()).toEqual([]);
    provider.resolve(undefined);
    expect(await sending).toBe("landed");
    expect(await statusOfKey("t8:reply:run_4.0")).toBe("sent");
    await resendDueMessages(Date.now() + 4 * minute);
    expect(seen.said).toEqual(["a slow reply"]);
    expect(await failureRows("t8")).toEqual([]);
  });

  it("a failed reply taken again is left alone while its try is with the provider, and keeps its time (G7V2)", async () => {
    const who = await aPerson();
    // A job offer's taken line that failed 7 days ago, replayed now with `retryFailed`.
    const row = await aRow(who, {
      key: "t9:reply:task-1",
      agoMs: 7 * 24 * 60 * minute,
      status: "failed",
    });
    const before = await createdAtOf(row);
    const provider = Promise.withResolvers<undefined>();
    seen.providerHolds = provider.promise.then(() => undefined);
    const sending = sendOwed({
      ...addressOf(who),
      key: "t9:reply:task-1",
      turnKey: "t9",
      body: "words of t9:reply:task-1",
      bubbles: ["the taken line"],
      retryFailed: true,
    });
    await vi.waitFor(async () => {
      expect(await rowOf(row)).toBe("sending");
    });
    // The stored time stays what v0.24.1 kept: retention and the turn's window read it.
    expect(await createdAtOf(row)).toBe(before);
    await resendDueMessages(Date.now());
    expect(await rowOf(row)).toBe("sending");
    expect(settled()).toEqual([]);
    provider.resolve(undefined);
    expect(await sending).toBe("landed");
    expect(await rowOf(row)).toBe("sent");
    expect(seen.said).toEqual(["the taken line"]);
  });

  it("a failed reply taken again whose try died too is settled with nothing said, as an old one is", async () => {
    const who = await aPerson();
    const row = await aRow(who, {
      key: "t10:reply:task-1",
      agoMs: 7 * 24 * 60 * minute,
      status: "failed",
    });
    const before = await createdAtOf(row);
    // Taken again by a process that died before it marked the row.
    expect(
      await retryFailedOutboundMessage(database, {
        conversationId: who.conversationId,
        idempotencyKey: "t10:reply:task-1",
      })
    ).toBe(row);
    expect(await createdAtOf(row)).toBe(before);
    await resendDueMessages(Date.now());
    expect(await rowOf(row)).toBe("failed");
    expect(seen.said).toEqual([]);
    expect(settled()).toEqual(["old"]);
  });

  it("whose chat has had a later reply on another turn is settled and nobody is told (G7V2)", async () => {
    const who = await aPerson();
    const stuck = await aRow(who, {
      key: "t11:reply:run_4.0",
      agoMs: 10 * minute,
    });
    await aRow(who, {
      key: "t12:reply:run_4.0",
      agoMs: 5 * minute,
      status: "sent",
    });
    await resendDueMessages(Date.now());
    expect(await rowOf(stuck)).toBe("failed");
    expect(seen.said).toEqual([]);
    expect(settled()).toEqual(["later_reply"]);
  });

  it("behind a backlog bigger than one sweep, a young row is reached first and told in time (G7V2)", async () => {
    const who = await aPerson();
    const backlog = await aPerson();
    for (let index = 0; index < 30; index += 1) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Planted in order, oldest first.
      await aRow(backlog, {
        key: `old${String(index)}:reply:run_1.0`,
        agoMs: 2 * stuckReplies.tellWithinMs + index * minute,
      });
    }
    const young = await aRow(who, {
      key: "t13:reply:run_4.0",
      agoMs: 10 * minute,
    });
    await resendDueMessages(Date.now());
    expect(await rowOf(young)).toBe("failed");
    expect(seen.said).toEqual([honestLine]);
  });

  it("a row with no turn taken again keeps its time, so a day's proactive count is unchanged", async () => {
    const who = await aPerson();
    const row = await aRow(who, {
      key: "proactive:checkin:p9",
      turnKey: null,
      agoMs: 26 * 60 * minute,
      status: "failed",
    });
    const [before] = await database
      .select({ at: conversationMessages.createdAt })
      .from(conversationMessages)
      .where(eq(conversationMessages.id, row));
    await retryFailedOutboundMessage(database, {
      conversationId: who.conversationId,
      idempotencyKey: "proactive:checkin:p9",
    });
    const [after] = await database
      .select({ at: conversationMessages.createdAt })
      .from(conversationMessages)
      .where(eq(conversationMessages.id, row));
    expect(after?.at.getTime()).toBe(before?.at.getTime());
  });
});

describe("the first sweep on a database v0.24.1 left (ruling R8)", () => {
  it("settles the stuck replies alone, tells one person once, and touches nothing else", async () => {
    const [a, b, c] = [await aPerson(), await aPerson(), await aPerson()];
    const held = await reserveOutboundMessage(database, {
      conversationId: c.conversationId,
      channel: "telegram",
      idempotencyKey: "proactive:reminder:p1",
      body: "a held reminder",
    });
    await deferOutboundMessage(database, held ?? 0n, {
      retryAt: new Date(Date.now() + 60 * minute).toISOString(),
      firstDeferredAt: new Date().toISOString(),
      bubbles: ["a held reminder"],
      landedIds: [],
    });
    const planted = {
      // The three this release settles: young and alone, answered later, and a month old.
      toldYoung: await aRow(a, { key: "ta:reply:run_4.0", agoMs: 20 * minute }),
      answered: await aRow(b, { key: "tb:reply:run_4.0", agoMs: 40 * minute }),
      answeredBy: await aRow(b, {
        key: "tb:reply:run_5.0",
        agoMs: 39 * minute,
        status: "sent",
      }),
      monthOld: await aRow(c, {
        key: "tc:reply:run_2.0",
        agoMs: 30 * 24 * 60 * minute,
      }),
      // Every other state and kind, each as an older release wrote it, NULLs included.
      inLease: await aRow(a, { key: "td:reply:run_1.0", agoMs: 20_000 }),
      sentOld: await aRow(a, {
        key: "te:reply:run_1.0",
        agoMs: 90 * 24 * 60 * minute,
        status: "sent",
      }),
      failedOld: await aRow(b, {
        key: "tf:reply:run_1.0",
        agoMs: 3 * 24 * 60 * minute,
        status: "failed",
      }),
      suppressed: await aRow(b, {
        key: "tg:stale:run_1.0",
        agoMs: 10 * minute,
        status: "suppressed",
      }),
      statusLine: await aRow(c, { key: "th:status", agoMs: 10 * minute }),
      voice: await aRow(c, { key: "ti:voice", agoMs: 10 * minute }),
      ask: await aRow(c, { key: "tj:ask:interaction-1", agoMs: 10 * minute }),
      jobResult: await aRow(a, {
        key: "tk:reply:task-1",
        agoMs: 10 * minute,
        attempt: true,
      }),
      noTurn: await aRow(a, {
        key: "tl:reply:run_1.0",
        turnKey: null,
        agoMs: 10 * minute,
      }),
      proactive: await aRow(b, {
        key: "proactive:checkin:p2",
        turnKey: null,
        agoMs: 10 * minute,
      }),
      disclosure: await aRow(c, {
        key: "disclosure",
        turnKey: null,
        agoMs: 10 * minute,
      }),
      held: held ?? 0n,
    };
    const before = await database
      .select({
        id: conversationMessages.id,
        status: conversationMessages.status,
      })
      .from(conversationMessages)
      .orderBy(asc(conversationMessages.id));

    await resendDueMessages(Date.now());

    const after = await database
      .select({
        id: conversationMessages.id,
        status: conversationMessages.status,
        key: conversationMessages.idempotencyKey,
      })
      .from(conversationMessages)
      .orderBy(asc(conversationMessages.id));
    const changed = before.filter(
      (row) => after.find((each) => each.id === row.id)?.status !== row.status
    );
    // The count of what the first run does, which the hand-over quotes.
    expect(changed.map((row) => row.id).toSorted(byId)).toEqual(
      [planted.toldYoung, planted.answered, planted.monthOld].toSorted(byId)
    );
    expect(
      changed.map((row) => after.find((each) => each.id === row.id)?.status)
    ).toEqual(["failed", "failed", "failed"]);
    const added = after.filter(
      (row) => !before.some((each) => each.id === row.id)
    );
    expect(added).toEqual([
      expect.objectContaining({ key: "ta:failure", status: "sent" }),
    ]);
    expect(seen.said).toEqual([honestLine]);
    expect(settled().toSorted(byText)).toEqual(["later_reply", "old", "told"]);
    expect(after).toHaveLength(before.length + 1);
  });
});
