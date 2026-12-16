import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { reserveWithGoogleDefinition } from "./definition";

describeAdapterContract("reserve-with-google", {
  definition: reserveWithGoogleDefinition,
  env: {
    BOOKING_SERVER_URL: "https://booking.provider.example",
    BOOKING_SERVER_USER: "contract_user",
    BOOKING_SERVER_PASSWORD: "contract_password",
  },
  expectedHost: "booking.provider.example",
  respond: () => Response.json({ slot_time_availability: [] }),
  exercise: async (port, ctl) => {
    await port.search(
      {
        name: "Contract Bistro",
        placeId: "merchant-1/dining",
        partySize: 2,
        at: "2026-12-04T19:30",
      },
      ctl
    );
  },
});
