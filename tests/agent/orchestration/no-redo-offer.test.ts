/**
 * After a press nothing confirmed went through, nothing offers to do the job again (VC1, NL2,
 * decisions TF2 and TF12): not in the words, not as [Yes] [No] under them, and not as a row a bare
 * "yes" or "keep going" takes. The cold check of fix/tasks-five found TF2 had taken the offer out
 * of the words only: the result's real delivery still kept ER8's restart offer on the message, so a
 * tap or a bare yes started a job over an order that may have gone through. A job that stopped
 * short with no such press keeps its offer to start again, words, buttons and row (ER8). On real
 * SQL through the job's real hand-back and the real result delivery; made-up stores and people.
 */
import { randomUUID } from "node:crypto";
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
import { workerKinds } from "@core/orchestration/kinds";
import { channelIdentities } from "@db/schema/messaging";
import { backgroundTasks } from "@db/schema/tasks";
import type { JudgedResult } from "@db/schema/tasks";
import { createJobErrandIn } from "@db/services/errands";
import {
  ensureConversation,
  finishOutboundMessage,
  provisionChannelIdentity,
  storeInboundMessage,
} from "@db/services/messaging";
import { openOfferBefore } from "@db/services/offers";
import { moveTask, saveEvidence } from "@db/services/tasks";
import type { ButtonRows } from "@core/ports/channel";
import { applyTreeSchema } from "../../helpers/living-world";
import { seedPrompts } from "@tests/helpers/prompts";
import { jobWords } from "@tests/helpers/job-words";

interface Sent {
  readonly body: string;
  readonly buttons: ButtonRows | undefined;
}
interface Seen {
  readonly sent: Sent[];
}
const out = vi.hoisted((): Seen => ({ sent: [] }));

vi.mock("@compose/production", async () => {
  const { default: plane } = await import("@config/control-plane");
  return {
    ledgerKeyring: () => undefined,
    productionComposition: {
      ledger: { require: async () => undefined, append: async () => undefined },
      source: { effective: async () => ({ plane, signoffs: [] }) },
      meter: { flush: async () => undefined },
      stackFor: () => ({
        blob: { get: async () => undefined },
        channel: {
          policy: async () => ({
            canSendFreeform: true,
            canInitiate: "yes",
            budget: {},
          }),
          capabilities: async () => ({ buttons: { url: "native" } }),
          acknowledge: async () => undefined,
        },
        // The part "Want the rest?" would hold back read as extra detail, not asked for (QY4).
        llm: {
          decide: async () => ({
            answers: [
              {
                id: "cut_part_was_asked_for",
                value: false,
                probability: 0.1,
              },
            ],
          }),
        },
      }),
    },
  };
});
// What reaches the channel, with its buttons: the row is marked sent as a landed send's is.
vi.mock("@agent/lib/messaging/delivery", async (original) => ({
  ...(await original<object>()),
  sendOwed: async (input: {
    body: string;
    buttons?: ButtonRows;
    reserved: bigint;
  }) => {
    out.sent.push({ body: input.body, buttons: input.buttons });
    await finishOutboundMessage(Database.db, input.reserved, "sent");
    return "landed";
  },
}));
vi.mock("@agent/lib/orchestration/control", () => ({
  tickSoon: () => undefined,
  retireWorkers: async () => undefined,
}));

const client = new PGlite();
const database = drizzle(client);
const { deliverIfFinished } = await import("@agent/lib/orchestration/fan-in");
const { errandsOf } = await import("@agent/lib/errands/views");
const { errandsNote } = await import("@core/errands/note");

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
  out.sent.length = 0;
});

let count = 0;

type Item = Parameters<typeof saveEvidence>[1]["items"][number];

const stage = (value: {
  readonly stage: string;
  readonly pressed?: string;
}): Item => ({
  id: `estage-${value.stage}`,
  kind: "stage",
  source: "browser_stage",
  url: "https://shop.example/checkout",
  text: JSON.stringify({
    merchant: "shop.example",
    total: null,
    currency: null,
    what_is_left: "check the order",
    ...value,
  }),
});

/**
 * A browser job whose worker died where it may have pressed (NL2), its errand keeping the plan a
 * "try again" starts from (ER8). What went to them, and what a bare "yes" after it would take.
 */
async function diedJob(
  name: string,
  items: readonly Item[],
  /** What its judge kept, for a worker judged before it died. */
  judged?: JudgedResult
) {
  count += 1;
  const telegramId = String(97_000 + count);
  const { identity } = await provisionChannelIdentity(database, {
    channel: "telegram",
    externalId: telegramId,
    market: "dev",
    method: "channel_sender",
    syntheticEmail: `no-redo-${name}@channel.invalid`,
  });
  await database
    .update(channelIdentities)
    .set({ disclosedAt: new Date() })
    .where(eq(channelIdentities.externalId, telegramId));
  const conversationId = await ensureConversation(database, {
    channel: "telegram",
    providerConversationId: telegramId,
    userId: identity.userId,
    market: "dev",
  });
  const id = randomUUID();
  const spec = workerKinds.browser;
  const request = "use a browser to look at the Trail Kettle on shop.example";
  await database.insert(backgroundTasks).values({
    id,
    rootId: id,
    conversationId,
    userId: identity.userId,
    market: "dev",
    channel: "telegram",
    subjectHash: "abcdefabcdefabcd",
    originTurnKey: `turn-${name}`,
    kind: "browser",
    label: "the Trail Kettle",
    request,
    assignment: "look at the Trail Kettle on shop.example",
    grantedTools: [...spec.tools],
    readOnly: spec.readOnly,
    tainted: false,
    stepLimit: spec.stepLimit,
    deadlineAt: new Date(Date.now() + spec.deadlineMs),
    budgetMicros: spec.budgetMicros,
    traceId: randomUUID().replaceAll("-", ""),
    judged,
  });
  await database.transaction((transaction) =>
    createJobErrandIn(transaction, {
      conversationId,
      userId: identity.userId,
      market: "dev",
      channel: "telegram",
      subjectHash: "abcdefabcdefabcd",
      sourceId: id,
      label: "the Trail Kettle",
      // Its plan as a job's own writer keeps it, its words by their pieces (R1).
      plan: {
        kind: "browser",
        label: "the Trail Kettle",
        vouchedHosts: [],
        ...jobWords({
          request,
          assignment: "look at the Trail Kettle on shop.example",
        }),
      },
      now: Date.now(),
    })
  );
  await saveEvidence(database, {
    taskId: id,
    items: [
      {
        id: "epage0",
        kind: "page",
        source: "browser_snapshot",
        url: "https://shop.example/products/trail-kettle",
        text: "Trail Kettle | Shop\nTrail Kettle $39\nPlace order",
      },
      ...items,
    ],
  });
  const now = Date.now();
  await moveTask(database, { taskId: id, to: "running", now });
  await moveTask(database, {
    taskId: id,
    to: "failed",
    now,
    stopReason: "worker_died",
  });
  await deliverIfFinished(id);
  const sent = out.sent.at(-1);
  if (!sent) throw new Error("nothing went to them");
  const yes = await storeInboundMessage(database, {
    conversationId,
    channel: "telegram",
    providerEventId: `telegram:yes-${name}`,
    providerMessageId: `yes-${name}`,
    body: "yes",
  });
  const offer = await openOfferBefore(database, {
    conversationId,
    beforeId: yes.id,
    now: Date.now(),
  });
  // What the chat model is handed about it on their next message (TF25).
  const note = errandsNote(seedPrompts, {
    errands: await errandsOf(
      {
        conversationId,
        userId: identity.userId,
        channel: "telegram",
        market: "dev",
        subjectHash: "abcdefabcdefabcd",
      },
      { adopt: false }
    ),
    now: Date.now(),
  });
  return { ...sent, offer, note: note?.text ?? "" };
}

describe("no offer to do it again after a press nothing confirmed (TF2, TF12)", () => {
  it("says the press, with no restart words, no buttons and nothing a bare yes takes", async () => {
    const got = await diedJob("pressed", [
      stage({ stage: "unconfirmed", pressed: "Place order" }),
    ]);
    expect(got.body).toContain(
      'I pressed "Place order" but couldn\'t confirm it went through. Please check before trying again.'
    );
    expect(got.note).toContain("never offer to do it again");
    expect(got.note).not.toContain("It can be picked up again.");
    expect(got.body).not.toMatch(
      /start it again|try again\?|keep going|smaller version/iu
    );
    expect(got.buttons ?? []).toEqual([]);
    expect(got.offer).toBeUndefined();
    expect(got.note).not.toContain("It can be picked up again.");
  });

  // The cold check (TF17): `pressNothingConfirmed` read only an unconfirmed stage, so a worker that
  // died after a press the site confirmed was offered again with [Yes] [No], and on this look-only
  // ask the confirmed press was not even said.
  it("says a confirmed press on a look-only ask, and offers no redo after the worker dies", async () => {
    const got = await diedJob("confirmed", [
      stage({ stage: "confirmed", pressed: "Place order" }),
    ]);
    expect(got.body).toContain(
      'I pressed "Place order" on shop.example, and the site confirmed it went through.'
    );
    expect(got.body).toContain(
      "I lost the Trail Kettle partway through, so it didn't finish."
    );
    expect(got.body).not.toMatch(
      /start it again|try again\?|keep going|smaller version/iu
    );
    expect(got.buttons ?? []).toEqual([]);
    expect(got.offer).toBeUndefined();
    expect(got.note).not.toContain("It can be picked up again.");
  });

  // The fourth cold check (TF25): `pressMade` read only the last stage, so a press whose own record
  // `notePress` wrote before it, and which threw before any stage came back, was offered again.
  it("offers no redo after a press record with no stage after it", async () => {
    const got = await diedJob("press-record-only", [
      stage({ stage: "review" }),
      {
        id: "press-0123456789abcdef0123456789abcdef",
        kind: "tool_result",
        source: "browser_act",
        url: "https://shop.example/checkout",
        text: 'Pressed "Place order" on shop.example once, after they said yes. The page showed a total of $39.',
      },
    ]);
    expect(got.body).toContain(
      "I lost the Trail Kettle partway through, so it didn't finish."
    );
    expect(got.body).not.toMatch(
      /start it again|try again\?|keep going|smaller version/iu
    );
    expect(got.buttons ?? []).toEqual([]);
    expect(got.offer).toBeUndefined();
    expect(got.note).not.toContain("It can be picked up again.");
  });

  it("offers no redo where the judged stage reads review and a press record is kept", async () => {
    const review = {
      stage: "review",
      merchant: "shop.example",
      total: null,
      currency: null,
      what_is_left: "check the order",
    } as const;
    const got = await diedJob(
      "judged-press-record",
      [
        stage({ stage: "review" }),
        {
          id: "press-fedcba9876543210fedcba9876543210",
          kind: "tool_result",
          source: "browser_act",
          url: "https://shop.example/checkout",
          text: 'Pressed "Place order" on shop.example once, after they said yes. The page showed a total of $39.',
        },
      ],
      {
        kept: [],
        hedged: [],
        marked: false,
        incomplete: true,
        couldNotCheck: [],
        stage: review,
        honest: true,
      }
    );
    expect(got.body).not.toMatch(
      /start it again|try again\?|keep going|smaller version/iu
    );
    expect(got.buttons ?? []).toEqual([]);
    expect(got.offer).toBeUndefined();
    expect(got.note).not.toContain("It can be picked up again.");
  });

  it("keeps a died job's restart offer where no press was left unconfirmed (ER8)", async () => {
    const got = await diedJob("searched", [stage({ stage: "search" })]);
    expect(got.body).toContain(
      "I lost the Trail Kettle partway through, so it didn't finish. Want me to start it again?"
    );
    expect(got.offer?.source).toBe("failure");
    expect(got.offer?.action).toBe("restart");
    expect(got.note).toContain("It can be picked up again.");
    expect(got.note).not.toContain("never offer to do it again");
    expect(got.buttons?.flat().map(({ kind }) => kind)).toEqual([
      "callback",
      "callback",
    ]);
  });
});
