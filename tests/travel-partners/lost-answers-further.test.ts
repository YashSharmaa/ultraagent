/**
 * A travel partner's step whose answer was lost, beyond the placing and Duffel's own losses in
 * `lost-answers.test.ts` (ONP11): a stay partner (Booking.com Demand) whose cancel or change acted
 * and lost its answer, or was never done, or was refused; and a hold Duffel took the payment for
 * whose read of the order after it failed, which is unclear, never refused (the read-after rule in
 * `compose/acting-calls.ts`). Each adapter is made as the gate makes it (`notedFetch` for its way
 * out, `actingMarked` around it), against its fake. Made-up hotels and people.
 */
import { describe, expect, it } from "vitest";
import { createBookingDemandPort } from "@adapters/stays/booking-demand/port";
import { createDuffelOrdersPort } from "@adapters/flights/duffel-orders/port";
import { actingMarked, notedFetch } from "@compose/acting-calls";
import type { Traveller } from "@core/ports/booking/offers";
import type { Ctl } from "@core/ports/common";
import { isTravelPartner } from "@core/ports/travel-partner";
import { createTravelDesk } from "@core/travel-partners/lifecycle";
import { travelPartnersSchema } from "@core/travel-partners/settings";
import { travelPartners } from "@config/settings";
import { createFakeBookingDemand } from "@tests/helpers/fake-booking-demand";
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

/** How one request ends, set by a test and read on every request: its own answer where undefined. */
interface Rule {
  on?:
    | ((
        path: string,
        method: string,
        pass: () => Promise<Response>
      ) => Promise<Response> | undefined)
    | undefined;
}

function world() {
  const now = () => start;
  const demand = createFakeBookingDemand({
    now,
    apiKey: "demand-test-key",
    affiliateId: "123456",
    payAtProperty: true,
  });
  const duffel = createFakeDuffelOrders({ now });
  const rule: Rule = {};
  const via =
    (inner: typeof fetch): typeof fetch =>
    async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      const pass = () => inner(input, init);
      const hit = rule.on?.(url.pathname, init?.method ?? "GET", pass);
      return hit ?? pass();
    };
  const stay = actingMarked(
    "stays",
    createBookingDemandPort({
      env: {
        BOOKING_DEMAND_API_KEY: "demand-test-key",
        BOOKING_DEMAND_AFFILIATE_ID: "123456",
      },
      fetch: notedFetch(via(demand.fetch)),
      now,
      routeFor: () => ({ model: "unused" }),
    })
  );
  const flight = actingMarked(
    "flights",
    createDuffelOrdersPort({
      env: { DUFFEL_API_TOKEN: "duffel_test_fake" },
      fetch: notedFetch(via(duffel.fetch)),
      now,
      routeFor: () => ({ model: "unused" }),
    })
  );
  if (!isTravelPartner(stay) || !isTravelPartner(flight))
    throw new Error("not a partner");
  let ids = 0;
  const desk = createTravelDesk({
    flights: [flight],
    stays: [stay],
    bookings: memoryTravelBookings(),
    settings: travelPartnersSchema.parse({
      ...travelPartners,
      enabled: true,
      payFromBalance: true,
      partners: {
        ...travelPartners.partners,
        "duffel-orders": { enabled: true, live: false },
        "booking-demand": { enabled: true, live: false },
      },
    }),
    now,
    newId: () => `trv_${String(++ids)}`,
  });
  return { desk, demand, duffel, rule };
}

type W = ReturnType<typeof world>;

async function stayBooked(w: W) {
  const list = await w.desk.findStays(
    {
      near: "Harbour",
      point: { latitude: 40.7, longitude: -74 },
      checkIn: "2026-12-10",
      checkOut: "2026-12-12",
      guests: 2,
      rooms: 1,
    },
    ctl
  );
  const offer = list.offers.find((o) => o.partner === "booking-demand");
  if (!offer) throw new Error("no offer");
  const ask = await w.desk.askToBook(offer, "o1", ctl);
  if (!ask.ok) throw new Error(ask.refusal);
  const r = await w.desk.book(
    {
      ask: ask.value,
      yes: { subject: ask.value.approval.subject },
      ownerRef: "o1",
      travellers: [ada],
      idempotencyKey: "k-book",
    },
    ctl
  );
  if (!r.ok || r.value.booking.status !== "confirmed")
    throw new Error("not booked");
  return r.value.booking.id;
}

async function cancelWith(w: W, id: string, key: string) {
  const ask = await w.desk.askToCancel(id, "o1", ctl);
  if (!ask.ok) throw new Error(ask.refusal);
  return w.desk.cancel(
    {
      ask: ask.value,
      yes: { subject: ask.value.approval.subject },
      ownerRef: "o1",
      idempotencyKey: key,
    },
    ctl
  );
}

const posts = (w: W, p: string) =>
  w.demand.seen.filter((s) => s.path.endsWith(p)).length;

describe("a travel partner's step whose answer was lost, further (ONP11)", () => {
  it("a stay's cancel that acted and lost its answer is unclear, never sent again, and the look reads it cancelled", async () => {
    const w = world();
    const id = await stayBooked(w);
    w.rule.on = (path, _m, pass) =>
      path.endsWith("/orders/cancel")
        ? pass().then(() => {
            throw new TypeError("fetch failed");
          })
        : undefined;
    const r = await cancelWith(w, id, "k-cancel");
    if (!r.ok) throw new Error(`refused ${r.refusal}`);
    expect(r.value.booking.status).toBe("unclear");
    expect(r.value.booking.receipts.at(-1)?.text).toMatch(
      /^I sent the cancellation of .* so it may have\./u
    );
    // The same yes again reads what was written, and sends nothing.
    await cancelWith(w, id, "k-cancel").catch(() => undefined);
    expect(posts(w, "/orders/cancel")).toBe(1);
    w.rule.on = undefined;
    const looked = await w.desk.lookAgain(id, "o1", ctl);
    expect(looked?.booking.status).toBe("cancelled");
    expect(posts(w, "/orders/cancel")).toBe(1);
  });

  it("a stay's change answered 200 but unreadable (it acted) is unclear, and the look reads the new dates", async () => {
    const w = world();
    const id = await stayBooked(w);
    w.rule.on = (path, _m, pass) =>
      path.endsWith("/orders/modify")
        ? pass().then(() => new Response("<html>oops</html>", { status: 200 }))
        : undefined;
    const ask = await w.desk.askToChange(
      id,
      "o1",
      { checkIn: "2026-12-11", checkOut: "2026-12-13" },
      ctl
    );
    if (!ask.ok) throw new Error(ask.refusal);
    const r = await w.desk.change(
      {
        ask: ask.value,
        yes: { subject: ask.value.approval.subject },
        ownerRef: "o1",
        idempotencyKey: "k-change",
      },
      ctl
    );
    if (!r.ok) throw new Error(`refused ${r.refusal}`);
    expect(r.value.booking.status).toBe("unclear");
    expect(r.value.booking.history.at(-1)).toMatchObject({
      kind: "unproved",
      reason: "connector.outcome_unknown",
    });
    w.rule.on = undefined;
    const looked = await w.desk.lookAgain(id, "o1", ctl);
    expect(looked?.booking).toMatchObject({
      status: "confirmed",
      startsAt: "2026-12-11",
    });
  });

  it("a stay's cancel the gateway 503'd (not done): the look reads it booked, and only a new yes cancels", async () => {
    const w = world();
    const id = await stayBooked(w);
    w.rule.on = (path) =>
      path.endsWith("/orders/cancel")
        ? Promise.resolve(new Response(null, { status: 503 }))
        : undefined;
    const r = await cancelWith(w, id, "k-cancel");
    expect(r).toMatchObject({
      ok: true,
      value: { booking: { status: "unclear" } },
    });
    w.rule.on = undefined;
    const looked = await w.desk.lookAgain(id, "o1", ctl);
    expect(looked?.booking.status).toBe("confirmed");
    expect(looked?.receipt).toMatch(/^Booked:/u);
    const second = await cancelWith(w, id, "k-cancel-2");
    expect(second).toMatchObject({
      ok: true,
      value: { booking: { status: "cancelled" } },
    });
  });

  it("a stay's change the partner refused (404) keeps its refusal and the booking", async () => {
    const w = world();
    const id = await stayBooked(w);
    w.rule.on = (path) =>
      path.endsWith("/orders/modify")
        ? Promise.resolve(
            Response.json({ errors: [{ id: "not_found" }] }, { status: 404 })
          )
        : undefined;
    const ask = await w.desk.askToChange(
      id,
      "o1",
      { checkIn: "2026-12-11", checkOut: "2026-12-13" },
      ctl
    );
    if (!ask.ok) throw new Error(ask.refusal);
    const r = await w.desk.change(
      {
        ask: ask.value,
        yes: { subject: ask.value.approval.subject },
        ownerRef: "o1",
        idempotencyKey: "k-change",
      },
      ctl
    );
    expect(r).toMatchObject({
      ok: false,
      refusal: "partner_refused",
      booking: { status: "confirmed" },
    });
  });

  async function heldFlight(w: W) {
    const list = await w.desk.findFlights(
      { from: "JFK", to: "ORD", departOn: "2026-12-04", adults: 1 },
      ctl
    );
    const offer = list.offers.find((o) => o.holdable);
    if (!offer) throw new Error("no hold");
    const ask = await w.desk.askToBook(offer, "o1", ctl);
    if (!ask.ok) throw new Error(ask.refusal);
    const r = await w.desk.book(
      {
        ask: ask.value,
        yes: { subject: ask.value.approval.subject },
        ownerRef: "o1",
        travellers: [ada],
        idempotencyKey: "k-hold",
      },
      ctl
    );
    if (!r.ok || r.value.booking.status !== "held") throw new Error("no hold");
    return r.value.booking.id;
  }

  async function pay(w: W, id: string) {
    const ask = await w.desk.askToPayHold(id, "o1", ctl);
    if (!ask.ok) throw new Error(ask.refusal);
    return w.desk.payHold(
      {
        ask: ask.value,
        yes: { subject: ask.value.approval.subject },
        ownerRef: "o1",
        idempotencyKey: "k-pay",
      },
      ctl
    );
  }

  it("a hold's payment the partner took, whose read after it failed (503 on the GET), is unclear, not refused", async () => {
    const w = world();
    const id = await heldFlight(w);
    let paid = false;
    w.rule.on = (path, method, pass) => {
      if (path === "/air/payments" && method === "POST") {
        paid = true;
        return pass();
      }
      if (paid && method === "GET" && path.startsWith("/air/orders/")) {
        return Promise.resolve(new Response(null, { status: 503 }));
      }
      return undefined;
    };
    const r = await pay(w, id);
    if (!r.ok) throw new Error(`refused ${r.refusal}`);
    expect(r.value.booking.status).toBe("unclear");
    expect(r.value.booking.receipts.at(-1)?.text).toMatch(
      /^I sent the payment for/u
    );
    // Duffel took it: the later look reads it paid, and pays nothing again.
    w.rule.on = undefined;
    const looked = await w.desk.lookAgain(id, "o1", ctl);
    expect(looked?.booking.status).toBe("confirmed");
    expect(
      w.duffel.seen.filter(
        (seen) => seen.method === "POST" && seen.path === "/air/payments"
      ).length
    ).toBe(1);
  });

  it("a hold's payment answered 200 with its own refusal (status failed) keeps its refusal and the hold", async () => {
    const w = world();
    const id = await heldFlight(w);
    w.rule.on = (path, method) =>
      path === "/air/payments" && method === "POST"
        ? Promise.resolve(
            Response.json({ data: { id: "pay_x", status: "failed" } })
          )
        : undefined;
    const r = await pay(w, id);
    expect(r).toMatchObject({
      ok: false,
      refusal: "partner_refused",
      code: "booking.payment_failed",
      booking: { status: "held" },
    });
  });

  it("a hold whose partner's record read another total than they approved stays unclear on a later look (TV2-8)", async () => {
    const w = world();
    w.rule.on = (path, method, pass) =>
      method === "GET" && path.startsWith("/air/orders/")
        ? pass().then(
            async (answer) =>
              new Response(
                (await answer.text()).replace(
                  /"total_amount":"[^"]*"/u,
                  '"total_amount":"999.00"'
                ),
                {
                  status: answer.status,
                  headers: { "content-type": "application/json" },
                }
              )
          )
        : undefined;
    const list = await w.desk.findFlights(
      { from: "JFK", to: "ORD", departOn: "2026-12-04", adults: 1 },
      ctl
    );
    const offer = list.offers.find((o) => o.holdable);
    if (!offer) throw new Error("no hold");
    const ask = await w.desk.askToBook(offer, "o1", ctl);
    if (!ask.ok) throw new Error(ask.refusal);
    const r = await w.desk.book(
      {
        ask: ask.value,
        yes: { subject: ask.value.approval.subject },
        ownerRef: "o1",
        travellers: [ada],
        idempotencyKey: "k-hold",
      },
      ctl
    );
    if (!r.ok) throw new Error(r.refusal);
    expect(r.value.booking.status).toBe("unclear");
    expect(r.value.booking.history.at(-1)).toMatchObject({
      kind: "unproved",
      reason: "total_differs",
    });
    expect(
      await w.desk.lookAgain(r.value.booking.id, "o1", ctl)
    ).toBeUndefined();
  });
});
