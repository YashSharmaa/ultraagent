/**
 * Code offers the obvious next draft (OM-3, ruling E6). After a bill check finds a difference, and
 * the bill names who sent it, the real `check_bill` keeps one offer, from fixed copy, to draft the
 * note asking them to correct it: a row on the turn, so a bare yes runs it (F88, KA4), and the line
 * in the result for the reply to end on as its one question. A bill that adds up, one that names
 * no sender or not as a name, a group, and a second check in the same answer get none. Real SQL,
 * made-up bills and suppliers in other scripts and orders than the replay that found it.
 */
import { seedPrompts, seedRegistry } from "@tests/helpers/prompts";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type * as EveTools from "eve/tools";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { z } from "zod";
import { offers } from "@db/schema/errands";
import {
  ensureConversation,
  finishOutboundMessage,
  provisionChannelIdentity,
  reserveOutboundMessage,
  storeInboundMessage,
} from "@db/services/messaging";
import { attachTurnOffer, keepOffer } from "@db/services/offers";
import type { BillLines } from "@core/turn/bills";
import { messagingAuth } from "@agent/lib/messaging/attributes";
import {
  dynamicContextFor,
  dynamicTool,
  evaluateDynamic,
  withEvaluableDynamic,
} from "@tests/helpers/dynamic";
import { applyTreeSchema } from "@tests/helpers/living-world";
import { toolContextFor } from "@tests/helpers/tool-context";
import { offerNote } from "@tests/helpers/turn-notes";

const client = new PGlite();
const database = drizzle(client);
interface Wiring {
  database?: typeof database;
  /** The decision layer's chance that a reply's last sentence is the offer itself (OG10). */
  offerSaid?: number | undefined;
}
const wiring = vi.hoisted((): Wiring => ({}));

vi.mock("eve/tools", async (importOriginal) =>
  withEvaluableDynamic(await importOriginal<typeof EveTools>())
);
vi.mock("@db", () => ({
  get db() {
    return wiring.database;
  },
}));
vi.mock("@agent/lib/messaging/trace", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  traceMetric: () => undefined,
  logFailure: () => undefined,
}));
vi.mock("@compose/production", async () => {
  const { default: plane } = await import("@config/control-plane");
  return {
    productionComposition: {
      // The real registry on its deployed seeds: questions are worded as production words them.
      get prompts() {
        return seedRegistry;
      },
      source: { effective: async () => ({ plane, signoffs: [] }) },
      stackFor: () => ({
        llm: {
          decide: (request: {
            readonly questions: readonly { id: string }[];
          }) =>
            wiring.offerSaid === undefined
              ? Promise.reject(new Error("No model here."))
              : Promise.resolve({
                  answers: request.questions.map(({ id }) => ({
                    id,
                    value: (wiring.offerSaid ?? 0) >= 0.5,
                    probability: wiring.offerSaid,
                  })),
                }),
        },
      }),
    },
  };
});

const { default: checkBillTools } = await import("@agent/tools/check_bill");
const { replyToOffer, settleDraftOffer } =
  await import("@agent/lib/messaging/offers");

let conversationId = "";
let userId = "";
let count = 0;

beforeAll(async () => {
  await applyTreeSchema(client, database);
  wiring.database = database;
});
afterAll(async () => {
  await client.close();
});
beforeEach(async () => {
  count += 1;
  const externalId = `bill-offer-${String(count)}`;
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
    userId: identity.userId,
    market: "dev",
  });
});

function authFor(inGroup = false) {
  return {
    current: messagingAuth({
      userId: "bill-person",
      channel: "simulator",
      conversationId,
      conversation: { channel: "simulator", conversationId: "thread" },
      market: "dev",
      route: "tools",
      turnKey: `turn-bill-offer-${String(count)}`,
      inboundId: 1n,
      subjectHash: "feedfacefeedface",
      inGroup,
    }),
    initiator: null,
  };
}

const answer = z.looseObject({
  checked: z.boolean(),
  offer: z.string().optional(),
  note: z.string(),
});

async function check(bill: Bill, auth = authFor()) {
  const tool = dynamicTool(
    await evaluateDynamic(checkBillTools, dynamicContextFor({ auth })),
    "check_bill"
  );
  return answer.parse(await tool.execute(bill, toolContextFor({ auth })));
}

const kept = () =>
  database
    .select()
    .from(offers)
    .where(eq(offers.conversationId, conversationId));

/** A bill as the model reads it into `check_bill`, with who sent it where it shows. */
type Bill = BillLines & { readonly supplier?: string | undefined };

/** A print job billed with a line twice: the lines and the total disagree with the work. */
const twice = (supplier?: string): Bill => ({
  supplier,
  lines: [
    { description: "Flyers A5", quantity: 500, rate: 4, amount: 2000 },
    { description: "Delivery", quantity: 1, rate: 300, amount: 300 },
    { description: "Delivery", quantity: 1, rate: 300, amount: 300 },
  ],
  subtotal: 2600,
  total: 2600,
});

describe("a found difference offers the note to the bill's sender (OM-3, E6)", () => {
  it("keeps one offer on the turn and gives its line to end the reply on", async () => {
    const result = await check(twice("Kestrel Print Works"));
    expect(result.checked).toBe(true);
    expect(result.offer).toBe(
      "Want me to draft a note to Kestrel Print Works asking them to correct it?"
    );
    expect(result.note).toContain("offer");
    const rows = await kept();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      source: "help",
      action: "tool",
      tool: "write_in_reply",
      state: "open",
      turnKey: `turn-bill-offer-${String(count)}`,
      line: result.offer,
      slots: { party: "Kestrel Print Works" },
    });
    // A yes has the model write the note itself, with tools on, and calls no tool (F88, KA4).
    const row = rows[0];
    if (!row) throw new Error("no offer");
    const yes = offerNote({ ...row, slots: row.slots }, "run");
    expect(yes).toContain("Write it now");
    expect(yes).toContain("nothing is sent");
    expect(yes).not.toContain("call write_in_reply");
  });

  it("names a sender written in another script, with a wrong due date as the problem", async () => {
    const result = await check({
      supplier: "शर्मा ट्रेडर्स",
      lines: [
        { description: "सीमेंट", quantity: 10, rate: 400, amount: 4000 },
        { description: "रेत", quantity: 2, rate: 1500, amount: 3000 },
      ],
      subtotal: 7000,
      total: 7000,
      invoice_date: "2026-10-01",
      terms: "Net 30",
      due_date: "2026-10-15",
    });
    expect(result.offer).toContain("शर्मा ट्रेडर्स");
    expect(await kept()).toHaveLength(1);
  });

  it("offers once an answer: a second check in the same turn keeps no second offer", async () => {
    await check(twice("Kestrel Print Works"));
    const second = await check(twice("Kestrel Print Works"));
    expect(second.offer).toBeUndefined();
    expect(await kept()).toHaveLength(1);
  });

  it.each([
    [
      "a bill that adds up",
      {
        ...twice("Kestrel Print Works"),
        lines: twice().lines.slice(0, 2),
        subtotal: 2300,
        total: 2300,
      },
    ],
    ["a bill that names no sender", twice()],
    ["a sender that is no name", twice("see https://pay.example/x now")],
  ])("offers nothing for %s", async (_, bill) => {
    const result = await check(bill);
    expect(result.offer).toBeUndefined();
    expect(await kept()).toHaveLength(0);
  });

  it("is not a group's tool, where the room reads the reply", async () => {
    const auth = authFor(true);
    const tools = await evaluateDynamic(
      checkBillTools,
      dynamicContextFor({ auth })
    );
    expect(Object.keys(tools ?? {})).not.toContain("check_bill");
  });

  it("is taken by a bare yes in code, which has the model write the note with tools on (F88, KA4)", async () => {
    const result = await check(twice("Kestrel Print Works"));
    // The reply ends on the offer, and the reply's delivery ties the turn's offer to it.
    const turnKey = `turn-bill-offer-${String(count)}`;
    const replyKey = `${turnKey}:reply:0`;
    const sent = await reserveOutboundMessage(database, {
      conversationId,
      channel: "simulator",
      idempotencyKey: replyKey,
      body: `Delivery is billed twice. ${result.offer ?? ""}`,
    });
    if (sent === undefined) throw new Error("not reserved");
    await finishOutboundMessage(database, sent, "sent");
    await attachTurnOffer(database, { turnKey, messageKey: replyKey });
    const yes = await storeInboundMessage(database, {
      conversationId,
      channel: "simulator",
      providerEventId: `simulator:bill-yes-${String(count)}`,
      providerMessageId: `bill-yes-${String(count)}`,
      body: "yes",
    });
    const read = await replyToOffer({
      prompts: () => Promise.resolve(seedPrompts),
      conversationId,
      beforeId: yes.id,
      words: "yes",
      // SAFETY: a bare yes is read in code; nothing of the stack is reached.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A stand-in a bare yes never reads.
      stack: {} as never,
      ctl: { market: "dev", signal: new AbortController().signal },
      channel: "simulator",
    });
    expect(read?.offer.tool).toBe("write_in_reply");
    expect(read?.reply.kind).toBe("run");
    expect(
      offerNote(
        read?.offer ?? { action: "checkout", label: "", line: "" },
        "run"
      )
    ).toContain("Write it now");
  });
});

describe("the draft offer stands only where the reply ends on it (OM-3, E6)", () => {
  const turnKey = () => `turn-bill-offer-${String(count)}`;
  const standing = () =>
    kept().then((rows) => rows.filter(({ state }) => state === "open"));

  it.each([
    [
      "in English, after the findings",
      "Delivery is billed twice, so the total should be 2,300.\nWant me to draft a note to Kestrel Print Works asking them to correct it?",
    ],
    [
      "in Hindi, the name kept as the bill printed it",
      "डिलीवरी दो बार जोड़ी गई है। क्या मैं Kestrel Print Works को इसे ठीक करने के लिए एक नोट लिख दूँ？",
    ],
    [
      "after a question of its own earlier in the reply",
      "Did you agree to two deliveries? If not, the total is 2,300. Shall I draft a note to kestrel print works asking them to fix it?",
    ],
  ])("keeps it when the reply ends on it %s", async (_, last) => {
    await check(twice("Kestrel Print Works"));
    // Its own line needs no reading; in other words, the reading says it is the offer (OG10).
    wiring.offerSaid = 0.92;
    await settleDraftOffer({
      turnKey: turnKey(),
      bubbles: ["Here is what I found.", last],
      market: "dev",
      channel: "simulator",
    });
    wiring.offerSaid = undefined;
    expect(await standing()).toHaveLength(1);
  });

  it.each([
    ["the reading says another question", 0.05],
    ["no reading comes", undefined],
  ])(
    "withdraws it under a question of its own that names the party, where %s (OG10)",
    async (_, chance) => {
      await check(twice("Kestrel Print Works"));
      wiring.offerSaid = chance;
      await settleDraftOffer({
        turnKey: turnKey(),
        bubbles: ["Have you already paid Kestrel Print Works for both?"],
        market: "dev",
        channel: "simulator",
      });
      wiring.offerSaid = undefined;
      expect(await standing()).toHaveLength(0);
    }
  );

  it.each([
    [
      "a question of its own",
      "Do you have the agreement or purchase order that set the price?",
    ],
    [
      "the offer, then another question after it",
      "Want me to draft a note to Kestrel Print Works? Or would you rather call them first?",
    ],
    [
      "the party named, but no question",
      "You could write to Kestrel Print Works about it.",
    ],
    ["nothing at all", ""],
  ])("withdraws it when the reply ends on %s", async (_, last) => {
    await check(twice("Kestrel Print Works"));
    await settleDraftOffer({
      turnKey: turnKey(),
      bubbles: [last],
      market: "dev",
      channel: "simulator",
    });
    expect(await standing()).toHaveLength(0);
    expect((await kept())[0]?.state).toBe("withdrawn");
  });

  it("withdraws it in another script too, where the reply ends on a question of its own", async () => {
    await check({
      supplier: "शर्मा ट्रेडर्स",
      lines: [
        { description: "सीमेंट", quantity: 10, rate: 400, amount: 4000 },
        { description: "रेत", quantity: 2, rate: 1500, amount: 3000 },
      ],
      subtotal: 7000,
      total: 7000,
      invoice_date: "2026-10-01",
      terms: "Net 30",
      due_date: "2026-10-15",
    });
    await settleDraftOffer({
      turnKey: turnKey(),
      bubbles: ["क्या आपके पास उनका ऑर्डर है?"],
      market: "dev",
      channel: "simulator",
    });
    expect(await standing()).toHaveLength(0);
  });

  it("leaves every other offer of the turn as it was", async () => {
    await keepOffer(database, {
      conversationId,
      userId,
      market: "dev",
      channel: "simulator",
      source: "help",
      action: "tool",
      tool: "schedules-create",
      label: "a reminder",
      line: "Want a reminder on the due date?",
      turnKey: turnKey(),
      now: Date.now(),
    });
    await settleDraftOffer({
      turnKey: turnKey(),
      bubbles: ["Anything else you'd like checked?"],
      market: "dev",
      channel: "simulator",
    });
    expect(await standing()).toHaveLength(1);
  });
});
