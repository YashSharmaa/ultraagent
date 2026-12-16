import { describePartnerLifecycle } from "@tests/helpers/booking-partner-lifecycle";
import { createReserveWithGooglePort } from "../port";
import { fakeBookingServer } from "./fake";

/** Every half hour from 17:00 to 22:30 in New York, as seconds since the epoch, on 2026-11-20 (UTC-5). */
const openStarts = (day: string) =>
  day === "2026-11-20" || day === "2026-11-21"
    ? Array.from(
        { length: 12 },
        (_, index) =>
          Date.UTC(
            2026,
            10,
            20,
            22 + Math.floor(index / 2),
            index % 2 === 0 ? 0 : 30
          ) / 1000
      )
    : [];

describePartnerLifecycle("Reserve with Google (Booking Server v3)", {
  create: createReserveWithGooglePort,
  env: {
    BOOKING_SERVER_URL: "https://booking.provider.example",
    BOOKING_SERVER_USER: "fake-user",
    BOOKING_SERVER_PASSWORD: "fake-password",
  },
  fake: (faults, deposit) => {
    const fake = fakeBookingServer({
      openStarts,
      faults,
      depositMicros: deposit === undefined ? undefined : deposit * 10_000,
    });
    return {
      fetch: fake.fetch,
      live: () =>
        fake.bookings.filter((one) => one.status === "CONFIRMED").length,
      made: () => fake.bookings.length,
    };
  },
  venueId: "merchant-1/dining",
  currency: "USD",
  faults: ["taken_after_lock", "answer_lost"],
  deposits: false,
});
