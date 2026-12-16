/**
 * Travel from chat, on fakes (round 3b, W5; BT, decisions WTP1 to WTP5): the chat tools as the
 * model calls them, each yes's question as the framework asks it, over the real Duffel adapter on
 * a fake of Duffel's documented test-mode wire, the real offer store and travel book on a
 * throwaway database. A flight is found, held, paid, booked, changed and cancelled, every question
 * carrying the airline's change and cancel terms; an expired hold is never paid or booked; eight
 * runs of one yes at once reach Duffel once. Made-up people and fares; nothing leaves this process.
 */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { z } from "zod";
import type { ToolContext } from "eve/tools";
import type { Approval } from "eve/tools/approval";
import { createDuffelOrdersPort } from "@adapters/flights/duffel-orders/port";
import { actingMarked, notedFetch } from "@compose/acting-calls";
import { isTravelPartner } from "@core/ports/travel-partner";
import { jsonObjectSchema } from "@core/control-plane/types";
import type { PlannedReminder } from "@core/bookings/reminders";
import { createTravelDesk } from "@core/travel-partners/lifecycle";
import { travelPartnersSchema } from "@core/travel-partners/settings";
import * as Database from "@db";
import { user } from "@db/schema/auth";
import { purchases, spendLimits } from "@db/schema/purchases";
import { DbBookingLedger, DbTravelBookings } from "@db/services/bookings";
import { saveSpendLimits } from "@db/services/purchases";
import { DbTravelOffers } from "@db/services/travel-offers";
import { messagingAuth } from "@agent/lib/messaging/attributes";
import { createFakeDuffelOrders } from "@tests/helpers/fake-duffel-orders";
import { toolContextFor } from "@tests/helpers/tool-context";

const start = Date.parse("2026-11-20T12:00:00Z");
const minute = 60_000;
const hour = 60 * minute;
/** The system's clock, read at each call, so the desk sees the frozen time a test sets. */
const now = () => Date.now();
// Made up at run time, of the length the deployment's key has.
const deploymentKey = Buffer.alloc(32, 7).toString("base64");

interface World {
  desk?: ReturnType<typeof createTravelDesk>;
  /** The desk's own book, which `manage_trip` reads a held booking's airline or hotel from. */
  bookings?: Parameters<typeof createTravelDesk>[0]["bookings"];
  partners?: { flights: readonly unknown[]; stays: readonly unknown[] };
  reminders: { drop: readonly string[]; add: readonly PlannedReminder[] }[];
}
const world = vi.hoisted((): World => ({ reminders: [] }));

vi.mock("@compose/production", async () => {
  const { default: plane } = await import("@config/control-plane");
  return {
    productionComposition: { source: { latest: { plane } } },
    travelDeskFor: () =>
      Promise.resolve(
        world.desk ? { desk: world.desk, partners: world.partners } : undefined
      ),
    travelBookingsBook: () => Promise.resolve(world.bookings),
  };
});
vi.mock("@agent/lib/turn-stack", () => ({
  turnStack: () =>
    Promise.resolve({
      routing: { market: "us" },
      stack: {
        flights: {
          search: () =>
            Promise.resolve({ offers: [], partial: false, attributions: [] }),
        },
      },
      ctl: () => ({ market: "us", signal: new AbortController().signal }),
    }),
}));
vi.mock("@agent/lib/commerce/options", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  showOptions: (
    _context: ToolContext,
    input: { found: { offers: object[] } }
  ) =>
    Promise.resolve({
      view: { offers: input.found.offers },
      extremes: {},
      pick: undefined,
      shown: true,
      text: "",
    }),
}));
vi.mock("@db/services/installation-secrets", () => ({
  getInstallationSecrets: () =>
    Promise.resolve({
      betterAuthSecret: "b".repeat(32),
      secretEncryptionKey: Buffer.alloc(32, 7).toString("base64"),
    }),
}));
vi.mock("@agent/lib/bookings/desk", () => ({
  bookingReminders:
    () =>
    (change: { drop: readonly string[]; add: readonly PlannedReminder[] }) => {
      world.reminders.push(change);
      return Promise.resolve();
    },
}));
vi.mock("@agent/lib/schedules/tools", () => ({
  scheduleOwner: () => ({
    conversation: { conversationChannel: "telegram", conversationId: "thread" },
    scope: { userId: "better-auth:chat-person", workspaceId: "w" },
  }),
}));
vi.mock("@agent/lib/circles/approvals", () => ({
  secondYesFor: () => Promise.resolve({ outcome: "clear" }),
  secondYesNote: () => "",
}));
vi.mock("@agent/lib/messaging/dataflow", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  noteFlowPartner: () => Promise.resolve(),
}));

const booking = await import("@agent/tools/booking");
const trips = await import("@agent/tools/travel_desk");
const { refusalWords, sweepTravelHolds } =
  await import("@agent/lib/travel/trips");

const auth = {
  current: messagingAuth({
    userId: "chat-person",
    channel: "simulator",
    conversationId: "conversation",
    conversation: { channel: "simulator", conversationId: "thread" },
    market: "us",
    route: "tools",
    turnKey: "travel-turn",
    inboundId: 1n,
    subjectHash: "feedfacefeedface",
  }),
  initiator: null,
};

const client = new PGlite();
const database = drizzle(client);
beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
  // The round's one migration adds this table; the same statement, until then.
  await client.exec(travelOffersSql);
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
  await database
    .insert(user)
    .values({ id: "chat-person", name: "n", email: "p@channel.invalid" });
}, 60_000);
afterAll(async () => {
  await client.close();
});

const travelOffersSql = `CREATE TABLE IF NOT EXISTS "travel_offers" (
  "id" text PRIMARY KEY NOT NULL,
  "user_id" text NOT NULL REFERENCES "user"("id") ON DELETE cascade,
  "kind" text NOT NULL,
  "conversation_id" text NOT NULL,
  "sealed_body" text NOT NULL,
  "expires_at" timestamp (3) with time zone NOT NULL,
  "created_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
CREATE INDEX IF NOT EXISTS "travel_offers_user_idx" ON "travel_offers" ("user_id");
CREATE INDEX IF NOT EXISTS "travel_offers_expires_idx" ON "travel_offers" ("expires_at");`;

/**
 * One clock for the desk, the chat tools and the stores: the system's own, frozen at `start`. The
 * desk once had a clock of its own while the tools and the offer store read the real one, so every
 * test failed once the real day passed `start` by the 30 minutes a yes holds (the gate,
 * 2026-11-20; decision JF1). A test moves time with `vi.setSystemTime`.
 */
/**
 * A request that matters, by its path, whose answer is lost after Duffel acted on it (`lost`) or
 * refused before it did (`refused`); set by a test, read on every request.
 */
interface LostRequest {
  path?: RegExp;
  ending?: "lost" | "refused";
}

function fresh(options: { readonly payFromBalance?: boolean } = {}) {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(start);
  const duffel = createFakeDuffelOrders({ now });
  const lose: LostRequest = {};
  const lossy: typeof fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (
      init?.method !== "POST" ||
      lose.ending === undefined ||
      lose.path?.test(url.pathname) !== true
    ) {
      return duffel.fetch(input, init);
    }
    if (lose.ending === "refused") {
      return Response.json(
        { errors: [{ code: "invalid_request", type: "validation_error" }] },
        { status: 422 }
      );
    }
    await duffel.fetch(input, init);
    throw new TypeError("fetch failed");
  };
  // Made as the composition makes it: its way out noted, its calls that act marked (ONP9, ONP11).
  const port = actingMarked(
    "flights",
    createDuffelOrdersPort(
      {
        env: { DUFFEL_API_TOKEN: `duffel_test_${"f".repeat(8)}` },
        fetch: notedFetch(lossy),
        now,
        routeFor: () => ({ model: "unused" }),
      },
      { allowLive: false }
    )
  );
  if (!isTravelPartner(port)) throw new Error("not a partner");
  let ids = 0;
  world.partners = { flights: [port], stays: [] };
  world.reminders = [];
  const bookings = new DbTravelBookings(database, deploymentKey);
  world.bookings = bookings;
  world.desk = createTravelDesk({
    flights: [port],
    stays: [],
    bookings,
    // The desk's own switches with Duffel's test mode on, as only a test may have them.
    settings: travelPartnersSchema.parse({
      enabled: true,
      partners: {
        "duffel-orders": { enabled: true, live: false },
        amadeus: { enabled: false, live: false },
        "expedia-rapid": { enabled: false, live: false },
        "booking-demand": { enabled: false, live: false },
      },
      payFromBalance: options.payFromBalance ?? true,
      yesMinutes: 30,
      holdMarginMinutes: 10,
    }),
    now,
    newId: () =>
      `trv_${String(start)}_${String(++ids)}_${Math.random().toString(36).slice(2, 8)}`,
  });
  return { duffel, lose };
}

beforeEach(() => {
  world.desk = undefined;
});
afterEach(() => {
  vi.useRealTimers();
});

interface ChatTool<TInput> {
  readonly execute?:
    | ((input: TInput, ctx: ToolContext) => Promise<object> | object)
    | undefined;
  readonly approval?: Approval<TInput> | undefined;
}

async function call<TInput>(
  tool: ChatTool<TInput>,
  input: TInput,
  callId: string
) {
  const answer = await tool.execute?.(input, toolContextFor({ auth, callId }));
  return jsonObjectSchema.parse(JSON.parse(JSON.stringify(answer ?? {})));
}

/** What the gate answers and the words it asks with, as the framework would ask them. */
async function asked<TInput>(
  tool: ChatTool<TInput>,
  input: TInput,
  callId: string
) {
  const { approval } = tool;
  if (approval === undefined || !("request" in approval)) {
    throw new Error("This tool asks nothing.");
  }
  const ask = {
    session: { auth, id: "session" },
    toolName: "travel",
    toolInput: input,
    callId,
    abortSignal: new AbortController().signal,
  };
  // SAFETY: a policy reads only the session, input and call id, which this call carries.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- What a policy reads.
  const verdict = await approval.request(ask as never);
  return {
    verdict,
    words: approval.prompt?.({ callId, input, toolName: "travel" }) ?? "",
  };
}

const text = z.string();
const options = z.array(
  z.looseObject({
    id: z.string(),
    bookable_here: z.boolean(),
    price: z.unknown(),
  })
);

const ada = {
  given_name: "Ada",
  family_name: "Testperson",
  born_on: "1990-01-01",
  title: "ms" as const,
  gender: "f" as const,
  email: "ada@example.invalid",
  phone: "+15550100123",
};

/** Search as the model does, and take the partner's offer the test wants. */
async function found(pick: (offer: { id: string }) => boolean, callId: string) {
  const answer = await call(
    booking.searchFlights,
    {
      from: "JFK",
      to: "ORD",
      depart_on: "2026-12-04",
      adults: 1,
      prefer: "none",
    },
    callId
  );
  const listed = options.parse(answer.options);
  expect(listed.length).toBeGreaterThan(0);
  expect(listed.every((offer) => offer.bookable_here)).toBe(true);
  const offer = listed.find(pick);
  if (offer === undefined) throw new Error("no such offer");
  return offer;
}

/** The book_travel call the model makes for a kept offer: its own words, which the desk ignores. */
function bookCall(offerId: string) {
  return {
    kind: "flight" as const,
    offer_id: offerId,
    what: "a flight to Chicago",
    supplier: "Some airline",
    amount_minor: 1,
    currency: "USD",
    first_day: "2026-12-04",
    last_day: "2026-12-04",
    terms: "Words a model wrote",
    travellers: [ada],
  };
}

describe("a flight's whole life from chat, through the travel desk (BT, WTP1 to WTP4)", () => {
  it("holds, pays, changes and cancels, each yes asked with the airline's own terms", async () => {
    const { duffel } = fresh();
    const holdable = await found(
      (offer) => duffel.offers.get(offer.id)?.instant === false,
      "c-search"
    );

    // Hold: the question is the desk's, from the partner's fare read again, every term in it.
    const hold = await asked(
      booking.bookTravel,
      bookCall(holdable.id),
      "c-hold"
    );
    expect(hold.verdict).toBe("user-approval");
    expect(hold.words).toContain(
      "Hold Duffel Airways ZZ 101 with Duffel Airways at $199.00?"
    );
    expect(hold.words).toContain("Cancelling costs $50.00.");
    expect(hold.words).toContain(
      "Changes cost $25.00, plus any difference in price"
    );
    expect(hold.words).toContain("This is a test booking");
    expect(hold.words).not.toContain("Words a model wrote");
    const held = await call(
      booking.bookTravel,
      bookCall(holdable.id),
      "c-hold"
    );
    expect(held).toMatchObject({ booked: true, status: "held" });
    const bookingId = text.parse(held.booking_id);
    expect(text.parse(held.receipt)).toMatch(/^Held: Duffel Airways ZZ 101/u);
    expect(world.reminders.at(-1)?.add.map((r) => r.key)).toEqual([
      `${bookingId}|travel:hold_lapses`,
    ]);

    // Pay the hold: asked with the total the partner's record holds now and the lapse.
    const pay = await asked(
      trips.manageTrip,
      { action: "pay_hold" as const, booking: bookingId },
      "c-pay"
    );
    expect(pay.verdict).toBe("user-approval");
    expect(pay.words).toContain(
      "Pay $199.00 now to keep Duffel Airways ZZ 101"
    );
    const paid = await call(
      trips.manageTrip,
      { action: "pay_hold" as const, booking: bookingId },
      "c-pay"
    );
    expect(paid).toMatchObject({ done: true, status: "confirmed" });
    expect(
      duffel.seen.filter((seen) => seen.path === "/air/payments")
    ).toHaveLength(1);

    // Change: the fee, the difference and the new total are in the question.
    const move = {
      action: "change" as const,
      booking: bookingId,
      depart_on: "2026-12-06",
    };
    const change = await asked(trips.manageTrip, move, "c-change");
    expect(change.words).toContain("to 2026-12-06?");
    expect(change.words).toContain(
      "The change fee is $25.00, and you pay $55.00 more."
    );
    expect(change.words).toContain("New total $254.00.");
    const changed = await call(trips.manageTrip, move, "c-change");
    expect(changed).toMatchObject({ done: true, status: "confirmed" });
    expect(text.parse(changed.receipt)).toMatch(
      /^Changed: Duffel Airways ZZ 101, now 2026-12-06/u
    );

    // Cancel: what comes back, and where, before the yes; the reminders go.
    const cancel = await asked(
      trips.manageTrip,
      { action: "cancel" as const, booking: bookingId },
      "c-cancel"
    );
    expect(cancel.words).toContain("You get $204.00 back, to balance.");
    const cancelled = await call(
      trips.manageTrip,
      { action: "cancel" as const, booking: bookingId },
      "c-cancel"
    );
    expect(cancelled).toMatchObject({ done: true, status: "cancelled" });
    expect(world.reminders.at(-1)?.drop).toContain(
      `${bookingId}|travel:trip_starts`
    );
    expect(world.reminders.at(-1)?.add).toEqual([]);

    // The receipt reads back from the record, and showing it asks nothing.
    const receipt = await asked(
      trips.manageTrip,
      { action: "receipt" as const, booking: bookingId },
      "c-receipt"
    );
    expect(receipt.verdict).toBe("not-applicable");
    const shown = await call(
      trips.manageTrip,
      { action: "receipt" as const, booking: bookingId },
      "c-receipt"
    );
    expect(text.parse(shown.receipt)).toMatch(
      /^Cancelled: Duffel Airways ZZ 101/u
    );

    // And "my bookings" has it, through the bridge to the booking ledger.
    expect(await new DbBookingLedger(database).record(bookingId)).toMatchObject(
      {
        status: "cancelled",
        via: "duffel-orders",
      }
    );
  });

  // Finding 36 (cold audit, 2026-11-18): paying a held fare neither read their spend limits nor
  // counted against them, while "a limit only ever stops a purchase".
  it("pays no hold past their spend limit, and a hold paid counts against it", async () => {
    try {
      const { duffel } = fresh();
      const holdable = await found(
        (offer) => duffel.offers.get(offer.id)?.instant === false,
        "c-search-limit"
      );
      await asked(booking.bookTravel, bookCall(holdable.id), "c-hold-limit");
      const held = await call(
        booking.bookTravel,
        bookCall(holdable.id),
        "c-hold-limit"
      );
      const bookingId = text.parse(held.booking_id);
      await saveSpendLimits(database, "chat-person", {
        currency: "USD",
        perPurchaseMinor: 10_000,
      });
      const payHold = { action: "pay_hold" as const, booking: bookingId };
      await asked(trips.manageTrip, payHold, "c-pay-limit");
      const stopped = await call(trips.manageTrip, payHold, "c-pay-limit");
      expect(stopped).toMatchObject({ done: false, why: "spend_limit" });
      expect(
        duffel.seen.filter((seen) => seen.path === "/air/payments")
      ).toHaveLength(0);
      await database.delete(spendLimits);
      await asked(trips.manageTrip, payHold, "c-pay-ok");
      const paid = await call(trips.manageTrip, payHold, "c-pay-ok");
      expect(paid).toMatchObject({ done: true, status: "confirmed" });
      const kept = await database.select().from(purchases);
      expect(
        kept.map((row) => [row.amountMinor, row.currency, row.status])
      ).toContainEqual([19_900, "USD", "paid"]);
    } finally {
      await database.delete(spendLimits);
      await database.delete(purchases);
    }
  });

  it("books an instant fare on one yes to the airline's terms", async () => {
    const { duffel } = fresh();
    const instant = await found(
      (offer) => duffel.offers.get(offer.id)?.instant === true,
      "i-search"
    );
    const ask = await asked(booking.bookTravel, bookCall(instant.id), "i-book");
    expect(ask.words).toMatch(/^Book Duffel Airways/u);
    expect(ask.words).toContain(
      "Non-refundable: cancelling gets nothing back."
    );
    expect(ask.words).toContain("treat it as unchangeable");
    // Who travels, and what the airline gets of theirs, as the direct path says (cold audit 242).
    expect(ask.words).toContain(`${ada.given_name} ${ada.family_name}`);
    expect(ask.words).toContain("gets their names");
    const booked = await call(
      booking.bookTravel,
      bookCall(instant.id),
      "i-book"
    );
    expect(booked).toMatchObject({ booked: true, status: "confirmed" });
  });

  it("acts on nothing a yes was not asked for: an offer never shown, or a call never asked", async () => {
    const { duffel } = fresh();
    const offer = await found(() => true, "n-search");
    // Asked, but executed under another call id: that call's yes was never asked with these terms.
    await asked(booking.bookTravel, bookCall(offer.id), "n-asked");
    const other = await call(booking.bookTravel, bookCall(offer.id), "n-other");
    expect(other).toMatchObject({ booked: false });
    expect(
      duffel.seen.filter((seen) => seen.path === "/air/orders")
    ).toHaveLength(0);
  });
});

describe("an expired hold (TV2-7, WTP4)", () => {
  it("is never paid or booked, from chat or by the sweep, and its reminders go", async () => {
    const { duffel } = fresh();
    const holdable = await found(
      (offer) => duffel.offers.get(offer.id)?.instant === false,
      "e-search"
    );
    await asked(booking.bookTravel, bookCall(holdable.id), "e-hold");
    const held = await call(
      booking.bookTravel,
      bookCall(holdable.id),
      "e-hold"
    );
    const bookingId = text.parse(held.booking_id);

    // Asked in time, the yes given after the hold lapsed: nothing is paid.
    await asked(
      trips.manageTrip,
      { action: "pay_hold" as const, booking: bookingId },
      "e-pay"
    );
    vi.setSystemTime(start + 6 * hour + minute);
    const late = await call(
      trips.manageTrip,
      { action: "pay_hold" as const, booking: bookingId },
      "e-pay"
    );
    expect(late).toMatchObject({ done: false });
    expect(text.parse(late.say)).toMatch(/lapsed|nothing was done/iu);

    // Asked after: the question is never put, and the hold is marked lapsed.
    const again = await asked(
      trips.manageTrip,
      { action: "pay_hold" as const, booking: bookingId },
      "e-pay-2"
    );
    expect(again.verdict).toMatchObject({ type: "denied" });
    expect(JSON.stringify(again.verdict)).toContain("The hold lapsed");
    expect(
      duffel.seen.filter((seen) => seen.path === "/air/payments")
    ).toHaveLength(0);

    // The sweep finds no hold left to lapse; a fresh one past its time it marks and clears.
    const second = await found(
      (offer) => duffel.offers.get(offer.id)?.instant === false,
      "e-search-2"
    );
    vi.setSystemTime(start);
    await asked(booking.bookTravel, bookCall(second.id), "e-hold-2");
    const heldTwo = await call(
      booking.bookTravel,
      bookCall(second.id),
      "e-hold-2"
    );
    const secondId = text.parse(heldTwo.booking_id);
    vi.setSystemTime(start + 7 * hour);
    world.reminders = [];
    const store = new DbTravelOffers(database, deploymentKey);
    const swept = await sweepTravelHolds(world.desk, store, Date.now());
    expect(swept.lapsed).toBeGreaterThanOrEqual(1);
    expect(
      world.reminders.some((change) =>
        change.drop.includes(`${secondId}|travel:hold_lapses`)
      )
    ).toBe(true);
    const ledger = await world.desk?.receiptOf(secondId, "chat-person");
    expect(ledger).toMatch(/^Held/u);
    const pay = await asked(
      trips.manageTrip,
      { action: "pay_hold" as const, booking: secondId },
      "e-pay-3"
    );
    expect(pay.verdict).toMatchObject({ type: "denied" });
    expect(
      duffel.seen.filter((seen) => seen.path === "/air/payments")
    ).toHaveLength(0);
  });
});

describe("eight runs of one yes at once (F2Y7d, WTP3)", () => {
  it("hold once with Duffel, and each later step once", async () => {
    const { duffel } = fresh();
    const holdable = await found(
      (offer) => duffel.offers.get(offer.id)?.instant === false,
      "r-search"
    );
    await asked(booking.bookTravel, bookCall(holdable.id), "r-hold");
    const runs = await Promise.all(
      Array.from({ length: 8 }, () =>
        call(booking.bookTravel, bookCall(holdable.id), "r-hold")
      )
    );
    expect(
      duffel.seen.filter(
        (seen) => seen.method === "POST" && seen.path === "/air/orders"
      )
    ).toHaveLength(1);
    const ids = new Set(runs.map((run) => run.booking_id).filter(Boolean));
    expect(ids.size).toBe(1);
    const bookingId = text.parse([...ids][0]);
    await asked(
      trips.manageTrip,
      { action: "pay_hold" as const, booking: bookingId },
      "r-pay"
    );
    await Promise.all(
      Array.from({ length: 8 }, () =>
        call(
          trips.manageTrip,
          { action: "pay_hold" as const, booking: bookingId },
          "r-pay"
        )
      )
    );
    expect(
      duffel.seen.filter((seen) => seen.path === "/air/payments")
    ).toHaveLength(1);
    await asked(
      trips.manageTrip,
      { action: "cancel" as const, booking: bookingId },
      "r-cancel"
    );
    await Promise.all(
      Array.from({ length: 8 }, () =>
        call(
          trips.manageTrip,
          { action: "cancel" as const, booking: bookingId },
          "r-cancel"
        )
      )
    );
    expect(
      duffel.seen.filter(
        (seen) =>
          seen.path.startsWith("/air/order_cancellations") &&
          seen.path.endsWith("/actions/confirm")
      )
    ).toHaveLength(1);
  });
});

/** How many requests that could change something reached Duffel on that path. */
const posts = (duffel: ReturnType<typeof fresh>["duffel"], path: RegExp) =>
  duffel.seen.filter(
    (seen) => seen.method === "POST" && path.test(seen.path.split("?")[0] ?? "")
  ).length;

describe("a step whose answer was lost from chat (ONP9, ONP11)", () => {
  const paths = {
    place: /^\/air\/orders$/u,
    pay: /^\/air\/payments$/u,
    change: /^\/air\/order_changes\/[^/]+\/actions\/confirm$/u,
    cancel: /^\/air\/order_cancellations\/[^/]+\/actions\/confirm$/u,
  };

  /** A fare held from chat, and its booking's id. */
  async function heldFare(
    duffel: ReturnType<typeof fresh>["duffel"],
    tag: string
  ) {
    const holdable = await found(
      (offer) => duffel.offers.get(offer.id)?.instant === false,
      `${tag}-search`
    );
    await asked(booking.bookTravel, bookCall(holdable.id), `${tag}-hold`);
    const held = await call(
      booking.bookTravel,
      bookCall(holdable.id),
      `${tag}-hold`
    );
    expect(held).toMatchObject({ booked: true, status: "held" });
    return text.parse(held.booking_id);
  }

  async function step(
    input: Parameters<NonNullable<typeof trips.manageTrip.execute>>[0],
    callId: string
  ) {
    const ask = await asked(trips.manageTrip, input, callId);
    expect(ask.verdict).toBe("user-approval");
    return call(trips.manageTrip, input, callId);
  }

  it("a booking: it may have been booked, check the airline's own page, never tried again", async () => {
    const { duffel, lose } = fresh();
    const instant = await found(
      (offer) => duffel.offers.get(offer.id)?.instant === true,
      "l-search"
    );
    lose.path = paths.place;
    lose.ending = "lost";
    await asked(booking.bookTravel, bookCall(instant.id), "l-book");
    const answer = await call(
      booking.bookTravel,
      bookCall(instant.id),
      "l-book"
    );
    expect(answer).toMatchObject({ booked: false, status: "unclear" });
    const say = text.parse(answer.say);
    expect(say).toContain(
      "I couldn't confirm the booking went through, so it may have."
    );
    expect(say).toContain("airline's or hotel's own page or their email");
    expect(say).toContain("never try it again unless they ask");
    expect(say).not.toMatch(/nothing was done|didn't go through/iu);
    expect(posts(duffel, paths.place)).toBe(1);
    expect(duffel.orders.size).toBe(1);
  });

  it("a booking the airline refused: today's line", async () => {
    const { duffel, lose } = fresh();
    const instant = await found(
      (offer) => duffel.offers.get(offer.id)?.instant === true,
      "r-search-b"
    );
    lose.path = paths.place;
    lose.ending = "refused";
    await asked(booking.bookTravel, bookCall(instant.id), "r-book");
    const answer = await call(
      booking.bookTravel,
      bookCall(instant.id),
      "r-book"
    );
    expect(answer).toMatchObject({ booked: false, why: "partner_refused" });
    expect(text.parse(answer.message)).toBe(
      "It didn't go through, and nothing was done. Say so plainly."
    );
  });

  it("a hold's payment: it may have been paid, and a later look reads it paid", async () => {
    const { duffel, lose } = fresh();
    const bookingId = await heldFare(duffel, "lp");
    lose.path = paths.pay;
    lose.ending = "lost";
    const pay = { action: "pay_hold" as const, booking: bookingId };
    const answer = await step(pay, "lp-pay");
    expect(answer).toMatchObject({ done: false, status: "unclear" });
    expect(text.parse(answer.say)).toContain(
      "I couldn't confirm the payment went through, so it may have."
    );
    expect(text.parse(answer.say)).toContain(
      "Never say it is paid or that nothing was paid, and never try it again unless they ask."
    );
    expect(text.parse(answer.receipt)).toMatch(/^I sent the payment for/u);
    // Its hold's reminder (which offers to pay) is gone: it may already be paid.
    expect(world.reminders.at(-1)?.add).toEqual([]);
    expect(posts(duffel, paths.pay)).toBe(1);
    // Refused while it is still unclear, it is never called unpaid or not theirs.
    const unclear = await world.bookings?.get(bookingId);
    expect(unclear?.status).toBe("unclear");
    expect(
      refusalWords({ ok: false, refusal: "not_held", booking: unclear })
    ).toBe(
      "That booking's last step may already have gone through, and the airline's or hotel's own record doesn't say yet, so nothing was done. They should check its own page or their email."
    );
    // Asked to see it: the desk reads the airline's own record, and it is paid.
    const shown = await call(
      trips.manageTrip,
      { action: "receipt" as const, booking: bookingId },
      "lp-receipt"
    );
    expect(text.parse(shown.receipt)).toMatch(
      /^Booked: Duffel Airways ZZ 101/u
    );
    expect(await new DbBookingLedger(database).record(bookingId)).toMatchObject(
      {
        status: "confirmed",
      }
    );
    expect(world.reminders.at(-1)?.add.map((r) => r.key)).toEqual([
      `${bookingId}|travel:trip_starts`,
    ]);
    expect(posts(duffel, paths.pay)).toBe(1);
  });

  it("a hold's payment the airline refused: today's line, and the hold stands", async () => {
    const { duffel, lose } = fresh();
    const bookingId = await heldFare(duffel, "rp");
    lose.path = paths.pay;
    lose.ending = "refused";
    const answer = await step(
      { action: "pay_hold" as const, booking: bookingId },
      "rp-pay"
    );
    expect(answer).toMatchObject({ done: false, why: "partner_refused" });
    expect(text.parse(answer.say)).toBe(
      "It didn't go through, and nothing was done. Say so plainly."
    );
  });

  it("a change and a cancel: each may have gone, in its own words; a refusal keeps today's", async () => {
    const { duffel, lose } = fresh();
    const bookingId = await heldFare(duffel, "lc");
    expect(
      await step({ action: "pay_hold" as const, booking: bookingId }, "lc-pay")
    ).toMatchObject({ done: true, status: "confirmed" });
    const move = {
      action: "change" as const,
      booking: bookingId,
      depart_on: "2026-12-06",
    };

    lose.path = paths.change;
    lose.ending = "refused";
    const refused = await step(move, "lc-change-refused");
    expect(refused).toMatchObject({ done: false, why: "partner_refused" });
    expect(text.parse(refused.say)).toBe(
      "It didn't go through, and nothing was done. Say so plainly."
    );

    lose.ending = "lost";
    const changed = await step(move, "lc-change");
    expect(changed).toMatchObject({ done: false, status: "unclear" });
    expect(text.parse(changed.say)).toContain(
      "I couldn't confirm the change went through, so it may have."
    );
    expect(posts(duffel, paths.change)).toBe(1);

    // Asked to cancel: the desk reads the record first, so the question stands on the new dates.
    lose.path = paths.cancel;
    const cancelled = await step(
      { action: "cancel" as const, booking: bookingId },
      "lc-cancel"
    );
    expect(await new DbBookingLedger(database).record(bookingId)).toMatchObject(
      {
        at: "2026-12-06T08:00",
      }
    );
    expect(cancelled).toMatchObject({ done: false, status: "unclear" });
    expect(text.parse(cancelled.say)).toContain(
      "I couldn't confirm the cancellation went through, so it may have."
    );
    expect(text.parse(cancelled.say)).toContain(
      "before booking anything in its place"
    );
    expect(posts(duffel, paths.cancel)).toBe(1);

    // A later look reads it cancelled.
    const shown = await call(
      trips.manageTrip,
      { action: "receipt" as const, booking: bookingId },
      "lc-receipt"
    );
    expect(text.parse(shown.receipt)).toMatch(
      /^Cancelled: Duffel Airways ZZ 101/u
    );
  });
});
