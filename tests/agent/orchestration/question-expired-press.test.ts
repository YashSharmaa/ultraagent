/**
 * A job whose question went unanswered for a day says so once (GAP-11, V-12), with an offer to start
 * it again that a yes takes (ER8), except after a press nothing confirmed went through: it may have,
 * and a redo could order twice, so neither the words nor a row offers one (decisions TF2, TF13).
 * Real SQL; what goes to the person is read where it leaves for them. Made-up stores and people.
 */
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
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
import type { OfferDraft } from "@core/errands/model";
import { workerKinds } from "@core/orchestration/kinds";
import { backgroundTasks } from "@db/schema/tasks";
import { createJobErrandIn, errandOfSource } from "@db/services/errands";
import { jobWords } from "@tests/helpers/job-words";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import { moveTask, saveEvidence } from "@db/services/tasks";
import { applyTreeSchema } from "../../helpers/living-world";

interface Reached {
  readonly text: string;
  readonly offerDraft: OfferDraft | undefined;
}
interface Seen {
  readonly reached: Reached[];
}
const out = vi.hoisted((): Seen => ({ reached: [] }));

vi.mock("@compose/production", async () => {
  const { default: plane } = await import("@config/control-plane");
  return {
    productionComposition: {
      source: { effective: async () => ({ plane, signoffs: [] }) },
      // No card here: only the one line about the question is in question.
      stackFor: () => ({}),
    },
  };
});
vi.mock("@agent/lib/messaging/proactive", async (original) => ({
  ...(await original<object>()),
  reachPerson: async (input: {
    text: string;
    offerDraft?: OfferDraft | undefined;
  }) => {
    out.reached.push({ text: input.text, offerDraft: input.offerDraft });
    return { outcome: "sent" };
  },
}));

const client = new PGlite();
const database = drizzle(client);
const { settleJobCardSoon } = await import("@agent/lib/orchestration/status");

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
  out.reached.length = 0;
});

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

/** A browser job ended on a question nobody answered, its plan kept for a "try again" (ER8). */
async function unansweredJob(name: string, items: readonly Item[]) {
  const { identity } = await provisionChannelIdentity(database, {
    channel: "simulator",
    externalId: `person-${name}`,
    market: "dev",
    method: "channel_sender",
    syntheticEmail: `expired-${name}@channel.invalid`,
  });
  const conversationId = await ensureConversation(database, {
    channel: "simulator",
    providerConversationId: `thread-${name}`,
    userId: identity.userId,
    market: "dev",
  });
  const id = randomUUID();
  const spec = workerKinds.browser;
  const request = "use a browser to look at the Trail Kettle on shop.example";
  const traceId = randomUUID().replaceAll("-", "");
  await database.insert(backgroundTasks).values({
    id,
    rootId: id,
    conversationId,
    userId: identity.userId,
    market: "dev",
    channel: "simulator",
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
    traceId,
  });
  await database.transaction((transaction) =>
    createJobErrandIn(transaction, {
      conversationId,
      userId: identity.userId,
      market: "dev",
      channel: "simulator",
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
  await saveEvidence(database, { taskId: id, items });
  const now = Date.now();
  await moveTask(database, { taskId: id, to: "running", now });
  await moveTask(database, {
    taskId: id,
    to: "failed",
    now,
    stopReason: "no_answer",
  });
  settleJobCardSoon({ rootId: id, traceId, stopReason: "no_answer" });
  await vi.waitFor(() => {
    expect(out.reached.length).toBe(1);
  });
  const [reached] = out.reached;
  if (!reached) throw new Error("nothing said");
  // What its errand keeps for the note a chat model is handed next (TF25).
  const errand = await errandOfSource(database, { kind: "job", sourceId: id });
  return { ...reached, afterPress: errand?.plan?.afterPress };
}

describe("a question nobody answered, after a press nothing confirmed (TF13)", () => {
  it("says it ended with no offer to start it again, in words or as a row", async () => {
    const got = await unansweredJob("pressed", [
      stage({ stage: "unconfirmed", pressed: "Place order" }),
    ]);
    expect(got.text).toBe(
      "the Trail Kettle ended, because the question I asked there went unanswered."
    );
    expect(got.offerDraft).toBeUndefined();
    expect(got.afterPress).toBe(true);
  });

  // TF17: a press the site confirmed went through is a press too, and a redo would order twice.
  it("offers nothing after a press the site confirmed either", async () => {
    const got = await unansweredJob("confirmed", [
      stage({ stage: "confirmed", pressed: "Place order" }),
    ]);
    expect(got.text).toBe(
      "the Trail Kettle ended, because the question I asked there went unanswered."
    );
    expect(got.offerDraft).toBeUndefined();
    expect(got.afterPress).toBe(true);
  });

  // TF25: a press's own record, written before it, counts with no stage after it.
  it("offers nothing after a press record with no stage after it", async () => {
    const got = await unansweredJob("press-record", [
      stage({ stage: "review" }),
      {
        id: "press-0123456789abcdef0123456789abcdef",
        kind: "tool_result",
        source: "browser_act",
        url: "https://shop.example/checkout",
        text: 'Pressed "Place order" on shop.example once, after they said yes. The page showed a total of $39.',
      },
    ]);
    expect(got.text).toBe(
      "the Trail Kettle ended, because the question I asked there went unanswered."
    );
    expect(got.offerDraft).toBeUndefined();
    expect(got.afterPress).toBe(true);
  });

  it("still offers to start it again where no press was left unconfirmed (GAP-11, ER8)", async () => {
    const got = await unansweredJob("searched", [stage({ stage: "search" })]);
    expect(got.text).toBe(
      "the Trail Kettle ended, because the question I asked there went unanswered. Want me to start it again?"
    );
    expect(got.offerDraft?.source).toBe("failure");
    expect(got.offerDraft?.action).toBe("restart");
    expect(got.afterPress).toBeUndefined();
  });
});
