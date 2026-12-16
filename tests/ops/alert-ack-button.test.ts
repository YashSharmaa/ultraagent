/**
 * [Acknowledge 6h] under a page's line in the founders' chat (decisions SQ7 and KI2), on real SQL.
 * No page's line goes to that chat any more (W13, ruling R6), so no new button rides there; one
 * already under an older line still works: a founder's tap writes the `operator.alert_ack` row on the ledger
 * first and then the acknowledgement for six hours with `chat_button` as its reason, a retried tap
 * does it once, a ledger that is down keeps nothing, a page that has stopped is not acknowledged,
 * and anyone who is not an operator in their own chat changes nothing. The pure evaluator's side
 * (what an acknowledgement holds back) is `alert-acks.test.ts`.
 */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { AuditEventInput } from "@core/audit/events";
import type * as Messaging from "@db/services/messaging";
import {
  opsAlertAcks,
  opsAlertEvents,
  opsAlertStates,
} from "@db/schema/alerts";

const operator = "a".repeat(64);
const stranger = "b".repeat(64);

interface Seen {
  ledger: unknown[];
  ledgerDown: boolean;
  reached: {
    key: string;
    text: string;
    buttons: { label: string; value: string }[];
  }[];
  tapper: string;
}
const out = vi.hoisted((): Seen => ({
  ledger: [],
  ledgerDown: false,
  reached: [],
  tapper: "",
}));

const pglite = new PGlite();
const database = drizzle(pglite);
vi.mock("@db", () => ({
  get db() {
    return database;
  },
}));

vi.mock("@compose/production", async () => {
  const { default: plane } = await import("@config/control-plane");
  return {
    productionComposition: {
      source: { effective: async () => ({ plane }) },
      internalSubjects: () => ({
        subjects: [{ channel: "telegram", externalId: "1001", hash: operator }],
        hashes: new Set([operator]),
        issues: [],
      }),
      ledger: {
        require: async (event: AuditEventInput) => {
          if (out.ledgerDown) throw new Error("ledger down");
          out.ledger.push(event);
        },
      },
    },
  };
});
vi.mock("@db/services/messaging", async (original) => ({
  ...(await original<typeof Messaging>()),
  findChannelIdentity: async () => ({ userId: "user-1" }),
}));
vi.mock("@db/services/agent-mail", () => ({
  directChatOf: async () => ({ conversationId: "conversation-1" }),
}));
vi.mock("@db/services/proactive", () => ({
  readConversationForProactive: async () => undefined,
}));
vi.mock("@agent/lib/messaging/board", () => ({
  provenOwnerOf: async () =>
    out.tapper === ""
      ? undefined
      : {
          conversationId: "conversation-1",
          market: "dev",
          userId: "user-1",
          subjectHash: out.tapper,
        },
}));
vi.mock("@agent/lib/messaging/proactive", () => ({
  reachPerson: async (request: {
    key: string;
    text: string;
    buttons?: readonly (readonly { label: string; value: string }[])[];
  }) => {
    out.reached.push({
      key: request.key,
      text: request.text,
      buttons: (request.buttons ?? []).flat(),
    });
    return { outcome: "sent" };
  },
}));
vi.mock("@agent/lib/messaging/trace", () => ({
  logFailure: () => undefined,
}));

const { passOperatorTap, tellOperators } =
  await import("@agent/lib/proactive/operators");

const hour = 60 * 60_000;
// 03:00 UTC: no founder's digest hour in UTC, so a tick says the page and nothing else.
const now = Date.parse("2026-11-14T03:00:00Z");
const scope = "metric:audit.unrecorded";
let tapCount = 0;

function tap(value: string, eventId = `tap-${String((tapCount += 1))}`) {
  return passOperatorTap({
    // SAFETY: the door is read only by the proof of who tapped (`provenOwnerOf`), mocked here.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Nothing here reads it.
    door: {} as never,
    // SAFETY: a choice event with the fields `passOperatorTap` and its mocked proof read.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Only those fields are read.
    event: {
      type: "choice.in",
      eventId,
      optionId: value,
      senderId: "1001",
      conversation: { channel: "telegram", conversationId: "chat-1" },
    } as never,
  });
}

async function firingPage(firing: "page" | "ticket" | null = "page") {
  await database.insert(opsAlertStates).values({
    rule: "AL9",
    scope,
    firing,
    since: new Date(now - hour),
    evaluatedAt: new Date(now),
  });
  const [event] = await database
    .insert(opsAlertEvents)
    .values({
      rule: "AL9",
      scope,
      kind: "fired",
      severity: "page",
      at: new Date(now - 60_000),
      value: 3,
    })
    .returning({ id: opsAlertEvents.id });
  if (!event) throw new Error("No event.");
  return event.id;
}

const acks = () => database.select().from(opsAlertAcks);

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
});

afterAll(async () => {
  await pglite.close();
});

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now });
  out.ledger.length = 0;
  out.reached.length = 0;
  out.ledgerDown = false;
  out.tapper = operator;
  await database.delete(opsAlertAcks);
  await database.delete(opsAlertEvents);
  await database.delete(opsAlertStates);
});

describe("[Acknowledge 6h] in the founders' chat (KI2)", () => {
  it("no longer rides under a page's line in chat, because no page goes there (W13, ruling R6)", async () => {
    const id = await firingPage();
    await tellOperators(now);
    expect(
      out.reached.filter((each) => each.key.includes(`alert:${id}`))
    ).toEqual([]);
    // A button already sitting under an older line still acknowledges, as below.
  });

  it("acknowledges that firing for six hours, with its ledger row first", async () => {
    const id = await firingPage();
    expect(await tap(`a:${id.replaceAll("-", "")}`)).toBe("handled");
    expect(out.ledger).toEqual([
      {
        type: "operator.alert_ack",
        actor: { kind: "operator", id: operator },
        subject: operator,
        channel: "telegram",
        rule: "AL9",
        decision: "acknowledged",
        reasonCode: "chat_button",
        target: { kind: "alert_state", id: `AL9|${scope}` },
      },
    ]);
    const kept = await acks();
    expect(kept).toHaveLength(1);
    expect(kept[0]).toMatchObject({
      rule: "AL9",
      scope,
      reason: "chat_button",
      liftedAt: null,
    });
    expect(kept[0]?.firingSince.getTime()).toBe(now - hour);
    expect(kept[0]?.until.getTime()).toBe(now + 6 * hour);
    expect(out.reached.at(-1)?.text).toMatch(
      /^AL9 in metric:audit\.unrecorded acknowledged until 9:00 AM UTC: it is not said again until then\. The rule stays on/u
    );
  });

  it("does it once when the provider sends the same tap again", async () => {
    const id = await firingPage();
    const value = `a:${id.replaceAll("-", "")}`;
    await tap(value, "same-tap");
    await tap(value, "same-tap");
    expect(await acks()).toHaveLength(1);
    expect(out.ledger).toHaveLength(1);
  });

  it("keeps nothing when the ledger cannot take the row, and says so", async () => {
    const id = await firingPage();
    out.ledgerDown = true;
    await tap(`a:${id.replaceAll("-", "")}`);
    expect(await acks()).toEqual([]);
    expect(out.reached.at(-1)?.text).toContain(
      "was not acknowledged: the ledger could not take the row first"
    );
  });

  it("acknowledges nothing once the rule has stopped paging there", async () => {
    const id = await firingPage("ticket");
    await tap(`a:${id.replaceAll("-", "")}`);
    expect(await acks()).toEqual([]);
    expect(out.ledger).toEqual([]);
    expect(out.reached.at(-1)?.text).toBe(
      "AL9 is no longer paging in metric:audit.unrecorded, so there is nothing to acknowledge."
    );
  });

  it("changes nothing for anyone who is not an operator in their own chat", async () => {
    const id = await firingPage();
    out.tapper = stranger;
    expect(await tap(`a:${id.replaceAll("-", "")}`)).toBe("handled");
    out.tapper = "";
    expect(await tap(`a:${id.replaceAll("-", "")}`)).toBe("handled");
    expect(await acks()).toEqual([]);
    expect(out.ledger).toEqual([]);
    expect(out.reached).toEqual([]);
  });

  it("leaves every other button to its own reader", async () => {
    expect(await tap("j:0123abcd:f")).toBe("not_ours");
    expect(await tap("a:not-a-page")).toBe("not_ours");
  });
});
