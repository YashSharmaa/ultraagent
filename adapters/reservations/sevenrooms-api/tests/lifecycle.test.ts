import { describePartnerLifecycle } from "@tests/helpers/booking-partner-lifecycle";
import { createSevenRoomsPort } from "../port";
import { fakeSevenRooms } from "./fake";

const evening = Array.from(
  { length: 12 },
  (_, index) =>
    `${String(17 + Math.floor(index / 2))}:${index % 2 === 0 ? "00" : "30"}`
);

describePartnerLifecycle("SevenRooms", {
  create: createSevenRoomsPort,
  env: {
    SEVENROOMS_CLIENT_ID: "fake-id",
    SEVENROOMS_CLIENT_SECRET: "fake-secret",
  },
  fake: (faults, deposit) => {
    const fake = fakeSevenRooms({
      open: evening,
      faults,
      cost: deposit === undefined ? undefined : deposit / 100,
    });
    return {
      fetch: fake.fetch,
      live: () =>
        fake.reservations.filter((one) => one.status === "CONFIRMED").length,
      made: () => fake.reservations.length,
    };
  },
  venueId: "venue-ahoy",
  currency: "USD",
  faults: ["taken_after_lock", "answer_lost"],
  deposits: true,
});
