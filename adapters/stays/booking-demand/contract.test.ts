/**
 * The adapter contract for Booking.com Demand, against our fake of its documented wire (round 2, BT).
 */
import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { createFakeBookingDemand } from "@tests/helpers/fake-booking-demand";
import { bookingDemandDefinition } from "./definition";

const fake = createFakeBookingDemand({
  now: () => Date.parse("2026-11-20T12:00:00Z"),
  apiKey: "contract-key",
  affiliateId: "424242",
  payAtProperty: true,
});

describeAdapterContract("booking-demand", {
  definition: bookingDemandDefinition,
  env: {
    BOOKING_DEMAND_API_KEY: "contract-key",
    BOOKING_DEMAND_AFFILIATE_ID: "424242",
  },
  expectedHost: "demandapi-sandbox.booking.com",
  respond: (request) =>
    fake.fetch(request.url, {
      method: request.method,
      headers: request.headers,
      body: request.body === "" ? undefined : request.body,
    }),
  exercise: async (port, ctl) => {
    await port.search(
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
  },
});
