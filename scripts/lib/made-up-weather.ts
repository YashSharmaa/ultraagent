/**
 * The weather port's vendor, made up (F16, KH6), for a lane whose made-up web stands in for the
 * real one: Open-Meteo's three answers in the shape the adapter reads. Every figure is made up.
 * The place it knows is Sydney; any other name finds nothing. Undefined for any other host or path.
 */

/** Sydney's own day and time as the run goes, so the made-up figures are dated for that day. */
const inSydney = (at: Date, options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat("en-AU", {
    timeZone: "Australia/Sydney",
    ...options,
  }).format(at);
const runAt = Date.now();

/** Sydney's date, `YYYY-MM-DD`, `days` after the run started. */
const sydneyDate = (days: number) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Sydney" }).format(
    new Date(runAt + days * 86_400_000)
  );

export function weatherVendor(host: string, url: URL) {
  if (
    host === "customer-geocoding-api.open-meteo.com" &&
    url.pathname === "/v1/search"
  ) {
    const asked = (url.searchParams.get("name") ?? "").toLowerCase();
    return asked.includes("sydney")
      ? {
          results: [
            {
              name: "Sydney",
              latitude: -33.8678,
              longitude: 151.2073,
              country_code: "AU",
              admin1: "New South Wales",
              country: "Australia",
              timezone: "Australia/Sydney",
            },
          ],
        }
      : {};
  }
  if (
    host === "customer-api.open-meteo.com" &&
    url.pathname === "/v1/forecast"
  ) {
    return {
      timezone: "Australia/Sydney",
      current: {
        time: `${sydneyDate(0)}T${inSydney(new Date(runAt - 15 * 60_000), { hour: "2-digit", minute: "2-digit", hourCycle: "h23" })}`,
        temperature_2m: 21.4,
        apparent_temperature: 20.6,
        relative_humidity_2m: 64,
        wind_speed_10m: 18,
        wind_gusts_10m: 31,
        weather_code: 2,
      },
      daily: {
        time: [sydneyDate(0), sydneyDate(1)],
        temperature_2m_max: [24, 23],
        temperature_2m_min: [16, 15],
        weather_code: [2, 3],
        precipitation_probability_max: [10, 40],
      },
    };
  }
  if (
    host === "customer-air-quality-api.open-meteo.com" &&
    url.pathname === "/v1/air-quality"
  ) {
    return { current: { us_aqi: 28, pm2_5: 5.4 } };
  }
  return undefined;
}
