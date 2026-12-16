/**
 * Today's weather, read in code from what the search we already have answered (decision AT8): a
 * live weather feed's line, or the snippets a search returned. Only figures and a few fixed words
 * come out of it (the high, the low, the temperature now, the chance of rain, and one condition
 * from a closed list), so nothing a site wrote reaches a person as if we had said it, and a figure
 * the text does not give is never filled in. Pure.
 */

/** What a weather text says about today, as far as it says it. */
export interface WeatherReading {
  readonly highC?: number | undefined;
  readonly lowC?: number | undefined;
  readonly nowC?: number | undefined;
  /** The chance of rain, 0 to 100. */
  readonly rainChance?: number | undefined;
  /** Rain, showers or a storm named for the day, with no "no rain" beside it. */
  readonly rainNamed: boolean;
  /** One condition from the closed list, as the text named it first. */
  readonly sky?: string | undefined;
}

/** The conditions a line may name, longest first so "light rain" wins over "rain". */
const skies = [
  "thunderstorms",
  "thunderstorm",
  "heavy rain",
  "light rain",
  "scattered showers",
  "showers",
  "drizzle",
  "rain",
  "partly cloudy",
  "mostly cloudy",
  "mostly sunny",
  "overcast",
  "cloudy",
  "sunny",
  "clear",
  "haze",
  "hazy",
  "fog",
  "mist",
  "smoke",
  "snow",
  "windy",
  "humid",
] as const;

function celsius(value: number, unit: string | undefined) {
  const degrees = unit?.toUpperCase() === "F" ? ((value - 32) * 5) / 9 : value;
  return Math.round(degrees);
}

function firstNumber(pattern: RegExp, text: string) {
  const match = pattern.exec(text);
  if (!match?.[1]) return undefined;
  const value = Number(match[1]);
  return Number.isFinite(value) ? { value, unit: match[2] } : undefined;
}

/** A reading of one text, or nothing where it holds no figure and no condition at all. */
export function readWeather(text: string): WeatherReading | undefined {
  const plain = text
    .normalize("NFKC")
    .replaceAll(/\s+/gu, " ")
    .replaceAll(/º/gu, "°");
  const degree = String.raw`(-?\d{1,3}(?:\.\d)?)\s*°\s*([CF])?`;
  const high =
    firstNumber(
      new RegExp(
        String.raw`\b(?:high|max(?:imum)?)\b[^0-9°-]{0,12}${degree}`,
        "iu"
      ),
      plain
    ) ??
    firstNumber(
      new RegExp(
        String.raw`${degree}[^0-9]{0,6}\b(?:high|max(?:imum)?)\b`,
        "iu"
      ),
      plain
    );
  const low =
    firstNumber(
      new RegExp(
        String.raw`\b(?:low|min(?:imum)?)\b[^0-9°-]{0,12}${degree}`,
        "iu"
      ),
      plain
    ) ??
    firstNumber(
      new RegExp(
        String.raw`${degree}[^0-9]{0,6}\b(?:low|min(?:imum)?)\b`,
        "iu"
      ),
      plain
    );
  const now = firstNumber(
    new RegExp(
      String.raw`\b(?:now|currently|current(?:ly)?|temperature(?: is)?|it'?s)\b[^0-9°-]{0,12}${degree}`,
      "iu"
    ),
    plain
  );
  const anyDegree = firstNumber(new RegExp(degree, "u"), plain);
  const chance =
    firstNumber(
      /(\d{1,3})\s*%\s*(?:chance\s+(?:of\s+)?)?(?:rain|precipitation|showers|thunderstorms?)/iu,
      plain
    ) ??
    firstNumber(
      /(?:chance of (?:rain|precipitation|showers)|precipitation|rain chance)[^0-9]{0,16}(\d{1,3})\s*%/iu,
      plain
    );
  const noRain = /\b(?:no|zero|0%)\s+(?:chance of\s+)?rain\b|\bdry\b/iu.test(
    plain
  );
  const rainNamed =
    !noRain &&
    /\b(?:rain|rainy|showers?|drizzle|thunderstorms?|downpour)\b/iu.test(plain);
  const lower = plain.toLowerCase();
  const sky = skies
    .map((word) => ({ word, at: lower.indexOf(word) }))
    .filter(({ at }) => at >= 0)
    .toSorted(
      (one, other) => one.at - other.at || other.word.length - one.word.length
    )[0]?.word;
  const reading: WeatherReading = {
    highC: high === undefined ? undefined : celsius(high.value, high.unit),
    lowC: low === undefined ? undefined : celsius(low.value, low.unit),
    nowC:
      now === undefined
        ? high === undefined && low === undefined && anyDegree !== undefined
          ? celsius(anyDegree.value, anyDegree.unit)
          : undefined
        : celsius(now.value, now.unit),
    rainChance:
      chance === undefined
        ? undefined
        : Math.min(100, Math.max(0, Math.round(chance.value))),
    rainNamed,
    sky,
  };
  const saysAnything =
    reading.highC !== undefined ||
    reading.lowC !== undefined ||
    reading.nowC !== undefined ||
    reading.rainChance !== undefined ||
    reading.sky !== undefined;
  return saysAnything ? reading : undefined;
}

/** One line of what it read, figures only where the text gave them: "31° high, 18° low, sunny". */
export function weatherLine(reading: WeatherReading) {
  const parts: string[] = [];
  if (reading.highC !== undefined) parts.push(`${String(reading.highC)}° high`);
  if (reading.lowC !== undefined) parts.push(`${String(reading.lowC)}° low`);
  if (
    reading.highC === undefined &&
    reading.lowC === undefined &&
    reading.nowC !== undefined
  ) {
    parts.push(`${String(reading.nowC)}° now`);
  }
  if (reading.sky !== undefined) parts.push(reading.sky);
  if (reading.rainChance !== undefined) {
    parts.push(`${String(reading.rainChance)}% chance of rain`);
  }
  return parts.join(", ");
}

/** Whether rain looks likely: a chance at least `chance`, or rain named where no chance is given. */
export function rainLikely(reading: WeatherReading, chance: number) {
  if (reading.rainChance !== undefined) return reading.rainChance >= chance;
  return reading.rainNamed;
}
