import { describePartnerLifecycle } from "@tests/helpers/booking-partner-lifecycle";
import { createTheForkPort } from "../port";
import { fakeTheFork } from "./fake";

const evening = Array.from(
  { length: 12 },
  (_, index) =>
    `${String(17 + Math.floor(index / 2))}:${index % 2 === 0 ? "00" : "30"}`
);

describePartnerLifecycle("TheFork", {
  create: createTheForkPort,
  env: { THEFORK_CLIENT_ID: "fake-id", THEFORK_CLIENT_SECRET: "fake-secret" },
  fake: (faults, deposit) => {
    const fake = fakeTheFork({
      open: evening,
      prepayment: deposit === undefined ? undefined : deposit / 100,
      faults,
    });
    return {
      fetch: fake.fetch,
      live: () =>
        fake.reservations.filter((one) => one.status === "RECORDED").length,
      made: () => fake.reservations.length,
    };
  },
  venueId: "c564869f-225a-4cb6-b124-2214a6216ec1",
  currency: "EUR",
  faults: ["taken_after_lock", "answer_lost"],
  deposits: true,
});
