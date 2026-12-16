import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { yelpReservationsDefinition } from "./definition";

describeAdapterContract("yelp-reservations", {
  definition: yelpReservationsDefinition,
  env: { YELP_API_KEY: "yelp-key-for-tests" },
  expectedHost: "api.yelp.com",
  market: "us",
  respond: () =>
    Response.json({
      reservation_times: [
        {
          date: "2026-12-04",
          times: [{ time: "20:00", credit_card_required: false }],
        },
      ],
      covers_range: { min_party_size: 1, max_party_size: 10 },
    }),
  exercise: async (port, ctl) => {
    await port.search(
      {
        name: "Sample Bistro",
        placeId: "sample-bistro-austin",
        partySize: 2,
        at: "2026-12-04T20:00",
      },
      ctl
    );
  },
});
