/**
 * Open-Meteo's forecast, air-quality and geocoding APIs (F16). One call to place a name, one for
 * the figures (current, apparent temperature, wind and gusts, today and tomorrow, and the chance of
 * rain hour by hour, SXS2-7), and one for air quality, which may fail on its own without taking the
 * weather with it. Commercial use needs the paid API: the same requests on `customer-` hosts with
 * `apikey`, which is this adapter's one key. What goes is a place's name or its coordinates, and
 * nothing of the person. The times, the days and the zone it gives are read only in the shapes a
 * clock or a calendar reads, since code writes them into the figures a model reads: anything else
 * fails closed (SXS2-7, SXS3-2).
 */
import { z } from "zod";
import { PortError } from "@core/ports/common";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import { conditionsOf, weatherPlaceUnknown } from "@core/ports/weather";
import type { Weather, WeatherPort, WeatherQuery } from "@core/ports/weather";

/** Each call's own limit: a weather answer that waits longer is worse than a search's. */
const callLimitMs = 4000;

export const openMeteoHosts = {
  forecast: "customer-api.open-meteo.com",
  airQuality: "customer-air-quality-api.open-meteo.com",
  geocoding: "customer-geocoding-api.open-meteo.com",
} as const;

const placeSchema = z.looseObject({
  name: z.string(),
  latitude: z.number(),
  longitude: z.number(),
  country_code: z.string().optional(),
  admin1: z.string().optional(),
  country: z.string().optional(),
  timezone: z.string().optional(),
});
const geocodingSchema = z.looseObject({
  results: z.array(placeSchema).optional(),
});

/** A local time as the vendor gives one: YYYY-MM-DDTHH:MM. */
const localTime = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/u);
/** A day as the vendor gives one, YYYY-MM-DD: code writes it into the day's line (SXS3-2). */
const localDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u);

const forecastSchema = z.looseObject({
  // An IANA name, such as Australia/Sydney, or GMT: nothing a sentence could hide in.
  timezone: z
    .string()
    .regex(/^[A-Za-z_]{1,32}(?:\/[A-Za-z0-9_+-]{1,32}){0,2}$/u),
  current: z.looseObject({
    time: localTime,
    temperature_2m: z.number(),
    apparent_temperature: z.number().nullable().optional(),
    relative_humidity_2m: z.number().nullable().optional(),
    wind_speed_10m: z.number().nullable().optional(),
    wind_gusts_10m: z.number().nullable().optional(),
    weather_code: z.number().nullable().optional(),
  }),
  daily: z
    .looseObject({
      time: z.array(localDay),
      temperature_2m_max: z.array(z.number().nullable()).optional(),
      temperature_2m_min: z.array(z.number().nullable()).optional(),
      weather_code: z.array(z.number().nullable()).optional(),
      precipitation_probability_max: z.array(z.number().nullable()).optional(),
    })
    .optional(),
  hourly: z
    .looseObject({
      time: z.array(localTime),
      precipitation_probability: z.array(z.number().nullable()).optional(),
    })
    .optional(),
});

const airSchema = z.looseObject({
  current: z.looseObject({
    us_aqi: z.number().nullable().optional(),
    pm2_5: z.number().nullable().optional(),
  }),
});

const orUndefined = <T>(value: T | null | undefined) => value ?? undefined;

function dayOf(daily: z.infer<typeof forecastSchema>["daily"], index: number) {
  const date = daily?.time[index];
  if (date === undefined) return undefined;
  return {
    date,
    highC: orUndefined(daily?.temperature_2m_max?.[index]),
    lowC: orUndefined(daily?.temperature_2m_min?.[index]),
    conditions: conditionsOf(orUndefined(daily?.weather_code?.[index])),
    rainChancePercent: orUndefined(
      daily?.precipitation_probability_max?.[index]
    ),
  };
}

/** The hours from the one `now` is in, each with its chance of rain where the vendor gave one. */
function hoursFrom(
  hourly: z.infer<typeof forecastSchema>["hourly"],
  now: string
) {
  const fromHour = `${now.slice(0, 13)}:00`;
  return (hourly?.time ?? []).flatMap((time, index) =>
    time < fromHour
      ? []
      : [
          {
            time,
            rainChancePercent: orUndefined(
              hourly?.precipitation_probability?.[index]
            ),
          },
        ]
  );
}

export function createOpenMeteoPort(
  deps: Pick<AdapterDeps, "env" | "fetch" | "now">
): WeatherPort {
  const key = deps.env.OPEN_METEO_API_KEY?.trim() ?? "";

  async function read<T>(
    host: string,
    path: string,
    params: Record<string, string>,
    schema: z.ZodType<T>,
    ctl: Ctl
  ): Promise<T> {
    const url = new URL(`https://${host}${path}`);
    for (const [name, value] of Object.entries(params)) {
      url.searchParams.set(name, value);
    }
    url.searchParams.set("apikey", key);
    let response: Response;
    try {
      response = await deps.fetch(url, {
        headers: { accept: "application/json" },
        signal: AbortSignal.any([ctl.signal, AbortSignal.timeout(callLimitMs)]),
      });
    } catch (cause) {
      throw new PortError(
        "weather.unreachable",
        "The weather source did not answer.",
        {
          retryable: true,
          cause,
        }
      );
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new PortError(
        response.status === 401 || response.status === 403
          ? "weather.unauthorized"
          : "weather.failed",
        `The weather source answered ${String(response.status)}.`,
        { retryable: response.status === 429 || response.status >= 500 }
      );
    }
    const parsed = schema.safeParse(await response.json());
    if (!parsed.success) {
      throw new PortError(
        "weather.unreadable",
        "The weather source answered in a shape we do not read."
      );
    }
    return parsed.data;
  }

  async function placeOf(query: WeatherQuery, ctl: Ctl) {
    if (query.latitude !== undefined && query.longitude !== undefined) {
      return {
        name: query.place ?? "Where you are",
        latitude: query.latitude,
        longitude: query.longitude,
      };
    }
    const name = query.place?.trim() ?? "";
    if (name === "") {
      throw new PortError(weatherPlaceUnknown, "No place was named.");
    }
    const found = await read(
      openMeteoHosts.geocoding,
      "/v1/search",
      {
        name: name.slice(0, 100),
        count: "10",
        language: "en",
        format: "json",
      },
      geocodingSchema,
      ctl
    );
    const results = found.results ?? [];
    const country = query.country?.toUpperCase();
    const best =
      (country === undefined
        ? undefined
        : results.find((each) => each.country_code === country)) ?? results[0];
    if (!best) {
      throw new PortError(weatherPlaceUnknown, "No such place was found.");
    }
    return {
      name: [best.name, best.admin1, best.country]
        .filter((part): part is string => Boolean(part))
        .join(", "),
      latitude: best.latitude,
      longitude: best.longitude,
    };
  }

  return {
    async forecast(query, ctl) {
      const started = deps.now();
      const place = await placeOf(query, ctl);
      const at = {
        latitude: place.latitude.toFixed(4),
        longitude: place.longitude.toFixed(4),
        timezone: "auto",
      };
      const [forecast, air] = await Promise.all([
        read(
          openMeteoHosts.forecast,
          "/v1/forecast",
          {
            ...at,
            current:
              "temperature_2m,apparent_temperature,relative_humidity_2m,wind_speed_10m,wind_gusts_10m,weather_code",
            daily:
              "temperature_2m_max,temperature_2m_min,weather_code,precipitation_probability_max",
            hourly: "precipitation_probability",
            forecast_days: "2",
            wind_speed_unit: "kmh",
          },
          forecastSchema,
          ctl
        ),
        // Air quality is a figure beside the weather: its failure leaves it out, never the rest.
        read(
          openMeteoHosts.airQuality,
          "/v1/air-quality",
          { ...at, current: "us_aqi,pm2_5" },
          airSchema,
          ctl
        ).catch(() => undefined),
      ]);
      // Billed by the call, as a lookup is.
      ctl.account?.({ kind: "search", calls: air ? 3 : 2, state: "finished" });
      const { current, daily, hourly } = forecast;
      const usAqi = orUndefined(air?.current.us_aqi);
      const weather: Weather = {
        place: place.name,
        zone: forecast.timezone,
        observedAt: current.time,
        now: {
          temperatureC: current.temperature_2m,
          apparentC: orUndefined(current.apparent_temperature),
          windKph: orUndefined(current.wind_speed_10m),
          gustKph: orUndefined(current.wind_gusts_10m),
          humidityPercent: orUndefined(current.relative_humidity_2m),
          conditions: conditionsOf(orUndefined(current.weather_code)),
        },
        today: dayOf(daily, 0),
        tomorrow: dayOf(daily, 1),
        airQuality:
          usAqi === undefined
            ? undefined
            : { usAqi, pm25: orUndefined(air?.current.pm2_5) },
        hours: hoursFrom(hourly, current.time),
        source: {
          name: "Open-Meteo",
          url: `https://open-meteo.com/en/docs#latitude=${at.latitude}&longitude=${at.longitude}`,
          attribution: "Weather data by Open-Meteo.com (CC BY 4.0)",
        },
        latencyMs: deps.now() - started,
      };
      return weather;
    },
  };
}
