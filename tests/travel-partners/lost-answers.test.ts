/**
 * A travel partner's step whose answer was lost may have gone through (decisions ONP9 and ONP11):
 * the real Duffel adapter, made as the composition makes it (`notedFetch` for its way out,
 * `actingMarked` around it), against a fake of Duffel's test-mode wire that acts on the request and
 * then loses the answer, or answers 503 without acting, or refuses it. A placing, a hold's payment,
 * a change and a cancel each read a lost answer as `connector.outcome_unknown`: the booking is
 * `unclear`, never refused, its receipt says it may have gone and where to look, the partner is asked
 * once, and the desk's later look (`lookAgain`) settles it from the partner's own record. A clear
 * refusal keeps today's refusal. Made-up fares and people; nothing leaves the process.
 */
import { describe, expect, it } from "vitest";
import { createDuffelOrdersPort } from "@adapters/flights/duffel-orders/port";
import { actingMarked, notedFetch } from "@compose/acting-calls";
import type { Traveller } from "@core/ports/booking/offers";
import type { Ctl } from "@core/ports/common";
import { isTravelPartner } from "@core/ports/travel-partner";
import { createTravelDesk } from "@core/travel-partners/lifecycle";
import { travelPartnersSchema } from "@core/travel-partners/settings";
import { travelPartners } from "@config/settings";
import { createFakeDuffelOrders } from "@tests/helpers/fake-duffel-orders";
import { memoryTravelBookings } from "@tests/helpers/travel-bookings";

const ctl: Ctl = { market: "us", signal: new AbortController().signal };
const start = Date.parse("2026-11-20T12:00:00Z");

const ada: Traveller = {
  givenName: "Ada",
  familyName: "Testperson",
  bornOn: "1990-01-01",
  title: "ms",
  gender: "f",
  email: "ada@example.invalid",
  phone: "+15550100123",
};

/**
 * How the request that matters ends: the partner acts and its answer never comes (`lost`), the
 * gateway answers 503 and the partner did nothing (`5xx`), or the partner refuses it (`refused`).
 */
type Ending = "lost" | "5xx" | "refused";

/** The request that matters, by its path, and how it ends; set by a test, read on every request. */
interface LostRequest {
  path?: RegExp;
  ending?: Ending | undefined;
}

const paths = {
  place: /^\/air\/orders$/u,
  pay: /^\/air\/payments$/u,
  change: /^\/air\/order_changes\/[^/]+\/actions\/confirm$/u,
  cancel: /^\/air\/order_cancellations\/[^/]+\/actions\/confirm$/u,
} as const;

function world() {
  const now = () => start;
  const duffel = createFakeDuffelOrders({ now });
  const lose: LostRequest = {};
  const lossy: typeof fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const method = init?.method ?? "GET";
    const { path, ending } = lose;
    if (method !== "POST" || !path?.test(url.pathname) || !ending) {
      return duffel.fetch(input, init);
    }
    if (ending === "refused") {
      return Response.json(
        { errors: [{ code: "invalid_request", type: "validation_error" }] },
        { status: 422 }
      );
    }
    if (ending === "5xx") return new Response(null, { status: 503 });
    // The partner acted; its answer was lost on the way back.
    await duffel.fetch(input, init);
    throw new TypeError("fetch failed");
  };
  const made = actingMarked(
    "flights",
    createDuffelOrdersPort({
      env: { DUFFEL_API_TOKEN: "duffel_test_fake" },
      fetch: notedFetch(lossy),
      now,
      routeFor: () => ({ model: "unused" }),
    })
  );
  if (!isTravelPartner(made)) throw new Error("not a partner");
  const bookings = memoryTravelBookings();
  let ids = 0;
  const desk = createTravelDesk({
    flights: [made],
    stays: [],
    bookings,
    settings: travelPartnersSchema.parse({
      ...travelPartners,
      enabled: true,
      payFromBalance: true,
      partners: {
        ...travelPartners.partners,
        "duffel-orders": { enabled: true, live: false },
      },
    }),
    now,
    newId: () => `trv_${String(++ids)}`,
  });
  const posts = (path: RegExp) =>
    duffel.seen.filter(
      (seen) =>
        seen.method === "POST" && path.test(seen.path.split("?")[0] ?? "")
    ).length;
  return { desk, duffel, lose, posts };
}

type World = ReturnType<typeof world>;

async function placed(
  { desk }: World,
  pick: "hold" | "book",
  key = "yes-place"
) {
  const list = await desk.findFlights(
    { from: "JFK", to: "ORD", departOn: "2026-12-04", adults: 1 },
    ctl
  );
  const offer = list.offers.find((item) =>
    pick === "hold" ? item.holdable : !item.holdable
  );
  if (offer === undefined) throw new Error("no offer");
  const ask = await desk.askToBook(offer, "owner-1", ctl);
  if (!ask.ok) throw new Error(ask.refusal);
  return desk.book(
    {
      ask: ask.value,
      yes: { subject: ask.value.approval.subject },
      ownerRef: "owner-1",
      travellers: [ada],
      idempotencyKey: key,
    },
    ctl
  );
}

async function held(w: World) {
  const result = await placed(w, "hold");
  if (!result.ok) throw new Error(result.refusal);
  return result.value.booking.id;
}

async function paid(w: World, id: string, key = "yes-pay") {
  const ask = await w.desk.askToPayHold(id, "owner-1", ctl);
  if (!ask.ok) throw new Error(ask.refusal);
  return w.desk.payHold(
    {
      ask: ask.value,
      yes: { subject: ask.value.approval.subject },
      ownerRef: "owner-1",
      idempotencyKey: key,
    },
    ctl
  );
}

async function confirmed(w: World) {
  const id = await held(w);
  const pay = await paid(w, id);
  if (!pay.ok || pay.value.booking.status !== "confirmed") {
    throw new Error("not paid");
  }
  return id;
}

async function changed(w: World, id: string) {
  const ask = await w.desk.askToChange(
    id,
    "owner-1",
    { departOn: "2026-12-06" },
    ctl
  );
  if (!ask.ok) throw new Error(ask.refusal);
  return w.desk.change(
    {
      ask: ask.value,
      yes: { subject: ask.value.approval.subject },
      ownerRef: "owner-1",
      idempotencyKey: "yes-change",
    },
    ctl
  );
}

async function cancelled(w: World, id: string) {
  const ask = await w.desk.askToCancel(id, "owner-1", ctl);
  if (!ask.ok) throw new Error(ask.refusal);
  return w.desk.cancel(
    {
      ask: ask.value,
      yes: { subject: ask.value.approval.subject },
      ownerRef: "owner-1",
      idempotencyKey: "yes-cancel",
    },
    ctl
  );
}

/** A step whose answer was lost: unclear, its own receipt, and never refused. */
function expectUnclear(
  result: Awaited<ReturnType<World["desk"]["book"]>>,
  receipt: RegExp
) {
  if (!result.ok) throw new Error(`refused: ${result.refusal}`);
  const { booking } = result.value;
  expect(booking.status).toBe("unclear");
  expect(booking.history.at(-1)).toMatchObject({
    kind: "unproved",
    reason: "connector.outcome_unknown",
  });
  expect(booking.receipts.at(-1)).toMatchObject({ kind: "unclear" });
  expect(booking.receipts.at(-1)?.text).toMatch(receipt);
  expect(booking.receipts.at(-1)?.text).toContain(
    "so it may have. Check Duffel Airways's own page or your email"
  );
  expect(result.value.receipt).toBeUndefined();
  expect(result.value.reminders).toEqual([]);
  return booking;
}

describe("a travel partner's step whose answer was lost (ONP9, ONP11)", () => {
  it("a placing: unclear, sent once, and its order unknown, so no later look can read it", async () => {
    const w = world();
    w.lose.path = paths.place;
    w.lose.ending = "lost";
    const booking = expectUnclear(
      await placed(w, "book"),
      /^I sent the booking for Duffel Airways ZZ 101 but couldn't confirm it went through/u
    );
    // The partner did book it, and was asked once.
    expect(w.duffel.orders.size).toBe(1);
    expect(w.posts(paths.place)).toBe(1);
    expect(booking.order).toBeUndefined();
    expect(await w.desk.lookAgain(booking.id, "owner-1", ctl)).toBeUndefined();
    // The same yes again reads what was written, and asks the partner nothing.
    const again = await placed(w, "book");
    expect(again).toMatchObject({
      ok: true,
      value: { booking: { id: booking.id } },
    });
    expect(w.posts(paths.place)).toBe(1);
  });

  it("a placing the partner refused keeps its refusal", async () => {
    const w = world();
    w.lose.path = paths.place;
    w.lose.ending = "refused";
    expect(await placed(w, "book")).toMatchObject({
      ok: false,
      refusal: "partner_refused",
      code: "flights.status",
      booking: { status: "failed" },
    });
    expect(w.duffel.orders.size).toBe(0);
  });

  it("a hold's payment: unclear, paid once, and the later look reads it paid", async () => {
    const w = world();
    const id = await held(w);
    w.lose.path = paths.pay;
    w.lose.ending = "lost";
    const booking = expectUnclear(
      await paid(w, id),
      /^I sent the payment for Duffel Airways ZZ 101 but couldn't confirm it went through/u
    );
    expect(booking.order).toBeDefined();
    expect(w.posts(paths.pay)).toBe(1);
    // Asked to pay again before anything is read: nothing is paid, and nothing is called unpaid.
    expect(await w.desk.askToPayHold(id, "owner-1", ctl)).toMatchObject({
      ok: false,
      refusal: "not_held",
      booking: { status: "unclear" },
    });
    const looked = await w.desk.lookAgain(id, "owner-1", ctl);
    expect(looked?.booking).toMatchObject({
      status: "confirmed",
      payBy: undefined,
    });
    expect(looked?.booking.history.at(-2)).toMatchObject({
      kind: "read_back",
      reason: "confirmed",
    });
    expect(looked?.receipt).toMatch(/^Booked: Duffel Airways ZZ 101/u);
    expect(looked?.reminders.map((r) => r.kind)).toEqual(["trip_starts"]);
    expect(w.posts(paths.pay)).toBe(1);
  });

  it("a hold's payment the gateway lost without paying: the later look finds it held, to be asked again", async () => {
    const w = world();
    const id = await held(w);
    w.lose.path = paths.pay;
    w.lose.ending = "5xx";
    expectUnclear(await paid(w, id), /^I sent the payment for/u);
    const looked = await w.desk.lookAgain(id, "owner-1", ctl);
    expect(looked?.booking.status).toBe("held");
    expect(looked?.receipt).toMatch(/^Held: Duffel Airways ZZ 101/u);
    expect(looked?.reminders.map((r) => r.kind)).toEqual(["hold_lapses"]);
    // Only their own new ask pays it, on a new yes.
    w.lose.ending = undefined;
    const second = await paid(w, id, "yes-pay-2");
    expect(second).toMatchObject({
      ok: true,
      value: { booking: { status: "confirmed" } },
    });
    // The 503 never reached the partner: the one payment it saw is their second yes's.
    expect(w.posts(paths.pay)).toBe(1);
  });

  it("a hold's payment the partner refused keeps its refusal, and the hold", async () => {
    const w = world();
    const id = await held(w);
    w.lose.path = paths.pay;
    w.lose.ending = "refused";
    expect(await paid(w, id)).toMatchObject({
      ok: false,
      refusal: "partner_refused",
      booking: { status: "held" },
    });
  });

  it("a change: unclear, sent once, and the later look reads the new dates", async () => {
    const w = world();
    const id = await confirmed(w);
    w.lose.path = paths.change;
    w.lose.ending = "lost";
    expectUnclear(
      await changed(w, id),
      /^I sent the change to Duffel Airways ZZ 101 but couldn't confirm it went through/u
    );
    expect(w.posts(paths.change)).toBe(1);
    const looked = await w.desk.lookAgain(id, "owner-1", ctl);
    expect(looked?.booking).toMatchObject({
      status: "confirmed",
      startsAt: "2026-12-06T08:00:00Z",
    });
    expect(looked?.receipt).toMatch(
      /^Booked: Duffel Airways ZZ 101, 2026-12-06 08:00/u
    );
  });

  it("a change the partner refused keeps its refusal, and the booking", async () => {
    const w = world();
    const id = await confirmed(w);
    w.lose.path = paths.change;
    w.lose.ending = "refused";
    expect(await changed(w, id)).toMatchObject({
      ok: false,
      refusal: "partner_refused",
      booking: { status: "confirmed" },
    });
  });

  it("a cancel: unclear, sent once, and the later look reads it cancelled", async () => {
    const w = world();
    const id = await confirmed(w);
    w.lose.path = paths.cancel;
    w.lose.ending = "lost";
    expectUnclear(
      await cancelled(w, id),
      /^I sent the cancellation of Duffel Airways ZZ 101 but couldn't confirm it went through/u
    );
    expect(w.posts(paths.cancel)).toBe(1);
    const looked = await w.desk.lookAgain(id, "owner-1", ctl);
    expect(looked?.booking.status).toBe("cancelled");
    expect(looked?.receipt).toMatch(
      /^Cancelled: Duffel Airways ZZ 101 \(ZZ\d{4}\), as Duffel Airways's own record says\./u
    );
    expect(looked?.reminders).toEqual([]);
  });

  it("a cancel the partner refused keeps its refusal, and the booking", async () => {
    const w = world();
    const id = await confirmed(w);
    w.lose.path = paths.cancel;
    w.lose.ending = "refused";
    expect(await cancelled(w, id)).toMatchObject({
      ok: false,
      refusal: "partner_refused",
      booking: { status: "confirmed" },
    });
  });

  it("the later look settles only an unclear booking, and sends nothing", async () => {
    const w = world();
    const id = await confirmed(w);
    const before = w.duffel.seen.filter(
      (seen) => seen.method === "POST"
    ).length;
    expect(await w.desk.lookAgain(id, "owner-1", ctl)).toBeUndefined();
    expect(await w.desk.lookAgain(id, "someone-else", ctl)).toBeUndefined();
    expect(w.duffel.seen.filter((seen) => seen.method === "POST").length).toBe(
      before
    );
  });
});
