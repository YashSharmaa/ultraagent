import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { duffelDefinition } from "./definition";

describeAdapterContract("duffel", {
  definition: duffelDefinition,
  env: { DUFFEL_API_TOKEN: "duffel_test_contract" },
  expectedHost: "api.duffel.com",
  respond: () =>
    Response.json({
      data: {
        id: "orq_1",
        offers: [
          {
            id: "off_1",
            total_amount: "120.50",
            total_currency: "USD",
            owner: { name: "Duffel Airways" },
            slices: [
              {
                duration: "PT2H30M",
                segments: [
                  {
                    departing_at: "2026-12-04T08:00:00",
                    arriving_at: "2026-12-04T10:30:00",
                    marketing_carrier: {
                      iata_code: "ZZ",
                      name: "Duffel Airways",
                    },
                    marketing_carrier_flight_number: "101",
                  },
                ],
              },
            ],
            passengers: [{ id: "pas_1" }],
          },
        ],
      },
    }),
  exercise: async (port, ctl) => {
    await port.search(
      { from: "JFK", to: "ORD", departOn: "2026-12-04", adults: 1 },
      ctl
    );
  },
});
