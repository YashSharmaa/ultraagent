import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { openMeteoDefinition } from "./definition";

describeAdapterContract("open-meteo", {
  definition: openMeteoDefinition,
  env: { OPEN_METEO_API_KEY: "open-meteo-key-for-tests" },
  // Three paid hosts (geocoding, forecast, air quality), so no single expected host: the port
  // test checks each call goes to its own `customer-` host with the key.
  respond: () =>
    Response.json({
      results: [
        {
          name: "Sydney",
          latitude: -33.87,
          longitude: 151.21,
          country_code: "AU",
        },
      ],
    }),
  exercise: async (port, ctl) => {
    await port.forecast({ place: "Sydney" }, ctl).catch(() => undefined);
  },
});
