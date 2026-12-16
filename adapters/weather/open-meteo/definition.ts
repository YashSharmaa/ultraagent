import { defineAdapter, noFreeProbe } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { openMeteoHandling } from "./handling";
import { createOpenMeteoPort } from "./port";

/** Open-Meteo's paid forecast, air-quality and geocoding APIs (KH6). Priced per plan, not per call. */
export const openMeteoDefinition: AdapterFor<"weather"> = defineAdapter({
  // Its own mapper (`port.ts`, `weather.unauthorized`) reads a 401 or 403 as our key refused (RAP11).
  forbiddenIsTheKey: true,
  probe: noFreeProbe.metered,
  requiredEnv: ["OPEN_METEO_API_KEY"],
  create: createOpenMeteoPort,
  handling: openMeteoHandling,
});
