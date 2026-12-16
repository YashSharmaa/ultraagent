/**
 * A message that is itself a web search goes to search before any model runs, and the reply
 * is written from the results with tools off. Anything that goes wrong here means the turn
 * runs the usual way, with a model that can search for itself. See `core/turn/lookup.ts`.
 */
import type { RegistryView } from "@core/control-plane/registry/snapshot";
import {
  asksAboutWeather,
  forecastRequest,
  listedAnswer,
  listedResults,
  lookupContext,
  plainSearchQuery,
  plainSearchRequest,
  resultsAsRead,
  searchCountryOf,
  plainWeatherQuestion,
  weatherPlaceOf,
} from "@core/turn/lookup";
import type { ListedResult } from "@core/turn/lookup";
import type { RegisteredText } from "@core/ports/registered-text";
import type { Ctl } from "@core/ports/common";
import type { SearchPort } from "@core/ports/search";
import { weatherUnitsOf } from "@core/ports/weather";
import type { Weather, WeatherPort, WeatherUnits } from "@core/ports/weather";
import type { messagingAuth } from "./attributes";
import type { ScreenStatus } from "@core/content-screen/holds";
import { noteScreen, screenedSearchFor } from "./screen";
import type { ScreenLike } from "./screen";
import { noteSearchResults } from "./taint";
import { logFailure } from "./trace";
import type { TurnStages } from "./trace";

/** Past this the usual way is quicker than waiting on a vendor, whose own limit is about this. */
const lookupLimitMs = 6000;

interface Lookup {
  readonly query: string;
  readonly results: readonly ListedResult[];
  readonly answer: string | undefined;
  readonly context: RegisteredText;
  /** Whether its context says which units to answer a weather question in (S2). */
  readonly unitsSaid?: boolean | undefined;
  /**
   * Our weather source's address, built in code from the vendor's coordinates (F16, CBN3): listed
   * on the turn like a search's, so its card is the one that may show (decision WV5).
   */
  readonly sourceUrl?: string | undefined;
  /**
   * What the content screen found in the results (WSS1): `injected` where it held any, which the
   * session is told; undefined where no screen reads here.
   */
  readonly screened?: ScreenStatus | undefined;
  /**
   * Whether no screen read the results (SBD9): the screen off at this status, or its gate refused.
   * The model is told so in its context, and the session is noted as having read unscreened words.
   */
  readonly unchecked?: boolean | undefined;
}

export async function lookUpFirst(input: {
  readonly rows: Parameters<typeof plainSearchQuery>[0];
  readonly stack: {
    readonly search: SearchPort;
    /** The screen every result is read by before the model is handed it (WSS1). */
    readonly contentScreen: ScreenLike;
    /** The forecast source, when this stack has one on (F16, KH6). */
    readonly weather?: WeatherPort | undefined;
    readonly available?: (port: "weather", ctl: Ctl) => Promise<boolean>;
  };
  readonly ctl: Ctl;
  readonly stages: Pick<TurnStages, "mark">;
  /** Their zone, for the date of a day they name (XB10). */
  readonly zone?: string | undefined;
  /** The turn's view of the prompt registry, which the note is filled from. */
  readonly prompts: RegistryView;
  /** Their market's one country, for the search (`searchCountryOf`, S2). */
  readonly searchCountry?: string | undefined;
  /** Their own country, as their chat holds it, for the forecast (`forecastRequest`, S2). */
  readonly country?: string | null | undefined;
  /** Their weather units, and the registry's line saying them (`weatherUnitsLine`, S2). */
  readonly units?:
    | {
        readonly units: WeatherUnits;
        readonly line: RegisteredText | undefined;
      }
    | undefined;
}): Promise<Lookup | undefined> {
  const query = plainSearchQuery(input.rows);
  if (query === undefined) return undefined;
  // A weather question is answered here only for their zone's city, where their words carry
  // nothing that may name a place, every word is a plain weather question's, and the zone is one
  // city's (`weatherPlaceOf`, `plainWeatherQuestion`, EVA11, EVA14). Any other runs the usual way:
  // the model reads it and gives the weather tool the place they named, or none, and the tool
  // answers for a city kept as theirs or asks once which (EVA4).
  if (
    asksAboutWeather(query) &&
    (weatherPlaceOf(query, input.zone) === undefined ||
      !plainWeatherQuestion(query))
  ) {
    return undefined;
  }
  input.stages.mark("lookup_started");
  const signal = AbortSignal.any([
    input.ctl.signal,
    AbortSignal.timeout(lookupLimitMs),
  ]);
  // A weather question asks the forecast source beside search; its figures go ahead of the web's,
  // and anything wrong there leaves the turn to search alone (KH6).
  const weather = forecastFor(query, input, { ...input.ctl, signal });
  try {
    // The very request a read done ahead at triage asked, so this takes what it read (S2).
    const found = await input.stack.search.search(
      plainSearchRequest(query, {
        now: Date.now(),
        zone: input.zone,
        country: input.searchCountry,
      }),
      { ...input.ctl, signal }
    );
    const figures = await weather;
    input.stages.mark("lookup_done");
    // Every result through the content screen before the model is handed it (WSS1): each on its
    // own, the vendor's summary as its own text, and what it held or could not read taken out.
    const screened = await screenedSearchFor(
      input.stack.contentScreen,
      {
        results: listedResults(found.hits),
        answer: listedAnswer(found.answer),
      },
      input.ctl
    );
    const { results, answer } = screened;
    // Where any of it was taken out, held or unread in time, the reply is never written from the
    // rest with tools off as if that were all (SBD5): the turn runs the usual way, whose own search
    // is screened again and says how many were held back and why (`heldResultsNote`).
    const cut =
      screened.heldBack.length > 0 || screened.answerHeld !== undefined;
    // Where no screen read them, they go on said to be unchecked, as a late read's words go (SBD9).
    const unchecked = screened.note !== undefined;
    return !cut &&
      (results.length > 0 || answer !== undefined || figures !== undefined)
      ? {
          query,
          results,
          answer,
          context: lookupContext(
            input.prompts,
            results,
            answer,
            query,
            figures,
            { units: input.units?.units, line: input.units?.line },
            unchecked
          ),
          // Whether that context says which units to answer in, so the turn says it once (S2).
          unitsSaid: asksAboutWeather(query) && input.units?.line !== undefined,
          sourceUrl: figures?.source.url,
          screened: screened.status,
          unchecked,
        }
      : undefined;
  } catch (cause) {
    logFailure("lookup", cause);
    return undefined;
  }
}

/** The forecast for a weather question, or nothing: no source on, no place, or any failure. */
async function forecastFor(
  query: string,
  input: Parameters<typeof lookUpFirst>[0],
  ctl: Ctl
): Promise<Weather | undefined> {
  const { weather, available } = input.stack;
  if (weather === undefined || !asksAboutWeather(query)) return undefined;
  const place = weatherPlaceOf(query, input.zone);
  if (place === undefined) return undefined;
  try {
    if (available !== undefined && !(await available("weather", ctl))) {
      return undefined;
    }
    return await weather.forecast(forecastRequest(place, input.country), ctl);
  } catch (cause) {
    logFailure("weather", cause);
    return undefined;
  }
}

/**
 * Their weather units (S2, scenario 53): their own country's where their chat holds it, else their
 * market's where it serves one country, else metric. Never sent anywhere: code writes figures in them.
 */
export function weatherUnitsFor(input: {
  readonly country?: string | null | undefined;
  /** Their market's countries, as the plane lists them. */
  readonly countries: readonly string[] | undefined;
}) {
  return weatherUnitsOf(input.country ?? searchCountryOf(input.countries));
}

/**
 * The registry's line on which units a weather answer is given in (`note/weather.units`, S2): the
 * one exception to keeping a number exactly as given, since a web result may give its figures in
 * another country's units (scenario 53). Undefined where the registry cannot be read, and the turn
 * goes on as before.
 */
export function weatherUnitsLine(prompts: RegistryView, units: WeatherUnits) {
  try {
    return prompts.text("note/weather.units", {
      temperature: units.temperature,
      speed: units.speed,
    });
  } catch (cause) {
    logFailure("weather units", cause);
    return undefined;
  }
}

/** The session reads these once the turn runs, so the gate has to know about them first. */
export async function noteLookup(
  auth: ReturnType<typeof messagingAuth>,
  { query, results, answer, sourceUrl, screened, unchecked }: Lookup
) {
  const session = { current: auth, initiator: auth };
  // A result the screen held never reached the model, and the session is told one was there, so
  // what commits asks (WSS1). It escalates as every hold did: no second read runs before the turn.
  if (screened === "injected") await noteScreen(session, "injected");
  // Results no screen read were written up with tools off, so the session has read unscreened
  // words, noted as a late read's are (WGD3), and what commits later asks (SBD9).
  if (unchecked === true) await noteScreen(session, "unscreened");
  await noteSearchResults(
    session,
    query,
    [
      ...results.map(({ url }) => url),
      ...(sourceUrl === undefined ? [] : [sourceUrl]),
    ],
    resultsAsRead(results, answer)
  );
}
