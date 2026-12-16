import { describePartnerLifecycle } from "@tests/helpers/booking-partner-lifecycle";
import { createOpenTablePort } from "../port";
import { fakeOpenTable } from "./fake";

const evening = Array.from(
  { length: 12 },
  (_, index) =>
    `${String(17 + Math.floor(index / 2))}:${index % 2 === 0 ? "00" : "30"}`
);

describePartnerLifecycle("OpenTable", {
  create: createOpenTablePort,
  env: {
    OPENTABLE_CLIENT_ID: "fake-id",
    OPENTABLE_CLIENT_SECRET: "fake-secret",
  },
  fake: (faults, deposit) => {
    const fake = fakeOpenTable({ open: evening, deposit, faults });
    return {
      fetch: fake.fetch,
      live: () =>
        fake.tables.filter((one) => one.status === "Confirmed").length,
      made: () => fake.tables.length,
    };
  },
  venueId: "1234",
  currency: "USD",
  faults: ["taken_after_lock", "answer_lost"],
  deposits: true,
});
