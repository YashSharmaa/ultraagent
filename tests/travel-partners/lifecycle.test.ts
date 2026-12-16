/**
 * The travel desk end to end through each partner adapter, against fakes of their documented APIs
 * (round 2, BT; decisions TV2-1 to TV2-10): search, ask with the change and cancel terms in the
 * question, hold or book on a yes, prove it from the partner's own record, pay a hold before it
 * lapses and never after, change, cancel, and the receipt and reminders each step leaves. Made-up
 * hotels, airlines and people throughout; nothing reaches a partner.
 */
import { describe, expect, it } from "vitest";
import { createAmadeusPort } from "@adapters/flights/amadeus/port";
import { createDuffelOrdersPort } from "@adapters/flights/duffel-orders/port";
import { createBookingDemandPort } from "@adapters/stays/booking-demand/port";
import { createExpediaRapidPort } from "@adapters/stays/expedia-rapid/port";
import type { Traveller } from "@core/ports/booking/offers";
import type { Ctl } from "@core/ports/common";
import type {
  FlightPartnerPort,
  StayPartnerPort,
  TravelOffer,
} from "@core/ports/travel-partner";
import { createTravelDesk } from "@core/travel-partners/lifecycle";
import { rulesLines } from "@core/travel-partners/rules";
import { travelPartnersSchema } from "@core/travel-partners/settings";
import type { TravelPartnerSettings } from "@core/travel-partners/settings";
import { travelPartners } from "@config/settings";
import { createFakeAmadeus } from "@tests/helpers/fake-amadeus";
import { createFakeBookingDemand } from "@tests/helpers/fake-booking-demand";
import { createFakeDuffelOrders } from "@tests/helpers/fake-duffel-orders";
import { createFakeExpediaRapid } from "@tests/helpers/fake-expedia-rapid";
import { memoryTravelBookings } from "@tests/helpers/travel-bookings";

const ctl: Ctl = { market: "us", signal: new AbortController().signal };
const start = Date.parse("2026-11-20T12:00:00Z");
const minute = 60_000;
const hour = 60 * minute;

const ada: Traveller = {
  givenName: "Ada",
  familyName: "Testperson",
  bornOn: "1990-01-01",
  title: "ms",
  gender: "f",
  email: "ada@example.invalid",
  phone: "+15550100123",
};

function settings(
  change: Partial<TravelPartnerSettings> = {}
): TravelPartnerSettings {
  return travelPartnersSchema.parse({
    ...travelPartners,
    enabled: true,
    partners: {
      "duffel-orders": { enabled: true, live: false },
      amadeus: { enabled: true, live: false },
      "expedia-rapid": { enabled: true, live: false },
      "booking-demand": { enabled: true, live: false },
    },
    ...change,
  });
}

function world(
  options: {
    readonly settings?: Partial<TravelPartnerSettings>;
    readonly payAtProperty?: boolean;
  } = {}
) {
  const clock = { now: start };
  const now = () => clock.now;
  const duffel = createFakeDuffelOrders({ now });
  const amadeus = createFakeAmadeus({ now, lastTicketingDate: "2026-11-23" });
  const rapid = createFakeExpediaRapid({
    now,
    apiKey: "rapid-test-key",
    sharedSecret: "rapid-test-secret",
  });
  const demand = createFakeBookingDemand({
    now,
    apiKey: "demand-test-key",
    affiliateId: "123456",
    payAtProperty: options.payAtProperty ?? true,
  });
  const deps = (
    fetch: typeof globalThis.fetch,
    env: Record<string, string>
  ) => ({
    env,
    fetch,
    now,
    routeFor: () => ({ model: "unused" }),
  });
  const flights: FlightPartnerPort[] = [
    createDuffelOrdersPort(
      deps(duffel.fetch, { DUFFEL_API_TOKEN: "duffel_test_fake" })
    ),
    createAmadeusPort(
      deps(amadeus.fetch, {
        AMADEUS_CLIENT_ID: "id",
        AMADEUS_CLIENT_SECRET: "secret",
      })
    ),
  ];
  const stays: StayPartnerPort[] = [
    createExpediaRapidPort(
      deps(rapid.fetch, {
        EXPEDIA_RAPID_API_KEY: "rapid-test-key",
        EXPEDIA_RAPID_SHARED_SECRET: "rapid-test-secret",
      })
    ),
    createBookingDemandPort(
      deps(demand.fetch, {
        BOOKING_DEMAND_API_KEY: "demand-test-key",
        BOOKING_DEMAND_AFFILIATE_ID: "123456",
      })
    ),
  ];
  const bookings = memoryTravelBookings();
  let ids = 0;
  const desk = createTravelDesk({
    flights,
    stays,
    bookings,
    settings: settings(options.settings),
    now,
    newId: () => `trv_${String(++ids)}`,
  });
  return { clock, desk, bookings, duffel, amadeus, rapid, demand };
}

const flightQuery = {
  from: "JFK",
  to: "ORD",
  departOn: "2026-12-04",
  adults: 1,
};
const stayQuery = {
  near: "Harbour",
  point: { latitude: 40.7, longitude: -74 },
  checkIn: "2026-12-10",
  checkOut: "2026-12-12",
  guests: 2,
  rooms: 1,
};

async function offerOf(
  desk: ReturnType<typeof world>["desk"],
  partner: TravelOffer["partner"],
  pick: (offer: TravelOffer) => boolean = () => true
) {
  const list =
    partner === "duffel-orders" || partner === "amadeus"
      ? await desk.findFlights(flightQuery, ctl)
      : await desk.findStays(stayQuery, ctl);
  const offer = list.offers.find(
    (item) => item.partner === partner && pick(item)
  );
  if (offer === undefined) throw new Error(`no ${partner} offer`);
  return offer;
}

async function asked(
  desk: ReturnType<typeof world>["desk"],
  offer: TravelOffer
) {
  const ask = await desk.askToBook(offer, "owner-1", ctl);
  if (!ask.ok) throw new Error(`asking refused: ${ask.refusal}`);
  return ask.value;
}

describe("the travel desk, off by default", () => {
  it("ships every switch off, and serves nothing until the founders turn one on", async () => {
    const shipped = travelPartnersSchema.parse(travelPartners);
    expect(shipped.enabled).toBe(false);
    expect(shipped.payFromBalance).toBe(false);
    expect(
      Object.values(shipped.partners).every((p) => !p.enabled && !p.live)
    ).toBe(true);
    const { duffel, desk: on } = world();
    const offer = await offerOf(on, "duffel-orders");
    const off = createTravelDesk({
      flights: [
        createDuffelOrdersPort({
          env: { DUFFEL_API_TOKEN: "duffel_test_fake" },
          fetch: duffel.fetch,
          now: () => start,
          routeFor: () => ({ model: "unused" }),
        }),
      ],
      stays: [],
      bookings: memoryTravelBookings(),
      settings: shipped,
      now: () => start,
      newId: () => "x",
    });
    expect((await off.findFlights(flightQuery, ctl)).offers).toEqual([]);
    expect(await off.askToBook(offer, "owner-1", ctl)).toMatchObject({
      ok: false,
      refusal: "partner_off",
    });
  });

  it("refuses a live partner key unless its live switch is on", async () => {
    const live = createDuffelOrdersPort({
      env: { DUFFEL_API_TOKEN: "duffel_live_not_a_real_key" },
      fetch: () => Promise.reject(new Error("must not be called")),
      now: () => start,
      routeFor: () => ({ model: "unused" }),
    });
    expect(live.mode).toBe("live");
    await expect(live.search(flightQuery, ctl)).rejects.toMatchObject({
      code: "travel.live_off",
    });
  });
});

describe("Duffel through the desk, in its test mode's wire", () => {
  it("holds a fare on a yes that saw its change and cancel terms, proves it, then pays it before it lapses", async () => {
    const { desk, duffel } = world({ settings: { payFromBalance: true } });
    const offer = await offerOf(desk, "duffel-orders", (item) => item.holdable);
    const ask = await asked(desk, offer);
    expect(ask.action).toBe("hold");
    expect(ask.approval.question).toContain(
      "Hold Duffel Airways ZZ 101 with Duffel Airways at $199.00?"
    );
    expect(ask.approval.question).toContain("Cancelling costs $50.00.");
    expect(ask.approval.question).toContain(
      "Changes cost $25.00, plus any difference in price"
    );
    expect(ask.approval.question).toContain(
      "Held unpaid until 2026-11-20 18:00 UTC"
    );
    expect(ask.approval.question).toContain("This is a test booking");

    const held = await desk.book(
      {
        ask,
        yes: { subject: ask.approval.subject },
        ownerRef: "owner-1",
        travellers: [ada],
        idempotencyKey: "yes-1",
      },
      ctl
    );
    if (!held.ok) throw new Error(held.refusal);
    const reference = held.value.booking.reference ?? "";
    expect(reference).toMatch(/^ZZ\d{4}$/u);
    expect(held.value.booking.status).toBe("held");
    expect(held.value.receipt).toBe(
      `Held: Duffel Airways ZZ 101, 2026-12-04 08:00 to 2026-12-04 10:30. Reference ${reference}. $199.00, unpaid until 2026-11-20 18:00. With Duffel Airways. Cancelling costs $50.00. Changes cost $25.00, plus any difference in price until 2026-12-04 08:00 UTC. Held unpaid until 2026-11-20 18:00 UTC, and it lapses after that. This is a test booking: nothing real is booked or paid.`
    );
    expect(held.value.reminders.map((r) => r.kind)).toEqual(["hold_lapses"]);
    expect(duffel.seen.filter((s) => s.path === "/air/payments")).toHaveLength(
      0
    );

    const payAsk = await desk.askToPayHold(
      held.value.booking.id,
      "owner-1",
      ctl
    );
    if (!payAsk.ok) throw new Error(payAsk.refusal);
    expect(payAsk.value.approval.question).toContain(
      `Pay $199.00 now to keep Duffel Airways ZZ 101 (${reference})?`
    );
    const paid = await desk.payHold(
      {
        ask: payAsk.value,
        yes: { subject: payAsk.value.approval.subject },
        ownerRef: "owner-1",
        idempotencyKey: "yes-2",
      },
      ctl
    );
    if (!paid.ok) throw new Error(paid.refusal);
    expect(paid.value.booking.status).toBe("confirmed");
    expect(paid.value.receipt).toContain(
      "Paid and booked: Duffel Airways ZZ 101"
    );
    expect(paid.value.reminders.map((r) => r.kind)).toEqual(["trip_starts"]);
  });

  it("never pays or books a held fare once it has lapsed, even on a yes given before", async () => {
    // A yes that would hold for a day, so it is the hold's lapse that stops it, not the yes's.
    const { desk, duffel, clock } = world({
      settings: { payFromBalance: true, yesMinutes: 24 * 60 },
    });
    const offer = await offerOf(desk, "duffel-orders", (item) => item.holdable);
    const ask = await asked(desk, offer);
    const held = await desk.book(
      {
        ask,
        yes: { subject: ask.approval.subject },
        ownerRef: "owner-1",
        travellers: [ada],
        idempotencyKey: "yes-1",
      },
      ctl
    );
    if (!held.ok) throw new Error(held.refusal);
    const payAsk = await desk.askToPayHold(
      held.value.booking.id,
      "owner-1",
      ctl
    );
    if (!payAsk.ok) throw new Error(payAsk.refusal);
    // The yes is given, then the hold runs into its last ten minutes before it is acted on.
    clock.now = start + 6 * hour - 5 * minute;
    const late = await desk.payHold(
      {
        ask: payAsk.value,
        yes: { subject: payAsk.value.approval.subject },
        ownerRef: "owner-1",
        idempotencyKey: "yes-2",
      },
      ctl
    );
    expect(late).toMatchObject({
      ok: false,
      refusal: "hold_expired",
      booking: { status: "expired" },
    });
    clock.now = start + 7 * hour;
    expect(
      await desk.askToPayHold(held.value.booking.id, "owner-1", ctl)
    ).toMatchObject({ ok: false });
    expect(duffel.seen.filter((s) => s.path === "/air/payments")).toHaveLength(
      0
    );
    expect([...duffel.orders.values()][0]?.awaiting_payment).toBe(true);
  });

  it("lapses every hold past its pay-by in the sweep", async () => {
    const { desk, clock } = world();
    const offer = await offerOf(desk, "duffel-orders", (item) => item.holdable);
    const ask = await asked(desk, offer);
    await desk.book(
      {
        ask,
        yes: { subject: ask.approval.subject },
        ownerRef: "owner-1",
        travellers: [ada],
        idempotencyKey: "k",
      },
      ctl
    );
    expect(await desk.lapseHolds()).toHaveLength(0);
    clock.now = start + 6 * hour + minute;
    const lapsed = await desk.lapseHolds();
    expect(lapsed.map((b) => b.status)).toEqual(["expired"]);
  });

  it("changes a booked flight for the fee and difference it showed, and cancels it for the refund it showed", async () => {
    const { desk } = world({ settings: { payFromBalance: true } });
    const offer = await offerOf(desk, "duffel-orders", (item) => item.holdable);
    const ask = await asked(desk, offer);
    const held = await desk.book(
      {
        ask,
        yes: { subject: ask.approval.subject },
        ownerRef: "owner-1",
        travellers: [ada],
        idempotencyKey: "a",
      },
      ctl
    );
    if (!held.ok) throw new Error(held.refusal);
    const payAsk = await desk.askToPayHold(
      held.value.booking.id,
      "owner-1",
      ctl
    );
    if (!payAsk.ok) throw new Error(payAsk.refusal);
    await desk.payHold(
      {
        ask: payAsk.value,
        yes: { subject: payAsk.value.approval.subject },
        ownerRef: "owner-1",
        idempotencyKey: "b",
      },
      ctl
    );

    const changeAsk = await desk.askToChange(
      held.value.booking.id,
      "owner-1",
      { departOn: "2026-12-06" },
      ctl
    );
    if (!changeAsk.ok) throw new Error(changeAsk.refusal);
    expect(changeAsk.value.approval.question).toContain(
      `Move Duffel Airways ZZ 101 (${held.value.booking.reference ?? ""}) to 2026-12-06?`
    );
    expect(changeAsk.value.approval.question).toContain(
      "The change fee is $25.00, and you pay $55.00 more."
    );
    expect(changeAsk.value.approval.question).toContain("New total $254.00.");
    const changed = await desk.change(
      {
        ask: changeAsk.value,
        yes: { subject: changeAsk.value.approval.subject },
        ownerRef: "owner-1",
        idempotencyKey: "c",
      },
      ctl
    );
    if (!changed.ok) throw new Error(changed.refusal);
    expect(changed.value.booking).toMatchObject({
      status: "confirmed",
      total: { amountMinor: 25_400 },
      startsAt: "2026-12-06T08:00:00Z",
    });
    expect(changed.value.receipt).toMatch(
      /^Changed: Duffel Airways ZZ 101, now 2026-12-06 08:00/u
    );

    const cancelAsk = await desk.askToCancel(
      held.value.booking.id,
      "owner-1",
      ctl
    );
    if (!cancelAsk.ok) throw new Error(cancelAsk.refusal);
    expect(cancelAsk.value.approval.question).toContain(
      "You get $204.00 back, to balance."
    );
    const cancelled = await desk.cancel(
      {
        ask: cancelAsk.value,
        yes: { subject: cancelAsk.value.approval.subject },
        ownerRef: "owner-1",
        idempotencyKey: "d",
      },
      ctl
    );
    if (!cancelled.ok) throw new Error(cancelled.refusal);
    expect(cancelled.value.booking.status).toBe("cancelled");
    expect(cancelled.value.receipt).toMatch(
      /^Cancelled: Duffel Airways ZZ 101 \(ZZ\d{4}\)\. You get \$204\.00 back, to balance\./u
    );
    expect(cancelled.value.booking.receipts.map((r) => r.kind)).toEqual([
      "held",
      "paid",
      "changed",
      "cancelled",
    ]);
  });

  it("books nothing on a moved price, changed rules, another subject or a lapsed yes, and never twice on one yes", async () => {
    const { desk, duffel, clock } = world({
      settings: { payFromBalance: true },
    });
    const offer = await offerOf(desk, "duffel-orders", (item) => item.holdable);
    const orders = () =>
      duffel.seen.filter((s) => s.path === "/air/orders").length;

    const ask = await asked(desk, offer);
    expect(
      await desk.book(
        {
          ask,
          yes: { subject: "something else" },
          ownerRef: "owner-1",
          travellers: [ada],
          idempotencyKey: "1",
        },
        ctl
      )
    ).toMatchObject({ ok: false, refusal: "not_approved" });
    expect(
      await desk.book(
        {
          ask,
          yes: undefined,
          ownerRef: "owner-1",
          travellers: [ada],
          idempotencyKey: "1",
        },
        ctl
      )
    ).toMatchObject({ ok: false, refusal: "not_approved" });

    const fake = duffel.offers.get(offer.id);
    if (!fake) throw new Error("no fake offer");
    fake.total_amount = "219.00";
    expect(
      await desk.book(
        {
          ask,
          yes: { subject: ask.approval.subject },
          ownerRef: "owner-1",
          travellers: [ada],
          idempotencyKey: "2",
        },
        ctl
      )
    ).toMatchObject({ ok: false, refusal: "price_changed" });
    fake.total_amount = "199.00";
    fake.refund = { allowed: false };
    expect(
      await desk.book(
        {
          ask,
          yes: { subject: ask.approval.subject },
          ownerRef: "owner-1",
          travellers: [ada],
          idempotencyKey: "3",
        },
        ctl
      )
    ).toMatchObject({ ok: false, refusal: "terms_changed" });
    fake.refund = { allowed: true, penalty_amount: "50.00" };
    expect(orders()).toBe(0);

    const first = await desk.book(
      {
        ask,
        yes: { subject: ask.approval.subject },
        ownerRef: "owner-1",
        travellers: [ada],
        idempotencyKey: "4",
      },
      ctl
    );
    const again = await desk.book(
      {
        ask,
        yes: { subject: ask.approval.subject },
        ownerRef: "owner-1",
        travellers: [ada],
        idempotencyKey: "4",
      },
      ctl
    );
    expect(
      first.ok && again.ok && first.value.booking.id === again.value.booking.id
    ).toBe(true);
    expect(orders()).toBe(1);

    clock.now = start + 31 * minute;
    expect(
      await desk.book(
        {
          ask,
          yes: { subject: ask.approval.subject },
          ownerRef: "owner-1",
          travellers: [ada],
          idempotencyKey: "5",
        },
        ctl
      )
    ).toMatchObject({ ok: false, refusal: "yes_lapsed" });
    expect(orders()).toBe(1);
  });

  it("asks nothing for a fare that must be paid at once while paying from a balance is off", async () => {
    const { desk } = world();
    const offer = await offerOf(
      desk,
      "duffel-orders",
      (item) => !item.holdable
    );
    expect(await desk.askToBook(offer, "owner-1", ctl)).toMatchObject({
      ok: false,
      refusal: "needs_payment",
    });
  });

  it("calls nothing booked when the partner's record cannot be read back", async () => {
    const { desk, duffel } = world();
    const offer = await offerOf(desk, "duffel-orders", (item) => item.holdable);
    const ask = await asked(desk, offer);
    const real = duffel.fetch;
    // The order is made, and then every read of it fails.
    duffel.fetch = async (input, init) => {
      const request = new Request(input, init);
      if (
        request.method === "GET" &&
        new URL(request.url).pathname.startsWith("/air/orders/")
      ) {
        return Response.json(
          { errors: [{ code: "internal_server_error" }] },
          { status: 500 }
        );
      }
      return real(request);
    };
    const port = createDuffelOrdersPort({
      env: { DUFFEL_API_TOKEN: "duffel_test_fake" },
      fetch: duffel.fetch,
      now: () => start,
      routeFor: () => ({ model: "unused" }),
    });
    const bookings = memoryTravelBookings();
    const flaky = createTravelDesk({
      flights: [port],
      stays: [],
      bookings,
      settings: settings(),
      now: () => start,
      newId: () => "trv_x",
    });
    const done = await flaky.book(
      {
        ask,
        yes: { subject: ask.approval.subject },
        ownerRef: "owner-1",
        travellers: [ada],
        idempotencyKey: "k",
      },
      ctl
    );
    if (!done.ok) throw new Error(done.refusal);
    expect(done.value.booking.status).toBe("unclear");
    expect(done.value.receipt).toBeUndefined();
    expect(done.value.booking.reference).toBeUndefined();
    expect(done.value.booking.receipts[0]?.text).toContain(
      "couldn't confirm it went through"
    );
  });
});

describe("Amadeus through the desk, against the documented wire", () => {
  it("shows the fare rules' own words, holds the reservation, and cancels it with nothing paid", async () => {
    const { desk, amadeus } = world();
    const offer = await offerOf(desk, "amadeus");
    const ask = await asked(desk, offer);
    expect(ask.action).toBe("hold");
    expect(ask.approval.question).toContain(
      "XY hasn't said whether it can be cancelled, so treat it as non-refundable"
    );
    expect(ask.approval.question).toContain(
      "Changes are allowed, plus any difference in price (XY hasn't said the fee)"
    );
    expect(ask.approval.question).toContain(
      'Their fare rules say: "CHANGES ANY TIME CHARGE USD 50.00 FOR REISSUE. CANCELLATIONS ANY TIME TICKET IS NON-REFUNDABLE."'
    );
    const held = await desk.book(
      {
        ask,
        yes: { subject: ask.approval.subject },
        ownerRef: "owner-1",
        travellers: [ada],
        idempotencyKey: "a",
      },
      ctl
    );
    if (!held.ok) throw new Error(held.refusal);
    expect(held.value.booking).toMatchObject({
      status: "held",
      reference: "QXR001",
      payBy: "2026-11-23T00:00:00.000Z",
    });
    expect(
      await desk.askToPayHold(held.value.booking.id, "owner-1", ctl)
    ).toMatchObject({ ok: false, refusal: "not_supported" });
    expect(
      await desk.askToChange(
        held.value.booking.id,
        "owner-1",
        { departOn: "2026-12-11" },
        ctl
      )
    ).toMatchObject({ ok: false });

    const cancelAsk = await desk.askToCancel(
      held.value.booking.id,
      "owner-1",
      ctl
    );
    if (!cancelAsk.ok) throw new Error(cancelAsk.refusal);
    expect(cancelAsk.value.approval.question).toContain(
      "Nothing has been paid yet."
    );
    const cancelled = await desk.cancel(
      {
        ask: cancelAsk.value,
        yes: { subject: cancelAsk.value.approval.subject },
        ownerRef: "owner-1",
        idempotencyKey: "b",
      },
      ctl
    );
    if (!cancelled.ok) throw new Error(cancelled.refusal);
    expect(cancelled.value.booking.status).toBe("cancelled");
    expect(amadeus.orders.size).toBe(0);
  });

  it("books nothing when the airline reprices between the yes and the booking", async () => {
    const { desk, amadeus } = world();
    const offer = await offerOf(desk, "amadeus");
    const ask = await asked(desk, offer);
    amadeus.reprice("355.10");
    expect(
      await desk.book(
        {
          ask,
          yes: { subject: ask.approval.subject },
          ownerRef: "owner-1",
          travellers: [ada],
          idempotencyKey: "a",
        },
        ctl
      )
    ).toMatchObject({ ok: false, refusal: "price_changed" });
    expect(
      amadeus.seen.filter((s) => s.path === "/v1/booking/flight-orders")
    ).toHaveLength(0);
  });
});

describe("Expedia Rapid through the desk, on test.ean.com's wire", () => {
  it("asks nothing while paying from our balance is off", async () => {
    const { desk } = world();
    const offer = await offerOf(desk, "expedia-rapid");
    expect(await desk.askToBook(offer, "owner-1", ctl)).toMatchObject({
      ok: false,
      refusal: "needs_payment",
    });
  });

  it("books, changes and cancels a stay, each on its own yes, with the hotel's fee in the total", async () => {
    const { desk, rapid } = world({ settings: { payFromBalance: true } });
    const offer = await offerOf(desk, "expedia-rapid");
    expect(offer).toMatchObject({
      title: "Harbour Test Hotel, Deluxe King",
      price: { amountMinor: 26_500 },
    });
    const ask = await asked(desk, offer);
    expect(ask.approval.question).toContain(
      "Book Harbour Test Hotel, Deluxe King with Expedia Group for $265.00, including Paid at the hotel $25.00?"
    );
    expect(ask.approval.question).toContain(
      "Free to cancel until 2026-12-09 00:00 UTC, then it costs $120.00"
    );
    expect(ask.approval.question).toContain(
      "Expedia Group hasn't said whether it can be changed, so treat it as unchangeable"
    );
    const booked = await desk.book(
      {
        ask,
        yes: { subject: ask.approval.subject },
        ownerRef: "owner-1",
        travellers: [ada],
        idempotencyKey: "a",
      },
      ctl
    );
    if (!booked.ok) throw new Error(booked.refusal);
    expect(booked.value.booking).toMatchObject({
      status: "confirmed",
      reference: "EXP000001",
    });
    expect(booked.value.reminders.map((r) => r.kind)).toEqual([
      "free_cancel_ends",
      "trip_starts",
    ]);
    expect(rapid.seen.every((s) => s.test === "standard")).toBe(true);

    const changeAsk = await desk.askToChange(
      booked.value.booking.id,
      "owner-1",
      { checkIn: "2026-12-10", checkOut: "2026-12-13" },
      ctl
    );
    if (!changeAsk.ok) throw new Error(changeAsk.refusal);
    expect(changeAsk.value.approval.question).toContain(
      "You pay $120.00 more."
    );
    const changed = await desk.change(
      {
        ask: changeAsk.value,
        yes: { subject: changeAsk.value.approval.subject },
        ownerRef: "owner-1",
        idempotencyKey: "b",
      },
      ctl
    );
    if (!changed.ok) throw new Error(changed.refusal);
    expect(changed.value.booking).toMatchObject({
      status: "confirmed",
      total: { amountMinor: 38_500 },
      endsAt: "2026-12-13",
      reference: "EXP000002",
    });

    const cancelAsk = await desk.askToCancel(
      booked.value.booking.id,
      "owner-1",
      ctl
    );
    if (!cancelAsk.ok) throw new Error(cancelAsk.refusal);
    expect(cancelAsk.value.approval.question).toContain(
      "You get $360.00 back."
    );
    expect(cancelAsk.value.approval.question).toContain(
      "Cancelling now costs $25.00."
    );
    const cancelled = await desk.cancel(
      {
        ask: cancelAsk.value,
        yes: { subject: cancelAsk.value.approval.subject },
        ownerRef: "owner-1",
        idempotencyKey: "c",
      },
      ctl
    );
    if (!cancelled.ok) throw new Error(cancelled.refusal);
    expect(cancelled.value.booking.status).toBe("cancelled");
    expect(cancelled.value.receipt).toContain(
      "Cancelled: Harbour Test Hotel, Deluxe King (EXP000002). You get $360.00 back."
    );
  });

  it("books nothing when the hotel's rate moves after the yes", async () => {
    const { desk, rapid } = world({ settings: { payFromBalance: true } });
    const offer = await offerOf(desk, "expedia-rapid");
    const ask = await asked(desk, offer);
    rapid.reprice(135_00);
    expect(
      await desk.book(
        {
          ask,
          yes: { subject: ask.approval.subject },
          ownerRef: "owner-1",
          travellers: [ada],
          idempotencyKey: "a",
        },
        ctl
      )
    ).toMatchObject({ ok: false, refusal: "price_changed" });
    expect(rapid.itineraries.size).toBe(0);
  });
});

describe("Booking.com through the desk, on the sandbox's wire", () => {
  it("books a stay paid at the hotel, changes its dates and cancels it, with no card sent", async () => {
    const { desk, demand } = world();
    const offer = await offerOf(desk, "booking-demand");
    const ask = await asked(desk, offer);
    expect(ask.action).toBe("book");
    expect(ask.approval.question).toContain(
      "Book Stay 77001 with Booking.com for $190.00?"
    );
    expect(ask.approval.question).toContain(
      "Free to cancel until 2026-12-08 00:00 UTC, then it costs $190.00"
    );
    expect(ask.approval.question).toContain(
      "You pay at the hotel, and nothing is charged here"
    );
    const booked = await desk.book(
      {
        ask,
        yes: { subject: ask.approval.subject },
        ownerRef: "owner-1",
        travellers: [ada],
        idempotencyKey: "a",
      },
      ctl
    );
    if (!booked.ok) throw new Error(booked.refusal);
    expect(booked.value.booking.status).toBe("confirmed");
    expect(booked.value.booking.reference).toBe(
      [...demand.orders.values()][0]?.reservation
    );
    expect(booked.value.receipt).not.toContain("1234");
    const create = demand.seen.find((s) => s.path.endsWith("/orders/create"));
    expect(JSON.stringify(create?.body)).not.toMatch(/card|cvc|number/u);

    const changeAsk = await desk.askToChange(
      booked.value.booking.id,
      "owner-1",
      { checkIn: "2026-12-11", checkOut: "2026-12-12" },
      ctl
    );
    if (!changeAsk.ok) throw new Error(changeAsk.refusal);
    expect(changeAsk.value.approval.question).toContain("You get $95.00 back.");
    const changed = await desk.change(
      {
        ask: changeAsk.value,
        yes: { subject: changeAsk.value.approval.subject },
        ownerRef: "owner-1",
        idempotencyKey: "b",
      },
      ctl
    );
    if (!changed.ok) throw new Error(changed.refusal);
    expect(changed.value.booking).toMatchObject({
      status: "confirmed",
      total: { amountMinor: 9_500 },
      startsAt: "2026-12-11",
    });

    const cancelAsk = await desk.askToCancel(
      booked.value.booking.id,
      "owner-1",
      ctl
    );
    if (!cancelAsk.ok) throw new Error(cancelAsk.refusal);
    expect(cancelAsk.value.approval.question).toContain(
      "Nothing has been paid yet."
    );
    const cancelled = await desk.cancel(
      {
        ask: cancelAsk.value,
        yes: { subject: cancelAsk.value.approval.subject },
        ownerRef: "owner-1",
        idempotencyKey: "c",
      },
      ctl
    );
    if (!cancelled.ok) throw new Error(cancelled.refusal);
    expect(cancelled.value.booking.status).toBe("cancelled");
    expect([...demand.orders.values()][0]?.status).toBe("cancelled_by_guest");
  });

  it("books nothing that must be paid online", async () => {
    const { desk } = world({ payAtProperty: false });
    const offer = await offerOf(desk, "booking-demand");
    expect(await desk.askToBook(offer, "owner-1", ctl)).toMatchObject({
      ok: false,
      refusal: "needs_payment",
    });
  });
});

describe("the terms a person sees", () => {
  it("states the change and the cancel terms in every question, from every partner", async () => {
    const { desk } = world({ settings: { payFromBalance: true } });
    const offers = [
      ...(await desk.findFlights(flightQuery, ctl)).offers,
      ...(await desk.findStays(stayQuery, ctl)).offers,
    ];
    expect(new Set(offers.map((o) => o.partner))).toEqual(
      new Set(["duffel-orders", "amadeus", "expedia-rapid", "booking-demand"])
    );
    const asks = await Promise.all(
      offers.map((offer) => desk.askToBook(offer, "owner-1", ctl))
    );
    for (const ask of asks) {
      if (!ask.ok) continue;
      const [cancel, change] = rulesLines(
        ask.value.quote.offer.rules,
        ask.value.quote.offer.supplier
      );
      expect(cancel && ask.value.approval.question.includes(cancel)).toBe(true);
      expect(change && ask.value.approval.question.includes(change)).toBe(true);
      expect(ask.value.approval.subject).toContain('"rules"');
    }
    expect(asks.filter((ask) => ask.ok)).toHaveLength(offers.length);
  });
});

/** Eight runs of one call, all at once. */
const eight = <T>(run: () => Promise<T>) =>
  Promise.all(Array.from({ length: 8 }, run));
/** How many writes of one kind reached the partner. */
const posts = (duffel: ReturnType<typeof world>["duffel"], path: RegExp) =>
  duffel.seen.filter((seen) => seen.method === "POST" && path.test(seen.path))
    .length;

describe("eight runs of one yes at once (decision R3Y1)", () => {
  it("holds once, pays once, changes once and cancels once, and every run reads the one booking", async () => {
    const { desk, duffel, bookings } = world({
      settings: { payFromBalance: true },
    });
    const offer = await offerOf(desk, "duffel-orders", (item) => item.holdable);
    const ask = await asked(desk, offer);
    const held = await eight(() =>
      desk.book(
        {
          ask,
          yes: { subject: ask.approval.subject },
          ownerRef: "owner-1",
          travellers: [ada],
          idempotencyKey: "race-hold",
        },
        ctl
      )
    );
    // 8 orders placed with the partner before the claim; 1 after.
    expect(posts(duffel, /^\/air\/orders$/u)).toBe(1);
    expect(bookings.all()).toHaveLength(1);
    const [booking] = bookings.all();
    if (booking === undefined) throw new Error("no booking");
    expect(held.every((each) => each.ok)).toBe(true);
    expect(
      new Set(held.map((each) => (each.ok ? each.value.booking.id : "")))
    ).toEqual(new Set([booking.id]));

    const payAsk = await desk.askToPayHold(booking.id, "owner-1", ctl);
    if (!payAsk.ok) throw new Error(payAsk.refusal);
    await eight(() =>
      desk.payHold(
        {
          ask: payAsk.value,
          yes: { subject: payAsk.value.approval.subject },
          ownerRef: "owner-1",
          idempotencyKey: "race-pay",
        },
        ctl
      )
    );
    expect(posts(duffel, /^\/air\/payments$/u)).toBe(1);
    expect((await bookings.get(booking.id))?.status).toBe("confirmed");

    const changeAsk = await desk.askToChange(
      booking.id,
      "owner-1",
      { departOn: "2026-12-06" },
      ctl
    );
    if (!changeAsk.ok) throw new Error(changeAsk.refusal);
    await eight(() =>
      desk.change(
        {
          ask: changeAsk.value,
          yes: { subject: changeAsk.value.approval.subject },
          ownerRef: "owner-1",
          idempotencyKey: "race-change",
        },
        ctl
      )
    );
    expect(posts(duffel, /^\/air\/order_changes\/.+\/actions\/confirm$/u)).toBe(
      1
    );

    const cancelAsk = await desk.askToCancel(booking.id, "owner-1", ctl);
    if (!cancelAsk.ok) throw new Error(cancelAsk.refusal);
    await eight(() =>
      desk.cancel(
        {
          ask: cancelAsk.value,
          yes: { subject: cancelAsk.value.approval.subject },
          ownerRef: "owner-1",
          idempotencyKey: "race-cancel",
        },
        ctl
      )
    );
    expect(
      posts(duffel, /^\/air\/order_cancellations\/.+\/actions\/confirm$/u)
    ).toBe(1);
    expect((await bookings.get(booking.id))?.status).toBe("cancelled");
    expect(bookings.all()).toHaveLength(1);
  });
});
