import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { duffelStaysDefinition } from "./definition";

describeAdapterContract("duffel-stays", {
  definition: duffelStaysDefinition,
  env: { DUFFEL_API_TOKEN: "duffel_test_contract" },
  expectedHost: "api.duffel.com",
  respond: () => Response.json({ data: { results: [] } }),
  exercise: async (port, ctl) => {
    await port.search(
      {
        near: "Union Square",
        point: { latitude: 37.79, longitude: -122.4 },
        checkIn: "2026-12-04",
        checkOut: "2026-12-06",
        guests: 2,
        rooms: 1,
      },
      ctl
    );
  },
});
