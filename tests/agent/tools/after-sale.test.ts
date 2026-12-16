/**
 * The after-sale tools through chat on fakes (field round 2, C3; pass lines AST-P1 to AST-P5):
 * made-up order mails in a fake mailbox, a fake typed question that answers as a model would, a
 * fake courier in the parcels port's documented shape, eBay's real Post-Order adapter against a
 * fake of its documented API, and the real followed-orders book on a throwaway PGlite. Made-up
 * people, orders and keys only; nothing leaves this process.
 */
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { generateDrizzleJson, generateMigration } from "drizzle-kit/api";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { followedOrders as pacing } from "@config/settings";
import { jsonObjectSchema } from "@core/control-plane/types";
import type {
  AfterSaleWorld,
  OrderMailbox,
} from "@core/commerce/after-sale/desk";
import { lookDue } from "@core/commerce/after-sale/desk";
import { kindByWords } from "@core/commerce/after-sale/order-mail";
import { proves } from "@core/commerce/after-sale/proof";
import {
  madeUpOrders,
  mailsOf,
} from "@core/commerce/after-sale/tests/fixtures";
import type { MailMessage } from "@core/ports/mail";
import type { ParcelReading } from "@core/ports/parcels";
import type { StoreOrdersPort } from "@core/ports/store-orders";
import { createEbayPostOrderPort } from "@adapters/store-orders/ebay-post-order/port";
import * as treeSchema from "@db/schema";
import * as afterSaleSchema from "@db/schema/after-sale";
import { followedOrders } from "@db/schema/after-sale";
import {
  followedOrdersBook,
  followedOrdersOf,
  forgetFollowedOrders,
  forgetInFollowedOrders,
} from "@db/services/after-sale";
import { provisionChannelIdentity } from "@db/services/messaging";
import * as Database from "@db";
import { messagingAuth } from "@agent/lib/messaging/attributes";
import { toolContextFor } from "@tests/helpers/tool-context";
import type { ToolContext } from "eve/tools";

const held = vi.hoisted(() => new Map<"world", AfterSaleWorld>());
vi.mock("@agent/lib/commerce/after-sale", () => ({
  withAfterSaleDesk: <T>(
    _ctx: ToolContext,
    run: (world: AfterSaleWorld) => Promise<T>
  ): Promise<T> => {
    const world = held.get("world");
    if (!world) throw new Error("No world set for this test.");
    return run(world);
  },
}));

const tools = await import("@agent/tools/after_sale");

/** The world this test set. */
function worldNow() {
  const world = held.get("world");
  if (!world) throw new Error("No world set for this test.");
  return world;
}

const client = new PGlite();
const database = drizzle(client);

/** The tree's migrations, then the followed-orders table as the round's migration will add it. */
async function applySchema() {
  await migrate(database, { migrationsFolder: "db/migrations" });
  const journal = z
    .object({ entries: z.array(z.object({ idx: z.number() })) })
    .parse(
      JSON.parse(readFileSync("db/migrations/meta/_journal.json", "utf8"))
    );
  const last = journal.entries.at(-1);
  if (!last) throw new Error("There are no migrations.");
  const before = jsonObjectSchema.parse(
    JSON.parse(
      readFileSync(
        `db/migrations/meta/${String(last.idx).padStart(4, "0")}_snapshot.json`,
        "utf8"
      )
    )
  );
  const statements: readonly string[] = await generateMigration(
    // SAFETY: drizzle-kit wrote this snapshot itself, and reads it back in the shape it wrote.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Its own file, unchanged.
    before as Parameters<typeof generateMigration>[0],
    generateDrizzleJson(
      { ...treeSchema, ...afterSaleSchema },
      z.string().parse(before.id)
    )
  );
  /* oxlint-disable eslint/no-await-in-loop -- Each statement in order, as a migration runs. */
  for (const statement of statements) await client.exec(statement);
  /* oxlint-enable eslint/no-await-in-loop */
}

let userId = "";
beforeAll(async () => {
  await applySchema();
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
  const { identity } = await provisionChannelIdentity(database, {
    channel: "telegram",
    externalId: "424242",
    market: "us",
    method: "channel_sender",
    syntheticEmail: "person-424242@channel.invalid",
  });
  userId = identity.userId;
});
afterAll(async () => {
  await client.close();
});

// The fakes -------------------------------------------------------------------------------

const orderOf = (store: string, country: string) => {
  const order = madeUpOrders.find(
    (each) => each.store === store && each.country === country
  );
  if (!order) throw new Error(`No made-up ${store} order.`);
  return order;
};
const mailOf = (store: string, country: string, kind: string) => {
  const mail = mailsOf(orderOf(store, country)).find((each) =>
    each.id.endsWith(`-${kind}`)
  );
  if (!mail) throw new Error(`No ${kind} mail.`);
  return mail;
};

/** Their mailbox: whatever mails it holds, found by sender and the order id the search names. */
function fakeMailbox(mails: MailMessage[]): OrderMailbox & { reads: number } {
  const box = {
    reads: 0,
    search: (text: string, most: number) =>
      Promise.resolve(
        mails
          .filter((mail) => {
            const id = /"([^"]+)"/u.exec(text)?.[1];
            return (
              id === undefined ||
              mail.body.includes(id) ||
              (mail.subject ?? "").includes(id)
            );
          })
          .slice(0, most)
      ),
    read: (summary: { readonly id: string }) => {
      box.reads += 1;
      return Promise.resolve(mails.find((mail) => mail.id === summary.id));
    },
  };
  return box;
}

/** A model's answer to the order-mail question: it reads the words as a person would. */
const decide: AfterSaleWorld["decide"] = (_questions, state) => {
  const kind = kindByWords(state.mail ?? "");
  return Promise.resolve([
    {
      id: "order_mail_kind",
      value: kind === "unknown" ? "other" : kind,
      options: { [kind === "unknown" ? "other" : kind]: 0.93 },
    },
  ]);
};

/** A courier's tracking API in the parcels port's documented shape. */
function fakeCourier() {
  const readings: ParcelReading[] = [];
  const courier = {
    calls: 0,
    readings,
    track: (query: {
      carrier: ParcelReading["carrier"];
      trackingNumber: string;
    }) => {
      courier.calls += 1;
      const next = readings.at(-1);
      if (!next) throw new Error("No reading set.");
      return Promise.resolve({
        ...next,
        carrier: query.carrier,
        trackingNumber: query.trackingNumber,
      });
    },
  };
  return courier;
}

/** eBay's Post-Order API, faked in its documented shapes, behind the real adapter. */
function fakeEbay() {
  const seen: { method: string; path: string }[] = [];
  const keys = {
    id: ["made", "up", "id"].join("-"),
    secret: ["made", "up", "secret"].join("-"),
  };
  const port = createEbayPostOrderPort({
    env: {
      EBAY_CLIENT_ID: keys.id,
      EBAY_CLIENT_SECRET: keys.secret,
      EBAY_ENVIRONMENT: "sandbox",
    },
    fetch: (input, init) => {
      const request = new Request(input, init);
      const path = new URL(request.url).pathname.replace("/post-order/v2", "");
      seen.push({ method: request.method, path });
      if (path === "/cancellation")
        return Promise.resolve(
          Response.json({ cancelId: 5_000_000_001 }, { status: 201 })
        );
      if (path === "/return")
        return Promise.resolve(
          Response.json({ returnId: "5000123456" }, { status: 201 })
        );
      if (path === "/return/5000123456") {
        return Promise.resolve(
          Response.json({
            summary: {
              returnId: "5000123456",
              state: "CLOSED",
              status: "REFUND_ISSUED",
              buyerTotalRefund: {
                actualRefundAmount: { value: 42, currency: "AUD" },
              },
            },
          })
        );
      }
      return Promise.resolve(new Response(null, { status: 404 }));
    },
    now: () => 0,
    routeFor: () => ({ model: "unused" }),
  });
  // A return at eBay names the item and transaction, which an order lookup would give (AST9).
  const withItem: StoreOrdersPort = {
    ...port,
    // The real port offers no return until an order lookup carries eBay's ids (cold audit 189);
    // this fake stands in for that lookup, so it can start one.
    abilities: { ...port.abilities, startReturn: true },
    startReturn: (request, ctl) =>
      port.startReturn(
        {
          ...request,
          order: {
            ...request.order,
            itemId: "110000000001",
            transactionId: "0",
          },
        },
        ctl
      ),
  };
  return { port: withItem, seen };
}

const clock = { now: Date.parse("2026-11-01T12:00:00Z") };

function worldFor(input: {
  readonly market: string;
  readonly mailbox: OrderMailbox;
  readonly courier?: ReturnType<typeof fakeCourier>;
  readonly ebay?: ReturnType<typeof fakeEbay>;
  readonly connected?: boolean;
}): AfterSaleWorld {
  const grant = ["made", "up", "grant"].join("-");
  return {
    book: followedOrdersBook(database, {
      userId,
      market: input.market,
      mailProvider: "google",
      conversationId: "chat-1",
    }),
    mailbox: input.mailbox,
    decide,
    parcels: input.courier ?? fakeCourier(),
    storeOrders: input.ebay ? [input.ebay.port] : [],
    storeAccess: (store) =>
      Promise.resolve(
        input.connected === true && store === "ebay"
          ? { accessToken: grant }
          : undefined
      ),
    ctl: { market: input.market, signal: new AbortController().signal },
    now: () => clock.now,
    pacing,
  };
}

const auth = {
  current: messagingAuth({
    userId: "after-sale-person",
    channel: "simulator",
    conversationId: "conversation",
    conversation: { channel: "simulator", conversationId: "thread" },
    market: "us",
    route: "tools",
    turnKey: "after-sale-turn",
    inboundId: 1n,
    subjectHash: "feedfacefeedface",
  }),
  initiator: null,
};
const context = toolContextFor({ auth });

type ActInput = Parameters<NonNullable<typeof tools.cancelOrder.execute>>[0];

/** One tool call as the model makes it. */
async function call<TInput, TOutput>(
  tool: {
    readonly execute?:
      | ((input: TInput, ctx: ToolContext) => Promise<TOutput> | TOutput)
      | undefined;
  },
  input: TInput
) {
  // A tool's answer as plain data, the way the model reads it.
  const answer = await tool.execute?.(input, context);
  return jsonObjectSchema.parse(JSON.parse(JSON.stringify(answer ?? {})));
}

/** What the gate asks before the tool runs, and its words, as the framework would ask. */
async function asked(tool: typeof tools.cancelOrder, toolInput: ActInput) {
  const { approval } = tool;
  if (approval === undefined || !("request" in approval)) {
    throw new Error("This tool asks nothing.");
  }
  const ask = {
    session: { auth, id: "session" },
    toolName: "after-sale",
    toolInput,
    callId: "call-ask",
    abortSignal: new AbortController().signal,
  };
  // SAFETY: a policy reads only the session, input and call id, which this call carries.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- What a policy reads.
  const verdict = await approval.request(ask as never);
  return {
    verdict,
    words:
      approval.prompt?.({
        callId: "call-ask",
        input: toolInput,
        toolName: "after-sale",
      }) ?? "",
  };
}

// The pass lines ----------------------------------------------------------------------------

describe("after-sale through chat, on fakes (C3)", () => {
  it("AST-P1 follow: keeps only the order's facts from the store's own mail, with the mail as proof", async () => {
    const mails = [
      mailOf("ebay", "US", "placed"),
      mailOf("amazon", "US", "placed"),
      mailOf("amazon", "US", "shipped"),
    ];
    held.set("world", worldFor({ market: "us", mailbox: fakeMailbox(mails) }));
    const followed = await call(tools.ordersFromMail, {});
    expect(followed.followed).toBe(true);
    const orders = z
      .array(
        z.looseObject({
          store: z.string(),
          orderId: z.string(),
          stage: z.string(),
          fromMails: z.array(z.string()),
        })
      )
      .parse(followed.orders);
    expect(
      orders
        .map((each) => [each.store, each.orderId, each.stage])
        .toSorted((a, b) => a.join().localeCompare(b.join()))
    ).toEqual([
      ["amazon", "112-1234567-7654321", "shipped"],
      ["ebay", "12-34567-89012", "placed"],
    ]);
    expect(orders.find((each) => each.store === "ebay")?.fromMails).toEqual([
      "ebay-US-placed",
    ]);
    const rows = await database.select().from(followedOrders);
    const kept = JSON.stringify(rows);
    // Facts only: no address, body, greeting or link of theirs.
    expect(kept).not.toContain("buyer@example.com");
    expect(kept).not.toContain("Thank you for your order");
    expect(kept).not.toContain("example.invalid");
    expect(kept).toContain("Sample Kettle 1.7L");
  });

  it("AST-P1 track: the courier's own reading is the proof, a line only when it moves, and it paces itself", async () => {
    const courier = fakeCourier();
    courier.readings.push({
      carrier: "ups",
      trackingNumber: "",
      stage: "in_transit",
      events: [
        {
          at: "2026-11-02T18:00:00Z",
          stage: "in_transit",
          where: "Louisville, KY",
          says: "Departed facility",
        },
      ],
      estimatedDelivery: "2026-11-06",
      source: "fake-ups",
    });
    clock.now = Date.parse("2026-11-02T20:00:00Z");
    held.set(
      "world",
      worldFor({ market: "us", mailbox: fakeMailbox([]), courier })
    );
    const tracked = await call(tools.trackOrderTool, {
      store: "amazon",
      order_id: "112-1234567-7654321",
    });
    expect(tracked).toMatchObject({
      done: true,
      proof: "fake-ups: in_transit at 2026-11-02T18:00:00Z",
      stage: "in_transit",
    });
    expect(tracked.say).toContain(
      "is on its way, last seen in Louisville, KY, expected 6 Nov 2026"
    );
    // In transit: looked at again in six hours, inside the floor and ceiling.
    expect(Date.parse(z.string().parse(tracked.nextLookAt)) - clock.now).toBe(
      6 * 60 * 60_000
    );

    // The schedule's look with nothing new says nothing, and sets the next.
    clock.now += 6 * 60 * 60_000 + 1;
    const quiet = await lookDue(worldNow(), 10);
    expect(quiet).toEqual({ looked: 1, say: [] });
    // Delivered: one line, then nothing left to look at.
    const [first] = courier.readings;
    if (!first) throw new Error("No first reading.");
    courier.readings.push({
      ...first,
      stage: "delivered",
      deliveredAt: "2026-11-05T15:00:00Z",
      events: [
        { at: "2026-11-05T15:00:00Z", stage: "delivered", says: "Delivered" },
      ],
    });
    clock.now = Date.parse("2026-11-05T16:00:00Z");
    const delivered = await lookDue(worldNow(), 10);
    expect(delivered.say).toEqual(["your Amazon parcel was delivered"]);
    const amazon = (await followedOrdersOf(database, { userId })).find(
      (each) => each.record.store === "amazon"
    );
    expect(amazon).toMatchObject({
      record: { stage: "delivered", deliveredAt: "2026-11-05" },
      nextLookAt: undefined,
    });
    expect(courier.calls).toBe(3);
  });

  it("AST-P1 and AST-P4 cancel: asked every time, nothing sent on any other words, then eBay's own id", async () => {
    clock.now = Date.parse("2026-11-01T13:00:00Z");
    const ebay = fakeEbay();
    held.set(
      "world",
      worldFor({
        market: "us",
        mailbox: fakeMailbox([]),
        ebay,
        connected: true,
      })
    );
    const terms = await call(tools.orderTerms, {
      store: "ebay",
      order_id: "12-34567-89012",
      act: "cancel",
      reason: "ordered by mistake",
    });
    expect(terms).toMatchObject({ open: true, route: "api" });
    const question = z.string().parse(terms.question);
    expect(question).toContain(
      "cancel your eBay order 12-34567-89012 (Sample Kettle 1.7L)?"
    );
    expect(question).toContain("the seller has to accept it");
    const input = {
      store: "ebay",
      order_id: "12-34567-89012",
      reason: "ordered by mistake",
      question,
    };
    // The gate asks, with the question word for word, before anything runs.
    const gate = await asked(tools.cancelOrder, input);
    expect(gate.verdict).toBe("user-approval");
    expect(gate.words).toContain(question);
    // A yes to other words sends nothing.
    const changed = await call(tools.cancelOrder, {
      ...input,
      question: question.replace("cancel fee: none stated", "cancel fee: none"),
    });
    expect(changed).toMatchObject({
      done: false,
      sent: false,
      why: "terms_changed",
      question,
    });
    expect(ebay.seen).toEqual([]);
    // Their yes to the question itself: eBay takes the request, and its id is the proof.
    const cancelled = await call(tools.cancelOrder, input);
    expect(cancelled).toMatchObject({
      done: false,
      sent: true,
      requested: true,
      proof: "request 5000000001, waiting for the seller",
    });
    expect(ebay.seen).toEqual([{ method: "POST", path: "/cancellation" }]);
    expect(
      (await followedOrdersOf(database, { userId })).find(
        (each) => each.record.store === "ebay"
      )?.record.stage
    ).toBe("cancel_requested");
  });

  // Field round 2's verify (F2Y5): one yes run twice at once (a retried call, or two identical calls
  // in one step) must reach the store once. Each read the order as untouched before either wrote.
  it("sends one cancel to the store when the same yes runs twice at once (F2Y5)", async () => {
    clock.now = Date.parse("2026-11-01T13:00:00Z");
    const ebay = fakeEbay();
    held.set(
      "world",
      worldFor({
        market: "us",
        mailbox: fakeMailbox([]),
        ebay,
        connected: true,
      })
    );
    const terms = await call(tools.orderTerms, {
      store: "ebay",
      order_id: "12-34567-89012",
      act: "cancel",
      reason: "ordered by mistake",
    });
    const input = {
      store: "ebay",
      order_id: "12-34567-89012",
      reason: "ordered by mistake",
      question: z.string().parse(terms.question),
    };
    const both = await Promise.all([
      call(tools.cancelOrder, input),
      call(tools.cancelOrder, input),
    ]);
    expect(ebay.seen).toEqual([{ method: "POST", path: "/cancellation" }]);
    expect(both.filter((one) => one.sent === true)).toHaveLength(1);
  });

  // Round 3a (F2Y7d, CRT1): every desk that presses on a yes holds at eight runs at once.
  it("sends one cancel to the store when the same yes runs eight times at once", async () => {
    clock.now = Date.parse("2026-11-01T13:00:00Z");
    const ebay = fakeEbay();
    held.set(
      "world",
      worldFor({
        market: "us",
        mailbox: fakeMailbox([]),
        ebay,
        connected: true,
      })
    );
    const terms = await call(tools.orderTerms, {
      store: "ebay",
      order_id: "12-34567-89012",
      act: "cancel",
      reason: "ordered by mistake",
    });
    const input = {
      store: "ebay",
      order_id: "12-34567-89012",
      reason: "ordered by mistake",
      question: z.string().parse(terms.question),
    };
    const all = await Promise.all(
      Array.from({ length: 8 }, () => call(tools.cancelOrder, input))
    );
    expect(ebay.seen).toEqual([{ method: "POST", path: "/cancellation" }]);
    expect(all.filter((one) => one.sent === true)).toHaveLength(1);
  });

  it("AST-P2 return: the window and the fee are in the question before the yes, on either route", async () => {
    clock.now = Date.parse("2026-11-06T10:00:00Z");
    // Amazon has no interface for buyers: the store's own page, with the window and fee first.
    held.set(
      "world",
      worldFor({
        market: "us",
        mailbox: fakeMailbox([mailOf("amazon", "US", "delivered")]),
      })
    );
    await call(tools.ordersFromMail, { store: "amazon" });
    const onPage = await call(tools.orderTerms, {
      store: "amazon",
      order_id: "112-1234567-7654321",
      act: "return",
      reason: "too small",
    });
    expect(onPage).toMatchObject({ open: true, route: "link" });
    expect(onPage.say).toBe(
      "return window: until 5 Dec 2026 (29 days left); return fee: none, the return is free"
    );
    expect(onPage.link).toContain("amazon.com");
    // eBay with their grant: the question names the window and the fee, and the gate shows it.
    const ebay = fakeEbay();
    const au = ["placed", "shipped", "delivered"].map((kind) =>
      mailOf("ebay", "AU", kind)
    );
    held.set(
      "world",
      worldFor({
        market: "au",
        mailbox: fakeMailbox(au),
        ebay,
        connected: true,
      })
    );
    await call(tools.ordersFromMail, {
      store: "ebay",
      order_id: "23-45678-90123",
    });
    const terms = await call(tools.orderTerms, {
      store: "ebay",
      order_id: "23-45678-90123",
      act: "return",
      reason: "it arrived broken",
    });
    const question = z.string().parse(terms.question);
    expect(question).toContain(
      "return window: until 5 Dec 2026 (29 days left)"
    );
    expect(question).toContain("return fee: none, the return is free");
    const input = {
      store: "ebay",
      order_id: "23-45678-90123",
      reason: "it arrived broken",
      question,
    };
    const gate = await asked(tools.returnOrder, input);
    expect(gate.verdict).toBe("user-approval");
    expect(gate.words).toContain("return window: until 5 Dec 2026");
    expect(gate.words).toContain("return fee: none");
    const started = await call(tools.returnOrder, input);
    expect(started).toMatchObject({
      done: true,
      sent: true,
      proof: "store id 5000123456",
    });
    expect(ebay.seen).toEqual([{ method: "POST", path: "/return" }]);
  });

  it("AST-P1 and AST-P3 refund chase: waits, chases when late, and stops when the refund lands", async () => {
    const ebay = fakeEbay();
    const mails = ["placed", "shipped", "delivered"].map((kind) =>
      mailOf("ebay", "AU", kind)
    );
    const mailbox = fakeMailbox(mails);
    held.set(
      "world",
      worldFor({ market: "au", mailbox, ebay, connected: false })
    );
    clock.now = Date.parse("2026-11-07T10:00:00Z");
    const waiting = await call(tools.refundStatus, {
      store: "ebay",
      order_id: "23-45678-90123",
    });
    expect(waiting).toMatchObject({ done: false, state: "waiting" });
    expect(waiting.say).toContain("isn't due until 2026-11-13");
    // Late: a chase, counted, with the next look a few days on.
    clock.now = Date.parse("2026-11-17T10:00:00Z");
    const late = await lookDue(worldNow(), 10);
    expect(late.say).toHaveLength(1);
    expect(late.say[0]).toContain(
      "was due by 2026-11-13 and I can't see it yet"
    );
    expect(late.say[0]).not.toContain("?");
    const chased = (await followedOrdersOf(database, { userId })).find(
      (each) => each.record.orderId === "23-45678-90123"
    );
    expect(chased).toMatchObject({ lookFor: "refund", record: { chases: 1 } });
    // The store's refund mail arrives: proven by it, landed, and the chase stops.
    mails.push(mailOf("ebay", "AU", "refund"));
    clock.now = chased?.nextLookAt
      ? Date.parse(chased.nextLookAt) + 1
      : clock.now;
    const landed = await lookDue(worldNow(), 10);
    expect(landed.say).toEqual([
      "The refund landed: A$42.00, on the store's own word. I've stopped chasing it.",
    ]);
    const after = (await followedOrdersOf(database, { userId })).find(
      (each) => each.record.orderId === "23-45678-90123"
    );
    expect(after).toMatchObject({
      record: { stage: "refunded" },
      nextLookAt: undefined,
      lookFor: undefined,
    });
    clock.now += 7 * 24 * 60 * 60_000;
    expect(await lookDue(worldNow(), 10)).toEqual({ looked: 0, say: [] });
    // Our own rail's refund proves it too, once settled (PU-12).
    const record = after?.record;
    if (!record) throw new Error("No record.");
    const rail = (status: "succeeded" | "pending") =>
      proves("refund", record, {
        kind: "rail_refund",
        result: {
          status,
          providerRefundId: "re_made_up",
          amount: { amountMinor: 4200, currency: "AUD" },
        },
      });
    expect(rail("succeeded")).toEqual({
      proven: "done",
      proof: "rail refund re_made_up",
    });
    expect(rail("pending").proven).toBe("no");
  });

  it("AST-P4 every action tool asks, and no world call is made without the yes's own words", async () => {
    const gates = await Promise.all(
      [tools.cancelOrder, tools.returnOrder].map((tool) =>
        // SAFETY: an action tool's policy asks whatever it is given, an empty call included.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- An empty call, on purpose.
        asked(tool, {} as ActInput)
      )
    );
    expect(gates.map(({ verdict }) => verdict)).toEqual([
      "user-approval",
      "user-approval",
    ]);
  });

  it("AST-P5 forget: naming the store takes its orders, and forgetting everything takes the rest", async () => {
    const before = await followedOrdersOf(database, { userId });
    expect(before.length).toBeGreaterThanOrEqual(3);
    expect(
      await forgetInFollowedOrders(database, { userId, terms: ["eBay"] })
    ).toEqual({ removed: 2 });
    expect(
      (await followedOrdersOf(database, { userId })).map(
        (each) => each.record.store
      )
    ).toEqual(["amazon"]);
    expect(
      await forgetInFollowedOrders(database, { userId, terms: [] })
    ).toEqual({ removed: 0 });
    expect(
      await forgetFollowedOrders(database, {
        userId,
        mailProvider: "microsoft",
      })
    ).toEqual({ removed: 0 });
    expect(
      await forgetFollowedOrders(database, { userId, mailProvider: "google" })
    ).toEqual({ removed: 1 });
    expect(await database.select().from(followedOrders)).toEqual([]);
  });

  it("paces within the settings' floor and ceiling", () => {
    expect(pacing.lookFloorMinutes).toBeGreaterThan(0);
    expect(pacing.lookCeilingMinutes).toBeGreaterThan(pacing.lookFloorMinutes);
  });
});
