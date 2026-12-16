import { describePartnerLifecycle } from "@tests/helpers/booking-partner-lifecycle";
import { createResyPort } from "../port";
import { fakeResy } from "./fake";

const evening = Array.from(
  { length: 12 },
  (_, index) =>
    `${String(17 + Math.floor(index / 2))}:${index % 2 === 0 ? "00" : "30"}`
);

describePartnerLifecycle("Resy", {
  create: createResyPort,
  env: { RESY_API_KEY: "fake-key", RESY_AUTH_TOKEN: "fake-token" },
  fake: (faults) => {
    const fake = fakeResy({ open: evening, faults });
    return {
      fetch: fake.fetch,
      live: () => fake.held.filter((one) => !one.cancelled).length,
      made: () => fake.held.length,
    };
  },
  venueId: "1505",
  currency: "USD",
  faults: ["taken_after_lock", "answer_lost"],
  deposits: false,
});
