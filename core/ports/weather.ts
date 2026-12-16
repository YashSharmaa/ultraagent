/**
 * A weather source (F16, RV-15 and PR-6's air quality): the figures a full weather answer gives,
 * air quality among them, read from a forecast vendor and not from whatever a web search returns.
 * An acceptance test missed "feels like" twice, and air quality was never there: a search snippet
 * rarely carries either. A forecast vendor carries both,
 * always, as numbers.
 *
 * What goes to a vendor is a place's name, or its coordinates, and nothing of the person. The words
 * and the card here are written in code from the numbers, so no vendor text reaches a model as an
 * instruction, and a figure the vendor did not give is left out, never filled in.
 */
import type { Ctl } from "./common";

/** A vendor could not place the name asked about: an answer, not a failure. */
export const weatherPlaceUnknown = "weather.place_unknown";

export interface WeatherQuery {
  /** A place as they named it ("Sydney", "Gurgaon"), when no coordinates are known. */
  readonly place?: string | undefined;
  /** Where they are, when they shared it and the chat may use it. */
  readonly latitude?: number | undefined;
  readonly longitude?: number | undefined;
  /** The country they are in, ISO 3166 alpha-2, to tell two places of one name apart. */
  readonly country?: string | undefined;
}

export interface WeatherNow {
  readonly temperatureC: number;
  /** "Feels like": the vendor's apparent temperature. */
  readonly apparentC?: number | undefined;
  readonly windKph?: number | undefined;
  readonly gustKph?: number | undefined;
  readonly humidityPercent?: number | undefined;
  /** In plain words, from the vendor's condition code: "light rain", "clear". */
  readonly conditions?: string | undefined;
}

export interface WeatherDay {
  /** The day, YYYY-MM-DD, in the place's own time. */
  readonly date: string;
  readonly highC?: number | undefined;
  readonly lowC?: number | undefined;
  readonly conditions?: string | undefined;
  readonly rainChancePercent?: number | undefined;
}

/** One hour of the forecast, for the rain line (SXS2-7). */
export interface WeatherHour {
  /** The hour as the place's own clock shows it: YYYY-MM-DDTHH:MM. */
  readonly time: string;
  readonly rainChancePercent?: number | undefined;
}

export interface AirQuality {
  /** The US EPA index, 0 to 500. */
  readonly usAqi: number;
  readonly pm25?: number | undefined;
}

export interface Weather {
  /** The place as the vendor resolved it: "Sydney, New South Wales, Australia". */
  readonly place: string;
  /** The place's own time zone, IANA. */
  readonly zone: string;
  /** When the figures for now were taken, ISO with the place's offset. */
  readonly observedAt: string;
  readonly now: WeatherNow;
  readonly today?: WeatherDay | undefined;
  readonly tomorrow?: WeatherDay | undefined;
  readonly airQuality?: AirQuality | undefined;
  /**
   * The hours from the one now is in, on the place's own clock, each with its chance of rain, for
   * "should I carry an umbrella this evening?" (SXS2-7). Left out where the vendor gave none.
   */
  readonly hours?: readonly WeatherHour[] | undefined;
  /** The source's own page for this place, for the card, and its name and licence line. */
  readonly source: {
    readonly name: string;
    readonly url: string;
    readonly attribution: string;
  };
  readonly latencyMs: number;
}

export interface WeatherPort {
  forecast(query: WeatherQuery, ctl: Ctl): Promise<Weather>;
}

/** The WMO weather codes a forecast vendor reports, in plain words. */
const conditionWords: ReadonlyMap<number, string> = new Map([
  [0, "clear"],
  [1, "mainly clear"],
  [2, "partly cloudy"],
  [3, "overcast"],
  [45, "fog"],
  [48, "freezing fog"],
  [51, "light drizzle"],
  [53, "drizzle"],
  [55, "heavy drizzle"],
  [56, "light freezing drizzle"],
  [57, "freezing drizzle"],
  [61, "light rain"],
  [63, "rain"],
  [65, "heavy rain"],
  [66, "light freezing rain"],
  [67, "freezing rain"],
  [71, "light snow"],
  [73, "snow"],
  [75, "heavy snow"],
  [77, "snow grains"],
  [80, "light showers"],
  [81, "showers"],
  [82, "heavy showers"],
  [85, "light snow showers"],
  [86, "snow showers"],
  [95, "thunderstorms"],
  [96, "thunderstorms with hail"],
  [99, "thunderstorms with heavy hail"],
]);

/** A WMO code in words, or nothing for a code we do not know. */
export function conditionsOf(code: number | undefined) {
  return code === undefined ? undefined : conditionWords.get(code);
}

/** The US EPA's band for an AQI value, in its own words. */
export function airQualityBand(usAqi: number) {
  if (usAqi <= 50) return "good";
  if (usAqi <= 100) return "moderate";
  if (usAqi <= 150) return "unhealthy for sensitive groups";
  if (usAqi <= 200) return "unhealthy";
  if (usAqi <= 300) return "very unhealthy";
  return "hazardous";
}

/**
 * The units a person reads the weather in (acceptance round 2, step S2; scenario 53, which was
 * answered in °F and mph for someone in India; decision SXS2-S2-6): their country's, and metric
 * wherever their country is unknown. The vendor's numbers are metric, and code turns them.
 */
export interface WeatherUnits {
  readonly temperature: "°C" | "°F";
  readonly speed: "km/h" | "mph";
}

export const metricWeatherUnits: WeatherUnits = Object.freeze({
  temperature: "°C",
  speed: "km/h",
});

/**
 * Where a forecast says Fahrenheit: the United States and the territories its weather service
 * covers, and the few countries that keep it (Liberia, Palau, Micronesia, the Marshall Islands,
 * the Bahamas, the Cayman Islands, Belize). ISO 3166 alpha-2.
 */
const fahrenheitCountries: ReadonlySet<string> = new Set([
  "US",
  "PR",
  "GU",
  "VI",
  "AS",
  "MP",
  "UM",
  "LR",
  "PW",
  "FM",
  "MH",
  "BS",
  "KY",
  "BZ",
]);

/** Where wind is said in miles an hour: those, and the United Kingdom, which keeps °C. */
const mphCountries: ReadonlySet<string> = new Set([
  ...fahrenheitCountries,
  "GB",
]);

/** A country's weather units, from its ISO code in any case; metric where it is unknown. */
export function weatherUnitsOf(country: string | undefined): WeatherUnits {
  const code = country?.trim().toUpperCase();
  if (code === undefined || code === "") return metricWeatherUnits;
  return {
    temperature: fahrenheitCountries.has(code) ? "°F" : "°C",
    speed: mphCountries.has(code) ? "mph" : "km/h",
  };
}

const kphPerMph = 1.609_344;

const inDegrees = (celsius: number, units: WeatherUnits) =>
  units.temperature === "°F" ? (celsius * 9) / 5 + 32 : celsius;
const inSpeed = (kph: number, units: WeatherUnits) =>
  units.speed === "mph" ? kph / kphPerMph : kph;

const degreesIn = (units: WeatherUnits) => (celsius: number) =>
  `${String(Math.round(inDegrees(celsius, units)))}${units.temperature}`;
const speedIn = (units: WeatherUnits) => (kph: number) =>
  `${String(Math.round(inSpeed(kph, units)))} ${units.speed}`;

function dayLine(label: string, day: WeatherDay, units: WeatherUnits) {
  const degrees = degreesIn(units);
  const parts = [
    day.highC === undefined ? undefined : `high ${degrees(day.highC)}`,
    day.lowC === undefined ? undefined : `low ${degrees(day.lowC)}`,
    day.conditions,
    day.rainChancePercent === undefined
      ? undefined
      : `${String(Math.round(day.rainChancePercent))}% chance of rain`,
  ].filter((part): part is string => part !== undefined);
  return parts.length === 0
    ? undefined
    : `${label} (${day.date}): ${parts.join(", ")}`;
}

/** An hour this likely to rain counts as one it is likely to rain in (SXS2-7). */
const rainLikelyFromPercent = 40;

const hourOf = (time: string) => time.slice(11, 16);

/** The hour after one, as its clock shows it: "20:00" after "19:00", "24:00" after "23:00". */
function hourAfter(time: string) {
  const hour = Number(time.slice(11, 13));
  return `${String(hour + 1).padStart(2, "0")}:00`;
}

/**
 * One line on rain for the rest of today (SXS2-7), from the hours the vendor gave on the place's
 * own clock: each run of hours at `rainLikelyFromPercent` or more as a window, "16:00 to 20:00",
 * with the highest chance among them, or that it is unlikely and the highest chance of any hour
 * left. Nothing where no hour of today was given. A number the vendor gave, in code's words.
 */
/** An hour's chance of rain as a whole percent, none as nought. */
const chanceOf = (hour: WeatherHour) => Math.round(hour.rainChancePercent ?? 0);

function rainLine(weather: Weather) {
  const today = weather.observedAt.slice(0, 10);
  const nowHour = `${weather.observedAt.slice(0, 13)}:00`;
  const left = (weather.hours ?? []).filter(
    (hour) =>
      hour.time.slice(0, 10) === today &&
      hour.time >= nowHour &&
      hour.rainChancePercent !== undefined
  );
  if (left.length === 0) return undefined;
  const windows: { from: string; to: string }[] = [];
  // The window being read: the hour it opened and the last hour in it, or none.
  let opened: string | undefined;
  let last = "";
  const close = () => {
    if (opened !== undefined) {
      windows.push({ from: hourOf(opened), to: hourAfter(last) });
    }
    opened = undefined;
  };
  for (const hour of left) {
    const likely = chanceOf(hour) >= rainLikelyFromPercent;
    // A likely hour straight after the last one carries the window on; any other closes it.
    if (
      !likely ||
      (opened !== undefined && hourAfter(last) !== hourOf(hour.time))
    ) {
      close();
    }
    if (likely) {
      opened ??= hour.time;
      last = hour.time;
    }
  }
  close();
  const most = Math.max(...left.map(chanceOf));
  return windows.length === 0
    ? `Rain for the rest of today: unlikely, at most ${String(most)}% chance in any hour.`
    : `Rain for the rest of today: likely ${windows.map(({ from, to }) => `${from} to ${to}`).join(" and ")}, up to ${String(most)}% chance.`;
}

/**
 * The figures as one block of plain lines, written in code, for the turn's lookup context and the
 * weather tool: every line is a number the vendor gave, and a figure it did not give is not there.
 * Temperatures and speeds go in the person's units (`weatherUnitsOf`), turned from the vendor's
 * metric numbers here, so a model never converts one (S2).
 */
export function weatherFacts(
  weather: Weather,
  units: WeatherUnits = metricWeatherUnits
) {
  const { now } = weather;
  const degrees = degreesIn(units);
  const speed = speedIn(units);
  const lines = [
    `${weather.place}, figures from ${weather.source.name} at ${weather.observedAt} (${weather.zone}).`,
    `Now: ${degrees(now.temperatureC)}${now.conditions === undefined ? "" : `, ${now.conditions}`}.`,
    now.apparentC === undefined
      ? undefined
      : `Feels like: ${degrees(now.apparentC)}.`,
    now.windKph === undefined
      ? undefined
      : `Wind: ${speed(now.windKph)}${now.gustKph === undefined ? "" : `, gusts to ${speed(now.gustKph)}`}.`,
    now.humidityPercent === undefined
      ? undefined
      : `Humidity: ${String(Math.round(now.humidityPercent))}%.`,
    weather.today === undefined
      ? undefined
      : dayLine("Today", weather.today, units),
    rainLine(weather),
    weather.tomorrow === undefined
      ? undefined
      : dayLine("Tomorrow", weather.tomorrow, units),
    weather.airQuality === undefined
      ? undefined
      : `Air quality: US AQI ${String(Math.round(weather.airQuality.usAqi))}, ${airQualityBand(weather.airQuality.usAqi)}${weather.airQuality.pm25 === undefined ? "" : `, PM2.5 ${weather.airQuality.pm25.toFixed(1)} µg/m³`}.`,
    `Source: ${weather.source.url}`,
  ];
  return lines.filter((line): line is string => line !== undefined).join("\n");
}

/**
 * The fixed weather card (RV-15: "a source card"): a title, up to four short lines and the
 * source's link and attribution, in the same order every time, so a phone shows the same card
 * whatever the model writes around it. In the person's units, as the figures are.
 */
export function weatherCard(
  weather: Weather,
  units: WeatherUnits = metricWeatherUnits
) {
  const { now } = weather;
  const degrees = degreesIn(units);
  const speed = speedIn(units);
  const first = [
    degrees(now.temperatureC),
    now.conditions,
    now.apparentC === undefined
      ? undefined
      : `feels like ${degrees(now.apparentC)}`,
  ].filter((part): part is string => part !== undefined);
  const wind =
    now.windKph === undefined
      ? undefined
      : `Wind ${speed(now.windKph)}${now.gustKph === undefined ? "" : `, gusts ${speed(now.gustKph)}`}`;
  const today =
    weather.today?.highC === undefined || weather.today.lowC === undefined
      ? undefined
      : `Today ${degrees(weather.today.highC)} / ${degrees(weather.today.lowC)}`;
  const air =
    weather.airQuality === undefined
      ? undefined
      : `Air ${String(Math.round(weather.airQuality.usAqi))} (${airQualityBand(weather.airQuality.usAqi)})`;
  return {
    title: weather.place.split(",")[0] ?? weather.place,
    lines: [
      first.join(", "),
      ...[wind, today, air].filter(
        (line): line is string => line !== undefined
      ),
    ],
    link: weather.source.url,
    attribution: weather.source.attribution,
  };
}
