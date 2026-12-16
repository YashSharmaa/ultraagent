import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { nowbookitDefinition } from "./definition";

describeAdapterContract("nowbookit", {
  definition: nowbookitDefinition,
  env: { NOWBOOKIT_API_KEY: "nbi-key-for-tests", NOWBOOKIT_UAT: "1" },
  expectedHost: "platform.uat.nowbookit.com",
  market: "au",
  respond: () =>
    Response.json([
      {
        venueId: "venue-1",
        date: "2026-12-04",
        isVenueOpen: true,
        availableServices: [
          {
            serviceId: "dinner",
            serviceName: "Dinner",
            availableSections: [
              { sectionId: "main", availableTimes: ["20:00:00"] },
            ],
          },
        ],
      },
    ]),
  exercise: async (port, ctl) => {
    await port.search(
      {
        name: "Sample Bistro",
        placeId: "venue-1",
        partySize: 2,
        at: "2026-12-04T20:00",
      },
      ctl
    );
  },
});
