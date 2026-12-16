/** The weather source's figures in words and on the card, written in code from numbers (F16). */
import { describe, expect, it } from "vitest";
import {
  airQualityBand,
  metricWeatherUnits,
  weatherCard,
  weatherFacts,
  weatherUnitsOf,
} from "../weather";
import type { Weather } from "../weather";

const sydney: Weather = {
  place: "Sydney, New South Wales, Australia",
  zone: "Australia/Sydney",
  observedAt: "2026-11-14T18:15",
  now: {
    temperatureC: 15.9,
    apparentC: 10.2,
    windKph: 37,
    gustKph: 59.4,
    humidityPercent: 61,
    conditions: "mainly clear",
  },
  today: {
    date: "2026-11-14",
    highC: 17.2,
    lowC: 10.4,
    conditions: "light showers",
  },
  tomorrow: {
    date: "2026-11-15",
    highC: 18.6,
    lowC: 11.1,
    conditions: "light drizzle",
    rainChancePercent: 40,
  },
  airQuality: { usAqi: 42, pm25: 8.26 },
  source: {
    name: "Open-Meteo",
    url: "https://open-meteo.com/en/docs#latitude=-33.8688&longitude=151.2093",
    attribution: "Weather data by Open-Meteo.com (CC BY 4.0)",
  },
  latencyMs: 410,
};

describe("the weather source's figures", () => {
  it("carry every figure a weather answer gives and air quality, as numbers", () => {
    const facts = weatherFacts(sydney);
    expect(facts).toContain("Now: 16°C, mainly clear.");
    expect(facts).toContain("Feels like: 10°C.");
    expect(facts).toContain("Wind: 37 km/h, gusts to 59 km/h.");
    expect(facts).toContain(
      "Today (2026-11-14): high 17°C, low 10°C, light showers"
    );
    expect(facts).toContain(
      "Tomorrow (2026-11-15): high 19°C, low 11°C, light drizzle, 40% chance of rain"
    );
    expect(facts).toContain("Air quality: US AQI 42, good, PM2.5 8.3 µg/m³.");
    expect(facts.split("\n").at(-1)).toBe(`Source: ${sydney.source.url}`);
  });

  it("leave out a figure the vendor did not give, never fill one in", () => {
    const thin = weatherFacts({
      ...sydney,
      now: { temperatureC: 20 },
      today: undefined,
      tomorrow: undefined,
      airQuality: undefined,
    });
    expect(thin).not.toMatch(/feels|wind|air quality|today|tomorrow/iu);
    expect(thin).toContain("Now: 20°C.");
  });

  it("name the EPA's band for each air quality index", () => {
    expect([0, 50, 51, 101, 151, 201, 301].map(airQualityBand)).toEqual([
      "good",
      "good",
      "moderate",
      "unhealthy for sensitive groups",
      "unhealthy",
      "very unhealthy",
      "hazardous",
    ]);
  });

  it("make the same fixed card every time, with the source's link and licence", () => {
    expect(weatherCard(sydney)).toEqual({
      title: "Sydney",
      lines: [
        "16°C, mainly clear, feels like 10°C",
        "Wind 37 km/h, gusts 59 km/h",
        "Today 17°C / 10°C",
        "Air 42 (good)",
      ],
      link: sydney.source.url,
      attribution: "Weather data by Open-Meteo.com (CC BY 4.0)",
    });
  });
});

// Acceptance round 2, step S2 (scenario 53): "right now" was answered in °F and mph for someone
// in India. The figures are the vendor's metric numbers, turned by code into their country's units,
// so no model converts one (decision SXS2-S2-6).
describe("the weather in their units (S2)", () => {
  it("reads their country's units, metric where it is unknown", () => {
    expect(weatherUnitsOf("IN")).toEqual(metricWeatherUnits);
    expect(weatherUnitsOf("au")).toEqual(metricWeatherUnits);
    expect(weatherUnitsOf(undefined)).toEqual(metricWeatherUnits);
    expect(weatherUnitsOf(" ")).toEqual(metricWeatherUnits);
    expect(weatherUnitsOf("US")).toEqual({ temperature: "°F", speed: "mph" });
    expect(weatherUnitsOf("pr")).toEqual({ temperature: "°F", speed: "mph" });
    // The United Kingdom keeps Celsius and gives wind in miles an hour.
    expect(weatherUnitsOf("GB")).toEqual({ temperature: "°C", speed: "mph" });
  });

  it("writes every temperature and speed in them, and leaves the rest as the vendor gave it", () => {
    const facts = weatherFacts(sydney, weatherUnitsOf("US"));
    expect(facts).toContain("Now: 61°F, mainly clear.");
    expect(facts).toContain("Feels like: 50°F.");
    expect(facts).toContain("Wind: 23 mph, gusts to 37 mph.");
    expect(facts).toContain(
      "Today (2026-11-14): high 63°F, low 51°F, light showers"
    );
    expect(facts).toContain("Humidity: 61%.");
    expect(facts).toContain("Air quality: US AQI 42, good, PM2.5 8.3 µg/m³.");
    expect(facts).not.toMatch(/°C|km\/h/u);
    // Their own units are the metric default for a metric country.
    expect(weatherFacts(sydney, weatherUnitsOf("IN"))).toBe(
      weatherFacts(sydney)
    );
  });

  it("draws the card in them too", () => {
    expect(weatherCard(sydney, weatherUnitsOf("US")).lines).toEqual([
      "61°F, mainly clear, feels like 50°F",
      "Wind 23 mph, gusts 37 mph",
      "Today 63°F / 51°F",
      "Air 42 (good)",
    ]);
  });
});

// The acceptance run of 2026-11-26 (scenario 02): "What's the weather in Bengaluru right now, and
// should I carry an umbrella this evening?" got "I couldn't verify live conditions" from a
// forecast page, since the source read no hour of rain, so "this evening" had nothing to stand on.
// The rest of today's hours now give one rain line, written in code from the numbers (SXS2-7).
/** Hours of the forecast, each with its chance of rain. */
const hours = (chances: readonly (readonly [string, number])[]) =>
  chances.map(([time, rainChancePercent]) => ({ time, rainChancePercent }));

describe("the rain line for the rest of today (SXS2-7)", () => {
  const bengaluru: Weather = {
    ...sydney,
    place: "Bengaluru",
    zone: "Asia/Kolkata",
    observedAt: "2026-11-26T13:15",
    hours: hours([
      ["2026-11-26T13:00", 20],
      ["2026-11-26T14:00", 25],
      ["2026-11-26T15:00", 30],
      ["2026-11-26T16:00", 45],
      ["2026-11-26T17:00", 55],
      ["2026-11-26T18:00", 60],
      ["2026-11-26T19:00", 50],
      ["2026-11-26T20:00", 30],
      ["2026-11-26T21:00", 10],
      ["2026-11-27T02:00", 80],
    ]),
  };

  it("says when rain is likely this afternoon and evening, and how likely at most", () => {
    expect(weatherFacts(bengaluru)).toContain(
      "Rain for the rest of today: likely 16:00 to 20:00, up to 60% chance."
    );
    // Tomorrow's small hours are not today's.
    expect(weatherFacts(bengaluru)).not.toContain("80%");
  });

  it("names each window where there are two", () => {
    expect(
      weatherFacts({
        ...bengaluru,
        hours: hours([
          ["2026-11-26T13:00", 70],
          ["2026-11-26T14:00", 40],
          ["2026-11-26T15:00", 20],
          ["2026-11-26T18:00", 50],
        ]),
      })
    ).toContain(
      "Rain for the rest of today: likely 13:00 to 15:00 and 18:00 to 19:00, up to 70% chance."
    );
  });

  it("says it is unlikely where no hour reaches the bar, and nothing where no hour was given", () => {
    expect(
      weatherFacts({
        ...bengaluru,
        hours: hours([
          ["2026-11-26T13:00", 10],
          ["2026-11-26T19:00", 20],
        ]),
      })
    ).toContain(
      "Rain for the rest of today: unlikely, at most 20% chance in any hour."
    );
    expect(weatherFacts({ ...bengaluru, hours: undefined })).not.toContain(
      "Rain for the rest of today"
    );
    expect(weatherFacts({ ...bengaluru, hours: [] })).not.toContain(
      "Rain for the rest of today"
    );
  });
});
